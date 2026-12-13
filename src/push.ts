import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type Config, requireRemoteConfig } from "./config.js";
import { PayloadClient, PayloadApiError } from "./client.js";
import {
  loadManifest,
  saveManifest,
  contentHash,
  parseLocaleFilename,
  type Manifest,
} from "./manifest.js";
import { parseContentPath, toManifestKey, type ContentEntry } from "./content-paths.js";
import { status } from "./status.js";
import { CliError } from "./errors.js";
import { progress } from "./output.js";

export interface PushOptions {
  files?: string[];
  dryRun?: boolean;
  force?: boolean;
  draft?: boolean;
  allowUrlChange?: boolean;
}

export interface PushResult {
  pushed: number;
  created: number;
  conflicts: number;
  errors: number;
}

/**
 * The other locale files of the document `key` names that were in sync with
 * the version a push to `key` replaces. Every locale of a document shares its
 * `updatedAt`, so these would turn up as remote changes after the push.
 */
function syncedSiblings(manifest: Manifest, key: string): string[] {
  const previous = manifest.documents[key];
  if (!previous?.updatedAt) return [];
  const dir = key.slice(0, key.lastIndexOf("/") + 1);
  const { base, locale } = parseLocaleFilename(key.slice(dir.length));
  if (!locale) return [];
  return Object.entries(manifest.documents)
    .filter(([other, entry]) => {
      const name = other.slice(dir.length);
      if (other === key || !other.startsWith(dir) || name.includes("/")) return false;
      const sibling = parseLocaleFilename(name);
      return (
        sibling.base === base &&
        Boolean(sibling.locale) &&
        entry.updatedAt === previous.updatedAt &&
        Boolean(entry.draft) === Boolean(previous.draft)
      );
    })
    .map(([other]) => other);
}

/** A sibling locale as the server holds it, and that version's `updatedAt`. */
interface SiblingRead {
  content: string;
  updatedAt: string | null;
}

/**
 * Read each sibling locale of `entry` as the server holds it, in the view
 * (draft or published) its file tracks, keyed by manifest key. Reading them
 * before and after a push tells which ones the push left alone: a sibling
 * whose fields the push changed (a field the locales share) must keep showing
 * as changed remotely, or pushing it later would silently undo the change.
 */
async function readSiblings(
  client: PayloadClient,
  entry: ContentEntry,
  keys: string[],
  manifest: Manifest,
): Promise<Map<string, SiblingRead>> {
  const reads = await Promise.all(
    keys.map(async (key): Promise<[string, SiblingRead] | null> => {
      const { locale } = parseLocaleFilename(key.slice(key.lastIndexOf("/") + 1));
      const options = { locale: locale!, draft: manifest.documents[key].draft, depth: 0 };
      try {
        // `_status` is left out: push sets it from `--draft`, not from the file.
        const {
          updatedAt,
          _status: _,
          ...doc
        } = entry.type === "global"
          ? await client.getGlobal(entry.collection, options)
          : await client.getDoc(entry.collection, entry.id!, options);
        return [
          key,
          { content: JSON.stringify(doc, withoutRowIds), updatedAt: (updatedAt as string) ?? null },
        ];
      } catch {
        return null; // Unreadable: leave the sibling to show as changed remotely.
      }
    }),
  );
  return new Map(reads.filter((read) => read !== null));
}

/**
 * Leaves out the ids of array and blocks rows: apps that rebuild an array on
 * every save (breadcrumbs) give its rows new ids, which no edit to a locale
 * file is about.
 */
