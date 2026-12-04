-- +goose Up
-- List views, row comments and form rows (G40, ADR 0070).

-- A named way to show a list: a layout, filters and a sort (config is
-- checked by the server against the list's columns).
CREATE TABLE list_views (
    id         uuid             PRIMARY KEY DEFAULT uuidv7(),
    list_id    uuid             NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
    name       text             NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    layout     text             NOT NULL CHECK (layout IN ('table', 'board', 'calendar', 'gallery')),
    -- {"filters": [{"column", "op", "value"}], "sort": {"column", "desc"},
    --  "group": "<column>", "date": "<column>", "fields": ["<column>"]}
    config     jsonb            NOT NULL DEFAULT '{}',
    position   double precision NOT NULL DEFAULT 0,
    created_by uuid             REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz      NOT NULL DEFAULT now(),
    updated_at timestamptz      NOT NULL DEFAULT now()
);
CREATE INDEX list_views_list_idx ON list_views (list_id, position);

-- Comments on a list's row.
CREATE TABLE list_item_comments (
    id         uuid        PRIMARY KEY DEFAULT uuidv7(),
    item_id    uuid        NOT NULL REFERENCES list_items (id) ON DELETE CASCADE,
    author_id  uuid        REFERENCES users (id) ON DELETE SET NULL,
    body       text        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT now(),
    edited_at  timestamptz
);
CREATE INDEX list_item_comments_item_idx ON list_item_comments (item_id, id);
CREATE INDEX list_item_comments_author_idx ON list_item_comments (author_id);

-- A form can add a row to a list when it is submitted:
-- {"list_id", "title": "<field>", "columns": {"<column>": "<field>"}}.
ALTER TABLE forms ADD COLUMN list_target jsonb;

-- +goose Down
ALTER TABLE forms DROP COLUMN list_target;
DROP TABLE list_item_comments;
DROP TABLE list_views;
