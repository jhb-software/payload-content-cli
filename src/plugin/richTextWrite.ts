/**
 * A Payload plugin that stores every rich-text write as full Lexical: REST,
 * the Local API, the CLI and the MCP tools alike. Payload skips validation on
 * a draft save, so without it a draft can hold rich text the editor can't open.
 */

import type {
  Block,
  CollectionBeforeOperationHook,
  Field,
  GlobalBeforeOperationHook,
  PayloadRequest,
  Plugin,
} from "payload";
import { isObject } from "../mcp/dataFields.js";
import { hydrateRichText, RichTextWriteError } from "../mcp/richTextData.js";
import { beforeOperationPlugin, refuseWrite, type WriteTarget } from "./hooks.js";

/** What `skip` is called with: the arguments of the collection's or global's `beforeOperation` hook. */
export type RichTextWriteHookArgs =
  | Parameters<CollectionBeforeOperationHook>[0]
  | Parameters<GlobalBeforeOperationHook>[0];

export interface RichTextWritePluginOptions {
  /**
   * Leave a write as sent when this answers `true`, such as one that copies
   * stored documents or moves them to the trash, where a stored value that
   * isn't rich text must not block the operation.
   */
  skip?: (args: RichTextWriteHookArgs) => boolean | Promise<boolean>;
}

/** Convert the rich text in a create's or update's data, or refuse it naming the value's path. */
async function convert(
  options: RichTextWritePluginOptions,
  hook: RichTextWriteHookArgs,
  fields: Field[],
  target: WriteTarget,
) {
  const { req, data } = hook.args as { req: PayloadRequest; data?: unknown };
  if (!isObject(data) || (await options.skip?.(hook))) return;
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
 * @example
 * ```ts
 * export default buildConfig({ plugins: [richTextWritePlugin()] })
 * ```
 */
export function richTextWritePlugin(options: RichTextWritePluginOptions = {}): Plugin {
  return beforeOperationPlugin({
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
