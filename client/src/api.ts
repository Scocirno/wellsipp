const API_BASE = "";

/** 编排器专用接口返回了 HTML（常见于 Vite 仍代理到 worker） */
const ORCH_PROXY_HINT =
  "若使用 npm run dev 联调编排器，请将环境变量 VITE_API_PROXY_TARGET 设为编排器地址（例如 http://127.0.0.1:17180）；默认 http://127.0.0.1:17080 为 worker，不含 /api/workers。";

async function readJsonBootstrap(res: Response): Promise<BootstrapResponse> {
  const text = await res.text();
  const trimmed = text.trimStart();
  if (!res.ok) return { mode: "worker" };
  if (trimmed.startsWith("<")) {
    return { mode: "worker" };
  }
  try {
    return JSON.parse(text) as BootstrapResponse;
  } catch {
    return { mode: "worker" };
  }
}

async function readJsonStrict<T>(res: Response, label: string): Promise<T> {
  const text = await res.text();
  const trimmed = text.trimStart();
  if (!res.ok) {
    let msg = text.slice(0, 400);
    try {
      const j = JSON.parse(text) as { error?: string };
      if (j?.error) msg = j.error;
    } catch {
      /* 保持 msg */
    }
    throw new Error(msg || res.statusText);
  }
  if (trimmed.startsWith("<")) {
    throw new Error(`${label}：${ORCH_PROXY_HINT}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${label}：响应不是合法 JSON`);
  }
}

export type BootstrapResponse =
  | { mode: "worker" }
  | {
      mode: "orchestrator";
      workers: { id: string; name: string }[];
      catalogBaseUrl?: string;
    };

export async function fetchBootstrap(init?: RequestInit): Promise<BootstrapResponse> {
  try {
    const res = await fetch(`${API_BASE}/api/bootstrap`, init);
    return await readJsonBootstrap(res);
  } catch {
    return { mode: "worker" };
  }
}

export type ScenarioMeta = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
};

export type ScenarioDetail = ScenarioMeta & { content: string };

export async function fetchScenarios(q?: string): Promise<ScenarioMeta[]> {
  const url = new URL(`${API_BASE}/api/scenarios`, window.location.origin);
  if (q?.trim()) url.searchParams.set("q", q.trim());
  const res = await fetch(url.toString());
  const text = await res.text();
  if (!res.ok) throw new Error(text.slice(0, 400));
  return JSON.parse(text) as ScenarioMeta[];
}

export async function getScenario(id: string): Promise<ScenarioDetail> {
  const res = await fetch(`${API_BASE}/api/scenarios/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function createScenario(body: {
  name: string;
  content: string;
}): Promise<ScenarioDetail> {
  const res = await fetch(`${API_BASE}/api/scenarios`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function updateScenario(
  id: string,
  body: { name: string; content: string },
): Promise<ScenarioDetail> {
  const res = await fetch(`${API_BASE}/api/scenarios/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function deleteScenario(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/scenarios/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await res.text());
}

export type CsvMeta = {
  id: string;
  name: string;
  size: number;
  createdAt: string;
  updatedAt: string;
};

export async function fetchCsvs(q?: string): Promise<CsvMeta[]> {
  const url = new URL(`${API_BASE}/api/csvs`, window.location.origin);
  if (q?.trim()) url.searchParams.set("q", q.trim());
  const res = await fetch(url.toString());
  const text = await res.text();
  if (!res.ok) throw new Error(text.slice(0, 400));
  return JSON.parse(text) as CsvMeta[];
}

function parseApiErrorBody(text: string, status: number): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const j = JSON.parse(trimmed) as { error?: string };
      if (j?.error) return j.error;
    } catch {
      /* ignore */
    }
  }
  if (trimmed.startsWith("<")) {
    if (/Internal Server Error/i.test(trimmed)) {
      return "上传失败（服务器内部错误）。常见原因：文件超过大小上限、文件类型不被接受，或目录服务异常；请查看容器日志。";
    }
    const pre = trimmed.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
    if (pre?.[1]) {
      const plain = pre[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (plain && !/^Internal Server Error$/i.test(plain)) return plain.slice(0, 400);
    }
    return `上传失败（HTTP ${status}）`;
  }
  return text.slice(0, 400) || `HTTP ${status}`;
}

export async function uploadCsv(file: File, name?: string): Promise<CsvMeta> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("name", (name || file.name).trim());
  const res = await fetch(`${API_BASE}/api/csvs`, {
    method: "POST",
    body: fd,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(parseApiErrorBody(text, res.status));
  return JSON.parse(text) as CsvMeta;
}

export async function deleteCsv(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/csvs/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await res.text());
}

export function csvDownloadUrl(id: string): string {
  return `${API_BASE}/api/csvs/${encodeURIComponent(id)}/download`;
}

export function scenarioDownloadUrl(id: string): string {
  return `${API_BASE}/api/scenarios/${encodeURIComponent(id)}/download`;
}

export type ScenarioMediaFile = {
  name: string;
  size: number;
  updatedAt: string;
};

