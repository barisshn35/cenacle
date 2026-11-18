-- Getting started (G49).

-- name: GettingStarted :one
-- GettingStarted is what Cenacle can tell of a person's first steps, with
-- what they marked themselves.
SELECT
    (u.avatar_id IS NOT NULL)::bool AS picture,
    EXISTS (
        SELECT 1 FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
        WHERE cm.user_id = u.id AND NOT c.is_default AND c.kind NOT IN ('direct', 'group')
    )::bool AS channel,
    EXISTS (SELECT 1 FROM messages m WHERE m.author_id = u.id)::bool AS message,
    EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.user_agent LIKE '%CenacleDesktop/%')::bool AS desktop,
    EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = u.id)::bool AS push,
    coalesce(g.marked, '{}')::text[] AS marked,
    (g.hidden_at IS NOT NULL)::bool AS hidden
FROM users u LEFT JOIN getting_started g ON g.user_id = u.id
WHERE u.id = @user_id;

-- name: PeopleBesides :one
-- PeopleBesides tells whether anyone but this person uses the installation.
SELECT EXISTS (
    SELECT 1 FROM users WHERE id <> @user_id AND NOT is_bot AND deactivated_at IS NULL AND auth_service <> 'remote'
)::bool;

-- name: SetGettingStarted :exec
INSERT INTO getting_started (user_id, marked, hidden_at)
VALUES (@user_id, @marked, CASE WHEN @hidden::bool THEN now() END)
ON CONFLICT (user_id) DO UPDATE SET marked = EXCLUDED.marked,
    hidden_at = CASE WHEN @hidden::bool THEN coalesce(getting_started.hidden_at, now()) END,
    updated_at = now();
