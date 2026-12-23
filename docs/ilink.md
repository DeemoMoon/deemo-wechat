# 微信 iLink Bot 协议笔记

**一手来源**：[Tencent/openclaw-weixin · docs/protocol_zh_CN.md](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)（字段与客户端行为以它为准；下方缺口见「实测修正」）

iLink（腾讯内部代号“智联”）是腾讯随“微信 ClawBot 插件功能”开放的**个人微信号 Bot 官方协议**。它是一条官方通道，不是公众号 / 企业微信 API，也不需要逆向 iPad 协议或 Hook PC 客户端。

> 资料截止 2026-03/09 的公开分析（基于 `@tencent-weixin/openclaw-weixin` 源码与社区实测），协议可能随版本迭代变化。

## 基本形态

- HTTP/JSON，基址 `https://ilinkai.weixin.qq.com`
- 媒体 CDN：`https://novac2c.cdn.weixin.qq.com/c2c`
- 长轮询收消息，`getupdates` 单次 hold 约 35 秒，实测延迟 1–2 秒
- 官方 npm 包：`@tencent-weixin/openclaw-weixin`、`@tencent-weixin/openclaw-weixin-cli`
- 社区 Python SDK：WeiLink、weixin-ilink

## 鉴权与登录

请求头：

```
Content-Type: application/json
AuthorizationType: ilink_bot_token
X-WECHAT-UIN: base64(String(randomUint32()))   # 每次随机，防重放
Authorization: Bearer <bot_token>              # 扫码登录后才有
```

扫码登录：`get_bot_qrcode?bot_type=3` 取二维码 → 轮询 `get_qrcode_status?qrcode=...` → `confirmed` 后拿到 `bot_token` 和 `baseurl`。

## 核心端点

| Endpoint | Method | 功能 |
|---|---|---|
| `/ilink/bot/get_bot_qrcode` | POST | 获取登录二维码（`?bot_type=3`，体 `{ local_token_list: [] }`） |
| `/ilink/bot/get_qrcode_status` | GET | 轮询扫码状态（`?qrcode=xxx`） |
| `/ilink/bot/getupdates` | POST | 长轮询收消息（核心） |
| `/ilink/bot/sendmessage` | POST | 发消息（文本/图片/文件/视频/语音） |
| `/ilink/bot/getuploadurl` | POST | 获取 CDN 预签名上传地址 |
| `/ilink/bot/getconfig` | POST | 获取 `typing_ticket`（体需 `ilink_user_id`，可带 `context_token`） |
| `/ilink/bot/sendtyping` | POST | 发送/取消“正在输入”（`ilink_user_id`、`typing_ticket`、`status` 1/2） |

收消息：

```
POST /ilink/bot/getupdates
{ "get_updates_buf": "<上次游标，首次为空>", "base_info": { "channel_version": "1.0.2" } }

→ { "ret": 0, "msgs": [WeixinMessage...], "get_updates_buf": "<新游标>", "longpolling_timeout_ms": 35000 }
```

`get_updates_buf` 类似 cursor，必须每次更新，否则重复收消息。

## 消息结构

```
{
  "from_user_id": "xxx@im.wechat",
  "to_user_id": "xxx@im.bot",
  "message_type": 1,          // 1=用户发来, 2=BOT 发出
  "message_state": 2,         // 2=FINISH
  "context_token": "AARzJWAFAAAB...",
  "item_list": [{ "type": 1, "text_item": { "text": "你好" } }]
}
```

`item_list[].type`：1 文本、2 图片、3 语音（silk，附转文字）、4 文件、5 视频。

## 关键约束

- **context_token 必填**：回复时原样带回入站消息的 `context_token`。它是短时效凭证（用户最后一条消息后约 24 小时过期），过期后消息被平台**静默丢弃**（不报错）。
- **Bot 不能主动发起对话**：只能回复曾经发过消息的用户；有有效 token 时可先 `send` 无需先 `recv`。
- **媒体加密**：CDN 上文件为 AES-128-ECB 加密；上传前加密、下载后解密；一条消息只允许一个媒体项。
- **ID 格式**：用户 `xxx@im.wechat`，Bot `xxx@im.bot`。
- **一账号一 Bot**：同一微信号同一时间只能绑一个 bot，登录新 bot 会自动解绑旧的。
- **无历史消息 API**：只有 `get_updates_buf` 游标机制。
- **群聊**：有 `group_id` 字段但权限未明。
- **速率限制**：官方未公开。

## 条款边界

《微信 ClawBot 功能使用条款》要点：

- 腾讯仅提供消息收发通道，不存储输入/输出内容，不提供 AI 服务。
- 会收集 IP、操作记录、设备信息用于安全审计。
- 腾讯保留限速、拦截、变更或终止服务的权利；禁止绕过/破解微信技术保护措施。
- 不适合把核心业务完全押在这套 API 上，需要降级方案。

## 来源

- 技术解析与裸调 Demo：https://lucent.blog/6suuzfk5/
- 协议概念（WeiLink SDK 文档）：https://weilink.readthedocs.io/zh-cn/latest/usage/concepts/
- 长轮询 + Context Token 解析：https://blog.want.biz/post/1778027214969
- Python SDK：https://github.com/zongrongjin/weixin-ilink

## 实测修正（真实服务联调）

按腾讯官方协议文档（https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md）修正：

- **get_bot_qrcode**：应为 `POST /ilink/bot/get_bot_qrcode?bot_type=3`，请求体 `{ "local_token_list": [] }`。
- **sendMessage**：`msg` 必须带 `from_user_id: ""` 和**每条消息唯一**的 `client_id`，顶层带 `base_info: { channel_version, bot_agent }`。缺 `client_id` 时服务端仍返回 200 和 `message_id`，但只有第一条可能送达，后续被当作重复消息丢弃（Context Token 本身可复用）。
- **getConfig**：请求体需要 `ilink_user_id`（可带 `context_token`）与 `base_info`，否则返回 `ret: -2`；响应 `typing_ticket`。
- **sendTyping**：请求体是 `{ ilink_user_id, typing_ticket, status, base_info }`，`status` 1=正在输入、2=取消输入；不是 `to_user_id/context_token`。
- `getUpdates` 响应除 `ret` 外还可能带 `errcode`；`-14` 表示账号会话暂停一小时。
