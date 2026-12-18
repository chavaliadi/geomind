const DEFAULT_RADIUS_METERS = 1000;
const MAX_RADIUS_METERS = 5000;
const CATEGORY_COOLDOWN_MINUTES = 30;

function normalizeRadius(value) {
  const radius = Number(value);
  if (!Number.isFinite(radius) || radius <= 0) return DEFAULT_RADIUS_METERS;
  return Math.min(Math.round(radius), MAX_RADIUS_METERS);
}

async function evaluateAndTriggerTask(
  pool,
  task,
  parsedLat,
  parsedLng,
  categoryLastTriggered,
  triggeredCategories,
  batchMap
) {
  const radiusMeters = normalizeRadius(task.radius_meters);

  if (triggeredCategories.includes(task.category)) return;

  if (categoryLastTriggered[task.category]) {
    const diff = (Date.now() - new Date(categoryLastTriggered[task.category])) / 60000;
    if (diff < CATEGORY_COOLDOWN_MINUTES) return;
  }

  if (task.triggered_at) {
    const diff = (Date.now() - new Date(task.triggered_at)) / 60000;
    if (diff < task.cooldown_minutes) return;
  }

  const match = await pool.query(
    `SELECT name,
            ROUND(ST_Distance(
              geom,
              ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
            )) AS distance_m
     FROM places
     WHERE category = $3
       AND (user_id = $5 OR user_id IS NULL)
       AND ST_DWithin(
         geom,
         ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
         $4
       )
     ORDER BY distance_m ASC
     LIMIT 1`,
    [parsedLng, parsedLat, task.category, radiusMeters, task.user_id]
  );

  if (match.rows.length > 0) {
    const distanceM = Number(match.rows[0].distance_m);
    const urgencyScore = Number(task.urgency_score ?? 0.5);
    const formattedCategory = task.category.charAt(0).toUpperCase() + task.category.slice(1);
    const formattedPriority = task.priority.charAt(0).toUpperCase() + task.priority.slice(1);
    const reasons = [
      `${formattedCategory} location is close (${distanceM}m away)`,
      `Inside configured search radius (${radiusMeters}m)`,
      `Priority level: ${formattedPriority}`,
    ];
    if (urgencyScore >= 0.75) {
      reasons.push(`Urgency: High (${(urgencyScore * 100).toFixed(0)}%)`);
    }

    await pool.query(
      `UPDATE smart_tasks SET status = 'triggered', triggered_at = NOW() WHERE id = $1 AND user_id = $2`,
      [task.id, task.user_id]
    );
    await pool.query(
      `INSERT INTO trigger_events
         (user_id, task_id, category, place_name, distance_m, radius_meters, priority, urgency_score, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        task.user_id,
        task.id,
        task.category,
        match.rows[0].name,
        distanceM,
        radiusMeters,
        task.priority,
        urgencyScore,
        JSON.stringify(reasons),
      ]
    );
    triggeredCategories.push(task.category);
    if (!batchMap[task.category]) batchMap[task.category] = [];
    batchMap[task.category].push({
      task_id: task.id,
      task: task.raw_text,
      place: match.rows[0].name,
      priority: task.priority,
      distance_m: distanceM,
      urgency_score: urgencyScore,
      reasons,
    });
  }
}

async function evaluateLocationTriggers(pool, userId, parsedLat, parsedLng) {
  const tasks = await pool.query(
    `SELECT id, category, cooldown_minutes, triggered_at, priority, raw_text,
            radius_meters, user_id, urgency_score
     FROM smart_tasks
     WHERE status = 'pending' AND user_id = $1
     ORDER BY
       CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
       created_at DESC`,
    [userId]
  );

  const categoryLastTriggered = {};
  const categoryChecks = await pool.query(
    `SELECT category, MAX(triggered_at) as last_triggered
     FROM smart_tasks
     WHERE status = 'triggered' AND user_id = $1
     GROUP BY category`,
    [userId]
  );
  categoryChecks.rows.forEach((r) => {
    categoryLastTriggered[r.category] = r.last_triggered;
  });

  const batchMap = {};
  const triggeredCategories = [];

  for (const task of tasks.rows) {
    await evaluateAndTriggerTask(
      pool,
      task,
      parsedLat,
      parsedLng,
      categoryLastTriggered,
      triggeredCategories,
      batchMap
    );
  }

  return Object.keys(batchMap).map((category) => {
    const order = { high: 1, medium: 2, low: 3 };
    const sorted = batchMap[category].sort((a, b) => order[a.priority] - order[b.priority]);
    return { category, count: sorted.length, tasks: sorted.slice(0, 5) };
  });
}

module.exports = {
  normalizeRadius,
  evaluateAndTriggerTask,
  evaluateLocationTriggers,
};
