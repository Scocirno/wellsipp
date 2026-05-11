import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Typography,
  Upload,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import type { UploadProps } from "antd";
import { UploadOutlined } from "@ant-design/icons";
import CodeMirror from "@uiw/react-codemirror";
import { xml } from "@codemirror/lang-xml";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  createScenario,
  csvDownloadUrl,
  deleteCsv,
  deleteScenario,
  fetchCsvs,
  fetchScenarios,
  getScenario,
  type CsvMeta,
  uploadCsv,
  updateScenario,
  type ScenarioMeta,
} from "../api";

function validateXmlRough(content: string): string | undefined {
  const t = content.trim();
  if (!t) return "脚本内容不能为空";
  try {
    const p = new DOMParser();
    const doc = p.parseFromString(t, "application/xml");
    const err = doc.querySelector("parsererror");
    if (err) return "XML 格式可能不正确，请检查标签是否闭合";
  } catch {
    return "无法解析为 XML";
  }
  return undefined;
}

export default function ScenariosPage() {
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<ScenarioMeta[]>([]);
  const [keyword, setKeyword] = useState("");
  const [csvLoading, setCsvLoading] = useState(false);
  const [csvRows, setCsvRows] = useState<CsvMeta[]>([]);
  const [csvKeyword, setCsvKeyword] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorValue, setEditorValue] = useState("");
  const [form] = Form.useForm<{ name: string; content: string }>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchScenarios(keyword);
      setRows(list);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [keyword]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadCsvs = useCallback(async () => {
    setCsvLoading(true);
    try {
      const list = await fetchCsvs(csvKeyword);
      setCsvRows(list);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "CSV 列表加载失败");
    } finally {
      setCsvLoading(false);
    }
  }, [csvKeyword]);

  useEffect(() => {
    void loadCsvs();
  }, [loadCsvs]);

  const openCreate = () => {
    setEditingId(null);
    const initial = "<scenario name=\"new-scenario\">\n\n</scenario>\n";
    setEditorValue(initial);
    form.setFieldsValue({ name: "", content: initial });
    setModalOpen(true);
  };

  const openEdit = async (record: ScenarioMeta) => {
    setEditingId(record.id);
    form.setFieldsValue({ name: record.name, content: "" });
    setModalOpen(true);
    try {
      const detail = await getScenario(record.id);
      setEditorValue(detail.content);
      form.setFieldsValue({ name: detail.name, content: detail.content });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载详情失败");
      setModalOpen(false);
    }
  };

  const submitModal = async () => {
    try {
      const v = await form.validateFields();
      const xmlErr = validateXmlRough(v.content);
      if (xmlErr) {
        message.warning(xmlErr);
        return;
      }
      if (editingId) {
        await updateScenario(editingId, v);
        message.success("已保存");
      } else {
        await createScenario(v);
        message.success("已创建");
      }
      setModalOpen(false);
      void load();
    } catch (e) {
      if (e instanceof Error) message.error(e.message);
    }
  };

  const columns: ColumnsType<ScenarioMeta> = useMemo(
    () => [
      { title: "名称", dataIndex: "name", key: "name" },
      {
        title: "更新时间",
        dataIndex: "updatedAt",
        key: "updatedAt",
        width: 220,
      },
      {
        title: "操作",
        key: "actions",
        width: 200,
        render: (_, record) => (
          <Space>
            <Button type="link" onClick={() => void openEdit(record)}>
              编辑
            </Button>
            <Popconfirm
              title="确定删除该脚本？"
              okText="删除"
              cancelText="取消"
              onConfirm={async () => {
                try {
                  await deleteScenario(record.id);
                  message.success("已删除");
                  void load();
                } catch (e) {
                  message.error(e instanceof Error ? e.message : "删除失败");
                }
              }}
            >
              <Button type="link" danger>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [load],
  );

  const csvColumns: ColumnsType<CsvMeta> = useMemo(
    () => [
      { title: "CSV 名称", dataIndex: "name", key: "name" },
      {
        title: "大小",
        dataIndex: "size",
        key: "size",
        width: 120,
        render: (size: number) => `${(size / 1024).toFixed(1)} KB`,
      },
      {
        title: "更新时间",
        dataIndex: "updatedAt",
        key: "updatedAt",
        width: 220,
      },
      {
        title: "操作",
        key: "actions",
        width: 220,
        render: (_, record) => (
          <Space>
            <Button
              type="link"
              onClick={() => {
                window.open(csvDownloadUrl(record.id), "_blank");
              }}
            >
              下载
            </Button>
            <Popconfirm
              title="确定删除该 CSV？"
              okText="删除"
              cancelText="取消"
              onConfirm={async () => {
                try {
                  await deleteCsv(record.id);
                  message.success("CSV 已删除");
                  void loadCsvs();
                } catch (e) {
                  message.error(e instanceof Error ? e.message : "删除失败");
                }
              }}
            >
              <Button type="link" danger>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [loadCsvs],
  );

  const uploadProps: UploadProps = {
    accept: ".csv,text/csv",
    showUploadList: false,
    customRequest: async (opts) => {
      try {
        const file = opts.file as File;
        await uploadCsv(file);
        opts.onSuccess?.({}, new XMLHttpRequest());
        message.success("CSV 上传成功");
        void loadCsvs();
      } catch (e) {
        const err = e instanceof Error ? e : new Error("上传失败");
        opts.onError?.(err);
        message.error(err.message);
      }
    },
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <Card
        title="SIPp 场景脚本"
        extra={
          <Space wrap>
            <Input.Search
              allowClear
              placeholder="按名称查询"
              style={{ width: 260 }}
              onSearch={() => void load()}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <Button type="primary" onClick={openCreate}>
              新建脚本
            </Button>
            <Button onClick={() => void load()} loading={loading}>
              刷新
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
          在此维护 SIPp 使用的 XML 场景文件。运行页将从此处选择脚本。
        </Typography.Paragraph>
        <Table<ScenarioMeta>
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={{ pageSize: 10, showSizeChanger: true }}
        />
      </Card>

      <Card
        title="CSV 参数文件"
        extra={
          <Space wrap>
            <Input.Search
              allowClear
              placeholder="按 CSV 名称查询"
              style={{ width: 260 }}
              onSearch={() => void loadCsvs()}
              value={csvKeyword}
              onChange={(e) => setCsvKeyword(e.target.value)}
            />
            <Upload {...uploadProps}>
              <Button type="primary" icon={<UploadOutlined />}>
                上传 CSV
              </Button>
            </Upload>
            <Button onClick={() => void loadCsvs()} loading={csvLoading}>
              刷新
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
          上传 CSV 后，可在运行页选择并通过 SIPp 的 -inf 参数注入变量值。
        </Typography.Paragraph>
        <Table<CsvMeta>
          rowKey="id"
          loading={csvLoading}
          columns={csvColumns}
          dataSource={csvRows}
          pagination={{ pageSize: 8 }}
        />
      </Card>

      <Modal
        title={editingId ? "编辑脚本" : "新建脚本"}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        width={900}
        okText="保存"
        cancelText="取消"
        onOk={() => void submitModal()}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: true, message: "请输入名称" }]}
          >
            <Input placeholder="例如：注册压测" />
          </Form.Item>
          <Form.Item
            name="content"
            label="XML 内容"
            rules={[{ required: true, message: "请输入 XML" }]}
            hidden
          >
            <Input />
          </Form.Item>
          <CodeMirror
            value={editorValue}
            height="420px"
            theme={oneDark}
            extensions={[xml()]}
            basicSetup={{
              lineNumbers: true,
              foldGutter: true,
              autocompletion: true,
            }}
            onChange={(value: string) => {
              setEditorValue(value);
              form.setFieldValue("content", value);
            }}
          />
        </Form>
      </Modal>
    </Space>
  );
}
