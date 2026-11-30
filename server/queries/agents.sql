-- AI agents in channels (ADR 0066).

-- name: ListAgents :many
SELECT sqlc.embed(b), sqlc.embed(a), u.display_name
FROM ai_agents a JOIN bots b ON b.id = a.bot_id JOIN users u ON u.id = b.user_id
WHERE b.workspace_id = @workspace_id
ORDER BY lower(u.display_name), b.id;

-- name: GetAgent :one
SELECT sqlc.embed(b), sqlc.embed(a), u.display_name
FROM ai_agents a JOIN bots b ON b.id = a.bot_id JOIN users u ON u.id = b.user_id
WHERE a.bot_id = @bot_id;

-- name: CountAgents :one
SELECT count(*)::int FROM ai_agents a JOIN bots b ON b.id = a.bot_id WHERE b.workspace_id = @workspace_id;

-- name: CreateAgent :one
INSERT INTO ai_agents (bot_id, instructions, model, tools)
VALUES (@bot_id, @instructions, @model, @tools)
RETURNING *;

-- name: UpdateAgent :one
UPDATE ai_agents SET instructions = @instructions, model = @model, tools = @tools, updated_at = now()
WHERE bot_id = @bot_id
RETURNING *;

-- name: QueueAgentRuns :exec
-- QueueAgentRuns asks the agents a message is for: those it mentions, or the
-- one a one-to-one conversation is with; only agents in the channel.
INSERT INTO agent_runs (bot_id, message_id, channel_id, user_id)
SELECT b.id, @message_id, @channel_id, @user_id
FROM ai_agents a
JOIN bots b ON b.id = a.bot_id AND b.disabled_at IS NULL
JOIN channel_members cm ON cm.channel_id = @channel_id AND cm.user_id = b.user_id
WHERE b.user_id = ANY(@mentioned::uuid[]) OR @direct::boolean
ON CONFLICT (bot_id, message_id) DO NOTHING;

-- name: FailStaleAgentRuns :exec
-- FailStaleAgentRuns ends runs a stopped server left running.
UPDATE agent_runs SET status = 'failed', reason = 'interrupted', finished_at = now()
WHERE status = 'running' AND created_at < now() - interval '10 minutes';

-- name: ClaimAgentRuns :many
UPDATE agent_runs SET status = 'running'
WHERE id IN (
    SELECT r.id FROM agent_runs r WHERE r.status = 'pending'
    ORDER BY r.created_at LIMIT @row_limit FOR UPDATE SKIP LOCKED
)
RETURNING *;

-- name: FinishAgentRun :exec
UPDATE agent_runs SET status = @status, tools_used = @tools_used, input_chars = @input_chars,
    output_chars = @output_chars, reason = @reason, answer_id = sqlc.narg(answer_id), finished_at = now()
WHERE id = @id;

-- name: ListAgentRuns :many
SELECT r.*, u.display_name AS user_name, c.name AS channel_name, c.kind AS channel_kind
FROM agent_runs r JOIN users u ON u.id = r.user_id JOIN channels c ON c.id = r.channel_id
WHERE r.bot_id = @bot_id
ORDER BY r.created_at DESC
LIMIT 100;

-- name: PruneAgentRuns :execrows
DELETE FROM agent_runs WHERE created_at < now() - interval '30 days';

-- name: GetRunMessage :one
-- GetRunMessage returns the message an agent was asked with, as it is now.
SELECT m.id, m.channel_id, m.root_id, m.body, m.deleted_at, m.burn_seconds, m.author_id
FROM messages m WHERE m.id = @id;
