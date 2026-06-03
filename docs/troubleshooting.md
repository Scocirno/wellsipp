← [返回 README](../README.md)

# 常见问题与排障

<a id="no-sipp"></a>

## 无 SIPp

**现象**：Web 界面正常，但启动压测失败，日志提示找不到 `sipp` 或命令执行失败。

**原因**：`docker-compose.yml` 默认 `BASE_IMAGE=debian:bookworm-slim`，**不含 SIPp**，仅便于验证 Web 与打包流程。

**解决**：指定已安装 SIPp 且 `sipp` 在 `PATH` 中的镜像：

```powershell
# PowerShell
$env:BASE_IMAGE = "YOUR_SIPP_IMAGE:tag"
docker compose build
docker compose up
```

```bash
export BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker compose build && docker compose up
```

<a id="quick-mode-disabled"></a>

## 快速模式无法启动

**现象**：运行页快速模式下「启动」按钮灰色，提示缺少场景或音频。

**原因**：

- 未上传名为 **`simple-uac`**（UAC）或 **`simple-uas`**（UAS）的场景，名称须精确匹配、区分大小写。
- 场景下未上传对应的 `.wav` 文件。

**解决**：

1. 脚本管理 → 上传脚本 → 使用 [examples/simple-uac.xml](../examples/simple-uac.xml) 或 [examples/simple-uas.xml](../examples/simple-uas.xml)。
2. 在场景弹窗中上传 wav（UAC 至少一个；UAS 需振铃 + 接通各一个）。
3. 详见 [quick-start.md](quick-start.md)。

<a id="rtp-stream-error"></a>

## rtp_stream 报错

**现象**：SIPp 报错 `Missing mandatory payload_name parameter in rtp_stream action`。

**原因**：`rtp_stream` 使用逗号分隔参数但缺少第四项（负载格式名）。

**解决**：使用四段格式：

```
./文件名,循环次数,负载类型,负载格式名
```

示例：`./audio.wav,-1,8,PCMA/8000`

| 负载类型 | 编码 |
|----------|------|
| 0 | PCMU/8000 |
| 8 | PCMA/8000 |
| 9 | G722/8000 |
| 18 | G729 |

快速模式下后端会自动派生 `play_wav_rtp`、`ring_wav_rtp`、`answer_wav_rtp`，无需在 XML 中手动拼接 `./[$ring_wav],...`。

<a id="entrypoint-crlf"></a>

## entrypoint CRLF

**现象**：`exec /app/docker-entrypoint.sh: no such file or directory`

**原因**：entrypoint 脚本使用了 Windows 换行（CRLF），Linux 下实际在找 `/bin/sh\r`。

**解决**：

- 重新 `docker build`（当前 Dockerfile 构建时用 `sed` 去掉 `\r`）。
- 或将 `docker-entrypoint.sh` 存为 LF（仓库已提供 `.gitattributes`）。

<a id="orchestrator-json-error"></a>

## 编排器 JSON 错误

**现象**：Worker 列表页或编排器相关 API 报 JSON 解析错误，响应像是 HTML。

**原因**：

- 本地开发时 Vite 代理仍指向 worker（`17080`），而 `GET/PUT /api/workers` 仅编排器（`17180`）提供。
- 编排器代理 Catalog 时路径不完整，误打到目录根返回 HTML。

**解决**：

```bash
export VITE_API_PROXY_TARGET=http://127.0.0.1:17180
cd client && npm run dev
```

或直接访问编排器端口 `http://<host>:17180`，而非 Vite 开发端口。

<a id="uas-exit-255"></a>

## UAS 立即退出（exit 255）

**现象**：UAS 模式 SIPp 启动后立即退出，exit code 255。

**原因**：容器内无法解析主机名，`getaddrinfo` 失败。常见于未设置本地 IP。

**解决**：设置 **`SIPP_LOCAL_IP`** 为点分十进制 IPv4，如：

```bash
docker run -e SIPP_LOCAL_IP=192.168.1.10 ...
```

未设置时服务端会尝试自动取首个非 internal 的 IPv4。

<a id="pause-not-number"></a>

## pause 属性非数字

**现象**：加载 XML 时报 `is not a floating point number`。

**原因**：在 `<pause distribution="uniform" min="[ring_min_ms]" …/>` 的 `min`/`max` 属性中直接使用 `-key` 占位符。SIPp 要求这些属性在加载时即为数字。

**解决**：使用 `assignrand` 或 `assignstr`/`todouble`/`sample` 计算随机毫秒数，再用 `<pause milliseconds="[$var]"/>` 或 `<pause variable="…"/>`。参考 [examples/simple-uas.xml](../examples/simple-uas.xml)。

<a id="alpine-build"></a>

## Alpine 镜像构建失败

**现象**：`BASE_IMAGE` 为 Alpine 时 `docker build` 失败，`apt-get` 不存在。

**解决**：修改 [Dockerfile](../Dockerfile)：

```dockerfile
RUN apk add --no-cache nodejs npm curl
```

删除基于 `apt-get` 的 `RUN` 块。详见 [configuration.md](configuration.md#alpine-基础镜像)。

<a id="trace-disk"></a>

## Trace 占满磁盘

**现象**：长时间压测后磁盘空间不足。

**原因**：Trace 默认开启，生成 `scenario_*_*.log`、`wellsipp-*.csv`、`reports/` 等文件。

**解决**：

- 设 `SIPP_TRACE=0` 关闭 trace，仅生成精简报告。
- 定期清理场景目录与 `DATA_DIR/reports/` 下的旧文件。

<a id="single-sipp"></a>

## 单 Worker 并发限制

**现象**：同一台 Worker 上无法同时跑两个压测。

**原因**：设计限制——每台 Worker 同时只运行一个 SIPp 进程。

**解决**：需要并行压测时部署多台 Worker，或使用编排器向多机下发。

## 合规提醒

- 只压有权测的网络。
- 勿把不可信环境暴露公网。
- 场景内容由用户自行上传，请勿在不可信环境中暴露该服务。
