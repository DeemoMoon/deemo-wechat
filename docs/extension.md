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
| `/wechat` | 打开微信连接面板：居中带边框弹窗，内含二维码登录、连接状态、退出登录（`L` 扫码/重新登录、`O` 退出登录后按 `Y` 确认、`R` 刷新、`Esc` 关闭） |
| `/wechat-session` | 会话管理：`list` 列出会话、`switch <id|名称|路径>` 手动切换（也作模型会话工具的内部桥接命令） |


`/wechat` 打开面板：未登录时自动获取二维码并显示等待状态，扫码确认后自动切到“已连接”并开始长轮询；已登录时显示 Owner/会话/工作目录与连接状态。登录、退出、查看状态都在这个面板里完成（不再有 `/wechat-login`、`/wechat-logout`、`/wechat-status` 命令）。已登录状态下启动 Pi（`tui` 模式）仍会自动连接。

## 行为

- 模型侧另有内置工具 `wechat_send(text)`（不出现在 `/` 命令列表），用于主动 Push。

- 只有一个 Pi 进程能持有同一个 Bot（状态目录里的单实例锁）；第二个进程启动会提示占用。
- 微信消息以用户消息进入当前会话（`deliverAs: "followUp"`）；Pi 忙时排队。
- 收到消息后立刻发 typing 与 Ack“收到，处理中，请稍等一会...”，完成后按 ~2000 字切块发回最终回答。
- 微信消息与终端输入共用同一个 Session 历史；`/wechat` 登录后切换会话（`/new`、`/resume`）仍保持绑定（Pi 会重载扩展并重新取锁）。
- 会话到期提醒：Context Token 过期前 4 小时且落在本地 09:00–18:00 窗口内（按时间计算并向窗口内收敛；18:00 边界允许 1 秒定时器抖动容差）由程序发一条提醒；同一 token 只提醒一次，错过可补发。提醒后的第一条用户回复视为续期消息：程序直接消费刷新 Context Token、不转发 Pi/LLM，并固定回复“已成功延长会话时间”（瞬时失败会重试发送，回复本身只消费一次）。
- 未登录 / token 失效时在 `/wechat` 面板按 `L` 重新扫码；`iLink 拒绝请求` 会提示错误，面板里可按 `L` 重试或 `O` 退出登录。
- 非 TUI 模式（`-p`/`--mode json`）不会自动占用 Bot。

## 常驻后台（可选）

```bash
# tmux 里跑一个 TUI Pi，掉线可 attach 查看同一会话
tmux new-session -d -s pi 'cd /home/sunqiulei && pi'
# 需要开机自启时写 systemd --user unit，ExecStart 用 tmux 命令即可
```

日志在 `~/.pi/agent/wechat-ilink/wechat-ilink.log`（或 `WECHAT_ILINK_LOG_FILE` 覆盖）。


## 外部程序触发推送（方案 A + B）

外部脚本（定时任务、监控、其他程序）可以发微信 Push，不需要经过模型：

### 方案 A：本地控制接口（Pi 扩展运行时优先）

Pi 扩展在通道激活时监听状态目录下的 Unix domain socket（权限 0600）：

```
~/.pi/agent/wechat-ilink/control.sock
```

请求（本机 HTTP over Unix socket）：

```bash
curl --unix-socket ~/.pi/agent/wechat-ilink/control.sock \
  -X POST http://localhost/send \
  -H 'Content-Type: application/json' \
  -d '{"text":"定时提醒：该喝水了"}'
```

响应：

- `200 {"ok":true,"ownerUserId":"…","chunks":1}`
- `400` JSON/字段错误或文本为空/过长（上限 20000 字符、请求体 64KB）
- `409` Context Token 过期/未认领 Owner 等推送校验失败
- `500` 其他发送错误

该接口直接用扩展内存里的实时 Context Token 发送（不读磁盘旧状态），不复用/不修改消息队列，写运行日志。扩展停止/退出/切会话时关闭并删除 socket；socket 只随持有 Bot 的扩展实例存在。

### 方案 B：独立 CLI 直连发送（A 不可用时自动回退）

```bash
pnpm wechat:push "定时提醒：该喝水了"
# 跳过本地接口，直接发送：
pnpm wechat:push --direct "定时提醒：该喝水了"
```

`src/cli/push.ts` 的行为：
1. 先尝试连接 `control.sock` 发 `POST /send`
2. 连接失败/超时/服务返回非校验类错误（如 5xx）→ 自动回退为直接读取 `token.json` + `state.json` 调用 iLink `sendmessage`（复用 `pushText`：24h 校验、切块）
3. 本地接口返回 `400/409` 属明确业务错误，直接报错退出，不再回退
4. 退出码：成功 0，失败非 0；Windows 无 Unix socket 会自动走回退直连

限制：方案 B 只发不收，不会刷新 Context Token；过期需要先有微信消息进入（Pi 扩展运行时自动刷新/提醒）。
