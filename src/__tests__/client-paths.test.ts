import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { execFile } from "node:child_process";
import * as http from "node:http";
import * as path from "node:path";
import { promisify } from "node:util";
import type { AddressInfo } from "node:net";
import { PayloadClient } from "../client.js";

// A stand-in Payload server that records the path and query of every request.
let server: http.Server;
let client: PayloadClient;
let requested: string[] = [];
let baseUrl: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requested.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ id: 1, doc: { id: 1 }, docs: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = new PayloadClient({
    payloadUrl: baseUrl,
    apiKey: "key",
    authCollection: "api-keys",
    outputDir: "content",
  });
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  requested = [];
});

describe("ids and slugs in request paths", () => {
  it("keeps an id with slashes and dots inside the collection it addresses", async () => {
    await client.deleteDoc("posts", "../users/1");

    expect(requested).toEqual(["DELETE /api/posts/..%2Fusers%2F1"]);
  });

  it("doesn't let an id add query parameters", async () => {
    await client.getDoc("posts", "1?depth=10#x");

    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatch(/^GET \/api\/posts\/1%3Fdepth%3D10%23x(\?|$)/);
    expect(requested[0]).not.toContain("depth=10");
  });

  it("keeps a global slug to its own global", async () => {
    await client.getGlobal("../users");

    expect(requested[0]).toMatch(/^GET \/api\/globals\/..%2Fusers(\?|$)/);
  });

  it("refuses an id that can only mean a parent path", async () => {
    await expect(client.deleteDoc("posts", "..")).rejects.toThrow('".."');
    expect(requested).toEqual([]);
  });

  it("keeps a bulk update by --where to the collection it names", async () => {
    await promisify(execFile)(
      path.resolve("node_modules/.bin/tsx"),
      [
        path.resolve("src/cli.ts"),
        "update",
        "posts/../api-keys",
        "--where",
        '{"id":{"exists":true}}',
        "--data",
        '{"title":"x"}',
      ],
      { env: { ...process.env, PAYLOAD_URL: baseUrl, PAYLOAD_API_KEY: "key" } },
    );

    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatch(/^PATCH \/api\/posts%2F..%2Fapi-keys\?/);
    expect(decodeURIComponent(requested[0])).toContain("where[id][exists]=true");
  });
});
