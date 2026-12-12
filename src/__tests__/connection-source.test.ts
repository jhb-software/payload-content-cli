import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";

const CLI_ENTRY = path.resolve("src/cli.ts");
const TSX_BIN = path.resolve("node_modules/.bin/tsx");

// A stand-in Payload server that records every request it receives.
let server: http.Server;
let serverUrl: string;
let requests: { url?: string; authorization?: string }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ user: { id: 1, email: "agent@example.com" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let cwd: string;
let home: string;

beforeEach(async () => {
  requests = [];
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "connection-source-"));
  home = await fs.mkdtemp(path.join(os.tmpdir(), "connection-source-home-"));
});

afterEach(async () => {
  await fs.rm(cwd, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
});

async function writeProfiles(profiles: Record<string, unknown>) {
  await fs.mkdir(path.join(home, ".payload-content"), { recursive: true });
  await fs.writeFile(
    path.join(home, ".payload-content", "profiles.json"),
    JSON.stringify(profiles),
  );
}

/** Run the CLI in `cwd` with only the given connection variables set. */
function runCLI(
  args: string[],
  env: Record<string, string> = {},
): Promise<{ status: number | null; output: string }> {
  // Async, so the in-process server above can answer while the CLI runs.
  return new Promise((resolve) => {
    const child = spawn(TSX_BIN, [CLI_ENTRY, ...args], {
      cwd,
      env: { PATH: process.env.PATH ?? "", HOME: home, ...env },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (status) => resolve({ status, output }));
  });
}

describe("where the CLI takes its connection from", () => {
  it("refuses to use a URL from .env with an API key from the shell", async () => {
    await fs.writeFile(path.join(cwd, ".env"), `PAYLOAD_URL=${serverUrl}\n`);

    const result = await runCLI(["me"], { PAYLOAD_API_KEY: "shell-key" });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("PAYLOAD_API_KEY");
    expect(result.output).toContain(".env");
    expect(requests).toEqual([]);
  });

  it("refuses to use a URL from the shell with a profile's API key", async () => {
    await writeProfiles({ prod: { payloadUrl: "http://prod.invalid", apiKey: "prod-key" } });

    const result = await runCLI(["me", "--profile", "prod"], { PAYLOAD_URL: serverUrl });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("PAYLOAD_API_KEY");
    expect(requests).toEqual([]);
  });

  it("runs commands that need no server with only half a connection set", async () => {
    const result = await runCLI(["status"], { PAYLOAD_URL: serverUrl });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("No content directory found");
  });

  it("doesn't run the profile's credential command when the shell sets the connection", async () => {
    await writeProfiles({
      broken: { payloadUrl: "http://prod.invalid", credentialCommand: "false" },
    });

    const result = await runCLI(["me", "--profile", "broken"], {
      PAYLOAD_URL: serverUrl,
      PAYLOAD_API_KEY: "shell-key",
    });

    expect(result.status, result.output).toBe(0);
    expect(requests.map((r) => r.authorization)).toEqual(["api-keys API-Key shell-key"]);
  });

  it("refuses to send the API key over plain http to a public host", async () => {
    const result = await runCLI(["me"], {
      PAYLOAD_URL: "http://cms.example.com",
      PAYLOAD_API_KEY: "shell-key",
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("https://cms.example.com");
  });

  it("uses a URL and API key that both come from .env", async () => {
    await fs.writeFile(
      path.join(cwd, ".env"),
      `PAYLOAD_URL=${serverUrl}\nPAYLOAD_API_KEY=dotenv-key\n`,
    );

    const result = await runCLI(["me"]);

    expect(result.status, result.output).toBe(0);
    expect(requests.map((r) => r.authorization)).toEqual(["api-keys API-Key dotenv-key"]);
  });

  it("uses the shell's URL and API key over a complete .env", async () => {
    await fs.writeFile(
      path.join(cwd, ".env"),
      "PAYLOAD_URL=http://dotenv.invalid\nPAYLOAD_API_KEY=dotenv-key\nPAYLOAD_AUTH_COLLECTION=dotenv-auth\n",
    );

    const result = await runCLI(["me"], { PAYLOAD_URL: serverUrl, PAYLOAD_API_KEY: "shell-key" });

    expect(result.status, result.output).toBe(0);
    expect(requests.map((r) => r.authorization)).toEqual(["api-keys API-Key shell-key"]);
  });
});
