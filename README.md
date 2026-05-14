# wellSIPp — SIPp 压测 Web 控制台

Linux + SIPp 3.7（或兼容）镜像上加 Web 控制台：管 XML 场景、UAC/UAS 跑压测、WebSocket 看 SIPp 输出。单容器可用。

## 功能说明

- **脚本** `/scenarios`：CRUD 场景；主文件 `scenario.xml`；同目录可传 `.wav`/`.pcap`/`.pcapng`；CodeMirror。脚本管理页提供 **「上传脚本」**：先填写场景名称、选择单个 `.xml`（仅扩展名校验 + 与编辑器相同的粗略 XML 校验、自动去掉 UTF-8 BOM），若与已有名称仅英文大小写或首尾空格意义下重复会先二次确认；创建成功后与「新建」一致，可继续在弹窗内编辑 XML 并上传媒体。单文件建议不超过约 8MB（与接口 JSON 体积限制一致）。
- **运行** `/run`：
  - **UAC**：对端、`-m`、速率（每 X 秒 Y 次 → `-r≈Y/X`）、`-l`、可选 `-inf`、可选 `-p`。
  - **UAS**：选场景；cwd=场景目录；`-sf scenario.xml`。
  - cwd=场景目录 → XML 里 `./文件` 引用媒体。
  - Trace（默认开，`SIPP_TRACE=0` 关）：`-nostdin`、`-trace_screen`、`-trace_msg`、`-trace_stat`、`-stf .../wellsipp-<runId>.csv`、`-fd 1`；WS 增量推 `sip`/`stat`/`metrics`/`line`；screen 日志多进程结束才有实质内容。
  - 报告：`DATA_DIR/reports/<runId>.json|.html`；`GET /api/runs/<runId>/report`、`.html`；`GET /api/runs/<runId>/traces`。
  - WS：`/api/runs/<runId>/stream` 发 `{"type":"prefs","receiveSip":true,"receiveStat":false}` 控 sip/stat 推送。
- **单实例**：同时只一个 SIPp 进程。

## 结构

- 前端 `client/`：React + TS + Vite + Ant Design。
- 后端 `server/`：Express + `ws`。
- 场景：`DATA_DIR/<uuid>/` → `scenario.xml`、`meta.json`、媒体；旧 `{uuid}.xml` 首次访问迁移。
- CSV：`CSV_DIR`（默认 `DATA_DIR/csv`），`{uuid}.csv` + meta。

## UAC → CLI

目标=最后位置参数；`-m`；`-l`；`-r` 来自 Y/X（过小会钳制防 0）；`-inf`；`-p`。`SIPP_BIN` 覆盖 `sipp` 路径。

- **目标地址**：作为 SIPp 的最后一个位置参数（如 `192.168.0.10:5060`）。
- **运行次数**：`-m <maxCalls>`。
- **最大并发**：`-l <maxConcurrent>`。
- **每 X 秒发起 Y 次**：先换算平均呼叫速率 `rate = Y / X`（单位：calls/s），再传 `-r <rate>`。若速率过小，会钳制为极小正数以避免 `-r 0`。
- **CSV 参数文件**：运行页可选 CSV，后端会传入 `-inf <csv>`，供 XML 场景中的变量替换使用。
- **本地 SIP 端口**：运行页可选端口，后端会传入 `-p <port>`，用于指定本地监听/发送端口。

可通过环境变量 **`SIPP_BIN`** 覆盖可执行文件路径（默认可执行文件名为 `sipp`）。

## CSV 参数文件使用流程

1. 在脚本管理页下半部分「CSV 参数文件」点击上传，上传 `.csv` 文件。
2. 打开运行页，先选择 XML 脚本，再在「CSV 参数文件（可选）」选择对应 CSV。
3. 点击启动后，可在实时日志第一行命令里看到 `-inf /.../xxx.csv`。

建议 CSV 文件大小不超过 5MB（可用 `CSV_MAX_BYTES` 环境变量调整）。

## 场景内媒体文件（wav / pcap）

1. 在脚本管理页创建或打开场景，保存后可在弹窗下半部分上传多个媒体文件。
2. 在 XML 中使用相对路径引用，例如 `./audio.wav`、`./rtp.pcap`（与 `scenario.xml` 同级）。
3. 运行 SIPp 时进程工作目录为该场景目录，`-sf scenario.xml`，便于 `play_pcap_audio`、`rtp_stream` 等按相对路径加载。

