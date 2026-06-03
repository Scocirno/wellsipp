import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Radio,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Tabs,
  Typography,
  message,
} from "antd";
import {
  campaignStreamWebSocketUrl,
  campaignWorkerReportHtmlUrl,
  fetchBootstrap,
  fetchCampaignWorkerReport,
  fetchCsvs,
  fetchRunReport,
  fetchScenarioMedia,
  fetchScenarios,
  getActiveCampaign,
  getActiveRun,
  runReportHtmlUrl,
  runStreamWebSocketUrl,
  startCampaign,
  startRun,
  stopCampaign,
  stopRun,
  type BootstrapResponse,
  type CsvMeta,
  type RunMode,
  type RunReport,
  type ScenarioMeta,
  type StartRunBody,
} from "../api";

const MAX_CONSOLE_LINES = 2000;
const MAX_SIP_LINES = 5000;
const MAX_STAT_LINES = 1500;

const QUICK_SCENARIO_UAC = "simple-uac";
const QUICK_SCENARIO_UAS = "simple-uas";

const HOSTNAME_RE =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

const localPortRules = [
  {
    validator: async (_: unknown, value: unknown) => {
      if (value === undefined || value === null || value === "") return;
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new Error("端口范围必须是 1-65535");
      }
    },
  },
];

const optionalDomainRules = [
  {
    validator: async (_: unknown, value: unknown) => {
      const s = String(value ?? "").trim();
      if (!s) return;
      if (!HOSTNAME_RE.test(s)) {
        throw new Error("域名格式无效");
      }
    },
  },
];

const RTP_CODEC_OPTIONS = [
  { label: "PCMU", value: "0,PCMU/8000" },
  { label: "PCMA", value: "8,PCMA/8000" },
] as const;
const DEFAULT_RTP_CODEC = "8,PCMA/8000";

function buildQuickSippKeysUac(v: {
  caller_user: string;
  caller_domain?: string;
  callee_user: string;
  callee_domain?: string;
  play_wav: string;
  play_wav_loop?: number;
  play_wav_codec?: string;
  call_min_ms: number;
  call_max_ms: number;
}): Record<string, string> {
  const keys: Record<string, string> = {
    caller_user: v.caller_user.trim(),
    callee_user: v.callee_user.trim(),
    play_wav: v.play_wav,
    play_wav_codec: v.play_wav_codec || DEFAULT_RTP_CODEC,
    call_min_ms: String(Math.floor(Number(v.call_min_ms))),
    call_max_ms: String(Math.floor(Number(v.call_max_ms))),
  };
  const cd = v.caller_domain?.trim();
  const dd = v.callee_domain?.trim();
  if (cd) keys.caller_domain = cd;
  if (dd) keys.callee_domain = dd;
  if (v.play_wav_loop != null && !Number.isNaN(Number(v.play_wav_loop))) {
    keys.play_wav_loop = String(Math.floor(Number(v.play_wav_loop)));
  }
  return keys;
}

function buildQuickSippKeysUas(v: {
  ring_min_ms: number;
  ring_max_ms: number;
  answer_min_ms: number;
  answer_max_ms: number;
  ring_wav: string;
  answer_wav: string;
  answer_wav_loop?: number;
  ring_wav_codec?: string;
  answer_wav_codec?: string;
}): Record<string, string> {
  const keys: Record<string, string> = {
    ring_min_ms: String(Math.floor(Number(v.ring_min_ms))),
    ring_max_ms: String(Math.floor(Number(v.ring_max_ms))),
    answer_min_ms: String(Math.floor(Number(v.answer_min_ms))),
    answer_max_ms: String(Math.floor(Number(v.answer_max_ms))),
    ring_wav: v.ring_wav,
    answer_wav: v.answer_wav,
    ring_wav_codec: v.ring_wav_codec || DEFAULT_RTP_CODEC,
    answer_wav_codec: v.answer_wav_codec || DEFAULT_RTP_CODEC,
  };
  if (v.answer_wav_loop != null && !Number.isNaN(Number(v.answer_wav_loop))) {
    keys.answer_wav_loop = String(Math.floor(Number(v.answer_wav_loop)));
  }
  return keys;
}

type WsPayload =
  | { type: "line"; channel: "stdout" | "stderr"; text: string }
  | { type: "exit"; code: number | null; signal?: string | null }
  | { type: "start"; argv: string[] }
  | { type: "sip"; text: string }
  | { type: "stat"; text: string }
  | {
      type: "metrics";
      currentCall: number;
      successfulCall: string;
      failedCall: string;
      incomingCall: string;
      outgoingCall: string;
      callRate: string;
    };

type MuxEnvelope = {
  type: "mux";
  workerId: string;
  workerName?: string;
  runId: string | null;
  msg: WsPayload;
};

function prefsPayload(receiveSip: boolean, receiveStat: boolean) {
  return JSON.stringify({
    type: "prefs",
    receiveSip,
    receiveStat,
  });
}

function pushCapped(prev: string[], line: string, max: number): string[] {
  const next = prev.concat(line);
  if (next.length > max) return next.slice(next.length - max);
  return next;
}

async function pollRunReport(runId: string): Promise<RunReport | null> {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      return await fetchRunReport(runId);
    } catch {
      /* 报告可能尚未落盘 */
    }
  }
  return null;
}

async function pollCampaignWorkerReport(
  campaignId: string,
  workerId: string,
): Promise<RunReport | null> {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      return await fetchCampaignWorkerReport(campaignId, workerId);
    } catch {
      /* ignore */
    }
  }
  return null;
}

type WorkerBuffers = {
  console: string[];
  sip: string[];
  stat: string[];
};

const emptyBuffers = (): WorkerBuffers => ({
  console: [],
  sip: [],
  stat: [],
});

