-- +goose Up
-- Canvases written together (G38, ADR 0068): every canvas has a shared
-- document (ADR 0058) holding its Markdown; each snapshot's text is written
-- back to canvases.body. The turn to edit goes; comments come.
ALTER TABLE canvases ADD COLUMN doc_id uuid UNIQUE REFERENCES docs (id);

-- +goose StatementBegin
DO $$
DECLARE
    c record;
    d uuid;
BEGIN
    FOR c IN SELECT id, channel_id, updated_by FROM canvases LOOP
        INSERT INTO docs (channel_id, kind, created_by) VALUES (c.channel_id, 'canvas', c.updated_by)
        RETURNING id INTO d;
        UPDATE canvases SET doc_id = d WHERE id = c.id;
    END LOOP;
END $$;
-- +goose StatementEnd

ALTER TABLE canvases ALTER COLUMN doc_id SET NOT NULL;
ALTER TABLE canvases DROP COLUMN editing_by, DROP COLUMN editing_until;
ALTER TABLE canvases DROP CONSTRAINT canvases_body_check;
ALTER TABLE canvases ADD CONSTRAINT canvases_body_check CHECK (char_length(body) <= 200000);

-- Comments on a canvas, optionally on a passage (quote + an anchor the client
-- encodes from Yjs relative positions), with replies one level deep.
CREATE TABLE canvas_comments (
    id          uuid        PRIMARY KEY DEFAULT uuidv7(),
    canvas_id   uuid        NOT NULL REFERENCES canvases (id) ON DELETE CASCADE,
    parent_id   uuid        REFERENCES canvas_comments (id) ON DELETE CASCADE,
    author_id   uuid        REFERENCES users (id) ON DELETE SET NULL,
    body        text        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    quote       text        NOT NULL DEFAULT '' CHECK (char_length(quote) <= 500),
    anchor      bytea       CHECK (octet_length(anchor) <= 1024),
    resolved_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    resolved_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now(),
    edited_at   timestamptz
);
CREATE INDEX canvas_comments_canvas_idx ON canvas_comments (canvas_id, id);
CREATE INDEX canvas_comments_author_idx ON canvas_comments (author_id);

-- +goose Down
DROP TABLE canvas_comments;
UPDATE canvases SET body = left(body, 50000);
ALTER TABLE canvases DROP CONSTRAINT canvases_body_check;
ALTER TABLE canvases ADD CONSTRAINT canvases_body_check CHECK (char_length(body) <= 50000);
ALTER TABLE canvases ADD COLUMN editing_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN editing_until timestamptz;
ALTER TABLE canvases DROP CONSTRAINT canvases_doc_id_fkey;
DELETE FROM docs d USING canvases c WHERE c.doc_id = d.id;
ALTER TABLE canvases DROP COLUMN doc_id;
