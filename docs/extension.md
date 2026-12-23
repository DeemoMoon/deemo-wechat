# 微信通道扩展（Pi package）

把 iLink Bot 做成 Pi 扩展：**托管 Pi 进程的当前会话就是微信会话**。微信消息通过 `pi.sendUserMessage()` 注入当前会话，Pi 的最终回复发回微信；会话跟着宿主 Pi 走（终端 `/new`、`/resume` 或切会话后，微信自动进新会话）。

## 安装 / 开发

```bash
# 方式一：本地 package 安装（推荐）
cd /home/sunqiulei/Pi开发/wechat
pi install ./

# 方式二：临时加载，不改全局配置
pi -e ./src/extension/index.ts
```

装好或 `-e` 启动后，`pi` 会自动加载本扩展（`package.json` 里 `pi.extensions` 指向 `src/extension/index.ts`）。

## 命令

| 命令 | 作用 |
|---|---|
| `/wechat-login` | 扫码登录（已有凭证则直接绑定）；把当前 Pi 进程接到 Bot |
| `/wechat-logout` | 断开通道并删除本机凭证 |
| `/wechat-status` | 查看连接状态、Owner、状态目录、日志路径 |
| `/wechat-session` | 会话管理：`list` 列出会话、`switch <id|名称|路径>` 手动切换（也作模型会话工具的内部桥接命令） |


`/wechat-login` 会在 TUI 里弹出二维码浮层；确认后自动开始长轮询。已登录状态下启动 Pi（`tui` 模式）会自动连接，无需每次输入命令。

## 行为

- 模型侧另有内置工具 `wechat_send(text)`（不出现在 `/` 命令列表），用于主动 Push；人工/脚本推送用 `pnpm ilink:push "文本"`。

- 只有一个 Pi 进程能持有同一个 Bot（状态目录里的单实例锁）；第二个进程启动会提示占用。
- 微信消息以用户消息进入当前会话（`deliverAs: "followUp"`）；Pi 忙时排队。
- 回复期间显示 typing，先发 Ack“收到，处理中…”，完成后按 ~2000 字切块发回。
- 微信消息与终端输入共用同一个 Session 历史；`/wechat-login` 后切换会话（`/new`、`/resume`）仍保持绑定（Pi 会重载扩展并重新取锁）。
- 未登录 / token 失效时 `/wechat-login` 重新扫码；`iLink 拒绝请求` 会提示重新登录。
- 非 TUI 模式（`-p`/`--mode json`）不会自动占用 Bot。

## 常驻后台（可选）

```bash
# tmux 里跑一个 TUI Pi，掉线可 attach 查看同一会话
tmux new-session -d -s pi 'cd /home/sunqiulei && pi'
# 需要开机自启时写 systemd --user unit，ExecStart 用 tmux 命令即可
```

日志在 `~/.pi/agent/wechat-ilink/wechat-ilink.log`（或 `WECHAT_ILINK_LOG_FILE` 覆盖）。

## 与独立守护进程的关系

`pnpm ilink:start` 的 SDK 守护进程仍保留（headless 模式），但它与扩展**互斥**：同一个 Bot 只能有一个长轮询者。用扩展前请先停掉守护进程。
