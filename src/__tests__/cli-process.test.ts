import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const hasRemoteEnv = Boolean(process.env.PAYLOAD_URL && process.env.PAYLOAD_API_KEY);

// In CI the integration env must be present — a broken env wiring must fail
// the build, not silently skip the whole remote suite.
if (process.env.CI_REQUIRE_INTEGRATION === "1" && !hasRemoteEnv) {
  throw new Error(
    "CI_REQUIRE_INTEGRATION=1 is set but PAYLOAD_URL/PAYLOAD_API_KEY are missing — remote CLI tests would be silently skipped.",
  );
}

const CONTENT_DIR = path.resolve("content-cli-process-test");
const CLI_ENTRY = path.resolve("src/cli.ts");
const TSX_BIN = path.resolve("node_modules/.bin/tsx");

function runCLI(args: string[]): SpawnSyncReturns<string> {
  return spawnSync(TSX_BIN, [CLI_ENTRY, ...args], {
    encoding: "utf-8",
    env: {
      // Fake baseline env so local-only tests (lexical, arg validation) reach
      // their assertions instead of failing the early "missing env vars" check.
      // Remote tests gate on real env via hasRemoteEnv and override these.
      PAYLOAD_URL: "https://payload.invalid",
      PAYLOAD_API_KEY: "fake-key-for-local-tests",
      ...process.env,
      PAYLOAD_OUTPUT_DIR: CONTENT_DIR,
    },
  });
}

async function cleanup() {
  await fs.rm(CONTENT_DIR, { recursive: true, force: true });
}

