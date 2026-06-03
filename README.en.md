# wellSIPp — SIP Load Test Web Console

English | [中文](README.md)

A web console for [SIPp](https://github.com/SIPp/sipp) on Linux: manage XML scenarios, run UAC/UAS load tests, and stream SIPp output over WebSocket. Runs in a single Docker container; optional multi-worker orchestration.

> **Note:** Detailed documentation is in Chinese under [docs/](docs/). This page covers essentials only.

## Architecture

```mermaid
flowchart LR
  Browser[Browser]
  Worker[Worker :17080]
  SIPp[SIPp]
  Orch[Orchestrator :17180]
  Catalog[Catalog]
  W2[Worker 2]

  Browser -->|single mode| Worker
  Worker --> SIPp
  Browser -->|orchestrator mode| Orch
  Orch --> Catalog
  Orch --> Worker
  Orch --> W2
  W2 --> SIPp
```

- **Single instance:** Browser → Worker (default port `17080`) → SIPp.
- **Orchestrator (optional):** Browser → Orchestrator (default `17180`) → sync scenarios from Catalog → run on multiple Workers. See [docs/orchestrator.md](docs/orchestrator.md) (Chinese).

## Features

- Scenario CRUD with media (`.wav`, `.pcap`), ZIP export
- **Quick mode:** form-based UAC/UAS without editing XML
- **Advanced mode:** pick any scenario, rate, concurrency, CSV, local port
- Live WebSocket logs (SIP, stats, SIPp lines)
- JSON/HTML reports and trace downloads
- Optional multi-worker orchestration

## Quick Start (Docker)

The default compose base image **does not include SIPp**. Point `BASE_IMAGE` at an image that has `sipp` on `PATH`.

**PowerShell (Windows)**

```powershell
$env:BASE_IMAGE = "YOUR_SIPP_IMAGE:tag"
docker compose build
docker compose up
```

**bash (Linux / macOS)**

```bash
export BASE_IMAGE=YOUR_SIPP_IMAGE:tag
docker compose build
docker compose up
```

Open `http://<host>:17080`.

Optional orchestrator:

```bash
export ENABLE_ORCHESTRATOR=1
docker compose up
```

Orchestrator UI: `http://<host>:17180`.

## First load test (3 steps)

1. **Upload sample scenario:** Scenarios → Upload → name `simple-uac`, file [examples/simple-uac.xml](examples/simple-uac.xml).
2. **Upload audio:** Add a `.wav` (e.g. `hold.wav`) to that scenario.
3. **Run:** Run page → Quick mode → UAC → target (e.g. `192.168.1.10:5060`) → Start.

Full walkthrough: [docs/quick-start.md](docs/quick-start.md) (Chinese).

## Documentation

| Doc | Topic |
|-----|--------|
| [docs/quick-start.md](docs/quick-start.md) | 5-minute getting started |
| [docs/quick-mode.md](docs/quick-mode.md) | Quick mode keys & placeholders |
| [docs/scenarios.md](docs/scenarios.md) | Scenarios, CSV, media, CLI mapping |
| [docs/orchestrator.md](docs/orchestrator.md) | Multi-worker orchestration |
| [docs/configuration.md](docs/configuration.md) | Environment variables |
| [docs/development.md](docs/development.md) | Local dev (Node + Vite) |
| [docs/troubleshooting.md](docs/troubleshooting.md) | FAQ & troubleshooting |
| [examples/README.md](examples/README.md) | Sample XML scenarios |

## FAQ

| Issue | Hint |
|-------|------|
| Cannot run load tests | Default image has no SIPp → set `BASE_IMAGE`. [details](docs/troubleshooting.md#no-sipp) |
| Quick mode start disabled | Missing `simple-uac` / `simple-uas` scenario → upload [examples/](examples/). [details](docs/troubleshooting.md#quick-mode-disabled) |
| `rtp_stream` error | Use 4-part format: `file,loops,payload,codec`. [details](docs/troubleshooting.md#rtp-stream-error) |
| entrypoint not found | CRLF line endings → rebuild image. [details](docs/troubleshooting.md#entrypoint-crlf) |
| Worker list JSON error | Vite proxy hits worker instead of orchestrator. [details](docs/troubleshooting.md#orchestrator-json-error) |

## Compliance

Use load testing only on networks and systems you are authorized to test. Do not expose this service to the public internet in untrusted environments.

## License

Comply with SIPp and your base Docker image licenses.
