-- +goose Up
-- App surfaces (G45, ADR 0065): message actions, link cards drawn by apps,
-- app views (home and channel tabs) and the app directory. All of them go to
-- the bot's interactions address or socket.

-- Actions a bot adds to every message's menu (up to 5 per bot).
CREATE TABLE bot_message_actions (
    id          uuid        PRIMARY KEY DEFAULT uuidv7(),
    bot_id      uuid        NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    action_id   text        NOT NULL CHECK (action_id ~ '^[a-z0-9_-]{1,64}$'),
    label       text        NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
    description text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
    position    integer     NOT NULL,
    UNIQUE (bot_id, action_id)
);

-- Domains whose links a bot draws as cards; one bot per domain and workspace.
CREATE TABLE bot_link_domains (
    bot_id       uuid NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    domain       text NOT NULL CHECK (domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'),
    PRIMARY KEY (workspace_id, domain)
);
CREATE INDEX bot_link_domains_bot_idx ON bot_link_domains (bot_id);

-- A bot with views has a home in the conversation with it and can be a channel tab.
ALTER TABLE bots ADD COLUMN views boolean NOT NULL DEFAULT false;

-- The cards a bot drew for the first link of a message (replace its preview).
CREATE TABLE message_unfurls (
    message_id  uuid        PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
    bot_id      uuid        NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    url         text        NOT NULL CHECK (char_length(url) <= 2048),
    attachments jsonb       NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX message_unfurls_bot_idx ON message_unfurls (bot_id);

-- Pages a bot drew for a person, kept an hour so that their buttons can be checked.
CREATE TABLE app_views (
    id         uuid        PRIMARY KEY DEFAULT uuidv7(),
    bot_id     uuid        NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel_id uuid        NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
    tab_id     uuid,
    spec       jsonb       NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour'
);
CREATE INDEX app_views_expires_idx ON app_views (expires_at);
CREATE INDEX app_views_bot_idx ON app_views (bot_id);

-- A channel tab can show an app's view.
ALTER TABLE channel_tabs ADD COLUMN bot_id uuid REFERENCES bots (id) ON DELETE CASCADE;
ALTER TABLE channel_tabs DROP CONSTRAINT channel_tabs_kind_check;
ALTER TABLE channel_tabs ADD CONSTRAINT channel_tabs_kind_check CHECK (kind IN ('canvas', 'list', 'link', 'app'));
ALTER TABLE channel_tabs ADD CONSTRAINT channel_tabs_app_check CHECK ((kind = 'app') = (bot_id IS NOT NULL));
CREATE INDEX channel_tabs_bot_idx ON channel_tabs (bot_id) WHERE bot_id IS NOT NULL;

-- +goose Down
DELETE FROM channel_tabs WHERE kind = 'app';
DROP INDEX channel_tabs_bot_idx;
ALTER TABLE channel_tabs DROP CONSTRAINT channel_tabs_app_check;
ALTER TABLE channel_tabs DROP CONSTRAINT channel_tabs_kind_check;
ALTER TABLE channel_tabs ADD CONSTRAINT channel_tabs_kind_check CHECK (kind IN ('canvas', 'list', 'link'));
ALTER TABLE channel_tabs DROP COLUMN bot_id;
DROP TABLE app_views;
DROP TABLE message_unfurls;
ALTER TABLE bots DROP COLUMN views;
DROP TABLE bot_link_domains;
DROP TABLE bot_message_actions;
