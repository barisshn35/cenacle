-- +goose Up
-- Personal access tokens (ADR 0061): people call the API as themselves from
-- their own scripts and tools, once the installation allows it.
ALTER TABLE instance_settings ADD COLUMN personal_tokens_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE personal_tokens (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    token_hash   bytea       NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    -- read: GET requests only; write: every request a token may make.
    scopes       text[]      NOT NULL CHECK (scopes <@ ARRAY['read', 'write']::text[] AND 'read' = ANY (scopes)),
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    last_used_at timestamptz,
    revoked_at   timestamptz
);
CREATE INDEX personal_tokens_user_idx ON personal_tokens (user_id, created_at DESC);

-- +goose Down
DROP TABLE personal_tokens;
ALTER TABLE instance_settings DROP COLUMN personal_tokens_enabled;
