/** What a write left behind: the status Payload stored, and whether an older version is still live. */

import type { PayloadRequest, SelectType } from "payload";
import { hasDrafts, type EntityConfig, type Target } from "./target.js";

type Saved = { id?: string | number; _status?: unknown };

/** What a write selects: the status an app's hooks may have changed, where there is one. */
export function savedSelect(config: EntityConfig): SelectType {
  return hasDrafts(config) ? { _status: true } : {};
}

/** Whether the global is live, or which of the documents are, in the locale written. */
async function findLive(
  req: PayloadRequest,
  target: Target,
  locale: string | undefined,
  ids: (string | number)[],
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
  try {
    const docs: Saved[] =
      target.kind === "global"
        ? [await req.payload.findGlobal({ slug: target.slug, ...common })]
        : (
            await req.payload.find({
              collection: target.slug,
              where: { id: { in: ids } },
              pagination: false,
              ...common,
            })
          ).docs;
    return docs.filter((doc) => doc._status === "published");
  } catch {
    // The write is saved. A caller who may not read must not be told it failed.
    return [];
  }
}

/**
 * The `status` and `note` a write answers with. `docs` are the documents as the
 * write returned them, selected with `savedSelect`. A bulk write whose documents
 * ended up with different statuses answers with the ids by status.
 */
export async function describeSaved(
  req: PayloadRequest,
  target: Target,
  locale: string | undefined,
  docs: Saved[],
  bulk = false,
): Promise<{ status?: unknown; note?: string }> {
  const byStatus: Record<string, (string | number)[]> = {};
  for (const { id, _status } of docs) {
    if (typeof _status === "string") (byStatus[_status] ??= []).push(id!);
  }
  const statuses = Object.keys(byStatus);
  if (statuses.length === 0) return {};
  const status = statuses.length === 1 ? statuses[0] : byStatus;
  const live = byStatus.draft ? await findLive(req, target, locale, byStatus.draft) : [];
  if (live.length === 0) return { status };
  return {
    status,
    note: bulk
      ? `Still live in their published version, without this change: ${live.map((doc) => doc.id).join(", ")}.`
      : "The published version is still live, without this change.",
  };
}
