import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CliError } from "./errors.js";
import { isInsideDirectory } from "./path-safety.js";

export interface DocumentEntry {
  hash: string;
  updatedAt: string | null;
  /** Pulled or last pushed as the latest draft; checks for remote changes read the same version. */
  draft?: true;
}

export interface Manifest {
  payloadUrl: string;
  documents: Record<string, DocumentEntry>;
}

export function contentHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

export function localeFilename(base: string, locale?: string): string {
  return locale ? `${base}_${locale}.json` : `${base}.json`;
}

export function parseLocaleFilename(filename: string): {
  base: string;
  locale?: string;
} {
  const stem = filename.replace(/\.json$/, "");
  const lastUnderscore = stem.lastIndexOf("_");
  if (lastUnderscore === -1) return { base: stem };
  const possibleLocale = stem.slice(lastUnderscore + 1);
  if (/^[a-z]{2,5}(-[a-z]{2,5})?$/.test(possibleLocale)) {
    return { base: stem.slice(0, lastUnderscore), locale: possibleLocale };
  }
  return { base: stem };
}

/**
 * The manifest of a pulled content directory, or null without one.
 *
 * Its keys are joined to `outputDir` to read, write and delete files, so a key
 * that points outside it (`../x`, an absolute path), as a hand-edited or
 * committed manifest can hold, is refused rather than followed.
 */
export async function loadManifest(outputDir: string): Promise<Manifest | null> {
  let manifest: Manifest;
  try {
    const raw = await fs.readFile(path.join(outputDir, ".manifest.json"), "utf-8");
    manifest = JSON.parse(raw) as Manifest;
  } catch {
    return null;
  }
  for (const key of Object.keys(manifest.documents ?? {})) {
    if (path.isAbsolute(key) || !isInsideDirectory(outputDir, path.join(outputDir, key))) {
      throw new CliError(
        `".manifest.json" lists "${key}", which is outside the content directory ${outputDir}. ` +
          `Remove that entry, or run 'payload-content clean' and pull again.`,
      );
    }
  }
  return manifest;
}

export async function saveManifest(outputDir: string, manifest: Manifest): Promise<void> {
  await fs.writeFile(
    path.join(outputDir, ".manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
}
