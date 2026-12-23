# Changelog

## 0.7.0-beta.2

### Fixes

- MCP `find` with a `path` or `select` and `update` no longer fail on MongoDB with "Path collision" when blocks share a field name, such as an array in one and a relationship in another.
- MCP `find` with a `select` no longer returns the blocks of a global, or blocks inside a block, as an empty list on MongoDB. A `select` naming single blocks returns the whole blocks field there.

## 0.7.0-beta.1

### Fixes

- MCP `create` and `update` answer with the status that was saved, not the one asked for, which an app's hooks may change. `updateRichText` answers with it too. A draft saved over a published version adds a `note` that this version is still live, and a bulk update that changes nothing no longer answers with a `status`.
- MCP `update` and `updateRichText` no longer lose content of a global with drafts: publishing one saved an empty latest version, so a later draft and publish through the tools cleared the live fields, array rows included.
- `afterChange` hooks get the whole document from the MCP `create`, `update` and `updateRichText`, as from any other write, instead of only its `id`.

## 0.7.0-beta.0

### Breaking

- **breaking:** `richTextWritePlugin` checks rich text against its field's editor by default, drafts included (see Features). Writes the editor can't open, or that its own validations refuse, are now refused where they used to be stored; pass `validate: false` to only convert.
- **breaking:** `richTextWritePlugin`'s `skip` gets `{ step, req, operation, data, collection, global }` instead of the `beforeOperation` hook's arguments, as it now also decides the check in `beforeValidate`. Read the written data from `data`, not `args.data`.

### Features

- `richTextWritePlugin` checks rich text against its field's editor on every write, drafts included, after converting it: node types, text formats, list types and blocks the editor doesn't enable, and nodes its validations refuse, are refused with their path and locale (`content.en.0 (locale en): heading node failed to validate: …`). Block fields aren't held to their required fields, and nodes the same field already holds unchanged in the same locale are left alone. Restoring a version isn't checked.

### Fixes

- Documents and JSON fields with a non-Lexical tree under `root` are read as stored, instead of as an outline of `0 undefined` lines that drops every other field. Only a root of `type: "root"` counts as stored rich text; writes still take `{ root: { children } }` without it.

## 0.6.0

Changes since 0.5.0. The `0.6.0-beta.*` prereleases are summed up here.

### Breaking

- **breaking:** the `lexical` commands address rich text by one dot path (`layout.1.richText.3.fields.body.0`), through array rows and nested blocks: `read [path]`, `set`, `insert`, `delete`, `search [path]`, `link [path] --text`, `diff [path]`. `list`, `get`, `add`, `replace`, `remove`, `--field`, `--at`, `link --search`/`--label` and the node flags are removed.
- **breaking:** `./lexical` drops `editRichText`, `readRichText`, `getRichTextNode`, `extractRichTextBlocks`, the node builders and the type guards. `searchRichText`, `extractRichTextLinks` and `diffRichText` take a path and return full paths. It adds `readAtPath`, `editAtPath`, `linkRichText`, `richTextPaths` and `toRichText`, and the `LexicalLinkNode` and `RichTextValue` types.
- **breaking:** `--locale` reads without fallback, so writing back no longer stores the default locale's text as a translation. Untranslated required fields now fail on `push`; re-pull older locale files.
- **breaking:** an unknown locale (`--locale`, MCP `locale`) is refused, naming the ones the app has, instead of falling back to the default locale or dropping writes.
- **breaking (since 0.6.0-beta.5):** the MCP `updateRichText` requires `edits` and no longer takes the single `path`, `operation`, `value` and `text`. A client still on the old schema gets an error showing the `edits` shape.
- **breaking:** the CLI takes the URL, API key and auth collection together from one place (shell, profile or `.env`), and commands that talk to the server stop with an error when that place sets only the URL or only the key. It no longer combines, say, a `PAYLOAD_URL` from `.env` with a `PAYLOAD_API_KEY` from the shell.
- **breaking:** the CLI refuses a plain `http://` `PAYLOAD_URL` for a public host, naming the `https://` URL to use. localhost, private IPs and internal host names (`cms`, `*.local`, `*.internal`) still work over http.

### MCP tools (new `./mcp` entry point)

