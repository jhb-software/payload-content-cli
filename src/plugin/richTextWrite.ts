/**
 * A Payload plugin that stores every rich-text write as full Lexical: REST,
 * the Local API, the CLI and the MCP tools alike, and with `validate` checks it
 * against the field's editor. Payload skips validation on a draft save, so
 * without it a draft can hold rich text the editor can't open.
 */

import type {
  Block,
  CollectionBeforeOperationHook,
  CollectionBeforeValidateHook,
  Field,
  GlobalBeforeOperationHook,
  GlobalBeforeValidateHook,
  PayloadRequest,
  Plugin,
} from "payload";
import { isObject } from "../mcp/dataFields.js";
import { hydrateRichText, RichTextWriteError } from "../mcp/richTextData.js";
import { beforeOperationPlugin, refuseWrite, type WriteTarget } from "./hooks.js";
import { validateRichText } from "./richTextValidate.js";

/**
 * What `skip` is called with: the arguments of the hook running the step.
 * Every variant has `req`, `context`, `operation` and the written `data`:
 * the conversion runs in `beforeOperation` (whose arguments get `data` added),
 * the check against the editor in `beforeValidate`.
 */
export type RichTextWriteHookArgs =
  | (Parameters<CollectionBeforeOperationHook>[0] & { data: unknown })
  | (Parameters<GlobalBeforeOperationHook>[0] & { data: unknown })
  | Parameters<CollectionBeforeValidateHook>[0]
  | Parameters<GlobalBeforeValidateHook>[0];

export interface RichTextWritePluginOptions {
  /**
   * Leave a write as sent and unchecked when this answers `true`, such as one
   * that copies stored documents or moves them to the trash, where a stored
   * value that isn't rich text must not block the operation. Called in each
   * step, so it should answer the same for both.
   */
  skip?: (args: RichTextWriteHookArgs) => boolean | Promise<boolean>;
  /**
   * Also check rich text against its field's editor on every write, drafts
   * included, after converting it: node types, text formats, list types and
   * blocks the editor doesn't enable, and nodes its own validations refuse (a
   * heading size it lacks, a link without its fields). The fields of blocks
   * aren't validated, so a draft may leave required ones empty, but the rich
   * text in them is checked. Nodes the same field already holds unchanged, in
   * the same locale, are left alone. Default `false`.
   */
  validate?: boolean;
}

/** Convert the rich text in a create's or update's data, or refuse it naming the value's path. */
async function convert(
  options: RichTextWritePluginOptions,
  hook: Parameters<CollectionBeforeOperationHook>[0] | Parameters<GlobalBeforeOperationHook>[0],
  fields: Field[],
  target: WriteTarget,
) {
  const { req, data } = hook.args as { req: PayloadRequest; data?: unknown };
  if (!isObject(data) || (await options.skip?.({ ...hook, data }))) return;
  try {
    hydrateRichText(fields, data, {
      configBlocks: req.payload.config.blocks as Block[] | undefined,
      allLocales: req.locale === "all",
    });
  } catch (err) {
    if (!(err instanceof RichTextWriteError)) throw err;
    refuseWrite(err.message, [{ path: err.path, message: err.message }], req, target);
  }
}

type ValidateHookArgs =
  | Parameters<CollectionBeforeValidateHook>[0]
  | Parameters<GlobalBeforeValidateHook>[0];

/** Check the rich text in a write's data against the editors, or refuse it naming each node. */
async function check(
  options: RichTextWritePluginOptions,
  hook: ValidateHookArgs,
  fields: Field[],
  target: WriteTarget,
) {
  const { req, data, originalDoc } = hook;
  if (!isObject(data) || (await options.skip?.(hook))) return;
  const problems = await validateRichText({
    fields,
    data,
    configBlocks: (req.payload.config.blocks as Block[] | undefined) ?? [],
    allLocales: req.locale === "all",
    originalDoc,
    options: {
      id: "collection" in target ? target.id : undefined,
      collectionSlug: "collection" in target ? target.collection : undefined,
      operation: "operation" in hook ? hook.operation : "update",
      req,
    },
  });
  if (problems.length) {
    refuseWrite(problems.map((problem) => problem.message).join("\n"), problems, req, target);
  }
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
 * With `validate: true`, it then checks the converted rich text against the
 * field's editor in `beforeValidate`, which Payload runs on drafts too, as the
 * last hook there. A problem is refused with a `ValidationError` naming the
 * node, e.g. `content.en.0: heading node failed to validate: …`.
 *
 * @example
 * ```ts
 * export default buildConfig({ plugins: [richTextWritePlugin({ validate: true })] })
 * ```
 */
export function richTextWritePlugin(options: RichTextWritePluginOptions = {}): Plugin {
  return beforeOperationPlugin({
    beforeValidate: options.validate
      ? {
          collection: async (hook) => {
            const id = (hook.originalDoc as { id?: number | string } | undefined)?.id;
            await check(options, hook, hook.collection.fields, {
              collection: hook.collection.slug,
              id,
            });
            return hook.data;
          },
          global: async (hook) => {
            await check(options, hook, hook.global.fields, { global: hook.global.slug });
            return hook.data;
          },
        }
      : undefined,
    collection: async (hook) => {
      const { args, operation, collection } = hook;
      if (operation === "create" || operation === "update") {
        const { id } = args as { id?: number | string };
        await convert(options, hook, collection.fields, { collection: collection.slug, id });
      }
      return args;
    },
    global: async (hook) => {
      if (hook.operation === "update") {
        await convert(options, hook, hook.global.fields, { global: hook.global.slug });
      }
      return hook.args;
    },
  });
}
