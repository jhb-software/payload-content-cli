import { z } from "zod";
import dotenv from "dotenv";
import type { Profile } from "./profiles.js";
import { CliError } from "./errors.js";

const configSchema = z.object({
  payloadUrl: z.url().optional(),
  apiKey: z.string().min(1).optional(),
  authCollection: z.string().default("api-keys"),
  outputDir: z.string().default("content"),
  /** Why no connection could be used; raised once a command needs the server. */
  connectionProblem: z.string().optional(),
});

export type Config = z.infer<typeof configSchema>;

// Load .env into a separate bag rather than process.env, so each value's
// source stays known. Loaded lazily so importing this module (e.g. via the
// library entry point) does not touch the filesystem.
let dotenvBag: Record<string, string> | undefined;

function getDotenvBag(): Record<string, string> {
  if (!dotenvBag) {
    dotenvBag = {};
    dotenv.config({ processEnv: dotenvBag, quiet: true });
  }
  return dotenvBag;
}

/** The server to talk to and how to authenticate: always taken from one source. */
interface Connection {
  payloadUrl?: string;
  apiKey?: string;
  authCollection?: string;
  problem?: string;
}

const CONNECTION_VARS = {
  payloadUrl: "PAYLOAD_URL",
  apiKey: "PAYLOAD_API_KEY",
  authCollection: "PAYLOAD_AUTH_COLLECTION",
} as const;

function connectionFromVars(vars: Record<string, string | undefined>): Connection {
  return {
    payloadUrl: vars.PAYLOAD_URL || undefined,
    apiKey: vars.PAYLOAD_API_KEY || undefined,
    authCollection: vars.PAYLOAD_AUTH_COLLECTION || undefined,
  };
}

// A source answers for the connection once it names a server or a key. An auth
// collection on its own doesn't make it the source.
const isSet = (connection: Connection | undefined): connection is Connection =>
  connection?.payloadUrl !== undefined || connection?.apiKey !== undefined;

const warned = new Set<string>();

function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`Warning: ${message}`);
}

/**
 * The connection comes whole from the first source that sets its URL or key:
 * the shell's environment variables, then the profile (from --profile or
 * PAYLOAD_PROFILE), then .env (only when no profile is selected). A source
 * that names a server without its key, or a key without its server, is
 * refused rather than completed from another source.
 */
function resolveConnection(profile: Profile | undefined): Connection {
  const sources: [string, Connection | undefined][] = [
    ["the environment", connectionFromVars(process.env)],
    [
      "the profile",
      profile && {
        payloadUrl: profile.payloadUrl,
        apiKey: profile.apiKey,
        authCollection: profile.authCollection,
      },
    ],
    [".env", profile ? undefined : connectionFromVars(getDotenvBag())],
  ];
  const chosen = sources.find(([, connection]) => isSet(connection));
  if (!chosen) return {};
  const [source, connection] = chosen as [string, Connection];

  const set = (["payloadUrl", "apiKey"] as const).filter((key) => connection[key] !== undefined);
  if (set.length === 1) {
    const missing = set[0] === "payloadUrl" ? "apiKey" : "payloadUrl";
    const elsewhere = sources.find(([, other]) => other?.[missing] !== undefined)?.[0];
    // Only commands that talk to the server need a connection; they refuse this.
    return {
      problem:
        `${CONNECTION_VARS[set[0]]} is set in ${source} but ${CONNECTION_VARS[missing]} is not` +
        (elsewhere ? ` (it is set in ${elsewhere}, which is not combined with ${source})` : "") +
        `. The URL and API key must come from the same place: set both in ${source}, ` +
        `or use a profile ('payload-content profile add <name>').`,
    };
  }

  const profileConnection = sources[1][1];
  if (
    source === "the environment" &&
    isSet(profileConnection) &&
    (Object.keys(CONNECTION_VARS) as (keyof typeof CONNECTION_VARS)[]).some(
      (key) => profileConnection[key] !== undefined && profileConnection[key] !== connection[key],
    )
  ) {
    warnOnce(
      "using the connection from environment variables; the profile's URL, API key and auth collection are ignored.",
    );
  }
  if (source !== "the environment" && process.env.PAYLOAD_AUTH_COLLECTION) {
    warnOnce(
      `PAYLOAD_AUTH_COLLECTION from the environment is ignored, because the URL and API key come from ${source}.`,
    );
  }
  return connection;
}

function resolveEnv(key: string, hasProfile: boolean): string | undefined {
  return process.env[key] ?? (hasProfile ? undefined : getDotenvBag()[key]);
}

/**
 * The connection (URL, API key, auth collection) is resolved as one unit; see
 * `resolveConnection`. The output directory resolves on its own: profile, then
 * .env (only when no profile is selected), then environment variables. Explicit
 * overrides (programmatic callers) beat everything.
 */
export function loadConfig(overrides?: Partial<Config>, profile?: Profile): Config {
  const connection = resolveConnection(profile);
  const outputDir = resolveEnv("PAYLOAD_OUTPUT_DIR", profile !== undefined);

  return configSchema.parse({
    connectionProblem: connection.problem,
    payloadUrl: overrides?.payloadUrl ?? connection.payloadUrl,
    apiKey: overrides?.apiKey ?? connection.apiKey,
    authCollection: overrides?.authCollection ?? connection.authCollection ?? "api-keys",
    outputDir: overrides?.outputDir ?? outputDir ?? profile?.outputDir ?? "content",
  });
}

/**
 * Whether shell environment variables set the connection, which then wins over
 * any profile: a profile's credential command needn't run.
 */
export function environmentSetsConnection(): boolean {
  return isSet(connectionFromVars(process.env));
}

export function resolvePayloadProfile(): string | undefined {
  return process.env.PAYLOAD_PROFILE ?? getDotenvBag().PAYLOAD_PROFILE;
}

const PRIVATE_IPV4 = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT 100.64/10, e.g. Tailscale
];

/**
 * Whether a host is on this machine or a private network, where plain http is
 * a deliberate choice (a dev server, a Docker Compose service, a LAN box)
 * rather than a key sent across the internet unencrypted.
 */
function isLocalHost(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (/^[\d.]+$/.test(host)) return PRIVATE_IPV4.some((range) => range.test(host));
  if (host.includes(":")) return host === "::1" || /^f[cd]/.test(host) || host.startsWith("fe80:");
  return (
    !host.includes(".") ||
    [".local", ".internal", ".lan", ".home.arpa"].some((suffix) => host.endsWith(suffix))
  );
}

export function requireRemoteConfig(
  config: Config,
): asserts config is Config & { payloadUrl: string; apiKey: string } {
  if (config.connectionProblem && !(config.payloadUrl && config.apiKey)) {
    throw new CliError(config.connectionProblem);
  }
  const missing: string[] = [];
  if (!config.payloadUrl) missing.push("PAYLOAD_URL");
  if (!config.apiKey) missing.push("PAYLOAD_API_KEY");
  if (missing.length > 0) {
    throw new Error(
      `Missing required env vars: ${missing.join(", ")}. Set them in the shell or .env, or select a profile with --profile.`,
    );
  }
  const url = new URL(config.payloadUrl!);
  if (url.protocol === "http:" && !isLocalHost(url.hostname)) {
    url.username = "";
    url.password = "";
    const target = `${url.host}${url.pathname.replace(/\/$/, "")}`;
    throw new CliError(
      `Refusing to send the API key over plain http to http://${target}. ` +
        `Use https://${target} instead. ` +
        `Plain http is only accepted for localhost, private IPs and internal host names.`,
    );
  }
}
