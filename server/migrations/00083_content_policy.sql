-- +goose Up
-- Content policy (ADR 0059). DLP rules of a workspace: detectors and a
-- pattern its owners and admins choose; what they find blocks a message or
-- records an incident.
CREATE TABLE dlp_rules (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    workspace_id uuid        NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    detectors    text[]      NOT NULL DEFAULT '{}'
                             CHECK (detectors <@ ARRAY['card', 'iban', 'tckn', 'email', 'secret']),
    -- A regular expression (RE2), '' for none.
    pattern      text        NOT NULL DEFAULT '' CHECK (char_length(pattern) <= 500),
    -- The rule applies when a text holds at least this many finds.
    min_matches  integer     NOT NULL DEFAULT 1 CHECK (min_matches BETWEEN 1 AND 1000),
    action       text        NOT NULL CHECK (action IN ('block', 'flag')),
    -- Workspace roles the rule does not apply to (none by default).
    exempt_roles text[]      NOT NULL DEFAULT '{}',
    enabled      boolean     NOT NULL DEFAULT true,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (cardinality(detectors) > 0 OR pattern <> '')
);
CREATE INDEX dlp_rules_workspace_idx ON dlp_rules (workspace_id) WHERE enabled;

-- What DLP rules found: never the text, only how many of what, where, whose.
CREATE TABLE dlp_incidents (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    workspace_id uuid        NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    rule_id      uuid        REFERENCES dlp_rules (id) ON DELETE SET NULL,
    rule_name    text        NOT NULL,
    -- blocked: refused (target_id is NULL); flagged: let through and recorded.
    action       text        NOT NULL CHECK (action IN ('blocked', 'flagged')),
    user_id      uuid        REFERENCES users (id) ON DELETE CASCADE,
    channel_id   uuid        REFERENCES channels (id) ON DELETE CASCADE,
    target       text        NOT NULL CHECK (target IN ('message', 'canvas', 'file', 'doc')),
    target_id    uuid,
    -- Finds per detector, e.g. {"card": 2}.
    matches      jsonb       NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dlp_incidents_workspace_idx ON dlp_incidents (workspace_id, id DESC);
CREATE INDEX dlp_incidents_created_idx ON dlp_incidents (created_at);

-- Information barriers: people of one directory group and people of the
-- other may not share a conversation or a private channel. Group names are
-- kept in lower case, the pair in order.
CREATE TABLE info_barriers (
    id         uuid        PRIMARY KEY DEFAULT uuidv7(),
    group_a    text        NOT NULL CHECK (group_a = lower(group_a) AND char_length(group_a) BETWEEN 1 AND 256),
    group_b    text        NOT NULL CHECK (group_b = lower(group_b) AND char_length(group_b) BETWEEN 1 AND 256),
    created_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (group_a < group_b),
    UNIQUE (group_a, group_b)
);
CREATE INDEX info_barriers_b_idx ON info_barriers (group_b);

-- An erased person's traces (erase_user_traces of 00062, last changed in 00071).
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION erase_user_traces(person uuid) RETURNS void LANGUAGE sql AS $$
    DELETE FROM message_reactions WHERE user_id = person;
    DELETE FROM saved_messages WHERE user_id = person;
    DELETE FROM scheduled_messages WHERE owner_id = person OR author_id = person;
    DELETE FROM push_subscriptions WHERE user_id = person;
    DELETE FROM sessions WHERE user_id = person;
    DELETE FROM user_groups WHERE user_id = person;
    DELETE FROM thread_follows WHERE user_id = person;
    DELETE FROM ai_consents WHERE user_id = person;
    DELETE FROM user_fonts WHERE user_id = person;
    DELETE FROM user_sounds WHERE user_id = person;
    DELETE FROM sticker_saves WHERE user_id = person;
    DELETE FROM user_gifs WHERE user_id = person;
    -- DLP incidents stay for compliance, no longer anyone's.
    UPDATE dlp_incidents SET user_id = NULL WHERE user_id = person;
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION erase_user_traces(person uuid) RETURNS void LANGUAGE sql AS $$
    DELETE FROM message_reactions WHERE user_id = person;
    DELETE FROM saved_messages WHERE user_id = person;
    DELETE FROM scheduled_messages WHERE owner_id = person OR author_id = person;
    DELETE FROM push_subscriptions WHERE user_id = person;
    DELETE FROM sessions WHERE user_id = person;
    DELETE FROM user_groups WHERE user_id = person;
    DELETE FROM thread_follows WHERE user_id = person;
    DELETE FROM ai_consents WHERE user_id = person;
    DELETE FROM user_fonts WHERE user_id = person;
    DELETE FROM user_sounds WHERE user_id = person;
    DELETE FROM sticker_saves WHERE user_id = person;
    DELETE FROM user_gifs WHERE user_id = person;
$$;
-- +goose StatementEnd
DROP TABLE info_barriers;
DROP TABLE dlp_incidents;
DROP TABLE dlp_rules;
