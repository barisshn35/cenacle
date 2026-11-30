-- +goose Up
-- AI agents in channels (G43, ADR 0066): a bot account that answers with the
-- server's model when someone mentions it, as that person and with read-only
-- tools.

CREATE TABLE ai_agents (
    bot_id       uuid        PRIMARY KEY REFERENCES bots (id) ON DELETE CASCADE,
    instructions text        NOT NULL DEFAULT '' CHECK (char_length(instructions) <= 4000),
    model        text        NOT NULL CHECK (char_length(model) BETWEEN 1 AND 200),
    tools        text[]      NOT NULL DEFAULT '{}',
    updated_at   timestamptz NOT NULL DEFAULT now()
);

-- A turn of an agent: asked by a message, answered by the job. No text is kept.
CREATE TABLE agent_runs (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    bot_id       uuid        NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    message_id   uuid        NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
    channel_id   uuid        NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    status       text        NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'answered', 'failed', 'refused')),
    tools_used   text[]      NOT NULL DEFAULT '{}',
    input_chars  integer     NOT NULL DEFAULT 0,
    output_chars integer     NOT NULL DEFAULT 0,
    reason       text        NOT NULL DEFAULT '' CHECK (char_length(reason) <= 200),
    answer_id    uuid,
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    UNIQUE (bot_id, message_id)
);
CREATE INDEX agent_runs_pending_idx ON agent_runs (created_at) WHERE status = 'pending';
CREATE INDEX agent_runs_bot_idx ON agent_runs (bot_id, created_at DESC);

-- The person's AI requests count the agents' answers too.
ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_kind_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_kind_check CHECK (kind IN ('summary', 'compose', 'ask', 'agent'));

-- +goose Down
DELETE FROM ai_requests WHERE kind = 'agent';
ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_kind_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_kind_check CHECK (kind IN ('summary', 'compose', 'ask'));
DROP TABLE agent_runs;
DROP TABLE ai_agents;
