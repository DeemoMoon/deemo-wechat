# 微信 iLink Bot 协议笔记

**一手来源**：[Tencent/openclaw-weixin · docs/protocol_zh_CN.md](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)。字段与客户端行为以该文档为准；下方是已按真实服务联调确认的要点。

iLink（腾讯内部代号“智联”）是腾讯随“微信 ClawBot 插件功能”开放的**个人微信号 Bot 官方协议**。它是官方通道，不是公众号 / 企业微信 API，也不是逆向 iPad 协议或 Hook PC 客户端。

## 基本形态

- HTTP/JSON，基址 `https://ilinkai.weixin.qq.com`（登录后以服务端返回的 `baseurl` 为准）
- 媒体 CDN：`https://novac2c.cdn.weixin.qq.com/c2c`
- 长轮询收消息：`getupdates` 单次最多 hold 约 35 秒
- 请求头：`Content-Type: application/json`、`AuthorizationType: ilink_bot_token`、`X-WECHAT-UIN: base64(String(randomUint32()))`（每次随机）、`Authorization: Bearer <bot_token>`（登录后）
- 所有 Bot POST 请求带 `base_info: { channel_version, bot_agent }`（我们固定 `channel_version: "2.4.8"`）

## 端点

| Endpoint | Method | 说明 |
|---|---|---|
| `/ilink/bot/get_bot_qrcode?bot_type=3` | POST | 获取登录二维码，体 `{ "local_token_list": [] }`；响应 `{ qrcode, qrcode_img_content }` |
| `/ilink/bot/get_qrcode_status?qrcode=...` | GET | 轮询扫码状态；`confirmed` 返回 `bot_token`、`baseurl`、`ilink_bot_id`、`ilink_user_id` |
| `/ilink/bot/getupdates` | POST | 长轮询收消息，体 `{ get_updates_buf, base_info }` |
| `/ilink/bot/sendmessage` | POST | 发送消息 |
| `/ilink/bot/getconfig` | POST | 取 `typing_ticket`，体需 `ilink_user_id`（可带 `context_token`） |
| `/ilink/bot/sendtyping` | POST | 正在输入，体 `{ ilink_user_id, typing_ticket, status, base_info }`，`status` 1=输入、2=取消 |
| `/ilink/bot/getuploadurl` | POST | CDN 上传参数（v1 未用） |

### getupdates

```json
// request
{ "get_updates_buf": "<Cursor，首次为空>", "base_info": { "channel_version": "2.4.8", "bot_agent": "..." } }
// response
{ "ret": 0, "msgs": [WeixinMessage...], "get_updates_buf": "<新 Cursor>", "longpolling_timeout_ms": 35000 }
```

响应可能带 `errcode`；`errcode: -14` 表示账号会话暂停一小时。`ret` 非零或 `errcode` 非零都按业务错误处理。

### WeixinMessage

```json
{
  "message_id": 123,
  "from_user_id": "xxx@im.wechat",
  "to_user_id": "xxx@im.bot",
  "message_type": 1,          // 1=用户发来, 2=BOT 发出
  "message_state": 2,         // 0=NEW, 1=GENERATING, 2=FINISH
  "context_token": "<Context Token>",
  "item_list": [{ "type": 1, "text_item": { "text": "你好" } }]
}
```

`item_list[].type`：1 文本、2 图片、3 语音、4 文件、5 视频。

### sendmessage（真实联调确认的必填字段）

```json
{
  "msg": {
    "from_user_id": "",
    "to_user_id": "<用户 ID>",
    "client_id": "<每条消息唯一，如 bot-<uuid>>",
    "message_type": 2,
    "message_state": 2,
    "context_token": "<Context Token>",
    "item_list": [{ "type": 1, "text_item": { "text": "你好" } }]
  },
  "base_info": { "channel_version": "2.4.8", "bot_agent": "..." }
}
```

**坑**：缺少 `client_id` 或 `from_user_id` 时服务端仍返回 200 + `message_id`，但后续消息会被当作重复丢弃（只送达第一条）。`context_token` 本身可复用。

## 关键约束

- **Context Token**：回复时原样带回对应 Inbound 的 `context_token`；约 24 小时窗口，过期后 Outbound 被平台静默丢弃（不报错）。Bot 不能对从未发过消息的用户主动开口。
- **一账号一 Bot**：同一微信号同一时间只能绑一个 Bot，登录新 Bot 会解绑旧的；不同微信号可各有各的 Bot。
- **媒体**：CDN 文件为 AES-128-ECB 加密，一条消息只允许一个媒体项（v1 未实现）。
- **无历史消息 API**：只有 `get_updates_buf` Cursor 机制。
- **群聊**：有 `group_id` 字段但权限未明。

## 条款边界

- 腾讯仅提供消息收发通道，不存储输入/输出内容，不提供 AI 服务；会收集 IP、操作记录、设备信息用于安全审计。
- 腾讯保留限速、拦截、变更或终止服务的权利；禁止绕过/破解微信技术保护措施。
- 不适合把核心业务完全押在这套 API 上，需要降级方案。

## 来源

- 一手协议文档：https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md
- 技术解析与裸调 Demo：https://lucent.blog/6suuzfk5/
- 协议概念（WeiLink SDK 文档）：https://weilink.readthedocs.io/zh-cn/latest/usage/concepts/
