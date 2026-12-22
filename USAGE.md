# Usage

## Setup

### Install

```bash
pnpm add -D @jhb.software/payload-content-cli
```

### Add the plugin (optional)

The plugin exposes `/api/content-cli/schema` for field metadata (`_schema.json` files, virtual field stripping, localization config). The CLI works without it — collection/global discovery uses Payload's built-in `/api/access` endpoint.

The schema response is access-aware: each collection and global is included only if the requester passes its `access.read` (matching `/api/access` semantics). Custom endpoints attached to a collection or global are filtered the same way.

```ts
// payload.config.ts
import { contentCliPlugin } from "@jhb.software/payload-content-cli/plugin";

export default buildConfig({
  plugins: [contentCliPlugin()],
});
```

To hide collections from the CLI, use Payload's access control instead of plugin options.

### Build custom tools with the schema API

The same field extraction the `/schema` endpoint uses is exported for building your own tools — for example a trio of `listEntities` + `getEntitySchema` + `getBlockSchema` MCP tools. Each takes a Payload `req` (carrying `req.payload` and the authenticated user) and runs in-process, so no HTTP round-trip.

`listReadableEntities` is the discovery half — it returns the collection and global slugs the request may read, plus localization:

```ts
import { listReadableEntities, getEntitySchema } from "@jhb.software/payload-content-cli/plugin";

// inside a Payload endpoint / MCP tool handler that has a `req`
const { collections, globals, localization } = await listReadableEntities({
  req,
});
// → { collections: ["posts", "pages"], globals: ["settings"],
//     localization: { locales: ["en", "de"], defaultLocale: "en" } }
```

`getEntitySchema` is the describe half — it resolves one collection or global to `{ slug, fields }`:

```ts
const { slug, fields } = await getEntitySchema({
  req,
  type: "collection", // or "global"
  slug: "pages",
});
// fields → [{ name: "layout", type: "blocks", blockSlugs: ["hero", "cta"] }, ...]
```

Block fields come back as slugs, not definitions, so an entity schema stays small enough to hand to an agent: it sees which blocks a field accepts and asks for the ones it needs. `getBlockSchema` resolves those slugs — and the ones a richText field lists under `lexicalFeatures.blockNodes.block.slugs` — to `{ slug, fields }`:

```ts
import { getBlockSchema } from "@jhb.software/payload-content-cli/plugin";

const blocks = await getBlockSchema({ req, slugs: ["hero"] });
// → [{ slug: "hero", fields: [...] }]
// A block nested inside "hero" is itself referenced by slug, so detail
// unfolds one call at a time.
```

Pass `blocks: "inline"` to either helper for the self-contained shape instead — every block's fields embedded, and for `getEntitySchema` a `jsonSchema` (the draft-07 validation document) alongside. That's what the `/schema` endpoint serves, since the CLI resolves blocks offline. In the default reference mode `getEntitySchema` omits `jsonSchema`, because that document inlines every block and would undo the saving; call `entityToJsonSchema` yourself if you want one.

```ts
const { fields, jsonSchema } = await getEntitySchema({
  req,
  type: "collection",
  slug: "pages",
  blocks: "inline",
});
```

- **Consistent and access-aware.** `listReadableEntities` and `getEntitySchema` evaluate the entity's `access.read` against `req` with the same lenient rule the endpoint uses (a `read` returning a `Where` clause still counts as readable), so everything `listReadableEntities` returns is resolvable by `getEntitySchema`. `getEntitySchema` **throws** on denied access; `listReadableEntities` simply omits what you can't read. `getBlockSchema` has no read check — blocks are config fragments, not access-controlled entities. Field-level `access` isn't evaluated: a field the user may not read or update is still listed, while Payload leaves it out of reads and ignores it on writes. Fields with `hidden: true` are left out, since Payload never returns them. Any block the config can reach resolves, whether it's defined on `config.blocks`, inline on a field, or in a lexical `BlocksFeature`; defining blocks globally on `config.blocks` is still the better default (Payload v4 drops inline blocks, and shared definitions are more performant).
- **Explicit type.** Collections and globals live in separate namespaces and a slug may exist in both, so `getEntitySchema` takes a `type` rather than guessing.
- **Bare slugs, no policy baked in.** `listReadableEntities` returns plain slugs filtered by access alone — apply your own addressing convention (e.g. a `globals/<slug>` prefix) or "internal collection" exclusions in your own handler.

The lower-level pure transforms — `toFieldSchemas` (config → agent-friendly `FieldSchema[]`, taking the same `{ blocks }` projection option), `extractLexicalSummary` (a single richText field config → its `LexicalFeatureSummary`, for consumers with their own field walker) and `entityToJsonSchema` (→ draft-07 validation doc) — are exported too, along with the `FieldSchema`, `JsonSchema`, and `LexicalFeatureSummary` types.