export async function fetchScenarioMedia(id: string): Promise<ScenarioMediaFile[]> {
  const res = await fetch(`${API_BASE}/api/scenarios/${encodeURIComponent(id)}/media`);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function uploadScenarioMedia(id: string, file: File): Promise<void> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${API_BASE}/api/scenarios/${encodeURIComponent(id)}/media`, {
    method: "POST",
    body: fd,
  });
  if (!res.ok) throw new Error(await res.text());
}

export async function deleteScenarioMedia(id: string, filename: string): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/scenarios/${encodeURIComponent(id)}/media/${encodeURIComponent(filename)}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(await res.text());
}

export type RunMode = "uac" | "uas";

export type StartRunBody = {
  scenarioId: string;
  csvId?: string;
  localPort?: number;
  mode: RunMode;
  /** 快速模式：SIPp -key 占位符（平台固定字段名） */
  sippKeys?: Record<string, string>;
  uac?: {
    target: string;
    maxCalls: number;
    intervalSec: number;
    callsPerInterval: number;
    maxConcurrent: number;
  };
};

export type StartRunResponse = { runId: string };

export async function startRun(body: StartRunBody): Promise<StartRunResponse> {
  const res = await fetch(`${API_BASE}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function stopRun(runId: string): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/runs/${encodeURIComponent(runId)}/stop`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error(await res.text());
}

export type ActiveRunResponse = { activeRunId: string | null };

export async function getActiveRun(): Promise<ActiveRunResponse> {
  const res = await fetch(`${API_BASE}/api/runs/active`);
  const text = await res.text();
  if (!res.ok) throw new Error(text.slice(0, 400));
  return JSON.parse(text) as ActiveRunResponse;
}

export function runStreamWebSocketUrl(runId: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${API_BASE}/api/runs/${encodeURIComponent(runId)}/stream`;
}

export type RunReport = {
  runId: string;
  scenarioId: string;
  mode: string;
  startedAt: string;
  endedAt: string;
  argv: string[];
  sippKeys?: Record<string, string>;
  exit: { code: number | null; signal: string | null };
  artifacts?: {
    statCsv: string;
    screenLog: string;
    messagesLog: string;
  };
  summary: Record<string, unknown>;
};

export async function fetchRunReport(runId: string): Promise<RunReport> {
  const res = await fetch(
    `${API_BASE}/api/runs/${encodeURIComponent(runId)}/report`,
  );
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<RunReport>;
}

export function runReportHtmlUrl(runId: string): string {
  return `${API_BASE}/api/runs/${encodeURIComponent(runId)}/report.html`;
}

export type CampaignWorkerResult = {
  workerId: string;
  workerName?: string;
  phase: string;
  error: string | null;
  runId: string | null;
};

export type CampaignDetail = {
  campaignId: string;
  createdAt: string;
  spec: Record<string, unknown>;
  workers: CampaignWorkerResult[];
};

export type StartCampaignBody = StartRunBody & {
  workerIds: string[];
};

export async function startCampaign(
  body: StartCampaignBody,
): Promise<{ campaignId: string; workers: CampaignWorkerResult[] }> {
  const res = await fetch(`${API_BASE}/api/campaigns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function stopCampaign(campaignId: string, workerId?: string): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/campaigns/${encodeURIComponent(campaignId)}/stop`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(workerId ? { workerId } : {}),
    },
  );
  if (!res.ok) throw new Error(await res.text());
}

export async function getCampaign(campaignId: string): Promise<CampaignDetail> {
  const res = await fetch(`${API_BASE}/api/campaigns/${encodeURIComponent(campaignId)}`);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function getActiveCampaign(): Promise<CampaignDetail | null> {
  const res = await fetch(`${API_BASE}/api/campaigns/active`);
  const text = await res.text();
  if (!res.ok) {
    return null;
  }
  const j = JSON.parse(text) as unknown;
  if (!(j as { campaignId?: string })?.campaignId) return null;
  return j as CampaignDetail;
}

export function campaignStreamWebSocketUrl(campaignId: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${API_BASE}/api/campaigns/${encodeURIComponent(campaignId)}/stream`;
}

export async function fetchCampaignWorkerReport(
  campaignId: string,
  workerId: string,
): Promise<RunReport> {
  const res = await fetch(
    `${API_BASE}/api/campaigns/${encodeURIComponent(campaignId)}/workers/${encodeURIComponent(workerId)}/report`,
  );
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<RunReport>;
}

export function campaignWorkerReportHtmlUrl(campaignId: string, workerId: string): string {
  return `${API_BASE}/api/campaigns/${encodeURIComponent(campaignId)}/workers/${encodeURIComponent(workerId)}/report.html`;
}

/** 编排器 worker 维护页：GET /api/workers（不含 token 明文） */
export type OrchestratorWorkerAdmin = {
  id: string;
  name: string;
  baseUrl: string;
  tokenSet: boolean;
};

export async function fetchOrchestratorWorkers(init?: RequestInit): Promise<OrchestratorWorkerAdmin[]> {
  const res = await fetch(`${API_BASE}/api/workers`, init);
  return readJsonStrict(res, "GET /api/workers");
}

export async function putOrchestratorWorkers(
  workers: { id: string; name: string; baseUrl: string; token: string }[],
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/workers`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(workers),
  });
  await readJsonStrict(res, "PUT /api/workers");
}
