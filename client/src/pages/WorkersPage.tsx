import { useEffect, useState } from "react";
import { Alert, Button, Card, Col, Form, Input, Row, Space, Tag, Typography, message } from "antd";
import { Link, Navigate } from "react-router-dom";
import {
  fetchBootstrap,
  fetchOrchestratorWorkers,
  putOrchestratorWorkers,
  type BootstrapResponse,
} from "../api";

function hostFromBaseUrl(base: string): string {
  const b = String(base || "").trim();
  if (!b) return "";
  try {
    return new URL(b).hostname;
  } catch {
    try {
      return new URL(`http://${b}`).hostname;
    } catch {
      return "";
    }
  }
}

/** 非 https 且非 localhost 时 crypto.randomUUID 可能不可用 */
function newWorkerId(): string {
  try {
    const c = globalThis.crypto;
    if (c?.randomUUID) return c.randomUUID();
  } catch {
    /* ignore */
  }
  return `w-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

type WorkerFormRow = {
  id: string;
  name: string;
  baseUrl: string;
  token: string;
};

export default function WorkersPage() {
  const [mode, setMode] = useState<"loading" | "worker" | "orchestrator">("loading");
  const [tokenSetById, setTokenSetById] = useState<Record<string, boolean>>({});
  const [form] = Form.useForm<{ workers: WorkerFormRow[] }>();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const b: BootstrapResponse = await fetchBootstrap();
      if (cancelled) return;
      if (b.mode !== "orchestrator") {
        setMode("worker");
        return;
      }
      setMode("orchestrator");
      try {
        const list = await fetchOrchestratorWorkers();
        if (cancelled) return;
        setTokenSetById(Object.fromEntries(list.map((w) => [w.id, w.tokenSet])));
        form.setFieldsValue({
          workers: list.map((w) => ({
            id: w.id,
            name: w.name,
            baseUrl: w.baseUrl,
            token: "",
          })),
        });
      } catch (e) {
        message.error(e instanceof Error ? e.message : "加载 worker 失败");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (mode === "loading") {
    return (
      <Card title="Worker 列表">
        <Alert type="info" showIcon message="正在检测部署模式…" />
      </Card>
    );
  }
  if (mode === "worker") {
    return <Navigate to="/scenarios" replace />;
  }

  const onSave = async () => {
    try {
      const v = await form.validateFields();
      const workers = (v.workers || []).map(({ id, name, baseUrl, token }) => ({
        id: id.trim(),
        name: name.trim(),
        baseUrl: baseUrl.trim().replace(/\/$/, ""),
        token: token.trim(),
      }));
      await putOrchestratorWorkers(workers);
      message.success("已保存");
      const list = await fetchOrchestratorWorkers();
      setTokenSetById(Object.fromEntries(list.map((w) => [w.id, w.tokenSet])));
      form.setFieldsValue({
        workers: list.map((w) => ({
          id: w.id,
          name: w.name,
          baseUrl: w.baseUrl,
          token: "",
        })),
      });
    } catch (e) {
      if (e && typeof e === "object" && "errorFields" in e) return;
      message.error(e instanceof Error ? e.message : "保存失败");
    }
  };

  const syncNameFromBaseUrl = (index: number) => {
    const workers = form.getFieldValue("workers") as WorkerFormRow[] | undefined;
    if (!workers || !workers[index]) return;
    const row = workers[index];
    const host = hostFromBaseUrl(row.baseUrl);
    if (host && !String(row.name || "").trim()) {
      const next = [...workers];
      next[index] = { ...next[index], name: host };
      form.setFieldsValue({ workers: next });
    }
  };

  return (
    <Card
      title="Worker 列表（编排器）"
      extra={
        <Space>
          <Link to="/run">运行脚本</Link>
          <Button type="primary" onClick={() => void onSave()}>
            保存到文件
          </Button>
        </Space>
      }
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        数据写入编排器上的 <Typography.Text code>WORKERS_FILE</Typography.Text>（默认{" "}
        <Typography.Text code>{`$DATA_DIR/workers.json`}</Typography.Text>
        ，与场景数据同卷时可持久化）。若该文件尚不存在，启动时仍使用{" "}
        <Typography.Text code>WORKERS_JSON</Typography.Text>；首次保存后即改为以文件为准。Token
        不会在页面回显；留空表示保留原值。
      </Typography.Paragraph>

      <Form form={form} initialValues={{ workers: [] }}>
        <Form.List name="workers">
          {(fields, { add, remove }) => (
            <>
              <Row gutter={[8, 8]} style={{ marginBottom: 8, fontWeight: 600 }}>
                <Col xs={24} sm={5}>
                  ID
                </Col>
                <Col xs={24} sm={5}>
                  显示名
                </Col>
                <Col xs={24} sm={7}>
                  Base URL
                </Col>
                <Col xs={24} sm={5}>
                  Token
                </Col>
                <Col xs={24} sm={2} />
              </Row>
              {fields.map((field) => (
                <Row key={field.key} gutter={[8, 8]} align="middle" style={{ marginBottom: 8 }}>
                  <Col xs={24} sm={5}>
                    <Form.Item
                      name={[field.name, "id"]}
                      rules={[{ required: true, message: "必填" }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Input readOnly />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={5}>
                    <Form.Item name={[field.name, "name"]} style={{ marginBottom: 0 }}>
                      <Input
                        placeholder="默认同 Base URL 的 IP/host"
                        onBlur={() => syncNameFromBaseUrl(field.name)}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={7}>
                    <Form.Item
                      name={[field.name, "baseUrl"]}
                      rules={[{ required: true, message: "必填" }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Input
                        placeholder="http://192.168.1.10:17080"
                        onBlur={() => syncNameFromBaseUrl(field.name)}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={5}>
                    <Space wrap align="center">
                      <Form.Item name={[field.name, "token"]} style={{ marginBottom: 0 }}>
                        <Input.Password
                          placeholder="留空保留"
                          autoComplete="new-password"
                        />
                      </Form.Item>
                      <Form.Item noStyle shouldUpdate>
                        {() => {
                          const workers = form.getFieldValue("workers") as WorkerFormRow[] | undefined;
                          const wid = workers?.[field.name]?.id;
                          const ts = wid ? tokenSetById[wid] : false;
                          return ts ? (
                            <Tag color="blue">已配置</Tag>
                          ) : (
                            <Tag>未配置</Tag>
                          );
                        }}
                      </Form.Item>
                    </Space>
                  </Col>
                  <Col xs={24} sm={2}>
                    <Button
                      danger
                      type="link"
                      onClick={() => {
                        const workers = form.getFieldValue("workers") as WorkerFormRow[] | undefined;
                        const wid = workers?.[field.name]?.id;
                        if (wid) {
                          setTokenSetById((prev) => {
                            const next = { ...prev };
                            delete next[wid];
                            return next;
                          });
                        }
                        remove(field.name);
                      }}
                    >
                      删除
                    </Button>
                  </Col>
                </Row>
              ))}
              <Button
                type="dashed"
                onClick={() => {
                  const id = newWorkerId();
                  setTokenSetById((prev) => ({ ...prev, [id]: false }));
                  add({ id, name: "", baseUrl: "", token: "" });
                }}
                block
                style={{ marginTop: 8 }}
              >
                添加 worker
              </Button>
            </>
          )}
        </Form.List>
      </Form>
    </Card>
  );
}
