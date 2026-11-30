---
title: "Relationships in arrays: read them back with path, refuse a shape that can't be stored"
type: fix
status: done
---

# Relationships in arrays: read them back with `path`, refuse a shape that can't be stored

An agent sets a polymorphic relationship inside an array row and reads it back with `find` and `path`. The value is missing, so the agent concludes the write was lost and retries with a bare id. A bare id really is lost: a draft save skips validation, Payload drops the value, and `update` reports success.

Two bugs, one per tool.

## 1. Read: `find` with `path` drops tabled fields inside arrays

`find` turns `path: "links"` into `select: { links: true }` (`src/mcp/find.ts`, `read.select`). On the Drizzle adapters (Postgres, SQLite) an array selected as `true` comes back without the values that live in side tables:

| Field inside the array | Side table |
| --- | --- |
| relationship / upload with `hasMany` or a `relationTo` list | `_rels` |
| `text` with `hasMany` | `_texts` |
| `number` with `hasMany` | `_numbers` |

Cause, in `@payloadcms/drizzle` `find/traverseFields.js`: the `array` case recurses with `select: undefined` and passes neither `selectAllOnCurrentLevel` nor `forceWithFields`. The `default` case then breaks before it sets `withTabledFields.rels/texts/numbers`. `group` passes `selectAllOnCurrentLevel`; `blocks` passes `forceWithFields: blockSelect === true`. Only arrays miss it. Exclude mode (`{ other: false }`) recurses the same way, so an exclude select doesn't avoid it.

The same blind spot:

- a caller's own `select` that names an array as `true`;
- `readStored` in `src/mcp/write.ts`, which selects the top-level keys of `data`. Its checks (row ids, `blockType`, outlines, rich-text links) don't read these fields today, so no wrong write comes from it.

### Fix: name the leaves under every array

A pure function `selectFields(fields, select, configBlocks)` (`src/mcp/dataFields.ts`) that rewrites every `true` covering an array into an object naming the array's fields, recursively:

- leaf → `true`
- `array`, `group`, named `tab` → an object of its fields
- `blocks` → `{ [blockSlug]: { …fields } }` for every block, since an array can sit inside a block
- an exclude select becomes the include select of every field it leaves in

Apply it to the select `path` builds, to a caller's `select`, and in `readStored`. The read stays as narrow as today. Reading the whole document and cutting the path would also work, but it reads every field on every `path` call and leaves a caller's `select` broken.

Keep the expansion until Payload fixes the array case upstream ([payloadcms/payload#20079](https://github.com/payloadcms/payload/issues/20079)), then drop it and raise the Payload floor.

## 2. Write: refuse a relationship value its field can't store

Nothing between the agent and Payload checks the shape of a relationship value. Before `create` and `update` write, walk `data` against the schema at any depth (`eachDataField` in `src/mcp/dataFields.ts`, shared with the rich-text walk) and refuse (`src/mcp/relationships.ts`):

| Field | Accepted | Refused |
| --- | --- | --- |
| `relationTo` a list | `{ relationTo, value }`, `relationTo` one of the list, `value` an id or a populated document | a bare id; a `relationTo` the field doesn't allow (Payload drops it even when publishing) |
| `relationTo` one slug | an id or a populated document | `{ relationTo, value }` (a database error as a draft) |
| `hasMany` | a list of the above, or a single one (Payload wraps it) | |

Relationship and upload fields alike, drafts and publishes alike: a publish already fails, but with `invalid relationships: <id> 0`, which doesn't say what to send. The refusal names the path and shows the accepted form, e.g. `Refused: links.0.page takes { "relationTo": "pages" | "categories", "value": <id> }, not a bare id.`

No existence check on the referenced document. That is a separate, wider change.

## Tests

`src/mcp/__tests__/relationships.test.ts`, on the real-Payload SQLite harness, which reproduces the read bug (the cause is in the Drizzle code SQLite and Postgres share).

- `find` with `path` on an array returns a polymorphic relationship, a `hasMany` relationship and a `hasMany` text inside its rows, also one array deeper and inside a block.
- `find` with a caller's `select: { arr: true }` returns the same.
- A draft `update` with a bare id for a polymorphic relationship in an array row is refused with the accepted form, and the stored row is unchanged.
- The `{ relationTo, value }` form is written and read back with `path`.
- Rows as `find` shows them at depth 1 (populated documents) are written back.

## Docs

The refusal wording teaches the shape; check the `data` parameter descriptions in `write.ts` don't contradict it. CHANGELOG: one line for each fix under `## Unreleased`.
