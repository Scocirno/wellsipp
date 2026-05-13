# wellSIPp — SIPp 压测 Web 控制台

在已包含 **SIPp 3.5.3**（或兼容版本）可执行文件的 Linux 镜像中，增加 Web 控制台：管理 XML 场景、以 **UAC / UAS** 模式启动压测，并通过 WebSocket **实时查看 SIPp 输出**。单容器即可使用。

## 功能说明

1. **脚本管理**（`/scenarios`）：新建、编辑、删除、按名称查询 SIPp 场景；主 XML 固定保存为 `scenario.xml`；可在同一场景目录下上传多个 `.wav` / `.pcap` / `.pcapng`；编辑弹窗使用 CodeMirror，支持 XML 语法高亮。
2. **运行脚本**（`/run`）：
   - **UAC**：填写对端地址、总呼叫次数（`-m`）、每 `X` 秒发起 `Y` 次（映射为平均速率 `-r ≈ Y/X` calls/s）、最大并发（`-l`），向目标发起呼叫。
   - **UAS**：选择脚本并启动；工作目录为场景目录，`sipp` 使用 `-sf scenario.xml`。
   - 两种模式都可选 CSV 参数文件，启动时自动附加 `-inf <csv>`。
   - 两种模式都可选本地 SIP 端口，填写后会附加 `-p <port>`（例如 `-p 8888`）。
   - 启动时子进程 **cwd** 为该场景目录，XML 中请用 `./文件名` 引用同目录下的 `.wav` / `.pcap`（如 `play_pcap_audio`、`rtp_stream`）。
   - **实时指标与信令**（默认开启，可用 `SIPP_TRACE=0` 关闭）：后端为 SIPp 追加 `-nostdin`、`-trace_screen`、`-trace_msg`、`-trace_stat`、`-stf <场景目录>/wellsipp-<runId>.csv`、`-fd 1`（统计 CSV 约每秒写入）。在场景目录下还会生成 `scenario_<pid>_messages.log`；`scenario_<pid>_screen.log` 由 `-trace_screen` 产生，SIPp 通常在进程结束（或 SIGUSR2）时才写入实质内容，故控制台仅对 **messages 与统计 CSV** 做增量推送（`sip`、`stat`、`metrics`），外加 `line`（stdout/stderr）。HTML 报告仍会尝试附带屏幕日志尾部节选。
   - **压测报告**：进程退出后，后端将摘要写入 `DATA_DIR/reports/<runId>.json` 与 `.html`；前端自动轮询 `GET /api/runs/<runId>/report` 并展示「在新标签打开 HTML 报告」链接。亦可直接访问 `GET /api/runs/<runId>/report.html`。`GET /api/runs/<runId>/traces` 返回本次运行相关日志文件名（basename）。
3. **实时输出**：除 SIPp 标准输出外，另见上文的 trace WebSocket 类型；进程结束时推送退出码。运行页对 **SIP 信令**、**统计 CSV** 两类推送提供「开 / 停」开关：关闭后该连接不再收到对应类型的 WebSocket 消息（减轻高并发时的前端与网络压力）；顶部「实时指标」仍接收 `metrics` 消息。客户端可向 `/api/runs/<runId>/stream` 发送 JSON：`{"type":"prefs","receiveSip":true,"receiveStat":false}`。
4. **单实例**：同一时间只允许一个 SIPp 进程，避免端口与网卡争用。

## 技术结构

- 前端：`client/` — React + TypeScript + Vite + Ant Design。
- 后端：`server/` — Node.js + Express + `ws`，托管构建后的静态页面，REST 管理场景，WebSocket 推送日志。
- 场景存储：默认目录 `DATA_DIR`（容器内 `/data/scenarios`）。每个场景为子目录 `DATA_DIR/<uuid>/`，包含：
  - `scenario.xml`：主场景文件（页面里编辑的内容会保存为此文件名）
  - `meta.json`：名称与时间戳元数据
  - 任意多个媒体文件：`*.wav`、`*.pcap`、`*.pcapng`（通过脚本管理页上传）
  - 旧版扁平文件 `{uuid}.xml` + `{uuid}.meta.json` 会在首次访问时**自动迁移**到上述目录结构
- CSV 存储：默认目录 `CSV_DIR`（默认 `DATA_DIR/csv`），每个 CSV 为 `{uuid}.csv` 与 `{uuid}.csv.meta.json`。
- 压测报告：默认目录 `DATA_DIR/reports/`，每次运行为 `{runId}.json` 与 `{runId}.html`（与场景目录分离，便于备份）。

## UAC 参数与 SIPp 命令行对应关系

后端组装命令（参数数组方式传入，不经过 shell）：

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

1. 安装 [Node.js](https://nodejs.org/) 20+（含 npm）。
2. 后端：

```bash
cd server
npm install
set DATA_DIR=..\data\scenarios
set PUBLIC_DIR=..\client\dist
npm run start
```

3. 前端（另开终端）。若编辑器提示找不到 `antd` / `vite` 等模块，请确认已在 `client` 目录执行过 `npm install` 且存在 `client/node_modules`。

```bash
cd client
npm install
npm run dev
```

开发时 Vite 将 `/api` 与 WebSocket 代理到 `http://127.0.0.1:17080`。请先启动后端再打开 `http://localhost:5173`。

若本机未安装 SIPp，运行页启动会失败，但可验证接口与 UI。

## 构建与运行 Docker 镜像

### 使用自带 SIPp 的基础镜像（推荐）

将 `YOUR_SIPP_IMAGE:tag` 替换为你已有的、已包含 `sipp` 且可在 `PATH` 中调用的镜像：

```bash
docker build -t wellsipp:latest --build-arg BASE_IMAGE=YOUR_SIPP_IMAGE:tag .
docker run --rm --network host -v wellsipp-data:/data/scenarios wellsipp:latest
```

浏览器访问：`http://localhost:17080`。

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

## 已知限制

- UAC 的「每 X 秒 Y 次」当前实现为**平均速率**映射到 `-r`，非严格周期突发；更精细的节奏需在 XML 场景内控制。
- UAS 的监听端口、媒体与路由依赖 XML 与网络环境，页面未暴露全部 SIPp 高级参数；需要时可扩展表单或「高级：附加参数」功能（需谨慎校验防注入）。
- 长时间、高话务压测时，`-trace_msg` 产生的信令日志可能很大，请注意磁盘空间；可适当调大 `DATA_DIR` 所在卷或定期清理场景目录下的 `scenario_*_*.log`、`wellsipp-*.csv` 与 `reports/` 内旧文件。

## 许可证

请遵循 SIPp 与你所使用基础镜像的许可证要求。
