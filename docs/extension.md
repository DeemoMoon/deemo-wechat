# 微信通道扩展（Pi package）

把 iLink Bot 做成 Pi 扩展：**托管 Pi 进程的当前会话就是微信会话**。微信消息通过 `pi.sendUserMessage()` 注入当前会话，Pi 的最终回答发回微信；会话跟着宿主 Pi 走（终端 `/new`、`/resume` 或切会话后，微信自动进新会话）。

## 安装 / 开发

```bash
cd /home/sunqiulei/Pi开发/wechat
pi install ./                 # 本地 package 安装（推荐）

pi -e ./src/extension/index.ts  # 临时加载，不改全局配置
```

装好或 `-e` 启动后，`pi` 会自动加载本扩展（`package.json` 的 `pi.extensions` 指向 `src/extension/index.ts`）。

## 命令

| 命令 | 作用 |
|---|---|
| `/wechat` | 打开居中带边框连接面板：二维码登录、连接状态、退出登录。未登录自动取码；`L` 登录/刷新二维码/重新登录，`O` 退出登录后按 `Y` 确认，`R` 刷新，`Esc`/`Q` 关闭（退出确认中 `N`/`Esc`/`Q` 取消） |
| `/wechat-session` | 会话管理：`list` 列出会话、`switch <id|名称|路径>` 手动切换（也是模型会话工具的内部桥接命令） |

面板字段：状态、所有者、当前会话、工作目录、通道、推送窗口（Context Token 剩余时间）；中文提示、底部提示居中，按键字母不区分大小写。已登录状态下启动 Pi（`tui` 模式）会自动连接；`/wechat` 登录后切换会话仍保持绑定（Pi 重载扩展并重新取锁）。

## 模型工具

以下工具对模型可用，不出现在 `/` 命令列表：

- `wechat_send(text)`：主动给你微信发送 Push（24h Context Token 窗口内）
- `list_sessions()`：列出最近会话
- `create_session({ cwd?, name? })`：校验/创建会话文件，安排本轮结束后切换
- `switch_session({ session })`：按 id/前缀/名称/路径切换，本轮结束后生效（内部经 `/wechat-session apply` 桥接）
- 会话创建/切换/分支完成后（包括 `/new`、`/resume`、`/fork`、模型会话工具及 `/wechat-session`），若微信通道在线，由程序直接向微信 Push 固定反馈（`已创建并切换到会话：…（工作目录：…）` / `已创建分支会话：…` / `已切换到会话：…`；失败或取消发 `切换会话失败：…` / `切换会话已取消`），不依赖 LLM 生成；工具调用失败（创建失败、找不到会话、待切换请求失效）同样 Push 固定失败信息。注意这是 Push，会发送给在线 Owner，不限于从微信发起的操作

## 行为

- 同一个项目的状态目录使用单实例锁：同一项目里第二个 Pi 进程启动会提示占用；不同项目目录互不影响。
- 微信 Inbound 以用户消息进入当前会话（`deliverAs: "followUp"`）；Pi 忙时排队。
- 收到文本后立即发 typing 与 Ack「收到，处理中，请稍等一会...」；完成后按 ~2000 字切块发回最终回答；失败/无文本回简短说明。
- 非文本消息回「暂不支持该消息类型」；非 Owner 消息忽略并记日志。
- 会话到期提醒：Context Token 过期前 4 小时且落在本地 09:00–18:00 窗口内（按时间向窗口收敛；18:00 边界允许 1 秒定时器抖动容差）由程序发一条提醒；同一 token 只提醒一次，错过可补发。提醒后的第一条 Owner 回复视为续期消息：程序更新 Context Token、不转发 Pi/LLM，并固定回复「已成功延长会话时间」（瞬时失败会重试发送，回复只消费一次）。
- 未登录 / token 失效时在 `/wechat` 面板按 `L` 重新扫码；`iLink 拒绝请求` 会提示错误，可按 `L` 重试或 `O` 退出登录。
- 非 TUI 模式（`-p`/`--mode json`）不会自动占用 Bot。

## 常驻后台（可选）

```bash
tmux new-session -d -s pi 'cd /path/to/project && pi'
# 需要开机自启时写 systemd --user unit，ExecStart 用 tmux 命令即可
```

状态目录：默认按当前项目路径分目录 `~/.pi/agent/wechat-ilink/projects/<项目名>-<路径哈希>/`，每个项目独立包含 `token.json`、`config.json`、`state.json`、`lock`、`control.sock`（运行时）和日志 `wechat-ilink.log`；`WECHAT_ILINK_STATE_DIR` 可显式覆盖，`WECHAT_ILINK_LOG_FILE` 可覆盖日志路径。旧版全局目录下的扁平状态文件不再读取，并会在启动时自动清理；升级后需在项目里重新扫码登录。

## 外部程序触发推送

外部脚本/程序可通过 `wechat-push`（或 `pnpm wechat:push`）发送纯文本 Push：优先调用扩展本地控制接口 `control.sock`（实时 Context Token），不可用时自动回退直连 iLink。支持 `--json`、`--stdin`、`--direct`、`--capabilities`、`--help` 与稳定错误码/退出码。

注意：CLI 默认用运行时的当前工作目录确定项目状态目录，因此要在项目根目录运行（或设置 `WECHAT_ILINK_STATE_DIR`）；子目录会被视为另一个项目。

完整接口契约见 [`docs/external-api.md`](external-api.md)。
