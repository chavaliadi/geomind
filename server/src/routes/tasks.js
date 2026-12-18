const express = require("express");
const { pool } = require("../db/pool");
const logger = require("../config/logger");
const { categorizeTask, scoreUrgency } = require("../services/ml");
const {
  idParamSchema,
  createTaskSchema,
  patchTaskSchema,
  validate,
} = require("../middleware/validate");

const tasksRouter = express.Router();
const triggerEventsRouter = express.Router();

const taskCreateHandler = async (req, res) => {
  const { text, priority, category_override, radius_meters } = req.body;

  const [category, { urgency_score, urgency_reason }] = await Promise.all([
    categorizeTask(text, category_override),
    scoreUrgency(text),
  ]);

  try {
    const result = await pool.query(
      `INSERT INTO smart_tasks
         (raw_text, category, priority, user_id, radius_meters, urgency_score, urgency_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, raw_text as text, raw_text, category, priority,
                 status, triggered_at, created_at, cooldown_minutes,
                 radius_meters, urgency_score, urgency_reason`,
      [text, category, priority, req.auth.userId, radius_meters, urgency_score, urgency_reason]
    );
    logger.info({ taskId: result.rows[0]?.id, category, priority }, "Task created");
    res.json(result.rows[0]);
  } catch (err) {
    logger.error({ err: err.message }, "Task creation DB error");
    res.status(500).json({ error: "DB error" });
  }
};

tasksRouter.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, raw_text as text, category, priority, status,
              triggered_at, created_at, cooldown_minutes,
              radius_meters, urgency_score, urgency_reason
       FROM smart_tasks
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.auth.userId]
    );
    res.json(result.rows);
  } catch (err) {
    logger.error({ err: err.message }, "Error fetching tasks");
    res.status(500).json({ error: "Failed to fetch tasks" });
  }
});

tasksRouter.post("/", validate(createTaskSchema), taskCreateHandler);

tasksRouter.delete("/:id", validate(idParamSchema, "params"), async (req, res) => {
  const { id } = req.validated.params;
  try {
    const result = await pool.query(
      `DELETE FROM smart_tasks WHERE id = $1 AND user_id = $2 RETURNING id`,
      [id, req.auth.userId]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Task not found" });
    res.json({ success: true, id: String(id) });
  } catch (err) {
    logger.error({ err: err.message }, "Error deleting task");
    res.status(500).json({ error: "Failed to delete task" });
  }
});

tasksRouter.patch(
  "/:id",
  validate(idParamSchema, "params"),
  validate(patchTaskSchema),
  async (req, res) => {
    const { id } = req.validated.params;
    const { status, chosen_store, rating } = req.body;

    try {
      const result = await pool.query(
        `UPDATE smart_tasks SET status = $1
         WHERE id = $2 AND user_id = $3
         RETURNING id, raw_text as text, raw_text, category, priority, status`,
        [status, id, req.auth.userId]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Task not found" });

      const task = result.rows[0];
      if (status === "completed") {
        await pool.query(
          `INSERT INTO user_habits (user_id, category, item_text, store_name, rating, task_id, completed_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
          [
            req.auth.userId,
            task.category,
            task.raw_text || task.text,
            chosen_store ?? null,
            rating ?? null,
            task.id,
          ]
        );
      }

      logger.info({ taskId: id, status }, "Task updated");
      res.json(task);
    } catch (err) {
      logger.error({ err: err.message }, "Error updating task");
      res.status(500).json({ error: "Failed to update task" });
    }
  }
);

triggerEventsRouter.get("/", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT
         COUNT(*)::int AS notifications_triggered,
         ROUND(AVG(distance_m))::int AS avg_distance_m,
         COUNT(DISTINCT category)::int AS categories_triggered,
         MAX(triggered_at) AS last_triggered_at
       FROM trigger_events
       WHERE user_id = $1`,
      [req.auth.userId]
    );

    const byCategory = await pool.query(
      `SELECT category, COUNT(*)::int AS count, ROUND(AVG(distance_m))::int AS avg_distance_m
       FROM trigger_events
       WHERE user_id = $1
       GROUP BY category
       ORDER BY count DESC`,
      [req.auth.userId]
    );

    res.json({ summary: rows[0], by_category: byCategory.rows });
  } catch (err) {
    logger.error({ err: err.message }, "Trigger event stats error");
    res.status(500).json({ error: "Failed to load trigger event stats" });
  }
});

module.exports = { tasksRouter, triggerEventsRouter, taskCreateHandler };
