# 04: 持久 Session 与配置

**What to build:** 每个 **Owner** 拥有一个持久的 Pi **Session**，落在状态目录下，守护进程重启后恢复上下文；状态目录中的配置支持 `cwd`（默认 `/home/sunqiulei`）与 `owner_user_id`（未配置时由首条 **Inbound** 认领写入）；Pi 的模型与工具配置沿用现有 Pi 默认设置，工具全部启用。

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] 同一 **Owner** 的对话写入同一个持久 Pi **Session**，守护进程重启后上下文仍在
- [ ] 不同 **Owner** 的 **Session** 相互隔离
- [ ] 配置中的 `cwd` 生效，未配置时默认 `/home/sunqiulei`
- [ ] `owner_user_id` 可由首条 **Inbound** 自动认领并持久化，也可手工配置覆盖
- [ ] 守护进程的 Pi **Session** 使用 Pi 默认模型与工具设置

## Comments
