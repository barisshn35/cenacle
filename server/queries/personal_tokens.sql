-- Personal access tokens (ADR 0061).

-- name: CreatePersonalToken :one
INSERT INTO personal_tokens (user_id, name, token_hash, scopes, expires_at)
VALUES (@user_id, @name, @token_hash, @scopes, @expires_at)
RETURNING id, name, scopes, created_at, expires_at, last_used_at;

-- name: ListPersonalTokens :many
SELECT id, name, scopes, created_at, expires_at, last_used_at FROM personal_tokens
WHERE user_id = @user_id AND revoked_at IS NULL AND expires_at > now()
ORDER BY created_at DESC;

-- name: CountPersonalTokens :one
SELECT count(*) FROM personal_tokens WHERE user_id = @user_id AND revoked_at IS NULL AND expires_at > now();

-- name: RevokePersonalToken :one
UPDATE personal_tokens SET revoked_at = now()
WHERE id = @id AND user_id = @user_id AND revoked_at IS NULL
RETURNING name;

-- name: RevokeUserPersonalTokens :exec
UPDATE personal_tokens SET revoked_at = now() WHERE user_id = @user_id AND revoked_at IS NULL;

-- name: GetActivePersonalToken :one
-- A token that works now: not revoked or expired, its person active and not a
-- guest, and the installation allowing personal tokens.
SELECT sqlc.embed(t), sqlc.embed(u) FROM personal_tokens t JOIN users u ON u.id = t.user_id
WHERE t.token_hash = @token_hash AND t.revoked_at IS NULL AND t.expires_at > now()
  AND u.deactivated_at IS NULL AND NOT u.is_bot AND u.directory_role IS DISTINCT FROM 'guest'
  AND u.guest_link_id IS NULL AND u.auth_service <> 'remote'
  AND (SELECT personal_tokens_enabled FROM instance_settings);

-- name: TouchPersonalToken :exec
UPDATE personal_tokens SET last_used_at = now()
WHERE id = @id AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute');

-- name: GetPersonalTokensEnabled :one
SELECT personal_tokens_enabled FROM instance_settings;

-- name: SetPersonalTokensEnabled :exec
UPDATE instance_settings SET personal_tokens_enabled = @enabled, updated_at = now();
