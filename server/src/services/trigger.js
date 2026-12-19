const DEFAULT_RADIUS_METERS = 1000;
const MAX_RADIUS_METERS = 5000;

function normalizeRadius(value) {
  const radius = Number(value);
  if (!Number.isFinite(radius) || radius <= 0) return DEFAULT_RADIUS_METERS;
  return Math.min(Math.round(radius), MAX_RADIUS_METERS);
}

function buildTriggerReasons(row, radiusMeters) {
  const distanceM = Number(row.distance_m);
  const urgencyScore = Number(row.urgency_score ?? 0.5);
  const formattedCategory = row.category.charAt(0).toUpperCase() + row.category.slice(1);
  const formattedPriority = row.priority.charAt(0).toUpperCase() + row.priority.slice(1);
  const reasons = [
    `${formattedCategory} location is close (${distanceM}m away)`,
    `Inside configured search radius (${radiusMeters}m)`,
    `Priority level: ${formattedPriority}`,
  ];
  if (urgencyScore >= 0.75) {
    reasons.push(`Urgency: High (${(urgencyScore * 100).toFixed(0)}%)`);
  }
  return reasons;
}

async function evaluateLocationTriggers(pool, userId, parsedLat, parsedLng) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // One batched LATERAL query across all eligible pending tasks for this user.
    // ST_MakePoint takes (longitude, latitude).
    const candidatesRes = await client.query(
      `SELECT
         t.id,
         t.category,
         t.priority,
         t.raw_text,
         t.radius_meters,
         t.user_id,
         t.urgency_score,
         p.name AS place_name,
         p.distance_m
       FROM smart_tasks t
       CROSS JOIN LATERAL (
         SELECT
           pl.name,
           ROUND(ST_Distance(
             pl.geom,
             ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography
           ))::int AS distance_m
         FROM places pl
         WHERE pl.category = t.category
           AND (pl.user_id = t.user_id OR pl.user_id IS NULL)
           AND ST_DWithin(
             pl.geom,
             ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
             CASE
               WHEN t.radius_meters IS NULL OR t.radius_meters <= 0 THEN ${DEFAULT_RADIUS_METERS}
               ELSE LEAST(t.radius_meters, ${MAX_RADIUS_METERS})
             END
           )
         ORDER BY distance_m ASC
         LIMIT 1
       ) p
       WHERE t.status = 'pending'
         AND t.user_id = $1
         AND (
           t.triggered_at IS NULL
           OR t.triggered_at <= NOW() - (COALESCE(t.cooldown_minutes, 30) * INTERVAL '1 minute')
         )
         AND NOT EXISTS (
           SELECT 1
           FROM smart_tasks tr
           WHERE tr.user_id = t.user_id
             AND tr.category = t.category
             AND tr.status = 'triggered'
             AND tr.triggered_at > NOW() - INTERVAL '30 minutes'
         )
       ORDER BY
         CASE t.priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
         t.created_at DESC
       FOR UPDATE OF t`,
      [userId, parsedLng, parsedLat]
    );

    // Enforce at most one triggered task per category per location ping (highest priority first)
    const seenCategories = new Set();
    const selected = [];
    for (const row of candidatesRes.rows) {
      if (seenCategories.has(row.category)) continue;
      seenCategories.add(row.category);
      selected.push(row);
    }

    if (selected.length === 0) {
      await client.query("COMMIT");
      return [];
    }

    const candidateIds = selected.map((r) => r.id);
    const updatedRes = await client.query(
      `UPDATE smart_tasks
       SET status = 'triggered', triggered_at = NOW()
       WHERE id = ANY($1::int[])
         AND user_id = $2
         AND status = 'pending'
       RETURNING id`,
      [candidateIds, userId]
    );

    const updatedIdSet = new Set(updatedRes.rows.map((r) => r.id));
    const triggeredRows = selected.filter((r) => updatedIdSet.has(r.id));

    if (triggeredRows.length === 0) {
      await client.query("COMMIT");
      return [];
    }

    const eventRecords = [];
    const batchMap = {};

    for (const row of triggeredRows) {
      const radiusMeters = normalizeRadius(row.radius_meters);
      const distanceM = Number(row.distance_m);
      const urgencyScore = Number(row.urgency_score ?? 0.5);
      const reasons = buildTriggerReasons(row, radiusMeters);

      eventRecords.push({
        user_id: row.user_id,
        task_id: row.id,
        category: row.category,
        place_name: row.place_name,
        distance_m: distanceM,
        radius_meters: radiusMeters,
        priority: row.priority,
        urgency_score: urgencyScore,
        reason: reasons,
      });

      if (!batchMap[row.category]) batchMap[row.category] = [];
      batchMap[row.category].push({
        task_id: row.id,
        task: row.raw_text,
        place: row.place_name,
        priority: row.priority,
        distance_m: distanceM,
        urgency_score: urgencyScore,
        reasons,
      });
    }

    await client.query(
      `INSERT INTO trigger_events
         (user_id, task_id, category, place_name, distance_m, radius_meters, priority, urgency_score, reason)
       SELECT
         user_id, task_id, category, place_name, distance_m, radius_meters, priority, urgency_score, reason
       FROM jsonb_to_recordset($1::jsonb) AS x(
         user_id TEXT,
         task_id INT,
         category VARCHAR(50),
         place_name TEXT,
         distance_m INT,
         radius_meters INT,
         priority VARCHAR(10),
         urgency_score FLOAT,
         reason JSONB
       )`,
      [JSON.stringify(eventRecords)]
    );

    await client.query("COMMIT");

    return Object.keys(batchMap).map((category) => {
      const order = { high: 1, medium: 2, low: 3 };
      const sorted = batchMap[category].sort((a, b) => order[a.priority] - order[b.priority]);
      return { category, count: sorted.length, tasks: sorted.slice(0, 5) };
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  normalizeRadius,
  evaluateLocationTriggers,
};
