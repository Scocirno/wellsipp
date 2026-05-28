import express from "express";
import cors from "cors";
import { createServer } from "http";
import WebSocket, { WebSocketServer } from "ws";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";
import { createProxyMiddleware, fixRequestBody } from "http-proxy-middleware";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.ORCHESTRATOR_PORT || process.env.PORT || 17180);
const CATALOG_BASE_URL = String(process.env.CATALOG_BASE_URL || "http://127.0.0.1:17080").replace(
  /\/$/,
  "",
);
const PUBLIC_DIR =
  process.env.PUBLIC_DIR || path.join(__dirname, "..", "..", "client", "dist");
const MAX_CAMPAIGN_HISTORY = Number(process.env.MAX_CAMPAIGN_HISTORY || 8000);

const DATA_DIR = String(process.env.DATA_DIR || "/data/scenarios").trim() || "/data/scenarios";
const WORKERS_FILE = String(process.env.WORKERS_FILE || path.join(DATA_DIR, "workers.json")).trim();

function parseWorkersFromEnv() {
  const raw = String(process.env.WORKERS_JSON || "[]").trim();
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((w, i) => ({
        id: String(w.id || `w${i + 1}`).trim(),
        name: String(w.name || w.id || `worker-${i + 1}`).trim(),
        baseUrl: String(w.baseUrl || "").replace(/\/$/, ""),
        token: String(w.token || "").trim(),
      }))
      .filter((w) => w.baseUrl);
  } catch {
    return [];
  }
}

/**
 * @param {unknown} w
 * @param {number} i
 */
function normalizeWorkerRecord(w, i) {
  return {
    id: String(w?.id || `w${i + 1}`).trim(),
    name: String(w?.name || w?.id || `worker-${i + 1}`).trim(),
    baseUrl: String(w?.baseUrl || "").replace(/\/$/, ""),
    token: String(w?.token || "").trim(),
  };
}

function loadWorkersFromFileSync() {
  try {
    if (!WORKERS_FILE || !fs.existsSync(WORKERS_FILE)) return null;
    const raw = fs.readFileSync(WORKERS_FILE, "utf8");
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) {
      console.error(`[orchestrator] ${WORKERS_FILE} 根节点不是数组，改用 WORKERS_JSON`);
      return null;
    }
    return arr.map((w, i) => normalizeWorkerRecord(w, i)).filter((x) => x.id && x.baseUrl);
  } catch (e) {
    console.error(`[orchestrator] 读取 ${WORKERS_FILE} 失败，改用 WORKERS_JSON`, e);
    return null;
  }
}

const fromFile = loadWorkersFromFileSync();
/** @type {{ id: string; name: string; baseUrl: string; token: string }[]} */
let WORKERS = fromFile !== null ? fromFile : parseWorkersFromEnv();

/**
 * @typedef {{
 *   worker: { id: string; name: string; baseUrl: string; token: string },
 *   phase: string,
 *   error?: string,
 *   runId?: string,
 *   running?: boolean,
 *   upstream?: import('ws'),
 * }} CampaignEntry
 */

/**
 * @typedef {{
 *   id: string,
 *   createdAt: string,
 *   spec: Record<string, unknown>,
 *   entries: Map<string, CampaignEntry>,
 *   history: string[],
 *   subscribers: Set<import('ws')>,
 *   prefs: { receiveSip: boolean; receiveStat: boolean },
 * }} CampaignRecord
 */

/** @type {Map<string, CampaignRecord>} */
const campaigns = new Map();

