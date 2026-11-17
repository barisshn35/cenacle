-- Socket mode (ADR 0061).

-- name: SetBotSocketMode :exec
UPDATE bots SET socket_mode = @socket_mode WHERE id = @id;

-- name: BotSocketActive :one
-- BotSocketActive tells whether a connected bot may stay connected: its token
-- usable, the bot enabled and in socket mode.
SELECT EXISTS (
    SELECT 1 FROM bot_tokens t JOIN bots b ON b.id = t.bot_id
    WHERE t.id = @token_id AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())
      AND b.disabled_at IS NULL AND b.socket_mode
)::bool;

-- name: ClaimSocketDeliveries :many
-- ClaimSocketDeliveries takes a connected bot's due deliveries for one attempt;
-- one not acknowledged within a minute is sent again. What the bot may no
-- longer get, or did not acknowledge after max_attempts, fails.
UPDATE event_deliveries d SET attempts = d.attempts + 1,
       next_attempt_at = now() + interval '1 minute',
       status = CASE WHEN NOT due.sendable OR d.attempts >= @max_attempts::int THEN 'failed' ELSE d.status END,
       last_error = CASE WHEN NOT due.sendable THEN 'The bot is disabled, unsubscribed or no longer in the channel.'
                         WHEN d.attempts >= @max_attempts::int THEN 'The bot did not acknowledge the event.'
                         ELSE d.last_error END
FROM (
    SELECT ed.id, delivery_sendable(ed.subscription_id, ed.payload) AS sendable
    FROM event_deliveries ed JOIN event_subscriptions s ON s.id = ed.subscription_id
    WHERE s.bot_id = @bot_id AND ed.status = 'pending' AND ed.next_attempt_at <= now()
    ORDER BY ed.id
    LIMIT @row_limit
    FOR UPDATE OF ed SKIP LOCKED
) due
WHERE d.id = due.id
RETURNING d.id, d.event_type, d.payload, d.created_at, d.status;

-- name: AckSocketDelivery :execrows
UPDATE event_deliveries d SET status = 'succeeded', delivered_at = now(), last_error = ''
FROM event_subscriptions s
WHERE d.id = @id AND s.id = d.subscription_id AND s.bot_id = @bot_id AND d.status = 'pending';
