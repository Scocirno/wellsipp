← [返回 README](../README.md)

# 环境变量

## Worker（server/）

| 变量 | 说明 | 默认 |
|------|------|------|
| `PORT` | HTTP 监听端口 | `17080` |
| `DATA_DIR` | 场景 XML 存储目录 | `./data/scenarios`（代码默认）；镜像内 `/data/scenarios` |
| `CSV_DIR` | CSV 存储目录 | `DATA_DIR/csv` |
| `CSV_MAX_BYTES` | CSV 上传大小上限（字节） | `5242880`（5MB） |
| `MEDIA_MAX_BYTES` | 场景内 wav/pcap 单文件上传上限（字节） | `104857600`（100MB） |
| `PUBLIC_DIR` | 前端静态资源目录 | `server/public`（相对构建产物） |
| `SIPP_BIN` | SIPp 可执行文件 | `sipp` |
| `SIPP_LOCAL_IP` | 传给 SIPp 的 `-i` 本地 IP（点分十进制）。容器内主机名无法 DNS 解析时**必须**设置或依赖自动探测的首个非回环 IPv4，否则 UAS 可能因 `getaddrinfo` 失败立即退出（255） | 未设置时自动取首个非 `internal` 的 IPv4；无可用地址则不传 `-i` |
| `SIPP_TRACE` | 设为 `0` 时关闭自动 trace（无统计 CSV / 信令文件 tail，仅生成精简报告） | 默认开启 trace |
| `WORKER_INGEST_TOKEN` | 非空时，要求 `Authorization: Bearer <token>` 才能调用 `/api/worker/*` 同步接口；为空则不校验 | 未设置 |
| `ENABLE_ORCHESTRATOR` | **Docker 镜像**：设为 `1` / `true` / `yes` 时在同一容器内启动编排器 | `0` |
| `ORCHESTRATOR_PORT` | **Docker 镜像**：编排器监听端口（仅当 `ENABLE_ORCHESTRATOR` 开启时生效） | `17180` |

## 编排器（orchestrator/）

| 变量 | 说明 | 默认 |
|------|------|------|
| `ORCHESTRATOR_PORT` / `PORT` | HTTP 监听端口 | `17180` |
| `CATALOG_BASE_URL` | 目录服务根 URL（无尾部 `/`） | `http://127.0.0.1:17080` |
| `WORKERS_JSON` | worker 数组 JSON：`id`、`name`、`baseUrl`、`token` | `[]` |
| `WORKERS_FILE` | worker 列表文件路径 | `$DATA_DIR/workers.json` |
| `PUBLIC_DIR` | 前端静态资源 | `../../client/dist`（相对 `orchestrator/src`） |
| `MAX_CAMPAIGN_HISTORY` | 每条 campaign WS 保留的多路复用历史行数上限 | `8000` |

## Docker Compose

当前 [docker-compose.yml](../docker-compose.yml) 配置：

- `network_mode: host`，无需 `ports` 映射
- 命名卷 `wellsipp-scenarios` → `/data/scenarios`
- 默认 `BASE_IMAGE=debian:bookworm-slim`（**不含 SIPp**）

可在 `.env` 或 shell 中设置 `BASE_IMAGE`、`ENABLE_ORCHESTRATOR` 等。

## 健康检查

镜像内置 `HEALTHCHECK`：`GET http://127.0.0.1:17080/api/health`（返回 JSON 含 `ok`；worker 含 `role: "worker"`）。

## Alpine 基础镜像

若 `BASE_IMAGE` 为 Alpine 系且 `apt-get` 不可用，需修改 [Dockerfile](../Dockerfile) 中安装 Node 与 curl 的包管理段落，例如：

```dockerfile
RUN apk add --no-cache nodejs npm curl
```

并删除基于 `apt-get` 的 `RUN` 块。

## 前端开发

| 变量 | 说明 | 默认 |
|------|------|------|
| `VITE_API_PROXY_TARGET` | Vite 开发服务器代理 `/api` 与 WS 的目标 | `http://127.0.0.1:17080` |

多机联调时指向编排器，如 `http://127.0.0.1:17180`。
