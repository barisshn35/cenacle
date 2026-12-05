-- +goose Up
-- Workflows started by list rows and form submissions (G41, ADR 0071).
ALTER TABLE workflows DROP CONSTRAINT workflows_trigger_kind_check;
ALTER TABLE workflows ADD CONSTRAINT workflows_trigger_kind_check CHECK (trigger_kind IN
    ('manual', 'member_joined', 'reaction', 'keyword', 'schedule', 'webhook', 'list_row', 'form_submitted'));

-- +goose Down
-- The older version knows neither trigger: those workflows are archived, off.
UPDATE workflows SET trigger_kind = 'manual', enabled = false, archived_at = coalesce(archived_at, now())
WHERE trigger_kind IN ('list_row', 'form_submitted');
ALTER TABLE workflows DROP CONSTRAINT workflows_trigger_kind_check;
ALTER TABLE workflows ADD CONSTRAINT workflows_trigger_kind_check CHECK (trigger_kind IN
    ('manual', 'member_joined', 'reaction', 'keyword', 'schedule', 'webhook'));
