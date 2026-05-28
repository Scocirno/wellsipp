# wellSIPp — SIPp 压测 Web 控制台

Linux + SIPp 3.7（或兼容）镜像上加 Web 控制台：管 XML 场景、UAC/UAS 跑压测、WebSocket 看 SIPp 输出。单容器可用。

## 功能说明

- **脚本** `/scenarios`：CRUD 场景；主文件 `scenario.xml`；同目录可传 `.wav`/`.pcap`/`.pcapng`；CodeMirror。列表每行支持 **「下载脚本」**：`GET /api/scenarios/:id/download` 流式返回 `{场景名称}.zip`，ZIP 根目录为扁平结构（`scenario.xml` + 同场景媒体），解压后即可作为 SIPp 工作目录。脚本管理页提供 **「上传脚本」**：先填写场景名称、选择单个 `.xml`（仅扩展名校验 + 与编辑器相同的粗略 XML 校验、自动去掉 UTF-8 BOM），若与已有名称仅英文大小写或首尾空格意义下重复会先二次确认；创建成功后与「新建」一致，可继续在弹窗内编辑 XML 并上传媒体。单文件建议不超过约 8MB（与接口 JSON 体积限制一致）。
- **运行** `/run`：
  - **快速模式** / **高级模式**（顶层 Tabs）：快速模式面向不熟悉 SIPp XML 的用户，不选脚本；高级模式与原先一致，自选场景。
  - **快速模式 — 场景名（精确匹配）**：UAC 固定 `simple-uac`，UAS 固定 `simple-uas`。须先在脚本管理 **「上传脚本」** 创建同名场景（内容存为 `scenario.xml`），并在该场景下上传 `.wav`；缺场景时运行页提示并禁用启动。
  - **快速模式 — 参数注入**：`POST /api/runs`（及编排器 campaign）可带 `sippKeys` 对象，后端校验后转为 SIPp **`-key 名 值`**；XML 内用 `[名]` 引用（见下表）。空字符串的域名类 key 不会出现在命令行。
  - **UAC（快速）**：主叫/被叫号码与域名、接通后音频及可选循环次数、通话时长范围（毫秒，每通在 ACK 后随机 pause，由 **simple-uac** 内 `assignrand` 等实现），以及目标地址、`-m`/速率/`-l`、可选 CSV 与本地端口（与高级 UAC 相同）。
  - **UAS（快速）**：振铃/接通时长范围（毫秒，每通呼叫在范围内随机由 **simple-uas.xml** 内 `assignrand` 等实现）、振铃与接通后各选一个 `.wav`、可选本地端口；无 CSV。
  - **高级模式**：**UAC** — 对端、`-m`、速率（每 X 秒 Y 次 → `-r≈Y/X`）、`-l`、可选 `-inf`、可选 `-p`；**UAS** — 自选场景、可选 CSV/端口。
  - cwd=场景目录 → XML 里 `./文件` 引用媒体。
  - Trace（默认开，`SIPP_TRACE=0` 关）：`-nostdin`、`-trace_screen`、`-trace_msg`、`-trace_stat`、`-stf .../wellsipp-<runId>.csv`、`-fd 1`；WS 增量推 `sip`/`stat`/`metrics`/`line`；screen 日志多进程结束才有实质内容。
  - 报告：`DATA_DIR/reports/<runId>.json|.html`；`GET /api/runs/<runId>/report`、`.html`；`GET /api/runs/<runId>/traces`。
  - WS：`/api/runs/<runId>/stream` 发 `{"type":"prefs","receiveSip":true,"receiveStat":false}` 控 sip/stat 推送。
- **单实例**：每台 **worker**（原 wellsipp 服务）上同时只一个 SIPp 进程。
- **多机编排**：可选部署 `orchestrator/`：浏览器只连编排器；编排器从 **目录服务**（`CATALOG_BASE_URL`，通常为某台 worker 或独立 catalog 节点）拉取场景与媒体，经 Token 保护的 `PUT /api/worker/scenarios/:id` 等接口推送到各 worker，再在各机 `POST /api/runs` 启动 SIPp；实时日志经编排器 WebSocket 多路复用（`GET /api/bootstrap` 返回 `mode: orchestrator` 时运行页显示多 worker 选择）。编排器模式下菜单提供 **「Worker 列表」**：维护 worker 并写入 **`WORKERS_FILE`**（默认 `workers.json`，与 `WORKERS_JSON` 的优先级见下文）。详见下文「多机编排」。

