/**
 * trigger_events table and user_id + triggered_at index.
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS trigger_events (
      id            SERIAL PRIMARY KEY,
      user_id       TEXT NOT NULL,
      task_id       INT REFERENCES smart_tasks(id) ON DELETE CASCADE,
      category      VARCHAR(50),
      place_name    TEXT,
      distance_m    INT,
      radius_meters INT,
      priority      VARCHAR(10),
      urgency_score FLOAT,
      reason        JSONB DEFAULT '[]'::jsonb,
      triggered_at  TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_trigger_events_user_triggered_at
      ON trigger_events (user_id, triggered_at DESC);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS idx_trigger_events_user_triggered_at;
    DROP TABLE IF EXISTS trigger_events;
  `);
};
