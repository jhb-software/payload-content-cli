# Roadmap

High-level ideas and open questions. Concrete work lives in `plans/`.

## Done

- Pull collections and globals to JSON files with virtual field stripping
- Push with conflict detection (manifest-based)
- Status (offline) and diff (online) commands
- CRUD commands: find, create, update, delete, count, versions, restore, duplicate, upload, request
- Lexical editing commands: read, set, insert, delete, link, search, diff
- Per-locale file model (`{id}_en.json`, `{id}_de.json`)
- Draft support on pull and push
- Dot-path addressing for lexical commands, through blocks into nested rich text
- Payload plugin for schema endpoint
- Stdin support for lexical piping (`--json -`)
- `--where` filtering on pull and CRUD commands
- `me` command for auth verification
- `skill` command for agent skill installation
- Grouped `--help` output
- Profiles for switching between CMS instances (`--profile`, `PAYLOAD_PROFILE`)
- Batch upload (`upload --dir` / `--glob` with concurrency and `--dry-run`)
- Shared MCP content tools (`./mcp`: `createMcpContentTools()`)
- Plugins that keep shared rows' translations (`preserveSharedRowsPlugin`) and store rich text as Lexical (`richTextWritePlugin`)

## Ideas / Open questions

- Rename the package — it has grown beyond a CLI (`./lexical`, `./plugin`, `./mcp`) into a content interface for agents. A rename costs the npm name, links and installs; decide before 1.0.
- Programmatic library entry point — expose `pull`/`push`/`status`/`diff`/`PayloadClient` via the package root for scripts and CI. The internals are already library-shaped (functions throw `CliError` instead of exiting, `push` returns a result summary), so this is mostly deciding on and committing to a public API surface.
- Human approval before push — commit/push model, push queue, or CMS-side review?
- Watch mode
- Versions/drafts in sync workflow — pull version history to files, diff between versions
- Multi-tenant support — base filters for tenant-scoped operations within a single instance (distinct from profiles, which switch between instances)
- Expose local content validation to agents — JSON Schema is consumed by IDEs today; agents can use `mcp__ide__getDiagnostics` when an IDE is attached. A push-side ajv check would cover headless runs, but means a second validator that drifts from Payload's own; clearer push errors may be enough.
- Scaffold a new document from the schema (`create <collection>` with required fields stubbed), so agents don't need an existing document as a template.
- A CLI `schema <collection>` command that prints the field tree without a pull, like the MCP `getEntitySchema`.
- Keep collections away from the MCP tools: an admin MCP user sees `users`, `oauth-tokens` and API-key collections in every tool. An include/exclude option on `createMcpContentTools()`; add when a second app asks for it.
- MCP reference check misses a plain id in a block's upload or relationship field; it only sees `{relationTo, value}` pairs.
