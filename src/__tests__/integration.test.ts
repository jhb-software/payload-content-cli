import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { loadConfig, requireRemoteConfig } from "../config.js";
import { PayloadClient } from "../client.js";
import { pull } from "../pull.js";
import { push } from "../push.js";
import { diff } from "../diff.js";
import { status } from "../status.js";
import { contentHash, loadManifest } from "../manifest.js";

const hasRemoteEnv = Boolean(process.env.PAYLOAD_URL && process.env.PAYLOAD_API_KEY);

// In CI the integration env must be present — a broken env wiring must fail
// the build, not silently skip the whole integration suite.
if (process.env.CI_REQUIRE_INTEGRATION === "1" && !hasRemoteEnv) {
  throw new Error(
    "CI_REQUIRE_INTEGRATION=1 is set but PAYLOAD_URL/PAYLOAD_API_KEY are missing — integration tests would be silently skipped.",
  );
}

const CONTENT_DIR = path.resolve("content-integration-test");

function getConfig() {
  const config = loadConfig({ outputDir: CONTENT_DIR });
  requireRemoteConfig(config);
  return config;
}

async function cleanup() {
  await fs.rm(CONTENT_DIR, { recursive: true, force: true });
}

async function readJsonDir(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir);
  return entries.filter((f) => f.endsWith(".json") && !f.startsWith("_"));
}

async function readJson(filePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(filePath, "utf-8"));
}

// ─── Setup & teardown ──────────────────────────────────────────────────────

