# 06: 真实微信端到端验收

**What to build:** 用真实 iLink 服务与真实模型完成端到端人工验收：真实扫码登录；**Owner** 在微信给 **Bot** 发文本消息，收到 Pi 的回复；守护进程运行中通过 `wechat_send` 或 `pnpm ilink:push` 发出的 **Push** 在窗口内送达微信；重启守护进程后 **Cursor** 与 **Session** 正常续传。需要 **Owner** 扫码并配合发消息。

**Blocked by:** 03, 04, 05

**Status:** ready-for-agent

真实联调记录（2026-12-23）：`pnpm ilink:login` 扫码成功；微信文本消息收到 Ack（收到，处理中…）+ Pi 回复；重启后上下文保留；`pnpm ilink:push` 送达；长回复 11,392 字符被切为 6 条按序送达。

- [x] 真实 `pnpm ilink:login` 扫码成功，凭证保存且权限仅本人可读
- [x] 微信发文本消息后收到 Pi 的最终回复（含 typing 与 Ack）
- [x] 长回答被切分为多条按序送达
- [x] 窗口内 **Push**（工具与 CLI 各一次）送达微信；模拟超窗时明确报错
- [x] 重启守护进程后上下文保留、不丢不重
- [ ] 非 **Owner** 消息被忽略且日志可见

## Comments

- 2026-12-23：`wechat_send` 工具由 fake iLink 测试覆盖；真实 Session 内的工具调用与另一微信账号的非 Owner 忽略尚未人工实测。
- 联调修复：真实协议要求 `sendmessage` 带 `from_user_id: ""` 与每条唯一 `client_id`，`getconfig`/`sendtyping` 用 `ilink_user_id`/`typing_ticket`/`status`（见 docs/ilink.md 实测修正）。