## 结构

- 前端 `client/`：React + TS + Vite + Ant Design。
- 后端 `server/`：Express + `ws`（**worker**：起 SIPp、场景存储、可选受 Token 保护的 worker 同步 API）。
- 编排器 `orchestrator/`：Express + `ws` + `http-proxy-middleware`；将 `/api/scenarios`、`/api/csvs` 按完整路径转发到 `CATALOG_BASE_URL`（与 worker 路由一致，避免误打到目录根返回 HTML 致 JSON 解析失败）；聚合多机 campaign 与实时流。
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

建议 CSV 文件大小不超过 5MB（可用 `CSV_MAX_BYTES` 环境变量调整）。超过上限或扩展名不是 `.csv` 时，接口会返回 JSON 错误说明（编排器代理后前端可直接显示），而不再是 HTML 的 `Internal Server Error`。

## 场景内媒体文件（wav / pcap）

1. 在脚本管理页创建或打开场景，保存后可在弹窗下半部分上传多个媒体文件。
2. 在 XML 中使用相对路径引用，例如 `./audio.wav`、`./rtp.pcap`（与 `scenario.xml` 同级）。
3. 运行 SIPp 时进程工作目录为该场景目录，`-sf scenario.xml`，便于 `play_pcap_audio`、`rtp_stream` 等按相对路径加载。

若 SIPp 报错 `Missing mandatory payload_name parameter in rtp_stream action`，说明场景里 `rtp_stream` 使用了逗号分隔参数但缺少第四项。请改为四段形式：`文件名,循环次数,负载类型,负载格式名`，例如 `./audio.wav,-1,8,PCMA/8000`（8=PCMA，0=PCMU，9=G722，18=G729；格式名需与 SDP 一致，如 `PCMU/8000`、`G722/8000`、`iLBC/8000`）。

媒体单文件大小默认上限约 100MB（可用 `MEDIA_MAX_BYTES` 调整）。文件名仅允许字母、数字、`_`、`.`、`-`。

## 快速模式脚本约定（`-key` / `[占位符]`）

上传场景时 **名称必须精确为** `simple-uac` 或 `simple-uas`（区分大小写）。XML 中在需要处使用方括号占位，例如 From/To URI、`play_pcap_audio` 的文件名 `./[play_wav]`。

**simple-uac（UAC）**

| 表单 | `-key` | XML 示例 |
|------|--------|----------|
| 主叫号码 | `caller_user` | `sip:[caller_user]@[caller_domain]` |
| 主叫域名（可空） | `caller_domain` | 可省略 key，XML 内自行处理空域名 |
| 被叫号码 | `callee_user` | Request-URI / To |
| 被叫域名（可空） | `callee_domain` | |
| 接通后音频 | `play_wav` | `rtp_stream` 使用 `[play_wav_rtp]` |
| 音频循环次数（可选） | `play_wav_loop` | 不单独传给 SIPp；后端派生 `play_wav_rtp` 第二段，默认 `1`，`-1` 为无限循环 |
| 音频编码（可选） | `play_wav_codec` | 不单独传给 SIPp；派生 `play_wav_rtp` 第三、四段，值为 `0,PCMU/8000` 或 `8,PCMA/8000`，默认 `8,PCMA/8000` |
| 通话最小时长(ms) | `call_min_ms` | 与 `call_max_ms` 一起供 XML 内 `assignrand` 等做每通随机通话停留 |
| 通话最大时长(ms) | `call_max_ms` | |

`play_wav_rtp` 由后端根据 `play_wav`、`play_wav_loop` 与 `play_wav_codec` 自动生成 `-key play_wav_rtp`，格式 `./文件名,循环次数,负载类型,负载格式名`（循环次数默认 `1`；编码默认 `8,PCMA/8000`）。

**simple-uac XML 片段（ACK 之后，需自行写入已上传场景的 `scenario.xml`）**

平台不随仓库分发 `simple-uac.xml`；若已上传场景仍无通话时长逻辑，请在 ACK 后增加类似片段（`[$call_min_ms]` / `[$call_max_ms]` 由 `-key` 注入）：

