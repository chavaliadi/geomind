/**
 * user_habits table and store preference columns (store_name, rating, task_id).
 * Matches migration 001 + former runtime ALTER TABLE statements.
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS user_habits (
      id           SERIAL PRIMARY KEY,
      user_id      TEXT NOT NULL,
      category     VARCHAR(50),
      item_text    TEXT,
      store_name   TEXT,
      rating       INT,
      task_id      INT,
      completed_at TIMESTAMP DEFAULT NOW()
    );

    ALTER TABLE user_habits
      ADD COLUMN IF NOT EXISTS store_name TEXT,
      ADD COLUMN IF NOT EXISTS rating     INT,
      ADD COLUMN IF NOT EXISTS task_id    INT;

    CREATE INDEX IF NOT EXISTS idx_habits_user_cat
      ON user_habits (user_id, category, completed_at DESC);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS idx_habits_user_cat;
    DROP TABLE IF EXISTS user_habits;
  `);
};
