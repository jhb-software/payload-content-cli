/**
 * A Payload plugin that stores every rich-text write as full Lexical: REST,
 * the Local API, the CLI and the MCP tools alike, and checks it against the
 * field's editor. Payload skips validation on a draft save, so
 * without it a draft can hold rich text the editor can't open.
 */

import type {
  Block,
  PayloadRequest,
  Plugin,
  SanitizedCollectionConfig,
  SanitizedGlobalConfig,
} from "payload";
import { isObject } from "../mcp/dataFields.js";
import { hydrateRichText, RichTextWriteError } from "../mcp/richTextData.js";
import { beforeOperationPlugin, refuseWrite, type WriteTarget } from "./hooks.js";
import { validateRichText } from "./richTextValidate.js";

/** What `skip` is asked about: one step of one write. */
export interface RichTextWriteHookArgs {
  /** `convert` runs in `beforeOperation`, `validate` (unless `validate: false`) in `beforeValidate`. */
  step: "convert" | "validate";
  req: PayloadRequest;
  operation: "create" | "update";
  /** The data the write sends, as the step sees it. */
  data: Record<string, unknown>;
  /** The collection written to, or `undefined` for a global. */
  collection?: SanitizedCollectionConfig;
  /** The global written to, or `undefined` for a collection. */
  global?: SanitizedGlobalConfig;
}

export interface RichTextWritePluginOptions {
  /**
   * Leave a write as sent and unchecked when this answers `true`, such as one
   * that copies stored documents or moves them to the trash, where a stored
   * value that isn't rich text must not block the operation. Asked once per
   * step, so it should answer the same for both.
   */
  skip?: (args: RichTextWriteHookArgs) => boolean | Promise<boolean>;
  /**
   * Check rich text against its field's editor on every write, drafts
   * included, after converting it: node types, text formats, list types and
   * blocks the editor doesn't enable, and nodes its own validations refuse (a
   * heading size it lacks, a link without its fields). The fields of blocks
   * aren't validated, so a draft may leave required ones empty, but the rich
   * text in them is checked. Nodes the same field already holds unchanged, in
   * the same locale, are left alone, and restoring a version isn't checked.
   * Default `true`; `false` only converts.
   */
  validate?: boolean;
}

type Entity = Pick<RichTextWriteHookArgs, "collection" | "global">;

/** Where a write to `entity` goes, for a `ValidationError`. */
const targetOf = ({ collection, global }: Entity, id?: number | string): WriteTarget =>
  collection ? { collection: collection.slug, id } : { global: global!.slug };

/** Convert the rich text in a create's or update's data, or refuse it naming the value's path. */
async function convert(
  options: RichTextWritePluginOptions,
  args: Omit<RichTextWriteHookArgs, "step" | "data"> & { data: unknown; id?: number | string },
) {
  const { req, data, id, ...rest } = args;
  if (!isObject(data) || (await options.skip?.({ ...rest, req, data, step: "convert" }))) return;
  const fields = (args.collection ?? args.global)!.fields;
  try {
    hydrateRichText(fields, data, {
      configBlocks: req.payload.config.blocks as Block[] | undefined,
      allLocales: req.locale === "all",
    });
  } catch (err) {
    if (!(err instanceof RichTextWriteError)) throw err;
    refuseWrite(err.message, [{ path: err.path, message: err.message }], req, targetOf(args, id));
  }
}

/** Check the rich text in a write's data against the editors, or refuse it naming each node. */
async function check(
  options: RichTextWritePluginOptions,
  args: Omit<RichTextWriteHookArgs, "step" | "data"> & { data: unknown; originalDoc: unknown },
) {
  const { req, data, originalDoc, operation, collection, global } = args;
  // A restored version is stored content, kept as it was saved.
  if (!isObject(data) || req.context?.isRestoringVersion) return;
  if (await options.skip?.({ req, data, operation, collection, global, step: "validate" })) return;
  const id = (originalDoc as { id?: number | string } | undefined)?.id;
  const problems = await validateRichText({
    fields: (collection ?? global)!.fields,
    data,
    configBlocks: (req.payload.config.blocks as Block[] | undefined) ?? [],
    allLocales: req.locale === "all",
    originalDoc,
    options: { id, collectionSlug: collection?.slug, operation, req },
  });
  if (problems.length) {
    const message = problems.map((problem) => problem.message).join("\n");
    refuseWrite(message, problems, req, targetOf(args, id));
  }
}

/**
 * A global as stored in the write's locale. Payload reads a global's
 * `originalDoc` with the fallback locale, which would count another locale's
 * nodes as this one's.
 */
async function storedGlobal(global: SanitizedGlobalConfig, req: PayloadRequest, given: unknown) {
  if (!req.payload.config.localization || req.locale === "all") return given;
  return req.payload.findGlobal({
    slug: global.slug,
    locale: req.locale as never,
    fallbackLocale: false,
    depth: 0,
    draft: Boolean(global.versions && "drafts" in global.versions && global.versions.drafts),
    overrideAccess: true,
    showHiddenFields: true,
    req,
  });
}

/**
 * Turns every rich-text value a create or update writes into full Lexical: at
 * any depth, in every locale of a `locale: "all"` write, and inside the fields
 * of Lexical blocks. Shorthand (`[{"type":"p","text":"…"}]`) and trees missing
 * their defaults are completed; a complete tree is stored as sent. A value that
 * isn't rich text is refused with its path, e.g. `sections.0.body`.
 *
 * Runs in `beforeOperation`, ahead of every field and collection hook, so a
 * site's own rich-text checks see Lexical. Covers the collections and globals
 * other plugins add, as it runs after them.
 *
 * Unless `validate: false`, it then checks the converted rich text against the
 * field's editor in `beforeValidate`, which Payload runs on drafts too, as the
 * last hook there. A problem is refused with a `ValidationError` naming the
 * node, e.g. `content.en.0: heading node failed to validate: …`.
 *
 * @example
 * ```ts
 * export default buildConfig({ plugins: [richTextWritePlugin()] })
 * ```
 */
export function richTextWritePlugin(options: RichTextWritePluginOptions = {}): Plugin {
  return beforeOperationPlugin({
    beforeValidate:
      options.validate !== false
        ? {
            collection: async ({ collection, data, operation, originalDoc, req }) => {
              await check(options, { collection, data, operation, originalDoc, req });
              return data;
            },
            global: async ({ global, data, originalDoc, req }) => {
              const stored = await storedGlobal(global, req, originalDoc);
              await check(options, { global, data, operation: "update", originalDoc: stored, req });
              return data;
            },
          }
        : undefined,
    collection: async ({ args, operation, collection, req }) => {
      if (operation === "create" || operation === "update") {
        const { data, id } = args as { data?: unknown; id?: number | string };
        await convert(options, { collection, operation, data, id, req });
      }
      return args;
    },
    global: async ({ args, operation, global, req }) => {
      if (operation === "update") {
        const { data } = args as { data?: unknown };
        await convert(options, { global, operation, data, req });
      }
      return args;
    },
  });
}
