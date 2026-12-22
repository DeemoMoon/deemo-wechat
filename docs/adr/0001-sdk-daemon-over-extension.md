# 用 Pi SDK 独立守护进程承载 iLink Bot

iLink Bot 需要 24 小时在线收发消息，且会话独立于开发者终端里正在用的 Pi。我们选择用一个独立的 Node/TS 守护进程，在进程内 `import { createAgentSession }` 嵌入 Pi SDK，自己持有 iLink 长轮询、状态与 Session，而不是做成 Pi 扩展（寄生在一个活着的 `pi` 进程上、消息混进当前终端会话）或 RPC 子进程（还要维护 JSONL 协议与子进程生命周期）。

## Considered Options

- **Pi 扩展**：不用另起进程，微信消息直接注入当前 Pi 会话；但必须有常驻 `pi` 进程，且和终端里手头的工作共享上下文。
- **RPC 子进程**（`pi --mode rpc`）：进程隔离、可用任意语言写桥接；但要自己处理 JSONL 帧、子进程生命周期与事件关联，TS 下比 SDK 更绕。

## Consequences

- 需要自己管理守护进程（单实例锁、systemd）与按 Owner 持久化的 Session。
- 与开发者在终端里开的 Pi 会话互不共享上下文。
- 同一 Bot 只能有一个长轮询者，单实例锁是硬约束。
