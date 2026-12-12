# Changelog

## Unreleased

- fix!: the CLI takes the URL, API key and auth collection together from one place (shell, profile or `.env`), and stops with an error when that place sets only the URL or only the key. It no longer combines, say, a `PAYLOAD_URL` from `.env` with a `PAYLOAD_API_KEY` from the shell.
- feat!: the MCP `updateRichText` requires `edits` and no longer takes the deprecated single `path`, `operation`, `value` and `text`, nor answers with a single edit's `count` and `note`. A client still on the old schema gets an error showing the `edits` shape to send instead.
- feat: `richTextWritePlugin()` from `/plugin` stores every rich-text write as full Lexical, shorthand included, and refuses a value that isn't rich text, naming its path. `/lexical` exports `toRichText`.
- fix: the MCP `create` and `update` convert shorthand inside Lexical blocks, keep a stored custom node's own `text` and `items`, and store a complete tree as sent.
- fix: the MCP `create`, `update` and `updateRichText` refuse a rich-text node its editor doesn't take (unknown type, heading size, `listType`) on a draft write too, naming the node's path. Payload refused these only at publish, or never.
- fix: rich-text shorthand refuses `items` on nodes other than `ul`/`ol` instead of dropping them, keeps `children` and `start` given to `ul`/`ol`, takes `text` on nested elements like `listitem`, and numbers list items, also after `updateRichText` inserts one, so the list publishes.
- fix: the schema lists a field's inline blocks (`BlocksFeature({ inlineBlocks })`), so the MCP write tools no longer refuse them.
- fix: the MCP write tools name a refused validation by field path and locale (`Not published in de: title is required`) instead of Payload's mix of admin labels and paths.
- fix: every MCP tool input property is listed with a type. `find.select`, `update.data` and `updateRichText.value` were listed as a bare `$ref` or `{}`.

## 0.6.0-beta.7

- fix: the MCP `find` reads relationships to several collections, `hasMany` relationships and `hasMany` texts and numbers inside an array addressed by `path` or named by `select`. Payload's Postgres and SQLite adapters left them out, so a stored value read as unset.
- fix: the MCP `create` and `update` refuse a relationship or upload value its field can't store (a bare id where the field takes `{ relationTo, value }`, a `relationTo` it doesn't allow), naming the path and the shape it takes. Payload saved these as no value, as a draft and sometimes when publishing.
- fix: the MCP `getBlockSchema` error for an unknown slug says `Did you mean "hero"?` for a single slug, and points to where the schema tree lists a field's allowed blocks instead of JSON keys the agent never sees.

## 0.6.0-beta.6

- feat: the MCP `getEntitySchema` takes `path`, a dot path or a list of them, and answers the tree pruned to those fields, so an agent editing one group or tab doesn't read the whole schema.
- feat: the MCP `update` adds a `note` when its `where` matches no document the caller may update (no published one, for a bulk publish), so an agent doesn't read the empty `ids` as success.

## 0.6.0-beta.5

- feat: the MCP `updateRichText` takes `edits`, a list of edits saved together as one version or not at all. Paths refer to the document as `find` showed it. It answers `{ results, shifted? }`. A single `path`/`operation`/`value`/`text` still works and answers as before, for clients that cached the old schema.
- feat: the MCP `resolveLocale` hook receives the parsed `where` of a `find` or `update` that names its documents by filter, so a multi-tenant app can pick the tenant's locale without an id.
- feat: the MCP schema trees spell out rules with `scope: "document"` (`[when /a = x]`) and `includes` (`[when a has x]`, `[when a has any of (x | y)]`) instead of their JSON.

## 0.6.0-beta.4

- fix: `preserveSharedRowsPlugin` respects the caller's read access, so anonymous REST and GraphQL callers can't get row ids or probe documents with `where` filters. Callers who can update but not read can no longer write shared fields.
- fix: require zod 4.6.7 or later, which fixes a memory exhaustion advisory.

## 0.6.0-beta.3

