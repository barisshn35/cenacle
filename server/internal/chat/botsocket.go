// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/valkey-io/valkey-go"

	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Socket mode (ADR 0061): a bot connects to GET /api/socket with its token
// and receives its events, slash commands and interactions there, so it needs
// no address Cenacle can reach. Events come from the delivery log and are
// acknowledged; commands and interactions are requests the bot answers within
// the 10 seconds they have over HTTP. The connection may be on another
// instance than the request: requests and answers go through Valkey lists.

// SocketPath is the address bots connect to.
const SocketPath = "/api/socket"

// Close codes of the bot socket.
const (
	closeBotEnded websocket.StatusCode = 4003
)

const (
	socketHeartbeat = 25 * time.Second
	// socketPresence is how long a connection counts after its last sign of life.
	socketPresence = 30 * time.Second
	socketAnswer   = 10 * time.Second
	socketPoll     = time.Second
	socketCheck    = time.Minute
	socketBatch    = 50
	// socketReadLimit bounds a frame from a bot (answers carry cards and dialogs).
	socketReadLimit = 256 << 10
)

// CodeSocketModeOff: the bot is not in socket mode.
const CodeSocketModeOff = "socket_mode_off"

// Valkey is what the bot sockets need of the Valkey client.
type Valkey interface {
	Get() (valkey.Client, error)
}

// BotSockets carries requests to connected bots and their answers back.
type BotSockets struct {
	Valkey Valkey
}

func socketKey(bot pgtype.UUID) string   { return "cenacle:botsock:" + uuid(bot).String() }
func requestsKey(bot pgtype.UUID) string { return "cenacle:botreq:" + uuid(bot).String() }
func answerKey(request string) string    { return "cenacle:botans:" + request }
func randomRequestID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// socketRequest is a request waiting for a bot's connection.
type socketRequest struct {
	ID       string          `json:"id"`
	Kind     string          `json:"kind"`
	Data     json.RawMessage `json:"data"`
	Deadline time.Time       `json:"deadline"`
}

// call sends a request to a connected bot and waits for its answer.
func (b *BotSockets) call(ctx context.Context, bot pgtype.UUID, kind string, payload any) ([]byte, error) {
	if b == nil || b.Valkey == nil {
		return nil, fmt.Errorf("%w: socket mode is not available", errBot)
	}
	vc, err := b.Valkey.Get()
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errBot, err)
	}
	// No connection: say so at once rather than after the wait.
	if n, err := vc.Do(ctx, vc.B().Exists().Key(socketKey(bot)).Build()).AsInt64(); err != nil || n == 0 {
		return nil, fmt.Errorf("%w: the bot is not connected", errBot)
	}
	data, _ := json.Marshal(payload)
	req := socketRequest{ID: randomRequestID(), Kind: kind, Data: data, Deadline: time.Now().Add(socketAnswer)}
	raw, _ := json.Marshal(req)
	queue := requestsKey(bot)
	for _, cmd := range vc.DoMulti(ctx,
		vc.B().Rpush().Key(queue).Element(string(raw)).Build(),
		vc.B().Expire().Key(queue).Seconds(int64(socketAnswer/time.Second)+5).Build(),
	) {
		if err := cmd.Error(); err != nil {
			return nil, fmt.Errorf("%w: %w", errBot, err)
		}
	}
	got, err := vc.Do(ctx, vc.B().Blpop().Key(answerKey(req.ID)).Timeout(socketAnswer.Seconds()).Build()).AsStrSlice()
	if err != nil || len(got) != 2 {
		return nil, fmt.Errorf("%w: no answer over the socket", errBot)
	}
	return []byte(got[1]), nil
}

// socketFrame is a frame of the bot socket, either way.
type socketFrame struct {
	Op          string          `json:"op"`
	ID          string          `json:"id,omitempty"`
	Type        string          `json:"type,omitempty"`
	Kind        string          `json:"kind,omitempty"`
	BotID       string          `json:"bot_id,omitempty"`
	CreatedAt   *time.Time      `json:"created_at,omitempty"`
	Data        json.RawMessage `json:"data,omitempty"`
	HeartbeatMs int64           `json:"heartbeat_ms,omitempty"`
}

