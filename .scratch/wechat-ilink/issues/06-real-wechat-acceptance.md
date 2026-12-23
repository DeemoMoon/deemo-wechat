# 06: 真实微信端到端验收

**What to build:** 用真实 iLink 服务与真实模型完成端到端人工验收：真实扫码登录；**Owner** 在微信给 **Bot** 发文本消息，收到 Pi 的回复；守护进程运行中通过 `wechat_send` 或 `pnpm push` 发出的 **Push** 在窗口内送达微信；重启守护进程后 **Cursor** 与 **Session** 正常续传。需要 **Owner** 扫码并配合发消息。

**Blocked by:** 03, 04, 05

**Status:** ready-for-agent

- [ ] 真实 `pnpm run login` 扫码成功，凭证保存且权限仅本人可读
- [ ] 微信发文本消息后收到 Pi 的最终回复（含 typing 与 Ack）
- [ ] 长回答被切分为多条按序送达
- [ ] 窗口内 **Push**（工具与 CLI 各一次）送达微信；模拟超窗时明确报错
- [ ] 重启守护进程后上下文保留、不丢不重
- [ ] 非 **Owner** 消息被忽略且日志可见

## Comments
