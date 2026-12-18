const { env } = require("../config/env");
const logger = require("../config/logger");
const { VALID_CATEGORIES } = require("../middleware/validate");

const ML_SERVICE_URL = env.ML_SERVICE_URL;

function getMlHeaders() {
  const headers = { "Content-Type": "application/json" };
  const key = process.env.ML_INTERNAL_KEY || env.ML_INTERNAL_KEY;
  if (key) headers["X-Internal-Key"] = key;
  return headers;
}

function getFallbackCategory(text) {
  const t = text.toLowerCase();
  const keywordMap = {
    clothing: ["shirt", "clothes", "dress", "wear"],
    grocery: ["apple", "milk", "fruit", "vegetable", "grocery", "chips", "snack", "chocolate"],
    pharmacy: ["medicine", "tablet", "pharmacy"],
  };
  for (const [category, keywords] of Object.entries(keywordMap)) {
    if (keywords.some((kw) => t.includes(kw))) return category;
  }
  return "general";
}

async function fetchMlJson(path, body, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${ML_SERVICE_URL}${path}`, {
      method: "POST",
      headers: getMlHeaders(),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`ML status ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

async function categorizeTask(text, categoryOverride) {
  if (categoryOverride && VALID_CATEGORIES.includes(categoryOverride)) {
    return categoryOverride;
  }
  try {
    const mlData = await fetchMlJson("/predict", { text }, 2000);
    if (mlData?.category && VALID_CATEGORIES.includes(mlData.category)) {
      logger.debug({ category: mlData.category, confidence: mlData.confidence }, "ML categorized task");
      return mlData.category;
    }
    throw new Error("Invalid ML response");
  } catch (err) {
    logger.warn({ err: err.message }, "ML categorize failed, using keyword fallback");
    return getFallbackCategory(text);
  }
}

async function scoreUrgency(text) {
  try {
    const data = await fetchMlJson("/urgency", { text }, 2000);
    return {
      urgency_score: data.urgency_score ?? 0.5,
      urgency_reason: data.urgency_reason ?? null,
    };
  } catch (err) {
    logger.warn({ err: err.message }, "Urgency scoring failed, using neutral default");
    return { urgency_score: 0.5, urgency_reason: null };
  }
}

async function predictCategory(text) {
  try {
    return await fetchMlJson("/predict", { text }, 2000);
  } catch (err) {
    logger.warn({ err: err.message }, "Gateway /api/predict failed, returning fallback");
    return {
      category: getFallbackCategory(text),
      confidence: 0.0,
      used_fallback: true,
    };
  }
}

async function submitFeedback(payload) {
  return await fetchMlJson("/feedback", payload, 3000);
}

async function checkMlHealth() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1500);
  try {
    const mlRes = await fetch(`${ML_SERVICE_URL}/health`, { signal: controller.signal });
    if (!mlRes.ok) {
      return { ok: false, status: mlRes.status };
    }
    const mlData = await mlRes.json();
    return { ok: true, modelLoaded: Boolean(mlData.model_loaded) };
  } finally {
    clearTimeout(timeoutId);
  }
}

module.exports = {
  getMlHeaders,
  getFallbackCategory,
  categorizeTask,
  scoreUrgency,
  predictCategory,
  submitFeedback,
  checkMlHealth,
};