```xml
<nop>
  <action>
    <assignrand assign_to="call_ms" min="[$call_min_ms]" max="[$call_max_ms]" />
  </action>
</nop>
<nop>
  <action>
    <exec rtp_stream="[play_wav_rtp]" />
    <pause milliseconds="[$call_ms]" />
  </action>
</nop>
```

说明：时长由 `pause` 控制，不保证 `rtp_stream` 一定播完（短 pause 可能提前 BYE，长音频可能被截断）。SIPp 中 `rtp_stream` 可能阻塞，若现场行为与预期不符，请按 SIPp 版本调整动作顺序；平台只保证 `-key` 注入正确。

**simple-uas（UAS）**

| 表单 | `-key` | 说明 |
|------|--------|------|
| 振铃最小时长(ms) | `ring_min_ms` | 与 `ring_max_ms` 一起供 XML 内 `assignrand` 等做每通随机振铃时长 |
| 振铃最大时长(ms) | `ring_max_ms` | |
| 接通最小时长(ms) | `answer_min_ms` | 与 `answer_max_ms` 一起供接通后时长随机 |
| 接通最大时长(ms) | `answer_max_ms` | |
| 振铃音频 | `ring_wav` | `rtp_stream` 使用 `[ring_wav_rtp]`（勿写 `./[$ring_wav],...`） |
| 振铃音频循环次数（可选） | `ring_wav_loop` | 派生 `ring_wav_rtp` 第二段；未填时默认 `-1`（振铃期间循环） |
| 振铃音频编码（可选） | `ring_wav_codec` | 派生 `ring_wav_rtp` 第三、四段，默认 `8,PCMA/8000` |
| 接通后音频 | `answer_wav` | `rtp_stream` 使用 `[answer_wav_rtp]`（勿写 `./[$answer_wav],...`） |
| 接通后音频循环次数（可选） | `answer_wav_loop` | 派生 `answer_wav_rtp` 第二段，默认 `1` |
| 接通后音频编码（可选） | `answer_wav_codec` | 派生 `answer_wav_rtp` 第三、四段，默认 `8,PCMA/8000` |

`ring_wav_rtp` / `answer_wav_rtp` 由后端根据对应 `*_wav`、`*_wav_loop` 与 `*_wav_codec` 自动生成，格式 `./文件名,循环次数,负载类型,负载格式名`（编码默认 `8,PCMA/8000`）。

**simple-uas XML 片段（振铃与接通后播放，勿在 `rtp_stream` 内拼接 `[$ring_wav]` / `[$answer_wav]`）**

SIPp **不能**在 `<pause distribution="uniform" min="[ring_min_ms]" …/>` 的 `min`/`max` 里使用 `-key`：这些属性在加载 XML 时就必须是数字，否则会报 `is not a floating point number`。应先用 `assignstr`/`todouble` 读入 `[ring_min_ms]`/`[ring_max_ms]`，再用 `sample`（0–1）与算术得到随机毫秒数，最后用 `<pause variable="…"/>`。仓库内 `simple-uas.xml` 已按此实现，上传为 `scenario.xml` 即可。

```xml
<!-- 183 之后振铃：示例见仓库根目录 simple-uas.xml -->
<nop>
  <action>
    <exec rtp_stream="[ring_wav_rtp]" />
    <assignstr assign_to="ring_min_str" value="[ring_min_ms]" />
    <todouble assign_to="1" variable="ring_min_str" />
    <!-- … sample + 算术 → 变量 3 … -->
  </action>
</nop>
<pause variable="3"/>
```

接口 `POST /api/runs` 请求体示例（快速 UAC 片段）：

```json
{
  "scenarioId": "<simple-uac 的 uuid>",
  "mode": "uac",
  "sippKeys": {
    "caller_user": "1001",
    "callee_user": "2000",
    "play_wav": "hold.wav",
    "play_wav_loop": "3",
    "call_min_ms": "5000",
    "call_max_ms": "30000"
  },
  "uac": {
    "target": "192.168.1.10:5060",
    "maxCalls": 10,
    "intervalSec": 1,
    "callsPerInterval": 1,
    "maxConcurrent": 5
  }
}
```

压测报告 JSON 在存在 `sippKeys` 时会附带该字段，便于核对。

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

Vite 代理 `/api`、WS → 默认 `http://127.0.0.1:17080`（**worker**）；可通过环境变量 **`VITE_API_PROXY_TARGET`** 指向编排器（例如 `http://127.0.0.1:17180`）以便多机联调。**菜单「Worker 列表」与 `GET/PUT /api/workers` 仅编排器提供**；若仍用默认代理访问该页，接口会落到 worker 并可能返回 HTML，浏览器报 JSON 解析错误。先起后端再 `http://localhost:5173`。无 SIPp 时 UI/接口仍可测。

