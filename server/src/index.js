import express from "express";
import cors from "cors";
import { WebSocketServer } from "ws";
import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import multer from "multer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 17080);
const DATA_DIR =
  process.env.DATA_DIR || path.join(process.cwd(), "data", "scenarios");
const CSV_DIR = process.env.CSV_DIR || path.join(DATA_DIR, "csv");
const SIPP_BIN = process.env.SIPP_BIN || "sipp";
const PUBLIC_DIR =
  process.env.PUBLIC_DIR || path.join(__dirname, "..", "public");
const CSV_MAX_BYTES = Number(process.env.CSV_MAX_BYTES || 5 * 1024 * 1024);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_HISTORY_LINES = 800;

/** @typedef {{ subscribers: Set<import('ws')>, child: import('child_process').ChildProcess | null, history: string[], argv: string[] }} RunRecord */

/** @type {Map<string, RunRecord>} */
const runs = new Map();

let activeRunId = null;

function metaPath(id) {
  return path.join(DATA_DIR, `${id}.meta.json`);
}

function xmlPath(id) {
  return path.join(DATA_DIR, `${id}.xml`);
}

function csvMetaPath(id) {
  return path.join(CSV_DIR, `${id}.csv.meta.json`);
}

function csvPath(id) {
  return path.join(CSV_DIR, `${id}.csv`);
}

function isUuid(id) {
  return typeof id === "string" && UUID_RE.test(id);
}

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(CSV_DIR, { recursive: true });
}

/**
 * UAC: sipp -sf <abs.xml> -m N -l L -r R <target>
 * UAS: sipp -sf <abs.xml>
 */
function buildSippArgv({ mode, scenarioAbsPath, uac, csvAbsPath, localPort }) {
  const argv = [SIPP_BIN, "-sf", scenarioAbsPath];
  if (csvAbsPath) {
    argv.push("-inf", csvAbsPath);
  }
  if (localPort) {
    argv.push("-p", String(localPort));
  }
  if (mode === "uac") {
    const maxCalls = Math.max(1, Math.floor(Number(uac.maxCalls)));
    const maxConcurrent = Math.max(1, Math.floor(Number(uac.maxConcurrent)));
    const intervalSec = Math.max(1, Number(uac.intervalSec));
    const callsPerInterval = Math.max(1, Number(uac.callsPerInterval));
    const rate = callsPerInterval / intervalSec;
    let rStr = rate.toFixed(6);
    rStr = rStr.replace(/0+$/, "").replace(/\.$/, "");
    if (rStr === "" || rStr === "0") rStr = "0.000001";
    argv.push("-m", String(maxCalls));
    argv.push("-l", String(maxConcurrent));
    argv.push("-r", rStr);
    argv.push(String(uac.target).trim());
  }
  return argv;
}

function isProcessRunning(child) {
  if (!child) return false;
  return child.exitCode === null && child.signalCode === null;
}

function stopChild(child) {
  if (!child || !isProcessRunning(child)) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }
}

function broadcast(runId, obj) {
  const rec = runs.get(runId);
  if (!rec) return;
  const line = JSON.stringify(obj);
  rec.history.push(line);
  if (rec.history.length > MAX_HISTORY_LINES) {
    rec.history.splice(0, rec.history.length - MAX_HISTORY_LINES);
  }
  for (const ws of rec.subscribers) {
    if (ws.readyState === 1) ws.send(line);
  }
}