describe.skipIf(!hasRemoteEnv)("cli (remote)", () => {
  beforeAll(async () => {
    await cleanup();
    const result = runCLI(["pull"]);
    expect(result.status, result.stderr).toBe(0);
  });

  afterAll(cleanup);

  it("push exits with code 2 on conflict", async () => {
    const dir = path.join(CONTENT_DIR, "collections", "posts");
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
    expect(files.length).toBeGreaterThan(0);
    const target = path.join(dir, files[0]);

    const raw = await fs.readFile(target, "utf-8");
    const doc = JSON.parse(raw);
    doc.title = `Local edit ${Date.now()}`;
    await fs.writeFile(target, JSON.stringify(doc, null, 2));

    // Simulate a remote change by patching the manifest's pulled timestamp
    const manifestPath = path.join(CONTENT_DIR, ".manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
    const key = path.relative(CONTENT_DIR, target);
    if (manifest.documents[key]?.updatedAt) {
      manifest.documents[key].updatedAt = "1970-01-01T00:00:00.000Z";
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    }

    const result = runCLI(["push", target]);
    expect(result.status).toBe(2);
    expect(result.stderr + result.stdout).toMatch(/CONFLICT/);
    expect(result.stderr + result.stdout).toMatch(/Local file:/);
  });

  it("diff prints the legend when there are changes", async () => {
    const result = runCLI(["diff"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /Legend: L> push, <R pull, !! conflict, \+L local-only, \+R remote-only/,
    );
  });

  it("pull prunes clean orphans but preserves locally-edited ones", async () => {
    // Start clean and pull localized — produces _en/_de files
    await cleanup();
    const localized = runCLI(["pull", "--collections", "posts", "--locale", "en"]);
    expect(localized.status, localized.stderr).toBe(0);

    const dir = path.join(CONTENT_DIR, "collections", "posts");
    const enFiles = (await fs.readdir(dir)).filter((f) => f.endsWith("_en.json"));
    expect(enFiles.length).toBeGreaterThan(1);

    // Locally edit one file before the next pull
    const edited = path.join(dir, enFiles[0]);
    const raw = await fs.readFile(edited, "utf-8");
    const doc = JSON.parse(raw);
    doc.title = `local edit ${Date.now()}`;
    await fs.writeFile(edited, JSON.stringify(doc, null, 2));

    // Re-pull without --locale; expect prune + preserve
    const repulled = runCLI(["pull", "--collections", "posts"]);
    expect(repulled.status, repulled.stderr).toBe(0);
    expect(repulled.stdout).toMatch(/Removed \d+ orphan file/);
    expect(repulled.stdout).toMatch(/Kept 1 orphan file/);

    // Clean orphans (non-edited) gone, edited orphan preserved
    const remaining = (await fs.readdir(dir)).filter((f) => f.endsWith("_en.json"));
    expect(remaining).toEqual([enFiles[0]]);
  });

  it("status warns about Payload-ID-shaped orphan files", async () => {
    // Cause orphans by re-pulling with --draft (writes single-locale files,
    // unsetting manifest entries for any locale files from the prior pull —
    // but only if the prior pull was localized). Without that, we synthesize
    // an orphan by dropping an ID-shaped file into the dir.
    const orphan = path.join(
      CONTENT_DIR,
      "collections",
      "posts",
      "0123456789abcdef01234567_en.json",
    );
    await fs.writeFile(orphan, JSON.stringify({ title: "orphan" }, null, 2));

    const result = runCLI(["status"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Payload-ID-shaped names/);

    await fs.rm(orphan, { force: true });
  });

  // `--json` exists so an agent can consume these commands without scraping
  // human prose. That only holds if stdout is *nothing but* the payload, so
  // every assertion below parses stdout whole rather than matching a substring.
  describe("--json", () => {
    it("status emits the change sets as JSON", () => {
      const result = runCLI(["status", "--json"]);
      expect(result.status).toBe(0);

      const parsed = JSON.parse(result.stdout);
      expect(parsed).toMatchObject({
        modified: expect.any(Array),
        added: expect.any(Array),
        deleted: expect.any(Array),
      });
    });

    it("diff emits the comparison as JSON", () => {
      const result = runCLI(["diff", "--json"]);
      expect(result.status).toBe(0);

      const parsed = JSON.parse(result.stdout);
      expect(parsed).toMatchObject({
        localOnly: expect.any(Array),
        remoteModified: expect.any(Array),
        localModified: expect.any(Array),
        bothModified: expect.any(Array),
      });
    });

    it("pull keeps progress off stdout so the summary stays parseable", () => {
      const result = runCLI(["pull", "--collections", "posts", "--json"]);
      expect(result.status, result.stderr).toBe(0);

      const parsed = JSON.parse(result.stdout);
      expect(parsed.documents).toBeGreaterThan(0);
      expect(parsed.collections).toContain("posts");

      // The human progress lines still have to go somewhere — stderr — or the
      // command becomes unobservable when scripted.
      expect(result.stderr).toMatch(/Connecting to/);
      expect(result.stdout).not.toMatch(/Connecting to/);
    });

    it("push reports counts as JSON and still signals conflicts via exit code", async () => {
      const dir = path.join(CONTENT_DIR, "collections", "posts");
      const files = (await fs.readdir(dir)).filter(
        (f) => f.endsWith(".json") && !f.startsWith("_"),
      );
      const target = path.join(dir, files[0]);

      const raw = await fs.readFile(target, "utf-8");
      const doc = JSON.parse(raw);
      doc.title = `Local edit ${Date.now()}`;
      await fs.writeFile(target, JSON.stringify(doc, null, 2));

      const manifestPath = path.join(CONTENT_DIR, ".manifest.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
      const key = path.relative(CONTENT_DIR, target);
      manifest.documents[key].updatedAt = "1970-01-01T00:00:00.000Z";
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

      const result = runCLI(["push", target, "--json"]);
      expect(result.status).toBe(2);

      const parsed = JSON.parse(result.stdout);
      expect(parsed.conflicts).toBe(1);
      expect(parsed.pushed).toBe(0);
    });
  });

  it("find --locale leaves an untranslated field empty instead of showing the default locale's text", () => {
    const created = runCLI([
      "create",
      "posts",
      "--locale",
      "en",
      "--data",
      JSON.stringify({ title: "English title", slug: `find-fallback-${Date.now()}` }),
    ]);
    expect(created.status, created.stderr).toBe(0);
    const id = JSON.parse(created.stdout).id as string;
    try {
      const german = runCLI(["find", "posts", id, "--locale", "de"]);
      const withFallback = runCLI([
        "find",
        "posts",
        id,
        "--locale",
        "de",
        "--fallback-locale",
        "en",
      ]);

      expect(JSON.parse(german.stdout).title ?? null).toBeNull();
      expect(JSON.parse(withFallback.stdout).title).toBe("English title");
    } finally {
      runCLI(["delete", "posts", id]);
    }
  });

  it("refuses an unknown locale instead of answering in the default one", () => {
    const result = runCLI(["find", "posts", "--locale", "fr", "--limit", "1"]);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/Unknown locale "fr"\. Use one of: en, de/);
  });
});

describe("cli (local-only)", () => {
  it("find --where with invalid JSON exits 1 with a clear message", () => {
    const result = runCLI(["find", "posts", "--where", "title=Welcome"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--where must be valid JSON/);
  });

  it("pull names the all-locales value the user typed when refusing it", () => {
    const result = runCLI(["pull", "--locale", "en", "*"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--locale "\*" is not supported/);
  });
});

// `profile add` mutates ~/.payload-content/profiles.json, so each test
// gets its own HOME so we don't clobber the developer's real profiles.
function runProfileAddCLI(args: string[], home: string): SpawnSyncReturns<string> {
  return spawnSync(TSX_BIN, [CLI_ENTRY, "profile", "add", ...args], {
    encoding: "utf-8",
    env: { ...process.env, HOME: home },
  });
}

// `script` gives the CLI a terminal, as a person running it has; the util-linux
// flags it takes here are Linux-only.
const hasPty = process.platform === "linux" && spawnSync("script", ["--version"]).status === 0;

describe.skipIf(!hasPty)("cli in a terminal", () => {
  it("shows the clean confirmation prompt without escape codes as text", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "cli-pty-"));
    try {
      const result = spawnSync("script", ["-qec", `${TSX_BIN} ${CLI_ENTRY} clean`, "/dev/null"], {
        cwd,
        input: "n\n",
        encoding: "utf-8",
        env: { ...process.env, PAYLOAD_OUTPUT_DIR: path.join(cwd, "content") },
      });
      expect(result.stdout).toContain("Continue? (y/N)");
      expect(result.stdout).toContain("Aborted.");
      expect(result.stdout).not.toContain("\\u001b");
      expect(result.stdout).not.toContain("\\u000d");
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
});

describe("cli profile add (validation)", () => {
  let home: string;

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "cli-profile-add-"));
  });

  afterAll(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it("rejects --api-key together with --credential-command", () => {
    const result = runProfileAddCLI(
      ["p", "--url", "https://x", "--api-key", "k", "--credential-command", "echo k"],
      home,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--api-key and --credential-command are mutually exclusive/);
  });

  it("rejects --keychain together with --credential-command", () => {
    const result = runProfileAddCLI(
      ["p", "--url", "https://x", "--keychain", "--credential-command", "echo k"],
      home,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--keychain and --credential-command are mutually exclusive/);
  });

  it("rejects --keychain-prompt without --keychain", () => {
    const result = runProfileAddCLI(
      ["p", "--url", "https://x", "--api-key", "k", "--keychain-prompt"],
      home,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--keychain-prompt requires --keychain/);
  });

  it.skipIf(process.platform !== "darwin")(
    "rejects --keychain without --api-key to seed it",
    () => {
      const result = runProfileAddCLI(["p", "--url", "https://x", "--keychain"], home);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/--keychain requires --api-key/);
    },
  );

  it("rejects an add with no fields at all", () => {
    const result = runProfileAddCLI(["p"], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/provide at least one of/);
  });
});
