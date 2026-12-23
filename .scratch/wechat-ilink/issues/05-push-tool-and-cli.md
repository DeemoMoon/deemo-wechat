# 05: Push：`wechat_send` 工具 + `pnpm ilink:push` CLI

**What to build:** 为 **Owner** 持久化最新的 **Context Token** 及时间戳；在守护进程的 Pi **Session** 中注册自定义工具 `wechat_send(text)`，并实现 `pnpm ilink:push "文本"` CLI，两者共享同一状态；**Push** 在 **Context Token** 有效期内送达对应会话，超过约 24 小时窗口时 CLI 非零退出并给出明确原因、工具返回明确错误，绝不静默丢弃。

**Blocked by:** 02

**Status:** ready-for-agent

- [x] 收到 **Inbound** 时持久化对应 **Owner** 的最新 **Context Token** 与时间戳
- [x] Pi 在守护进程 **Session** 内可调用 `wechat_send` 发出 **Push**
- [x] `pnpm ilink:push "文本"` 从终端发出 **Push**，与守护进程共享凭证与 **Context Token**
- [x] 窗口内 **Push** 使用最新 **Context Token** 投递到正确会话
- [x] 超过 24 小时窗口时 CLI 非零退出、工具返回明确错误，不静默丢弃
- [x] 测试用假 iLink 服务覆盖窗口内送达与超窗失败两条路径

## Comments
