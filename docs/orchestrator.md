← [返回 README](../README.md)

# 多机编排（Orchestrator）

可选部署 `orchestrator/`：浏览器只连编排器；编排器从 **目录服务** 拉取场景与媒体，推送到各 Worker，再在各机启动 SIPp；实时日志经编排器 WebSocket 多路复用。

## 组件角色

```mermaid
flowchart TB
  Browser[Browser]
  Orch[Orchestrator]
  Catalog[Catalog Worker]
  W1[Worker 1]
  W2[Worker 2]

  Browser --> Orch
  Orch -->|读取场景/CSV| Catalog
  Orch -->|PUT /api/worker/scenarios| W1
  Orch -->|PUT /api/worker/scenarios| W2
  Orch -->|POST /api/runs| W1
  Orch -->|POST /api/runs| W2
```

| 组件 | 说明 |
|------|------|
| **Catalog（目录服务）** | 存放权威场景与 CSV（`/api/scenarios`、`/api/csvs`）。通常即日常编辑脚本的 wellsipp 实例（如本机 `17080`）。 |
| **Worker（压测机）** | 每台部署 wellsipp `server`，跑 SIPp。建议设置 **`WORKER_INGEST_TOKEN`**，仅允许编排器调用 `PUT /api/worker/scenarios/:id`、`POST /api/worker/scenarios/:id/media`、`PUT /api/worker/csvs/:id`。未设置 Token 时不校验（仅适合内网开发）。 |
| **Orchestrator（编排器）** | 通过 **`WORKERS_JSON`** 注册 worker 列表；**`CATALOG_BASE_URL`** 指向目录服务。运行页通过 `GET /api/bootstrap` 识别 `mode: orchestrator` 后显示多选 worker、单条 WebSocket 订阅 `/api/campaigns/<campaignId>/stream`（消息形如 `{"type":"mux","workerId":"...","msg":{...}}`）。 |

编排器将 `/api/scenarios`、`/api/csvs` 按完整路径转发到 `CATALOG_BASE_URL`（与 worker 路由一致，避免误打到目录根返回 HTML 导致 JSON 解析失败）。

## 典型流程

1. 在 Catalog 上维护脚本与媒体（脚本管理页或 API）。
2. 各 Worker 配置 `WORKER_INGEST_TOKEN` 与 `SIPP_LOCAL_IP` 等（每台独立）。
3. 启动编排器，浏览器打开编排器端口；运行页选择多台 Worker → 启动：编排器尽力而为（部分失败不影响其它机），推送场景与可选 CSV 后调各机 `POST /api/runs`。
4. 「停止全部 worker」或「仅停某台」对应 `POST /api/campaigns/:id/stop`（可选 body `{"workerId":"..."}`）。

## Docker 同一镜像内启用

**PowerShell**

```powershell
$env:ENABLE_ORCHESTRATOR = "1"
docker compose up
```

**bash**

```bash
export ENABLE_ORCHESTRATOR=1
docker compose up
```

| 变量 | 说明 |
|------|------|
| `ENABLE_ORCHESTRATOR` | `1` / `true` / `yes` 时在 worker 就绪后后台启动编排器 |
| `ORCHESTRATOR_PORT` | 编排器 HTTP 端口，默认 `17180`（worker 仍用 `PORT`，默认 `17080`） |
| `CATALOG_BASE_URL` | 未设置时默认为 `http://127.0.0.1:<PORT>`，即本容器内 worker |
| `WORKERS_JSON` | 未设置时 entrypoint 生成仅含本容器一条 worker |
| `WORKERS_FILE` | 编排器读写 worker 列表文件；默认 `$DATA_DIR/workers.json`。文件已存在时以文件为准；不存在时用 `WORKERS_JSON` |

编排器 UI 菜单 **「Worker 列表」** 可增删改并保存 worker；首次保存才创建文件。`GET /api/workers` 不返回 token，仅 `tokenSet`；`PUT /api/workers` 提交整表，token 留空保留原值。

编排 UI：`http://<宿主机>:17180`。未启用编排器时，Worker 控制台：`http://<宿主机>:17080`。

### docker run 示例

```bash
docker build -t wellsipp:latest --build-arg BASE_IMAGE=YOUR_SIPP_IMAGE:tag .
docker run -d --rm --name wellsipp-orch --network host \
  -e ENABLE_ORCHESTRATOR=1 \
  -v wellsipp-data:/data/scenarios \
  wellsipp:latest
```

## WORKERS_JSON 示例

```json
[
  {"id": "w1", "name": "压测机A", "baseUrl": "http://192.168.1.10:17080", "token": "与 worker 上 WORKER_INGEST_TOKEN 一致"},
  {"id": "w2", "name": "压测机B", "baseUrl": "http://192.168.1.11:17080", "token": "同上或各机不同"}
]
```

## 编排器本地开发启动

需已 `npm run build` 前端，或设置 `PUBLIC_DIR` 指向 `client/dist`。

**PowerShell**

```powershell
cd orchestrator
npm install
$env:CATALOG_BASE_URL = "http://127.0.0.1:17080"
$env:PUBLIC_DIR = "..\client\dist"
$env:WORKERS_JSON = '[{"id":"local","name":"本机worker","baseUrl":"http://127.0.0.1:17080","token":""}]'
npm run start
```

**bash**

```bash
cd orchestrator && npm install
export CATALOG_BASE_URL=http://127.0.0.1:17080
export PUBLIC_DIR=../client/dist
export WORKERS_JSON='[{"id":"local","name":"本机worker","baseUrl":"http://127.0.0.1:17080","token":""}]'
npm run start
```

## Vite 代理注意

本地开发时，Vite 代理 `/api`、WS 默认指向 `http://127.0.0.1:17080`（worker）。

- 菜单 **「Worker 列表」** 与 `GET/PUT /api/workers` **仅编排器提供**。
- 若仍用默认代理访问该页，接口会落到 worker 并可能返回 HTML，浏览器报 JSON 解析错误。
- 多机联调时设置 **`VITE_API_PROXY_TARGET=http://127.0.0.1:17180`** 指向编排器。

## 安全

生产环境请使用 **HTTPS** 与强 Token，并仅在有权测试的内网暴露。
