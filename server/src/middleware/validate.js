const { z } = require("zod");

const VALID_CATEGORIES = ["general", "grocery", "pharmacy", "clothing"];
const VALID_PRIORITIES = ["high", "medium", "low"];
const VALID_STATUSES = ["pending", "triggered", "completed"];

function strictFiniteNumber(min, max, label) {
  return z.preprocess((val) => {
    if (val === undefined || val === null || val === "") return undefined;
    if (typeof val === "boolean") return NaN;
    return Number(val);
  }, z.number({ message: `${label} must be a valid number` }).finite().min(min).max(max));
}

function optionalFiniteInt(min, max, defaultVal, label) {
  return z.preprocess((val) => {
    if (val === undefined || val === null || val === "") return defaultVal;
    if (typeof val === "boolean") return NaN;
    return Number(val);
  }, z.number({ message: `${label} must be a valid number` }).int().min(min).max(max));
}

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const createTaskSchema = z.object({
  text: z.string().trim().min(1, "Text is required").max(200, "Task text must be <=200 characters"),
  priority: z.enum(VALID_PRIORITIES).optional().default("medium"),
  category_override: z.enum(VALID_CATEGORIES).optional(),
  radius_meters: optionalFiniteInt(100, 5000, 1000, "radius_meters"),
});

const patchTaskSchema = z.object({
  status: z.enum(VALID_STATUSES),
  chosen_store: z.string().trim().max(200).nullish(),
  rating: z.number().int().min(1).max(5).nullish(),
});

const nearbyQuerySchema = z.object({
  lat: strictFiniteNumber(-90, 90, "lat"),
  lng: strictFiniteNumber(-180, 180, "lng"),
  category: z.enum(VALID_CATEGORIES),
  radius: optionalFiniteInt(100, 5000, 5000, "radius"),
});

const locationBodySchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
});

const smartBundleQuerySchema = z.object({
  lat: strictFiniteNumber(-90, 90, "lat"),
  lng: strictFiniteNumber(-180, 180, "lng"),
  radius: optionalFiniteInt(100, 5000, 2000, "radius"),
});

const waypointSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    name: z.string().trim().max(200).optional(),
    category: z.string().trim().max(50).optional(),
  })
  .passthrough();

const optimizeRouteSchema = z.object({
  userLat: z.number().finite().min(-90).max(90),
  userLng: z.number().finite().min(-180).max(180),
  waypoints: z.array(waypointSchema).min(1, "waypoints array required (min 1 stop)").max(10, "waypoints capped at 10 stops"),
});

const predictSchema = z.object({
  text: z.string().trim().min(1, "Text is required").max(200, "Text must be <=200 characters"),
});

const feedbackSchema = z.object({
  text: z.string().trim().min(1, "Text is required").max(200, "Text must be <=200 characters"),
  task_id: z
    .union([z.string().trim().max(64), z.number().int().positive()])
    .transform((v) => String(v))
    .nullish(),
  chosen_category: z.enum(VALID_CATEGORIES).nullish(),
  predicted: z.enum(VALID_CATEGORIES).nullish(),
  corrected: z.enum(VALID_CATEGORIES).nullish(),
  chosen_store: z.string().trim().max(200).nullish(),
  rating: z.number().int().min(1).max(5).nullish(),
});

const authCredentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email("Valid email is required").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(72, "Password must be at most 72 characters")
    .refine(
      (pw) => Buffer.byteLength(pw, "utf8") <= 72,
      "Password must be at most 72 bytes"
    ),
});

function validate(schema, source = "body") {
  return (req, res, next) => {
    const raw = req[source] ?? {};
    const result = schema.safeParse(raw);
    if (!result.success) {
      return res.status(400).json({
        error: "Validation failed",
        issues: result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
    }
    if (!req.validated) req.validated = {};
    req.validated[source] = result.data;
    if (source === "body") req.body = result.data;
    next();
  };
}

module.exports = {
  VALID_CATEGORIES,
  VALID_PRIORITIES,
  VALID_STATUSES,
  idParamSchema,
  createTaskSchema,
  patchTaskSchema,
  nearbyQuerySchema,
  locationBodySchema,
  smartBundleQuerySchema,
  optimizeRouteSchema,
  predictSchema,
  feedbackSchema,
  authCredentialsSchema,
  validate,
};