function catalogUrl(pathname) {
  return `${CATALOG_BASE_URL}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}

/**
 * Express 挂在 /api/xxx 后，内部 req.url 为去掉挂载前缀的相对路径；http-proxy-middleware v3
 * 会把它直接拼到 target，误请求 catalog 根路径并拿到 SPA 的 HTML。将 strip 后的 path 还原为完整 API 路径。
 * @param {string} apiPrefix 如 "/api/scenarios"、"/api/csvs"（无尾部斜杠）
 */
function restoreMountedApiPrefix(apiPrefix) {
  return (path) => {
    const q = path.indexOf("?");
    const pathname = q >= 0 ? path.slice(0, q) : path;
    const search = q >= 0 ? path.slice(q) : "";
    const rest =
      pathname === "" || pathname === "/"
        ? ""
        : pathname.startsWith("/")
          ? pathname
          : `/${pathname}`;
    return `${apiPrefix}${rest}${search}`;
  };
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  if (!res.ok) throw new Error(text || res.statusText);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(await res.text());
  return Buffer.from(await res.arrayBuffer());
}

function workerAuthHeaders(worker) {
  const h = { "Content-Type": "application/json" };
  if (worker.token) h.Authorization = `Bearer ${worker.token}`;
  return h;
}

function workerAuthHeadersMultipart(worker) {
  const h = {};
  if (worker.token) h.Authorization = `Bearer ${worker.token}`;
  return h;
}

function workerWsUrl(baseUrl, runId) {
  const u = new URL(baseUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = `/api/runs/${encodeURIComponent(runId)}/stream`;
  u.search = "";
  return u.toString();
}

/**
 * @param {CampaignRecord} rec
 * @param {unknown} obj
 */
function broadcastCampaign(rec, obj) {
  const line = JSON.stringify(obj);
  rec.history.push(line);
  if (rec.history.length > MAX_CAMPAIGN_HISTORY) {
    rec.history.splice(0, rec.history.length - MAX_CAMPAIGN_HISTORY);
  }
  for (const ws of rec.subscribers) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    try {
      if (
        obj &&
        typeof obj === "object" &&
        obj.type === "mux" &&
        obj.msg &&
        typeof obj.msg === "object"
      ) {
        const m = obj.msg;
        if (m.type === "sip" && ws.receiveSip === false) continue;
        if (m.type === "stat" && ws.receiveStat === false) continue;
      }
      ws.send(line);
    } catch {
      /* ignore */
    }
  }
}

/**
 * @param {CampaignRecord} rec
 * @param {CampaignEntry} ent
 */
function attachUpstream(rec, ent) {
  if (!ent.runId) return;
  const url = workerWsUrl(ent.worker.baseUrl, ent.runId);
  const upstream = new WebSocket(url);
  ent.upstream = upstream;
  upstream.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      msg = { type: "line", channel: "stdout", text: String(raw) };
    }
    broadcastCampaign(rec, {
      type: "mux",
      workerId: ent.worker.id,
      workerName: ent.worker.name,
      runId: ent.runId,
      msg,
    });
    if (msg && msg.type === "exit") {
      ent.running = false;
    }
  });
  upstream.on("error", (err) => {
    broadcastCampaign(rec, {
      type: "mux",
      workerId: ent.worker.id,
      workerName: ent.worker.name,
      runId: ent.runId,
      msg: {
        type: "line",
        channel: "stderr",
        text: `upstream ws error: ${err?.message || err}\n`,
      },
    });
  });
  upstream.on("close", () => {
    ent.upstream = undefined;
  });
  upstream.on("open", () => {
    try {
      upstream.send(
        JSON.stringify({
          type: "prefs",
          receiveSip: rec.prefs.receiveSip,
          receiveStat: rec.prefs.receiveStat,
        }),
      );
    } catch {
      /* ignore */
    }
  });
}

function closeUpstream(ent) {
  try {
    ent.upstream?.close();
  } catch {
    /* ignore */
  }
  ent.upstream = undefined;
}

/**
 * @param {{ id: string; name: string; baseUrl: string; token: string }} worker
 * @param {string} scenarioId
 */
async function syncScenarioToWorker(worker, scenarioId) {
  const detail = await fetchJson(catalogUrl(`/api/scenarios/${encodeURIComponent(scenarioId)}`));
  const r = await fetch(`${worker.baseUrl}/api/worker/scenarios/${encodeURIComponent(scenarioId)}`, {
    method: "PUT",
    headers: workerAuthHeaders(worker),
    body: JSON.stringify({ name: detail.name, content: detail.content }),
  });
  if (!r.ok) throw new Error(await r.text());

  const mediaList = await fetchJson(
    catalogUrl(`/api/scenarios/${encodeURIComponent(scenarioId)}/media`),
  );
  for (const m of mediaList || []) {
    const buf = await fetchBuffer(
      catalogUrl(
        `/api/scenarios/${encodeURIComponent(scenarioId)}/media/${encodeURIComponent(m.name)}`,
      ),
    );
    const fd = new FormData();
    fd.append("file", new Blob([buf]), m.name);
    const up = await fetch(
      `${worker.baseUrl}/api/worker/scenarios/${encodeURIComponent(scenarioId)}/media`,
      { method: "POST", headers: workerAuthHeadersMultipart(worker), body: fd },
    );
    if (!up.ok) throw new Error(await up.text());
  }
}

/**
 * @param {{ id: string; name: string; baseUrl: string; token: string }} worker
 * @param {string} csvId
 */
async function syncCsvToWorker(worker, csvId) {
  const buf = await fetchBuffer(catalogUrl(`/api/csvs/${encodeURIComponent(csvId)}/download`));
  const list = await fetchJson(catalogUrl("/api/csvs")).catch(() => []);
  let name = `${csvId}.csv`;
  if (Array.isArray(list)) {
    const row = list.find((x) => x.id === csvId);
    if (row?.name) name = row.name;
  }
  const fd = new FormData();
  fd.append("file", new Blob([buf]), name);
  fd.append("name", name);
  const up = await fetch(`${worker.baseUrl}/api/worker/csvs/${encodeURIComponent(csvId)}`, {
    method: "PUT",
    headers: workerAuthHeadersMultipart(worker),
    body: fd,
  });
  if (!up.ok) throw new Error(await up.text());
}

/**
 * @param {CampaignRecord} rec
 * @param {CampaignEntry} ent
 * @param {Record<string, unknown>} startBody
 */
async function startRunOnWorker(rec, ent, startBody) {
  const r = await fetch(`${ent.worker.baseUrl}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(startBody),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(text || r.statusText);
  const j = JSON.parse(text);
  ent.runId = j.runId;
  ent.running = true;
  ent.phase = "started";
  attachUpstream(rec, ent);
}

