---
title: Agent skill polish — override-lock and upload select
type: docs
status: draft
priority: medium
---

# Agent skill polish

Doc-only updates to `src/agent-skill.md` from a long agent session that hit friction the skill doesn't cover. The CLI behaves correctly; the prose doesn't tell agents what they need to know. (Its Lexical node cheatsheet was dropped: rich-text shorthand in `create`/`update` and dot paths in the `lexical` commands made it unnecessary.)

## Changes

### 1. `--override-lock` guidance

`--override-lock` isn't mentioned in the skill; agents find it by hitting a 423. Add: "If the document is open in the admin UI, `update` and `delete` fail with 423 Locked. Pass `--override-lock` when running unattended and the user expects your write to win. Don't pass it by default in interactive flows — locks exist for a reason."

### 2. `--select` on `upload`

Step 4 tells agents to use `--select` to keep responses small on `find`, `create` and `update`, but not `upload`. Add `upload`, and note that the CLI keeps the fields cloud-storage adapters need, so `--select` is safe there (commit `69689ba`).

## Files

- `src/agent-skill.md` — all changes (`dist/agent-skill.md` is rebuilt on publish)

## Out of scope

- The upstream PR to `@payloadcms/plugin-cloud-storage` `getIncomingFiles.js` (`data.mimeType` should fall back to `file.mimetype`) — worth filing, not blocking.
