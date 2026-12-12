/**
 * A Payload plugin that refuses writes which would silently discard another
 * locale's translations of array and blocks rows. See `./sharedRows.ts` for
 * when a write does that.
 *
 * The admin panel is unaffected, as it sends an id with every row. What this
 * catches is API and agent traffic that reads a document in one locale and
 * writes its rows back without their ids.
 */

import type {
  Block,
  CollectionBeforeOperationHook,
  Field,
  GlobalBeforeOperationHook,
  PayloadRequest,
  Plugin,
  Where,
} from "payload";
import {
  findDroppedSharedRows,
  hasSharedRows,
  writesSharedRows,
  type SharedRowViolation,
} from "./sharedRows.js";
import { isObject } from "../mcp/dataFields.js";
import { beforeOperationPlugin, refuseWrite } from "./hooks.js";

/**
 * Set `context[ALLOW_SHARED_ROW_REPLACEMENT] = true` on an operation to replace
 * rows outright, accepting the loss of the other locales' translations.
 */
export const ALLOW_SHARED_ROW_REPLACEMENT = "allowSharedRowReplacement";

export interface PreserveSharedRowsPluginOptions {
  /** Collections to guard. Default: every collection. */
  collections?: string[];
  /** Globals to guard. Default: every global. */
  globals?: string[];
}

/** Every refusal's message starts with this. */
const REFUSAL_PREFIX = "Refused to replace shared rows.";

/**
 * Whether `error` is this plugin's refusal, so a caller can add advice for its
 * own transport (such as how to opt out) to the message.
 */
export function isSharedRowRefusal(error: unknown): error is Error {
  return error instanceof Error && error.message.startsWith(REFUSAL_PREFIX);
}

function describe(violation: SharedRowViolation): string {
  return (
    `${violation.path}: every row was sent without an id, so all ${violation.existingIds.length} ` +
    `existing row(s) would be replaced rather than edited, discarding the translations the other ` +
    `locales hold for them. Send each row you keep back with its id ` +
    `(${violation.existingIds.join(", ")}); rows without an id are then added.`
  );
}

function reject(
  violations: SharedRowViolation[],
  req: PayloadRequest,
  slug: string,
  id?: number | string,
): never {
  refuseWrite(
    [REFUSAL_PREFIX, ...violations.map(describe)].join(" "),
    violations.map((violation) => ({ path: violation.path, message: describe(violation) })),
    req,
    { collection: slug, id },
  );
}

type Data = Record<string, unknown>;

/** Whether a write is worth reading the stored document for. */
const shouldCheck = (fields: Field[], data: unknown, req: PayloadRequest): data is Data =>
  Boolean(req.payload.config.localization) &&
  req.context?.[ALLOW_SHARED_ROW_REPLACEMENT] !== true &&
  isObject(data) &&
  writesSharedRows(fields, data, req.payload.config.blocks as Block[] | undefined);

/**
 * Whether the write itself skips access control. The Local API resolves its
 * default to `true` before this hook; Payload's REST routes leave it unset, and
 * the operation then checks access.
 */
const callerOverridesAccess = (args: unknown): boolean =>
  (args as { overrideAccess?: boolean }).overrideAccess === true;

type UpdateAccess = (args: {
  id?: number | string;
  data?: unknown;
  req: PayloadRequest;
}) => boolean | Where | Promise<boolean | Where>;

/**
 * What the write's caller may update, resolved as Payload's update operation
 * resolves it right after this hook: `true`, a `Where` narrowing the documents,
 * or `false`, which Payload answers with a 403. Without an access function,
 * Payload lets in any logged-in user.
 */
async function callerMayUpdate(
  access: UpdateAccess | undefined,
  args: unknown,
): Promise<boolean | Where> {
  if (callerOverridesAccess(args)) return true;
  const { id, data, req } = args as { id?: number | string; data?: unknown; req: PayloadRequest };
  if (!access) return Boolean(req.user);
  return (await access({ id, data, req })) || false;
}

function check(
  fields: Field[],
  data: Data,
  existing: unknown,
  req: PayloadRequest,
  slug: string,
  id?: number | string,
) {
  const violations = findDroppedSharedRows(
    fields,
    data,
    isObject(existing) ? existing : undefined,
    req.payload.config.blocks as Block[] | undefined,
  );
  if (violations.length > 0) reject(violations, req, slug, id);
}

