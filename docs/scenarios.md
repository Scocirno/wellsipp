← [返回 README](../README.md)

# 脚本、CSV 与媒体

## 项目结构

| 目录 | 说明 |
|------|------|
| `client/` | 前端：React + TypeScript + Vite + Ant Design |
| `server/` | Worker 后端：Express + `ws`，起 SIPp、场景存储、worker 同步 API |
| `orchestrator/` | 编排器：Express + `ws` + 代理，多机 campaign 与实时流聚合 |

场景存储：`DATA_DIR/<uuid>/` → `scenario.xml`、`meta.json`、媒体文件。旧格式 `{uuid}.xml` 在首次访问时自动迁移。

CSV 存储：`CSV_DIR`（默认 `DATA_DIR/csv`），`{uuid}.csv` + meta。

## 脚本管理（/scenarios）

- CRUD 场景；主文件为 `scenario.xml`。
- 同目录可上传 `.wav` / `.pcap` / `.pcapng` 媒体。
- 内置 CodeMirror 编辑器。
- **下载脚本**：`GET /api/scenarios/:id/download` 返回 `{场景名称}.zip`，根目录为扁平结构（`scenario.xml` + 媒体），解压后可作 SIPp 工作目录。
- **上传脚本**：填写场景名称、选择单个 `.xml`（扩展名校验 + 粗略 XML 校验、自动去掉 UTF-8 BOM）。若与已有名称仅英文大小写或首尾空格意义下重复，会先二次确认。单文件建议不超过约 8MB。

SIPp 运行时 cwd 为场景目录，使用 `-sf scenario.xml`，XML 内 `./文件` 引用同级媒体。

## UAC → CLI 参数映射

| 运行页字段 | SIPp 参数 |
|------------|-----------|
| 目标地址 | 最后一个位置参数，如 `192.168.0.10:5060` |
| 运行次数 | `-m <maxCalls>` |
| 最大并发 | `-l <maxConcurrent>` |
| 每 X 秒发起 Y 次 | `rate = Y / X`（calls/s）→ `-r <rate>`；过小会钳制为极小正数防 `-r 0` |
| CSV 参数文件 | `-inf <csv>` |
| 本地 SIP 端口 | `-p <port>` |

可通过 **`SIPP_BIN`** 覆盖可执行文件路径（默认 `sipp`）。

## CSV 参数文件

1. 脚本管理页下半部分「CSV 参数文件」上传 `.csv`。
2. 运行页选择 XML 脚本后，在「CSV 参数文件（可选）」选择对应 CSV。
3. 启动后，实时日志第一行命令中可见 `-inf /.../xxx.csv`。

建议 CSV 不超过 5MB（`CSV_MAX_BYTES` 可调）。超限或扩展名非 `.csv` 时，接口返回 JSON 错误说明。

## 场景内媒体（wav / pcap）

1. 创建或打开场景，保存后在弹窗下半部分上传媒体。
2. XML 中用相对路径引用：`./audio.wav`、`./rtp.pcap`。
3. 适用于 `play_pcap_audio`、`rtp_stream` 等动作。

### rtp_stream 四段格式

若 SIPp 报错 `Missing mandatory payload_name parameter in rtp_stream action`，说明缺少第四项。正确格式：

```
文件名,循环次数,负载类型,负载格式名
```

示例：`./audio.wav,-1,8,PCMA/8000`

| 负载类型 | 编码 |
|----------|------|
| 0 | PCMU/8000 |
| 8 | PCMA/8000 |
| 9 | G722/8000 |
| 18 | G729 |

格式名需与 SDP 一致。

媒体单文件默认上限约 100MB（`MEDIA_MAX_BYTES` 可调）。文件名仅允许字母、数字、`_`、`.`、`-`。

## 运行与 Trace

- 每台 Worker 同时只运行一个 SIPp 进程。
- Trace 默认开启（`SIPP_TRACE=0` 关闭）：`-nostdin`、`-trace_screen`、`-trace_msg`、`-trace_stat`、`-stf .../wellsipp-<runId>.csv`、`-fd 1`。
- WebSocket 增量推送 `sip` / `stat` / `metrics` / `line` 类型消息。
- screen 日志在多进程结束后才有实质内容。
- 报告：`DATA_DIR/reports/<runId>.json|.html`。
- WebSocket 偏好：`/api/runs/<runId>/stream` 发送 `{"type":"prefs","receiveSip":true,"receiveStat":false}` 控制 sip/stat 推送。

## 限制

- UAC 速率是平均 `-r`，非严格周期突发。
- UAS 高级 CLI 未全暴露。
- 大 trace 占磁盘 → 定期清理 `scenario_*_*.log`、`wellsipp-*.csv`、`reports/`。
