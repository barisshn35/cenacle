-- +goose Up
-- Socket mode (ADR 0061): a bot that connects to Cenacle over a WebSocket
-- receives its events, commands and interactions there instead of at
-- addresses Cenacle calls.
ALTER TABLE bots ADD COLUMN socket_mode boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE bots DROP COLUMN socket_mode;