export default function RunPage() {
  const [deployMode, setDeployMode] = useState<"loading" | "worker" | "orchestrator">("loading");
  const [orchWorkers, setOrchWorkers] = useState<{ id: string; name: string }[]>([]);

  const [scenarios, setScenarios] = useState<ScenarioMeta[]>([]);
  const [csvs, setCsvs] = useState<CsvMeta[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [csvLoading, setCsvLoading] = useState(false);
  const [runPageTab, setRunPageTab] = useState<"quick" | "advanced">("quick");
  const [mode, setMode] = useState<RunMode>("uac");
  const [quickMode, setQuickMode] = useState<RunMode>("uac");
  const [quickUacMedia, setQuickUacMedia] = useState<string[]>([]);
  const [quickUasMedia, setQuickUasMedia] = useState<string[]>([]);
  const [quickMediaLoading, setQuickMediaLoading] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [consoleLines, setConsoleLines] = useState<string[]>([]);
  const [sipLines, setSipLines] = useState<string[]>([]);
  const [statLines, setStatLines] = useState<string[]>([]);
  const [workerBuffers, setWorkerBuffers] = useState<Record<string, WorkerBuffers>>({});
  const [logWorkerFilter, setLogWorkerFilter] = useState<string>("all");
  const [metrics, setMetrics] = useState<{
    currentCall: number;
    successfulCall: string;
    failedCall: string;
    incomingCall: string;
    outgoingCall: string;
    callRate: string;
  } | null>(null);
  const [metricsByWorker, setMetricsByWorker] = useState<
    Record<
      string,
      {
        currentCall: number;
        successfulCall: string;
        failedCall: string;
        incomingCall: string;
        outgoingCall: string;
        callRate: string;
      }
    >
  >({});
  const [report, setReport] = useState<RunReport | null>(null);
  const [reportsByWorker, setReportsByWorker] = useState<Record<string, RunReport | null>>({});
  const [receiveSipStream, setReceiveSipStream] = useState(true);
  const [receiveStatStream, setReceiveStatStream] = useState(true);
  const wsRef = useRef<WebSocket | null>(null);
  const receiveSipRef = useRef(true);
  const receiveStatRef = useRef(true);
  /** 仍等待 exit 事件的 worker（有 runId 的） */
  const pendingExitWorkersRef = useRef<Set<string>>(new Set());
  const [form] = Form.useForm<{
    scenarioId: string;
    csvId?: string;
    localPort?: number;
    target: string;
    maxCalls: number;
    intervalSec: number;
    callsPerInterval: number;
    maxConcurrent: number;
    workerIds?: string[];
  }>();

  const [quickForm] = Form.useForm<{
    caller_user: string;
    caller_domain?: string;
    callee_user: string;
    callee_domain?: string;
    play_wav?: string;
    play_wav_loop?: number;
    play_wav_codec?: string;
    call_min_ms: number;
    call_max_ms: number;
    ring_min_ms: number;
    ring_max_ms: number;
    answer_min_ms: number;
    answer_max_ms: number;
    ring_wav?: string;
    answer_wav?: string;
    answer_wav_loop?: number;
    ring_wav_codec?: string;
    answer_wav_codec?: string;
    target: string;
    maxCalls: number;
    intervalSec: number;
    callsPerInterval: number;
    maxConcurrent: number;
    csvId?: string;
    localPort?: number;
    workerIds?: string[];
  }>();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const b: BootstrapResponse = await fetchBootstrap();
      if (cancelled) return;
      if (b.mode === "orchestrator" && Array.isArray(b.workers)) {
        setDeployMode("orchestrator");
        setOrchWorkers(b.workers);
      } else {
        setDeployMode("worker");
        setOrchWorkers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadScenarios = useCallback(async () => {
    setLoadingList(true);
    try {
      const list = await fetchScenarios();
      setScenarios(list);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载脚本列表失败");
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadScenarios();
  }, [loadScenarios]);

  const loadCsvs = useCallback(async () => {
    setCsvLoading(true);
    try {
      const list = await fetchCsvs();
      setCsvs(list);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载 CSV 列表失败");
    } finally {
      setCsvLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCsvs();
  }, [loadCsvs]);

  const appendConsole = useCallback((line: string) => {
    setConsoleLines((prev) => pushCapped(prev, line, MAX_CONSOLE_LINES));
  }, []);

  const appendConsoleWorker = useCallback((workerId: string, workerName: string, line: string) => {
    const label = workerName || workerId;
    setWorkerBuffers((prev) => {
      const b = prev[workerId] || emptyBuffers();
      return {
        ...prev,
        [workerId]: {
          ...b,
          console: pushCapped(b.console, `[${label}] ${line}`, MAX_CONSOLE_LINES),
        },
      };
    });
  }, []);

  const appendSipWorker = useCallback((workerId: string, line: string) => {
    setWorkerBuffers((prev) => {
      const b = prev[workerId] || emptyBuffers();
      return {
        ...prev,
        [workerId]: {
          ...b,
          sip: pushCapped(b.sip, line, MAX_SIP_LINES),
        },
      };
    });
  }, []);

  const appendStatWorker = useCallback((workerId: string, line: string) => {
    setWorkerBuffers((prev) => {
      const b = prev[workerId] || emptyBuffers();
      return {
        ...prev,
        [workerId]: {
          ...b,
          stat: pushCapped(b.stat, line, MAX_STAT_LINES),
        },
      };
    });
  }, []);

  const disconnectWs = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  useEffect(() => {
    receiveSipRef.current = receiveSipStream;
  }, [receiveSipStream]);

  useEffect(() => {
    receiveStatRef.current = receiveStatStream;
  }, [receiveStatStream]);

  const sendStreamPrefs = useCallback((ws: WebSocket) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(prefsPayload(receiveSipRef.current, receiveStatRef.current));
  }, []);

  const handlePayload = useCallback(
    (data: WsPayload, opts?: { runIdForReport?: string }) => {
      if (data.type === "line") {
        const prefix = data.channel === "stderr" ? "[stderr] " : "";
        const lines = data.text.replace(/\r$/, "").split("\n");
        for (const line of lines) {
          if (line.length) appendConsole(prefix + line);
        }
      } else if (data.type === "start") {
        appendConsole(`# 命令: ${data.argv.join(" ")}`);
      } else if (data.type === "sip") {
        setSipLines((prev) => pushCapped(prev, data.text, MAX_SIP_LINES));
      } else if (data.type === "stat") {
        setStatLines((prev) => pushCapped(prev, data.text, MAX_STAT_LINES));
      } else if (data.type === "metrics") {
        setMetrics({
          currentCall: data.currentCall,
          successfulCall: data.successfulCall,
          failedCall: data.failedCall,
          incomingCall: data.incomingCall,
          outgoingCall: data.outgoingCall,
          callRate: data.callRate,
        });
      } else if (data.type === "exit") {
        appendConsole(`# 进程结束 code=${data.code ?? "null"} signal=${data.signal ?? ""}`);
        setRunning(false);
        void (async () => {
          const id = opts?.runIdForReport;
          if (id) {
            const rpt = await pollRunReport(id);
            if (rpt) setReport(rpt);
            else message.warning("报告暂未生成，可稍后刷新页面重试");
          }
        })();
        disconnectWs();
      }
    },
    [appendConsole, disconnectWs],
  );

  const handleMux = useCallback(
    (env: MuxEnvelope, cid: string) => {
      const { workerId, workerName, msg } = env;
      if (msg.type === "line") {
        const prefix = msg.channel === "stderr" ? "[stderr] " : "";
        const lines = msg.text.replace(/\r$/, "").split("\n");
        for (const line of lines) {
          if (line.length) appendConsoleWorker(workerId, workerName || workerId, prefix + line);
        }
      } else if (msg.type === "start") {
        appendConsoleWorker(workerId, workerName || workerId, `# 命令: ${msg.argv.join(" ")}`);
      } else if (msg.type === "sip") {
        appendSipWorker(workerId, msg.text);
      } else if (msg.type === "stat") {
        appendStatWorker(workerId, msg.text);
      } else if (msg.type === "metrics") {
        setMetricsByWorker((prev) => ({
          ...prev,
          [workerId]: {
            currentCall: msg.currentCall,
            successfulCall: msg.successfulCall,
            failedCall: msg.failedCall,
            incomingCall: msg.incomingCall,
            outgoingCall: msg.outgoingCall,
            callRate: msg.callRate,
          },
        }));
      } else if (msg.type === "exit") {
        appendConsoleWorker(
          workerId,
          workerName || workerId,
          `# 进程结束 code=${msg.code ?? "null"} signal=${msg.signal ?? ""}`,
        );
        void (async () => {
          const rpt = await pollCampaignWorkerReport(cid, workerId);
          setReportsByWorker((prev) => ({ ...prev, [workerId]: rpt }));
        })();
        pendingExitWorkersRef.current.delete(workerId);
        if (pendingExitWorkersRef.current.size === 0) {
          setRunning(false);
          disconnectWs();
        }
      }
    },
    [appendConsoleWorker, appendSipWorker, appendStatWorker, disconnectWs],
  );

  const connectWs = useCallback(
    (id: string) => {
      disconnectWs();
      const url = runStreamWebSocketUrl(id);
      const ws = new WebSocket(url);
      wsRef.current = ws;
      ws.onopen = () => {
        sendStreamPrefs(ws);
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data)) as WsPayload;
          handlePayload(data, { runIdForReport: id });
        } catch {
          appendConsole(String(ev.data));
        }
      };
      ws.onerror = () => {
        message.error("日志连接异常");
      };
      ws.onclose = () => {
        wsRef.current = null;
      };
    },
    [appendConsole, disconnectWs, handlePayload, sendStreamPrefs],
  );

  const connectCampaignWs = useCallback(
    (cid: string) => {
      disconnectWs();
      const url = campaignStreamWebSocketUrl(cid);
      const ws = new WebSocket(url);
      wsRef.current = ws;
      ws.onopen = () => {
        sendStreamPrefs(ws);
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data)) as MuxEnvelope | WsPayload;
          if (data && typeof data === "object" && data.type === "mux") {
            handleMux(data as MuxEnvelope, cid);
          }
        } catch {
          appendConsole(String(ev.data));
        }
      };
      ws.onerror = () => {
        message.error("编排日志连接异常");
      };
      ws.onclose = () => {
        wsRef.current = null;
      };
    },
    [appendConsole, disconnectWs, handleMux, sendStreamPrefs],
  );

  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      sendStreamPrefs(ws);
    }
  }, [receiveSipStream, receiveStatStream, sendStreamPrefs]);

  useEffect(() => {
    return () => disconnectWs();
  }, [disconnectWs]);

  const syncActive = useCallback(async () => {
    try {
      if (deployMode === "orchestrator") {
        const cap = await getActiveCampaign();
        if (cap?.campaignId) {
          setCampaignId(cap.campaignId);
          pendingExitWorkersRef.current = new Set(
            cap.workers.filter((w) => w.runId && w.running).map((w) => w.workerId),
          );
          setRunning(pendingExitWorkersRef.current.size > 0);
          connectCampaignWs(cap.campaignId);
        }
        return;
      }
      if (deployMode === "worker") {
        const { activeRunId } = await getActiveRun();
        if (activeRunId) {
          setRunId(activeRunId);
          setRunning(true);
          connectWs(activeRunId);
        }
      }
    } catch {
      /* ignore */
    }
  }, [connectCampaignWs, connectWs, deployMode]);

  useEffect(() => {
    if (deployMode === "loading") return;
    void syncActive();
  }, [deployMode, syncActive]);

  const simpleUacId = useMemo(
    () => scenarios.find((s) => s.name === QUICK_SCENARIO_UAC)?.id ?? null,
    [scenarios],
  );
  const simpleUasId = useMemo(
    () => scenarios.find((s) => s.name === QUICK_SCENARIO_UAS)?.id ?? null,
    [scenarios],
  );

  const quickScenarioReady =
    quickMode === "uac" ? Boolean(simpleUacId) : Boolean(simpleUasId);

  const loadQuickMedia = useCallback(async () => {
    const id = quickMode === "uac" ? simpleUacId : simpleUasId;
    if (!id) {
      if (quickMode === "uac") setQuickUacMedia([]);
      else setQuickUasMedia([]);
      return;
    }
    setQuickMediaLoading(true);
    try {
      const files = await fetchScenarioMedia(id);
      const wavs = files
        .map((f) => f.name)
        .filter((n) => n.toLowerCase().endsWith(".wav"));
      if (quickMode === "uac") {
        setQuickUacMedia(wavs);
        if (wavs.length === 1) {
          quickForm.setFieldValue("play_wav", wavs[0]);
        }
      } else {
        setQuickUasMedia(wavs);
        if (wavs.length === 1) {
          quickForm.setFieldsValue({ ring_wav: wavs[0], answer_wav: wavs[0] });
        }
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载音频列表失败");
    } finally {
      setQuickMediaLoading(false);
    }
  }, [quickForm, quickMode, simpleUacId, simpleUasId]);

  useEffect(() => {
    if (runPageTab !== "quick") return;
    void loadQuickMedia();
  }, [runPageTab, loadQuickMedia]);

  const quickWavOptions = useMemo(() => {
    const list = quickMode === "uac" ? quickUacMedia : quickUasMedia;
    return list.map((n) => ({ value: n, label: n }));
  }, [quickMode, quickUacMedia, quickUasMedia]);

  const scenarioOptions = useMemo(
    () =>
      scenarios.map((s) => ({
        value: s.id,
        label: s.name,
      })),
    [scenarios],
  );
  const csvOptions = useMemo(
    () =>
      csvs.map((c) => ({
        value: c.id,
        label: `${c.name} (${(c.size / 1024).toFixed(1)} KB)`,
      })),
    [csvs],
  );

  const workerOptions = useMemo(
    () =>
      orchWorkers.map((w) => ({
        value: w.id,
        label: w.name?.trim() ? w.name.trim() : "（未命名）",
      })),
    [orchWorkers],
  );

  const displayedConsole = useMemo(() => {
    if (deployMode !== "orchestrator") return consoleLines;
    if (logWorkerFilter === "all") {
      return orchWorkers.flatMap((w) => workerBuffers[w.id]?.console || []);
    }
    return workerBuffers[logWorkerFilter]?.console || [];
  }, [consoleLines, deployMode, logWorkerFilter, orchWorkers, workerBuffers]);

  const displayedSip = useMemo(() => {
    if (deployMode !== "orchestrator") return sipLines;
    if (logWorkerFilter === "all") {
      return orchWorkers.flatMap((w) => workerBuffers[w.id]?.sip || []);
    }
    return workerBuffers[logWorkerFilter]?.sip || [];
  }, [deployMode, logWorkerFilter, orchWorkers, sipLines, workerBuffers]);

  const displayedStat = useMemo(() => {
    if (deployMode !== "orchestrator") return statLines;
    if (logWorkerFilter === "all") {
      return orchWorkers.flatMap((w) => workerBuffers[w.id]?.stat || []);
    }
    return workerBuffers[logWorkerFilter]?.stat || [];
  }, [deployMode, logWorkerFilter, orchWorkers, statLines, workerBuffers]);

  const displayedMetrics = useMemo(() => {
    if (deployMode !== "orchestrator") return metrics;
    if (logWorkerFilter === "all") {
      const first = orchWorkers.map((w) => metricsByWorker[w.id]).find(Boolean);
      return first || null;
    }
    return metricsByWorker[logWorkerFilter] || null;
  }, [deployMode, logWorkerFilter, metrics, metricsByWorker, orchWorkers]);

  const launchRun = async (body: StartRunBody, workerIds?: string[]) => {
    setConsoleLines([]);
    setSipLines([]);
    setStatLines([]);
    setWorkerBuffers({});
    setMetrics(null);
    setMetricsByWorker({});
    setReport(null);
    setReportsByWorker({});

    if (deployMode === "orchestrator") {
      const wids = workerIds || [];
      if (!wids.length) {
        message.warning("请至少选择一台 worker");
        return;
      }
      const { campaignId: cid, workers } = await startCampaign({
        ...body,
        workerIds: wids,
      });
      setCampaignId(cid);
      setRunId(null);
      pendingExitWorkersRef.current = new Set(
        workers.filter((x) => x.runId).map((x) => x.workerId),
      );
      setRunning(pendingExitWorkersRef.current.size > 0);
      connectCampaignWs(cid);
      const failed = workers.filter((w) => w.phase === "failed");
      if (failed.length) {
        message.warning(
          `部分 worker 未成功：${failed.map((f) => `${f.workerId}: ${f.error || "unknown"}`).join("；")}`,
        );
      } else {
        message.success("已向所选 worker 下发任务（尽力而为）");
      }
      return;
    }

    const { runId: id } = await startRun(body);
    setRunId(id);
    setCampaignId(null);
    setRunning(true);
    connectWs(id);
    message.success("已启动 SIPp");
  };

  const onStartAdvanced = async () => {
    try {
      const v = await form.validateFields();
      if (mode === "uac" && !v.target?.trim()) {
        message.warning("请填写目标地址");
        return;
      }
      if (deployMode === "orchestrator" && !(v.workerIds || []).length) {
        message.warning("请至少选择一台 worker");
        return;
      }

      const body: StartRunBody =
        mode === "uac"
          ? {
              scenarioId: v.scenarioId,
              csvId: v.csvId || undefined,
              localPort: v.localPort ? Number(v.localPort) : undefined,
              mode: "uac",
              uac: {
                target: v.target.trim(),
                maxCalls: Number(v.maxCalls),
                intervalSec: Number(v.intervalSec),
                callsPerInterval: Number(v.callsPerInterval),
                maxConcurrent: Number(v.maxConcurrent),
              },
            }
          : {
              scenarioId: v.scenarioId,
              csvId: v.csvId || undefined,
              localPort: v.localPort ? Number(v.localPort) : undefined,
              mode: "uas",
            };

      await launchRun(body, v.workerIds);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "启动失败");
    }
  };

  const onStartQuick = async () => {
    try {
      const scenarioId = quickMode === "uac" ? simpleUacId : simpleUasId;
      if (!scenarioId) {
        message.warning(
          `请先在脚本管理页上传名为 ${quickMode === "uac" ? QUICK_SCENARIO_UAC : QUICK_SCENARIO_UAS} 的场景`,
        );
        return;
      }

      const v = await quickForm.validateFields();
      if (quickMode === "uac") {
        if (!v.target?.trim()) {
          message.warning("请填写目标地址");
          return;
        }
        const callMax = Number(v.call_max_ms);
        const callMin = Number(v.call_min_ms);
        if (callMax < callMin) {
          message.warning("通话最大时长不能小于最小时长");
          return;
        }
      } else {
        const ringMax = Number(v.ring_max_ms);
        const ringMin = Number(v.ring_min_ms);
        const ansMax = Number(v.answer_max_ms);
        const ansMin = Number(v.answer_min_ms);
        if (ringMax < ringMin) {
          message.warning("振铃最大时长不能小于最小时长");
          return;
        }
        if (ansMax < ansMin) {
          message.warning("接通最大时长不能小于最小时长");
          return;
        }
      }
      if (deployMode === "orchestrator" && !(v.workerIds || []).length) {
        message.warning("请至少选择一台 worker");
        return;
      }

      const sippKeys =
        quickMode === "uac"
          ? buildQuickSippKeysUac(v as Parameters<typeof buildQuickSippKeysUac>[0])
          : buildQuickSippKeysUas(v as Parameters<typeof buildQuickSippKeysUas>[0]);

      const body: StartRunBody =
        quickMode === "uac"
          ? {
              scenarioId,
              csvId: v.csvId || undefined,
              localPort: v.localPort ? Number(v.localPort) : undefined,
              mode: "uac",
              sippKeys,
              uac: {
                target: v.target.trim(),
                maxCalls: Number(v.maxCalls),
                intervalSec: Number(v.intervalSec),
                callsPerInterval: Number(v.callsPerInterval),
                maxConcurrent: Number(v.maxConcurrent),
              },
            }
          : {
              scenarioId,
              localPort: v.localPort ? Number(v.localPort) : undefined,
              mode: "uas",
              sippKeys,
            };

      await launchRun(body, v.workerIds);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "启动失败");
    }
  };

  const onStop = async () => {
    if (deployMode === "orchestrator") {
      if (!campaignId) return;
      try {
        await stopCampaign(campaignId);
        message.success("已请求停止全部 worker");
      } catch (e) {
        message.error(e instanceof Error ? e.message : "停止失败");
      }
      return;
    }
    if (!runId) return;
    try {
      await stopRun(runId);
      message.success("已发送停止信号");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "停止失败");
    }
  };

  const onStopOneWorker = async (workerId: string) => {
    if (!campaignId) return;
    try {
      await stopCampaign(campaignId, workerId);
      message.success(`已请求停止 ${workerId}`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "停止失败");
    }
  };

  const reportHtmlHref =
    deployMode === "orchestrator" && campaignId && logWorkerFilter !== "all"
      ? campaignWorkerReportHtmlUrl(campaignId, logWorkerFilter)
      : runId
        ? runReportHtmlUrl(runId)
        : "";

  return (
    <Card
      title="运行脚本"
      extra={
        <Space>
          <Button onClick={() => void loadScenarios()} loading={loadingList}>
            刷新脚本列表
          </Button>
          <Button onClick={() => void loadCsvs()} loading={csvLoading}>
            刷新 CSV 列表
          </Button>
        </Space>
      }
    >
      {deployMode === "orchestrator" ? (
        <Typography.Paragraph type="secondary">
          当前为<strong>编排器模式</strong>：脚本与 CSV 列表来自编排器代理的目录服务（CATALOG）；启动时会把场景推送到各
          worker 并在各机本地执行 SIPp。请选择要参与的 worker；失败机器会单独报错，其余仍尽力启动。
        </Typography.Paragraph>
      ) : null}

      {deployMode === "orchestrator" && orchWorkers.length === 0 ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="当前没有可用的 worker。请在「Worker 列表」中保存配置，或检查 WORKERS_JSON / workers.json。"
          action={
            <Link to="/workers">
              <Button size="small" type="primary">
                去维护 Worker
              </Button>
            </Link>
          }
        />
      ) : null}

      <Typography.Paragraph type="secondary">
        UAC 模式会向对端发起呼叫；UAS 模式在本地监听。运行 SIPp 时工作目录为场景目录，XML 内请用{" "}
        <Typography.Text code>./xxx.wav</Typography.Text>{" "}
        等形式引用同级媒体文件。默认启用 SIPp trace（统计 CSV、信令日志等），数据经 WebSocket
        推送；可通过环境变量 <Typography.Text code>SIPP_TRACE=0</Typography.Text> 关闭。
      </Typography.Paragraph>

      <Tabs
        activeKey={runPageTab}
        onChange={(k) => setRunPageTab(k as "quick" | "advanced")}
        items={[
          {
            key: "quick",
            label: "快速模式",
            children: (
              <>
                <Typography.Paragraph type="secondary">
                  固定使用场景名 <Typography.Text code>{QUICK_SCENARIO_UAC}</Typography.Text>（UAC）与{" "}
                  <Typography.Text code>{QUICK_SCENARIO_UAS}</Typography.Text>（UAS），参数经 SIPp{" "}
                  <Typography.Text code>-key</Typography.Text> 注入。请先在脚本管理页上传对应 XML 与 .wav 媒体。
                </Typography.Paragraph>
                {!quickScenarioReady ? (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 16 }}
                    message={
                      quickMode === "uac"
                        ? `未找到名为「${QUICK_SCENARIO_UAC}」的场景`
                        : `未找到名为「${QUICK_SCENARIO_UAS}」的场景`
                    }
                    action={
                      <Link to="/scenarios">
                        <Button size="small" type="primary">
                          去上传脚本
                        </Button>
                      </Link>
                    }
                  />
                ) : null}
                <Form
                  form={quickForm}
                  layout="vertical"
                  initialValues={{
                    maxCalls: 100,
                    intervalSec: 1,
                    callsPerInterval: 5,
                    maxConcurrent: 10,
                    call_min_ms: 5000,
                    call_max_ms: 30000,
                    ring_min_ms: 1000,
                    ring_max_ms: 3000,
                    answer_min_ms: 5000,
                    answer_max_ms: 30000,
                    play_wav_codec: DEFAULT_RTP_CODEC,
                    ring_wav_codec: DEFAULT_RTP_CODEC,
                    answer_wav_codec: DEFAULT_RTP_CODEC,
                    workerIds: [],
                  }}
                  style={{ maxWidth: 800 }}
                >
                  {deployMode === "orchestrator" ? (
                    <Form.Item
                      name="workerIds"
                      label="Worker（多选）"
                      rules={[{ required: true, message: "请选择至少一台机器" }]}
                    >
                      <Select
                        mode="multiple"
                        allowClear
                        placeholder="从已配置的 worker 列表中选择"
                        options={workerOptions}
                      />
                    </Form.Item>
                  ) : null}

                  <Form.Item>
                    <Radio.Group
                      value={quickMode}
                      onChange={(e) => setQuickMode(e.target.value)}
                    >
                      <Radio.Button value="uac">UAC</Radio.Button>
                      <Radio.Button value="uas">UAS</Radio.Button>
                    </Radio.Group>
                  </Form.Item>

                  {quickMode === "uac" ? (
                    <>
                      <Row gutter={16}>
                        <Col xs={24} sm={8}>
                          <Form.Item
                            name="caller_user"
                            label="主叫号码"
                            rules={[{ required: true, message: "请输入主叫号码" }]}
                          >
                            <Input placeholder="例如 1001" />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={16}>
                          <Form.Item
                            name="caller_domain"
                            label="主叫域名（可选）"
                            rules={optionalDomainRules}
                          >
                            <Input placeholder="例如 sip.example.com" />
                          </Form.Item>
                        </Col>
                      </Row>
                      <Row gutter={16}>
                        <Col xs={24} sm={8}>
                          <Form.Item
                            name="callee_user"
                            label="被叫号码"
                            rules={[{ required: true, message: "请输入被叫号码" }]}
                          >
                            <Input placeholder="例如 2000" />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={16}>
                          <Form.Item
                            name="callee_domain"
                            label="被叫域名（可选）"
                            rules={optionalDomainRules}
                          >
                            <Input placeholder="例如 sip.example.com" />
                          </Form.Item>
                        </Col>
                      </Row>
                      <Row gutter={16}>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="play_wav"
                            label="接通后播放的音频"
                            rules={[{ required: true, message: "请选择音频" }]}
                          >
                            <Select
                              style={{ width: "100%" }}
                              loading={quickMediaLoading}
                              options={quickWavOptions}
                              placeholder={
                                quickUacMedia.length
                                  ? "选择 .wav 文件"
                                  : "请先在 simple-uac 场景上传 .wav"
                              }
                            />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={6}>
                          <Form.Item
                            name="play_wav_loop"
                            label="音频循环次数（可选）"
                            extra="-1 表示无限循环，≥1 表示播放次数，留空默认为 1"
                          >
                            <InputNumber min={-1} style={{ width: "100%" }} placeholder="默认 1" />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={6}>
                          <Form.Item name="play_wav_codec" label="编码">
                            <Select style={{ width: "100%" }} options={[...RTP_CODEC_OPTIONS]} />
                          </Form.Item>
                        </Col>
                      </Row>
                      <Space size="large" wrap style={{ width: "100%" }}>
                        <Form.Item
                          name="call_min_ms"
                          label="通话最小时长（毫秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} style={{ width: 160 }} />
                        </Form.Item>
                        <Form.Item
                          name="call_max_ms"
                          label="通话最大时长（毫秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} style={{ width: 160 }} />
                        </Form.Item>
                      </Space>
                      <Form.Item
                        name="target"
                        label="目标地址"
                        extra="示例：192.168.1.10 或 192.168.1.10:5060"
                        rules={[{ required: true, message: "请输入目标" }]}
                      >
                        <Input placeholder="IP 或 host:port" />
                      </Form.Item>
                      <Form.Item
                        name="maxCalls"
                        label="运行次数（总呼叫次数 -m）"
                        rules={[{ required: true }]}
                      >
                        <InputNumber min={1} style={{ width: "100%" }} />
                      </Form.Item>
                      <Space size="large" wrap style={{ width: "100%" }}>
                        <Form.Item
                          name="intervalSec"
                          label="时间窗口（秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={1} style={{ width: 160 }} />
                        </Form.Item>
                        <Form.Item
                          name="callsPerInterval"
                          label="窗口内发起次数"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={1} style={{ width: 160 }} />
                        </Form.Item>
                      </Space>
                      <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
                        平均速率约等于「次数 ÷ 秒数」calls/s，映射为 SIPp 的 -r（详见 README）。
                      </Typography.Paragraph>
                      <Form.Item
                        name="maxConcurrent"
                        label="最大并发数（-l）"
                        rules={[{ required: true }]}
                      >
                        <InputNumber min={1} style={{ width: "100%" }} />
                      </Form.Item>
                      <Form.Item name="csvId" label="CSV 参数文件（可选）">
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          loading={csvLoading}
                          options={csvOptions}
                          placeholder="选择后会以 -inf 参数传给 SIPp"
                        />
                      </Form.Item>
                      <Form.Item
                        name="localPort"
                        label="本地 SIP 端口（可选）"
                        extra="填写后会追加参数 -p，例如 8888"
                        rules={localPortRules}
                      >
                        <InputNumber
                          min={1}
                          max={65535}
                          style={{ width: "100%" }}
                          placeholder="例如 8888"
                        />
                      </Form.Item>
                    </>
                  ) : (
                    <>
                      <Space size="large" wrap style={{ width: "100%" }}>
                        <Form.Item
                          name="ring_min_ms"
                          label="振铃最小时长（毫秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} style={{ width: 160 }} />
                        </Form.Item>
                        <Form.Item
                          name="ring_max_ms"
                          label="振铃最大时长（毫秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} style={{ width: 160 }} />
                        </Form.Item>
                      </Space>
                      <Space size="large" wrap style={{ width: "100%" }}>
                        <Form.Item
                          name="answer_min_ms"
                          label="接通最小时长（毫秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} style={{ width: 160 }} />
                        </Form.Item>
                        <Form.Item
                          name="answer_max_ms"
                          label="接通最大时长（毫秒）"
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} style={{ width: 160 }} />
                        </Form.Item>
                      </Space>
                      <Row gutter={16}>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="ring_wav"
                            label="振铃音频"
                            rules={[{ required: true, message: "请选择振铃音频" }]}
                          >
                            <Select
                              style={{ width: "100%" }}
                              loading={quickMediaLoading}
                              options={quickWavOptions}
                              placeholder={
                                quickUasMedia.length
                                  ? "选择 .wav 文件"
                                  : "请先在 simple-uas 场景上传 .wav"
                              }
                            />
                          </Form.Item>
                          <Form.Item name="ring_wav_codec" label="编码">
                            <Select style={{ width: "100%" }} options={[...RTP_CODEC_OPTIONS]} />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="answer_wav"
                            label="接通后播放的音频"
                            rules={[{ required: true, message: "请选择接通后音频" }]}
                          >
                            <Select
                              style={{ width: "100%" }}
                              loading={quickMediaLoading}
                              options={quickWavOptions}
                              placeholder={
                                quickUasMedia.length
                                  ? "选择 .wav 文件"
                                  : "请先在 simple-uas 场景上传 .wav"
                              }
                            />
                          </Form.Item>
                          <Form.Item name="answer_wav_codec" label="编码">
                            <Select style={{ width: "100%" }} options={[...RTP_CODEC_OPTIONS]} />
                          </Form.Item>
                        </Col>
                      </Row>
                      <Form.Item
                        name="answer_wav_loop"
                        label="接通后音频循环次数（可选）"
                        extra="-1 表示无限循环，≥1 表示播放次数，留空默认为 1"
                      >
                        <InputNumber min={-1} style={{ width: "100%" }} placeholder="默认 1" />
                      </Form.Item>
                      <Form.Item
                        name="localPort"
                        label="本地 SIP 端口（可选）"
                        extra="填写后会追加参数 -p，例如 8888"
                        rules={localPortRules}
                      >
                        <InputNumber
                          min={1}
                          max={65535}
                          style={{ width: "100%" }}
                          placeholder="例如 8888"
                        />
                      </Form.Item>
                    </>
                  )}

                  <Space wrap>
                    <Button
                      type="primary"
                      onClick={() => void onStartQuick()}
                      disabled={running || !quickScenarioReady}
                    >
                      启动
                    </Button>
                    <Button danger onClick={() => void onStop()} disabled={!running}>
                      {deployMode === "orchestrator" ? "停止全部 worker" : "停止"}
                    </Button>
                    {deployMode === "orchestrator" && running && campaignId ? (
                      <Space wrap>
                        {orchWorkers.map((w) => (
                          <Button
                            key={w.id}
                            size="small"
                            onClick={() => void onStopOneWorker(w.id)}
                          >
                            仅停 {w.name}
                          </Button>
                        ))}
                      </Space>
                    ) : null}
                    {runId ? (
                      <Typography.Text type="secondary">runId: {runId}</Typography.Text>
                    ) : null}
                    {campaignId ? (
                      <Typography.Text type="secondary">campaignId: {campaignId}</Typography.Text>
                    ) : null}
                  </Space>
                </Form>
              </>
            ),
          },
          {
            key: "advanced",
            label: "高级模式",
            children: (
              <Form
                form={form}
                layout="vertical"
                initialValues={{
                  maxCalls: 100,
                  intervalSec: 1,
                  callsPerInterval: 5,
                  maxConcurrent: 10,
                  workerIds: [],
                }}
                style={{ maxWidth: 640 }}
              >
                {deployMode === "orchestrator" ? (
                  <Form.Item
                    name="workerIds"
                    label="Worker（多选）"
                    rules={[{ required: true, message: "请选择至少一台机器" }]}
                  >
                    <Select
                      mode="multiple"
                      allowClear
                      placeholder="从已配置的 worker 列表中选择"
                      options={workerOptions}
                    />
                  </Form.Item>
                ) : null}

                <Form.Item>
                  <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
                    <Radio.Button value="uac">UAC</Radio.Button>
                    <Radio.Button value="uas">UAS</Radio.Button>
                  </Radio.Group>
                </Form.Item>

                <Form.Item
                  name="scenarioId"
                  label="选择脚本"
                  rules={[{ required: true, message: "请选择脚本" }]}
                >
                  <Select
                    showSearch
                    optionFilterProp="label"
                    loading={loadingList}
                    options={scenarioOptions}
                    placeholder="从脚本管理中选择"
                  />
                </Form.Item>
                <Form.Item name="csvId" label="CSV 参数文件（可选）">
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    loading={csvLoading}
                    options={csvOptions}
                    placeholder="选择后会以 -inf 参数传给 SIPp"
                  />
                </Form.Item>
                <Form.Item
                  name="localPort"
                  label="本地 SIP 端口（可选）"
                  extra="填写后会追加参数 -p，例如 8888"
                  rules={localPortRules}
                >
                  <InputNumber min={1} max={65535} style={{ width: "100%" }} placeholder="例如 8888" />
                </Form.Item>

                {mode === "uac" ? (
                  <>
                    <Form.Item
                      name="target"
                      label="目标地址"
                      extra="示例：192.168.1.10 或 192.168.1.10:5060"
                      rules={[{ required: true, message: "请输入目标" }]}
                    >
                      <Input placeholder="IP 或 host:port" />
                    </Form.Item>
                    <Form.Item
                      name="maxCalls"
                      label="运行次数（总呼叫次数 -m）"
                      rules={[{ required: true }]}
                    >
                      <InputNumber min={1} style={{ width: "100%" }} />
                    </Form.Item>
                    <Space size="large" wrap style={{ width: "100%" }}>
                      <Form.Item
                        name="intervalSec"
                        label="时间窗口（秒）"
                        rules={[{ required: true }]}
                      >
                        <InputNumber min={1} style={{ width: 160 }} />
                      </Form.Item>
                      <Form.Item
                        name="callsPerInterval"
                        label="窗口内发起次数"
                        rules={[{ required: true }]}
                      >
                        <InputNumber min={1} style={{ width: 160 }} />
                      </Form.Item>
                    </Space>
                    <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
                      平均速率约等于「次数 ÷ 秒数」calls/s，映射为 SIPp 的 -r（详见 README）。
                    </Typography.Paragraph>
                    <Form.Item
                      name="maxConcurrent"
                      label="最大并发数（-l）"
                      rules={[{ required: true }]}
                    >
                      <InputNumber min={1} style={{ width: "100%" }} />
                    </Form.Item>
                  </>
                ) : null}

                <Space wrap>
                  <Button type="primary" onClick={() => void onStartAdvanced()} disabled={running}>
                    启动
                  </Button>
                  <Button danger onClick={() => void onStop()} disabled={!running}>
                    {deployMode === "orchestrator" ? "停止全部 worker" : "停止"}
                  </Button>
                  {deployMode === "orchestrator" && running && campaignId ? (
                    <Space wrap>
                      {orchWorkers.map((w) => (
                        <Button key={w.id} size="small" onClick={() => void onStopOneWorker(w.id)}>
                          仅停 {w.name}
                        </Button>
                      ))}
                    </Space>
                  ) : null}
                  {runId ? (
                    <Typography.Text type="secondary">runId: {runId}</Typography.Text>
                  ) : null}
                  {campaignId ? (
                    <Typography.Text type="secondary">campaignId: {campaignId}</Typography.Text>
                  ) : null}
                </Space>
              </Form>
            ),
          },
        ]}
      />

      <Typography.Title level={5} style={{ marginTop: 24 }}>
        实时指标
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
        当前并发等指标来自 SIPp 统计 CSV（<Typography.Text code>-trace_stat</Typography.Text>，约每秒一行）。若长时间无数据，请确认镜像内为 SIPp 3.x 且未设置{" "}
        <Typography.Text code>SIPP_TRACE=0</Typography.Text>。
        {deployMode === "orchestrator" ? " 编排器模式下可用下方「日志来源」切换各 worker。" : null}
      </Typography.Paragraph>
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={8} md={6}>
          <Statistic title="当前并发呼叫" value={displayedMetrics?.currentCall ?? "—"} />
        </Col>
        <Col xs={12} sm={8} md={6}>
          <Statistic title="成功呼叫(C)" value={displayedMetrics?.successfulCall || "—"} />
        </Col>
        <Col xs={12} sm={8} md={6}>
          <Statistic title="失败呼叫(C)" value={displayedMetrics?.failedCall || "—"} />
        </Col>
        <Col xs={12} sm={8} md={6}>
          <Statistic title="呼叫速率(C)" value={displayedMetrics?.callRate || "—"} />
        </Col>
        <Col xs={12} sm={8} md={6}>
          <Statistic title="呼入(C)" value={displayedMetrics?.incomingCall || "—"} />
        </Col>
        <Col xs={12} sm={8} md={6}>
          <Statistic title="呼出(C)" value={displayedMetrics?.outgoingCall || "—"} />
        </Col>
      </Row>

      <Typography.Title level={5}>实时输出</Typography.Title>
      {deployMode === "orchestrator" ? (
        <Form.Item label="日志 / 指标来源" style={{ maxWidth: 360 }}>
          <Select
            value={logWorkerFilter}
            onChange={(v) => setLogWorkerFilter(v)}
            options={[
              { value: "all", label: "全部 worker（拼接）" },
              ...orchWorkers.map((w) => ({ value: w.id, label: w.name })),
            ]}
          />
        </Form.Item>
      ) : null}
      <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
        高并发压测时信令与统计 CSV 行数很多。可用下方开关即时停止向本页推送对应数据（已显示内容会保留；顶部「实时指标」仍随统计 CSV
        更新，不受「统计 CSV」推送开关影响）。关闭推送后服务端仍会读 trace 并维护历史缓冲，主要减轻浏览器与网络负载。
      </Typography.Paragraph>
      <Space wrap style={{ marginBottom: 12 }}>
        <Space>
          <Typography.Text>推送 SIP 信令</Typography.Text>
          <Switch
            checked={receiveSipStream}
            onChange={(v) => setReceiveSipStream(v)}
            checkedChildren="开"
            unCheckedChildren="停"
          />
        </Space>
        <Space>
          <Typography.Text>推送统计 CSV</Typography.Text>
          <Switch
            checked={receiveStatStream}
            onChange={(v) => setReceiveStatStream(v)}
            checkedChildren="开"
            unCheckedChildren="停"
          />
        </Space>
      </Space>
      <Tabs
        items={[
          {
            key: "sip",
            label: "SIP 信令",
            children: (
              <Input.TextArea
                readOnly
                value={displayedSip.join("\n")}
                rows={16}
                style={{ fontFamily: "monospace", fontSize: 12 }}
              />
            ),
          },
          {
            key: "stat",
            label: "统计 CSV",
            children: (
              <Input.TextArea
                readOnly
                value={displayedStat.join("\n")}
                rows={16}
                style={{ fontFamily: "monospace", fontSize: 12 }}
              />
            ),
          },
          {
            key: "console",
            label: "控制台",
            children: (
              <Input.TextArea
                readOnly
                value={displayedConsole.join("\n")}
                rows={16}
                style={{ fontFamily: "monospace", fontSize: 12 }}
              />
            ),
          },
        ]}
      />

      {deployMode === "worker" && report ? (
        <>
          <Typography.Title level={5} style={{ marginTop: 24 }}>
            压测报告
          </Typography.Title>
          <Space wrap style={{ marginBottom: 8 }}>
            <Button type="link" href={reportHtmlHref} target="_blank" rel="noreferrer">
              在新标签打开 HTML 报告
            </Button>
          </Space>
          <Input.TextArea
            readOnly
            value={JSON.stringify(report, null, 2)}
            rows={12}
            style={{ fontFamily: "monospace", fontSize: 12 }}
          />
        </>
      ) : null}

      {deployMode === "orchestrator" && campaignId && Object.keys(reportsByWorker).length ? (
        <>
          <Typography.Title level={5} style={{ marginTop: 24 }}>
            压测报告（按 worker）
          </Typography.Title>
          {orchWorkers.map((w) => {
            const r = reportsByWorker[w.id];
            if (!r) return null;
            return (
              <div key={w.id} style={{ marginBottom: 16 }}>
                <Space wrap>
                  <Typography.Text strong>{w.name}</Typography.Text>
                  <Button
                    type="link"
                    href={campaignWorkerReportHtmlUrl(campaignId, w.id)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    HTML 报告
                  </Button>
                </Space>
                <Input.TextArea
                  readOnly
                  value={JSON.stringify(r, null, 2)}
                  rows={8}
                  style={{ fontFamily: "monospace", fontSize: 12 }}
                />
              </div>
            );
          })}
        </>
      ) : null}
    </Card>
  );
}