若 SIPp 报错 `Missing mandatory payload_name parameter in rtp_stream action`，说明场景里 `rtp_stream` 使用了逗号分隔参数但缺少第四项。请改为四段形式：`文件名,循环次数,负载类型,负载格式名`，例如 `./audio.wav,-1,8,PCMA/8000`（8=PCMA，0=PCMU，9=G722，18=G729；格式名需与 SDP 一致，如 `PCMU/8000`、`G722/8000`、`iLBC/8000`）。

媒体单文件大小默认上限约 100MB（可用 `MEDIA_MAX_BYTES` 调整）。文件名仅允许字母、数字、`_`、`.`、`-`。

## 本地开发

Node 20+。

```bash
cd server && npm install
set DATA_DIR=..\data\scenarios
set PUBLIC_DIR=..\client\dist
npm run start
```

```bash
cd client && npm install && npm run dev
```

Vite 代理 `/api`、WS → `127.0.0.1:17080`；先起后端再 `http://localhost:5173`。无 SIPp 时 UI/接口仍可测。

将 `YOUR_SIPP_IMAGE:tag` 替换为你已有的、已包含 `sipp` 且可在 `PATH` 中调用的镜像：

```bash
docker build -t wellsipp:latest --build-arg BASE_IMAGE=YOUR_SIPP_IMAGE:tag .
docker run --rm --network host -v wellsipp-data:/data/scenarios wellsipp:latest
```

浏览器 `http://localhost:17080`。compose 默认 `debian:bookworm-slim` **无 SIPp** → `set BASE_IMAGE=...` 再 build。`network_mode: host`；卷 `wellsipp-scenarios` → `/data/scenarios`。

### 使用 docker-compose

默认 `BASE_IMAGE` 为 `debian:bookworm-slim`（**不含 SIPp**，仅便于验证 Web 与打包流程）。接入真实镜像：

```bash
set BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker compose build
docker compose up
```

当前 `docker-compose.yml` 已配置 `network_mode: host`，无需 `ports` 映射。  
数据持久化：命名卷 `wellsipp-scenarios` 挂载到 `/data/scenarios`。

### 基础镜像为 Alpine 时

若 `BASE_IMAGE` 为 Alpine 系且 `apt-get` 不可用，请自行修改 `Dockerfile` 中安装 Node 与 curl 的包管理段落，例如：

```dockerfile
RUN apk add --no-cache nodejs npm curl
```

并删除基于 `apt-get` 的 `RUN` 块，避免构建失败。

### 健康检查

镜像内置 `HEALTHCHECK`：`GET http://127.0.0.1:17080/api/health`。

## 环境变量

| 变量 | 说明 | 默认 |
|------|------|------|
| `PORT` | HTTP 监听端口 | `17080` |
| `DATA_DIR` | 场景 XML 存储目录 | `./data/scenarios`（代码默认）；镜像内 `/data/scenarios` |
| `CSV_DIR` | CSV 存储目录 | `DATA_DIR/csv` |
| `CSV_MAX_BYTES` | CSV 上传大小上限（字节） | `5242880`（5MB） |
| `MEDIA_MAX_BYTES` | 场景内 wav/pcap 单文件上传上限（字节） | `104857600`（100MB） |
| `PUBLIC_DIR` | 前端静态资源目录 | `server/public`（相对构建产物） |
| `SIPP_BIN` | SIPp 可执行文件 | `sipp` |
| `SIPP_LOCAL_IP` | 传给 SIPp 的 `-i` 本地 IP（点分十进制）。在容器内主机名无法 DNS 解析时**必须**设置或依赖服务端自动探测的首个非回环 IPv4，否则 UAS 可能因 `getaddrinfo` 失败立即退出（255） | 未设置时自动取首个非 `internal` 的 IPv4；无可用地址则不传 `-i` |
| `SIPP_TRACE` | 设为 `0` 时关闭自动 trace（无统计 CSV / 信令文件 tail，仅生成精简报告） | 默认开启 trace |

## 合规与安全

- 仅在你**有权测试**的网络与系统上使用压测功能。
- 场景内容由用户自行上传，请勿在不可信环境中暴露该服务到公网。

## 合规 / 限制

- 只压有权测的网络。
- 勿把不可信环境暴露公网。
- UAC 速率=平均 `-r`，非严格周期突发。
- UAS 高级 CLI 未全暴露；大 trace 占盘 → 清 `scenario_*_*.log`、`wellsipp-*.csv`、`reports/`。

## 许可证

请遵循 SIPp 与你所使用基础镜像的许可证要求。
