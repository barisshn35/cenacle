-- name: CreateDoc :one
INSERT INTO docs (channel_id, kind, created_by) VALUES (@channel_id, @kind, @created_by)
RETURNING *;

-- name: GetDoc :one
SELECT * FROM docs WHERE id = @id;

-- name: LockDoc :one
-- LockDoc holds the document's row until the transaction ends: updates and
-- snapshots of one document are numbered and folded one at a time.
SELECT * FROM docs WHERE id = @id FOR UPDATE;

-- name: AppendDocUpdate :one
UPDATE docs SET last_seq = last_seq + 1, log_count = log_count + 1,
    log_bytes = log_bytes + octet_length(@data::bytea), updated_at = now()
WHERE id = @id
RETURNING last_seq;

-- name: InsertDocUpdate :exec
INSERT INTO doc_updates (doc_id, seq, data, user_id) VALUES (@doc_id, @seq, @data, @user_id);

-- name: DocUpdatesAfter :many
-- DocUpdatesAfter lists the updates after a number, in order, up to a limit.
SELECT seq, data FROM doc_updates WHERE doc_id = @doc_id AND seq > @after ORDER BY seq LIMIT @row_limit;

-- name: SaveDocSnapshot :exec
UPDATE docs SET state = @state, state_seq = @seq, text = @text, updated_at = now(),
    log_count = (SELECT count(*) FROM doc_updates u WHERE u.doc_id = docs.id AND u.seq > @seq),
    log_bytes = coalesce((SELECT sum(octet_length(u.data)) FROM doc_updates u WHERE u.doc_id = docs.id AND u.seq > @seq), 0)
WHERE id = @id;

-- name: DeleteDocUpdatesUpTo :exec
DELETE FROM doc_updates WHERE doc_id = @doc_id AND seq <= @seq;

-- name: InsertDocVersion :one
INSERT INTO doc_versions (doc_id, seq, state, text, created_by) VALUES (@doc_id, @seq, @state, @text, @created_by)
RETURNING id, seq, created_by, created_at;

-- name: ListDocVersions :many
SELECT v.id, v.seq, v.created_by, v.created_at, coalesce(u.display_name, '')::text AS author_name,
    octet_length(v.text)::integer AS text_bytes
FROM doc_versions v LEFT JOIN users u ON u.id = v.created_by
WHERE v.doc_id = @doc_id ORDER BY v.id DESC LIMIT @row_limit;

-- name: GetDocVersion :one
SELECT * FROM doc_versions WHERE id = @id AND doc_id = @doc_id;

-- name: PruneDocVersions :execrows
-- PruneDocVersions deletes versions older than the cut-off beyond the newest
-- keep of their document, except in channels under legal hold.
DELETE FROM doc_versions v
WHERE v.created_at < @older_than
  AND v.id NOT IN (SELECT k.id FROM doc_versions k WHERE k.doc_id = v.doc_id ORDER BY k.id DESC LIMIT @keep)
  AND NOT EXISTS (SELECT 1 FROM docs d WHERE d.id = v.doc_id AND message_held(d.channel_id, v.created_by, v.created_at));
