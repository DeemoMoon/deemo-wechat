# External Push API v1

外部程序（定时脚本、监控、其他语言程序）可以通过微信 iLink 扩展向 **Owner** 发送纯文本 Push，不经过模型、不消耗 LLM token。

- 入口命令：`wechat-push`（包 `bin`，也可 `node <本仓库>/bin/wechat-push.mjs` 或 `pnpm wechat:push`）
- 接口版本：`apiVersion: "1"`
- 自描述：`wechat-push --help`、`wechat-push --capabilities`（机器可读 JSON）、`wechat-push --version`
- 放到 PATH（可选）：在仓库执行 `pnpm link --global`（Windows 同理）后可直接输入 `wechat-push`；不链接时用 `node <本仓库>/bin/wechat-push.mjs`

## 两条传输（自动选择）

1. **本地控制接口**（优先，Pi 扩展运行时存在）
   - Unix domain socket：`$STATE_DIR/control.sock`（目录 0700、socket 0600，本机同用户可用）。`STATE_DIR` 默认按当前项目路径解析为 `~/.pi/agent/wechat-ilink/projects/<项目名>-<路径哈希>/`，可用 `WECHAT_ILINK_STATE_DIR` 覆盖；CLI 以运行时的当前工作目录确定项目。
   - 注意：CLI 的 cwd 必须与 Pi 会话的 cwd 一致（在项目根目录运行，不要在子目录运行）；否则会解析到另一个项目目录，找不到控制 socket 并回退直连。`WECHAT_ILINK_STATE_DIR` 若为相对路径，按调用方 cwd 解析。
   - 使用扩展内存里的实时 Context Token（不读磁盘旧状态）
2. **直连 CLI**（回退）
   - 无 socket / 连接失败 / 超时 / 本地接口 5xx 时，自动读取 `token.json` + `state.json` 直接调用 iLink `sendmessage`
   - 不依赖 Pi 进程；只发不收（不会刷新 Context Token，过期需先在微信里给 Bot 发消息）

**不回退**：本地接口返回 `400` 或 `409` 属于明确业务拒绝，CLI 直接报错退出，避免重复发送风险。`--direct` 可强制跳过本地接口。

## CLI

```bash
wechat-push "定时提醒：该喝水了"
echo "第一行
第二行" | wechat-push --stdin
wechat-push --json --stdin < message.txt
wechat-push --direct "跳过本地接口直接发送"
wechat-push --timeout 30000 "文本"
wechat-push -- "以 - 开头的文本"
wechat-push --help
wechat-push --capabilities
wechat-push --version
```

| 选项 | 说明 |
|---|---|
| `--json` | stdout 只输出一行 JSON（成功/失败统一格式），日志走 stderr 与日志文件 |
| `--stdin` | 从 stdin 读取全文（去掉末尾一个 `\r?\n`），不能与位置参数同时用 |
| `--direct` | 跳过本地控制接口，直接走直连发送 |
| `--timeout <ms>` | 本地控制接口超时，默认 `20000` |
| `--capabilities` | 输出能力清单 JSON（名称/版本/接口版本/路径/限制/错误码/退出码/选项） |
| `--version` | `wechat-push <version> (apiVersion 1)` |
| `--help`, `-h` | 用法与契约摘要（含本机脚本绝对路径） |
| `--` | 其后全部作为文本（用于 `-` 开头的文本） |

**文本限制**：≤ 20000 字符；发送时自动按 ~2000 字符切块（`chunkChars: 2000`）。请求体/JSON 上限 64KB（本地接口）。

### 输出（`--json`）

成功：

```json
{"ok":true,"apiVersion":"1","via":"socket","ownerUserId":"o9cq...@im.wechat","chunks":1}
```

失败：

```json
{"ok":false,"apiVersion":"1","via":"direct","code":"TOKEN_EXPIRED","error":"Context Token 已过期（超过 24 小时窗口）：请先通过微信给 Bot 发送一条消息"}
```

- `via`: `"socket"`（本地控制接口）或 `"direct"`（直连回退）；未到达任一传输的参数错误可无 `via`
- 非 `--json`：成功输出中文提示（`已通过微信通道发送（N 段）` / `Push 发送成功：owner（N 段）`），失败输出到 stderr

### 错误码

