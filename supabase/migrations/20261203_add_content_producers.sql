CREATE TABLE IF NOT EXISTS content_producers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT content_producers_name_not_blank CHECK (length(trim(name)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS content_producers_name_unique
  ON content_producers (lower(trim(name)));

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS content_producer_id UUID
  REFERENCES content_producers(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS tasks_content_producer_id_idx ON tasks (content_producer_id);

-- 与现有公开的 tasks/websites 表保持相同的访问方式。
GRANT SELECT, INSERT, UPDATE ON content_producers TO anon, authenticated;
REVOKE DELETE ON content_producers FROM anon, authenticated;
