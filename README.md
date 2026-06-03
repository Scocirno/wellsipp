# wellSIPp — SIPp 压测 Web 控制台

[English](README.en.md) | 中文

在 Linux + SIPp 3.7（或兼容版本）之上提供 Web 控制台：管理 XML 场景、以 UAC/UAS 发起压测、通过 WebSocket 实时查看 SIPp 输出。单容器 Docker 即可运行，可选多机编排。

## 架构

```mermaid
flowchart LR
  Browser[Browser]
  Worker[Worker :17080]
  SIPp[SIPp]
  Orch[Orchestrator :17180]
  Catalog[Catalog]
  W2[Worker 2]

  Browser -->|单实例模式| Worker
  Worker --> SIPp
  Browser -->|编排器模式| Orch
  Orch --> Catalog
  Orch --> Worker
  Orch --> W2
  W2 --> SIPp
```

- **单实例**：浏览器直连 Worker（默认 `17080`），本机起 SIPp。
- **编排器（可选）**：浏览器连 Orchestrator（默认 `17180`），从 Catalog 同步场景，向多台 Worker 下发压测。详见 [docs/orchestrator.md](docs/orchestrator.md)。

## 功能一览

- **脚本管理**：上传/编辑 XML 场景，附带 `.wav` / `.pcap` 媒体，支持 ZIP 下载。
- **快速模式**：无需手写 XML，填表单即可 UAC/UAS 压测（需预置 `simple-uac` / `simple-uas` 场景）。
- **高级模式**：自选任意场景，配置目标地址、速率、并发、CSV、本地端口。
- **实时日志**：WebSocket 推送 SIP 信令、统计与 SIPp 输出。
- **压测报告**：JSON / HTML 报告，含 trace 文件下载。
- **多机编排**：可选 Orchestrator 向多台 Worker 同步场景并并行压测。

## Quick Start（Docker）

默认 `docker-compose.yml` 的基础镜像 **不含 SIPp**，仅用于验证 Web 界面。真实压测须指定已安装 SIPp 的镜像。

**PowerShell（Windows）**

```powershell
$env:BASE_IMAGE = "YOUR_SIPP_IMAGE:tag"
docker compose build
docker compose up
```

**bash（Linux / macOS）**

```bash
export BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker compose build
docker compose up
```

浏览器打开 `http://<宿主机>:17080`。

启用编排器（可选）：

```powershell
# PowerShell
$env:ENABLE_ORCHESTRATOR = "1"
docker compose up
```

```bash
# bash
export ENABLE_ORCHESTRATOR=1
docker compose up
```

编排器 UI：`http://<宿主机>:17180`。

## 首次压测（3 步）

1. **上传示例脚本**：脚本管理 → 上传脚本 → 名称填 `simple-uac`，选择 [examples/simple-uac.xml](examples/simple-uac.xml)。
2. **上传音频**：在该场景下上传 `.wav`（如 `hold.wav`）。
3. **运行**：运行页 → 快速模式 → UAC → 填写目标地址（如 `192.168.1.10:5060`）→ 启动。

完整图文流程见 [docs/quick-start.md](docs/quick-start.md)。

## 文档

| 文档 | 说明 |
|------|------|
| [docs/quick-start.md](docs/quick-start.md) | 5 分钟端到端上手 |
| [docs/quick-mode.md](docs/quick-mode.md) | 快速模式 `-key` / 占位符约定 |
| [docs/scenarios.md](docs/scenarios.md) | 脚本管理、CSV、媒体、UAC CLI 映射 |
| [docs/orchestrator.md](docs/orchestrator.md) | 多机编排部署与使用 |
| [docs/configuration.md](docs/configuration.md) | 环境变量完整说明 |
| [docs/development.md](docs/development.md) | 本地开发（Node + Vite） |
| [docs/troubleshooting.md](docs/troubleshooting.md) | 常见问题与排障 |
| [examples/README.md](examples/README.md) | 示例脚本说明 |

## 常见问题

| 问题 | 说明 |
|------|------|
| Docker 启动后无法压测 | 默认镜像无 SIPp → 设置 `BASE_IMAGE` 为含 SIPp 的镜像。详见 [troubleshooting#no-sipp](docs/troubleshooting.md#no-sipp) |
| 快速模式启动按钮灰色 | 缺少名为 `simple-uac` 或 `simple-uas` 的场景 → 上传 [examples/](examples/) 中的 XML。详见 [troubleshooting#quick-mode-disabled](docs/troubleshooting.md#quick-mode-disabled) |
| `rtp_stream` 报错 | 须使用四段格式：`文件名,循环次数,负载类型,负载格式名`。详见 [troubleshooting#rtp-stream-error](docs/troubleshooting.md#rtp-stream-error) |
| entrypoint 找不到 | Windows CRLF 换行 → 重新 `docker build`。详见 [troubleshooting#entrypoint-crlf](docs/troubleshooting.md#entrypoint-crlf) |
| Worker 列表 JSON 解析失败 | 本地开发时 Vite 代理指向 worker 而非编排器。详见 [troubleshooting#orchestrator-json-error](docs/troubleshooting.md#orchestrator-json-error) |

## 合规

- 仅在你**有权测试**的网络与系统上使用压测功能。
- 请勿在不可信环境中将该服务暴露到公网。

## 许可证

请遵循 SIPp 与你所使用基础镜像的许可证要求。