function campaignToJson(rec) {
  const workers = [];
  for (const ent of rec.entries.values()) {
    workers.push({
      workerId: ent.worker.id,
      workerName: ent.worker.name,
      phase: ent.phase,
      error: ent.error || null,
      runId: ent.runId || null,
      running: Boolean(ent.running && ent.runId),
    });
  }
  return {
    campaignId: rec.id,
    createdAt: rec.createdAt,
    spec: rec.spec,
    workers,
  };
}

async function main() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "8mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, role: "orchestrator" });
  });

  app.get("/api/bootstrap", (_req, res) => {
    res.json({
      mode: "orchestrator",
      workers: WORKERS.map((w) => ({ id: w.id, name: w.name })),
      catalogBaseUrl: CATALOG_BASE_URL,
    });
  });

  app.get("/api/workers", (_req, res) => {
    res.json(
      WORKERS.map((w) => ({
        id: w.id,
        name: w.name,
        baseUrl: w.baseUrl,
        tokenSet: Boolean(w.token),
      })),
    );
  });

  app.put("/api/workers", async (req, res) => {
    try {
      const body = req.body;
      if (!Array.isArray(body)) {
        return res.status(400).json({ error: "请求体须为 JSON 数组" });
      }
      const prevById = new Map(WORKERS.map((w) => [w.id, w]));
      const seen = new Set();
      /** @type {{ id: string; name: string; baseUrl: string; token: string }[]} */
      const next = [];

      for (let i = 0; i < body.length; i += 1) {
        const raw = body[i];
        const id = String(raw?.id || "").trim();
        if (!id) return res.status(400).json({ error: `第 ${i + 1} 条缺少 id` });
        if (seen.has(id)) return res.status(400).json({ error: `重复的 worker id：${id}` });
        seen.add(id);

        let baseUrl = String(raw?.baseUrl || "")
          .trim()
          .replace(/\/$/, "");
        if (!baseUrl) {
          return res.status(400).json({ error: `第 ${i + 1} 条（${id}）缺少 baseUrl` });
        }
        if (!/^https?:\/\//i.test(baseUrl)) {
          return res.status(400).json({
            error: `第 ${i + 1} 条（${id}）的 baseUrl 须以 http:// 或 https:// 开头`,
          });
        }

        let name = String(raw?.name || "").trim();
        if (!name) {
          try {
            name = new URL(baseUrl).hostname;
          } catch {
            return res.status(400).json({ error: `第 ${i + 1} 条（${id}）的 baseUrl 无效` });
          }
        }

        const tokenIn =
          raw?.token !== undefined && raw?.token !== null ? String(raw.token).trim() : "";
        const prev = prevById.get(id);
        const token = tokenIn ? tokenIn : prev?.token || "";

        next.push({ id, name, baseUrl, token });
      }

      const dir = path.dirname(WORKERS_FILE);
      await fsPromises.mkdir(dir, { recursive: true });
      const tmp = `${WORKERS_FILE}.${randomUUID()}.tmp`;
      await fsPromises.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      await fsPromises.rename(tmp, WORKERS_FILE);

      WORKERS = next;
      res.json({ ok: true, count: next.length });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  /** express.json 会消费 body；代理 JSON/urlencoded 到 catalog 时必须重写请求体；multipart 须原样透传 */
  const catalogProxyReq = (proxyReq, req) => {
    const ct = String(req.headers["content-type"] || "");
    if (ct.includes("multipart/form-data")) return;
    fixRequestBody(proxyReq, req);
  };

  const catalogProxy = (apiPrefix) =>
    createProxyMiddleware({
      target: CATALOG_BASE_URL,
      changeOrigin: true,
      pathRewrite: restoreMountedApiPrefix(apiPrefix),
      on: {
        proxyReq: catalogProxyReq,
        error: (err, req, res) => {
          if (!res || typeof res.writeHead !== "function" || res.headersSent) return;
          const msg = `目录服务（${CATALOG_BASE_URL}）不可用：${err?.message || err}`;
          console.error("[orchestrator] catalog proxy", req?.method, req?.url, err);
          res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: msg }));
        },
      },
    });

  app.use("/api/scenarios", catalogProxy("/api/scenarios"));
  app.use("/api/csvs", catalogProxy("/api/csvs"));

  app.post("/api/campaigns", async (req, res) => {
    try {
      const workerIds = Array.isArray(req.body?.workerIds) ? req.body.workerIds.map(String) : [];
      if (!workerIds.length) return res.status(400).json({ error: "workerIds 必填且非空" });

      const scenarioId = String(req.body?.scenarioId || "");
      const mode = req.body?.mode === "uas" ? "uas" : "uac";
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

      let uac = null;
      if (mode === "uac") {
        const b = req.body?.uac || {};
        uac = {
          target: String(b.target || "").trim(),
          maxCalls: Number(b.maxCalls),
          intervalSec: Number(b.intervalSec),
          callsPerInterval: Number(b.callsPerInterval),
          maxConcurrent: Number(b.maxConcurrent),
        };
        if (!uac.target) return res.status(400).json({ error: "UAC 需要 target" });
      }

      const sippKeysRaw = req.body?.sippKeys;
      const startBody = {
        scenarioId,
        mode,
        ...(csvId ? { csvId } : {}),
        ...(localPort != null ? { localPort } : {}),
        ...(mode === "uac" ? { uac } : {}),
        ...(sippKeysRaw != null &&
        typeof sippKeysRaw === "object" &&
        !Array.isArray(sippKeysRaw) &&
        Object.keys(sippKeysRaw).length
          ? { sippKeys: sippKeysRaw }
          : {}),
      };

      const campaignId = randomUUID();
      const rec = {
        id: campaignId,
        createdAt: new Date().toISOString(),
        spec: { ...startBody, workerIds },
        entries: new Map(),
        history: [],
        subscribers: new Set(),
        prefs: { receiveSip: true, receiveStat: true },
      };

      for (const wid of workerIds) {
        const worker = WORKERS.find((w) => w.id === wid);
        if (!worker) {
          rec.entries.set(wid, {
            worker: { id: wid, name: wid, baseUrl: "", token: "" },
            phase: "failed",
            error: "未知 workerId，请检查 worker 列表配置",
          });
          continue;
        }
        rec.entries.set(wid, { worker, phase: "pending", running: false });
      }

      campaigns.set(campaignId, rec);

      const tasks = [...rec.entries.entries()].map(async ([_wid, ent]) => {
        if (ent.phase === "failed") return;
        if (!ent.worker?.baseUrl) return;
        try {
          ent.phase = "pushing";
          await syncScenarioToWorker(ent.worker, scenarioId);
          if (csvId) await syncCsvToWorker(ent.worker, csvId);
          ent.phase = "starting";
          await startRunOnWorker(rec, ent, startBody);
        } catch (e) {
          ent.phase = "failed";
          ent.error = String(e?.message || e);
          ent.running = false;
          broadcastCampaign(rec, {
            type: "mux",
            workerId: ent.worker.id,
            workerName: ent.worker.name,
            runId: ent.runId || null,
            msg: {
              type: "line",
              channel: "stderr",
              text: `# worker ${ent.worker.id}: ${ent.error}\n`,
            },
          });
        }
      });

      await Promise.all(tasks);

      const workers = [];
      for (const ent of rec.entries.values()) {
        workers.push({
          workerId: ent.worker.id,
          workerName: ent.worker.name,
          phase: ent.phase,
          error: ent.error || null,
          runId: ent.runId || null,
        });
      }

      res.status(201).json({ campaignId, workers });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/campaigns/active", (_req, res) => {
    const sorted = [...campaigns.values()].sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : -1,
    );
    const latest = sorted.find((c) => [...c.entries.values()].some((e) => e.running));
    if (!latest) return res.json({ campaignId: null, workers: [] });
    res.json(campaignToJson(latest));
  });

  app.get("/api/campaigns/:id", (req, res) => {
    const rec = campaigns.get(req.params.id);
    if (!rec) return res.status(404).json({ error: "campaign 不存在" });
    res.json(campaignToJson(rec));
  });

  app.post("/api/campaigns/:id/stop", async (req, res) => {
    try {
      const rec = campaigns.get(req.params.id);
      if (!rec) return res.status(404).json({ error: "campaign 不存在" });
      const only = req.body?.workerId ? String(req.body.workerId) : "";

      const results = [];
      for (const ent of rec.entries.values()) {
        if (only && ent.worker.id !== only) continue;
        if (!ent.runId) {
          results.push({ workerId: ent.worker.id, ok: false, error: "无 runId" });
          continue;
        }
        try {
          const r = await fetch(
            `${ent.worker.baseUrl}/api/runs/${encodeURIComponent(ent.runId)}/stop`,
            { method: "POST" },
          );
          if (!r.ok) throw new Error(await r.text());
          results.push({ workerId: ent.worker.id, ok: true });
        } catch (e) {
          results.push({ workerId: ent.worker.id, ok: false, error: String(e?.message || e) });
        }
      }
      res.json({ ok: true, results });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/campaigns/:id/workers/:workerId/report", async (req, res) => {
    try {
      const rec = campaigns.get(req.params.id);
      if (!rec) return res.status(404).json({ error: "campaign 不存在" });
      const ent = rec.entries.get(req.params.workerId);
      if (!ent?.runId) return res.status(404).json({ error: "该 worker 无 run" });
      const r = await fetch(
        `${ent.worker.baseUrl}/api/runs/${encodeURIComponent(ent.runId)}/report`,
      );
      const text = await r.text();
      res.status(r.status).type("application/json").send(text);
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/campaigns/:id/workers/:workerId/report.html", async (req, res) => {
    try {
      const rec = campaigns.get(req.params.id);
      if (!rec) return res.status(404).json({ error: "campaign 不存在" });
      const ent = rec.entries.get(req.params.workerId);
      if (!ent?.runId) return res.status(404).json({ error: "该 worker 无 run" });
      const r = await fetch(
        `${ent.worker.baseUrl}/api/runs/${encodeURIComponent(ent.runId)}/report.html`,
      );
      const text = await r.text();
      res.status(r.status).type("text/html; charset=utf-8").send(text);
    } catch (e) {
      res.status(500).send(String(e?.message || e));
    }
  });

  app.use(express.static(PUBLIC_DIR, { index: false }));

  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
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
    const m = pathname.match(/^\/api\/campaigns\/([^/]+)\/stream$/);
    if (!m) {
      socket.destroy();
      return;
    }
    const campaignId = m[1];
    const rec = campaigns.get(campaignId);
    if (!rec) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.receiveSip = true;
      ws.receiveStat = true;
      rec.subscribers.add(ws);
      for (const line of rec.history) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        try {
          const obj = JSON.parse(line);
          if (obj?.type === "mux" && obj.msg && typeof obj.msg === "object") {
            const msg = obj.msg;
            if (msg.type === "sip" && ws.receiveSip === false) continue;
            if (msg.type === "stat" && ws.receiveStat === false) continue;
          }
        } catch {
          /* 原样发送 */
        }
        ws.send(line);
      }
      ws.on("message", (raw) => {
        let data;
        try {
          data = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (!data || data.type !== "prefs") return;
        if (typeof data.receiveSip === "boolean") {
          ws.receiveSip = data.receiveSip;
          rec.prefs.receiveSip = data.receiveSip;
        }
        if (typeof data.receiveStat === "boolean") {
          ws.receiveStat = data.receiveStat;
          rec.prefs.receiveStat = data.receiveStat;
        }
        for (const ent of rec.entries.values()) {
          if (ent.upstream && ent.upstream.readyState === WebSocket.OPEN) {
            try {
              ent.upstream.send(
                JSON.stringify({
                  type: "prefs",
                  receiveSip: rec.prefs.receiveSip,
                  receiveStat: rec.prefs.receiveStat,
                }),
              );
            } catch {
              /* ignore */
            }
          }
        }
      });
      ws.on("close", () => rec.subscribers.delete(ws));
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.error(
      `orchestrator listening on ${PORT}, catalog=${CATALOG_BASE_URL}, workers=${WORKERS.length}, workersFile=${WORKERS_FILE}, public=${PUBLIC_DIR}`,
    );
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
