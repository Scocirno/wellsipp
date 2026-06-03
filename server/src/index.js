import express from "express";
import cors from "cors";
import { WebSocketServer } from "ws";
import { spawn } from "child_process";
import fs from "fs/promises";
import { createReadStream } from "fs";
import readline from "readline";
import path from "path";
import os from "os";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { fileURLToPath } from "url";
import multer from "multer";
import archiver from "archiver";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 17080);
const DATA_DIR =
  process.env.DATA_DIR || path.join(process.cwd(), "data", "scenarios");
const CSV_DIR = process.env.CSV_DIR || path.join(DATA_DIR, "csv");
const REPORTS_DIR = path.join(DATA_DIR, "reports");
const SIPP_BIN = process.env.SIPP_BIN || "sipp";
const PUBLIC_DIR =
  process.env.PUBLIC_DIR || path.join(__dirname, "..", "public");
const CSV_MAX_BYTES = Number(process.env.CSV_MAX_BYTES || 5 * 1024 * 1024);
const MEDIA_MAX_BYTES = Number(
  process.env.MEDIA_MAX_BYTES || 100 * 1024 * 1024,
);

const SCENARIO_XML = "scenario.xml";
const SCENARIO_META = "meta.json";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_HISTORY_LINES = 2500;

/**
 * @typedef {{
 *   subscribers: Set<import('ws')>,
 *   child: import('child_process').ChildProcess | null,
 *   history: string[],
 *   argv: string[],
 *   scenarioId: string,
 *   runMode: string,
 *   startedAt: string,
 *   scenarioCwd: string,
 *   traceEnabled: boolean,
 *   tracePaths: { messages: string | null, stat: string | null },
 *   statHeaderLine: string,
 *   messagesRemain: string,
 *   statRemain: string,
 *   messagesOff: number,
 *   statOff: number,
 *   traceTimer: ReturnType<typeof setInterval> | null,
 *   sippPid: number | null,
 *   reportJsonPath: string | null,
 *   reportHtmlPath: string | null,
 *   sippKeys: Record<string, string> | null,
 * }} RunRecord
 */

/** @type {Map<string, RunRecord>} */
const runs = new Map();

let activeRunId = null;

function scenarioDir(id) {
  return path.join(DATA_DIR, id);
}

function scenarioMetaPath(id) {
  return path.join(scenarioDir(id), SCENARIO_META);
}

function scenarioXmlPath(id) {
  return path.join(scenarioDir(id), SCENARIO_XML);
}

/** 旧版扁平存储（自动迁移到目录布局） */
function legacyMetaPath(id) {
  return path.join(DATA_DIR, `${id}.meta.json`);
}

function legacyXmlPath(id) {
  return path.join(DATA_DIR, `${id}.xml`);
}

const MEDIA_EXT_RE = /\.(wav|pcap|pcapng)$/i;

function isSafeMediaFilename(name) {
  const base = path.basename(String(name || ""));
  if (!base || base !== String(name) || base.includes("..")) return false;
  if (base === SCENARIO_XML || base === SCENARIO_META) return false;
  if (!MEDIA_EXT_RE.test(base)) return false;
  return /^[a-zA-Z0-9_.-]+$/.test(base);
}

function isSafeWavFilename(name) {
  const base = path.basename(String(name || ""));
  if (!base || base !== String(name) || base.includes("..")) return false;
  if (!/\.wav$/i.test(base)) return false;
  return /^[a-zA-Z0-9_.-]+$/.test(base);
}

/** 快速模式 UAC：-key 顺序与平台约定 */
const SIPP_KEYS_UAC_ORDER = [
  "caller_user",
  "caller_domain",
  "callee_user",
  "callee_domain",
  "play_wav",
  "call_min_ms",
  "call_max_ms",
];

/** 快速模式 UAS：-key 顺序与平台约定 */
const SIPP_KEYS_UAS_ORDER = [
  "ring_min_ms",
  "ring_max_ms",
  "answer_min_ms",
  "answer_max_ms",
  "ring_wav",
  "answer_wav",
];

const RTP_CODEC_PCMU = "0,PCMU/8000";
const RTP_CODEC_PCMA = "8,PCMA/8000";
const ALLOWED_RTP_CODECS = new Set([RTP_CODEC_PCMU, RTP_CODEC_PCMA]);
const DEFAULT_RTP_CODEC = RTP_CODEC_PCMA;

/** 仅用于校验与派生，不作为独立 -key 传给 SIPp */
const SIPP_KEYS_UAC_EXTRA = new Set(["play_wav_loop", "play_wav_codec"]);
const SIPP_KEYS_UAS_EXTRA = new Set([
  "answer_wav_loop",
  "ring_wav_loop",
  "ring_wav_codec",
  "answer_wav_codec",
]);

const SIPP_KEYS_UAC_REQUIRED = new Set([
  "caller_user",
  "callee_user",
  "play_wav",
  "call_min_ms",
  "call_max_ms",
]);
const SIPP_KEYS_UAS_REQUIRED = new Set([
  "ring_min_ms",
  "ring_max_ms",
  "answer_min_ms",
  "answer_max_ms",
  "ring_wav",
  "answer_wav",
]);

/**
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
function parseSippKeysBody(raw) {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("sippKeys 必须是对象");
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue;
    out[String(k)] = String(v).trim();
  }
  return out;
}

/**
 * @param {"uac"|"uas"} mode
 * @param {Record<string, string>} keys
 * @param {string} scenarioCwd
 * @returns {Promise<Record<string, string>>}
 */
