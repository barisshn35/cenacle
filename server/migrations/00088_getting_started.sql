-- +goose Up
-- Getting started (G49): the steps of a person's (and an administrator's)
-- first days. What Cenacle can tell is worked out each time; the person
-- marks the rest done, or hides the list.
CREATE TABLE getting_started (
    user_id    uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    -- Steps the person marked done themselves.
    marked     text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(marked) <= 20),
    hidden_at  timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- An erased person's traces (last changed in 00084).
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
$$;
-- +goose StatementEnd
DROP TABLE getting_started;