| code | 含义 | 退出码 |
|---|---|---|
| `USAGE` | 参数错误、空文本、超长文本、非法 JSON | 2 |
| `NO_CREDENTIALS` | 尚未登录（缺 `token.json`） | 3 |
| `NO_OWNER` | 无 Owner / 没有可用 Context Token | 3 |
| `TOKEN_EXPIRED` | Context Token 超过 24 小时窗口 | 3 |
| `NOT_CONNECTED` | 本地接口不可用且无法直连（或通道未连接） | 4 |
| `SEND_FAILED` | HTTP/网络/协议发送失败 | 4 |
| `INVALID_RESPONSE` | 本地接口或 CLI 响应无法解析 | 4 |
| `TIMEOUT` | 调用超时 | 4 |

**退出码汇总**：`0` 成功；`2` 参数错误；`3` 推送校验失败（无凭证/无 Owner/过期）；`4` 发送/连接失败；`1` 其他。

## 本地控制接口（Unix socket，直接调用）

```
POST /send HTTP/1.1（over Unix domain socket $STATE_DIR/control.sock）
Content-Type: application/json
{"text":"..."}
```

响应 JSON 均带 `apiVersion: "1"`：

| HTTP 状态 | body |
|---|---|
| `200` | `{"ok":true,"apiVersion":"1","ownerUserId":"...","chunks":1}` |
| `400` | `{"ok":false,"apiVersion":"1","code":"USAGE","error":"..."}` |
| `409` | `{"ok":false,"apiVersion":"1","code":"TOKEN_EXPIRED"|"NO_OWNER"|...,"error":"..."}` |
| `500` | `{"ok":false,"apiVersion":"1","code":"SEND_FAILED","error":"..."}` |

curl 示例：

```bash
STATE_DIR="$HOME/.pi/agent/wechat-ilink/projects/wechat-9f3a2c1b4e8d"
curl --unix-socket "$STATE_DIR/control.sock" \
  -X POST http://localhost/send \
  -H 'Content-Type: application/json' \
  -d '{"text":"定时提醒：该喝水了"}'
```

socket 仅随持有 Bot 的扩展实例存在（通道启动时创建，退出/切会话/fatal 时关闭并删除）；不监听 TCP，不暴露网络。socket 存在但返回 5xx 时 CLI 可回退直连；业务错误 400/409 不回退。

## Python 调用

仓库 `examples/wechat_push.py` 提供零依赖封装：

```python
from examples.wechat_push import wechat_push

result = wechat_push("定时提醒：该喝水了")
if result["ok"]:
    print("已发送：", result["via"], result["chunks"])
else:
    print("失败：", result["code"], result["error"])
```

也可直接用 `subprocess`：

```python
import json, subprocess

def wechat_push(text: str) -> dict:
    p = subprocess.run(
        ["node", "/home/sunqiulei/Pi开发/wechat/bin/wechat-push.mjs", "--json", "--stdin"],
        input=text, capture_output=True, text=True, timeout=30,
    )
    result = json.loads(p.stdout) if p.stdout.strip() else {}
    result["exit_code"] = p.returncode
    return result
```

## Windows / Linux 差异

- Linux/macOS：优先本地 Unix socket；不可用自动回退直连。
- Windows：不支持 Unix socket，`wechat-push` 自动走直连回退（等价 `--direct`）。
- 状态目录默认在用户目录下按项目分目录（`~/.pi/agent/wechat-ilink/projects/<项目名>-<路径哈希>`；Windows 为 `%USERPROFILE%\.pi\agent\wechat-ilink\projects\...`），可用 `WECHAT_ILINK_STATE_DIR` 覆盖。

## 探测能力

`wechat-push --capabilities` 示例：

```json
{
  "name": "wechat-push",
  "version": "0.1.0",
  "apiVersion": "1",
  "transports": ["unix-socket", "direct-cli"],
  "socketPath": "/home/user/.pi/agent/wechat-ilink/projects/wechat-9f3a2c1b4e8d/control.sock",
  "stateDir": "/home/user/.pi/agent/wechat-ilink/projects/wechat-9f3a2c1b4e8d",
  "limits": {"maxTextLength": 20000, "maxBodyBytes": 65536, "chunkChars": 2000},
  "options": ["--json", "--stdin", "--direct", "--timeout", "--capabilities", "--version", "--help"],
  "errorCodes": ["USAGE", "NO_CREDENTIALS", "NO_OWNER", "TOKEN_EXPIRED", "NOT_CONNECTED", "SEND_FAILED", "INVALID_RESPONSE", "TIMEOUT"],
  "exitCodes": {"ok": 0, "other": 1, "usage": 2, "validation": 3, "send": 4}
}
```
