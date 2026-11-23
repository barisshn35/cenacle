-- +goose Up
-- Previews of Office and OpenDocument files (G31, ADR 0064): when the
-- installation runs a converter, such files are converted to PDF once and the
-- PDF is shown in the app. 'pending' waits for the converter, 'done' has a
-- preview, 'none' has none (not convertible, or the conversion failed).
ALTER TABLE files ADD COLUMN preview_state text NOT NULL DEFAULT 'none'
    CHECK (preview_state IN ('none', 'pending', 'done'));
CREATE INDEX files_preview_pending_idx ON files (id) WHERE preview_state = 'pending' AND status = 'ready';

-- +goose Down
-- The stored previews (keys "previews/<file id>") stay in the object store;
-- docs/upgrade says how to remove them.
DROP INDEX files_preview_pending_idx;
ALTER TABLE files DROP COLUMN preview_state;