async function validateSippKeys(mode, keys, scenarioCwd) {
  if (!keys || !Object.keys(keys).length) return {};

  const allowed =
    mode === "uas"
      ? new Set([...SIPP_KEYS_UAS_ORDER, ...SIPP_KEYS_UAS_EXTRA])
      : new Set([...SIPP_KEYS_UAC_ORDER, ...SIPP_KEYS_UAC_EXTRA]);
  const required =
    mode === "uas" ? SIPP_KEYS_UAS_REQUIRED : SIPP_KEYS_UAC_REQUIRED;

  for (const k of Object.keys(keys)) {
    if (!allowed.has(k)) {
      throw new Error(`sippKeys 含非法字段: ${k}`);
    }
  }

  for (const k of required) {
    const v = keys[k];
    if (v === undefined || v === "") {
      throw new Error(`sippKeys.${k} 必填`);
    }
  }

  if (mode === "uac") {
    const callMin = Number(keys.call_min_ms);
    const callMax = Number(keys.call_max_ms);
    for (const [label, n] of [
      ["call_min_ms", callMin],
      ["call_max_ms", callMax],
    ]) {
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
        throw new Error(`${label} 必须为非负整数（毫秒）`);
      }
    }
    if (callMax < callMin) {
      throw new Error("call_max_ms 不能小于 call_min_ms");
    }
    validateRtpLoopKey(keys, "play_wav_loop");
    validateRtpCodecKey(keys, "play_wav_codec");
    for (const wavKey of ["play_wav"]) {
      const name = keys[wavKey];
      if (!isSafeWavFilename(name)) {
        throw new Error(`${wavKey} 必须是安全的 .wav 文件名`);
      }
      try {
        await fs.access(path.join(scenarioCwd, name));
      } catch {
        throw new Error(`场景目录中不存在音频文件: ${name}`);
      }
    }
  } else {
    const ringMin = Number(keys.ring_min_ms);
    const ringMax = Number(keys.ring_max_ms);
    const ansMin = Number(keys.answer_min_ms);
    const ansMax = Number(keys.answer_max_ms);
    for (const [label, n] of [
      ["ring_min_ms", ringMin],
      ["ring_max_ms", ringMax],
      ["answer_min_ms", ansMin],
      ["answer_max_ms", ansMax],
    ]) {
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
        throw new Error(`${label} 必须为非负整数（毫秒）`);
      }
    }
    if (ringMax < ringMin) {
      throw new Error("ring_max_ms 不能小于 ring_min_ms");
    }
    if (ansMax < ansMin) {
      throw new Error("answer_max_ms 不能小于 answer_min_ms");
    }
    validateRtpLoopKey(keys, "answer_wav_loop");
    validateRtpLoopKey(keys, "ring_wav_loop");
    validateRtpCodecKey(keys, "ring_wav_codec");
    validateRtpCodecKey(keys, "answer_wav_codec");
    for (const wavKey of ["ring_wav", "answer_wav"]) {
      const name = keys[wavKey];
      if (!isSafeWavFilename(name)) {
        throw new Error(`${wavKey} 必须是安全的 .wav 文件名`);
      }
      try {
        await fs.access(path.join(scenarioCwd, name));
      } catch {
        throw new Error(`场景目录中不存在音频文件: ${name}`);
      }
    }
  }

  return keys;
}

/**
 * @param {string[]} argv
 * @param {Record<string, string>} sippKeys
 * @param {readonly string[]} order
 */
function appendSippKeysToArgv(argv, sippKeys, order) {
  for (const k of order) {
    const v = sippKeys[k];
    if (v === undefined || v === "") continue;
    argv.push("-key", k, v);
  }
}

/**
 * @param {Record<string, string>} keys
 * @param {string} loopKey
 */
function validateRtpLoopKey(keys, loopKey) {
  const raw = keys[loopKey];
  if (raw === undefined || raw === "") return;
  const n = Number(raw);
  if (n === -1) return;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    throw new Error(`${loopKey} 必须为 -1 或大于等于 1 的整数`);
  }
}

/**
 * @param {Record<string, string>} keys
 * @param {string} loopKey
 * @returns {number}
 */
function resolveRtpLoopCount(keys, loopKey) {
  const raw = keys[loopKey];
  if (raw === undefined || raw === "") return 1;
  const n = Number(raw);
  return n === -1 ? -1 : n;
}

/**
 * @param {Record<string, string>} keys
 * @param {string} codecKey
 */
function validateRtpCodecKey(keys, codecKey) {
  const raw = keys[codecKey];
  if (raw === undefined || raw === "") return;
  if (!ALLOWED_RTP_CODECS.has(raw)) {
    throw new Error(
      `${codecKey} 必须为 ${RTP_CODEC_PCMU} 或 ${RTP_CODEC_PCMA}`,
    );
  }
}

/**
 * @param {Record<string, string>} keys
 * @param {string} codecKey
 * @returns {string}
 */
function resolveRtpCodec(keys, codecKey) {
  const raw = keys[codecKey];
  if (raw === undefined || raw === "") return DEFAULT_RTP_CODEC;
  return raw;
}

/**
 * SIPp 的 rtp_stream 在预缓存阶段不会展开路径内的 [$play_wav] 等片段；
 * 须用单个 -key 传入完整参数字符串（见 SIPp PR #330）。
 * @param {"uac"|"uas"} mode
 * @param {Record<string, string>} sippKeys
 * @returns {Record<string, string>}
 */
