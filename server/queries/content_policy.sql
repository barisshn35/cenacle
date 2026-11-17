-- Content policy (ADR 0059): DLP rules and incidents, information barriers.

-- name: ListDLPRules :many
SELECT * FROM dlp_rules WHERE workspace_id = $1 ORDER BY created_at;

-- name: ListEnabledDLPRules :many
SELECT * FROM dlp_rules WHERE workspace_id = $1 AND enabled ORDER BY created_at;

-- name: CountDLPRules :one
SELECT count(*) FROM dlp_rules WHERE workspace_id = $1;

-- name: GetDLPRule :one
SELECT * FROM dlp_rules WHERE id = $1;

-- name: CreateDLPRule :one
INSERT INTO dlp_rules (workspace_id, name, detectors, pattern, min_matches, action, exempt_roles, enabled)
VALUES (@workspace_id, @name, @detectors, @pattern, @min_matches, @action, @exempt_roles, @enabled)
RETURNING *;

-- name: UpdateDLPRule :one
UPDATE dlp_rules SET name = @name, detectors = @detectors, pattern = @pattern, min_matches = @min_matches,
    action = @action, exempt_roles = @exempt_roles, enabled = @enabled, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: DeleteDLPRule :execrows
DELETE FROM dlp_rules WHERE id = $1;

-- name: CreateDLPIncident :exec
INSERT INTO dlp_incidents (workspace_id, rule_id, rule_name, action, user_id, channel_id, target, target_id, matches)
VALUES (@workspace_id, @rule_id, @rule_name, @action, sqlc.narg(user_id), sqlc.narg(channel_id), @target,
    sqlc.narg(target_id), @matches);

-- name: ListDLPIncidents :many
-- A page of a workspace's incidents, newest first, before a cursor.
SELECT i.*, coalesce(u.display_name, '') AS user_name,
    CASE WHEN c.kind IN ('direct', 'group') THEN '' ELSE coalesce(c.name, '') END::text AS channel_name
FROM dlp_incidents i
LEFT JOIN users u ON u.id = i.user_id
LEFT JOIN channels c ON c.id = i.channel_id
WHERE i.workspace_id = @workspace_id AND (sqlc.narg(before)::uuid IS NULL OR i.id < sqlc.narg(before)::uuid)
ORDER BY i.id DESC
LIMIT @row_limit;

-- name: PruneDLPIncidents :execrows
DELETE FROM dlp_incidents WHERE created_at < now() - make_interval(days => @days::int);

-- name: ListInfoBarriers :many
SELECT * FROM info_barriers ORDER BY group_a, group_b;

-- name: CountInfoBarriers :one
SELECT count(*) FROM info_barriers;

-- name: CreateInfoBarrier :one
INSERT INTO info_barriers (group_a, group_b, created_by) VALUES (@group_a, @group_b, @created_by)
ON CONFLICT DO NOTHING
RETURNING *;

-- name: DeleteInfoBarrier :one
DELETE FROM info_barriers WHERE id = $1 RETURNING *;

-- name: BarrierToMembers :one
-- Whether a barrier separates a person from anyone in a channel.
WITH mine AS (
    SELECT lower(group_name) AS g FROM user_groups WHERE user_id = @user_id
), across AS (
    SELECT b.group_b AS g FROM info_barriers b JOIN mine ON mine.g = b.group_a
    UNION SELECT b.group_a FROM info_barriers b JOIN mine ON mine.g = b.group_b
)
SELECT EXISTS (
    SELECT 1 FROM channel_members m
    JOIN user_groups ug ON ug.user_id = m.user_id AND lower(ug.group_name) IN (SELECT g FROM across)
    WHERE m.channel_id = @channel_id AND m.user_id <> @user_id
)::boolean;

-- name: BarrierAmong :one
-- Whether a barrier separates any two of these people.
SELECT EXISTS (
    SELECT 1 FROM info_barriers b
    JOIN user_groups ga ON lower(ga.group_name) = b.group_a AND ga.user_id = ANY(@user_ids::uuid[])
    JOIN user_groups gb ON lower(gb.group_name) = b.group_b AND gb.user_id = ANY(@user_ids::uuid[])
    WHERE ga.user_id <> gb.user_id
)::boolean;

-- name: BarredChannels :many
-- Channels a barrier's two sides already share (conversations and private
-- channels), for the administrator who sets it.
SELECT DISTINCT m1.channel_id FROM channel_members m1
JOIN user_groups g1 ON g1.user_id = m1.user_id AND lower(g1.group_name) = @group_a
JOIN channel_members m2 ON m2.channel_id = m1.channel_id
JOIN user_groups g2 ON g2.user_id = m2.user_id AND lower(g2.group_name) = @group_b
JOIN channels c ON c.id = m1.channel_id
WHERE m1.user_id <> m2.user_id AND (c.kind IN ('direct', 'group') OR c.visibility = 'private')
LIMIT 1000;

-- name: BlockFile :exec
-- A file a DLP rule withholds: no download, no text for search.
UPDATE files SET status = 'blocked', content_text = NULL, content_state = 'none' WHERE id = $1;
