← [返回 README](../README.md)

# 5 分钟快速上手

本指南假设你已用 Docker 启动 wellSIPp，并完成 Quick Start 中的 `BASE_IMAGE` 配置。

## 1. 启动服务

**PowerShell**

```powershell
$env:BASE_IMAGE = "YOUR_SIPP_IMAGE:tag"
docker compose build
docker compose up
```

**bash**

```bash
export BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker compose build
docker compose up
```

打开 `http://<宿主机>:17080`，应看到「SIPp 压测控制台」界面。

健康检查：`GET http://127.0.0.1:17080/api/health` 返回 JSON 含 `"ok": true`。

## 2. 上传快速模式脚本

1. 进入 **脚本管理** → **上传脚本**。
2. 场景名称填 **`simple-uac`**（必须精确匹配，区分大小写）。
3. 选择仓库中的 [examples/simple-uac.xml](../examples/simple-uac.xml)。
4. 创建成功后，在弹窗下半部分上传 `.wav` 文件，例如 `hold.wav`。

如需 UAS 压测，同样上传 [examples/simple-uas.xml](../examples/simple-uas.xml)，名称填 **`simple-uas`**，并上传振铃/接通音频（如 `ring.wav`、`answer.wav`）。

## 3. 发起首次 UAC 压测

1. 进入 **运行脚本** → 选择 **快速模式** 标签。
2. 模式选 **UAC**。
3. 填写：
   - 主叫号码、被叫号码
   - 接通后音频（选刚上传的 wav）
   - 通话时长范围（毫秒）
   - 目标地址，如 `192.168.1.10:5060`
   - 运行次数、速率、最大并发
4. 点击 **启动**。

## 4. 查看实时输出

- 页面下方实时日志区通过 WebSocket 推送 SIPp 输出。
- 第一行通常显示完整 SIPp 命令，可核对 `-key` 与 `-sf scenario.xml`。
- 可通过 WebSocket 发送偏好控制推送：

```json
{"type":"prefs","receiveSip":true,"receiveStat":false}
```

端点：`/api/runs/<runId>/stream`。

Trace 默认开启（`SIPP_TRACE=0` 可关闭），包含 `-trace_screen`、`-trace_msg`、`-trace_stat`、统计 CSV 等。

## 5. 查看报告

压测结束后：

- JSON 报告：`GET /api/runs/<runId>/report`
- HTML 报告：`GET /api/runs/<runId>/report.html`
- Trace 文件列表：`GET /api/runs/<runId>/traces`

报告保存在 `DATA_DIR/reports/<runId>.json` 与 `.html`。

## 下一步

- 快速模式字段与 XML 占位符：[quick-mode.md](quick-mode.md)
- 高级模式、CSV、媒体：[scenarios.md](scenarios.md)
- 多机压测：[orchestrator.md](orchestrator.md)
- 遇到问题：[troubleshooting.md](troubleshooting.md)
