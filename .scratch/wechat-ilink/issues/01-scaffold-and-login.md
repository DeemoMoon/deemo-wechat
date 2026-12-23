# 01: 项目骨架 + 登录打通

**What to build:** 建立 TypeScript/pnpm 工程与 `pnpm check`（类型检查 + `node --test`），把 `pnpm check` 接入现有 pre-commit 守卫；实现 `pnpm ilink:login`：向 iLink 请求登录二维码、在终端展示并轮询扫码状态，确认后把 Bot 凭证（`bot_token`、`baseurl`）保存到 Pi 配置目录下的专用状态目录（仅本人可读）。登录流程对本地假 iLink HTTP 服务可完整测试。Demo：`pnpm ilink:login` 跑通并写出凭证。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] `pnpm check` 运行类型检查与测试，pre-commit 同时执行既有文档校验和 `pnpm check`
- [x] `pnpm ilink:login` 能从可配置的 base URL 获取二维码并轮询到确认状态
- [x] 确认后 Bot 凭证落盘到状态目录，文件权限仅本人可读
- [x] 二维码过期/登录失败有清晰终端提示并非零退出
- [x] 测试用本地假 iLink 服务覆盖登录成功与失败路径，不访问真实网络

## Comments
