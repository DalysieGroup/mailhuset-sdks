# Mailhuset skill for coding agents

[`mailhuset/SKILL.md`](mailhuset/SKILL.md) teaches a coding agent how to add
Mailhuset email to a project: which SDK to use, the sending rules that matter
(idempotency keys, plain-text parts, no click tracking on one-time links),
verifying webhook signatures, reporting events for automations, debugging a
bounce, and running the pre-send check on every email it writes.

## Install

**Claude Code**: copy the folder into your project, or into your user skills to
use it everywhere:

```bash
mkdir -p .claude/skills && cp -r mailhuset .claude/skills/
# or: cp -r mailhuset ~/.claude/skills/
```

**Cursor, Codex, Copilot and others**: the file is plain Markdown. Save it as a
rule (`.cursor/rules/mailhuset.md`) or paste it into `AGENTS.md`.

The skill uses the `mailhuset` command from the Node package (`npx mailhuset`)
for checks and lookups, so Node 18+ should be available. It never needs the API
key in the conversation: set `MAILHUSET_API_KEY` in the environment, or run
`npx mailhuset login` yourself.
