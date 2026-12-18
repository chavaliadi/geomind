require("dotenv").config({ quiet: true });
const { z } = require("zod");

function parseTrustProxy(val) {
  if (val === undefined || val === "") return undefined;
  if (val === "true") return true;
  if (val === "false") return false;
  const num = Number(val);
  if (Number.isInteger(num) && num >= 0) return num;
  return val;
}

const durationRegex = /^[1-9]\d*(s|m|h|d|w)$/i;

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.string().min(1).optional(),
    JWT_SECRET: z.string().optional(),
    JWT_ACCESS_TTL: z
      .string()
      .trim()
      .regex(durationRegex, "JWT_ACCESS_TTL must be a duration like 15m or 1h")
      .default("1h"),
    JWT_GUEST_TTL: z
      .string()
      .trim()
      .regex(durationRegex, "JWT_GUEST_TTL must be a duration like 1h or 7d")
      .default("7d"),
    CLERK_SECRET_KEY: z.string().optional(),
    ML_SERVICE_URL: z.string().url().default("http://localhost:5001"),
    ML_INTERNAL_KEY: z.string().optional(),
    OSRM_BASE_URL: z
      .string()
      .url()
      .default("https://router.project-osrm.org/route/v1/driving"),
    OSRM_TRIP_BASE: z
      .string()
      .url()
      .default("https://router.project-osrm.org/trip/v1/driving"),
    CORS_ORIGINS: z.string().optional(),
    ALLOW_LEGACY_GUEST_ID: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    TRUST_PROXY: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (!data.JWT_SECRET || data.JWT_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["JWT_SECRET"],
          message: "JWT_SECRET must be at least 32 characters in production",
        });
      }
      if (!data.DATABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["DATABASE_URL"],
          message: "DATABASE_URL is required in production",
        });
      }
      if (!data.ML_INTERNAL_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ML_INTERNAL_KEY"],
          message: "ML_INTERNAL_KEY is required in production",
        });
      }
      const origins = (data.CORS_ORIGINS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (origins.length === 0 || origins.includes("*")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGINS"],
          message: "CORS_ORIGINS must specify exact allowed origins in production",
        });
      }
    }
  });

function loadEnv(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const data = parsed.data;
  const corsOrigins = data.CORS_ORIGINS
    ? data.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
    : data.NODE_ENV === "production"
      ? []
      : [
          "http://localhost:3001",
          "http://localhost:3000",
          "http://localhost:3002",
          "http://localhost:3003",
        ];

  return {
    ...data,
    corsOrigins,
    trustProxy: parseTrustProxy(data.TRUST_PROXY),
  };
}

const env = loadEnv();

module.exports = { env, loadEnv };
