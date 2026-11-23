-- name: CreateFile :one
INSERT INTO files (workspace_id, channel_id, uploader_id, name, content_type, size, media_kind, duration_ms, waveform, encrypted)
VALUES (@workspace_id, @channel_id, @uploader_id, @name, @content_type, @size,
        sqlc.narg(media_kind), sqlc.narg(duration_ms), sqlc.narg(waveform), @encrypted)
RETURNING *;

-- name: CountUnsentFiles :one
-- CountUnsentFiles counts a person's uploads that no message carries yet.
SELECT count(*) FROM files WHERE uploader_id = @uploader_id AND message_id IS NULL AND attached_at IS NULL;

-- name: GetFile :one
SELECT * FROM files WHERE id = @id;

-- name: GetFileForReader :one
-- GetFileForReader returns a file with the message it belongs to (deleted
-- messages hide their files).
SELECT f.*, (m.deleted_at IS NOT NULL)::boolean AS message_deleted
FROM files f LEFT JOIN messages m ON m.id = f.message_id
WHERE f.id = @id;

-- name: ClaimUpload :one
-- ClaimUpload lets one completion check an upload (for ten minutes): no row
-- when the file is not the uploader's unchecked upload or another
-- completion holds it.
UPDATE files SET check_claim = gen_random_uuid(), check_until = now() + interval '10 minutes'
WHERE id = @id AND uploader_id = @uploader_id AND status = 'uploading'
  AND (check_until IS NULL OR check_until < now())
RETURNING *;

-- name: ReleaseUpload :exec
-- ReleaseUpload gives up a claim that found nothing to check (the upload can
-- be completed again at once).
UPDATE files SET check_until = NULL
WHERE id = @id AND check_claim = @check_claim AND status = 'uploading';

-- name: FinishUpload :one
-- FinishUpload records what the server found out about an uploaded file;
-- only the completion holding the current claim may (no row otherwise).
UPDATE files SET status = @status, content_type = @content_type, width = sqlc.narg(width),
    height = sqlc.narg(height), has_thumbnail = @has_thumbnail, preview_state = @preview_state,
    check_until = NULL
WHERE id = @id AND status = 'uploading' AND check_claim = @check_claim
RETURNING *;

-- name: AttachFiles :execrows
-- AttachFiles gives a new message the uploader's ready files of the channel
-- that no message carries yet.
UPDATE files SET message_id = @message_id, attached_at = now()
WHERE id = ANY(@ids::uuid[]) AND uploader_id = @uploader_id AND channel_id = @channel_id
  AND status = 'ready' AND message_id IS NULL;

-- name: ListMessageFiles :many
SELECT * FROM files WHERE message_id = ANY(@message_ids::uuid[]) ORDER BY id;

-- name: ListChannelFiles :many
-- ListChannelFiles is the files tab: files of the channel's visible messages,
-- newest first, with their uploaders.
SELECT f.*, u.display_name AS uploader_name
FROM files f
JOIN messages m ON m.id = f.message_id AND m.deleted_at IS NULL
JOIN users u ON u.id = f.uploader_id
WHERE f.channel_id = @channel_id AND f.status = 'ready'
  AND (sqlc.narg(before)::uuid IS NULL OR f.id < sqlc.narg(before)::uuid)
ORDER BY f.id DESC
LIMIT @row_limit;

-- name: DeleteUnattachedFile :one
DELETE FROM files WHERE id = @id AND uploader_id = @uploader_id AND message_id IS NULL
RETURNING *;

-- name: ListStaleFiles :many
-- ListStaleFiles finds files to remove: uploads never sent with a message
-- within a day, and files whose message was purged.
SELECT * FROM files
WHERE message_id IS NULL AND (attached_at IS NOT NULL OR created_at < now() - interval '1 day')
ORDER BY created_at
LIMIT @row_limit;

-- name: DeleteFiles :exec
DELETE FROM files WHERE id = ANY(@ids::uuid[]);

-- name: PendingFilePreviews :many
-- PendingFilePreviews are files waiting for the Office converter.
SELECT id, name, content_type, size FROM files
WHERE preview_state = 'pending' AND status = 'ready'
ORDER BY id
LIMIT @row_limit;

-- name: SetFilePreview :execrows
-- SetFilePreview records a conversion; no row when the file went meanwhile.
UPDATE files SET preview_state = @preview_state WHERE id = @id;