function withRtpStreamDerivedKeys(mode, sippKeys) {
  if (!sippKeys || !Object.keys(sippKeys).length) return sippKeys || {};
  const out = { ...sippKeys };
  if (mode === "uac" && out.play_wav) {
    const loop = resolveRtpLoopCount(out, "play_wav_loop");
    const codec = resolveRtpCodec(out, "play_wav_codec");
    out.play_wav_rtp = `./${out.play_wav},${loop},${codec}`;
    delete out.play_wav_loop;
    delete out.play_wav_codec;
  }
  if (mode === "uas" && out.ring_wav) {
    // 振铃阶段通常需循环播放直至 200 OK，默认 -1（无限循环）
    const ringLoop =
      out.ring_wav_loop !== undefined && out.ring_wav_loop !== ""
        ? resolveRtpLoopCount(out, "ring_wav_loop")
        : -1;
    const codec = resolveRtpCodec(out, "ring_wav_codec");
    out.ring_wav_rtp = `./${out.ring_wav},${ringLoop},${codec}`;
    delete out.ring_wav_loop;
    delete out.ring_wav_codec;
  }
  if (mode === "uas" && out.answer_wav) {
    const loop = resolveRtpLoopCount(out, "answer_wav_loop");
    const codec = resolveRtpCodec(out, "answer_wav_codec");
    out.answer_wav_rtp = `./${out.answer_wav},${loop},${codec}`;
    delete out.answer_wav_loop;
    delete out.answer_wav_codec;
  }
  return out;
}

/**
 * 若仍为旧版 {id}.xml / {id}.meta.json，则迁移到 DATA_DIR/{id}/scenario.xml + meta.json
 */
async function migrateLegacyScenarioIfNeeded(id) {
  const dir = scenarioDir(id);
  const newMeta = scenarioMetaPath(id);
  const newXml = scenarioXmlPath(id);
  const oldM = legacyMetaPath(id);
  const oldX = legacyXmlPath(id);
  try {
    await fs.access(newMeta);
    return;
  } catch {
    /* continue */
  }
  let hasMeta = false;
  let hasXml = false;
  try {
    await fs.access(oldM);
    hasMeta = true;
  } catch {
    /* ignore */
  }
  try {
    await fs.access(oldX);
    hasXml = true;
  } catch {
    /* ignore */
  }
  if (!hasMeta && !hasXml) return;
  await fs.mkdir(dir, { recursive: true });
  if (hasXml) {
    try {
      await fs.rename(oldX, newXml);
    } catch {
      /* ignore */
    }
  }
  if (hasMeta) {
    try {
      await fs.rename(oldM, newMeta);
    } catch {
      /* ignore */
    }
  }
}

/** 返回场景主 XML 的绝对路径（迁移后保证在子目录内） */
async function resolveScenarioXmlAbs(id) {
  await migrateLegacyScenarioIfNeeded(id);
  const p = scenarioXmlPath(id);
  await fs.access(p);
  return path.resolve(p);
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
  await fs.mkdir(REPORTS_DIR, { recursive: true });
}

function sippTraceEnabled() {
  return String(process.env.SIPP_TRACE || "").trim() !== "0";
}

/**
 * SIPp 日志前缀与 `scenario_file` 一致：为 `-sf` 主文件名去掉 `.xml` 后的 stem（见 SIPp scenario::setFileName），
 * 例如 `scenario.xml` → `scenario_<pid>_messages.log`，而非 `scenario.xml_<pid>_...`。
 * @param {string} sfBasename 与传给 SIPp 的 `-sf` 参数 basename 一致（本项目固定为 scenario.xml）
 */
function sippTraceStemFromSfBasename(sfBasename) {
  const base = path.basename(String(sfBasename || ""));
  if (/\.xml$/i.test(base)) return base.slice(0, -4);
  return base;
}

function traceLogsForPid(cwd, pid) {
  const stem = sippTraceStemFromSfBasename(SCENARIO_XML);
  const pre = `${stem}_${pid}`;
  return {
    screen: path.join(cwd, `${pre}_screen.log`),
    messages: path.join(cwd, `${pre}_messages.log`),
  };
}

function statCsvPathForRun(cwd, runId) {
  return path.join(cwd, `wellsipp-${runId}.csv`);
}

function detectDelimiter(headerLine) {
  const sc = (headerLine.match(/;/g) || []).length;
  const cc = (headerLine.match(/,/g) || []).length;
  if (sc === 0 && cc === 0) return ";";
  return sc >= cc ? ";" : ",";
}

function splitBufLines(buf, chunk) {
  const s = buf + chunk;
  const parts = s.split(/\r?\n/);
  const remainder = parts.pop() ?? "";
  return { lines: parts, remainder };
}

async function readFileRange(filePath, startOff) {
  try {
    const st = await fs.stat(filePath);
    const sz = st.size;
    if (sz <= startOff) return { text: "", nextOff: startOff };
    const fh = await fs.open(filePath, "r");
    try {
      const len = sz - startOff;
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, startOff);
      return { text: buf.toString("utf8"), nextOff: sz };
    } finally {
      await fh.close();
    }
  } catch {
    return { text: "", nextOff: startOff };
  }
}

/** @param {RunRecord} rec */
function stopTraceTail(rec) {
  if (rec.traceTimer) {
    clearInterval(rec.traceTimer);
    rec.traceTimer = null;
  }
}

