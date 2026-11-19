-- +goose Up
-- Drafts kept on the server (G30, ADR 0063): unsent text follows the person
-- from device to device. Never those of encrypted channels; the installation
-- may keep drafts on devices only.
ALTER TABLE instance_settings ADD COLUMN synced_drafts_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE drafts (
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel_id uuid        NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
    -- The thread replied to; NULL for the channel itself.
    root_id    uuid        REFERENCES messages (id) ON DELETE CASCADE,
    body       text        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (user_id, channel_id, root_id)
);
CREATE INDEX drafts_user_idx ON drafts (user_id, updated_at DESC);

-- An erased person's traces (last changed in 00088).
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
    DELETE FROM admin_role_members WHERE user_id = person;
    DELETE FROM getting_started WHERE user_id = person;
    DELETE FROM drafts WHERE user_id = person;
    DELETE FROM assistant_drafts WHERE user_id = person;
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
    -- DLP incidents stay for compliance, no longer anyone's.
    UPDATE dlp_incidents SET user_id = NULL WHERE user_id = person;
    DELETE FROM admin_role_members WHERE user_id = person;
    DELETE FROM getting_started WHERE user_id = person;
$$;
-- +goose StatementEnd
DROP TABLE drafts;
ALTER TABLE instance_settings DROP COLUMN synced_drafts_enabled;