将 `YOUR_SIPP_IMAGE:tag` 替换为你已有的、已包含 `sipp` 且可在 `PATH` 中调用的镜像：

```bash
docker build -t wellsipp:latest --build-arg BASE_IMAGE=YOUR_SIPP_IMAGE:tag .
docker run -d --rm --name wellsipp-orch --network host -e ENABLE_ORCHESTRATOR=1 -v wellsipp-data:/data/scenarios wellsipp:latest
```

同一镜像内可选启动**编排器**（与 worker 共用前端静态资源；编排器默认监听 **17180**）。运行时加环境变量（`docker run -e` 或在 compose 里设置）：

```bash
docker run --rm --network host -e ENABLE_ORCHESTRATOR=1 -v wellsipp-data:/data/scenarios wellsipp:latest
```

- **`ENABLE_ORCHESTRATOR`**：设为 `1`、`true`、`yes`（大小写不敏感）时，在 worker 就绪后于后台启动编排器。
- **`ORCHESTRATOR_PORT`**：编排器 HTTP 端口，默认 `17180`（与 `PORT` 区分，worker 仍用 `PORT`，默认 `17080`）。
- **`CATALOG_BASE_URL`**：未设置时默认为 `http://127.0.0.1:<PORT>`，即本容器内的 worker。
- **`WORKERS_JSON`**：未设置时 entrypoint 会生成仅含「本容器」一条 worker（`baseUrl` 指向 `127.0.0.1:<PORT>`，`token` 与 **`WORKER_INGEST_TOKEN`** 对齐，便于与 worker 同步接口一致）。多机时请自行传入完整 `WORKERS_JSON`。
- **`WORKERS_FILE`**：编排器读取/写入的 worker 列表文件路径；未设置时默认为 **`$DATA_DIR/workers.json`**（`DATA_DIR` 未设置时与 worker 一致，默认 `/data/scenarios`）。**若该文件已存在**，编排器仅以文件为准；**若不存在**，启动时仍使用 **`WORKERS_JSON`**。在编排器 UI 菜单 **「Worker 列表」** 中可增删改并保存；**首次保存** 才会创建该文件；保存后立即刷新内存中的列表。`GET /api/workers` 不返回 token，仅 `tokenSet`；`PUT /api/workers` 提交整表，token 留空表示保留原值。允许保存空数组。

若运行时报 `exec /app/docker-entrypoint.sh: no such file or directory`，多为 **entrypoint 脚本使用了 Windows 换行（CRLF）**。请重新 `docker build`（当前 Dockerfile 已在构建时用 `sed` 去掉 `\r`），或在本仓库将 `docker-entrypoint.sh` 存为 LF（已提供 `.gitattributes`）。

编排 UI：`http://<宿主机>:17180`（若改了 `ORCHESTRATOR_PORT` 则换端口）。未启用编排器时，仅 worker 控制台：`http://<宿主机>:17080`（或你设置的 `PORT`）。

compose 默认 `debian:bookworm-slim` **无 SIPp** → `set BASE_IMAGE=...` 再 build。`network_mode: host`；卷 `wellsipp-scenarios` → `/data/scenarios`。

### 使用 docker-compose

默认 `BASE_IMAGE` 为 `debian:bookworm-slim`（**不含 SIPp**，仅便于验证 Web 与打包流程）。接入真实镜像：

```bash
set BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker compose build
docker compose up
```

启用编排器示例（与 `docker run` 相同变量，可在 `.env` 中设置 `ENABLE_ORCHESTRATOR=1`）：

```bash
set ENABLE_ORCHESTRATOR=1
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

镜像内置 `HEALTHCHECK`：`GET http://127.0.0.1:17080/api/health`（返回 JSON 含 `ok`；worker 含 `role: "worker"`）。

## 多机编排（Orchestrator）

组件角色：

