## Skill invocation

A user message containing only a `<skill name="...">` block means: run that skill's steps now, starting at step 1.

## Pi environment

- Current session log: `PI_SESSION_FILE` holds the path to this session's `.jsonl`; `PI_SESSION_ID` is its id.
- Skills live at `.agents/skills/<name>/SKILL.md` (repo) and `~/.pi/agent/skills/<name>/SKILL.md` (global). Pi has no `Skill` tool — read the file directly.

## Project docs

- WeChat iLink Bot protocol notes and source links: `docs/ilink.md`
- Pi extension (main usage, WeChat = current Pi session): `docs/extension.md`
- Review standards: `CODING_STANDARDS.md`
- Runtime logs: `logs/wechat-ilink.log` (`pnpm ilink:logs` prints the tail)
- Spec and tickets: `.scratch/wechat-ilink/`

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature>/` in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.
