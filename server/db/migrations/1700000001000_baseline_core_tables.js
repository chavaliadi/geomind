/**
 * Baseline migration: PostGIS extension, smart_tasks, and places matching the real current schema.
 * Built idempotently from server/seed.sql + server/migrations/001_phase1_smart_errand.sql.
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS postgis;

    CREATE TABLE IF NOT EXISTS smart_tasks (
      id               SERIAL PRIMARY KEY,
      user_id          TEXT DEFAULT NULL,
      raw_text         TEXT NOT NULL,
      category         VARCHAR(50),
      priority         VARCHAR(10) DEFAULT 'medium',
      status           VARCHAR(20) DEFAULT 'pending',
      radius_meters    INT DEFAULT 1000,
      urgency_score    FLOAT DEFAULT 0.5,
      urgency_reason   TEXT DEFAULT NULL,
      triggered_at     TIMESTAMP,
      created_at       TIMESTAMP DEFAULT NOW(),
      cooldown_minutes INT DEFAULT 30
    );

    ALTER TABLE smart_tasks
      ADD COLUMN IF NOT EXISTS user_id        TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS urgency_score  FLOAT DEFAULT 0.5,
      ADD COLUMN IF NOT EXISTS urgency_reason TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS radius_meters  INT DEFAULT 1000;

    CREATE INDEX IF NOT EXISTS idx_tasks_user_status
      ON smart_tasks (user_id, status)
      WHERE status = 'pending';

    CREATE TABLE IF NOT EXISTS places (
      id          SERIAL PRIMARY KEY,
      user_id     TEXT DEFAULT NULL,
      name        TEXT,
      category    VARCHAR(50),
      price_level INT DEFAULT NULL,
      rating      FLOAT DEFAULT NULL,
      geom        geography(Point, 4326)
    );

    ALTER TABLE places
      ADD COLUMN IF NOT EXISTS price_level INT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS rating      FLOAT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS user_id     TEXT DEFAULT NULL;

    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'places' AND column_name = 'geom' AND udt_name = 'geometry'
      ) THEN
        ALTER TABLE places ALTER COLUMN geom TYPE geography(Point, 4326) USING geom::geography;
      END IF;
    END $$;

    CREATE INDEX IF NOT EXISTS idx_places_geom ON places USING GIST (geom);
    CREATE INDEX IF NOT EXISTS idx_places_category ON places (category);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS idx_places_category;
    DROP INDEX IF EXISTS idx_places_geom;
    DROP INDEX IF EXISTS idx_tasks_user_status;
    DROP TABLE IF EXISTS places;
    DROP TABLE IF EXISTS smart_tasks;
  `);
};