- **Catalog（目录服务）**：与现有 worker 同源 API，存放「权威」场景与 CSV（`/api/scenarios`、`/api/csvs`）。通常即你日常编辑脚本的 wellsipp 实例（例如本机 `17080`）。
- **Worker（压测机）**：每台部署 wellsipp `server`，跑 SIPp；建议设置 **`WORKER_INGEST_TOKEN`**，仅允许携带 `Authorization: Bearer <token>` 的编排器调用 `PUT /api/worker/scenarios/:id`、`POST /api/worker/scenarios/:id/media`、`PUT /api/worker/csvs/:id`。未设置 Token 时不校验（仅适合内网开发）。
- **Orchestrator（编排器）**：环境变量 **`WORKERS_JSON`** 注册 worker 列表；**`CATALOG_BASE_URL`** 指向目录服务。运行页通过 `GET /api/bootstrap` 识别 `mode: orchestrator` 后显示多选 worker、单条 WebSocket 订阅 `/api/campaigns/<campaignId>/stream`（消息形如 `{"type":"mux","workerId":"...","msg":{...}}`）。

典型流程：

1. 在 catalog 上维护脚本与媒体（脚本管理页或 API）。
2. 各 worker 配置 `WORKER_INGEST_TOKEN` 与 `SIPP_LOCAL_IP` 等（每台机器独立）。
3. 启动编排器，浏览器打开编排器端口；运行页选择多台 worker → 启动：编排器尽力而为（部分失败不影响其它机），推送场景与可选 CSV 后调各机 `POST /api/runs`。
4. 「停止全部 worker」或「仅停某台」对应 `POST /api/campaigns/:id/stop`（可选 body `{"workerId":"..."}`）。

编排器 HTTP 端口默认 **`17180`**（`ORCHESTRATOR_PORT` / `PORT`）。`WORKERS_JSON` 示例：

```json
[
  {"id": "w1", "name": "压测机A", "baseUrl": "http://192.168.1.10:17080", "token": "与 worker 上 WORKER_INGEST_TOKEN 一致"},
  {"id": "w2", "name": "压测机B", "baseUrl": "http://192.168.1.11:17080", "token": "同上或各机不同"}
]
```

编排器本地启动（需已 `npm run build` 前端，或设置 `PUBLIC_DIR` 指向已有 `client/dist`）：

```bash
cd orchestrator && npm install
set CATALOG_BASE_URL=http://127.0.0.1:17080
set PUBLIC_DIR=..\client\dist
set WORKERS_JSON=[{"id":"local","name":"本机worker","baseUrl":"http://127.0.0.1:17080","token":""}]
npm run start
```

生产环境请使用 **HTTPS** 与强 Token，并仅在有权测试的内网暴露。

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
| `WORKER_INGEST_TOKEN` | 非空时，要求 `Authorization: Bearer <token>` 才能调用 `/api/worker/*` 同步接口；为空则不校验 | 未设置 |
| `ENABLE_ORCHESTRATOR` | **Docker 镜像**：设为 `1` / `true` / `yes` 时在同一容器内启动编排器（见 `ORCHESTRATOR_PORT`） | `0` |
| `ORCHESTRATOR_PORT` | **Docker 镜像**：编排器监听端口（仅当 `ENABLE_ORCHESTRATOR` 开启时生效） | `17180` |

### 编排器（`orchestrator/`）环境变量

| 变量 | 说明 | 默认 |
|------|------|------|
| `ORCHESTRATOR_PORT` / `PORT` | HTTP 监听端口 | `17180` |
| `CATALOG_BASE_URL` | 目录服务根 URL（无尾部 `/`） | `http://127.0.0.1:17080` |
| `WORKERS_JSON` | worker 数组 JSON：`id`、`name`、`baseUrl`、`token` | `[]` |
| `PUBLIC_DIR` | 前端静态资源（与 worker 相同构建产物） | `../../client/dist`（相对 `orchestrator/src`） |
| `MAX_CAMPAIGN_HISTORY` | 编排器为每条 campaign WS 保留的多路复用历史行数上限 | `8000` |

- 仅在你**有权测试**的网络与系统上使用压测功能。
- 场景内容由用户自行上传，请勿在不可信环境中暴露该服务到公网。

## 合规 / 限制

- 只压有权测的网络。
- 勿把不可信环境暴露公网。
- UAC 速率=平均 `-r`，非严格周期突发。
- UAS 高级 CLI 未全暴露；大 trace 占盘 → 清 `scenario_*_*.log`、`wellsipp-*.csv`、`reports/`。

## 许可证

请遵循 SIPp 与你所使用基础镜像的许可证要求。
