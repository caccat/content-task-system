-- 逐篇调整生成者。NULL 表示继续使用 tasks.content_producer_id。
ALTER TABLE articles
  ADD COLUMN IF NOT EXISTS content_producer_id UUID
  REFERENCES content_producers(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS articles_content_producer_id_idx
  ON articles (content_producer_id);
