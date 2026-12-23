# 微信通道采用 Pi 扩展（主 Pi 即微信会话）

用户希望启动一个长期存在的 Pi（终端 TUI，可用 tmux/systemd 后台常驻），由它作为主 Pi：在 Pi 里打开 `/wechat` 面板扫码登录后，微信 Bot 与**当前 Pi 会话**绑定，微信消息注入当前会话（`pi.sendUserMessage`），回复发回微信；终端和微信共享同一 Session，切换会话自动跟随宿主。

因此微信通道做成 **Pi package 扩展**（`package.json` 的 `pi.extensions` 指向 `src/extension/index.ts`），通过 `pi install ./` 安装。扩展只在宿主 Pi 进程存活时在线；同一 Bot 靠状态目录单实例锁保证只有一个轮询者。

## Considered Options

- **独立 SDK 守护进程**（此前实现，已移除）：可无头 24h 运行，但微信会话与终端 Pi 分离，需要额外做本地控制台才能"查看/继续微信会话"。
- **RPC 子进程 + 桥接器**：进程隔离，但需要自写客户端，终端 Pi 无法 attach 到运行中的 RPC 进程。

## Consequences

- 必须有活着的托管 Pi 进程（推荐 tmux + systemd 拉起 TUI），进程退出即离线。
- 宿主 Pi 切换会话（`/new`、`/resume`）时扩展会重新加载：`session_shutdown` 停轮询释放锁，`session_start` 再自动取锁并跟随新会话。
- 只在 `tui` 模式自动启动，避免 `pi -p`/`--mode json` 短暂占用 Bot；`/wechat` 在 TUI 用 `ctx.ui.custom` 浮层展示二维码并管理登录/退出/状态。
- 外部程序通过 `wechat-push` CLI（优先扩展内的 `control.sock`，回退直连 iLink）发送 Push；契约见 `docs/external-api.md`。
- 会话管理：模型工具 `list_sessions`/`create_session`/`switch_session` 负责校验与创建会话文件；真正切换走可见的桥接命令 `/wechat-session`（`ctx.newSession`/`ctx.switchSession` 只在命令上下文可用），在本轮结束后生效。Pi 自带 `/new`、`/resume` 也继续可用。
