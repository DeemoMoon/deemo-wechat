# Coding Standards

Review-time judgement rules for this repo. Mechanical rules live in `scripts/check.mjs`, `pnpm check` (tsc + tests) and the pre-commit hook. Standards here override the generic smell baseline where they disagree.

- **Tests assert through the external seams only** — the fake iLink HTTP server (and its recorded requests), plus injected host/channel doubles. Do not assert fingerprint string encodings, internal state-file shapes beyond documented behaviour, session directory layout, or subprocess cwd. Pure helpers (dedup, chunking, expiry, config/session resolution) may be unit-tested directly.
- **Logs are one human-readable line per event**: event name + ids/lengths (e.g. `发出 Outbound：to=…，长度=…`). Never log Bot tokens, Context Tokens or message bodies. Failures are logged where they are handled, not swallowed.
- **Private state goes through `src/state/private-json.ts`** — atomic writes (tmp + rename), directory `0700`, file `0600`. No module writes its own state file directly.
- **Domain vocabulary from `GLOSSARY.md` in identifiers, logs and test names** — Bot / Owner / Session / Inbound / Outbound / Context Token / Cursor / Push. `reply`/`回复` is fine only for the user-facing prose of a response, not as a domain identifier.
- **Test seams sit at dependency boundaries** (fake iLink HTTP server; injected host/channel doubles). Production code paths must not branch on test-only flags.