function withoutRowIds(this: unknown, _key: string, value: unknown): unknown {
  if (!Array.isArray(this) || typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const { id: _, ...row } = value as Record<string, unknown>;
  return row;
}

/**
 * Run `update`, the push of one file, and record it in the manifest. Sibling
 * locale files whose content on the server is the same before and after the
 * push move along to the version they now read as, rather than turning up as
 * remote changes.
 */
async function pushAndRecord(
  client: PayloadClient,
  manifest: Manifest | null,
  entry: ContentEntry,
  key: string,
  raw: string,
  draft: boolean | undefined,
  update: () => Promise<Record<string, unknown>>,
): Promise<void> {
  if (!manifest) {
    await update();
    return;
  }
  const before = await readSiblings(client, entry, syncedSiblings(manifest, key), manifest);
  const result = await update();
  const after = await readSiblings(client, entry, [...before.keys()], manifest);
  manifest.documents[key] = {
    hash: contentHash(raw),
    updatedAt: (result.updatedAt as string) ?? null,
    ...(draft ? { draft: true as const } : {}),
  };
  for (const [sibling, read] of before) {
    const now = after.get(sibling);
    if (now?.content === read.content) manifest.documents[sibling].updatedAt = now.updatedAt;
  }
}

async function checkConflict(
  client: PayloadClient,
  entry: ContentEntry,
  manifest: Manifest | null,
  outputDir: string,
): Promise<string | null> {
  if (!manifest) return null;

  const key = toManifestKey(outputDir, entry.filePath);
  const manifestEntry = manifest.documents[key];
  if (!manifestEntry?.updatedAt) return null;

  try {
    let remoteDoc: Record<string, unknown>;
    if (entry.type === "global") {
      remoteDoc = await client.getGlobal(entry.collection, {
        locale: entry.locale,
        draft: manifestEntry.draft,
      });
    } else {
      remoteDoc = await client.getDoc(entry.collection, entry.id!, {
        locale: entry.locale,
        draft: manifestEntry.draft,
      });
    }

    const remoteUpdatedAt = remoteDoc.updatedAt as string | undefined;
    if (remoteUpdatedAt && remoteUpdatedAt !== manifestEntry.updatedAt) {
      return `Remote was modified after your last pull (remote: ${remoteUpdatedAt}, pulled: ${manifestEntry.updatedAt})`;
    }
  } catch (err) {
    if (err instanceof PayloadApiError && err.isNotFound) return null;
    // Can't check — push proceeds, but say so instead of silently skipping
    // the safety net this command exists to provide.
    console.warn(
      `  Warning: could not check ${key} for remote changes (${(err as Error).message}); pushing anyway.`,
    );
  }

  return null;
}

const EMPTY_RESULT: PushResult = { pushed: 0, created: 0, conflicts: 0, errors: 0 };

export async function push(config: Config, options: PushOptions = {}): Promise<PushResult> {
  requireRemoteConfig(config);
  const client = new PayloadClient(config);
  const outputDir = path.resolve(config.outputDir);

  const manifest = await loadManifest(outputDir);

  // Block push to a different URL than the manifest was pulled from —
  // pushing to the wrong server is hard to recover from.
  if (manifest && manifest.payloadUrl !== config.payloadUrl) {
    if (!options.allowUrlChange) {
      throw new CliError(
        `refusing to push: content was pulled from ${manifest.payloadUrl}, but you are now connected to ${config.payloadUrl}.\n` +
          `Re-pull from the correct server, or re-run with --allow-url-change if you intentionally want to push this content to a different server.`,
      );
    }
    console.warn(
      `Warning: content was pulled from ${manifest.payloadUrl}, but you are now connected to ${config.payloadUrl}.`,
    );
    console.warn(`Proceeding because --allow-url-change was passed.`);
  }

  // Determine which files to push
  let filePaths: string[];
  if (options.files?.length) {
    filePaths = options.files.map((f) => path.resolve(f));
  } else {
    // Default: push only modified + added files (via status)
    const localStatus = await status(config);
    if (!localStatus) {
      console.warn(
        "No content directory found. Run `payload-content pull` to download content first.",
      );
      return EMPTY_RESULT;
    }
    const allRelPaths = [...localStatus.modified, ...localStatus.added];
    filePaths = allRelPaths.map((relPath) => path.join(outputDir, relPath));
  }

  const entries = filePaths
    .map((f) => parseContentPath(f, outputDir))
    .filter((e): e is ContentEntry => e !== null);

  if (entries.length === 0) {
    progress("No changes to push.");
    return EMPTY_RESULT;
  }

  progress(`Pushing ${entries.length} documents to ${config.payloadUrl}...`);

  let pushed = 0;
  let created = 0;
  let skipped = 0;
  let errors = 0;

  for (const entry of entries) {
    const raw = await fs.readFile(entry.filePath, "utf-8");
    const doc = JSON.parse(raw) as Record<string, unknown>;
    delete doc.$schema;
    const key = toManifestKey(outputDir, entry.filePath);

    if (entry.type === "global") {
      // Conflict check
      if (!options.force) {
        const conflict = await checkConflict(client, entry, manifest, outputDir);
        if (conflict) {
          const relPath = path.relative(process.cwd(), entry.filePath);
          console.warn(`  CONFLICT globals/${entry.collection}: ${conflict}`);
          console.warn(`    Local file: ${relPath}`);
          console.warn(
            `    Run 'pull --globals ${entry.collection}' to inspect remote, or 'push --force' to overwrite.`,
          );
          skipped++;
          continue;
        }
      }

      if (options.dryRun) {
        progress(`  [dry-run] Would update global: ${entry.collection}`);
        continue;
      }

      try {
        await pushAndRecord(client, manifest, entry, key, raw, options.draft, () =>
          client.updateGlobal(entry.collection, doc, {
            locale: entry.locale,
            draft: options.draft,
          }),
        );
        progress(`  Updated global: ${entry.collection}`);
        pushed++;
      } catch (err) {
        console.error(`  Failed to update global ${entry.collection}: ${(err as Error).message}`);
        errors++;
      }
    } else {
      const id = entry.id!;

      // Conflict check (only for existing docs)
      if (!options.force && doc.id) {
        const conflict = await checkConflict(client, entry, manifest, outputDir);
        if (conflict) {
          const relPath = path.relative(process.cwd(), entry.filePath);
          console.warn(`  CONFLICT ${entry.collection}/${id}: ${conflict}`);
          console.warn(`    Local file: ${relPath}`);
          console.warn(
            `    Run 'pull --collections ${entry.collection}' to inspect remote, or 'push --force' to overwrite.`,
          );
          skipped++;
          continue;
        }
      }

      if (options.dryRun) {
        const isNew = !doc.id && !doc.createdAt;
        progress(`  [dry-run] Would ${isNew ? "create" : "update"} ${entry.collection}/${id}`);
        continue;
      }

      try {
        try {
          await pushAndRecord(client, manifest, entry, key, raw, options.draft, () =>
            client.updateDoc(entry.collection, id, doc, {
              locale: entry.locale,
              draft: options.draft,
            }),
          );
          progress(`  Updated ${entry.collection}/${id}`);
          pushed++;
        } catch (err) {
          if (err instanceof PayloadApiError && err.isNotFound) {
            const createdDoc = await client.createDoc(entry.collection, doc, {
              locale: entry.locale,
              draft: options.draft,
            });
            progress(`  Created ${entry.collection}/${createdDoc.id} (from ${id})`);
            created++;
          } else {
            throw err;
          }
        }
      } catch (err) {
        console.error(`  Failed ${entry.collection}/${id}: ${(err as Error).message}`);
        errors++;
      }
    }
  }

  // Save updated manifest
  if (manifest && !options.dryRun && (pushed > 0 || created > 0)) {
    await saveManifest(outputDir, manifest);
  }

  const parts = [`${pushed} updated`, `${created} created`];
  if (skipped > 0) parts.push(`${skipped} conflicts`);
  if (errors > 0) parts.push(`${errors} errors`);
  progress(`\nDone. ${parts.join(", ")}.`);

  return { pushed, created, conflicts: skipped, errors };
}