/** @param {RunRecord} rec */
async function tickTraceTail(runId, rec) {
  if (!rec.traceEnabled || !rec.tracePaths) return;

  const kinds = [
    { kind: "messages", ws: "sip", off: "messagesOff", rem: "messagesRemain" },
    { kind: "stat", ws: "stat", off: "statOff", rem: "statRemain" },
  ];

  for (const { kind, ws, off, rem } of kinds) {
    const fp = rec.tracePaths[kind];
    if (!fp) continue;
    let remainder = rec[rem] || "";
    const startOff = rec[off] || 0;
    const { text, nextOff } = await readFileRange(fp, startOff);
    if (!text) continue;
    rec[off] = nextOff;
    const { lines, remainder: r2 } = splitBufLines(remainder, text);
    rec[rem] = r2;
    for (const line of lines) {
      if (ws === "stat") {
        if (line.includes("StartTime") && line.includes("CurrentCall")) {
          rec.statHeaderLine = line;
        } else if (rec.statHeaderLine && line.trim()) {
          const delim = detectDelimiter(rec.statHeaderLine);
          const headers = rec.statHeaderLine.split(delim).map((x) => x.trim());
          const cells = line.split(delim);
          const pick = (name) => {
            const i = headers.indexOf(name);
            return i >= 0 && cells[i] !== undefined ? String(cells[i]).trim() : "";
          };
          const idx = headers.indexOf("CurrentCall");
          const currentCall = idx >= 0 && cells[idx] !== undefined ? Number(cells[idx]) : NaN;
          if (!Number.isNaN(currentCall)) {
            broadcast(runId, {
              type: "metrics",
              currentCall,
              successfulCall: pick("SuccessfulCall(C)"),
              failedCall: pick("FailedCall(C)"),
              incomingCall: pick("IncomingCall(C)"),
              outgoingCall: pick("OutgoingCall(C)"),
              callRate: pick("CallRate(C)"),
            });
          }
        }
        broadcast(runId, { type: "stat", text: line });
      } else {
        broadcast(runId, { type: ws, text: line });
      }
    }
  }
}

