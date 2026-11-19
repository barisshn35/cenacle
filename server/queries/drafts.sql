-- name: GetSyncedDraftsEnabled :one
SELECT synced_drafts_enabled FROM instance_settings;

-- name: SetSyncedDraftsEnabled :exec
UPDATE instance_settings SET synced_drafts_enabled = @enabled, updated_at = now();

-- name: ListDrafts :many
-- A person's drafts in the channels they are still in (never encrypted or
-- archived ones), newest first.
SELECT d.channel_id, d.root_id, d.body, d.updated_at, c.workspace_id
FROM drafts d
JOIN channels c ON c.id = d.channel_id
JOIN channel_members m ON m.channel_id = d.channel_id AND m.user_id = d.user_id
WHERE d.user_id = @user_id AND NOT c.encrypted AND c.archived_at IS NULL
ORDER BY d.updated_at DESC
LIMIT 500;

-- name: CountDrafts :one
SELECT count(*) FROM drafts WHERE user_id = @user_id;

-- name: SetDraft :one
INSERT INTO drafts (user_id, channel_id, root_id, body)
VALUES (@user_id, @channel_id, sqlc.narg(root_id), @body)
ON CONFLICT (user_id, channel_id, root_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()
RETURNING updated_at;

-- name: DeleteDraft :execrows
DELETE FROM drafts
WHERE user_id = @user_id AND channel_id = @channel_id AND root_id IS NOT DISTINCT FROM sqlc.narg(root_id);

-- name: DeleteAllDrafts :execrows
-- The installation keeps drafts on devices only from now on.
DELETE FROM drafts;

-- name: PruneDrafts :execrows
-- Drafts no one can send any more: the person left the channel, or it was
-- encrypted or archived since.
DELETE FROM drafts d
USING channels c
WHERE c.id = d.channel_id
  AND (c.encrypted OR c.archived_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = d.channel_id AND m.user_id = d.user_id));
