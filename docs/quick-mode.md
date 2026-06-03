← [返回 README](../README.md)

# 快速模式

快速模式面向不熟悉 SIPp XML 的用户。运行页选 **快速模式** 标签，填表单即可；后端将表单字段校验后转为 SIPp **`-key 名 值`**，XML 内用 `[名]` 引用。

## 场景命名

上传场景时 **名称必须精确为** `simple-uac` 或 `simple-uas`（区分大小写）。可直接使用 [examples/](../examples/) 目录中的示例 XML。

缺场景时运行页会提示并禁用启动。

## simple-uac（UAC）

| 表单 | `-key` | XML 示例 |
|------|--------|----------|
| 主叫号码 | `caller_user` | `sip:[caller_user]@[local_ip]:[local_port]` |
| 主叫域名（可空） | `caller_domain` | 填则在 XML 中引用 `[caller_domain]` |
| 被叫号码 | `callee_user` | Request-URI / To |
| 被叫域名（可空） | `callee_domain` | 填则在 XML 中引用 `[callee_domain]` |
| 接通后音频 | `play_wav` | `rtp_stream` 使用 `[play_wav_rtp]` |
| 音频循环次数（可选） | `play_wav_loop` | 后端派生 `play_wav_rtp` 第二段，默认 `1`，`-1` 为无限循环 |
| 音频编码（可选） | `play_wav_codec` | 派生第三、四段：`0,PCMU/8000` 或 `8,PCMA/8000`，默认 `8,PCMA/8000` |
| 通话最小时长(ms) | `call_min_ms` | 与 `call_max_ms` 供 XML 内 `assignrand` 随机通话停留 |
| 通话最大时长(ms) | `call_max_ms` | |

`play_wav_rtp` 由后端自动生成，格式 `./文件名,循环次数,负载类型,负载格式名`。

### ACK 后 XML 片段

[examples/simple-uac.xml](../examples/simple-uac.xml) 已包含以下逻辑：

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

说明：时长由 `pause` 控制，不保证 `rtp_stream` 一定播完。平台只保证 `-key` 注入正确。

## simple-uas（UAS）

| 表单 | `-key` | 说明 |
|------|--------|------|
| 振铃最小时长(ms) | `ring_min_ms` | 与 `ring_max_ms` 供随机振铃时长 |
| 振铃最大时长(ms) | `ring_max_ms` | |
| 接通最小时长(ms) | `answer_min_ms` | 与 `answer_max_ms` 供接通后时长随机 |
| 接通最大时长(ms) | `answer_max_ms` | |
| 振铃音频 | `ring_wav` | `rtp_stream` 使用 `[ring_wav_rtp]` |
| 振铃音频循环次数（可选） | `ring_wav_loop` | 派生 `ring_wav_rtp` 第二段；默认 `-1`（振铃期间循环） |
| 振铃音频编码（可选） | `ring_wav_codec` | 默认 `8,PCMA/8000` |
| 接通后音频 | `answer_wav` | `rtp_stream` 使用 `[answer_wav_rtp]` |
| 接通后音频循环次数（可选） | `answer_wav_loop` | 派生 `answer_wav_rtp` 第二段，默认 `1` |
| 接通后音频编码（可选） | `answer_wav_codec` | 默认 `8,PCMA/8000` |

`ring_wav_rtp` / `answer_wav_rtp` 由后端根据对应 `*_wav`、`*_wav_loop`、`*_wav_codec` 自动生成。

### 振铃与接通 XML 注意

SIPp **不能**在 `<pause distribution="uniform" min="[ring_min_ms]" …/>` 的 `min`/`max` 里直接使用 `-key`（加载 XML 时会报 `is not a floating point number`）。

[examples/simple-uas.xml](../examples/simple-uas.xml) 使用 `assignrand` + `<pause milliseconds="[$ring_ms]"/>` 实现随机时长，上传为 `scenario.xml` 即可。

```xml
<nop>
  <action>
    <exec rtp_stream="[ring_wav_rtp]" />
    <assignrand assign_to="ring_ms" min="[$ring_min_ms]" max="[$ring_max_ms]" />
  </action>
</nop>
<pause milliseconds="[$ring_ms]"/>
```

## API 示例

`POST /api/runs` 请求体（快速 UAC）：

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

空字符串的域名类 key 不会出现在命令行。压测报告 JSON 在存在 `sippKeys` 时会附带该字段。

## 高级模式对比

| | 快速模式 | 高级模式 |
|---|----------|----------|
| 场景选择 | 固定 `simple-uac` / `simple-uas` | 自选任意场景 |
| 参数 | 表单 → `sippKeys` | UAC：目标、`-m`、速率、`-l`、CSV、端口；UAS：自选场景、CSV、端口 |
| CSV | UAC 可选 | UAC/UAS 均可选 |

运行页顶层 **快速模式** / **高级模式** Tabs 切换。