async function listScenarios(q) {
  let entries = [];
  try {
    entries = await fs.readdir(DATA_DIR);
  } catch {
    return [];
  }
  const out = [];
  for (const f of entries) {
    if (!f.endsWith(".meta.json")) continue;
    const id = f.replace(/\.meta\.json$/i, "");
    if (!isUuid(id)) continue;
    const raw = await fs.readFile(path.join(DATA_DIR, f), "utf8");
    const m = JSON.parse(raw);
    if (q && !String(m.name).toLowerCase().includes(String(q).toLowerCase())) {
      continue;
    }
    out.push({
      id,
      name: m.name,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    });
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out;
}

async function listCsvs(q) {
  let entries = [];
  try {
    entries = await fs.readdir(CSV_DIR);
  } catch {
    return [];
  }
  const out = [];
  for (const f of entries) {
    if (!f.endsWith(".csv.meta.json")) continue;
    const id = f.replace(/\.csv\.meta\.json$/i, "");
    if (!isUuid(id)) continue;
    const raw = await fs.readFile(path.join(CSV_DIR, f), "utf8");
    const m = JSON.parse(raw);
    if (q && !String(m.name).toLowerCase().includes(String(q).toLowerCase())) {
      continue;
    }
    out.push({
      id,
      name: m.name,
      size: Number(m.size || 0),
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    });
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out;
}

async function main() {
  await ensureDataDir();

  const app = express();
  const csvUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: CSV_MAX_BYTES },
    fileFilter: (_req, file, cb) => {
      const original = String(file.originalname || "").toLowerCase();
      const mime = String(file.mimetype || "").toLowerCase();
      if (original.endsWith(".csv") || mime.includes("csv")) {
        cb(null, true);
      } else {
        cb(new Error("仅支持 CSV 文件"));
      }
    },
  });
  app.use(cors());
  app.use(express.json({ limit: "8mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/scenarios", async (req, res) => {
    try {
      const q = req.query.q ? String(req.query.q) : "";
      const list = await listScenarios(q);
      res.json(list);
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/scenarios", async (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const content = String(req.body?.content ?? "");
      if (!name) return res.status(400).json({ error: "name 必填" });
      if (!content.trim()) return res.status(400).json({ error: "content 不能为空" });
      const id = randomUUID();
      const now = new Date().toISOString();
      const meta = { name, createdAt: now, updatedAt: now };
      await fs.writeFile(xmlPath(id), content, "utf8");
      await fs.writeFile(metaPath(id), JSON.stringify(meta, null, 2), "utf8");
      res.status(201).json({ id, ...meta, content });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/scenarios/:id", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const raw = await fs.readFile(metaPath(id), "utf8").catch(() => null);
      if (!raw) return res.status(404).json({ error: "不存在" });
      const m = JSON.parse(raw);
      const content = await fs.readFile(xmlPath(id), "utf8");
      res.json({ id, ...m, content });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.put("/api/scenarios/:id", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const name = String(req.body?.name || "").trim();
      const content = String(req.body?.content ?? "");
      if (!name) return res.status(400).json({ error: "name 必填" });
      if (!content.trim()) return res.status(400).json({ error: "content 不能为空" });
      const prev = await fs.readFile(metaPath(id), "utf8").catch(() => null);
      if (!prev) return res.status(404).json({ error: "不存在" });
      const old = JSON.parse(prev);
      const now = new Date().toISOString();
      const meta = {
        name,
        createdAt: old.createdAt || now,
        updatedAt: now,
      };
      await fs.writeFile(xmlPath(id), content, "utf8");
      await fs.writeFile(metaPath(id), JSON.stringify(meta, null, 2), "utf8");
      res.json({ id, ...meta, content });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.delete("/api/scenarios/:id", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      await fs.unlink(metaPath(id)).catch(() => {});
      await fs.unlink(xmlPath(id)).catch(() => {});
      res.status(204).end();
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/csvs", async (req, res) => {
    try {
      const q = req.query.q ? String(req.query.q) : "";
      const list = await listCsvs(q);
      res.json(list);
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/csvs", csvUpload.single("file"), async (req, res) => {
    try {
      const file = req.file;
      if (!file || !file.buffer?.length) {
        return res.status(400).json({ error: "file 必填" });
      }
      const name = String(req.body?.name || file.originalname || "").trim();
      if (!name) return res.status(400).json({ error: "name 必填" });

      const id = randomUUID();
      const now = new Date().toISOString();
      const meta = {
        name,
        size: file.size,
        createdAt: now,
        updatedAt: now,
      };
      await fs.writeFile(csvPath(id), file.buffer);
      await fs.writeFile(csvMetaPath(id), JSON.stringify(meta, null, 2), "utf8");
      res.status(201).json({ id, ...meta });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/csvs/:id/download", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const metaRaw = await fs.readFile(csvMetaPath(id), "utf8").catch(() => null);
      if (!metaRaw) return res.status(404).json({ error: "CSV 不存在" });
      const meta = JSON.parse(metaRaw);
      const p = csvPath(id);
      await fs.access(p);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(String(meta.name || `${id}.csv`))}`,
      );
      res.sendFile(path.resolve(p));
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.delete("/api/csvs/:id", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      await fs.unlink(csvMetaPath(id)).catch(() => {});
      await fs.unlink(csvPath(id)).catch(() => {});
      res.status(204).end();
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/runs/active", (_req, res) => {
    if (activeRunId && runs.has(activeRunId)) {
      const rec = runs.get(activeRunId);
      if (rec?.child && isProcessRunning(rec.child)) {
        return res.json({ activeRunId });
      }
    }
    res.json({ activeRunId: null });
  });

  app.post("/api/runs/:id/stop", (req, res) => {
    try {
      const { id } = req.params;
      if (!runs.has(id)) return res.status(404).json({ error: "run 不存在" });
      const rec = runs.get(id);
      stopChild(rec.child);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/runs", async (req, res) => {
    try {
      if (activeRunId) {
        const cur = runs.get(activeRunId);
        if (cur?.child && isProcessRunning(cur.child)) {
          return res.status(409).json({ error: "已有 SIPp 在运行，请先停止" });
        }
      }

      const scenarioId = String(req.body?.scenarioId || "");
      const mode = req.body?.mode === "uas" ? "uas" : "uac";
      if (!isUuid(scenarioId)) {
        return res.status(400).json({ error: "scenarioId 非法" });
      }

      try {
        await fs.access(xmlPath(scenarioId));
      } catch {
        return res.status(404).json({ error: "场景不存在" });
      }
      const csvId = req.body?.csvId ? String(req.body.csvId) : "";
      const localPortRaw = req.body?.localPort;
      let localPort = null;
      if (localPortRaw !== undefined && localPortRaw !== null && localPortRaw !== "") {
        const n = Number(localPortRaw);
        if (!Number.isInteger(n) || n < 1 || n > 65535) {
          return res.status(400).json({ error: "localPort 必须在 1-65535" });
        }
        localPort = n;
      }
      let csvAbsPath = "";
      if (csvId) {
        if (!isUuid(csvId)) return res.status(400).json({ error: "csvId 非法" });
        try {
          await fs.access(csvPath(csvId));
        } catch {
          return res.status(404).json({ error: "CSV 不存在" });
        }
        csvAbsPath = path.resolve(csvPath(csvId));
      }

      let uac = null;
      if (mode === "uac") {
        uac = req.body?.uac || {};
        const target = String(uac.target || "").trim();
        if (!target) return res.status(400).json({ error: "UAC 需要 target" });
        const maxCalls = Number(uac.maxCalls);
        const intervalSec = Number(uac.intervalSec);
        const callsPerInterval = Number(uac.callsPerInterval);
        const maxConcurrent = Number(uac.maxConcurrent);
        if (!Number.isFinite(maxCalls) || maxCalls < 1) {
          return res.status(400).json({ error: "maxCalls 无效" });
        }
        if (!Number.isFinite(intervalSec) || intervalSec < 1) {
          return res.status(400).json({ error: "intervalSec 无效" });
        }
        if (!Number.isFinite(callsPerInterval) || callsPerInterval < 1) {
          return res.status(400).json({ error: "callsPerInterval 无效" });
        }
        if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
          return res.status(400).json({ error: "maxConcurrent 无效" });
        }
        uac = { target, maxCalls, intervalSec, callsPerInterval, maxConcurrent };
      }

      const scenarioAbs = path.resolve(xmlPath(scenarioId));
      const argvFull = buildSippArgv({
        mode,
        scenarioAbsPath: scenarioAbs,
        uac: uac || {},
        csvAbsPath,
        localPort,
      });
      const argv = argvFull.slice(1);

      const runId = randomUUID();
      /** @type {RunRecord} */
      const rec = {
        subscribers: new Set(),
        child: null,
        history: [],
        argv: argvFull,
      };
      runs.set(runId, rec);
      activeRunId = runId;

      const child = spawn(argvFull[0], argv, {
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        env: process.env,
      });
      rec.child = child;

      broadcast(runId, { type: "start", argv: argvFull });

      const pump = (channel) => (chunk) => {
        const text = chunk.toString("utf8");
        broadcast(runId, { type: "line", channel, text });
      };
      child.stdout.on("data", pump("stdout"));
      child.stderr.on("data", pump("stderr"));

      const onExit = (code, signal) => {
        broadcast(runId, {
          type: "exit",
          code: code ?? null,
          signal: signal ?? null,
        });
        if (activeRunId === runId) activeRunId = null;
        rec.child = null;
      };
      child.on("error", (err) => {
        broadcast(runId, {
          type: "line",
          channel: "stderr",
          text: `spawn error: ${err?.message || err}\n`,
        });
        onExit(1, null);
      });
      child.on("close", (code, signal) => onExit(code, signal));

      res.status(201).json({ runId });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  const server = createServer(app);

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const host = request.headers.host || "localhost";
    let pathname = "";
    try {
      pathname = new URL(request.url || "/", `http://${host}`).pathname;
    } catch {
      socket.destroy();
      return;
    }
    const m = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
    if (!m) {
      socket.destroy();
      return;
    }
    const runId = m[1];
    if (!runs.has(runId)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      const rec = runs.get(runId);
      if (!rec) {
        ws.close();
        return;
      }
      rec.subscribers.add(ws);
      for (const line of rec.history) {
        if (ws.readyState === 1) ws.send(line);
      }
      ws.on("close", () => rec.subscribers.delete(ws));
    });
  });

  app.use(express.static(PUBLIC_DIR, { index: false }));

  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.error(`listening on ${PORT}, data=${DATA_DIR}, public=${PUBLIC_DIR}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
