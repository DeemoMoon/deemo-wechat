# deemo-wechat

微信 iLink Bot 的 Pi 扩展：把当前 Pi 会话接入微信，支持微信收发消息、会话管理、24h 到期提醒，以及外部程序通过 `wechat-push` 主动推送。

## 安装

```bash
pi install git:github.com:DeemoMoon/deemo-wechat@release
# 或在仓库目录：pi install ./
```

安装后启动 Pi（`tui` 模式）会自动加载扩展。

## 使用

- `/wechat`：打开连接面板（居中带边框）
  - 未登录自动显示二维码；扫码确认后自动连接并保持面板显示状态
  - `L` 登录 / 刷新二维码 / 重新登录
  - `O` 退出登录（按 `Y` 确认，会删除本机凭证与状态）
  - `R` 刷新；`Esc` 或 `Q` 关闭（退出确认中 `N`/`Esc`/`Q` 取消）
  - 按键字母不区分大小写
- `/wechat-session`：会话管理（`list` / `switch <id|名称|路径>`）
- 模型内置工具（不在 `/` 命令列表）：`wechat_send`、`list_sessions`、`create_session`、`switch_session`
- 微信收到的文本会进入当前 Pi 会话；收到后立刻发 typing 与 Ack「收到，处理中，请稍等一会...」，完成后按约 2000 字切块回复
- 会话创建/切换完成后若微信通道在线，会由程序直接向微信发送固定反馈（不依赖 LLM）
- 会话到期前 4 小时（本地 09:00–18:00 内）会发到期提醒；提醒后的第一条回复仅用于续期（程序消费、不转发 Pi），并固定回复「已成功延长会话时间」

状态目录：默认按当前项目路径分目录 `~/.pi/agent/wechat-ilink/projects/<项目名>-<路径哈希>/`（`WECHAT_ILINK_STATE_DIR` 可覆盖）；每个项目独立保存凭证、状态、锁、控制 socket 和日志 `wechat-ilink.log`（`WECHAT_ILINK_LOG_FILE` 可覆盖）。旧版全局目录下的扁平状态文件不再读取，并会在启动时自动清理；升级后需在项目里重新扫码登录。

`wechat-push` 默认按运行时的当前工作目录确定项目状态目录，请在项目根目录运行（或设置 `WECHAT_ILINK_STATE_DIR`）。

## 外部程序发送消息

```bash
wechat-push "定时提醒：该喝水了"
echo "多行文本" | wechat-push --json --stdin
```

- 优先调用扩展本地控制接口（`control.sock`，Pi 常驻时使用实时 Context Token）；不可用自动回退直连 iLink
- `--json` 输出机器可读结果；支持 `--stdin`、`--direct`、`--timeout <ms>`、`--capabilities`、`--help`、`--version`
- 完整接口契约与错误码/退出码见主分支文档：https://github.com/DeemoMoon/deemo-wechat/blob/main/docs/external-api.md
- 放到 PATH（可选）：在仓库执行 `pnpm link --global`

## 说明

- 同一项目的状态目录使用单实例锁：同一项目里第二个 Pi 进程会提示占用；不同项目目录互不影响
- Bot 只能回复最近 24 小时内给 Bot 发过消息的 Owner；主动推送同样受 24h Context Token 窗口限制