Each `FieldSchema` carries `system: true` for fields Payload injects rather than the author declaring them (`createdAt`, `updatedAt`, `_status`, `blockName`, and generated array/block row `id`s — but not a collection's custom ID field), `hasCondition: true` when the field is gated by an `admin.condition` — its own or one on a row, collapsible, unnamed group or tab it sits in — `filterOptions` when a static filter constrains which related documents may be assigned, and `sharedRows: true` on an array or blocks field whose rows hold localized fields while neither it nor a field around it is localized. `system` marks bookkeeping, not a write ban: `_status` is the publish control and `createdAt` is accepted on create.

A condition is a function, so the schema can't show the rule on its own. To publish it, declare the rule as data beside the function in `admin.custom.condition`, in any shape your agents understand (an object or a plain sentence). The field's `conditions` then lists every rule that gates it, outermost first; all must hold. It is omitted when any gating condition declares no rule, so a partial list never reads as the whole rule:

```ts
{
  name: "icon",
  type: "text",
  admin: {
    condition: (_, siblingData) => siblingData?.style === "secondary",
    custom: { condition: { field: "style", equals: "secondary" } },
  },
}
// → { name: "icon", type: "text", hasCondition: true, conditions: [{ field: "style", equals: "secondary" }] }
```

The MCP schema tools spell out rules in this vocabulary, which costs an agent about half the characters of the JSON. A sentence is shown as written, any other shape as JSON:

| Rule                                             | In the tree                    |
| ------------------------------------------------ | ------------------------------ |
| `{ field: "a", equals: "x" }`                    | `[when a = x]`                 |
| `{ field: "a", equals: ["x", "y"] }`             | `[when a in (x \| y)]`         |
| `{ field: "a", notEquals: "x" }`                 | `[when a ≠ x]`                 |
| `{ field: "a", isSet: true }`                    | `[when a is set]`              |
| `{ field: "a", isSet: false }`                   | `[when a is not set]`          |
| `{ field: "a", scope: "block", equals: "x" }`    | `[when ^a = x]`                |
| `{ field: "a", scope: "document", equals: "x" }` | `[when /a = x]`                |
| `{ field: "a", includes: "x" }`                  | `[when a has x]`               |
| `{ field: "a", includes: ["x", "y"] }`           | `[when a has any of (x \| y)]` |
| `{ all: [rule, rule] }`                          | `[when rule, rule]`            |
| `{ any: [rule, rule] }`                          | `[when (rule or rule)]`        |
| `{ hidden: true }`                               | `[when never]`                 |

`a.b` reads into a sibling group, `^a` the enclosing block's field, `/a` the document's top-level field. `includes` holds when the field is a list (a `hasMany` select, say) holding any of the values; through an array, `a.b has x` holds when some row's `b` has `x`. Text that isn't a plain word is quoted (`[when a = "1"]`), so it can't read as a number or as more clauses.

A field required only under some condition is enforced by a `validate` function, which the schema can't read either. Declare its rule beside that function in `admin.custom.requiredWhen`, in the same shapes. The field's `requiredWhen` then carries it, and the MCP schema tools mark it `[required when a = x]`.

### Edit richtext from your own code

> Experimental: may change in any minor release.

The Lexical toolkit behind the `lexical` commands is exported separately, for tools that fetch and save documents themselves — an MCP tool, a migration script, a seed. It is pure: no filesystem, no network, no Payload import.

One dot path addresses anything in a document's rich text: it starts at a richtext field (`content`, `layout.1.richText`), a number after a richtext value indexes its top-level nodes (`content.3`), and from there it follows the node's JSON — including into rich text nested in a block (`content.3.fields.body.0`). The same paths work in the CLI and the `updateRichText` MCP tool.

```ts
import { editAtPath, readAtPath } from "@jhb.software/payload-content-cli/lexical";

const doc = await payload.findByID({ collection: "posts", id, depth: 0, req });

readAtPath(doc, "content");
// → ["content.0 p: Intro", "content.1 block alert: See [safety]", "content.2 ul (2 items): a; b"]

readAtPath(doc, "content.0");
// → { type: "paragraph", version: 1, children: [{ type: "text", version: 1, text: "Intro" }] }

const { doc: changed } = editAtPath(
  doc,
  "content.1.fields.body.0.children.1.fields.doc.value",
  "set",
  newPageId,
);

await payload.update({ collection: "posts", id, data: { content: changed.content }, req });
```

`readAtPath(doc, path)` works on any path, `""` for the whole document: rich text becomes an outline, one line per node, each starting with its path; a node becomes its JSON without Lexical's default properties; anything else is returned as it is, with the rich text inside it outlined.

`editAtPath(doc, path, operation, value?)` changes rich text:

- **`set`**: replace the value. Nodes may be given as read (defaults and unchanged outlines are restored), in full, or as shorthand: `{type: "p", text}`, `{type: "h2", text}`, `{type: "ul", items}`, `{type: "hr"}`, `{type: "block", fields}`, `{type: "upload", value}`, `{type: "text", text}`, and `text` in place of `children` on a paragraph, heading, quote, list item or link at any depth (`{type: "ol", children: [{type: "listitem", text}]}`). Lists get their `tag` and item numbers filled in. Shorthand is plain text, so it is refused over links, formatting or inline nodes; to change words, set a text node's `text`. Returns the node's new outline line.
- **`insert`** a node, or a list of nodes, before the index the path ends in (the node count appends), **`delete`** the node at the path. Both return the node's outline line. A path into a node's children inserts inline, e.g. `{type: "text", text}` at `content.3.children.1`.

An outline only stands in for the rich text it was read from: an unchanged one is restored, an edited one is refused. To copy a block, or put one where a different node was, give its nested rich text as `{root: {children: [...]}}`, nodes as read or as shorthand. A copied block gets a new id.

The input document is never modified; a change returns a changed copy as `doc`, validated first. Failures throw `LexicalError` with a `code` — `PATH_NOT_FOUND` (naming the valid range or keys), `UNSUPPORTED_AT_PATH`, `INVALID_NODE`, `INVALID_TREE`, `TEXT_NOT_FOUND` — all meaning the input was wrong, so a tool can relay the message instead of reporting a fault.

Alongside them, each covering every rich text at or below a path (`""` for the whole document, a node such as `content.2` for just that node, or a text node such as `content.2.children.1`) and naming full dot paths in their results:

- `richTextPaths(doc, { nested? })` — every rich-text value's path, fields in array rows included.
- `searchRichText(doc, path, text)` — matches, those inside a link marked `linked`.
- `linkRichText(doc, path, text, { relationTo, value, newTab? })` — wrap the first unlinked match in an internal link; returns a changed copy, the link's path and its node's outline line.
- `extractRichTextLinks(doc, path)` — internal links and their targets.
- `diffRichText(source, target, path)` — links and blocks only one locale variant has.

`toRichText(value, path)` converts one rich-text value as `richTextWritePlugin` does, for rich text the plugin can't reach, such as inside a JSON field. Rich text nested in a block must be `{root: {children}}` there.

For walking rich text yourself, the module exports its node types: `LexicalRoot`, `LexicalNode`, `LexicalElementNode`, `LexicalTextNode`, `LexicalLinkNode` (`link`/`autolink`, with `fields.linkType`, `url` and `doc`), and `RichTextValue`, what a rich-text field stores (`{ root }`).

Fetching and saving stay yours, and with them the decisions the CLI can't make for you: access control (`overrideAccess: false`), which locale, and whether the write is a draft.

### Add the MCP content tools

> Experimental: may change in any minor release.

For a Payload app running [`@payloadcms/plugin-mcp`](https://payloadcms.com/docs/plugins/mcp), `/mcp` ships a small, collection-agnostic set of content tools, in place of the plugin's one-tool-per-collection-and-operation set:

```ts
import { createMcpContentTools } from "@jhb.software/payload-content-cli/mcp";

mcpPlugin({
  collections: {}, // the content tools cover every collection and global
  mcp: { tools: [...createMcpContentTools(), ...yourOwnTools] },
});
```

Every tool runs with the request's user and Payload's access control. Collections are addressed by slug, globals as `"globals/<slug>"`.

| Tool              | What it does                                                                          |
| ----------------- | ------------------------------------------------------------------------------------- |
| `listEntities`    | The readable collections and globals, and the locales.                                |
| `getEntitySchema` | One entity's fields as a compact tree, one line per field, or only the part at `path`. Blocks are listed by slug. |
| `getBlockSchema`  | The fields of blocks by slug, in the same tree format.                                |
| `find`            | One document by id, a page of a collection filtered by `where`, or a global; rich text as outlines, one value by `path`, or matches of `text`. |
| `create`          | A document in a collection, as a draft by default. Answers with its id and status.    |
| `update`          | Some fields of a document by id, of every document a `where` matches, or of a global. |
| `updateRichText`  | Edit rich text in place by path, or link text to a document (below).                  |

The schema tools answer in a tree rather than JSON, which costs an agent about half the tokens; the legend rides in the tool description, so it is paid once per session:

```
pages (collection)
  title*: text (localized)
  theme: select (light | dark) = "light"
  accent: text [when theme = dark]
  author: relationship → authors
  layout[]: blocks (hero | cta) (rows shared by all locales)
  body: richText
    ✎ block nodes: paragraph, heading (h2, h3), block (alert)
```

Payload's bookkeeping (`id`, timestamps, `_status`) is left out. Fields your app maintains itself, marked both hidden and read-only, are left out of the tree too, but named on a closing `read-only:` line, since `find` returns them. Fields you add to the link feature are listed under the `✎ inline nodes: link` line. Arrays and blocks marked `(rows shared by all locales)` have localized fields in rows every locale shares (the field itself, and every field around it, isn't localized): a write keeps each row's id, so the other locales keep their translations. Block trees don't mark them, since a block may sit inside a localized field.

With `path` (a dot path or a list of them, such as `"meta"` or `["meta", "seo.keywords"]`), `getEntitySchema` answers the same tree pruned to those fields: the lines on the way down stay, since what they carry (localized, a condition) applies below them, and the `read-only:` line names only fields under the paths. A path stops at a blocks field, whose block fields `getBlockSchema` reads. A path the entity doesn't have is refused, naming the fields there are.

For your own schema endpoint or CLI, `renderSchemaTree(slug, kind, fields)` renders the same tree from the `fields` of `getEntitySchema` or `getBlockSchema` (kind `"collection"`, `"global"` or `"block"`), and `SCHEMA_TREE_LEGEND` explains its markers, except those that explain themselves. A blocks field shows its slugs either way, also when its blocks were inlined.

`find` reads the latest draft unless `draft: false`, so an agent sees its own unpublished edits. It returns what a locale stores, without fallback, so an untranslated field reads as empty rather than as another language. Rich text comes back as an outline, one line per node starting with its path (`"content.1 block alert: See [safety]"`), the same outline `lexical read` prints: link text in brackets, bold as `**…**`, italic as `*…*`, up to 120 characters. For one document, `path` reads a single value (a list of paths reads several, keyed by path), a node as JSON without Lexical's defaults, and `text` lists where the text occurs in its rich text, marking matches already inside a link. `where` and `select` may be objects or JSON strings (some MCP clients send nested objects as strings), `limit` is capped at 100, and `depth` defaults to 0.

Writes go to the draft unless `draft: false`, which publishes (the tools set `_status` explicitly, since Payload's `draft: false` alone never publishes). Publishing one document or a global publishes its latest draft together with the changes, as the admin panel's Publish does. A bulk publish by `where` starts from the live documents instead, so it is refused when a matched document has newer draft changes, unless `overwriteDraft: true`. `data` may be an object or a JSON string; `locale: "all"` is refused for writes. Rich text is written as a list of nodes, as read or as shorthand (`[{"type":"p","text":"…"}]`), or as `{root: {children}}`; other values are refused, as are nodes its editor doesn't take (a node type, heading size or list type it lacks, a block it doesn't allow), named by path, and links to documents that don't exist. A refused publish names the field paths it lacks and the locale: `Not published in de: title is required.` Rich text sent back as the outline `find` showed is kept as stored; an edited outline is refused with a pointer to edit its nodes instead. An array or blocks field in `data` is its complete list of rows, so `update` refuses data that leaves out stored rows (Payload would delete them) and bulk updates that write rows. `replaceRows: true` allows both, and the replacement [`preserveSharedRowsPlugin`](#keep-translations-of-shared-rows) refuses. A stored row sent with only its id keeps its stored fields, at any depth, and may leave out its `blockType`; to change a nested row, send each enclosing row as its id plus the field that holds the change. Answers are lean: `{ id, status }`, or `{ ids, status }` for a bulk update. `status` is there only with drafts, and says what the write left behind, after your hooks: `published` when it is live, `draft` when not. A draft update answers `draft` even when a hook sets `_status: "published"`, as Payload leaves the live document alone. A `note` says when the published version is still live after a draft update (or that you may not read whether it is) and which documents a hook kept a bulk publish from publishing, naming the ids for a bulk update, or when `where` matches no document you may update (for a bulk publish, no published one). A `where` without a condition (`{}`, `{"and":[]}`, `{"title":{}}`) is refused rather than updating every document; pass `{"id":{"exists":true}}` to mean all of them.

To keep answers lean, `create`, `update` and `updateRichText` select only `_status` when they write (nothing on collections without drafts). Payload applies `select` before `afterChange` runs, so those hooks, your own and plugins' (search sync, cache revalidation), receive a `doc` with only its `id` and `_status`. A hook that reads other fields from `doc` should get them from `data` or `previousDoc` instead, or the collection should list them in [`forceSelect`](https://payloadcms.com/docs/queries/select#forceselect).

#### Edit rich text by path

`updateRichText` packages [`editAtPath`](#edit-richtext-from-your-own-code) and `linkRichText` as a tool, on the paths `find` shows. It takes `collection`, `id`, `edits`, `locale`, `draft` and `overwriteDraft`. Each edit in `edits` has a `path`, an `operation` (`set`, `insert`, `delete`, `link`), and a `value` and `text` (for `link`) where the operation needs them. `link` wraps the first unlinked match of `text` at or below `path` in an internal link to `value` (`{ relationTo, value }`) and answers with the link's path and its node's outline line.

```json
{
  "collection": "pages",
  "id": "123",
  "edits": [
    { "path": "content.1.children.0.text", "operation": "set", "value": "New wording." },
    { "path": "content.3", "operation": "link", "text": "Serengeti", "value": { "relationTo": "pages", "value": "456" } },
    { "path": "content.4", "operation": "delete" },
    { "path": "content.6", "operation": "insert", "value": { "type": "p", "text": "Book early." } }
  ]
}
```

A call saves once, so it adds one version however many edits it holds, across any number of fields. If an edit fails, nothing is saved. The error names the edit, or for a block or link target that fails the final check, the value. Every path refers to the document as `find` showed it, so `content.6` above still means the node that was `content.6` before `content.4` was deleted. The answer is `{ results, shifted?, status?, note? }`: one result per edit, in the order sent, `shifted: true` when indexes may have moved (any link counts), and `status` and `note` as for `update`. Paths in results are as read, not where nodes ended up, and a link's `outline` shows its node at that point in the batch, so read again after `shifted` before further edits.

Edits that can't both hold are refused: a `set` or `delete` of a node along with an edit inside it, two inserts at one index (send one with a list of nodes), two links at one text node (use the node holding it), and a link whose search covers another edit, another link at a different depth included (narrow it to a node the other edit doesn't touch). An insert and a `set` or `delete` at one index work: the insert goes before the node that was there. Links in one node run in the order sent, so repeated text is linked in that order.

Edits go to the draft by default. `draft: false` publishes, and is refused when it would discard newer draft changes unless `overwriteDraft: true`. Since draft writes skip Payload's validation, the blocks and the link or upload targets an edit adds are checked first: each block must be one its rich-text field allows, also when an edit keeps a block's id but changes its type. A locale is read without fallback; rich text nobody has written yet in it, at any depth (an array row, a block), is started empty, so `insert` at `content.0` or `sections.0.body.0` begins it.

#### Options

Two options cover what differs between apps, and every tool that takes a locale or an id uses them. Both may be async:

```ts
createMcpContentTools({
  // The locale to read and write, e.g. a tenant's primary locale when the agent passes none.
  // A find or update by `where` passes the parsed filter instead of an id.
  // Throw to refuse one, e.g. a locale a tenant doesn't serve; the agent gets the message.
  resolveLocale: (req, { collection, id, where, locale }) => locale ?? primaryLocaleOf(req),
  // Refuse an id before it is looked up, by returning the message to show.
  checkId: (req, { collection, id }) =>
    isSlug(id) ? "Pass the document id, not its slug." : undefined,
});
```

`checkId` runs only when a tool is given an id. `create` and a `find` or `update` by `where` don't call it, so use it to steer an agent, not to keep documents from it: restrict documents with the collection's `access`, which every tool applies.

An unknown collection, global or locale is answered with the ones the agent may use. To drop or replace one tool, filter the list by `name`. Tool names are stable, since `@payloadcms/plugin-mcp` keys its per-key access flags on them. Tools carry MCP `annotations` (`readOnlyHint`, `title`), so clients can run the read tools without asking for confirmation. `@payloadcms/plugin-mcp` forwards them from v4 on. On 3.x, patch it (`pnpm patch @payloadcms/plugin-mcp`) to pass them on in the custom-tool registration in `dist/mcp/getMcpHandler.js`:

```diff
 registerTool(isToolEnabled, tool.name, () => server.registerTool(tool.name, {
     description: tool.description,
-    inputSchema: tool.parameters
+    inputSchema: tool.parameters,
+    ...tool.annotations && { annotations: tool.annotations }
 }, payloadToolHandler(tool.handler)), payload, useVerboseLogs);
```

Your own tools can answer and address entities the same way. `/mcp` exports `jsonResult`, `textResult` and `errorResult(message, details?)` (the `{ error }` shape the content tools use, plus `details` when given), `parseTarget(collection)`, which turns `"globals/<slug>"` into `{ kind: "global", slug }`, and `openTarget(req, options, collection, id?)`, which also answers an unknown slug with the valid ones and runs `checkId`:

```ts
import { errorResult, jsonResult, openTarget, type McpTool } from "@jhb.software/payload-content-cli/mcp";
import { z } from "zod/v3";

const healthTool: McpTool = {
  name: "health",
  description: "Health report of a collection or global.",
  parameters: { collection: z.string() },
  handler: async (args, req) => {
    try {
      const { target } = await openTarget(req, {}, String(args.collection));
      return jsonResult(await reportFor(req, target));
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  },
};
```

### Store rich text as Lexical on every write

Payload saves a draft without validating it, so rich text written in any shape but full Lexical is stored as sent, and the editor can't open it. `richTextWritePlugin` converts every rich-text value a create or update writes, as the MCP tools do, and checks it against the field's editor:

```ts
import { richTextWritePlugin } from "@jhb.software/payload-content-cli/plugin";

export default buildConfig({ plugins: [richTextWritePlugin()] });
```

- Rich text may be written as a list of nodes or `{root: {children}}`, nodes as read or as shorthand (`{type: "p", text}`, `{type: "h2", text}`, `{type: "ul", items}`, …), at any depth, inside Lexical blocks and in every locale of a `locale: "all"` write.
- A complete tree, as the admin panel sends it, is stored as sent. A value that isn't rich text is refused with its path (`sections.0.body`, `summary.de`, `content.2`).
- It runs in `beforeOperation`, before your own hooks and Payload's access checks, on every collection and global, including those other plugins add. Stored values sent back unchanged are checked too.
- `skip` leaves a write as sent and unchecked, e.g. one copying stored documents or moving them to the trash: `richTextWritePlugin({ skip: ({ req, data }) => req.context?.copying === true || "deletedAt" in data })`. It is asked once per step with `{ step, req, operation, data, collection, global }`, where `step` is `"convert"` or `"validate"`, so it should answer the same for both.

#### Check rich text against the editor

Converting rich text doesn't make it valid: a draft can still hold a heading size or node type its editor lacks. Payload stores it, refuses it only at publish, and a node type the editor doesn't register isn't refused even then, but crashes the admin (`parseEditorState: type "…" not found`). So the plugin checks every write against the field's editor, drafts included. `validate: false` turns the check off and only converts:

```ts
export default buildConfig({ plugins: [richTextWritePlugin({ validate: false })] });
```

- It runs in `beforeValidate`, which Payload runs on drafts too, as the last hook there, so after the conversion and after your own `beforeValidate` hooks.
- A node type the editor doesn't register is refused: `content.0: node type "nonsense" is not enabled in this rich text field.` So are a text format or list type its features don't enable (`text format code is not enabled …`, `list type "number" is not enabled …`) and a block or inline block it doesn't enable (`block "other" is not enabled …`). Every other node runs the editor's own node validations, as a publish does: `content.0: heading node failed to validate: Heading tag must be one of h2, h3, …`.
- The fields of blocks, inline blocks, links and uploads aren't validated, which would hold a draft to their required fields. The rich text in them is checked against its own editor.
- In a `locale: "all"` write each locale is checked. The message names the node by its path in the data, with the locale where the data has it, and names the locale again: `content.en.0 (locale en): …`, `sections.0.body.de.0 (locale de): …`, `aside.de.refs.0.body.0 (locale de): …` for a localized group. The error's `path` is the field without the locale (`aside.refs.0.body`), as Payload reports field errors and the admin matches them to fields; the admin writes one locale at a time, so its paths never hold one.
- Stored content stays editable: a node the same field already holds unchanged in the same locale is skipped with all it contains, whatever the order of its keys or the row it is in, also a block the field no longer enables. Relationships read populated (a link's `doc` at depth 2) count as unchanged. The same node new in another field or locale, or moved into a block whose editor differs, is checked. Restoring a version isn't checked.
- The write is refused with one `ValidationError`, with an entry for each rich-text value naming its first problem.
- Fields with an editor other than Lexical are left alone.

The CLI sends shorthand as is, so it needs the plugin on the server.

### Keep translations of shared rows

A non-localized array or blocks field holds one set of rows for every locale, and the localized values inside belong to each row's id. Payload treats a row sent without its id as a new row, so an API client or agent that reads a document in one locale and writes the rows back without ids replaces them, and the other locales' translations of them are gone. The edited locale looks right, so nobody notices until later. `preserveSharedRowsPlugin` from `/plugin` refuses such a write and names the ids to send back:

```ts
import { preserveSharedRowsPlugin } from "@jhb.software/payload-content-cli/plugin";

export default buildConfig({
  plugins: [preserveSharedRowsPlugin()], // or ({ collections: ["pages"], globals: ["nav"] })
});
```

By default it guards every collection and global that has a shared field, including those other plugins add, since it runs after them (it sets Payload's plugin `order`). Collections and globals without one get no hook and pay nothing. A bulk update by `where` checks every matching document, and the plugin is inert without localization. It reads the stored rows with the write's own access, so a caller who can't read a document learns nothing about its rows from a refusal. A caller who may not update gets Payload's own 403 before the guard reads anything, and a bulk update reads only the documents the caller may update. A write that sends rows to a shared field is refused with Payload's own 403 or 404 when that read is denied, even if the caller may update, so a caller who can update but not read can't write shared fields through REST, GraphQL, the MCP `update` tool or a Local API call with `overrideAccess: false`. Their other writes are unaffected. The guard only sees what the caller can read, so a bulk update reaching documents outside their read access, or a shared field hidden from them by field-level `read` access, isn't checked. For callers who can read the document, writes that keep at least one row's id, localized arrays, arrays without localized fields, and the admin panel (which sends an id with every row) pass. To replace the rows on purpose, set `context: { [ALLOW_SHARED_ROW_REPLACEMENT]: true }` on the operation; the MCP `update` tool does so with `replaceRows: true`. The refusal is a `ValidationError` whose message says the same for every transport; `isSharedRowRefusal(error)` recognises it, for adding transport-specific advice.

### Enable API key auth

The CLI authenticates via Payload's API key feature. We recommend creating a dedicated `api-keys` collection rather than adding API keys to your `users` collection — this keeps machine credentials separate from user accounts. Example:

```ts
// collections/ApiKeys.ts
import type { CollectionConfig } from "payload";

export const ApiKeys: CollectionConfig = {
  slug: "api-keys",
  auth: { useAPIKey: true, disableLocalStrategy: true },
  admin: { useAsTitle: "name" },
  access: {
    create: isAdmin,
    read: isSelfOrAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  fields: [{ name: "name", type: "text", required: true }],
};
```

Key points:

- `disableLocalStrategy: true` — API key entries can't log into the admin panel
- `isSelfOrAdmin` on `read` — the API key can read its own document (needed for `/api/api-keys/me`), admins can manage all keys
- `isAdmin` on everything else — only admins create, update, or delete keys

Create an API key in the admin panel under **API Keys → Create New**.

### Environment variables

Create a `.env` in the directory where you'll run the CLI:

```bash
PAYLOAD_URL=http://localhost:3000
PAYLOAD_API_KEY=your-api-key-here
PAYLOAD_AUTH_COLLECTION=api-keys  # default
PAYLOAD_OUTPUT_DIR=content        # default: directory for pulled content
```

`PAYLOAD_URL` must use `https://`, except for localhost, private IPs (`10.x`, `172.16–31.x`, `192.168.x`, `100.64–127.x`, `169.254.x`, IPv6 `fc`/`fd`/`fe80`) and internal host names (no dot, `*.localhost`, or ending in `.local`, `.internal`, `.lan`, `.home.arpa`), so the API key isn't sent unencrypted across the internet.

Or point `.env` at a saved profile instead of the URL and key: `PAYLOAD_PROFILE=my-profile`. A selected profile replaces the whole `.env` connection, so don't set both.

### Verify and discover

```bash
payload-content me          # confirm auth works
payload-content discover    # list collections, globals, and custom endpoints
```

`me` confirms authentication. `discover` lists available collection and global slugs. If the content-cli plugin is installed, it also lists custom endpoints registered by plugins (with descriptions and schemas).

---

## CRUD commands

No local files or plugin needed. Work directly against the Payload REST API.

### find — search documents or globals

```bash
payload-content find posts                                                # list all
payload-content find posts <id>                                           # get by ID
payload-content find posts --where '{"status":{"equals":"published"}}'    # filter
payload-content find posts --limit 10 --sort -createdAt                   # paginate and sort
payload-content find posts --select '{"title":true,"slug":true}'          # include specific fields
payload-content find posts --select '{"content":false,"richText":false}'  # exclude fields
payload-content find posts --locale de --draft                            # locale + drafts
payload-content find globals/site-settings                                # get a global
payload-content find globals/site-settings --select '{"siteName":true}'   # global with select
payload-content find posts --local                                        # search pulled files (offline)
payload-content find posts --local --where '{"slug":{"equals":"hello"}}' --select '{"title":true,"slug":true}'
```

Flags: `--where`, `--select`, `--limit`, `--page`, `--sort`, `--depth`, `--locale`, `--fallback-locale`, `--draft`, `--trash`, `--joins`, `--populate`, `--pagination` / `--no-pagination`, `--local`, `--json` (with `--local`).

With `--locale`, every command reads what that locale stores, without fallback, so an untranslated field is empty rather than the default locale's text, and the result can be written back as is. `--fallback-locale <code>` shows that locale's value instead. `pull --locale` reads the same way, so a locale file lacks the required fields nobody has translated yet: `push` then fails on them until they are filled in, or saves with `--draft`.

In `--local` mode only `--where` and `--select` are applied; other flags are ignored because the search runs against pulled JSON files, not the API. Local `--where` supports only the `equals` (exact match), `like`, and `contains` (case-insensitive substring) operators — any other operator is rejected with an error. Drop `--local` for full operator support.

### create — create a document

```bash
payload-content create posts --file draft.json
payload-content create posts --file draft.json --draft
payload-content create posts --data '{"title":"New Post","slug":"new-post"}'
payload-content create posts --data '{"title":"Draft"}' --locale de
```

Use `--file` to read data from a JSON file, `--data` for small inline JSON. Prefer `--file` when constructing data programmatically — write a JSON file, then pass it.

Flags: `--file`, `--data`, `--locale`, `--fallback-locale`, `--depth`, `--select`, `--populate`, `--draft`, `--autosave`, `--publish-specific-locale`, `--publish-all-locales`.

### update — update a document or global

```bash
payload-content update posts <id> --file changes.json
payload-content update globals/site-settings --file settings.json
payload-content update posts <id> --data '{"title":"Updated"}'
payload-content update posts --where '{"status":{"equals":"draft"}}' --data '{"status":"published"}'
```

Provide an ID for single update, `--where` for bulk update, or `globals/<slug>` for globals. Use `--file` to read data from a JSON file, `--data` for small inline JSON.

Flags: `--file`, `--data`, `--where`, `--locale`, `--fallback-locale`, `--depth`, `--select`, `--populate`, `--draft`, `--trash`, `--autosave`, `--override-lock`, `--publish-specific-locale`, `--publish-all-locales`, `--unpublish-all-locales`.

### delete — delete documents

```bash
payload-content delete posts <id>
payload-content delete posts --where '{"status":{"equals":"draft"}}'
```

Provide an ID or `--where` for bulk delete.

Flags: `--where`, `--depth`, `--select`, `--populate`, `--trash`, `--override-lock`.

### count — count documents

```bash
payload-content count posts
payload-content count posts --where '{"status":{"equals":"published"}}'
payload-content count posts --trash                                       # include soft-deleted
```

Flags: `--where`, `--trash`.

### versions — list or get versions

```bash
payload-content versions posts                                                     # list all versions
payload-content versions posts <version-id>                                        # get a specific version
payload-content versions posts --where '{"version._status":{"equals":"draft"}}'    # filter versions
payload-content versions posts --limit 5 --sort -updatedAt                         # paginate and sort
payload-content versions globals/site-settings                                     # global versions
payload-content versions globals/site-settings <version-id>                        # specific global version
```

Flags: `--where`, `--select`, `--limit`, `--sort`, `--depth`, `--locale`, `--fallback-locale`, `--populate`, `--page`, `--pagination` / `--no-pagination`, `--trash`.

### restore — restore a version

```bash
payload-content restore posts <version-id>                    # restore a collection version
payload-content restore posts <version-id> --draft            # restore as draft
payload-content restore globals/site-settings <version-id>    # restore a global version
```

Flags: `--depth`, `--draft`, `--populate`.

### duplicate — duplicate a document

```bash
payload-content duplicate posts <id>
payload-content duplicate posts <id> --draft
payload-content duplicate posts <id> --select '{"title":true,"slug":true}'
```

Flags: `--depth`, `--select`, `--populate`, `--draft`, `--locale`.

### upload — upload a file to a media collection

```bash
payload-content upload media --file ./photo.jpg --data '{"alt":"Hero image"}'
payload-content upload media --url "https://example.com/image.png" --data '{"alt":"Remote image"}'
echo '<svg>...</svg>' | payload-content upload media --filename icon.svg --data '{"alt":"Icon"}'
payload-content upload media --file ./doc.pdf --draft
payload-content upload media --file ./photo.jpg --data '{"alt":"Bild"}' --locale de
```

Supports three file sources: local file (`--file`), URL (`--url`, fetched server-side by Payload), or stdin (pipe data). Use `--filename` to override the filename when uploading from URL or stdin.

#### Bulk upload

```bash
payload-content upload media --dir ./images --data '{"folder":"abc123"}'
payload-content upload media --glob "./assets/**/*.png"
payload-content upload media --dir ./images --dry-run
payload-content upload media --dir ./images --concurrency 3
```

Use `--dir` to upload all files from a directory (non-recursive) or `--glob` to match a pattern. `--dir` and `--glob` are mutually exclusive with each other and with `--file`/`--url`. The `--data` option applies shared field values to every file (e.g. assign all uploads to a folder).

Flags: `--file`, `--url`, `--data`, `--filename`, `--select`, `--populate`, `--locale`, `--fallback-locale`, `--depth`, `--draft`, `--autosave`, `--publish-specific-locale`, `--publish-all-locales`, `--dir`, `--glob`, `--concurrency`, `--dry-run`.

### request — raw HTTP to any endpoint

```bash
payload-content request GET "posts?limit=1"
payload-content request GET example-plugin/stats
payload-content request POST example-plugin/publish-all --data '{"confirm":true}'
payload-content request PATCH some-plugin/resource/<id> --data '{...}'
payload-content request DELETE some-plugin/resource/<id>
```

Escape hatch for custom endpoints registered by plugins.

---

## Content sync commands

Pull content to files, edit locally, push back. Works without the plugin; install the plugin for schema metadata.

### pull — download content to local files

```bash
payload-content pull                                          # everything
payload-content pull --collections posts pages                # specific collections
payload-content pull --globals site-settings                  # specific globals
payload-content pull --locale de                              # single locale ({id}_de.json)
payload-content pull --locale en de                           # multiple locales side by side
payload-content pull --draft                                  # draft versions
payload-content pull --collections posts --where '{"tenant":{"equals":"acme"}}'
payload-content pull --json                                   # summary as JSON
```

`--where` accepts [Payload query syntax](https://payloadcms.com/docs/queries/overview) as JSON. When used, only matched documents are pulled and existing manifest entries are preserved.

Virtual fields are automatically stripped when the plugin is installed (provides schema metadata).

### push — upload local changes

```bash
payload-content push                                          # modified + added files
payload-content push content/collections/posts/<id>.json      # specific file(s)
payload-content push --dry-run                                # preview without changes
payload-content push --force                                  # overwrite even with conflicts
payload-content push --draft                                  # push as drafts
payload-content push --json                                   # summary as JSON
```

Without arguments, pushes files that changed since last pull. Detects conflicts (remote modified after your last pull) and exits with code 2 unless `--force` is set; `--dry-run` reports them too. A document pulled with `--draft` or pushed with `--draft` is compared against its latest draft, so an unpublished draft isn't mistaken for a remote change, by `push` as well as by `diff`. Each locale file holds the whole document, so after pushing one locale, its other locale files stay in sync only if the push left their content unchanged; a change to a field the locales share makes them a remote change, so pushing one can't undo it.

`push` and `pull` refuse to run if the manifest's recorded server URL differs from the current `PAYLOAD_URL` — this protects you from pushing staging content to prod (or vice versa) after a profile/env switch. Pass `--allow-url-change` if the switch is intentional.

### status — local changes (offline)

```bash
payload-content status
payload-content status --json
```

Shows modified (M), added (A), and deleted (D) documents. No API call needed.

### diff — local vs remote comparison

```bash
payload-content diff
payload-content diff --json
```

Shows which documents have local changes, remote changes, or both (conflicts).

### JSON output

`pull`, `push`, `status`, `diff`, and `find --local` accept `--json`, which puts the result on stdout as a single JSON document and nothing else. (Remote `find` already prints JSON.) Progress narration moves to stderr, so a scripted run stays readable in a terminal while the output still parses:

```bash
payload-content status --json | jq '.modified'
payload-content pull --json > result.json      # progress still shown on stderr
```

Shapes:

| Command        | stdout                                                                              |
| -------------- | ----------------------------------------------------------------------------------- |
| `pull`         | `{ outputDir, documents, collections, globals, pruned, preserved }`                 |
| `push`         | `{ pushed, created, conflicts, errors }`                                            |
| `status`       | `{ modified, added, deleted }` — or `null` when nothing has been pulled yet         |
| `diff`         | `{ localOnly, remoteOnly, remoteModified, localModified, bothModified, unchanged }` |
| `find --local` | array of `{ filePath, fields }`                                                     |

`status --json` returns `null` rather than empty arrays when there is no manifest, so "never pulled" stays distinguishable from "no changes".

### Exit codes

| Code | Meaning                                                                                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success                                                                                                                                                               |
| `1`  | Error — bad arguments, network/API failure, or a document that failed to push. Also `find` (local or remote) when nothing matched                                     |
| `2`  | `push` only: one or more documents were skipped as conflicts. Nothing was written for those; re-run with `--force` to overwrite, or `pull` to take the remote version |

Code `2` is distinct from `1` so automation can tell "your content is stale" from "the command broke". A `push` that hits both conflicts and errors exits `2`.

---

## Lexical commands

Read and edit Lexical rich text in pulled files by dot path. All commands operate on local files — no API calls.

### Paths

A path starts at a richtext field — `content`, or `layout.1.richText` for one inside an array or blocks row. A number after a richtext value indexes its top-level nodes (`content.3`); from there the path follows the node's JSON, into rich text nested in a block too: `layout.1.richText.3.fields.body.0.children.1.fields.doc.value`. Every command prints full paths, so any output can be fed back as input. A wrong path names the valid keys or index range.

### lexical read — outline, node, or value

```bash
payload-content lexical read page.json
# layout.1.richText.0 h2: Before you go
# layout.1.richText.1 p: Check the entry rules before booking.
# layout.1.richText.2 block alert: Bring cash.
# layout.1.richText.3 block alert: See [visa requirements] first.

payload-content lexical read page.json layout.1.richText.3.fields.body   # rich text nested in the second alert
payload-content lexical read page.json layout.1.richText.0               # a node, without Lexical's defaults
payload-content lexical read page.json layout.1.richText.3 --full        # the stored JSON
```

Without a path, `read` outlines every richtext field. Each line starts with the node's path, ready to pass to the other commands.

### lexical set — replace a node or value

```bash
payload-content lexical set page.json layout.1.richText.0.tag h3
payload-content lexical set page.json layout.1.richText.3.fields.body.0.children.1.fields.doc.value <id>
payload-content lexical set page.json layout.1.richText.1 '{"type":"p","text":"Replaced."}'
payload-content lexical set page.json layout.1.richText.1 --json @node.json
```

The value is JSON-parsed unless the current value is a string. `--json` takes JSON, `@file.json`, or `-` for stdin. Shorthand is refused over links or formatting; set a text node's `text` instead.

### lexical insert / delete — add or remove a node

```bash
payload-content lexical insert page.json layout.1.richText.2 '{"type":"p","text":"New paragraph."}'
payload-content lexical insert page.json layout.1.richText.4 '{"type":"h2","text":"Appended"}'   # index = count appends
payload-content lexical delete page.json layout.1.richText.2
```

`insert` adds before the index the path ends in. Shorthand nodes: `{"type":"p","text"}`, `{"type":"h2","text"}`, `{"type":"ul","items":[…]}`, `{"type":"hr"}`, `{"type":"block","fields":{…}}`, `{"type":"upload","value"}`, and `"text"` in place of `"children"` on a paragraph, heading, quote, list item or link at any depth; full nodes work too. An invalid node leaves the file untouched.

### lexical search — find text

```bash
payload-content lexical search page.json --text "visa"
payload-content lexical search page.json layout.1.richText --text "visa"
# [layout.1.richText.1.children.0] "Check the visa rules..."
```

Without a path, searches every richtext field, nested rich text included. Matches inside a link are marked `(linked)`.

### lexical link — wrap text in an internal link

```bash
payload-content lexical link page.json --text "TypeScript" --relationTo tags --value <id>
payload-content lexical link page.json layout.1.richText --text "TypeScript" --relationTo tags --value <id>

# Copy a link's target from another file, e.g. another locale
payload-content lexical link page_en.json --from page_de.json --link layout.1.richText.3.fields.body.0.children.1
```

Links the first unlinked match at or below the path, or anywhere in the file without one, and prints the link's path and its node's outline line. With `--from`, the link's own text is searched unless `--text` is given.

### lexical diff — compare two files

```bash
payload-content lexical diff page_de.json page_en.json
payload-content lexical diff page_de.json page_en.json layout.1.richText
```

Shows links and blocks, nested ones included, that exist in one file but not the other; the whole file without a path. Useful for locale sync.

### Copying nodes between files

```bash
payload-content lexical read source.json content.8 --full \
  | payload-content lexical insert target.json content.2 --json -
```

A copied block gets a new id.

---

## Utility commands

### me — verify authentication

```bash
payload-content me
```

Confirms the API key works and shows the authenticated user.

### discover — discover available collections and endpoints

```bash
payload-content discover
```

Discovers available collections, globals, and custom endpoints. Shows whether the schema metadata plugin is installed. If endpoints include `custom` metadata (description, schema), those are displayed too — useful for giving agents context about available API actions.

### skill — install agent skill file

```bash
payload-content skill                          # writes .claude/skills/payload-content/SKILL.md
payload-content skill --output ./my-skill.md   # custom output path
```

Installs a Claude Code agent skill with usage instructions. The default path `.claude/skills/payload-content/SKILL.md` is where Claude Code discovers skills automatically.

### clean — delete content directory

```bash
payload-content clean          # interactive confirmation
payload-content clean --yes    # skip confirmation
```

### profile — manage connection profiles

Save connection settings to `~/.payload-content/profiles.json` for reuse across projects. Useful when the CLI is installed globally and you switch between different Payload instances, environments, or permission scopes.

**When to use profiles:**

- **Dev vs production** — point at `localhost:3000` during development, switch to the live URL for production content
- **Different projects** — work with multiple Payload sites from the same machine without juggling `.env` files
- **Different permission scopes** — use a read-only API key for pulling content and a separate admin API key for pushing changes

```bash
# Set up profiles for different environments
payload-content profile add dev --url http://localhost:3000 --api-key dev-key-123
payload-content profile add prod --url https://cms.example.com --api-key prod-key-456

# Set up profiles for different projects
payload-content profile add blog --url https://blog-cms.example.com --api-key blog-key --output-dir blog-content
payload-content profile add docs --url https://docs-cms.example.com --api-key docs-key --output-dir docs-content

# Set up profiles for different permission scopes
payload-content profile add readonly --url https://cms.example.com --api-key readonly-key
payload-content profile add admin --url https://cms.example.com --api-key admin-key
```

Use a profile with any command via `--profile` or `PAYLOAD_PROFILE`:

```bash
payload-content pull --profile dev
payload-content push --profile admin
payload-content find posts --profile prod
PAYLOAD_PROFILE=dev payload-content me                                # set as shell default
```

Manage profiles:

```bash
payload-content profile list                                          # list all profiles
payload-content profile show dev                                      # show a profile's settings (API key is masked)
payload-content profile remove old-project                            # delete a profile
```

**Resolution order.** The URL, API key and auth collection always come together from one place: the first of these that sets `PAYLOAD_URL` or `PAYLOAD_API_KEY`.

1. Environment variables set in your shell
2. The selected profile (`--profile` or `PAYLOAD_PROFILE`)
3. `.env` in the current directory (only when no profile is selected)

If that place sets the URL without the key, or the key without the URL, the CLI stops with an error instead of taking the other half from somewhere else. Set both together, or keep them in a profile. To keep the key out of a project's `.env`, use a profile with `--keychain` or `--credential-command` (below). When shell variables take over from a selected profile, a warning says so.

`PAYLOAD_OUTPUT_DIR` resolves on its own, in the same order.

Flags for `profile add`: `--url`, `--api-key`, `--credential-command`, `--keychain`, `--keychain-prompt`, `--auth-collection`, `--output-dir`.

#### Keeping the API key out of `profiles.json`

`--api-key` is written plaintext to `~/.payload-content/profiles.json` (mode `0600`). To avoid that:

- `--credential-command "<cmd>"` — shell command that prints the key to stdout. Run on demand; the key is held in memory only.

  ```bash
  payload-content profile add prod --url https://cms.example.com \
    --credential-command "op read 'op://Private/payload-prod/api-key'"
  # Works with any helper: `pass show …`, `vault kv get …`, etc.
  ```

- `--keychain` (macOS) — stores `--api-key` in the login Keychain and wires up the matching `credentialCommand` for you. Add `--keychain-prompt` to require a Keychain access prompt on every read (recommended for production keys or shared machines).

  ```bash
  payload-content profile add prod --url https://cms.example.com \
    --api-key 'sk_…' --keychain [--keychain-prompt]
  ```

---

## Directory structure

After `pull`:

```
content/
  .manifest.json             # sync metadata (path → hash + updatedAt)
  _localization.json         # locale config (locales, defaultLocale)
  collections/
    posts/
      _schema.json           # field definitions (type, required, localized, virtual)
      _jsonschema.json       # JSON Schema for editor validation
      <id>.json              # one file per document
      <id>_de.json           # locale-specific file (when pulled with --locale)
  globals/
    site-settings/
      _schema.json
      _jsonschema.json
      site-settings.json
```

### Schema files

Each `_schema.json` describes field types after all plugins have run:

```json
{
  "slug": "posts",
  "fields": [
    { "name": "title", "type": "text", "required": true, "localized": true },
    { "name": "path", "type": "text", "virtual": true, "localized": true },
    { "name": "author", "type": "relationship", "relationTo": "users" },
    {
      "name": "content",
      "type": "richText",
      "lexicalFeatures": {
        "textFormats": ["bold", "code", "italic"],
        "blockNodes": {
          "paragraph": true,
          "heading": { "sizes": ["h2", "h3"] },
          "quote": true,
          "list": { "types": ["bullet", "number"] },
          "horizontalrule": true,
          "upload": { "enabledCollections": ["media"] },
          "relationship": { "enabledCollections": ["authors"] },
          "block": { "slugs": ["callout"] }
        },
        "inlineNodes": {
          "link": { "enabledCollections": ["pages", "posts"] }
        },
        "layoutProps": ["align", "indent"],
        "customNodes": ["spoilerBlock"]
      }
    }
  ]
}
```

Fields with `virtual: true` are computed (e.g. by plugins) and should not be edited.

`richText` fields carry a `lexicalFeatures` summary of the Lexical nodes their editor accepts, so an agent knows what it may emit before authoring content. Each key under `blockNodes`/`inlineNodes` is the exact node `type` string to use, with its options co-located:

- **`textFormats`** — format marks applied to text nodes via the `format` bitmask (`bold`, `italic`, `underline`, `strikethrough`, `code`, `subscript`, `superscript`).
- **`blockNodes`** — block-level node types: `paragraph`, `heading` (`sizes`), `quote`, `list` (`types`: `bullet`/`check`/`number`, set via `listType`), `table`, `horizontalrule`, `upload` and `relationship` (each `enabledCollections`/`disabledCollections`; `upload` also carries per-collection custom `fields`), and `block` (`slugs` for Payload block decorators).
- **`inlineNodes`** — inline node types that appear inside block children: `link` (`enabledCollections`/`disabledCollections`) and `inlineBlock` (`slugs`).
- **`layoutProps`** — properties set on block nodes rather than node types: `align` (text-align) and `indent` (nesting).
- **`customNodes`** — node `type` strings registered by custom features (any feature without a built-in projection). Emit `{ "type": "<value>", ... }` and consult that feature's own docs for the rest of the node's shape. Editor-UI-only features (toolbars, debug views) and built-in node types never appear here.

### Editor validation

`_jsonschema.json` is a standard JSON Schema describing the on-disk shape of each collection or global. Pulled documents include a `"$schema": "./_jsonschema.json"` reference, which IDEs use to validate documents on the fly — flagging missing required fields, wrong types, and invalid enum values.

The `$schema` property is stripped automatically on `push` so Payload never sees it.

---

## Example project

The `example/` directory contains a full Payload v3 app:

```bash
# Setup
pnpm install
cat > example/.env << 'EOF'
PAYLOAD_SECRET=payload-content-cli-dev-secret-key-change-me
DATABASE_URL=mongodb://localhost:27017/payload-content-cli
EOF

pnpm example:seed    # seed test data
pnpm example:dev     # start on port 3939
```

```bash
# Configure CLI
cat > .env << 'EOF'
PAYLOAD_URL=http://localhost:3939
PAYLOAD_API_KEY=test-api-key-for-development
PAYLOAD_AUTH_COLLECTION=api-keys
EOF
```

The seed creates: 1 admin user, 3 categories, 5 posts with translations, 6 pages with block layouts, 5 media items, and 1 global.