- feat: `createMcpContentTools()` adds seven collection-agnostic tools to `@payloadcms/plugin-mcp`: `listEntities`, `getEntitySchema`, `getBlockSchema`, `find`, `create`, `update` and `updateRichText`. They write drafts by default, read without locale fallback, show rich text as the same outlines as `lexical read`, and edit it by dot path. Hooks: `resolveLocale` (also given the parsed `where` of a `find` or `update`) and `checkId`.
- feat: `updateRichText` takes `edits`, a list of `set`/`insert`/`delete`/`link` edits saved together as one version or not at all, with paths referring to the document as `find` showed it. It answers `{ results, shifted? }`.
- feat: `find` takes a path or a list of paths, answering with their values keyed by path, and `text` to search rich text. A field a locale has no value for reads as `null`, and a path naming a missing field lists the fields that do exist.
- feat: `getEntitySchema` answers a field tree and takes `path`, a dot path or a list of them, to prune it to those fields. The trees spell out conditions (`[when layout.type = grid]`, `[when /a = x]`, `[when a has x]`), `admin.custom.requiredWhen` rules (`[required when …]`), rows shared by all locales, localized named tabs, inline blocks, the fields an app adds to links, and the hidden read-only fields an app maintains.
- feat: `getBlockSchema` suggests the slug meant for an unknown one (`CodeBlock` → `code`, `Did you mean "hero"?`) and otherwise lists the valid slugs and where a field's own are.
- feat: `update` adds a `note` when its `where` matches no document the caller may update, and refuses a `where` without a condition (`{}`, `{"and":[]}`, `{"title":{}}`), which would update every document.
- feat: `create`, `update` and `updateRichText` take rich text as nodes, shorthand included, or `{root: {children}}`, and refuse what Payload would save broken or lose: values that aren't rich text, blocks or nodes the editor doesn't take (also on drafts), links to missing documents, relationship values the field can't store, data that leaves out stored array or blocks rows or a bulk update that writes rows (unless `replaceRows: true`), and publishing over a newer draft in bulk (unless `overwriteDraft: true`). Refusals name the field path and locale.
- feat: `./mcp` exports `renderSchemaTree`, `SCHEMA_TREE_LEGEND`, `jsonResult`, `textResult`, `errorResult(message, details?)`, `parseTarget` and `openTarget` for an app's own tools. `McpTool` annotations accept `openWorldHint`, and the content tools set it to `false`.

### Plugins

- fix: `getEntitySchema`, `getBlockSchema`, the `/schema` endpoint and the MCP schema tools leave out fields with `hidden: true`, which Payload never returns, instead of listing their names.
- feat: `preserveSharedRowsPlugin()` in `./plugin` refuses updates that would silently drop other locales' translations of array and blocks rows, also in nested blocks and globals. It hooks only collections and globals with such a field, runs after the app's other plugins, and respects the caller's read access.
- feat: `richTextWritePlugin()` in `./plugin` stores every rich-text write as full Lexical, shorthand included, and refuses a value that isn't rich text, naming its path.
- feat: the schema carries `FieldSchema.requiredWhen` and `FieldSchema.sharedRows`.
- fix: `preserveSharedRowsPlugin` leaves a write the caller may not update to Payload's 403 instead of reading the stored documents first, and a bulk update reads only the documents the caller may update.

### CLI and `./lexical`

- fix: the CLI prints control characters from CMS content and error messages as `\u001b`-style escapes, so an escape sequence in a title or rich text can't clear the screen, retitle the window or write the clipboard.
- fix: ids and slugs are encoded in request URLs, so an id like `../users/1` or `1?depth=10` stays an id of the collection it was given for instead of reaching another endpoint or adding query parameters. `.` and `..` are refused. `update --where` takes the same where syntax as `find` and `delete` (nested `and`/`or` included) and now applies `--locale`, `--draft` and the other update options.
- fix: `pull`, `push`, `status` and `diff` refuse a `.manifest.json` that lists a path outside the content directory, instead of reading or deleting files there.
- feat: outlines (CLI `lexical read`, `readAtPath`, MCP `find`) show link text in brackets and bold and italic text as `**…**` and `*…*`, up to 120 characters of a node's text.
- feat: `insert` takes a list of nodes, inserting them in order at one index.
- feat: `lexical search`/`link` accept a path to a node or text node inside rich text and stay within it. `link` keeps the formatting of the text it links and answers with the node's outline line.
- fix: `set` refuses shorthand that would drop links, formatting or inline nodes, pointing to the text node's `text` instead.
- fix: rich-text shorthand refuses `items` on nodes other than `ul`/`ol`, keeps `children` and `start` on lists, takes `text` on nested elements like `listitem`, and numbers list items so the list publishes.
- fix: after `pull --draft`, `diff` and `push` compare against the latest draft, so an unpublished draft no longer shows a false conflict, and `push --dry-run` reports the conflicts a real push would hit.
- fix: pushing one locale of a document no longer makes its other locale files look changed remotely, unless the push changed a field the locales share, and edits to several locales of one document push in one run.
- fix: `discover` names the right package for the plugin import.
- fix: require zod 4.6.7 or later, which fixes a memory exhaustion advisory.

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
