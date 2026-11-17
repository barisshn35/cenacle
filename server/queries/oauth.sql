-- OAuth 2.0 apps (ADR 0061).

-- name: ListOAuthApps :many
SELECT a.*, (SELECT count(*) FROM oauth_grants g WHERE g.app_id = a.id)::bigint AS people
FROM oauth_apps a ORDER BY a.name, a.id;

-- name: CountOAuthApps :one
SELECT count(*) FROM oauth_apps;

-- name: GetOAuthApp :one
SELECT * FROM oauth_apps WHERE id = @id;

-- name: CreateOAuthApp :one
INSERT INTO oauth_apps (name, description, homepage_url, redirect_uris, scopes, secret_hash, created_by)
VALUES (@name, @description, @homepage_url, @redirect_uris, @scopes, sqlc.narg(secret_hash), @created_by)
RETURNING *;

-- name: UpdateOAuthApp :one
UPDATE oauth_apps AS a SET name = @name, description = @description, homepage_url = @homepage_url,
    redirect_uris = @redirect_uris, scopes = @scopes,
    disabled_at = CASE WHEN @disabled::bool THEN coalesce(a.disabled_at, now()) END,
    updated_at = now()
WHERE a.id = @id
RETURNING *;

-- name: SetOAuthAppSecret :one
UPDATE oauth_apps SET secret_hash = @secret_hash, updated_at = now()
WHERE id = @id AND secret_hash IS NOT NULL
RETURNING *;

-- name: DeleteOAuthApp :one
DELETE FROM oauth_apps WHERE id = @id RETURNING name;

-- name: CreateOAuthRequest :one
INSERT INTO oauth_requests (app_id, redirect_uri, scopes, state, code_challenge)
VALUES (@app_id, @redirect_uri, @scopes, @state, @code_challenge)
RETURNING id;

-- name: GetOAuthRequest :one
-- GetOAuthRequest is a request still waiting for an answer, with its app.
SELECT sqlc.embed(r), sqlc.embed(a) FROM oauth_requests r JOIN oauth_apps a ON a.id = r.app_id
WHERE r.id = @id AND r.expires_at > now() AND a.disabled_at IS NULL;

-- name: TakeOAuthRequest :one
-- TakeOAuthRequest answers a request: it can be answered once.
DELETE FROM oauth_requests WHERE id = @id AND expires_at > now() RETURNING *;

-- name: UpsertOAuthGrant :one
INSERT INTO oauth_grants (app_id, user_id, scopes) VALUES (@app_id, @user_id, @scopes)
ON CONFLICT (app_id, user_id) DO UPDATE SET scopes = EXCLUDED.scopes, updated_at = now()
RETURNING *;

-- name: CreateOAuthCode :exec
INSERT INTO oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, scopes, expires_at)
VALUES (@code_hash, @grant_id, @redirect_uri, @code_challenge, @scopes, now() + interval '1 minute');

-- name: TakeOAuthCode :one
-- TakeOAuthCode redeems a code once, for the app it was given to.
DELETE FROM oauth_codes c USING oauth_grants g
WHERE c.code_hash = @code_hash AND g.id = c.grant_id AND g.app_id = @app_id
RETURNING c.grant_id, c.redirect_uri, c.code_challenge, c.scopes, c.expires_at;

-- name: CreateOAuthToken :exec
INSERT INTO oauth_tokens (grant_id, kind, token_hash, scopes, expires_at)
VALUES (@grant_id, @kind, @token_hash, @scopes, @expires_at);

-- name: UseOAuthRefreshToken :one
-- UseOAuthRefreshToken spends a refresh token of the app once.
UPDATE oauth_tokens t SET used_at = now()
FROM oauth_grants g
WHERE t.token_hash = @token_hash AND t.kind = 'refresh' AND t.used_at IS NULL AND t.expires_at > now()
  AND g.id = t.grant_id AND g.app_id = @app_id
RETURNING t.grant_id, t.scopes;

-- name: SpentOAuthRefreshToken :one
-- SpentOAuthRefreshToken finds the grant of a refresh token of the app that
-- was already used: someone else holds a copy.
SELECT t.grant_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
WHERE t.token_hash = @token_hash AND t.kind = 'refresh' AND t.used_at IS NOT NULL AND g.app_id = @app_id;

-- name: GetOAuthTokenGrant :one
-- GetOAuthTokenGrant is the grant of a token of the app, for revoking it.
SELECT t.id, t.kind, t.grant_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
WHERE t.token_hash = @token_hash AND g.app_id = @app_id;

-- name: DeleteOAuthToken :exec
DELETE FROM oauth_tokens WHERE id = @id;

-- name: DeleteOAuthGrant :one
DELETE FROM oauth_grants WHERE id = @id RETURNING app_id, user_id;

-- name: GetActiveOAuthToken :one
-- An access token that works now: its app enabled and its person active and
-- not a guest.
SELECT sqlc.embed(t), sqlc.embed(u), a.id AS app_id, a.name AS app_name, a.scopes AS app_scopes
FROM oauth_tokens t
JOIN oauth_grants g ON g.id = t.grant_id
JOIN oauth_apps a ON a.id = g.app_id AND a.disabled_at IS NULL
JOIN users u ON u.id = g.user_id
WHERE t.token_hash = @token_hash AND t.kind = 'access' AND t.expires_at > now()
  AND u.deactivated_at IS NULL AND NOT u.is_bot AND u.directory_role IS DISTINCT FROM 'guest'
  AND u.guest_link_id IS NULL AND u.auth_service <> 'remote';

-- name: TouchOAuthGrant :exec
UPDATE oauth_grants SET last_used_at = now()
WHERE id = @id AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute');

-- name: ListUserOAuthGrants :many
SELECT g.id, g.scopes, g.created_at, g.last_used_at, a.id AS app_id, a.name, a.description, a.homepage_url
FROM oauth_grants g JOIN oauth_apps a ON a.id = g.app_id
WHERE g.user_id = @user_id ORDER BY a.name, g.id;

-- name: DeleteUserOAuthGrant :one
DELETE FROM oauth_grants WHERE id = @id AND user_id = @user_id RETURNING app_id;

-- name: DeleteUserOAuthGrants :exec
DELETE FROM oauth_grants WHERE user_id = @user_id;

-- name: PruneOAuth :exec
-- PruneOAuth removes requests, codes and tokens that can no longer be used.
WITH r AS (DELETE FROM oauth_requests WHERE expires_at < now()),
     c AS (DELETE FROM oauth_codes WHERE expires_at < now())
DELETE FROM oauth_tokens WHERE expires_at < now() - interval '1 day';