- feat: the MCP schema trees spell out published conditions (`[when layout.type = grid]`) instead of their JSON; other shapes stay JSON, a sentence shows as written.
- feat: a field declaring `admin.custom.requiredWhen` carries the rule as `FieldSchema.requiredWhen`, marked `[required when …]` in the MCP schema trees.
- feat: `./mcp` exports `renderSchemaTree` and `SCHEMA_TREE_LEGEND`, for an app's own schema endpoint or CLI.

## 0.6.0-beta.2

- fix: `--locale` reads without fallback, so writing back no longer stores the default locale's text as a translation. Untranslated required fields now fail on `push`; re-pull older locale files.
- fix: unknown locales (`--locale`, MCP `locale`) are refused instead of falling back to the default locale.
- feat: `getBlockSchema` suggests the slug meant for an unknown one (`CodeBlock` → `code`).
- fix: the MCP `find` reads a field a locale has no value for as `null`, `updateRichText` starts rich text inside one, and a path naming a field that doesn't exist lists the fields that do (up to 30).
- feat: `errorResult(message, details?)` in `./mcp` answers `{ error, details }`.
- feat: the MCP `getEntitySchema` marks arrays and blocks whose rows every locale shares `(rows shared by all locales)` (`FieldSchema.sharedRows`), and a localized named tab `(localized)`.
- fix: `preserveSharedRowsPlugin` also guards lists inside a block that nests itself.
- fix: writing a global in one locale no longer copies the default locale's values into its untranslated fields, from the MCP `update` and `updateRichText`, nor through `preserveSharedRowsPlugin` (CLI and REST writes with rows).
- fix: a block row sent with its id but without `blockType`, which Payload takes from the stored row, is no longer skipped: `preserveSharedRowsPlugin` and the MCP `update` check the rows inside it, and `update` converts its rich text.

## 0.6.0-beta.1

- feat: the MCP `find` takes a list of paths, answering with their values keyed by path.
- feat: outlines (CLI `lexical read`, `readAtPath`, MCP `find`) show link text in brackets and bold and italic text as `**…**` and `*…*`, up to 120 characters of a node's text instead of 80, and no longer a link count.
- fix: the MCP `find` refuses `path` and `text` with `locale: "all"`, which read one locale, instead of finding nothing at a path that lacks the locale segment.
- feat: `insert` (CLI, `editAtPath`, MCP `updateRichText`) takes a list of nodes, inserting them in order at one index.
- fix: the MCP `create` and `update` take rich text as a list of nodes, shorthand included, or `{root: {children}}`, and refuse other values, blocks the field doesn't allow and links to missing documents, instead of saving them unchecked into a draft.
- feat: `lexical search`/`link` (and `searchRichText`, `linkRichText`, the MCP `updateRichText` `link`) accept a path to a node or text node inside rich text, such as `content.2`, and stay within it. `link` answers with the node's outline line.
- feat: the MCP schema tree names the hidden read-only fields an app maintains, which `find` returns but nothing may write, and the fields an app adds to rich-text links.
- feat: `./mcp` exports `jsonResult`, `textResult`, `errorResult`, `parseTarget` and `openTarget` for an app's own tools, and `./lexical` exports the `LexicalLinkNode` and `RichTextValue` types.
- feat: `preserveSharedRowsPlugin()` only hooks collections and globals with a shared array or blocks field, and runs after the app's other plugins, guarding the collections they add.
- fix: `lexical link` (and `linkRichText`, the MCP `updateRichText` `link`) keeps the formatting and style of the text it links.
- fix: `set` (CLI, `editAtPath`, MCP) refuses shorthand that would drop links, formatting or inline nodes, pointing to the text node's `text` instead.
- fix: the MCP `update` refuses data that leaves out stored array or blocks rows, which Payload would delete, and bulk updates that write rows, unless `replaceRows: true`.
- fix: the MCP tools refuse a locale the app doesn't have, naming the ones it has, instead of reading nothing and dropping writes without an error.
- fix: `McpTool` annotations accept `openWorldHint`, and the content tools set it to `false`.
- fix: after `pull --draft`, `diff` and `push` compare against the latest draft instead of the published version, so an unpublished draft no longer shows a false conflict, and `push --dry-run` reports the conflicts a real push would hit.
- fix: pushing one locale of a document no longer makes its other locale files look changed remotely, and edits to several locales of one document push in one run without a false conflict.

