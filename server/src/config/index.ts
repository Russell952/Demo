import { randomBytes } from "crypto";
import { existsSync, readdirSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

/** Default browser folder inside the repo checkout (same as loadEnv.ts). */
export function defaultBrowsersPath(): string {
  return join(fileURLToPath(new URL("../../..", import.meta.url)), ".playwright-browsers");
}

/** Use FFMPEG_PATH when set, else the ffmpeg that patchright installed, else system ffmpeg. */
function resolveFfmpegPath(): string {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const browsersDir = process.env.PLAYWRIGHT_BROWSERS_PATH || defaultBrowsersPath();
  const binary =
    process.platform === "win32"
      ? "ffmpeg-win64.exe"
      : process.platform === "darwin"
        ? "ffmpeg-mac"
        : "ffmpeg-linux";
  try {
    const dirs = readdirSync(browsersDir)
      .filter((n) => n.startsWith("ffmpeg-"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidate = join(browsersDir, dir, binary);
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    /* folder missing: fall back to system ffmpeg */
  }
  return "ffmpeg";
}

export const isProduction = process.env.NODE_ENV === "production";

function resolveSessionSecret(): string {
  const raw = process.env.DEMO_SESSION_SECRET || "";
  if (raw) return raw;
  if (isProduction) return "";
  return randomBytes(32).toString("hex");
}

function parseTrustProxy(raw: string): boolean | number | string[] {
  const v = raw.trim().toLowerCase();
  if (v === "false" || v === "") return false;
  if (v === "true") return false; // rejected by validateConfig; never trust all proxies
  if (/^\d+$/.test(v)) return parseInt(v, 10);
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

export const config = {
  port: parseInt(process.env.PORT || "3001", 10),
  solariApiKey: process.env.SOLARI_API_KEY || "",
  aiApiKey: process.env.AI_API_KEY || "",
  aiBaseUrl: process.env.AI_BASE_URL || "https://api.openai.com/v1",
  aiModel: process.env.AI_MODEL || "gpt-4o",
  aiMaxOutputTokens: process.env.AI_MAX_OUTPUT_TOKENS
    ? parseInt(process.env.AI_MAX_OUTPUT_TOKENS, 10) || undefined
    : undefined,
  aiCallTimeoutMs: parseInt(process.env.DEMO_AI_CALL_TIMEOUT_MS || String(60 * 1000), 10),
  corsOrigin: process.env.CORS_ORIGIN || "http://localhost:5173",

  sessionSecret: resolveSessionSecret(),
  sessionTtlHours: parseInt(process.env.DEMO_SESSION_TTL_HOURS || "720", 10),

  apiTokens: (process.env.DEMO_API_TOKEN || process.env.DEMO_API_TOKENS || "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0),
  allowAnonymous: process.env.DEMO_ALLOW_ANONYMOUS === "true" && !isProduction,

  /** Concurrent demos in planning/running/rendering (protects Solari + CPU). */
  maxConcurrentDemos: parseInt(process.env.DEMO_MAX_CONCURRENT || "3", 10),
  maxSseConnections: parseInt(process.env.DEMO_MAX_SSE_CONNECTIONS || "50", 10),
  maxSsePerDemo: parseInt(process.env.DEMO_MAX_SSE_PER_DEMO || "5", 10),

  rateLimit: {
    general: { max: parseInt(process.env.DEMO_RATE_MAX_GENERAL || "300", 10), windowMs: 5 * 60_000 },
    createDemo: { max: parseInt(process.env.DEMO_RATE_MAX_CREATE || "20", 10), windowMs: 60 * 60_000 },
    runDemo: { max: parseInt(process.env.DEMO_RATE_MAX_RUN || "30", 10), windowMs: 60 * 60_000 },
    auth: { max: parseInt(process.env.DEMO_RATE_MAX_AUTH || "20", 10), windowMs: 15 * 60_000 },
  },

  bodyLimit: process.env.DEMO_BODY_LIMIT || "1mb",
  trustProxy: parseTrustProxy(process.env.DEMO_TRUST_PROXY || "false"),

  limits: {
    maxUrlLength: 2048,
    maxGoalLength: 500,
    maxLabelLength: 200,
  },

  mongodbUri: process.env.MONGODB_URI || "",
  mongodbDbName: process.env.MONGODB_DB_NAME || "demo",

  /** S3-compatible artifact storage (Backblaze B2, R2, AWS S3). */
  b2KeyId: process.env.B2_KEY_ID || "",
  b2ApplicationKey: process.env.B2_APPLICATION_KEY || "",
  b2BucketName: process.env.B2_BUCKET_NAME || "",
  b2Endpoint: process.env.B2_ENDPOINT || "https://s3.us-east-005.backblazeb2.com",
  b2Region: process.env.B2_REGION || "us-east-005",

  /** Local artifact directory when S3-compatible storage is not configured. */
  dataDir: process.env.DEMO_DATA_DIR || join(process.cwd(), "data"),
  /** ffmpeg binary used to encode MP4. */
  ffmpegPath: resolveFfmpegPath(),
  /**
   * Test-only: use a local Chromium with an injected rrweb recorder instead of
   * Solari. Ignored in production. Never set this in a real deployment.
   */
  localBrowser: !isProduction && process.env.DEMO_LOCAL_BROWSER === "1",
} as const;

export function isMongoConfigured(): boolean {
  return config.mongodbUri.length > 0;
}

export function isB2Configured(): boolean {
  return !!(config.b2KeyId && config.b2ApplicationKey && config.b2BucketName);
}

export function validateConfig(): void {
  if (process.env.DEMO_TRUST_PROXY === "true") {
    throw new Error(
      'DEMO_TRUST_PROXY=true is not allowed — set "false", a hop count like "1", or a list of trusted proxy IPs/CIDRs'
    );
  }
  if (!config.solariApiKey) throw new Error("SOLARI_API_KEY is required");
  if (!config.aiApiKey) throw new Error("AI_API_KEY is required");
  if (isProduction && !process.env.DEMO_SESSION_SECRET) {
    throw new Error("DEMO_SESSION_SECRET is required when NODE_ENV=production");
  }
  if (isProduction && config.apiTokens.length === 0 && !config.allowAnonymous) {
    throw new Error("DEMO_API_TOKEN (or DEMO_API_TOKENS) is required when NODE_ENV=production");
  }
  if (isProduction && !isMongoConfigured()) {
    throw new Error("MONGODB_URI is required when NODE_ENV=production");
  }
  if (isProduction && !isB2Configured()) {
    throw new Error(
      "B2_KEY_ID, B2_APPLICATION_KEY and B2_BUCKET_NAME are required when NODE_ENV=production"
    );
  }
}
