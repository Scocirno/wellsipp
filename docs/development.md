← [返回 README](../README.md)

# 本地开发

Node 20+。

## 启动 Worker 后端

**PowerShell**

```powershell
cd server
npm install
$env:DATA_DIR = "..\data\scenarios"
$env:PUBLIC_DIR = "..\client\dist"
npm run start
```

**bash**

```bash
cd server && npm install
export DATA_DIR=../data/scenarios
export PUBLIC_DIR=../client/dist
npm run start
```

Worker 默认监听 `http://127.0.0.1:17080`。

## 启动前端（开发模式）

```bash
cd client && npm install && npm run dev
```

Vite 代理 `/api`、WebSocket → 默认 `http://127.0.0.1:17080`（worker）。

**先启动后端**，再打开 `http://localhost:5173`。

无 SIPp 时 UI 与接口仍可测试（启动压测会因找不到 `sipp` 失败）。

## 前端生产构建

```bash
cd client && npm run build
```

产物在 `client/dist/`，Worker 通过 `PUBLIC_DIR` 提供静态资源。

## 编排器本地联调

1. 构建前端（或设置 `PUBLIC_DIR` 指向已有 `client/dist`）。
2. 启动 worker 后端。
3. 启动编排器，见 [orchestrator.md](orchestrator.md#编排器本地开发启动)。
4. 设置 `VITE_API_PROXY_TARGET=http://127.0.0.1:17180` 后启动 Vite，以访问编排器专属页面（如 Worker 列表）。

```powershell
# PowerShell — 前端指向编排器
cd client
$env:VITE_API_PROXY_TARGET = "http://127.0.0.1:17180"
npm run dev
```

```bash
# bash
cd client
export VITE_API_PROXY_TARGET=http://127.0.0.1:17180
npm run dev
```

## Docker 本地构建

**PowerShell**

```powershell
$env:BASE_IMAGE = "YOUR_SIPP_IMAGE:tag"
docker build -t wellsipp:latest --build-arg BASE_IMAGE=$env:BASE_IMAGE .
docker run --rm --network host -v wellsipp-data:/data/scenarios wellsipp:latest
```

**bash**

```bash
export BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker build -t wellsipp:latest --build-arg BASE_IMAGE=$BASE_IMAGE .
docker run --rm --network host -v wellsipp-data:/data/scenarios wellsipp:latest
```

启用编排器：

```bash
docker run --rm --network host -e ENABLE_ORCHESTRATOR=1 -v wellsipp-data:/data/scenarios wellsipp:latest
```

## 目录结构速查

| 路径 | 用途 |
|------|------|
| `client/src/pages/ScenariosPage.tsx` | 脚本管理页 |
| `client/src/pages/RunPage.tsx` | 运行页（快速/高级模式） |
| `client/src/pages/WorkersPage.tsx` | Worker 列表（仅编排器模式） |
| `server/src/index.js` | Worker API 与 SIPp 进程管理 |
| `orchestrator/src/index.js` | 编排器 API 与多路复用 |