## 0.6.0-beta.0

- **breaking:** the `lexical` commands address rich text by one dot path (`layout.1.richText.3.fields.body.0`), through array rows and nested blocks: `read [path]`, `set`, `insert`, `delete`, `search [path]`, `link [path] --text`, `diff [path]`. `list`, `get`, `add`, `replace`, `remove`, `--field`, `--at`, `link --search`/`--label` and the node flags are removed.
- **breaking:** `./lexical` drops `editRichText`, `readRichText`, `getRichTextNode`, `extractRichTextBlocks`, the node builders and the type guards. `searchRichText`, `extractRichTextLinks` and `diffRichText` take a path and return full paths.
- feat: `./lexical` adds `readAtPath`, `editAtPath`, `linkRichText` and `richTextPaths`.
- feat: new `./mcp` entry point. `createMcpContentTools()` adds seven collection-agnostic tools to `@payloadcms/plugin-mcp`: `listEntities`, `getEntitySchema`, `getBlockSchema`, `find`, `create`, `update` and `updateRichText`. They write drafts by default, read without locale fallback, show rich text as the same outlines as `lexical read`, and edit it by dot path.
- feat: `preserveSharedRowsPlugin()` in `./plugin` refuses updates that would silently drop other locales' translations of array and blocks rows.

## 0.5.0

- feat: agents can see _when_ a conditional field applies. Declare the rule as data beside the function — `admin: { condition: fn, custom: { condition: { field: "style", equals: "secondary" } } }` — and the schema lists it under `conditions`.
- feat: fields marked both hidden and read-only (e.g. a mirror your project maintains) are flagged `system`, so agents stop treating them as content to write.
- fix: `readRichText` previews include text nested inside links, which was previously dropped.
- fix: fields inside a conditional row, collapsible, group or tab are now flagged `hasCondition`; agents previously saw them as always applicable.

## 0.4.0

