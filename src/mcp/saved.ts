/** What a write left behind: whether it is a draft or published, and what is still live. */

import type { PayloadRequest, SelectType } from "payload";
import { hasDrafts, type EntityConfig, type Target } from "./target.js";

type Id = string | number;
type Saved = { id?: Id; _status?: unknown };

interface Write {
  req: PayloadRequest;
  target: Target;
  config: EntityConfig;
  locale: string | undefined;
  /** An update that saves to the draft. A create isn't one: it always writes the document itself. */
  draftUpdate: boolean;
  bulk?: boolean;
}

/** What a write selects: the status an app's hooks may have changed, where there is one. */
export function savedSelect(config: EntityConfig): SelectType {
  return hasDrafts(config) ? { _status: true } : {};
}

/**
 * Which of the documents (or the global) are live in the locale written, and
 * which the caller may not read, so nobody can tell.
 */
async function findLive({ req, target, locale }: Write, docs: Saved[]) {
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
    const found: Saved[] =
      target.kind === "global"
        ? [await req.payload.findGlobal({ slug: target.slug, ...common })]
        : (
            await req.payload.find({
              collection: target.slug,
              where: { id: { in: docs.map((doc) => doc.id) } },
              pagination: false,
              ...common,
            })
          ).docs;
    const readable = new Set(found.map((doc) => doc.id));
    return {
      live: found.filter((doc) => doc._status === "published"),
      unknown: target.kind === "global" ? [] : docs.filter((doc) => !readable.has(doc.id)),
    };
  } catch {
    // The write is saved. A caller who may not read must not be told it failed.
    return { live: [], unknown: docs };
  }
}

/**
 * The `status` and `note` a write answers with. `docs` are the documents as the
 * write returned them, selected with `savedSelect`.
 */
export async function describeSaved(
  write: Write,
  docs: Saved[],
): Promise<{ status?: string; note?: string }> {
  if (!hasDrafts(write.config) || docs.length === 0) return {};
  // Payload settles that a draft update leaves the live document alone before
  // the hooks run. A hook's "published" then only marks the draft version.
  const drafts = write.draftUpdate ? docs : docs.filter((doc) => doc._status === "draft");
  const status = drafts.length === docs.length ? "draft" : "published";
  const list = (some: Saved[]) => some.map((doc) => doc.id).join(", ");
  const notes: string[] = [];
  if (drafts.length > 0 && status === "published") {
    notes.push(`Not published, saved as a draft: ${list(drafts)}.`);
  }
  if (write.draftUpdate) {
    const { live, unknown } = await findLive(write, docs);
    if (live.length > 0) {
      notes.push(
        write.bulk
          ? `Still live in their published version, without this change: ${list(live)}.`
          : "The published version is still live, without this change.",
      );
    }
    if (unknown.length > 0) {
      notes.push(
        `Could not check whether a published version is still live${write.bulk ? `: ${list(unknown)}` : ""}.`,
      );
    }
  }
  return { status, ...(notes.length > 0 ? { note: notes.join(" ") } : {}) };
}
