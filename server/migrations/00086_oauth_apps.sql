-- +goose Up
-- OAuth 2.0 apps (ADR 0061): administrators register apps; people allow them
-- to act for them (authorization code with PKCE), and the apps get delegated
-- tokens like personal ones.
CREATE TABLE oauth_apps (
    id            uuid        PRIMARY KEY DEFAULT uuidv7(),
    name          text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    description   text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
    homepage_url  text        NOT NULL DEFAULT '' CHECK (char_length(homepage_url) <= 2000),
    -- Exact addresses the app may receive codes at.
    redirect_uris text[]      NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
    -- What the app may ask for.
    scopes        text[]      NOT NULL CHECK (scopes <@ ARRAY['read', 'write']::text[] AND 'read' = ANY (scopes)),
    -- SHA-256 of the client secret; NULL for public apps (desktop, command line),
    -- which prove themselves with PKCE alone.
    secret_hash   bytea       CHECK (secret_hash IS NULL OR octet_length(secret_hash) = 32),
    created_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    disabled_at   timestamptz
);

-- An authorization request, checked and kept until the person answers it.
CREATE TABLE oauth_requests (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    app_id         uuid        NOT NULL REFERENCES oauth_apps (id) ON DELETE CASCADE,
    redirect_uri   text        NOT NULL,
    scopes         text[]      NOT NULL,
    state          text        NOT NULL DEFAULT '' CHECK (char_length(state) <= 500),
    -- BASE64URL(SHA-256(code_verifier)), the only method allowed.
    code_challenge text        NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
    expires_at     timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX oauth_requests_expires_idx ON oauth_requests (expires_at);

-- What a person allowed an app; removing it ends the app's codes and tokens.
CREATE TABLE oauth_grants (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    app_id       uuid        NOT NULL REFERENCES oauth_apps (id) ON DELETE CASCADE,
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    scopes       text[]      NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    UNIQUE (app_id, user_id)
);
CREATE INDEX oauth_grants_user_idx ON oauth_grants (user_id);

CREATE TABLE oauth_codes (
    code_hash      bytea       PRIMARY KEY CHECK (octet_length(code_hash) = 32),
    grant_id       uuid        NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    redirect_uri   text        NOT NULL,
    code_challenge text        NOT NULL,
    scopes         text[]      NOT NULL,
    expires_at     timestamptz NOT NULL
);
CREATE INDEX oauth_codes_grant_idx ON oauth_codes (grant_id);

-- Access tokens (an hour) and refresh tokens (used once, each use gives a new one).
CREATE TABLE oauth_tokens (
    id         uuid        PRIMARY KEY DEFAULT uuidv7(),
    grant_id   uuid        NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    kind       text        NOT NULL CHECK (kind IN ('access', 'refresh')),
    token_hash bytea       NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    scopes     text[]      NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz
);
CREATE INDEX oauth_tokens_grant_idx ON oauth_tokens (grant_id);
CREATE INDEX oauth_tokens_expires_idx ON oauth_tokens (expires_at);

-- +goose Down
DROP TABLE oauth_tokens;
DROP TABLE oauth_codes;
DROP TABLE oauth_grants;
DROP TABLE oauth_requests;
DROP TABLE oauth_apps;
