import type { PayloadRequest, Where } from "payload";
import { z } from "zod/v3";
import { localeProblem } from "../locales.js";

/** The hooks for what differs between apps. Every content tool takes the same ones. */
export interface McpContentToolsOptions {
  /**
   * Pick the locale to read and write. Receives the `locale` the agent passed,
   * if any. Use it when the right default isn't Payload's default locale, e.g.
   * a multi-tenant site whose tenants each have their own primary locale.
   * Throw to refuse a locale; the agent gets the message.
   */
  resolveLocale?: (
    req: PayloadRequest,
    target: LocaleTarget,
  ) => string | undefined | Promise<string | undefined>;
  /**
   * Refuse an id before it is looked up, by returning the message to show the agent.
   * Runs only when a tool is given an id, not on `create` or a `find`/`update` by
   * `where`, so restrict documents with the collection's `access`, not here.
   */
  checkId?: (
    req: PayloadRequest,
    target: { collection: string; id: string | number },
  ) => string | undefined | Promise<string | undefined>;
}

/** What a tool reads or writes, as `resolveLocale` sees it. */
export interface LocaleTarget {
  collection: string;
  id?: string | number;
  locale?: string;
  /** The filter a find or update names its documents by, parsed; absent with `id`. */
  where?: Where;
}

/**
 * The locale to read or write, with `*` read as `"all"` as Payload does. One
 * the app doesn't have is refused (see `localeProblem`).
 */
export async function pickLocale(
  options: McpContentToolsOptions,
  req: PayloadRequest,
  target: LocaleTarget,
): Promise<string | undefined> {
  const locale = options.resolveLocale ? await options.resolveLocale(req, target) : target.locale;
  if (!locale) return undefined;
  const localization = req.payload.config.localization;
  const fromHook = locale !== target.locale;
  // Without localization, Payload reads and writes the one value either way.
  if (!localization && fromHook) return undefined;
  const problem = localeProblem(locale, localization ? localization.localeCodes : null, "locale");
  if (problem && fromHook) {
    // The app's own hook picked it; the agent can't fix that.
    throw new Error(`The app's resolveLocale picked "${locale}", which this app doesn't have.`);
  }
  if (problem) throw new Error(problem);
  return locale === "*" ? "all" : locale;
}

/**
 * An object argument. Some MCP clients send nested objects as JSON strings, so
 * a string is accepted and parsed (see `toObject`). A factory: a schema
 * instance used twice in one tool is listed the second time as a bare `$ref`,
 * with no type.
 */
export const jsonObject = () => z.union([z.record(z.unknown()), z.string()]);

/** Any JSON value, spelled out: `z.unknown()` is listed as `{}`, with no type. */
export const jsonValue = () =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.record(z.unknown()),
    z.array(z.unknown()),
  ]);

/** A JSON string argument, parsed. */
export function parseJsonArg(value: string, name: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${name} is not valid JSON.`);
  }
}

export function toObject(
  value: Record<string, unknown> | string | undefined,
  name: string,
): Record<string, unknown> | undefined {
  if (typeof value !== "string") return value;
  if (!value.trim()) return undefined;
  const parsed = parseJsonArg(value, name);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}
