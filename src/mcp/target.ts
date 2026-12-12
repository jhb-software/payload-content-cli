/** What the content tools share: addressing a collection or a global, and reading an error. */

import type { PayloadRequest, SanitizedCollectionConfig, SanitizedGlobalConfig } from "payload";
import { listReadableEntities } from "../plugin/index.js";
import { isSharedRowRefusal } from "../plugin/preserveSharedRows.js";
import type { McpContentToolsOptions } from "./options.js";

export const GLOBAL_PREFIX = "globals/";

export type Target = { kind: "collection" | "global"; slug: string };

export type EntityConfig = SanitizedCollectionConfig | SanitizedGlobalConfig;

/** A collection slug, or a global addressed as `globals/<slug>`. */
export function parseTarget(collection: string): Target {
  return collection.startsWith(GLOBAL_PREFIX)
    ? { kind: "global", slug: collection.slice(GLOBAL_PREFIX.length) }
    : { kind: "collection", slug: collection };
}

/** The target's config, or undefined when no such collection or global exists. */
export function entityConfig(req: PayloadRequest, target: Target): EntityConfig | undefined {
  return target.kind === "global"
    ? req.payload.globals.config.find((global) => global.slug === target.slug)
    : req.payload.collections[target.slug]?.config;
}

/** Payload's own bookkeeping collections; never content. Same list as the CLI's. */
export const INTERNAL_COLLECTIONS = new Set([
  "payload-locked-documents",
  "payload-preferences",
  "payload-migrations",
]);

/**
 * The collection or global a tool call addresses, after the app's `checkId`
 * has accepted the id. Throws what to tell the agent otherwise; for an unknown
 * slug, that names the ones it may use.
 */
export async function openTarget(
  req: PayloadRequest,
  options: McpContentToolsOptions,
  collection: string,
  id?: string | number,
): Promise<{ target: Target; config: EntityConfig }> {
  const target = parseTarget(collection);
  const config = entityConfig(req, target);
  if (!config) {
    const { collections, globals } = await listReadableEntities({ req });
    const names =
      target.kind === "global"
        ? globals.map((slug) => GLOBAL_PREFIX + slug)
        : collections.filter((slug) => !INTERNAL_COLLECTIONS.has(slug));
    const noun = target.kind === "global" ? "Globals" : "Collections";
    throw new Error(`No ${target.kind} "${target.slug}". ${noun}: ${names.join(", ") || "none"}.`);
  }
  if (id !== undefined) {
    const refusal = await options.checkId?.(req, { collection, id });
    if (refusal) throw new Error(refusal);
  }
  return { target, config };
}

export function hasDrafts(config: { versions?: unknown }): boolean {
  return Boolean((config.versions as { drafts?: unknown } | undefined)?.drafts);
}

/** The write an error came from, so a refused validation can name its locale. */
export interface WriteContext {
  req: PayloadRequest;
  locale?: string;
  /** The write publishes, so a draft write could hold what it lacks. */
  publish: boolean;
}

/** The per-field errors of a Payload `ValidationError`, or undefined for any other error. */
function fieldErrors(err: unknown): { path: string; message: string }[] | undefined {
  const errors = (err as { data?: { errors?: unknown } } | undefined)?.data?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;
  return errors.map((entry: { path?: unknown; message?: unknown }) => ({
    path: String(entry?.path ?? ""),
    message: String(entry?.message ?? ""),
  }));
}

/** The locale a write went to: the one asked for, the request's, or the default. */
function writtenLocale({ req, locale }: WriteContext): string | undefined {
  const localization = req.payload.config.localization;
  if (!localization) return undefined;
  const codes = localization.localeCodes;
  return (
    [locale, req.locale].find((code) => code && codes.includes(code)) ?? localization.defaultLocale
  );
}

/**
 * An error's message. A refused validation of a write names each field by the
 * path the agent writes it at (Payload's own message names admin labels and
 * tabs), and the locale it was for, since a publish validates one locale.
 * Outside a write, Payload's message gets the per-field detail it leaves out.
 */
export function errorMessage(err: unknown, write?: WriteContext): string {
  if (!(err instanceof Error)) return String(err);
  const errors = fieldErrors(err);
  if (!errors) return err.message;
  // A shared-row refusal's own message says what to do; it isn't a field to fill in.
  if (write && !isSharedRowRefusal(err)) {
    const required = write.req.t("validation:required");
    const problems = errors.map(({ path, message }) => {
      if (message === required) return `${path || "a field"} is required`;
      const text = message.replace(/\.$/, "");
      return path ? `${path}: ${text}` : text;
    });
    const locale = writtenLocale(write);
    const lead = `${write.publish ? "Not published" : "Not saved"}${locale ? ` in ${locale}` : ""}`;
    const next = write.publish
      ? ` Write ${errors.length === 1 ? "it" : "them"}${locale ? ` with locale "${locale}"` : ""} as a draft, then publish again.`
      : "";
    return `${lead}: ${problems.join("; ")}.${next}`;
  }
  const details = errors
    .filter(({ message }) => message && !err.message.includes(message))
    .map(({ path, message }) => `${path}: ${message}`);
  return details.length ? `${err.message} (${details.join("; ")})` : err.message;
}
