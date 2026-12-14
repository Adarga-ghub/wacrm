-- ============================================================
-- 076_remove_document_bucket_limit.sql
--
-- Removes the per-bucket `file_size_limit` on `flow-media` (016) and
-- `chat-media` (023) so documents larger than 100 MB can be uploaded
-- for the "Send Document" automation step, the Flows send_media node
-- and the inbox composer. Requested by the account owner to test
-- sending documents over Meta's documented 100 MB Cloud API limit.
--
-- NULL means "no bucket limit": uploads are then capped only by the
-- project-wide "Upload file size limit" (Dashboard → Storage →
-- Settings), which must be at least as large as the biggest file.
--
-- Images (5 MB) and video/audio (16 MB) are still enforced in the
-- app (`MEDIA_MAX_BYTES_BY_KIND` in src/lib/storage/upload-media.ts).
--
-- To revert: re-run 058_raise_media_bucket_limit.sql (100 MB).
-- Idempotent — safe to re-run.
-- ============================================================

UPDATE storage.buckets
SET file_size_limit = NULL
WHERE id IN ('flow-media', 'chat-media');
