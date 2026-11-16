-- +goose Up
-- Shared documents edited together (ADR 0058): Yjs documents of a channel. The
-- server does not read Yjs; it keeps the updates in order (seq, per document)
-- until a client folds them into a snapshot, which is kept as a version with
-- its plain text (search, export, AI).
CREATE TABLE docs (
    id          uuid        PRIMARY KEY DEFAULT uuidv7(),
    channel_id  uuid        NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
    kind        text        NOT NULL CHECK (kind IN ('canvas', 'page', 'whiteboard')),
    created_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    -- The latest snapshot: the document as one Yjs update, up to state_seq.
    state       bytea,
    state_seq   bigint      NOT NULL DEFAULT 0,
    text        text        NOT NULL DEFAULT '',
    -- The last update's number, and the log not yet folded into the snapshot.
    last_seq    bigint      NOT NULL DEFAULT 0,
    log_count   integer     NOT NULL DEFAULT 0,
    log_bytes   bigint      NOT NULL DEFAULT 0,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (state_seq <= last_seq)
);
CREATE INDEX docs_channel_idx ON docs (channel_id);

CREATE TABLE doc_updates (
    doc_id     uuid        NOT NULL REFERENCES docs (id) ON DELETE CASCADE,
    seq        bigint      NOT NULL,
    data       bytea       NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 65536),
    user_id    uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (doc_id, seq)
);

CREATE TABLE doc_versions (
    id         uuid        PRIMARY KEY DEFAULT uuidv7(),
    doc_id     uuid        NOT NULL REFERENCES docs (id) ON DELETE CASCADE,
    seq        bigint      NOT NULL,
    state      bytea       NOT NULL,
    text       text        NOT NULL,
    created_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX doc_versions_doc_idx ON doc_versions (doc_id, id DESC);

-- +goose Down
DROP TABLE doc_versions;
DROP TABLE doc_updates;
DROP TABLE docs;
