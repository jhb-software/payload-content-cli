/** Wiring shared by the plugins that guard writes. */

import type {
  CollectionBeforeOperationHook,
  CollectionBeforeValidateHook,
  Config,
  Field,
  GlobalBeforeOperationHook,
  GlobalBeforeValidateHook,
  PayloadRequest,
  Plugin,
} from "payload";
import { ValidationError } from "payload";

/**
 * A plugin putting `collection` and `global` first in the `beforeOperation`
 * hooks of each collection and global `applies` to (all, by default). It runs
 * after the app's other plugins (Payload's plugin `order`), so it covers the
 * collections they add and runs ahead of the hooks they add.
 *
 * `beforeValidate`, when given, goes last in the `beforeValidate` hooks, so it
 * sees the data as the app's own hooks leave it. Payload runs that hook on
 * drafts too, unlike field validation.
 */
export function beforeOperationPlugin(hooks: {
  collection: CollectionBeforeOperationHook;
  global: GlobalBeforeOperationHook;
  beforeValidate?: {
    collection: CollectionBeforeValidateHook;
    global: GlobalBeforeValidateHook;
  };
  applies?: (
    config: Config,
    kind: "collection" | "global",
    slug: string,
    fields: Field[],
  ) => boolean;
}): Plugin {
  const plugin: Plugin = (config: Config): Config => {
    const applies = (kind: "collection" | "global", slug: string, fields: Field[]) =>
      hooks.applies?.(config, kind, slug, fields) ?? true;
    return {
      ...config,
      collections: (config.collections ?? []).map((collection) =>
        applies("collection", collection.slug, collection.fields)
          ? {
              ...collection,
              hooks: {
                ...collection.hooks,
                beforeOperation: [hooks.collection, ...(collection.hooks?.beforeOperation ?? [])],
                ...(hooks.beforeValidate && {
                  beforeValidate: [
                    ...(collection.hooks?.beforeValidate ?? []),
                    hooks.beforeValidate.collection,
                  ],
                }),
              },
            }
          : collection,
      ),
      globals: (config.globals ?? []).map((global) =>
        applies("global", global.slug, global.fields)
          ? {
              ...global,
              hooks: {
                ...global.hooks,
                beforeOperation: [hooks.global, ...(global.hooks?.beforeOperation ?? [])],
                ...(hooks.beforeValidate && {
                  beforeValidate: [
                    ...(global.hooks?.beforeValidate ?? []),
                    hooks.beforeValidate.global,
                  ],
                }),
              },
            }
          : global,
      ),
    };
  };
  plugin.order = 1000;
  return plugin;
}

/** Where a refused write was going. */
export type WriteTarget = { collection: string; id?: number | string } | { global: string };

/**
 * Refuse a write with a `ValidationError` whose message is `message`.
 * ValidationError's own message only names the fields, which tells a caller
 * nothing about what to do differently, and most error paths drop
 * `data.errors`. So the instructions go into the message itself.
 */
export function refuseWrite(
  message: string,
  errors: { path: string; message: string }[],
  req: PayloadRequest,
  target: WriteTarget,
): never {
  const error = new ValidationError({ ...target, errors, req }, req.t);
  error.message = message;
  throw error;
}
