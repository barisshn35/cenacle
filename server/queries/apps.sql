-- App surfaces (ADR 0065): message actions, link cards, views, the directory.

-- name: ListBotMessageActions :many
SELECT * FROM bot_message_actions WHERE bot_id = @bot_id ORDER BY position;

-- name: DeleteBotMessageActions :exec
DELETE FROM bot_message_actions WHERE bot_id = @bot_id;

-- name: InsertBotMessageAction :exec
INSERT INTO bot_message_actions (bot_id, action_id, label, description, position)
VALUES (@bot_id, @action_id, @label, @description, @position);

-- name: ListBotLinkDomains :many
SELECT domain FROM bot_link_domains WHERE bot_id = @bot_id ORDER BY domain;

-- name: DeleteBotLinkDomains :exec
DELETE FROM bot_link_domains WHERE bot_id = @bot_id;

-- name: InsertBotLinkDomain :exec
INSERT INTO bot_link_domains (bot_id, workspace_id, domain) VALUES (@bot_id, @workspace_id, @domain);

-- name: SetBotViews :exec
UPDATE bots SET views = @views WHERE id = @id;

-- name: DeleteAppTabs :many
-- DeleteAppTabs removes a bot's channel tabs (its views were switched off)
-- and returns their channels.
DELETE FROM channel_tabs WHERE bot_id = @bot_id RETURNING channel_id;

-- name: ListApps :many
-- ListApps lists a workspace's enabled bots other than its own, for the
-- directory.
SELECT b.id, b.user_id, b.description, b.views, u.display_name,
       (b.interactions_url IS NOT NULL OR b.socket_mode)::boolean AS interactive
FROM bots b JOIN users u ON u.id = b.user_id
WHERE b.workspace_id = @workspace_id AND NOT b.is_system AND b.disabled_at IS NULL
ORDER BY lower(u.display_name), b.id;

-- name: ListWorkspaceMessageActions :many
SELECT a.* FROM bot_message_actions a JOIN bots b ON b.id = a.bot_id
WHERE b.workspace_id = @workspace_id AND b.disabled_at IS NULL
ORDER BY a.bot_id, a.position;

-- name: ListWorkspaceLinkDomains :many
SELECT d.bot_id, d.domain FROM bot_link_domains d JOIN bots b ON b.id = d.bot_id
WHERE d.workspace_id = @workspace_id AND b.disabled_at IS NULL
ORDER BY d.domain;

-- name: GetAppBot :one
-- GetAppBot returns a workspace's enabled bot that takes interactions.
SELECT b.id, b.workspace_id, b.user_id, b.views, b.socket_mode, u.display_name,
       coalesce(b.interactions_url, '')::text AS url, coalesce(b.interactions_secret, '')::text AS secret
FROM bots b JOIN users u ON u.id = b.user_id
WHERE b.id = @id AND b.disabled_at IS NULL AND NOT b.is_system
  AND (b.interactions_url IS NOT NULL OR b.socket_mode);

-- name: GetBotMessageAction :one
SELECT * FROM bot_message_actions WHERE bot_id = @bot_id AND action_id = @action_id;

-- name: LinkDomainBot :one
-- LinkDomainBot returns the bot with the most specific claim on one of the
-- given domains (a host and its parents) in a workspace.
SELECT b.id, b.user_id, b.socket_mode, u.display_name,
       coalesce(b.interactions_url, '')::text AS url, coalesce(b.interactions_secret, '')::text AS secret
FROM bot_link_domains d JOIN bots b ON b.id = d.bot_id JOIN users u ON u.id = b.user_id
WHERE d.workspace_id = @workspace_id AND d.domain = ANY(@domains::text[])
  AND b.disabled_at IS NULL AND (b.interactions_url IS NOT NULL OR b.socket_mode)
ORDER BY char_length(d.domain) DESC
LIMIT 1;

-- name: GetLinkMessage :one
-- GetLinkMessage returns what the link job needs to offer a link to a bot.
SELECT m.author_id, u.display_name AS author_name, c.workspace_id, c.name AS channel_name, c.kind AS channel_kind
FROM messages m JOIN channels c ON c.id = m.channel_id JOIN users u ON u.id = m.author_id
WHERE m.id = @id;

-- name: IsChannelMember :one
SELECT EXISTS (SELECT 1 FROM channel_members WHERE channel_id = @channel_id AND user_id = @user_id)::boolean;

-- name: SaveUnfurl :exec
INSERT INTO message_unfurls (message_id, bot_id, url, attachments)
VALUES (@message_id, @bot_id, @url, @attachments)
ON CONFLICT (message_id) DO UPDATE SET bot_id = EXCLUDED.bot_id, url = EXCLUDED.url,
    attachments = EXCLUDED.attachments, created_at = now();

-- name: DeleteUnfurl :exec
DELETE FROM message_unfurls WHERE message_id = @message_id;

-- name: ListUnfurls :many
-- ListUnfurls returns the link cards to show on messages.
SELECT f.message_id, f.url, f.attachments, u.id AS app_user_id, u.display_name AS app_name
FROM message_unfurls f
JOIN messages m ON m.id = f.message_id AND m.link_state = 'done' AND m.link_url = f.url
JOIN bots b ON b.id = f.bot_id
JOIN users u ON u.id = b.user_id
WHERE f.message_id = ANY(@message_ids::uuid[]);

-- name: CreateAppView :one
INSERT INTO app_views (bot_id, user_id, channel_id, tab_id, spec)
VALUES (@bot_id, @user_id, @channel_id, sqlc.narg(tab_id), @spec)
RETURNING id;

-- name: GetAppView :one
SELECT v.*, u.display_name AS app_name, b.socket_mode, b.views,
       coalesce(b.interactions_url, '')::text AS url, coalesce(b.interactions_secret, '')::text AS secret
FROM app_views v JOIN bots b ON b.id = v.bot_id JOIN users u ON u.id = b.user_id
WHERE v.id = @id AND v.user_id = @user_id AND v.expires_at > now()
  AND b.disabled_at IS NULL AND (b.interactions_url IS NOT NULL OR b.socket_mode);

-- name: UpdateAppView :exec
UPDATE app_views SET spec = @spec, expires_at = now() + interval '1 hour' WHERE id = @id;

-- name: PurgeAppViews :execrows
DELETE FROM app_views WHERE expires_at <= now();

-- name: GetBotByUser :one
SELECT * FROM bots WHERE user_id = @user_id;
