-- +goose Up
-- Canvas templates and pages (G39, ADR 0069). A page is a canvas under
-- another one of the same tab (root_id: the tab's canvas); only the tab's
-- canvas has a tab, pages have their own title and position.
ALTER TABLE canvases
    ADD COLUMN parent_id  uuid REFERENCES canvases (id) ON DELETE CASCADE,
    ADD COLUMN root_id    uuid REFERENCES canvases (id) ON DELETE CASCADE,
    ADD COLUMN title      text CHECK (char_length(title) BETWEEN 1 AND 80),
    ADD COLUMN position   double precision NOT NULL DEFAULT 0,
    ADD COLUMN created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD CONSTRAINT canvases_page_check CHECK ((parent_id IS NULL) = (root_id IS NULL) AND (parent_id IS NULL) = (title IS NULL));
CREATE INDEX canvases_root_idx ON canvases (root_id, parent_id, position) WHERE root_id IS NOT NULL;
UPDATE canvases c SET created_by = t.created_by FROM channel_tabs t WHERE t.canvas_id = c.id;

-- Templates of a workspace's canvases.
CREATE TABLE canvas_templates (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    workspace_id uuid        NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    description  text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
    body         text        NOT NULL CHECK (char_length(body) <= 200000),
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX canvas_templates_workspace_idx ON canvas_templates (workspace_id, name);

-- +goose Down
DROP TABLE canvas_templates;
-- Pages go with their documents.
CREATE TEMP TABLE page_docs AS SELECT doc_id FROM canvases WHERE root_id IS NOT NULL;
DELETE FROM canvases WHERE root_id IS NOT NULL;
DELETE FROM docs WHERE id IN (SELECT doc_id FROM page_docs);
DROP TABLE page_docs;
DROP INDEX canvases_root_idx;
ALTER TABLE canvases DROP CONSTRAINT canvases_page_check,
    DROP COLUMN parent_id, DROP COLUMN root_id, DROP COLUMN title, DROP COLUMN position, DROP COLUMN created_by;
