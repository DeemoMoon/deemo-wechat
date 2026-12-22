# 微信 iLink Bot

把微信 iLink Bot 接入 Pi 的领域语言：Owner 在微信里与 Bot 对话，Bot 把对话交给 Pi 处理。

## Language

**Bot**:
微信侧通过 iLink 注册的机器人身份，**Owner** 在微信里与它对话。
_Avoid_: 机器人账号、公众号

**Owner**:
唯一被允许与 **Bot** 对话的微信用户，第一条 **Inbound** 消息自动认领该身份。
_Avoid_: 用户、管理员、账号主

**Session**:
**Owner** 与 **Bot** 之间的一段持久对话，对应 Pi 的一个会话。
_Avoid_: 聊天窗口、线程

**Inbound**:
从 **Owner** 的微信发往 **Bot** 的消息。
_Avoid_: 用户消息、请求

**Outbound**:
从 **Bot** 发往 **Owner** 的微信消息。
_Avoid_: 回复（**Push** 不是回复）

**Context Token**:
iLink 随每条 **Inbound** 签发的短时效凭证，**Outbound** 必须携带它才能投递到对应会话；过期后投递会被静默丢弃。
_Avoid_: 会话 token、回复凭证

**Cursor**:
iLink 长轮询的位置标记，保证 **Inbound** 不重复、不遗漏。
_Avoid_: offset、游标位置

**Push**:
不是回复某条 **Inbound** 的 **Outbound**，只能在 **Context Token** 有效期内发送。
_Avoid_: 通知、主动回复
