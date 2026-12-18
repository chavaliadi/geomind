const express = require("express");
const logger = require("../config/logger");
const { predictCategory, submitFeedback } = require("../services/ml");
const { predictSchema, feedbackSchema, validate } = require("../middleware/validate");

const predictRouter = express.Router();
const feedbackRouter = express.Router();

predictRouter.post("/", validate(predictSchema), async (req, res) => {
  const result = await predictCategory(req.body.text);
  return res.json(result);
});

feedbackRouter.post("/", validate(feedbackSchema), async (req, res) => {
  try {
    const data = await submitFeedback(req.body);
    return res.json(data);
  } catch (err) {
    logger.warn({ err: err.message }, "Gateway /api/feedback failed");
    return res.status(502).json({ error: "ML feedback service unavailable" });
  }
});

module.exports = { predictRouter, feedbackRouter };
