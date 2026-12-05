-- +goose Up
-- Playbook runs with updates, a timeline and a retrospective (G42, ADR 0072).
-- {"channel": "choose" | "public" | "private", "invite": [user ids],
--  "broadcast_channel_id", "update_every_minutes", "retro": bool,
--  "retro_template", "metrics": [{"id", "name", "kind", "target"}]}
ALTER TABLE playbooks ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';

ALTER TABLE playbook_runs
    ADD COLUMN summary              text        NOT NULL DEFAULT '' CHECK (char_length(summary) <= 4000),
    ADD COLUMN summary_at           timestamptz,
    ADD COLUMN broadcast_channel_id uuid        REFERENCES channels (id) ON DELETE SET NULL,
    ADD COLUMN update_every_minutes integer     NOT NULL DEFAULT 0 CHECK (update_every_minutes BETWEEN 0 AND 10080),
    ADD COLUMN next_update_at       timestamptz,
    ADD COLUMN reminded_at          timestamptz,
    ADD COLUMN retro                text        NOT NULL DEFAULT '' CHECK (char_length(retro) <= 20000),
    ADD COLUMN retro_at             timestamptz,
    -- {"<metric id>": number}
    ADD COLUMN metrics              jsonb       NOT NULL DEFAULT '{}',
    -- The playbook's retrospective and metrics as copied when the run started:
    -- {"retro": bool, "retro_template", "metrics": [{"id", "name", "kind", "target"}]}
    ADD COLUMN plan                 jsonb       NOT NULL DEFAULT '{}';
CREATE INDEX playbook_runs_reminder_idx ON playbook_runs (next_update_at) WHERE status = 'active';

-- What happened in a run, in order.
CREATE TABLE playbook_run_events (
    id         uuid        PRIMARY KEY DEFAULT uuidv7(),
    run_id     uuid        NOT NULL REFERENCES playbook_runs (id) ON DELETE CASCADE,
    kind       text        NOT NULL CHECK (kind IN ('started', 'update', 'item_done', 'item_undone', 'item_skipped',
                                                    'item_assigned', 'item_due', 'owner', 'finished', 'retro')),
    user_id    uuid        REFERENCES users (id) ON DELETE SET NULL,
    -- An item's title, an update's text, a new owner's or assignee's name.
    text       text        NOT NULL DEFAULT '' CHECK (char_length(text) <= 4000),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX playbook_run_events_run_idx ON playbook_run_events (run_id, id);
CREATE INDEX playbook_run_events_user_idx ON playbook_run_events (user_id);

-- +goose Down
DROP TABLE playbook_run_events;
DROP INDEX playbook_runs_reminder_idx;
ALTER TABLE playbook_runs DROP COLUMN summary, DROP COLUMN summary_at, DROP COLUMN broadcast_channel_id,
    DROP COLUMN update_every_minutes, DROP COLUMN next_update_at, DROP COLUMN reminded_at,
    DROP COLUMN retro, DROP COLUMN retro_at, DROP COLUMN metrics, DROP COLUMN plan;
ALTER TABLE playbooks DROP COLUMN settings;