/** @param {RunRecord} rec */
function startTraceTail(runId, rec) {
  if (!rec.traceEnabled) return;
  stopTraceTail(rec);
  rec.traceTimer = setInterval(() => {
    void tickTraceTail(runId, rec);
  }, 400);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function readTailBytes(filePath, maxBytes) {
  try {
    const st = await fs.stat(filePath);
    const sz = st.size;
    const start = Math.max(0, sz - maxBytes);
    const fh = await fs.open(filePath, "r");
    try {
      const len = sz - start;
      const buf = Buffer.alloc(len);
      if (len > 0) await fh.read(buf, 0, len, start);
      return buf.toString("utf8");
    } finally {
      await fh.close();
    }
  } catch {
    return "";
  }
}

async function scanSipMessageStats(messagesPath, maxLines) {
  const counts = {
    lines: 0,
    INVITE: 0,
    REGISTER: 0,
    BYE: 0,
    ACK: 0,
    responses: 0,
  };
  try {
    await fs.access(messagesPath);
  } catch {
    return counts;
  }
  const stream = createReadStream(messagesPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    counts.lines += 1;
    if (line.includes(" INVITE ")) counts.INVITE += 1;
    if (line.includes(" REGISTER ")) counts.REGISTER += 1;
    if (line.includes(" BYE ")) counts.BYE += 1;
    if (line.includes(" ACK ")) counts.ACK += 1;
    if (line.includes("SIP/2.0 ")) counts.responses += 1;
    if (counts.lines >= maxLines) break;
  }
  return counts;
}

/** @param {RunRecord} rec */
async function writeRunReport(runId, rec, exitCode, exitSignal) {
  await fs.mkdir(REPORTS_DIR, { recursive: true });
  const endedAt = new Date().toISOString();
  const jsonPath = path.join(REPORTS_DIR, `${runId}.json`);
  const htmlPath = path.join(REPORTS_DIR, `${runId}.html`);

  if (!rec.traceEnabled) {
    const report = {
      runId,
      scenarioId: rec.scenarioId,
      mode: rec.runMode,
      startedAt: rec.startedAt,
      endedAt,
      argv: rec.argv,
      exit: { code: exitCode ?? null, signal: exitSignal ?? null },
      summary: { note: "SIPP_TRACE=0 或未启用 trace，无统计 CSV / 信令文件" },
    };
    await fs.writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><title>压测报告</title></head><body>
<h1>SIPp 压测报告（精简）</h1><p>未启用 trace，详见 JSON。</p>
<pre>${escapeHtml(JSON.stringify(report, null, 2))}</pre></body></html>`;
    await fs.writeFile(htmlPath, html, "utf8");
    rec.reportJsonPath = jsonPath;
    rec.reportHtmlPath = htmlPath;
    return;
  }

  const logs = traceLogsForPid(rec.scenarioCwd, rec.sippPid);
  const statPath = rec.tracePaths?.stat || statCsvPathForRun(rec.scenarioCwd, runId);

  let lastMetricsLine = "";
  try {
    const full = await readTailBytes(statPath, 256 * 1024);
    const lines = full.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length) lastMetricsLine = lines[lines.length - 1];
  } catch {
    /* ignore */
  }

  let screenTail = "";
  try {
    screenTail = await readTailBytes(logs.screen, 64 * 1024);
  } catch {
    /* ignore */
  }

  let sipScan = {
    lines: 0,
    INVITE: 0,
    REGISTER: 0,
    BYE: 0,
    ACK: 0,
    responses: 0,
  };
  try {
    sipScan = await scanSipMessageStats(logs.messages, 80000);
  } catch {
    /* ignore */
  }

  const report = {
    runId,
    scenarioId: rec.scenarioId,
    mode: rec.runMode,
    startedAt: rec.startedAt,
    endedAt,
    argv: rec.argv,
    ...(rec.sippKeys && Object.keys(rec.sippKeys).length
      ? { sippKeys: rec.sippKeys }
      : {}),
    exit: { code: exitCode ?? null, signal: exitSignal ?? null },
    artifacts: {
      statCsv: path.basename(statPath),
      screenLog: path.basename(logs.screen),
      messagesLog: path.basename(logs.messages),
    },
    summary: {
      statTailSample: lastMetricsLine.slice(0, 2000),
      sipLogLinesScanned: sipScan.lines,
      sipMethodHints: sipScan,
      screenTailSample: screenTail.slice(0, 4000),
    },
  };

  await fs.writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/><title>压测报告 ${escapeHtml(runId)}</title>
<style>
body{font-family:system-ui,sans-serif;margin:24px;color:#222}
h1{font-size:1.25rem} table{border-collapse:collapse} td,th{border:1px solid #ccc;padding:6px 10px;font-size:0.9rem}
pre{background:#f6f8fa;padding:12px;overflow:auto;font-size:12px;line-height:1.4}
</style>
</head>
<body>
<h1>SIPp 压测报告</h1>
<table>
<tr><th>runId</th><td>${escapeHtml(runId)}</td></tr>
<tr><th>场景 ID</th><td>${escapeHtml(rec.scenarioId || "")}</td></tr>
<tr><th>模式</th><td>${escapeHtml(rec.runMode || "")}</td></tr>
<tr><th>开始</th><td>${escapeHtml(rec.startedAt || "")}</td></tr>
<tr><th>结束</th><td>${escapeHtml(endedAt)}</td></tr>
<tr><th>退出码</th><td>${escapeHtml(String(exitCode ?? ""))}</td></tr>
<tr><th>信号</th><td>${escapeHtml(String(exitSignal ?? ""))}</td></tr>
</table>
<h2>命令行</h2>
<pre>${escapeHtml((rec.argv || []).join(" "))}</pre>
<h2>统计 CSV 末行片段</h2>
<pre>${escapeHtml(lastMetricsLine.slice(0, 8000))}</pre>
<h2>SIP 日志抽样统计（前 ${sipScan.lines} 行）</h2>
<pre>${escapeHtml(JSON.stringify(sipScan, null, 2))}</pre>
<h2>屏幕日志尾部</h2>
<pre>${escapeHtml(screenTail.slice(0, 12000))}</pre>
</body>
</html>`;

  await fs.writeFile(htmlPath, html, "utf8");
  rec.reportJsonPath = jsonPath;
  rec.reportHtmlPath = htmlPath;
}

/**
 * SIPp 默认用本机主机名解析「本地 IP」；在容器/K8s 等环境中主机名常不可被 getaddrinfo 解析，
 * UAS 会立刻以 255 退出（stderr: Can't get local IP address in getaddrinfo）。
 * 优先使用环境变量 SIPP_LOCAL_IP；否则取本机首个非回环的 IPv4。
 * @returns {string}
 */
function resolveSippBindIp() {
  const fromEnv = String(process.env.SIPP_LOCAL_IP || "").trim();
  if (fromEnv) return fromEnv;
  const nets = os.networkInterfaces();
  for (const addrs of Object.values(nets)) {
    if (!addrs) continue;
    for (const a of addrs) {
      const isV4 = a.family === "IPv4" || a.family === 4;
      if (isV4 && !a.internal && typeof a.address === "string") {
        return a.address;
      }
    }
  }
  return "";
}

/**
 * UAC: sipp -sf scenario.xml ...（cwd 为场景目录，便于 XML 内 ./xxx.pcap）
 * UAS: 同上
 */
function buildSippArgv({
  mode,
  uac,
  csvAbsPath,
  localPort,
  trace,
  statCsvAbs,
  sippKeys,
}) {
  const argv = [SIPP_BIN];
  const bindIp = resolveSippBindIp();
  if (bindIp) {
    argv.push("-i", bindIp);
  }
  argv.push("-sf", SCENARIO_XML);
  if (sippKeys && Object.keys(sippKeys).length) {
    const order = mode === "uas" ? SIPP_KEYS_UAS_ORDER : SIPP_KEYS_UAC_ORDER;
    const keysForArgv = withRtpStreamDerivedKeys(mode, sippKeys);
    appendSippKeysToArgv(argv, keysForArgv, order);
    if (keysForArgv.play_wav_rtp) {
      argv.push("-key", "play_wav_rtp", keysForArgv.play_wav_rtp);
    }
    if (keysForArgv.ring_wav_rtp) {
      argv.push("-key", "ring_wav_rtp", keysForArgv.ring_wav_rtp);
    }
    if (keysForArgv.answer_wav_rtp) {
      argv.push("-key", "answer_wav_rtp", keysForArgv.answer_wav_rtp);
    }
  }
  if (trace && statCsvAbs) {
    argv.push(
      "-nostdin",
      "-trace_screen",
      "-trace_msg",
      "-trace_stat",
      "-stf",
      statCsvAbs,
      "-fd",
      "1",
    );
  }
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

/**
 * 是否向该订阅者推送某类实时数据（高并发时客户端可关闭以减轻带宽与渲染压力）。
 * @param {import('ws')} ws
 * @param {{ type?: string }} obj
 */
function wsAcceptsStreamMessage(ws, obj) {
  const t = obj?.type;
  if (t === "sip" && ws.receiveSip === false) return false;
  if (t === "stat" && ws.receiveStat === false) return false;
  return true;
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
    if (ws.readyState !== 1) continue;
    if (!wsAcceptsStreamMessage(ws, obj)) continue;
    ws.send(line);
  }
}

async function listScenarios(q) {
  let entries = [];
  try {
    entries = await fs.readdir(DATA_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const seen = new Map();
  const qLower = q ? String(q).toLowerCase() : "";

  for (const ent of entries) {
    if (ent.name === "csv") continue;

    if (ent.isDirectory() && isUuid(ent.name)) {
      const id = ent.name;
      try {
        const raw = await fs.readFile(scenarioMetaPath(id), "utf8");
        const m = JSON.parse(raw);
        if (qLower && !String(m.name).toLowerCase().includes(qLower)) continue;
        seen.set(id, {
          id,
          name: m.name,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
        });
      } catch {
        /* 目录存在但无 meta，忽略 */
      }
    }

    if (ent.isFile() && ent.name.endsWith(".meta.json")) {
      if (ent.name.endsWith(".csv.meta.json")) continue;
      const id = ent.name.replace(/\.meta\.json$/i, "");
      if (!isUuid(id)) continue;
      if (seen.has(id)) continue;
      try {
        const raw = await fs.readFile(legacyMetaPath(id), "utf8");
        const m = JSON.parse(raw);
        if (qLower && !String(m.name).toLowerCase().includes(qLower)) continue;
        seen.set(id, {
          id,
          name: m.name,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
        });
      } catch {
        /* ignore */
      }
    }
  }

  const out = [...seen.values()];
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out;
}

/** Multer / 上传校验错误 → JSON，避免生产环境只返回 HTML Internal Server Error */
function handleUploadErrors(err, req, res, next) {
  if (!err) return next();
  if (err instanceof multer.MulterError) {
    const isMedia = String(req.path || "").includes("/media");
    const maxBytes = isMedia ? MEDIA_MAX_BYTES : CSV_MAX_BYTES;
    const label = isMedia ? "媒体" : "CSV";
    if (err.code === "LIMIT_FILE_SIZE") {
      const maxMb = Math.max(1, Math.round(maxBytes / 1024 / 1024));
      return res.status(413).json({
        error: `${label} 文件过大，请控制在约 ${maxMb}MB 以内（可用 ${isMedia ? "MEDIA_MAX_BYTES" : "CSV_MAX_BYTES"} 调整上限）`,
      });
    }
    return res.status(400).json({ error: err.message || "上传失败" });
  }
  const msg = String(err?.message || err);
  if (msg.includes("仅支持")) {
    return res.status(400).json({ error: msg });
  }
  next(err);
}

function csvFileFilter(_req, file, cb) {
  const original = String(file.originalname || "").toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();
  if (original.endsWith(".csv")) {
    cb(null, true);
    return;
  }
  if (
    mime.includes("csv") ||
    mime.includes("excel") ||
    mime.includes("spreadsheet")
  ) {
    cb(null, true);
    return;
  }
  cb(new Error("仅支持 CSV 文件（请使用 .csv 扩展名）"));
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
    fileFilter: csvFileFilter,
  });
  const mediaUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MEDIA_MAX_BYTES },
    fileFilter: (_req, file, cb) => {
      const original = String(file.originalname || "").toLowerCase();
      if (
        original.endsWith(".wav") ||
        original.endsWith(".pcap") ||
        original.endsWith(".pcapng")
      ) {
        cb(null, true);
      } else {
        cb(new Error("仅支持 .wav / .pcap / .pcapng"));
      }
    },
  });
  app.use(cors());
  app.use(express.json({ limit: "8mb" }));

  function workerIngestToken() {
    return String(process.env.WORKER_INGEST_TOKEN || "").trim();
  }

  /** 编排器向 worker 推送场景/CSV 时校验；未设置环境变量则不校验（仅建议内网使用）。 */
  function requireWorkerToken(req, res, next) {
    const expected = workerIngestToken();
    if (!expected) return next();
    const auth = req.headers.authorization || "";
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (!m || String(m[1]).trim() !== expected) {
      return res.status(401).json({ error: "需要有效的 Worker 同步 Token" });
    }
    next();
  }

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, role: "worker" });
  });

  app.get("/api/bootstrap", (_req, res) => {
    res.json({ mode: "worker" });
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
      await fs.mkdir(scenarioDir(id), { recursive: true });
      await fs.writeFile(scenarioXmlPath(id), content, "utf8");
      await fs.writeFile(scenarioMetaPath(id), JSON.stringify(meta, null, 2), "utf8");
      res.status(201).json({ id, ...meta, content });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/scenarios/:id", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      await migrateLegacyScenarioIfNeeded(id);
      const raw = await fs.readFile(scenarioMetaPath(id), "utf8").catch(() => null);
      if (!raw) return res.status(404).json({ error: "不存在" });
      const m = JSON.parse(raw);
      const content = await fs.readFile(scenarioXmlPath(id), "utf8");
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
      const prev = await fs.readFile(scenarioMetaPath(id), "utf8").catch(() => null);
      if (!prev) return res.status(404).json({ error: "不存在" });
      const old = JSON.parse(prev);
      const now = new Date().toISOString();
      const meta = {
        name,
        createdAt: old.createdAt || now,
        updatedAt: now,
      };
      await migrateLegacyScenarioIfNeeded(id);
      await fs.mkdir(scenarioDir(id), { recursive: true });
      await fs.writeFile(scenarioXmlPath(id), content, "utf8");
      await fs.writeFile(scenarioMetaPath(id), JSON.stringify(meta, null, 2), "utf8");
      res.json({ id, ...meta, content });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.delete("/api/scenarios/:id", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      await fs.rm(scenarioDir(id), { recursive: true, force: true }).catch(() => {});
      await fs.unlink(legacyMetaPath(id)).catch(() => {});
      await fs.unlink(legacyXmlPath(id)).catch(() => {});
      res.status(204).end();
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/scenarios/:id/download", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      await migrateLegacyScenarioIfNeeded(id);
      const metaRaw = await fs.readFile(scenarioMetaPath(id), "utf8").catch(() => null);
      if (!metaRaw) return res.status(404).json({ error: "场景不存在" });
      const meta = JSON.parse(metaRaw);
      const xmlPath = scenarioXmlPath(id);
      try {
        await fs.access(xmlPath);
      } catch {
        return res.status(404).json({ error: "场景不存在" });
      }

      const zipName = `${String(meta.name || id)}.zip`;
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      );

      const archive = archiver("zip", { zlib: { level: 9 } });
      archive.on("error", (err) => {
        console.error("[scenarios/download]", id, err);
        if (!res.headersSent) {
          res.status(500).json({ error: String(err?.message || err) });
        } else {
          res.destroy(err);
        }
      });
      archive.pipe(res);
      archive.file(xmlPath, { name: SCENARIO_XML });

      const dir = scenarioDir(id);
      const names = await fs.readdir(dir);
      for (const n of names) {
        if (n === SCENARIO_XML || n === SCENARIO_META) continue;
        if (!isSafeMediaFilename(n)) continue;
        const fp = path.join(dir, n);
        const st = await fs.stat(fp);
        if (st.isFile()) archive.file(fp, { name: n });
      }

      await archive.finalize();
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/scenarios/:id/media", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      await migrateLegacyScenarioIfNeeded(id);
      try {
        await fs.access(scenarioMetaPath(id));
      } catch {
        return res.status(404).json({ error: "场景不存在" });
      }
      const dir = scenarioDir(id);
      const names = await fs.readdir(dir);
      const files = [];
      for (const n of names) {
        if (n === SCENARIO_XML || n === SCENARIO_META) continue;
        if (!isSafeMediaFilename(n)) continue;
        const fp = path.join(dir, n);
        const st = await fs.stat(fp);
        if (st.isFile()) {
          files.push({
            name: n,
            size: st.size,
            updatedAt: st.mtime.toISOString(),
          });
        }
      }
      files.sort((a, b) => a.name.localeCompare(b.name));
      res.json(files);
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/scenarios/:id/media/:filename", async (req, res) => {
    try {
      const { id, filename } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const safe = path.basename(String(filename || ""));
      if (!isSafeMediaFilename(safe)) {
        return res.status(400).json({ error: "非法文件名" });
      }
      await migrateLegacyScenarioIfNeeded(id);
      try {
        await fs.access(scenarioMetaPath(id));
      } catch {
        return res.status(404).json({ error: "场景不存在" });
      }
      const fp = path.join(scenarioDir(id), safe);
      await fs.access(fp);
      res.sendFile(path.resolve(fp));
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/scenarios/:id/media", mediaUpload.single("file"), async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const file = req.file;
      if (!file?.buffer?.length) return res.status(400).json({ error: "file 必填" });
      const safe = path.basename(String(file.originalname || "file"));
      if (!isSafeMediaFilename(safe)) {
        return res.status(400).json({ error: "非法文件名或扩展名" });
      }
      await migrateLegacyScenarioIfNeeded(id);
      try {
        await fs.access(scenarioMetaPath(id));
      } catch {
        return res.status(404).json({ error: "场景不存在" });
      }
      const dest = path.join(scenarioDir(id), safe);
      await fs.writeFile(dest, file.buffer);
      res.status(201).json({ name: safe, size: file.size });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.delete("/api/scenarios/:id/media/:filename", async (req, res) => {
    try {
      const { id, filename } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const safe = path.basename(String(filename || ""));
      if (!isSafeMediaFilename(safe)) {
        return res.status(400).json({ error: "非法文件名" });
      }
      await migrateLegacyScenarioIfNeeded(id);
      await fs.unlink(path.join(scenarioDir(id), safe)).catch(() => {});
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

  /** 编排器推送：创建或覆盖指定 UUID 的场景（与 catalog 侧 id 对齐） */
  app.put("/api/worker/scenarios/:id", requireWorkerToken, async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const name = String(req.body?.name || "").trim();
      const content = String(req.body?.content ?? "");
      if (!name) return res.status(400).json({ error: "name 必填" });
      if (!content.trim()) return res.status(400).json({ error: "content 不能为空" });
      const now = new Date().toISOString();
      let meta;
      const prev = await fs.readFile(scenarioMetaPath(id), "utf8").catch(() => null);
      if (prev) {
        const old = JSON.parse(prev);
        meta = {
          name,
          createdAt: old.createdAt || now,
          updatedAt: now,
        };
      } else {
        meta = { name, createdAt: now, updatedAt: now };
      }
      await migrateLegacyScenarioIfNeeded(id);
      await fs.mkdir(scenarioDir(id), { recursive: true });
      await fs.writeFile(scenarioXmlPath(id), content, "utf8");
      await fs.writeFile(scenarioMetaPath(id), JSON.stringify(meta, null, 2), "utf8");
      res.json({ id, ...meta, content });
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post(
    "/api/worker/scenarios/:id/media",
    requireWorkerToken,
    mediaUpload.single("file"),
    async (req, res) => {
      try {
        const { id } = req.params;
        if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
        const file = req.file;
        if (!file?.buffer?.length) return res.status(400).json({ error: "file 必填" });
        const safe = path.basename(String(file.originalname || "file"));
        if (!isSafeMediaFilename(safe)) {
          return res.status(400).json({ error: "非法文件名或扩展名" });
        }
        await migrateLegacyScenarioIfNeeded(id);
        try {
          await fs.access(scenarioMetaPath(id));
        } catch {
          return res.status(404).json({ error: "场景不存在" });
        }
        const dest = path.join(scenarioDir(id), safe);
        await fs.writeFile(dest, file.buffer);
        res.status(201).json({ name: safe, size: file.size });
      } catch (e) {
        res.status(500).json({ error: String(e?.message || e) });
      }
    },
  );

  /** 按固定 UUID 写入 CSV，便于与 catalog 的 csvId 一致 */
  app.put(
    "/api/worker/csvs/:id",
    requireWorkerToken,
    csvUpload.single("file"),
    async (req, res) => {
      try {
        const { id } = req.params;
        if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
        const file = req.file;
        if (!file || !file.buffer?.length) {
          return res.status(400).json({ error: "file 必填" });
        }
        const name = String(req.body?.name || file.originalname || "").trim();
        if (!name) return res.status(400).json({ error: "name 必填" });
        const now = new Date().toISOString();
        const prev = await fs.readFile(csvMetaPath(id), "utf8").catch(() => null);
        const meta = prev
          ? {
              ...JSON.parse(prev),
              name,
              size: file.size,
              updatedAt: now,
            }
          : {
              name,
              size: file.size,
              createdAt: now,
              updatedAt: now,
            };
        await fs.writeFile(csvPath(id), file.buffer);
        await fs.writeFile(csvMetaPath(id), JSON.stringify(meta, null, 2), "utf8");
        res.json({ id, ...meta });
      } catch (e) {
        res.status(500).json({ error: String(e?.message || e) });
      }
    },
  );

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

  app.get("/api/runs/:id/report", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const p = path.join(REPORTS_DIR, `${id}.json`);
      const raw = await fs.readFile(p, "utf8").catch(() => null);
      if (!raw) return res.status(404).json({ error: "报告不存在或尚未生成" });
      res.type("application/json").send(raw);
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/runs/:id/report.html", async (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const p = path.join(REPORTS_DIR, `${id}.html`);
      try {
        await fs.access(p);
      } catch {
        return res.status(404).type("text/plain").send("报告不存在或尚未生成");
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.sendFile(path.resolve(p));
    } catch (e) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/runs/:id/traces", (req, res) => {
    try {
      const { id } = req.params;
      if (!isUuid(id)) return res.status(400).json({ error: "非法 id" });
      const rec = runs.get(id);
      if (!rec) return res.status(404).json({ error: "run 不存在" });
      const a = rec.tracePaths;
      const logs =
        rec.sippPid != null
          ? traceLogsForPid(rec.scenarioCwd, rec.sippPid)
          : null;
      res.json({
        artifacts: {
          screen: logs?.screen ? path.basename(logs.screen) : null,
          messages: a?.messages ? path.basename(a.messages) : null,
          stat: a?.stat ? path.basename(a.stat) : null,
        },
      });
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
        await resolveScenarioXmlAbs(scenarioId);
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

      const scenarioXmlAbs = await resolveScenarioXmlAbs(scenarioId);
      const scenarioCwd = path.dirname(scenarioXmlAbs);

      let sippKeys = {};
      if (req.body?.sippKeys != null) {
        try {
          const parsed = parseSippKeysBody(req.body.sippKeys);
          sippKeys = await validateSippKeys(mode, parsed, scenarioCwd);
        } catch (e) {
          return res.status(400).json({ error: String(e?.message || e) });
        }
      }

      const runId = randomUUID();
      const trace = sippTraceEnabled();
      const statCsvAbs = trace ? path.resolve(statCsvPathForRun(scenarioCwd, runId)) : null;

      const argvFull = buildSippArgv({
        mode,
        uac: uac || {},
        csvAbsPath,
        localPort,
        trace,
        statCsvAbs,
        sippKeys,
      });
      const argv = argvFull.slice(1);

      /** @type {RunRecord} */
      const rec = {
        subscribers: new Set(),
        child: null,
        history: [],
        argv: argvFull,
        scenarioId,
        runMode: mode,
        startedAt: new Date().toISOString(),
        scenarioCwd,
        traceEnabled: Boolean(trace && statCsvAbs),
        tracePaths: { messages: null, stat: statCsvAbs },
        statHeaderLine: "",
        messagesRemain: "",
        statRemain: "",
        messagesOff: 0,
        statOff: 0,
        traceTimer: null,
        sippPid: null,
        reportJsonPath: null,
        reportHtmlPath: null,
        sippKeys: Object.keys(sippKeys).length ? sippKeys : null,
      };
      runs.set(runId, rec);
      activeRunId = runId;

      const child = spawn(argvFull[0], argv, {
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        cwd: scenarioCwd,
        env: process.env,
      });
      rec.child = child;
      rec.sippPid = child.pid ?? null;
      if (rec.traceEnabled && rec.sippPid) {
        const logs = traceLogsForPid(scenarioCwd, rec.sippPid);
        rec.tracePaths = {
          messages: logs.messages,
          stat: statCsvAbs,
        };
        startTraceTail(runId, rec);
      }

      broadcast(runId, { type: "start", argv: argvFull });

      const pump = (channel) => (chunk) => {
        const text = chunk.toString("utf8");
        broadcast(runId, { type: "line", channel, text });
      };
      child.stdout.on("data", pump("stdout"));
      child.stderr.on("data", pump("stderr"));

      let closeHandled = false;
      const handleClose = async (code, signal) => {
        if (closeHandled) return;
        closeHandled = true;
        stopTraceTail(rec);
        await tickTraceTail(runId, rec);
        broadcast(runId, {
          type: "exit",
          code: code ?? null,
          signal: signal ?? null,
        });
        if (activeRunId === runId) activeRunId = null;
        rec.child = null;
        try {
          await writeRunReport(runId, rec, code, signal);
        } catch (err) {
          console.error("writeRunReport", err);
        }
      };

      child.on("error", (err) => {
        broadcast(runId, {
          type: "line",
          channel: "stderr",
          text: `spawn error: ${err?.message || err}\n`,
        });
        void handleClose(1, null);
      });
      child.on("close", (code, signal) => {
        void handleClose(code, signal);
      });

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
      ws.receiveSip = true;
      ws.receiveStat = true;
      rec.subscribers.add(ws);
      for (const line of rec.history) {
        if (ws.readyState !== 1) continue;
        try {
          const obj = JSON.parse(line);
          if (!wsAcceptsStreamMessage(ws, obj)) continue;
        } catch {
          /* 非 JSON 历史行仍原样下发 */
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
        if (typeof data.receiveSip === "boolean") ws.receiveSip = data.receiveSip;
        if (typeof data.receiveStat === "boolean") ws.receiveStat = data.receiveStat;
      });
      ws.on("close", () => rec.subscribers.delete(ws));
    });
  });

  app.use(handleUploadErrors);
  app.use((err, req, res, _next) => {
    if (res.headersSent) return;
    console.error("[wellsipp]", req.method, req.path, err);
    res.status(500).json({ error: String(err?.message || err) || "服务器内部错误" });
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
