# Spec: 微信 iLink Bot 接入 Pi

> 历史记录：本 spec 与 tickets 01–06 覆盖独立 SDK 守护进程阶段（`pnpm ilink:start`）。当前主用法已改为 Pi 扩展（见 `docs/extension.md`、`docs/adr/0002-pi-extension-channel.md`）；守护进程保留为 headless 备选。

Status: ready-for-agent

## Problem Statement

我想在微信里随时找到 Pi：用手机微信给 Pi 发消息，让它帮我干活，并把结果发回微信；Pi 也能在需要时主动通过微信给我发消息。直接逆向微信协议风险高，而 iLink 是腾讯官方的个人号 Bot 通道，但要把“扫码登录、长轮询收消息、带 Context Token 回复、24 小时 Push 窗口、断点恢复”这些协议细节正确接起来，并让 Pi 作为独立进程 24 小时运行，需要一套可靠的守护进程与配套 CLI。

## Solution

一个基于 Pi SDK 的独立守护进程（Node/TS），配套扫码登录 CLI 与主动推送 CLI：

- `pnpm ilink:login` 扫码登录一次，把 Bot 凭证存到 Pi 目录下的专用状态目录；
- `pnpm ilink:start` 常驻：长轮询 iLink 收取 Inbound，交给每个 Owner 独立的持久 Pi Session 处理，把最终回答作为 Outbound 发回微信；处理期间显示 typing 与短 Ack，忙时排队；
- `pnpm ilink:push` 与 Pi 会话内的 `wechat_send` 工具提供 Push 能力，遵守 Context Token 24 小时窗口，超窗明确报错；
- 所有状态（凭证、Cursor、Context Token、去重记录、Session、单实例锁）落盘，重启不丢消息、不重复回复。

## User Stories

1. As the Owner, I want to run a login command once and scan a QR code, so that the Bot credential is saved and later runs need no re-scan.
2. As the Owner, I want the login command to show clear QR/scan status in the terminal, so that I know whether login succeeded or expired.
3. As the Owner, I want to send a text message from WeChat to the Bot and have Pi process it, so that I can drive Pi from my phone.
4. As the Owner, I want Pi's final answer delivered back to WeChat as an Outbound message, so that I see the result in the same chat.
5. As the Owner, I want long answers split into chunks of about 2000 characters, so that they arrive completely and in order.
6. As the Owner, I want a short Ack and continuous typing indicator while Pi works, so that I know the message was received.
7. As the Owner, I want messages sent while Pi is busy to queue as follow-ups instead of interrupting, so that no message is lost or derailed.
8. As the Owner, I want each queued message answered in order, so that replies match my messages.
9. As the Owner, I want non-text messages (image, voice, file, video) to get a short "not supported" notice, so that I know why nothing happened.
10. As the Owner, I want a short failure notice when Pi fails or produces no text, so that errors are never silent.
11. As the Owner, I want my first inbound message to claim ownership automatically, so that I do not need to configure my user id by hand.
12. As the Owner, I want messages from any other WeChat user ignored and logged, so that only I can command Pi.
13. As the Owner, I want the daemon to resume from the saved Cursor after a restart, so that no inbound message is lost.
14. As the Owner, I want duplicate deliveries of the same message ignored, so that Pi does not answer twice.
15. As the Owner, I want only one daemon instance polling the Bot at a time, so that messages are not split between two pollers.
16. As the Owner, I want the daemon to retry transient long-poll/network failures with backoff, so that it stays alive without manual intervention.
17. As the Owner, I want the daemon to exit cleanly on Ctrl+C/SIGTERM and release its lock, so that a restart works immediately.
18. As the Owner, I want each Owner to have one persistent Pi Session, so that context survives daemon restarts and separate users stay isolated.
19. As the Owner, I want the Pi Session working directory configurable with the home directory as default, so that Pi works on the files I expect.
20. As the Owner, I want Pi's model and tool configuration to follow my existing Pi defaults, so that the Bot behaves like my normal Pi.
21. As the Owner, I want Pi's final text sent as-is without markdown cleanup, so that code blocks and formatting are not corrupted.
22. As the Owner, I want to trigger a Push from a running Pi via the `wechat_send` tool, so that Pi can notify me mid-task.
23. As the Owner, I want a `pnpm ilink:push` CLI to send a Push from any terminal or script, so that local Pi sessions and scripts can notify me.
24. As the Owner, I want Push to use my latest Context Token, so that it lands in the right WeChat conversation.
25. As the Owner, I want Push beyond the 24-hour Context Token window to fail loudly, so that I never assume a message was delivered when it was dropped.
26. As the Owner, I want credentials and state stored under Pi's config directory with owner-only permissions, so that the Bot token is not exposed or committed to git.
27. As the Owner, I want an invalid/expired credential to produce a clear error telling me to log in again, so that failures are actionable.
28. As the Owner, I want daemon logs showing inbound, outbound, ignored and error events without leaking tokens, so that I can diagnose problems.
29. As the Owner, I want `pnpm check` to typecheck and run tests, and the pre-commit hook to block on failure, so that broken changes never get committed.
30. As a developer, I want tests to run against a fake iLink HTTP server and a stub model provider, so that the suite is deterministic and never touches real WeChat or a real LLM.
31. As a developer, I want the login, daemon and push CLIs to share one state store, so that a token saved once works everywhere.
32. As a developer, I want pure helpers (chunking, dedup, token expiry, allowlist) unit-tested, so that edge cases are covered cheaply.

