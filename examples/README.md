# 快速模式示例脚本

本目录提供可直接上传的 SIPp 场景，供 wellSIPp **快速模式**使用。

## 文件说明

| 文件 | 上传时的场景名称 | 用途 |
|------|------------------|------|
| [simple-uac.xml](simple-uac.xml) | `simple-uac`（区分大小写） | 主叫（UAC）压测 |
| [simple-uas.xml](simple-uas.xml) | `simple-uas`（区分大小写） | 被叫（UAS）压测 |

## 上传步骤

1. 打开 Web 控制台 → **脚本管理** → **上传脚本**。
2. 场景名称填 `simple-uac` 或 `simple-uas`（必须与上表完全一致）。
3. 选择对应的 `.xml` 文件并创建。
4. 在场景弹窗下半部分上传 `.wav` 媒体文件（文件名仅允许字母、数字、`_`、`.`、`-`）。

## 音频文件建议

**UAC（simple-uac）**

- 至少上传一个 `.wav`，例如 `hold.wav`。
- 运行页「接通后音频」下拉框会列出该场景下的 wav 文件。

**UAS（simple-uas）**

- 至少上传两个 `.wav`，例如 `ring.wav`（振铃）和 `answer.wav`（接通后）。
- 运行页「振铃音频」「接通后音频」分别选择对应文件。

## 与快速模式表单字段对应

**UAC**

| 表单字段 | XML / `-key` |
|----------|--------------|
| 主叫号码 | `[caller_user]` |
| 被叫号码 | `[callee_user]` |
| 接通后音频 | `play_wav` → 后端派生 `play_wav_rtp` |
| 通话时长范围 | `call_min_ms` / `call_max_ms` → `assignrand` + `pause` |

**UAS**

| 表单字段 | XML / `-key` |
|----------|--------------|
| 振铃时长范围 | `ring_min_ms` / `ring_max_ms` |
| 接通后时长范围 | `answer_min_ms` / `answer_max_ms` |
| 振铃音频 | `ring_wav` → `ring_wav_rtp` |
| 接通后音频 | `answer_wav` → `answer_wav_rtp` |

完整 `-key` 说明见 [docs/quick-mode.md](../docs/quick-mode.md)。

## 自定义域名（可选）

示例 UAC 默认用 SIPp 内置变量 `[remote_ip]` / `[local_ip]` 构造 URI，**不填主叫/被叫域名**即可直接运行。

若需使用域名，可在 XML 中把 Request-URI / From 改为引用 `[caller_domain]`、`[callee_domain]`，并在运行页填写对应域名。

## 下一步

按 [docs/quick-start.md](../docs/quick-start.md) 完成首次压测。
