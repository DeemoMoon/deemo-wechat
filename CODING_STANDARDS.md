# Coding Standards

Review-time judgement rules for this repo. Mechanical rules live in `scripts/check.mjs`, `pnpm check` (tsc + tests) and the pre-commit hook. Standards here override the generic smell baseline where they disagree.

- **Tests assert channel behaviour through the external seams** — the fake iLink HTTP server (and its recorded requests), plus injected host doubles. Channel-level tests must not assert fingerprint string encodings, internal state-file shapes beyond documented behaviour, session directory layout, or subprocess cwd. Pure/stateful/integration helpers (`dedup`, `chunk`, `expiry`, config/session resolution, `InboundLedger`, `BotStateStore`, `SessionBridge`, panel rendering, control server, CLI contract) may be tested directly at their own interface, including their persisted schema.
- **Logs are one human-readable line per event**: event name + ids/lengths (e.g. `发出 Outbound：to=…，长度=…`). Never log Bot tokens, Context Tokens or message bodies. Failures are logged where they are handled, not swallowed.
- **Private JSON state goes through `src/state/private-json.ts`** — atomic writes (unique tmp + rename), directory `0700`, file `0600`; deletions use `removePrivateJson`. Pi session files are persisted in Pi's own JSONL format via `SessionManager`, written atomically with `0600` permissions.
- **Domain vocabulary from `GLOSSARY.md` in identifiers, logs and test names** — Bot / Owner / Session / Inbound / Outbound / Context Token / Cursor / Push. `reply`/`回复` is fine only for the user-facing prose of a response, not as a domain identifier.
- **Test seams sit at dependency boundaries** (fake iLink HTTP server; injected host/channel doubles). Production code paths must not branch on test-only flags.