## Implementation Decisions

- **Runtime & tooling**: TypeScript + pnpm on Node 26, running `.ts` directly with no build step; `pnpm check` runs typecheck + `node --test`; the existing pre-commit hook additionally runs `pnpm check`.
- **Modules**: iLink protocol client (HTTP/JSON, configurable base URL), state store (token, state, lock), Bot daemon (long-poll loop, queue, session mapping, reply dispatch), CLIs (login/start/push), Pi session adapter (SDK `createAgentSession`).
- **Auth headers**: `Content-Type: application/json`, `AuthorizationType: ilink_bot_token`, `Authorization: Bearer <bot_token>`, and a per-request random `X-WECHAT-UIN` (base64 of a random uint32).
- **Login flow**: fetch QR via `get_bot_qrcode?bot_type=3`, display it in the terminal, poll `get_qrcode_status?qrcode=...` until confirmed, then persist `bot_token` and `baseurl`.
- **State directory**: under Pi's config directory (`~/.pi/agent/wechat-ilink/`) with owner-only permissions: token, state (Cursor, per-Owner Context Token + timestamp, recent processed-message fingerprints), sessions, lock, config.
- **Config**: `owner_user_id` (optional; first Inbound claims and persists it) and `cwd` (default `/home/sunqiulei`). Model/tools follow Pi defaults; tools are fully enabled.
- **Protocol endpoints used**: `get_bot_qrcode`, `get_qrcode_status`, `getupdates`, `sendmessage`, `getconfig`, `sendtyping`. `getuploadurl` and CDN media are not used in v1.
- **Long-poll loop**: `getupdates` with `get_updates_buf` Cursor held for ~35s; persist Cursor after processing; retry transient failures with backoff; single-instance lockfile prevents concurrent pollers.
- **Dedup**: fingerprint by message id when present, otherwise `from_user_id + timestamp + content hash`; keep the most recent N fingerprints.
- **Session mapping**: one persistent Pi Session per Owner, stored under the state directory; reused across daemon restarts.
- **Reply dispatch**: inbound text enqueues a turn; while busy, new turns use follow-up semantics (no steering); on turn settle take the final assistant text, chunk at ~2000 characters, send each chunk with the latest Context Token; send typing and a short Ack while processing.
- **Error handling**: Pi failure or empty text sends a short failure notice; non-text inbound sends a "not supported" notice; invalid credential exits non-zero with a re-login hint.
- **Push**: exposed as a Pi custom tool `wechat_send(text)` in the daemon session and as a `pnpm ilink:push "text"` CLI, both using the latest Context Token; outside the 24-hour window they return/exit with an explicit error instead of silently dropping.
- **Logging**: structured logs to stdout/stderr covering inbound, outbound, ignored, retry and error events; tokens are never logged.
- **Graceful shutdown**: stop polling, release the lock, dispose the Pi Session on SIGINT/SIGTERM.

## Testing Decisions

- **Good tests**: assert externally visible behaviour through the two external seams (iLink HTTP responses/requests and model output) plus pure-function units; never assert internal implementation details; fully deterministic, no real network.
- **Seam 1 — fake iLink HTTP server**: a local server implementing `get_bot_qrcode`, `get_qrcode_status`, `getupdates`, `sendmessage`, `getconfig`, `sendtyping`; base URL is configurable. Tests exercise the real protocol client, state store, daemon and CLIs against it, asserting persisted state and the exact `sendmessage` payloads (text, `context_token`, chunking), typing calls and Cursor progression.
- **Seam 2 — stub model provider**: the daemon's Pi Session is given a stub model/provider returning fixed text so end-to-end tests (Inbound → Pi → Outbound) never call a real LLM.
- **Pure-function units**: chunking at ~2000 characters, dedup fingerprinting, Context Token expiry, Owner allowlist/claim.
- **Modules covered**: protocol client, state store, daemon/queue/reply dispatch, login/start/push CLIs, pure helpers.
- **Prior art**: none (greenfield); `node --test` with a local HTTP server.

## Out of Scope

- Media messages (image, voice, file, video) and CDN AES-128-ECB handling.
- Group chats; multiple Owners beyond per-Owner Session isolation.
- Push outside the 24-hour Context Token window (e.g. alternative notification channels).
- Streaming or editing messages (iLink only sends complete messages).
- Markdown cleanup/transformation.
- Pulling historical messages (no iLink API for it).
- Pi extension / RPC integration modes.
- systemd unit / process supervision (manual foreground run first).
- Web UI, dashboards, metrics.

## Further Notes

- Protocol reference and source links: `docs/ilink.md`.
- Domain vocabulary: `GLOSSARY.md` (Bot, Owner, Session, Inbound, Outbound, Context Token, Cursor, Push).
- Architecture rationale: `docs/adr/0002-pi-extension-channel.md`.
- iLink is an official but evolving Tencent channel; endpoints and limits may change, and Tencent may rate-limit or terminate service, so failures must surface rather than be assumed successful.
