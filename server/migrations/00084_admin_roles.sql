-- +goose Up
-- Administrative roles (ADR 0060): parts of the system console given to
-- people who are not instance administrators. Instance administrators
-- (users.is_admin) keep every permission and alone manage roles. A role is
-- held by people and by everyone in a directory group.
CREATE TABLE admin_roles (
    id          uuid        PRIMARY KEY DEFAULT uuidv7(),
    -- The built-in roles' key; NULL for roles administrators make.
    key         text        UNIQUE CHECK (key IN ('viewer', 'user_manager', 'compliance_officer')),
    name        text        NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 80),
    description text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
    permissions text[]      NOT NULL CHECK (cardinality(permissions) > 0 AND permissions <@ ARRAY['console.view', 'users.sessions', 'users.data', 'workspaces.create', 'bots.manage', 'settings.manage', 'security.manage', 'audit.manage']),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_role_members (
    role_id uuid NOT NULL REFERENCES admin_roles (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, user_id)
);
CREATE INDEX admin_role_members_user_idx ON admin_role_members (user_id);

-- Directory groups whose people hold a role (lower case).
CREATE TABLE admin_role_groups (
    role_id    uuid NOT NULL REFERENCES admin_roles (id) ON DELETE CASCADE,
    group_name text NOT NULL CHECK (group_name = lower(group_name) AND char_length(group_name) BETWEEN 1 AND 256),
    PRIMARY KEY (role_id, group_name)
);
CREATE INDEX admin_role_groups_group_idx ON admin_role_groups (group_name);

INSERT INTO admin_roles (key, name, description, permissions) VALUES
    ('viewer', 'Viewer', 'Sees the system console without changing anything.', ARRAY['console.view']),
    ('user_manager', 'User manager', 'Sees the system console and signs people out everywhere.',
        ARRAY['console.view', 'users.sessions']),
    ('compliance_officer', 'Compliance officer',
        'Sees the system console, the audit log and its stream, and exports or erases people''s data.',
        ARRAY['console.view', 'users.data', 'audit.manage']);

-- An erased person's traces (erase_user_traces of 00062, last changed in 00083).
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
$$;
-- +goose StatementEnd
DROP TABLE admin_role_groups;
DROP TABLE admin_role_members;
DROP TABLE admin_roles;
