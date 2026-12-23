/** What a write answers with: whether it is a draft or published, and what is still live. */

import type { PayloadRequest } from "payload";
import { hasDrafts, type EntityConfig, type Target } from "./target.js";

type Saved = { id?: string | number; _status?: unknown };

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
    // Finds nothing where the caller may not read, instead of throwing, which
    // would roll back a transaction the write is part of.
    disableErrors: true,
    req,
  } as const;
  const where = { id: { in: docs.map((doc) => doc.id) } };
  try {
    const found: (Saved | null)[] =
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
    return found.filter((doc) => doc?._status === "published") as Saved[];
  } catch (err) {
    // The write is saved, so it must not be answered as failed.
    req.payload.logger.warn({ err, msg: `Could not check what is live in ${target.slug}.` });
    return [];
  }
}

/**
 * The status an update answers with, as Payload saved it, and a note when a
 * draft left a published version live. Several documents count as a draft when
 * any of them is, so the answer never says live of one that isn't. `draft` is
 * what the write asked for, which stands in where the app hides the status.
 */
export async function describeSaved(
  req: PayloadRequest,
  target: Target,
  config: EntityConfig,
  locale: string | undefined,
  draft: boolean,
  docs: Saved[],
  bulk = false,
): Promise<{ status?: string; note?: string }> {
  if (!hasDrafts(config) || docs.length === 0) return {};
  const drafts = docs.filter(({ _status }) => (_status ? _status === "draft" : draft));
  if (drafts.length === 0) return { status: "published" };
  const live = await findLive(req, target, locale, drafts);
  if (live.length === 0) return { status: "draft" };
  return {
    status: "draft",
    note: bulk
      ? `Still live in their published version, without this change: ${live.map((doc) => doc.id).join(", ")}.`
      : "The published version is still live, without this change.",
  };
}
