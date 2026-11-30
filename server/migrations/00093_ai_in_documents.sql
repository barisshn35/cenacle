-- +goose Up
-- AI in canvases, files and workflows (G44, ADR 0067): new kinds of the
-- requests counted and kept without their text.
ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_kind_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_kind_check
    CHECK (kind IN ('summary', 'compose', 'ask', 'agent', 'canvas', 'file', 'workflow'));

-- +goose Down
DELETE FROM ai_requests WHERE kind IN ('canvas', 'file', 'workflow');
ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_kind_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_kind_check CHECK (kind IN ('summary', 'compose', 'ask', 'agent'));
