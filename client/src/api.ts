const API_BASE = "";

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
  if (!res.ok) throw new Error(await res.text());
  return res.json();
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
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function uploadCsv(file: File, name?: string): Promise<CsvMeta> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("name", (name || file.name).trim());
  const res = await fetch(`${API_BASE}/api/csvs`, {
    method: "POST",
    body: fd,
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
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
  if (!res.ok) throw new Error(await res.text());
  return res.json();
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