- **breaking:** the package root (`"."`) is no longer exported. It mapped to `dist/cli.js`, so importing it ran dotenv loading, argv parsing and possibly `process.exit` as a side effect rather than exposing an API. Use the `payload-content` binary for the CLI, and `./plugin` or `./lexical` for programmatic use.
- **breaking:** the exported `getEntitySchema` follows progressive disclosure — a `blocks` field now returns its `blockSlugs` instead of inlining every block definition, and `jsonSchema` is omitted (it would re-inline them). Pass `blocks: "inline"` for the previous self-contained shape. The `/content-cli/schema` endpoint and the CLI are unchanged.
- feat: the Lexical toolkit behind the `lexical` commands is exported as `@jhb.software/payload-content-cli/lexical`, so server-side tools (e.g. an MCP `updateRichText`) can edit richtext without the CLI. `editRichText(doc, field, edit)` is the single way in: it resolves the field, applies one edit or a batch, validates the result, and writes it back, leaving the document untouched if any step fails. Alongside it: reads that take the same document-and-field-path arguments and return copies (`readRichText`, `getRichTextNode`, `searchRichText`, `extractRichTextLinks`/`extractRichTextBlocks`, `diffRichText`), builders for paragraphs, headings, lists, rules, blocks, links and any other element node, and `LexicalError` with a `code` so a caller can tell bad input from a genuine fault.
- feat: `getBlockSchema` resolves the slugs `getEntitySchema` reports, itself referencing nested blocks by slug. It resolves blocks declared inline on a field or in a lexical `BlocksFeature`, not just those registered on `config.blocks`.
- feat: field schemas now flag Payload-injected bookkeeping fields (`system`), fields gated by an `admin.condition` (`hasCondition`), and static `filterOptions` on relationship/upload fields, so agents can hide bookkeeping and see which related documents a field accepts.
- feat: the plugin exports `extractLexicalSummary`, so consumers with their own field walker can build a richText field's `LexicalFeatureSummary` directly instead of routing the field through `toFieldSchemas`.
- feat: the plugin's schema response now carries a contract `version`; the CLI warns when the installed plugin and CLI speak different contract versions instead of silently mis-parsing.
- feat: `find` gained `--page` for paging through large collections.
- feat: `pull`, `push`, `status`, `diff`, and `find --local` accept `--json`, putting the result on stdout as a single JSON document and moving progress narration to stderr, so a scripted run stays both parseable and observable. Exit codes are now documented as part of the contract (`2` = push conflicts, distinct from `1` = error).
- feat: mutating `lexical` commands validate the resulting tree before writing and refuse to write invalid documents (previously they wrote first and warned after).
- fix: mutating requests (create/update/upload/push) are no longer retried after mid-flight network errors or 5xx responses — a flaky connection can no longer create duplicate documents. Reads retry as before; rate-limited (429) and never-sent requests still retry.
- fix: the plugin resolves custom endpoint paths against `routes.api` instead of hardcoding `/api`, and applying the plugin twice no longer registers the schema endpoint twice.
- fix: `find --local --where` rejects unsupported operators (e.g. `not_equals`) with a clear error instead of silently matching the wrong documents, and `equals` now matches exactly instead of by substring.
- fix: manifest keys are always written with `/` separators, making pulled content directories portable between Windows and macOS/Linux.
- fix: `diff` now checks legacy flat `globals/<slug>.json` files instead of silently skipping them.
- fix: `push` prints a warning when a conflict check fails (e.g. server error) instead of silently skipping conflict detection for that document.
- fix: `push`/`status` no longer warn `Could not scan content directory` when a content type was intentionally not pulled (e.g. a collections-only pull leaves no `globals/` directory). A missing root directory is treated as "nothing of that type"; only genuine errors (permissions, etc.) are reported.
- fix: `_jsonschema.json` now emits array types for `hasMany` text and number fields instead of falsely flagging pulled arrays as invalid.
- fix: `join` fields are marked virtual and excluded from JSON schemas, so pulls strip this read-only data instead of round-tripping it into invalid pushes.
- fix: a throwing `access.read` function now logs a warning naming the entity instead of silently dropping it from the schema response.
- fix: `lexical diff` and `lexical link --from` now resolve populated relationship objects (depth>0 pulls) to their document ID instead of rendering `[object Object]`.
- fix: `lexical search`/`lexical link` no longer match text inside autolink nodes, `lexical diff` finds blocks nested in container nodes, and invalid `--tag` values or conflicting node flags are rejected with clear errors.
- fix: corrected the `relationship` lexical node docs — `relationTo`/`value` live on the node itself, not under `fields`.

## 0.3.0

- feat: the plugin entry now exports the schema API for building custom tools (e.g. `listEntities` + `getEntitySchema` + `getBlockSchema` MCP tools) without going through HTTP. `listReadableEntities({ req })` returns the readable collection/global slugs plus localization; `getEntitySchema({ req, type, slug })` returns the same `{ slug, fields, jsonSchema }` the `/schema` endpoint produces for one entity; `getBlockSchema({ req, slugs })` resolves richText block slugs to `{ slug, fields }`.
- feat: schema endpoint now reports the enabled Lexical nodes of each `richText` field under a `lexicalFeatures` key, organized by where each node lives in richtext JSON. Every key is the exact node `type` to emit, so agents know what a field accepts before authoring. Surfaces in `_schema.json`.
- **breaking:** renamed the exported `extractFields` to `toFieldSchemas`

## 0.2.0

- feat: API keys can now be stored outside `profiles.json`. `profile add` gained `--credential-command "<cmd>"`, which resolves the key on demand from an external store (1Password, pass, Vault, …), and `--keychain`, a macOS shortcut that stores the key in the login Keychain and wires up the matching credential command automatically.
- fix: schema endpoint now includes static `defaultValue` per field.
- fix: unnamed `group` fields are now hoisted into the parent schema (same as `row` / `collapsible`) instead of being silently dropped, so their child fields appear in the schema endpoint output.
- fix: `upload` no longer silently skips the cloud-storage (S3) upload when combined with `--select`. Workaround for [payloadcms/payload#16670](https://github.com/payloadcms/payload/issues/16670) — `filename`, `mimeType`, `filesize`, and `sizes` are now always preserved in the request's `select` so the cloud-storage afterChange hook still receives them.

## 0.1.0

Initial public release. The API is subject to change until 1.0.0.
