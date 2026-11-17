// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type socketFrame struct {
	Op   string          `json:"op"`
	ID   string          `json:"id"`
	Type string          `json:"type"`
	Kind string          `json:"kind"`
	Data json.RawMessage `json:"data"`
}

func dialBot(t *testing.T, s *stack, token, origin string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	h := http.Header{"Authorization": {"Bearer " + token}}
	if origin != "" {
		h.Set("Origin", origin)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.srv.URL, "http")+"/api/socket", &websocket.DialOptions{HTTPHeader: h})
}

func readBotFrame(t *testing.T, c *websocket.Conn, op string) socketFrame {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for {
		_, b, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("waiting for %s: %v", op, err)
		}
		var f socketFrame
		if err := json.Unmarshal(b, &f); err != nil {
			t.Fatal(err)
		}
		if f.Op == op {
			return f
		}
	}
}

func writeBotFrame(t *testing.T, c *websocket.Conn, f any) {
	t.Helper()
	b, _ := json.Marshal(f)
	if err := c.Write(context.Background(), websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
}

// Socket mode (ADR 0061): a bot without an address Cenacle can reach gets its
// events, commands and interactions over its own connection.
func TestBotSocketMode(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("bs-a", "Ayşe")
	general := s.general(ayse)
	b := s.newBot(admin, "Deployer")
	var tok struct{ Secret string }
	s.call(http.MethodPost, "/api/bots/"+b.ID+"/tokens", admin, map[string]any{"name": "socket", "scopes": []string{"messages:read", "messages:write"}}, &tok)
	s.call(http.MethodPost, "/api/channels/"+general+"/members", admin, map[string]string{"user_id": b.UserID}, nil)

	// Not in socket mode: no connection, and addresses are required.
	if _, res, err := dialBot(t, s, tok.Secret, ""); err == nil || res == nil || res.StatusCode != http.StatusConflict {
		t.Fatalf("before socket mode: %v", err)
	}
	if status, _ := problemCode(t, s, http.MethodPost, "/api/bots/"+b.ID+"/commands", admin, map[string]string{"trigger": "deploy", "url": ""}); status != http.StatusBadRequest {
		t.Errorf("command without an address = %d", status)
	}
	var bot struct {
		SocketMode bool `json:"socket_mode"`
	}
	if res := s.call(http.MethodPatch, "/api/bots/"+b.ID, admin, map[string]bool{"socket_mode": true}, &bot); res.StatusCode != http.StatusOK || !bot.SocketMode {
		t.Fatalf("socket mode = %d %+v", res.StatusCode, bot)
	}
	if res := s.call(http.MethodPost, "/api/bots/"+b.ID+"/subscriptions", admin, map[string]any{"url": "", "events": []string{"message.created"}}, nil); res.StatusCode != http.StatusCreated {
		t.Fatalf("subscribe = %d", res.StatusCode)
	}
	if res := s.call(http.MethodPost, "/api/bots/"+b.ID+"/commands", admin, map[string]string{"trigger": "deploy", "url": ""}, nil); res.StatusCode != http.StatusCreated {
		t.Fatalf("command = %d", res.StatusCode)
	}

	// Pages of other sites never connect.
	if _, _, err := dialBot(t, s, tok.Secret, "https://evil.example"); err == nil {
		t.Error("a foreign origin connected")
	}
	// A command for a bot that is not connected fails at once.
	start := time.Now()
	if _, res := s.run(ayse, general, "/deploy", "now"); res.StatusCode < 400 || time.Since(start) > 3*time.Second {
		t.Errorf("not connected = %d after %s", res.StatusCode, time.Since(start))
	}

	// Events wait for the connection; the HTTP sender leaves them alone.
	if _, res := s.send(ayse, general, "ship it", "socket-nonce-1"); res.StatusCode != http.StatusCreated {
		t.Fatalf("send = %d", res.StatusCode)
	}
	if _, err := s.bg.DeliverDue(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := s.count(`SELECT count(*) FROM event_deliveries WHERE status = 'pending' AND attempts = 0`); n != 1 {
		t.Fatalf("pending deliveries = %d", n)
	}

	conn, _, err := dialBot(t, s, tok.Secret, "")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	readBotFrame(t, conn, "hello")
	ev := readBotFrame(t, conn, "event")
	if ev.Type != "message.created" || !strings.Contains(string(ev.Data), "ship it") {
		t.Fatalf("event = %+v", ev)
	}
	writeBotFrame(t, conn, map[string]string{"op": "ack", "id": ev.ID})
	deadline := time.Now().Add(5 * time.Second)
	for s.count(`SELECT count(*) FROM event_deliveries WHERE status = 'succeeded'`) != 1 {
		if time.Now().After(deadline) {
			t.Fatal("the acknowledgement was not recorded")
		}
		time.Sleep(50 * time.Millisecond)
	}

	// A slash command is a request the bot answers on its connection.
	type ran struct {
		out commandResult
		res *http.Response
	}
	done := make(chan ran, 1)
	go func() {
		out, res := s.run(ayse, general, "/deploy", "api")
		done <- ran{out, res}
	}()
	req := readBotFrame(t, conn, "request")
	if req.Kind != "command" || !strings.Contains(string(req.Data), `"text":"api"`) {
		t.Fatalf("request = %+v", req)
	}
	writeBotFrame(t, conn, map[string]any{"op": "response", "id": req.ID, "data": map[string]string{"response_type": "ephemeral", "text": "Deploying api"}})
	got := <-done
	if got.res.StatusCode != http.StatusOK || got.out.Text != "Deploying api" {
		t.Errorf("command = %d %+v", got.res.StatusCode, got.out)
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action = 'bot.socket_mode_changed'`); n != 1 {
		t.Errorf("audit = %d", n)
	}
}