// ServeBotSocket upgrades GET /api/socket for a bot in socket mode.
func (h *Handlers) ServeBotSocket(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	if p.Bot == nil {
		forbidden(w, r, httpx.CodeForbidden, "Only bots connect here, with a bot token.")
		return
	}
	bot, token := pgtype.UUID{Bytes: p.Bot.ID, Valid: true}, pgtype.UUID{Bytes: p.Bot.TokenID, Valid: true}
	active, err := h.Queries.BotSocketActive(r.Context(), token)
	if err != nil {
		h.unavailable(w, r, "bot socket", err)
		return
	}
	if !active {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeSocketModeOff,
			Detail: "The bot is not in socket mode; turn it on in the bot's settings."})
		return
	}
	if h.Sockets == nil {
		h.unavailable(w, r, "bot socket", errors.New("no bot sockets"))
		return
	}
	vc, err := h.Sockets.Valkey.Get()
	if err != nil {
		h.unavailable(w, r, "bot socket", err)
		return
	}
	// The server's timeouts are meant for plain requests: clear them.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})
	public, _ := url.Parse(h.PublicURL)
	// Programs send no Origin; a page in a browser cannot send a bot token,
	// and one of another site is refused all the same.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{public.Host}})
	if err != nil {
		return
	}
	defer func() { _ = conn.CloseNow() }()
	conn.SetReadLimit(socketReadLimit)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	log := h.Log.With("bot_id", uuid(bot).String(), "request_id", httpx.RequestIDFrom(ctx))

	send := func(f socketFrame) error {
		wctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		b, _ := json.Marshal(f)
		return conn.Write(wctx, websocket.MessageText, b) // safe for concurrent use
	}
	present := func() {
		_ = vc.Do(ctx, vc.B().Set().Key(socketKey(bot)).Value("1").ExSeconds(int64(socketPresence/time.Second)).Build()).Error()
	}
	present()
	if err := send(socketFrame{Op: "hello", BotID: uuid(bot).String(), HeartbeatMs: socketHeartbeat.Milliseconds()}); err != nil {
		return
	}

	// Requests sent on this connection: only their answers are taken.
	var asked sync.Map
	go func() {
		defer cancel()
		for ctx.Err() == nil {
			got, err := vc.Do(ctx, vc.B().Blpop().Key(requestsKey(bot)).Timeout(5).Build()).AsStrSlice()
			if valkey.IsValkeyNil(err) || (err == nil && len(got) != 2) {
				continue
			}
			if err != nil {
				if ctx.Err() == nil {
					log.WarnContext(ctx, "bot socket requests", "error", err)
					time.Sleep(time.Second)
				}
				continue
			}
			var req socketRequest
			if json.Unmarshal([]byte(got[1]), &req) != nil || time.Now().After(req.Deadline) {
				continue
			}
			asked.Store(req.ID, req.Deadline)
			if err := send(socketFrame{Op: "request", ID: req.ID, Kind: req.Kind, Data: req.Data}); err != nil {
				return
			}
		}
	}()

	// What the bot sends: acknowledgements and answers.
	go func() {
		defer cancel()
		for {
			_, b, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var f socketFrame
			if json.Unmarshal(b, &f) != nil {
				continue
			}
			switch f.Op {
			case "ack":
				var id pgtype.UUID
				if id.Scan(f.ID) != nil {
					continue
				}
				if _, err := h.Queries.AckSocketDelivery(ctx, store.AckSocketDeliveryParams{ID: id, BotID: bot}); err != nil {
					log.WarnContext(ctx, "bot socket ack", "error", err)
				}
			case "response":
				deadline, ok := asked.LoadAndDelete(f.ID)
				if !ok || time.Now().After(deadline.(time.Time)) { //nolint:forcetypeassert // only times are stored
					continue
				}
				key := answerKey(f.ID)
				for _, cmd := range vc.DoMulti(ctx,
					vc.B().Rpush().Key(key).Element(string(f.Data)).Build(),
					vc.B().Expire().Key(key).Seconds(int64(socketAnswer/time.Second)+5).Build(),
				) {
					if err := cmd.Error(); err != nil {
						log.WarnContext(ctx, "bot socket answer", "error", err)
					}
				}
			}
		}
	}()

	poll := time.NewTicker(socketPoll)
	defer poll.Stop()
	beat := time.NewTicker(socketHeartbeat)
	defer beat.Stop()
	presence := time.NewTicker(socketPresence / 3)
	defer presence.Stop()
	check := time.NewTicker(socketCheck)
	defer check.Stop()
	for {
		select {
		case <-ctx.Done():
			_ = conn.Close(websocket.StatusGoingAway, "closing")
			return
		case <-poll.C:
			rows, err := h.Queries.ClaimSocketDeliveries(ctx, store.ClaimSocketDeliveriesParams{
				BotID: bot, MaxAttempts: MaxDeliveryAttempts, RowLimit: socketBatch})
			if err != nil {
				if ctx.Err() == nil {
					log.WarnContext(ctx, "bot socket deliveries", "error", err)
				}
				continue
			}
			for _, d := range rows {
				if d.Status != "pending" {
					continue // failed when claimed
				}
				created := d.CreatedAt
				if err := send(socketFrame{Op: "event", ID: uuid(d.ID).String(), Type: d.EventType, CreatedAt: &created, Data: d.Payload}); err != nil {
					return
				}
			}
		case <-beat.C:
			pctx, cancel := context.WithTimeout(ctx, socketHeartbeat)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
		case <-presence.C:
			present()
		case <-check.C:
			// Requests the bot never answered.
			asked.Range(func(id, deadline any) bool {
				if time.Now().After(deadline.(time.Time)) { //nolint:forcetypeassert // only times are stored
					asked.Delete(id)
				}
				return true
			})
			active, err := h.Queries.BotSocketActive(ctx, token)
			if err == nil && !active {
				_ = conn.Close(closeBotEnded, "token revoked, bot disabled or socket mode off")
				return
			}
		}
	}
}