// It has to run in beforeOperation: the beforeValidate field traversal, which
// runs before every document-level hook, hands each id-less row a fresh id.
// A beforeChange hook would see ids on every row and never fire. The price is
// reading the stored document here, so only writes carrying rows are checked.
// That read runs before Payload's access check, so it uses the caller's access:
// a refusal names row ids, and must not for a document the caller can't read.
// A denied read fails the write, so it can't replace rows unchecked. What the
// caller's read returns without an error can still hide rows: see USAGE.md.
// A caller Payload won't let update gets its refusal, without the guard reading
// first; a bulk write reads only the documents the caller may update.
const collectionHook: CollectionBeforeOperationHook = async ({ args, operation, collection }) => {
  if (operation !== "update") return args;
  const { req, data } = args as { req: PayloadRequest; data?: unknown };
  if (!shouldCheck(collection.fields, data, req)) return args;
  const mayUpdate = await callerMayUpdate(collection.access?.update as UpdateAccess, args);
  if (!mayUpdate) return args;

  const read = {
    collection: collection.slug,
    depth: 0,
    draft: Boolean((args as { draft?: boolean }).draft),
    trash: (args as { trash?: boolean }).trash,
    locale: req.locale,
    // A Local API call resets the shared req's fallbackLocale unless given it;
    // a global update reads its stored values with it after this hook.
    fallbackLocale: req.fallbackLocale,
    // oxlint-disable-next-line payload/explicit-override-access -- reads as the write it guards
    overrideAccess: callerOverridesAccess(args),
    req,
  } as const;
  const { id, where } = args as { id?: number | string; where?: Where };
  if (id !== undefined) {
    const existing = await req.payload.findByID({ ...read, id });
    check(collection.fields, data, existing, req, collection.slug, id);
  } else if (where !== undefined) {
    // Every matching document, reading only the fields the write touches.
    const select = Object.fromEntries(Object.keys(data).map((key) => [key, true as const]));
    const updatable = mayUpdate === true ? where : { and: [where, mayUpdate] };
    const { docs } = await req.payload.find({
      ...read,
      where: updatable,
      select,
      pagination: false,
    });
    for (const doc of docs) check(collection.fields, data, doc, req, collection.slug, doc.id);
  }
  return args;
};

const globalHook: GlobalBeforeOperationHook = async ({ args, operation, global }) => {
  if (operation !== "update") return args;
  const { req, data } = args as { req: PayloadRequest; data?: unknown };
  if (!shouldCheck(global.fields, data, req)) return args;
  if (!(await callerMayUpdate(global.access?.update as UpdateAccess, args))) return args;

  const existing = await req.payload.findGlobal({
    slug: global.slug,
    depth: 0,
    draft: Boolean((args as { draft?: boolean }).draft),
    locale: req.locale,
    fallbackLocale: req.fallbackLocale,
    // oxlint-disable-next-line payload/explicit-override-access -- reads as the write it guards
    overrideAccess: callerOverridesAccess(args),
    req,
  });
  check(global.fields, data, existing, req, global.slug);
  return args;
};

/**
 * Refuses an update that sends every row of a shared array or blocks field
 * without its id, which would replace the rows and discard the other locales'
 * translations of them. Inert without localization, and on collections and
 * globals without a shared field. Runs after the app's other plugins, so it
 * also guards the collections they add.
 *
 * @example
 * ```ts
 * export default buildConfig({ plugins: [preserveSharedRowsPlugin()] })
 * ```
 */
export function preserveSharedRowsPlugin(options: PreserveSharedRowsPluginOptions = {}): Plugin {
  return beforeOperationPlugin({
    collection: collectionHook,
    global: globalHook,
    // Payload drops `localized` without localization only after plugins run.
    applies: (config, kind, slug, fields) => {
      const list = kind === "collection" ? options.collections : options.globals;
      return (
        Boolean(config.localization) &&
        (!list || list.includes(slug)) &&
        hasSharedRows(fields, config.blocks as Block[] | undefined)
      );
    },
  });
}
