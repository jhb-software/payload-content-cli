/** What a write answers with: whether it is a draft or published, and what is still live. */

import type { PayloadRequest, SelectType } from "payload";
import { hasDrafts, type EntityConfig, type Target } from "./target.js";

type Saved = { id?: string | number; _status?: unknown };

/** What a write selects: the status, which an app's hooks may have changed. */
export function savedSelect(config: EntityConfig): SelectType {
  return hasDrafts(config) ? { _status: true } : {};
}

/** Which of the documents (or the global) have a published version, in the locale written. */
async function findLive(
  req: PayloadRequest,
  target: Target,
  locale: string | undefined,
  docs: Saved[],
): Promise<Saved[]> {
  const common = {
    depth: 0,
    draft: false,
    locale,
    fallbackLocale: false,
    select: { _status: true },
    overrideAccess: false,
    req,
  } as const;
  const where = { id: { in: docs.map((doc) => doc.id) } };
  try {
    const found: Saved[] =
      target.kind === "global"
        ? [await req.payload.findGlobal({ slug: target.slug, ...common })]
        : (
            await req.payload.find({
              collection: target.slug,
              where,
              pagination: false,
              ...common,
            })
          ).docs;
    return found.filter((doc) => doc._status === "published");
  } catch {
    // The write is saved. A caller who may not read must not be told it failed.
    return [];
  }
}

/** The answer to a publish or a create: the status Payload saved. */
export function savedStatus(config: EntityConfig, docs: Saved[]): { status?: string } {
  if (!hasDrafts(config) || docs.length === 0) return {};
  return { status: docs.every((doc) => doc._status === "draft") ? "draft" : "published" };
}

/** The answer to a draft update, which leaves a published version live. */
export async function savedDraft(
  req: PayloadRequest,
  target: Target,
  config: EntityConfig,
  locale: string | undefined,
  docs: Saved[],
  bulk = false,
): Promise<{ status?: string; note?: string }> {
  if (!hasDrafts(config) || docs.length === 0) return {};
  const live = await findLive(req, target, locale, docs);
  if (live.length === 0) return { status: "draft" };
  return {
    status: "draft",
    note: bulk
      ? `Still live in their published version, without this change: ${live.map((doc) => doc.id).join(", ")}.`
      : "The published version is still live, without this change.",
  };
}
