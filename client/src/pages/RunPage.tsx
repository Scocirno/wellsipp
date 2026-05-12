import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Radio,
  Select,
  Space,
  Typography,
  message,
} from "antd";
import {
  fetchCsvs,
  fetchScenarios,
  getActiveRun,
  runStreamWebSocketUrl,
  startRun,
  stopRun,
  type CsvMeta,
  type RunMode,
  type ScenarioMeta,
} from "../api";

const MAX_LOG_LINES = 2000;

type WsPayload =
  | { type: "line"; channel: "stdout" | "stderr"; text: string }
  | { type: "exit"; code: number | null; signal?: string | null }
  | { type: "start"; argv: string[] };

export default function RunPage() {
  const [scenarios, setScenarios] = useState<ScenarioMeta[]>([]);
  const [csvs, setCsvs] = useState<CsvMeta[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [csvLoading, setCsvLoading] = useState(false);
  const [mode, setMode] = useState<RunMode>("uac");
  const [runId, setRunId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const [form] = Form.useForm<{
    scenarioId: string;
    csvId?: string;
    localPort?: number;
    target: string;
    maxCalls: number;
    intervalSec: number;
    callsPerInterval: number;
    maxConcurrent: number;
  }>();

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

  const appendLog = useCallback((line: string) => {
    setLogs((prev) => {
      const next = prev.concat(line);
      if (next.length > MAX_LOG_LINES) return next.slice(next.length - MAX_LOG_LINES);
      return next;
    });
  }, []);

  const disconnectWs = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  const connectWs = useCallback(
    (id: string) => {
      disconnectWs();
      const url = runStreamWebSocketUrl(id);
      const ws = new WebSocket(url);
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data)) as WsPayload;
          if (data.type === "line") {
            const prefix = data.channel === "stderr" ? "[stderr] " : "";
            const lines = data.text.replace(/\r$/, "").split("\n");
            for (const line of lines) {
              if (line.length) appendLog(prefix + line);
            }
          } else if (data.type === "start") {
            appendLog(`# 命令: ${data.argv.join(" ")}`);
          } else if (data.type === "exit") {
            appendLog(`# 进程结束 code=${data.code ?? "null"} signal=${data.signal ?? ""}`);
            setRunning(false);
            disconnectWs();
          }
        } catch {
          appendLog(String(ev.data));
        }
      };
      ws.onerror = () => {
        message.error("日志连接异常");
      };
      ws.onclose = () => {
        wsRef.current = null;
      };
    },
    [appendLog, disconnectWs],
  );

  useEffect(() => {
    return () => disconnectWs();
  }, [disconnectWs]);

  const syncActive = useCallback(async () => {
    try {
      const { activeRunId } = await getActiveRun();
      if (activeRunId) {
        setRunId(activeRunId);
        setRunning(true);
        connectWs(activeRunId);
      }
    } catch {
      /* ignore */
    }
  }, [connectWs]);

  useEffect(() => {
    void syncActive();
  }, [syncActive]);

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

  const onStart = async () => {
    try {
      const v = await form.validateFields();
      if (mode === "uac") {
        if (!v.target?.trim()) {
          message.warning("请填写目标地址");
          return;
        }
      }
      setLogs([]);
      const body =
        mode === "uac"
          ? {
              scenarioId: v.scenarioId,
              csvId: v.csvId || undefined,
              localPort: v.localPort ? Number(v.localPort) : undefined,
              mode: "uac" as const,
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
              mode: "uas" as const,
            };

      const { runId: id } = await startRun(body);
      setRunId(id);
      setRunning(true);
      connectWs(id);
      message.success("已启动 SIPp");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "启动失败");
    }
  };

  const onStop = async () => {
    if (!runId) return;
    try {
      await stopRun(runId);
      message.success("已发送停止信号");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "停止失败");
    }
  };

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
      <Typography.Paragraph type="secondary">
        UAC 模式会向对端发起呼叫；UAS 模式在本地监听。运行 SIPp 时工作目录为场景目录，XML 内请用{" "}
        <Typography.Text code>./xxx.wav</Typography.Text> 等形式引用同级媒体文件。日志通过 WebSocket 实时推送。
      </Typography.Paragraph>

      <Form
        form={form}
        layout="vertical"
        initialValues={{
          maxCalls: 100,
          intervalSec: 1,
          callsPerInterval: 5,
          maxConcurrent: 10,
        }}
        style={{ maxWidth: 640 }}
      >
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
          rules={[
            {
              validator: async (_, value) => {
                if (value === undefined || value === null || value === "") return;
                const n = Number(value);
                if (!Number.isInteger(n) || n < 1 || n > 65535) {
                  throw new Error("端口范围必须是 1-65535");
                }
              },
            },
          ]}
        >
          <InputNumber min={1} max={65535} style={{ width: "100%" }} placeholder="例如 8888" />
        </Form.Item>

        <Form.Item label="模式">
          <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
            <Radio.Button value="uac">UAC</Radio.Button>
            <Radio.Button value="uas">UAS</Radio.Button>
          </Radio.Group>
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

        <Space>
          <Button type="primary" onClick={() => void onStart()} disabled={running}>
            启动
          </Button>
          <Button danger onClick={() => void onStop()} disabled={!running}>
            停止
          </Button>
          {runId ? (
            <Typography.Text type="secondary">runId: {runId}</Typography.Text>
          ) : null}
        </Space>
      </Form>

      <Typography.Title level={5} style={{ marginTop: 24 }}>
        实时输出
      </Typography.Title>
      <Input.TextArea
        readOnly
        value={logs.join("\n")}
        rows={18}
        style={{ fontFamily: "monospace", fontSize: 12 }}
      />
    </Card>
  );
}
