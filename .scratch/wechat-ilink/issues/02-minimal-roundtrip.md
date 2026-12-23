# 02: 最小收发回路：Inbound 文本 → Pi → Outbound

**What to build:** 实现 iLink 客户端的长轮询收消息、发送消息与 typing 接口（带鉴权头与每次随机的防重放头）；实现守护进程骨架：加载凭证、单实例锁、长轮询 **Inbound**，首条消息自动认领 **Owner** 并持久化，非 **Owner** 消息忽略并记日志；文本 **Inbound** 触发 Pi（测试中用 stub 模型）处理，期间发 typing 与短 Ack，轮次结束后把最终 assistant 文本作为 **Outbound** 原样发回；非文本消息回“暂不支持”，处理失败或无文本时回简短错误说明。Demo：`pnpm ilink:start` 对着假 iLink 服务收到一条文本消息并回一条。

**Blocked by:** 01

**Status:** ready-for-agent

- [x] 守护进程启动后能长轮询收到文本 **Inbound**，并以正确鉴权头调用发送接口
- [x] 首条 **Inbound** 认领 **Owner** 并持久化；其他微信用户的消息被忽略且记录日志
- [x] 文本 **Inbound** 触发一次 Pi 处理，期间调用 typing 并发送短 Ack
- [x] Pi 的最终文本作为 **Outbound** 原样发回，携带该消息的 **Context Token**
- [x] 非文本消息回“暂不支持”；Pi 失败/空文本回简短错误说明，不静默
- [x] 同一时刻只有一个守护进程能长轮询同一个 **Bot**（单实例锁）
- [x] 测试用假 iLink 服务与 stub 模型覆盖上述行为，不访问真实网络

## Comments