describe.skipIf(!hasRemoteEnv)("integration", () => {
  let config: ReturnType<typeof getConfig>;

  beforeAll(async () => {
    config = getConfig();
    const client = new PayloadClient(config);
    const access = await client.getAccess();
    expect(access.collections.length).toBeGreaterThan(0);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
  });

  // ─── Pull ──────────────────────────────────────────────────────────────────

  describe("pull", () => {
    beforeAll(async () => {
      await cleanup();
      await pull(config, {});
    });

    it("never deletes a file outside the content directory that a tampered manifest lists", async () => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), "pcc-outside-"));
      const victim = path.join(outside, "notes.txt");
      const content = "keep me\n";
      await fs.writeFile(victim, content);
      const manifestPath = path.join(CONTENT_DIR, ".manifest.json");
      const pulled = await fs.readFile(manifestPath, "utf-8");
      const manifest = JSON.parse(pulled);
      manifest.documents[path.relative(CONTENT_DIR, victim)] = {
        hash: contentHash(content),
        updatedAt: null,
      };
      await fs.writeFile(manifestPath, JSON.stringify(manifest));

      try {
        await expect(pull(config, {})).rejects.toThrow(/outside the content directory/);
        expect(await fs.readFile(victim, "utf-8")).toBe(content);
      } finally {
        await fs.writeFile(manifestPath, pulled);
        await fs.rm(outside, { recursive: true, force: true });
      }
    });

    it("creates collection directories with documents", async () => {
      const postFiles = await readJsonDir(path.join(CONTENT_DIR, "collections", "posts"));
      expect(postFiles).toHaveLength(5);
    });

    it("creates global directories with data files", async () => {
      const globalFile = path.join(CONTENT_DIR, "globals", "site-settings", "site-settings.json");
      const globalContent = await readJson(globalFile);
      expect(globalContent.siteName).toBe("My Test Site");
    });

    it("writes _schema.json with field definitions for collections", async () => {
      const schema = await readJson(path.join(CONTENT_DIR, "collections", "posts", "_schema.json"));
      expect(schema.slug).toBe("posts");

      const fields = schema.fields as Array<{ name: string; type: string }>;
      const titleField = fields.find((f) => f.name === "title");
      expect(titleField).toBeDefined();
      expect(titleField!.type).toBe("text");
    });

    it("marks virtual fields in schema", async () => {
      const schema = await readJson(path.join(CONTENT_DIR, "collections", "pages", "_schema.json"));
      const fields = schema.fields as Array<{
        name: string;
        virtual?: boolean;
      }>;

      const pathField = fields.find((f) => f.name === "path");
      expect(pathField?.virtual).toBe(true);

      const breadcrumbsField = fields.find((f) => f.name === "breadcrumbs");
      expect(breadcrumbsField?.virtual).toBe(true);

      const titleField = fields.find((f) => f.name === "title");
      expect(titleField?.virtual).toBeUndefined();
    });

    it("writes _schema.json for globals", async () => {
      const schema = await readJson(
        path.join(CONTENT_DIR, "globals", "site-settings", "_schema.json"),
      );
      expect(schema.slug).toBe("site-settings");
    });

    it("writes _jsonschema.json for collections and globals", async () => {
      const collSchema = await readJson(
        path.join(CONTENT_DIR, "collections", "posts", "_jsonschema.json"),
      );
      expect(collSchema.$schema).toBe("http://json-schema.org/draft-07/schema#");
      expect(collSchema.title).toBe("posts");
      const collProps = collSchema.properties as Record<string, unknown>;
      expect(collProps.title).toBeDefined();
      expect(collProps.$schema).toBeDefined();

      const globSchema = await readJson(
        path.join(CONTENT_DIR, "globals", "site-settings", "_jsonschema.json"),
      );
      expect(globSchema.title).toBe("site-settings");
    });

    it("does not include jsonSchema inside _schema.json", async () => {
      const schema = await readJson(path.join(CONTENT_DIR, "collections", "posts", "_schema.json"));
      expect(schema.jsonSchema).toBeUndefined();
    });

    it("adds $schema reference to pulled documents", async () => {
      const postFiles = await readJsonDir(path.join(CONTENT_DIR, "collections", "posts"));
      const post = await readJson(path.join(CONTENT_DIR, "collections", "posts", postFiles[0]));
      expect(post.$schema).toBe("./_jsonschema.json");

      const global = await readJson(
        path.join(CONTENT_DIR, "globals", "site-settings", "site-settings.json"),
      );
      expect(global.$schema).toBe("./_jsonschema.json");
    });

    it("writes _localization.json with locale config", async () => {
      const loc = await readJson(path.join(CONTENT_DIR, "_localization.json"));
      expect(loc.locales).toEqual(["en", "de"]);
      expect(loc.defaultLocale).toBe("en");
    });

    it("stores relationships as IDs at depth=0", async () => {
      const postFiles = await readJsonDir(path.join(CONTENT_DIR, "collections", "posts"));
      const post = await readJson(path.join(CONTENT_DIR, "collections", "posts", postFiles[0]));

      // author must be a string ID, not a populated object
      expect(post.author).toBeDefined();
      expect(typeof post.author).toBe("string");
    });

    it("writes manifest with hash and updatedAt for every document", async () => {
      const manifest = await loadManifest(CONTENT_DIR);
      expect(manifest).not.toBeNull();
      expect(manifest!.payloadUrl).toBe(config.payloadUrl);

      const docKeys = Object.keys(manifest!.documents);
      expect(docKeys.length).toBeGreaterThanOrEqual(14); // 5 posts + 6 pages + 3 categories + 1 user + globals

      for (const [key, entry] of Object.entries(manifest!.documents)) {
        expect(entry.hash).toMatch(/^[0-9a-f]{16}$/);
        expect(key).toMatch(/\.(json)$/);
        // updatedAt can be null for some system docs but should exist
        expect("updatedAt" in entry).toBe(true);
      }
    });

    it("skips internal Payload collections", async () => {
      const collectionsDir = path.join(CONTENT_DIR, "collections");
      const dirs = await fs.readdir(collectionsDir);
      expect(dirs).not.toContain("payload-locked-documents");
      expect(dirs).not.toContain("payload-preferences");
      expect(dirs).not.toContain("payload-migrations");
    });
  });

  // ─── Status ────────────────────────────────────────────────────────────────

  describe("status", () => {
    beforeAll(async () => {
      await cleanup();
      await pull(config, {});
    });

    it("reports no changes on a fresh pull", async () => {
      const result = await status(config);
      expect(result!.modified).toHaveLength(0);
      expect(result!.added).toHaveLength(0);
      expect(result!.deleted).toHaveLength(0);
    });

    it("detects a modified document", async () => {
      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);
      const filePath = path.join(postsDir, files[0]);

      const content = await readJson(filePath);
      content.title = "MODIFIED BY TEST";
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");

      const result = await status(config);
      expect(result!.modified.length).toBe(1);
      expect(result!.modified[0]).toContain("posts/");
    });

    it("detects an added document", async () => {
      const newFile = path.join(CONTENT_DIR, "collections", "posts", "test-new-status.json");
      await fs.writeFile(newFile, JSON.stringify({ title: "New" }, null, 2) + "\n");

      const result = await status(config);
      expect(result!.added.length).toBeGreaterThanOrEqual(1);
      expect(result!.added.some((a) => a.includes("test-new-status"))).toBe(true);

      await fs.unlink(newFile);
    });

    it("detects a deleted document", async () => {
      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);
      const filePath = path.join(postsDir, files[files.length - 1]);

      // Remember the file content for restoration
      const backup = await fs.readFile(filePath, "utf-8");
      await fs.unlink(filePath);

      const result = await status(config);
      expect(result!.deleted.length).toBeGreaterThanOrEqual(1);

      // Restore
      await fs.writeFile(filePath, backup);
    });

    it("returns null when no manifest exists", async () => {
      const noManifestConfig = loadConfig({ outputDir: "/tmp/no-manifest" });
      const result = await status(noManifestConfig);
      expect(result).toBeNull();
    });
  });

  // ─── Push ──────────────────────────────────────────────────────────────────

  describe("push", () => {
    beforeAll(async () => {
      await cleanup();
      await pull(config, {});
    });

    it("updates an existing document and verifies via API", async () => {
      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);
      const filePath = path.join(postsDir, files[0]);

      const content = await readJson(filePath);
      const originalTitle = content.title;
      const testTitle = `Integration Push Test ${Date.now()}`;
      content.title = testTitle;
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");

      await push(config, { files: [filePath], force: true });

      // Verify the change landed in Payload
      const client = new PayloadClient(config);
      const doc = await client.getDoc("posts", content.id as string);
      expect(doc.title).toBe(testTitle);

      // Restore
      content.title = originalTitle;
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");
      await push(config, { files: [filePath], force: true });
    });

    it("creates a new document from a local file", async () => {
      const newFile = path.join(CONTENT_DIR, "collections", "categories", "test-push-create.json");
      await fs.writeFile(
        newFile,
        JSON.stringify(
          {
            name: "Push Create Test",
            slug: "push-create-test",
            description: "Created by integration test",
          },
          null,
          2,
        ) + "\n",
      );

      await push(config, { files: [newFile], force: true });

      // Verify via API
      const client = new PayloadClient(config);
      const response = await client.getCollectionDocs("categories", {
        limit: 100,
      });
      const created = response.docs.find(
        (d) => (d as Record<string, unknown>).slug === "push-create-test",
      ) as Record<string, unknown> | undefined;
      expect(created).toBeDefined();
      expect(created!.name).toBe("Push Create Test");

      // Cleanup remote
      if (created) {
        const deleteUrl = `${config.payloadUrl!.replace(/\/$/, "")}/api/categories/${created.id}`;
        await fetch(deleteUrl, {
          method: "DELETE",
          headers: {
            Authorization: `${config.authCollection} API-Key ${config.apiKey}`,
          },
        });
      }
      await fs.unlink(newFile);
    });

    it("updates a global", async () => {
      const globalFile = path.join(CONTENT_DIR, "globals", "site-settings", "site-settings.json");
      const content = await readJson(globalFile);
      const originalName = content.siteName;
      const testName = `Push Global Test ${Date.now()}`;
      content.siteName = testName;
      await fs.writeFile(globalFile, JSON.stringify(content, null, 2) + "\n");

      await push(config, { files: [globalFile], force: true });

      const client = new PayloadClient(config);
      const doc = await client.getGlobal("site-settings");
      expect(doc.siteName).toBe(testName);

      // Restore
      content.siteName = originalName;
      await fs.writeFile(globalFile, JSON.stringify(content, null, 2) + "\n");
      await push(config, { files: [globalFile], force: true });
    });

    it("updates the manifest after successful push", async () => {
      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);
      const filePath = path.join(postsDir, files[0]);

      const content = await readJson(filePath);
      content.title = `Manifest Update Test ${Date.now()}`;
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");

      // Before push, status shows modified
      const beforeStatus = await status(config);
      expect(beforeStatus!.modified.length).toBeGreaterThanOrEqual(1);

      await push(config, { files: [filePath], force: true });

      // After push, manifest is updated — but note the file content still differs
      // from what the server returns (we wrote it, server may add fields)
      const manifest = await loadManifest(CONTENT_DIR);
      const key = Object.keys(manifest!.documents).find((k) =>
        k.includes(files[0].replace(".json", "")),
      );
      expect(key).toBeDefined();
      expect(manifest!.documents[key!].updatedAt).toBeTruthy();
    });

    it("does not modify remote data in dry-run mode", async () => {
      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);
      const filePath = path.join(postsDir, files[0]);

      const content = await readJson(filePath);
      const client = new PayloadClient(config);
      const beforeDoc = await client.getDoc("posts", content.id as string);

      content.title = "DRY RUN SHOULD NOT APPEAR";
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");

      await push(config, { files: [filePath], dryRun: true });

      const afterDoc = await client.getDoc("posts", content.id as string);
      expect(afterDoc.title).toBe(beforeDoc.title);

      // Restore file
      content.title = beforeDoc.title;
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");
    });
  });

  // ─── Draft round trip ──────────────────────────────────────────────────────

  describe("draft round trip", () => {
    let postId: string;
    let filePath: string;
    const client = () => new PayloadClient(config);

    beforeAll(async () => {
      const docs = await client().getCollectionDocs("posts", { limit: 1, depth: 0 });
      postId = docs.docs[0].id as string;
      // An unpublished draft, newer than what is live: what agents leave behind.
      await client().updateDoc(
        "posts",
        postId,
        { excerpt: `draft ${Date.now()}` },
        { draft: true },
      );
      await cleanup();
      await pull(config, { collections: ["posts"], draft: true });
      filePath = path.join(CONTENT_DIR, "collections", "posts", `${postId}.json`);
    });

    it("diff shows no conflict for a document pulled as a draft", async () => {
      const result = await diff(config);

      expect(result.unchanged).toContain(`collections/posts/${postId}.json`);
    });

    it("push --draft saves an edit to a document with an unpublished draft", async () => {
      const content = await readJson(filePath);
      content.excerpt = `edited draft ${Date.now()}`;
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");

      const result = await push(config, { files: [filePath], draft: true });

      expect(result.conflicts).toBe(0);
      const stored = await client().getDoc("posts", postId, { draft: true });
      expect(stored.excerpt).toBe(content.excerpt);
    });

    it("push --dry-run reports the conflict a real push would hit", async () => {
      await client().updateDoc(
        "posts",
        postId,
        { excerpt: `remote ${Date.now()}` },
        { draft: true },
      );
      const content = await readJson(filePath);
      content.excerpt = `local ${Date.now()}`;
      await fs.writeFile(filePath, JSON.stringify(content, null, 2) + "\n");

      const result = await push(config, { files: [filePath], draft: true, dryRun: true });

      expect(result.conflicts).toBe(1);
    });
  });

  describe("locale round trip", () => {
    let postId: string;
    const file = (locale: string) =>
      path.join(CONTENT_DIR, "collections", "posts", `${postId}_${locale}.json`);

    async function edit(locale: string) {
      const content = await readJson(file(locale));
      content.excerpt = `${locale} ${Date.now()}`;
      await fs.writeFile(file(locale), JSON.stringify(content, null, 2) + "\n");
    }

    beforeAll(async () => {
      const client = new PayloadClient(config);
      const slug = `round-trip-${Date.now()}`;
      const post = await client.createDoc("posts", { title: "Title", slug }, { locale: "en" });
      postId = post.id as string;
      await client.updateDoc("posts", postId, { title: "Titel", slug }, { locale: "de" });
      await cleanup();
      await pull(config, {
        collections: ["posts"],
        locales: ["en", "de"],
        where: { id: { equals: postId } },
      });
    });

    afterAll(async () => {
      await new PayloadClient(config).deleteDoc("posts", postId);
    });

    it("pushes edits to two locales of one document in one run", async () => {
      await edit("en");
      await edit("de");

      const result = await push(config, { files: [file("en"), file("de")] });

      expect(result.conflicts).toBe(0);
    });

    it("doesn't show a pushed locale's sibling as changed remotely", async () => {
      await edit("en");
      await push(config, { files: [file("en")] });

      const result = await diff(config);

      expect(result.remoteModified).not.toContain(`collections/posts/${postId}_de.json`);
      expect(result.unchanged).toContain(`collections/posts/${postId}_de.json`);
    });

    it("doesn't let a sibling locale file undo a pushed change to a field the locales share", async () => {
      const en = await readJson(file("en"));
      en.status = en.status === "published" ? "draft" : "published";
      await fs.writeFile(file("en"), JSON.stringify(en, null, 2) + "\n");
      await push(config, { files: [file("en")] });
      await edit("de");

      const result = await push(config, { files: [file("de")] });

      expect(result.conflicts).toBe(1);
      const remote = await new PayloadClient(config).getDoc("posts", postId, { locale: "de" });
      expect(remote.status).toBe(en.status);
    });
  });

  describe("draft locale round trip", () => {
    let postId: string;
    const file = (locale: string) =>
      path.join(CONTENT_DIR, "collections", "posts", `${postId}_${locale}.json`);

    beforeAll(async () => {
      const client = new PayloadClient(config);
      const slug = `draft-round-trip-${Date.now()}`;
      const post = await client.createDoc(
        "posts",
        { title: "Title", slug, _status: "published" },
        { locale: "en" },
      );
      postId = post.id as string;
      await client.updateDoc("posts", postId, { title: "Titel", slug }, { locale: "de" });
    });

    afterAll(async () => {
      await new PayloadClient(config).deleteDoc("posts", postId);
    });

    async function pullAndDraftPushEn(
      pullDraft: boolean,
      change = (en: Record<string, unknown>) => {
        en.excerpt = `en ${Date.now()}`;
      },
    ) {
      await new PayloadClient(config).updateDoc(
        "posts",
        postId,
        { _status: "published" },
        { locale: "en" },
      );
      await cleanup();
      await pull(config, {
        collections: ["posts"],
        locales: ["en", "de"],
        where: { id: { equals: postId } },
        draft: pullDraft,
      });
      const en = await readJson(file("en"));
      change(en);
      await fs.writeFile(file("en"), JSON.stringify(en, null, 2) + "\n");
      await push(config, { files: [file("en")], draft: true });
      return en;
    }

    it("keeps a sibling pulled as published in sync after a draft push of a localized edit", async () => {
      await pullAndDraftPushEn(false);

      const result = await diff(config);

      expect(result.unchanged).toContain(`collections/posts/${postId}_de.json`);
    });

    it("doesn't let a sibling pulled as published undo a draft push to a shared field", async () => {
      const en = await pullAndDraftPushEn(false, (doc) => {
        doc.status = doc.status === "published" ? "draft" : "published";
      });
      const de = await readJson(file("de"));
      de.excerpt = `de ${Date.now()}`;
      await fs.writeFile(file("de"), JSON.stringify(de, null, 2) + "\n");

      const result = await push(config, { files: [file("de")], draft: true });

      expect(result.conflicts).toBe(1);
      const remote = await new PayloadClient(config).getDoc("posts", postId, {
        locale: "de",
        draft: true,
      });
      expect(remote.status).toBe(en.status);
    });

    it("keeps a sibling pulled as a draft in sync after a draft push of a localized edit", async () => {
      await pullAndDraftPushEn(true);

      const result = await diff(config);

      expect(result.unchanged).toContain(`collections/posts/${postId}_de.json`);
    });
  });

  describe("untranslated locale round trip", () => {
    it("answers a write in a locale with that locale's own values", async () => {
      const client = new PayloadClient(config);
      const post = await client.createDoc(
        "posts",
        { title: "English title", slug: `own-values-${Date.now()}` },
        { locale: "en" },
      );
      const id = post.id as string;
      try {
        const answer = await client.updateDoc(
          "posts",
          id,
          { excerpt: "Kurz" },
          { locale: "de", draft: true },
        );

        expect(answer.excerpt).toBe("Kurz");
        expect(answer.title ?? null).toBeNull();
      } finally {
        await client.deleteDoc("posts", id);
      }
    });

    it("doesn't push the default locale's text into a locale that lacks it", async () => {
      const client = new PayloadClient(config);
      const post = await client.createDoc(
        "posts",
        { title: "English title", slug: `untranslated-${Date.now()}`, excerpt: "English excerpt" },
        { locale: "en" },
      );
      const id = post.id as string;
      try {
        await cleanup();
        await pull(config, {
          collections: ["posts"],
          locales: ["de"],
          where: { id: { equals: id } },
        });
        const file = path.join(CONTENT_DIR, "collections", "posts", `${id}_de.json`);
        const content = await readJson(file);
        content.title = "Deutscher Titel";
        content.slug = `deutscher-titel-${Date.now()}`;
        await fs.writeFile(file, JSON.stringify(content, null, 2) + "\n");

        await push(config, { files: [file] });

        const de = await client.getDoc("posts", id, { locale: "de", fallbackLocale: "none" });
        expect(de.title).toBe("Deutscher Titel");
        expect(de.excerpt ?? null).toBeNull();
      } finally {
        await client.deleteDoc("posts", id);
      }
    });
  });

  // ─── Schema endpoint ──────────────────────────────────────────────────────

  describe("schema endpoint", () => {
    it("returns custom endpoints registered on the Payload instance", async () => {
      const client = new PayloadClient(config);
      const schema = (await client.getSchema()) as {
        endpoints?: {
          path: string;
          method: string;
        }[];
      } | null;

      expect(schema).not.toBeNull();
      expect(schema!.endpoints).toBeDefined();
      expect(Array.isArray(schema!.endpoints)).toBe(true);

      // The example project registers /example-plugin/stats (GET) and /example-plugin/publish-all (POST)
      const stats = schema!.endpoints!.find((ep) => ep.path === "/api/example-plugin/stats");
      expect(stats).toBeDefined();
      expect(stats!.method).toBe("get");

      const publishAll = schema!.endpoints!.find(
        (ep) => ep.path === "/api/example-plugin/publish-all",
      );
      expect(publishAll).toBeDefined();
      expect(publishAll!.method).toBe("post");
    });

    it("excludes the plugin's own /schema endpoint from the list", async () => {
      const client = new PayloadClient(config);
      const schema = (await client.getSchema()) as {
        endpoints?: { path: string }[];
      } | null;

      const schemaEndpoint = schema!.endpoints!.find((ep) => ep.path === "/api/content-cli/schema");
      expect(schemaEndpoint).toBeUndefined();
    });

    it("exposes every collection and global the CLI considers readable", async () => {
      const client = new PayloadClient(config);
      const access = await client.getAccess();
      const schema = (await client.getSchema()) as {
        collections?: Record<string, unknown>;
        globals?: Record<string, unknown>;
      } | null;

      expect(schema).not.toBeNull();

      // The plugin treats a where-clause-restricted read as access (schema is
      // shape only); the CLI's getAccess is stricter and only counts literal
      // `read: true`. So CLI-readable ⊆ schema, but not the other direction.
      const schemaCollections = new Set(Object.keys(schema!.collections ?? {}));
      const schemaGlobals = new Set(Object.keys(schema!.globals ?? {}));

      for (const slug of access.collections) {
        expect(schemaCollections.has(slug)).toBe(true);
      }
      for (const slug of access.globals) {
        expect(schemaGlobals.has(slug)).toBe(true);
      }
    });

    it("excludes built-in Payload endpoints from the list", async () => {
      const client = new PayloadClient(config);
      const schema = (await client.getSchema()) as {
        endpoints?: {
          path: string;
          method: string;
        }[];
      } | null;

      expect(schema).not.toBeNull();
      const endpoints = schema!.endpoints!;

      // Built-in CRUD and auth routes that Payload merges at runtime
      const builtInSuffixes = [
        "/:id",
        "/count",
        "/login",
        "/logout",
        "/me",
        "/refresh-token",
        "/forgot-password",
        "/reset-password",
        "/unlock",
        "/init",
        "/first-register",
        "/verify/:id",
        "/access/:id?",
        "/versions",
        "/versions/:id",
        "/:id/duplicate",
      ];

      for (const endpoint of endpoints) {
        for (const suffix of builtInSuffixes) {
          expect(endpoint.path.endsWith(suffix)).toBe(false);
        }
      }
    });
  });

  // ─── Versions, restore, duplicate ────────────────────────────────────────────

  describe("versions", () => {
    let postId: string;
    let versionId: string;

    beforeAll(async () => {
      const client = new PayloadClient(config);
      // Pick a post to work with
      const docs = await client.getCollectionDocs("posts", {
        limit: 1,
        depth: 0,
      });
      postId = docs.docs[0].id as string;

      // Update it to generate a version (requires versions.drafts on the collection)
      await client.updateDoc("posts", postId, {
        excerpt: "version-test-original",
      });
      await client.updateDoc("posts", postId, {
        excerpt: "version-test-updated",
      });
    });

    it("lists versions for a collection", async () => {
      const client = new PayloadClient(config);
      const result = await client.getVersions("posts", {
        limit: 5,
        depth: 0,
      });

      expect(result.docs.length).toBeGreaterThan(0);
      const version = result.docs[0] as Record<string, unknown>;
      expect(version.id).toBeDefined();
      expect(version.parent).toBeDefined();
      expect(version.version).toBeDefined();

      // Save a version ID for later tests
      versionId = version.id as string;
    });

    it("gets a specific version by ID", async () => {
      const client = new PayloadClient(config);
      const version = await client.getVersion("posts", versionId, { depth: 0 });

      expect(version.id).toBe(versionId);
      expect(version.version).toBeDefined();
      const inner = version.version as Record<string, unknown>;
      expect(inner.title).toBeDefined();
    });

    it("restores a version", async () => {
      const client = new PayloadClient(config);

      // Find the version with the original excerpt
      const versions = await client.getVersions("posts", {
        depth: 0,
      });
      const originalVersion = (versions.docs as Record<string, unknown>[]).find(
        (v) =>
          ((v.version as Record<string, unknown>).excerpt as string) === "version-test-original",
      );
      expect(originalVersion).toBeDefined();

      const restored = await client.restoreVersion("posts", originalVersion!.id as string, {
        depth: 0,
      });
      expect(restored.excerpt).toBe("version-test-original");
    });
  });

  describe("duplicate", () => {
    it("duplicates a document", async () => {
      const client = new PayloadClient(config);
      const docs = await client.getCollectionDocs("posts", {
        limit: 1,
        depth: 0,
      });
      const original = docs.docs[0];
      const originalTitle = original.title as string;

      const duplicate = await client.duplicateDoc("posts", original.id as string, { depth: 0 });

      expect(duplicate.id).not.toBe(original.id);
      expect(duplicate.title).toContain(originalTitle);

      // Clean up
      await client.deleteDoc("posts", duplicate.id as string);
    });
  });

  // ─── Select with group sub-fields ─────────────────────────────────────────

  describe("select", () => {
    it("returns only selected group sub-field", async () => {
      const client = new PayloadClient(config);
      const docs = await client.getCollectionDocs("posts", {
        limit: 1,
        depth: 0,
        select: { meta: { title: true } },
      });

      const doc = docs.docs[0] as Record<string, unknown>;
      const meta = doc.meta as Record<string, unknown>;
      expect(meta.title).toBeDefined();
      expect(meta.description).toBeUndefined();
    });

    it("excludes a group sub-field while keeping others", async () => {
      const client = new PayloadClient(config);
      const docs = await client.getCollectionDocs("posts", {
        limit: 1,
        depth: 0,
        select: { meta: { description: false } },
      });

      const doc = docs.docs[0] as Record<string, unknown>;
      const meta = doc.meta as Record<string, unknown>;
      expect(meta.title).toBeDefined();
      expect(meta.description).toBeUndefined();
    });
  });

  // ─── Pull with locale ──────────────────────────────────────────────────────

  describe("pull with locale", () => {
    it("pulls a specific locale with locale-suffixed filenames", async () => {
      await cleanup();
      await pull(config, { locales: ["de"] });

      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);

      // Files should have _de suffix
      expect(files.every((f) => f.endsWith("_de.json"))).toBe(true);

      const post = await readJson(path.join(postsDir, files[0]));
      // Localized fields must be flat strings
      expect(typeof post.title).toBe("string");
    });

    it("pulls multiple locales creating separate files per locale", async () => {
      await cleanup();
      await pull(config, { locales: ["en", "de"] });

      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);

      const enFiles = files.filter((f) => f.endsWith("_en.json"));
      const deFiles = files.filter((f) => f.endsWith("_de.json"));
      expect(enFiles.length).toBeGreaterThan(0);
      expect(deFiles.length).toBeGreaterThan(0);
      expect(enFiles.length).toBe(deFiles.length);
    });

    it("records locale in document keys via filename suffix", async () => {
      await cleanup();
      await pull(config, { locales: ["de"] });

      const manifest = await loadManifest(CONTENT_DIR);
      const keys = Object.keys(manifest!.documents);
      expect(keys.every((k) => k.endsWith("_de.json"))).toBe(true);
    });

    it("omits locale from filenames and manifest keys when not specified", async () => {
      await cleanup();
      await pull(config, {});

      const postsDir = path.join(CONTENT_DIR, "collections", "posts");
      const files = await readJsonDir(postsDir);
      // No locale suffix
      expect(files.every((f) => !f.includes("_en.json") && !f.includes("_de.json"))).toBe(true);

      const manifest = await loadManifest(CONTENT_DIR);
      const keys = Object.keys(manifest!.documents);
      expect(keys.every((k) => !k.includes("_en.json") && !k.includes("_de.json"))).toBe(true);
    });
  });
}); // describe.skipIf
