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
import { ImportOutlined, UploadOutlined } from "@ant-design/icons";
import CodeMirror from "@uiw/react-codemirror";
import { xml } from "@codemirror/lang-xml";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  createScenario,
  csvDownloadUrl,
  scenarioDownloadUrl,
  deleteCsv,
  deleteScenario,
  deleteScenarioMedia,
  fetchCsvs,
  fetchScenarioMedia,
  fetchScenarios,
  getScenario,
  type CsvMeta,
  type ScenarioMediaFile,
  uploadCsv,
  uploadScenarioMedia,
  updateScenario,
  type ScenarioMeta,
} from "../api";

/** 与 server `express.json({ limit: "8mb" })` 对齐，避免读入过大文件 */
const SCENARIO_XML_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

/** 抛出后由上传弹窗 onOk 继续向上抛，Ant Design Modal 不会因点「创建」而关闭 */
const UPLOAD_MODAL_STAY_OPEN = Symbol("UPLOAD_MODAL_STAY_OPEN");

function isFormValidateError(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "errorFields" in e &&
    Array.isArray((e as { errorFields?: unknown }).errorFields)
  );
}

function stripUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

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

function readFileAsUtf8Text(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result ?? ""));
    fr.onerror = () => reject(new Error("读取文件失败"));
    fr.readAsText(file, "UTF-8");
  });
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
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaRows, setMediaRows] = useState<ScenarioMediaFile[]>([]);
  const [form] = Form.useForm<{ name: string; content: string }>();
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadSubmitting, setUploadSubmitting] = useState(false);
  const [pendingXmlFile, setPendingXmlFile] = useState<File | null>(null);
  const [uploadForm] = Form.useForm<{ name: string }>();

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

  const loadMedia = useCallback(async (scenarioId: string) => {
    setMediaLoading(true);
    try {
      const list = await fetchScenarioMedia(scenarioId);
      setMediaRows(list);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "媒体列表加载失败");
      setMediaRows([]);
    } finally {
      setMediaLoading(false);
    }
  }, []);

  const openCreate = () => {
    setEditingId(null);
    setMediaRows([]);
    const initial = "<scenario name=\"new-scenario\">\n\n</scenario>\n";
    setEditorValue(initial);
    form.setFieldsValue({ name: "", content: initial });
    setModalOpen(true);
  };

  const openUploadModal = () => {
    uploadForm.resetFields();
    setPendingXmlFile(null);
    setUploadModalOpen(true);
  };

  const doFinishCreateFromUpload = async (nameTrim: string, content: string) => {
    const created = await createScenario({ name: nameTrim, content });
    setUploadModalOpen(false);
    setPendingXmlFile(null);
    uploadForm.resetFields();
    setEditingId(created.id);
    setEditorValue(content);
    form.setFieldsValue({ name: created.name, content });
    setModalOpen(true);
    message.success(
      "已创建，可继续上传 .wav / .pcap 等文件（与 scenario.xml 同目录）",
    );
    void load();
    await loadMedia(created.id);
  };

  const handleUploadModalOk = async () => {
    try {
      const { name } = await uploadForm.validateFields();
      const nameTrim = name.trim();
      if (!nameTrim) {
        message.warning("请输入名称");
        throw UPLOAD_MODAL_STAY_OPEN;
      }
      if (!pendingXmlFile) {
        message.warning("请选择 .xml 文件");
        throw UPLOAD_MODAL_STAY_OPEN;
      }
      if (pendingXmlFile.size > SCENARIO_XML_UPLOAD_MAX_BYTES) {
        message.error(
          `文件大小不能超过 ${Math.floor(SCENARIO_XML_UPLOAD_MAX_BYTES / 1024 / 1024)}MB`,
        );
        throw UPLOAD_MODAL_STAY_OPEN;
      }
      setUploadSubmitting(true);
      const raw = await readFileAsUtf8Text(pendingXmlFile);
      const content = stripUtf8Bom(raw);
      const xmlErr = validateXmlRough(content);
      if (xmlErr) {
        message.warning(xmlErr);
        throw UPLOAD_MODAL_STAY_OPEN;
      }
      const all = await fetchScenarios("");
      const dup = all.some(
        (r) => r.name.trim().toLowerCase() === nameTrim.toLowerCase(),
      );
      if (dup) {
        const go = await new Promise<boolean>((resolve) => {
          Modal.confirm({
            title: "已有同名场景",
            content:
              "列表中已存在相同名称（忽略英文大小写）的脚本，确定仍要创建新脚本吗？",
            okText: "仍要创建",
            cancelText: "取消",
            onOk: () => resolve(true),
            onCancel: () => resolve(false),
          });
        });
        if (!go) throw UPLOAD_MODAL_STAY_OPEN;
      }
      await doFinishCreateFromUpload(nameTrim, content);
    } catch (e: unknown) {
      if (e === UPLOAD_MODAL_STAY_OPEN) throw e;
      if (isFormValidateError(e)) throw e;
      if (e instanceof Error && e.message) message.error(e.message);
      throw e;
    } finally {
      setUploadSubmitting(false);
    }
  };

  const openEdit = async (record: ScenarioMeta) => {
    setEditingId(record.id);
    setMediaRows([]);
    form.setFieldsValue({ name: record.name, content: "" });
    setModalOpen(true);
    try {
      const detail = await getScenario(record.id);
      setEditorValue(detail.content);
      form.setFieldsValue({ name: detail.name, content: detail.content });
      await loadMedia(record.id);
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
        setModalOpen(false);
        void load();
      } else {
        const created = await createScenario(v);
        setEditingId(created.id);
        message.success("已创建，可继续上传 .wav / .pcap 等文件（与 scenario.xml 同目录）");
        void load();
        await loadMedia(created.id);
      }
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
        width: 280,
        render: (_, record) => (
          <Space>
            <Button type="link" onClick={() => void openEdit(record)}>
              编辑
            </Button>
            <Button
              type="link"
              onClick={() => {
                window.open(scenarioDownloadUrl(record.id), "_blank");
              }}
            >
              下载脚本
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

  const mediaColumns: ColumnsType<ScenarioMediaFile> = useMemo(
    () => [
      { title: "文件名", dataIndex: "name", key: "name" },
      {
        title: "大小",
        dataIndex: "size",
        key: "size",
        width: 110,
        render: (size: number) => `${(size / 1024).toFixed(1)} KB`,
      },
      {
        title: "操作",
        key: "actions",
        width: 100,
        render: (_, record) =>
          editingId ? (
            <Popconfirm
              title="确定删除该文件？"
              okText="删除"
              cancelText="取消"
              onConfirm={async () => {
                try {
                  await deleteScenarioMedia(editingId, record.name);
                  message.success("已删除");
                  void loadMedia(editingId);
                } catch (e) {
                  message.error(e instanceof Error ? e.message : "删除失败");
                }
              }}
            >
              <Button type="link" danger size="small">
                删除
              </Button>
            </Popconfirm>
          ) : null,
      },
    ],
    [editingId, loadMedia],
  );

  const mediaUploadProps: UploadProps = {
    accept: ".wav,.pcap,.pcapng,audio/wav,application/vnd.tcpdump.pcap",
    showUploadList: false,
    multiple: true,
    disabled: !editingId,
    customRequest: async (opts) => {
      if (!editingId) return;
      try {
        const file = opts.file as File;
        await uploadScenarioMedia(editingId, file);
        opts.onSuccess?.({}, new XMLHttpRequest());
        message.success(`已上传 ${file.name}`);
        void loadMedia(editingId);
      } catch (e) {
        const err = e instanceof Error ? e : new Error("上传失败");
        opts.onError?.(err);
        message.error(err.message);
      }
    },
  };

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
            <Button icon={<ImportOutlined />} onClick={openUploadModal}>
              上传脚本
            </Button>
            <Button onClick={() => void load()} loading={loading}>
              刷新
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
          每个场景为独立目录：主文件固定为 <Typography.Text code>scenario.xml</Typography.Text>
          ，可与多个 <Typography.Text code>.wav</Typography.Text> / <Typography.Text code>.pcap</Typography.Text>{" "}
          放在同一目录。运行 SIPp 时工作目录为该目录，XML 中请使用{" "}
          <Typography.Text code>./文件名</Typography.Text> 引用。也可点击「上传脚本」从本地选择单个{" "}
          <Typography.Text code>.xml</Typography.Text> 导入为主场景文件。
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
        title="上传脚本"
        open={uploadModalOpen}
        onCancel={() => {
          setUploadModalOpen(false);
          setPendingXmlFile(null);
          uploadForm.resetFields();
        }}
        okText="创建"
        cancelText="取消"
        confirmLoading={uploadSubmitting}
        onOk={() => void handleUploadModalOk()}
        destroyOnClose
      >
        <Form form={uploadForm} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="场景名称"
            rules={[{ required: true, message: "请输入场景名称" }]}
          >
            <Input
              placeholder={
                pendingXmlFile
                  ? pendingXmlFile.name.replace(/\.xml$/i, "") || "例如：注册压测"
                  : "例如：注册压测"
              }
            />
          </Form.Item>
          <Form.Item label="XML 文件" required>
            <Upload
              accept=".xml,application/xml,text/xml"
              maxCount={1}
              fileList={
                pendingXmlFile
                  ? [
                      {
                        uid: "-1",
                        name: pendingXmlFile.name,
                        status: "done",
                      },
                    ]
                  : []
              }
              beforeUpload={(file) => {
                if (!file.name.toLowerCase().endsWith(".xml")) {
                  message.error("仅支持 .xml 文件");
                  return Upload.LIST_IGNORE;
                }
                setPendingXmlFile(file);
                return false;
              }}
              onRemove={() => {
                setPendingXmlFile(null);
              }}
            >
              <Button icon={<UploadOutlined />}>选择 .xml 文件</Button>
            </Upload>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
              内容将保存为 <Typography.Text code>scenario.xml</Typography.Text>；单文件建议不超过{" "}
              {Math.floor(SCENARIO_XML_UPLOAD_MAX_BYTES / 1024 / 1024)}MB。会自动去除 UTF-8 BOM。
            </Typography.Paragraph>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingId ? "编辑脚本" : "新建脚本"}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        width={920}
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
            label="XML 内容（保存后为 scenario.xml）"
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

        <Typography.Title level={5} style={{ marginTop: 16 }}>
          音视频 / PCAP（与 scenario.xml 同级）
        </Typography.Title>
        {editingId ? (
          <>
            <Space style={{ marginBottom: 8 }}>
              <Upload {...mediaUploadProps}>
                <Button icon={<UploadOutlined />}>上传 .wav / .pcap / .pcapng</Button>
              </Upload>
              <Button
                size="small"
                onClick={() => void loadMedia(editingId)}
                loading={mediaLoading}
              >
                刷新媒体列表
              </Button>
            </Space>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
              单文件大小受服务端 <Typography.Text code>MEDIA_MAX_BYTES</Typography.Text> 限制（默认约
              100MB）。
            </Typography.Paragraph>
            <Table<ScenarioMediaFile>
              rowKey="name"
              size="small"
              loading={mediaLoading}
              columns={mediaColumns}
              dataSource={mediaRows}
              pagination={false}
            />
          </>
        ) : (
          <Typography.Paragraph type="secondary">
            请先点击「保存」创建脚本；创建成功后可上传多个媒体文件。XML 内请使用相对路径，例如{" "}
            <Typography.Text code>./prompt.wav</Typography.Text>、<Typography.Text code>./stream.pcap</Typography.Text>
            。
          </Typography.Paragraph>
        )}
      </Modal>
    </Space>
  );
}
