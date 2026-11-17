// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/chat"
)

// Personal access tokens (ADR 0061): a person's API calls from their own
// tools, reading or writing as them and never administering.
func TestPersonalTokens(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	ctx := context.Background()
	admin := s.admin()
	ayse := s.user("pt-a", "Ayşe")
	general := s.general(ayse)
	type made struct {
		ID    string `json:"id"`
		Token string `json:"token"`
	}
	mk := func(who string, body map[string]any) (int, made) {
		var out made
		res := s.call(http.MethodPost, "/api/me/tokens", who, body, &out)
		return res.StatusCode, out
	}

	// Off until the administrators allow them.
	var list struct {
		Allowed bool             `json:"allowed"`
		Tokens  []map[string]any `json:"tokens"`
	}
	s.call(http.MethodGet, "/api/me/tokens", ayse, nil, &list)
	if list.Allowed {
		t.Fatal("personal tokens allowed by default")
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/me/tokens", ayse, map[string]any{"name": "CLI", "scopes": []string{"read"}, "days": 30}); status != http.StatusForbidden || code != chat.CodePersonalTokensOff {
		t.Fatalf("while off = %d %s", status, code)
	}
	if res := s.call(http.MethodPut, "/api/admin/personal-tokens", admin, map[string]bool{"enabled": true}, nil); res.StatusCode != http.StatusOK {
		t.Fatalf("allow = %d", res.StatusCode)
	}
	for _, bad := range []map[string]any{
		{"name": "", "scopes": []string{"read"}, "days": 30},
		{"name": "x", "scopes": []string{"read"}, "days": 1000},
		{"name": "x", "scopes": []string{"admin"}, "days": 30},
	} {
		if status, _ := problemCode(t, s, http.MethodPost, "/api/me/tokens", ayse, bad); status != http.StatusBadRequest {
			t.Errorf("%v = %d", bad, status)
		}
	}

	st, reader := mk(ayse, map[string]any{"name": "Reports", "scopes": []string{"read"}, "days": 30})
	if st != http.StatusCreated || len(reader.Token) != len(auth.PersonalTokenPrefix)+43 {
		t.Fatalf("read token = %d", st)
	}
	_, writer := mk(ayse, map[string]any{"name": "Deploys", "scopes": []string{"read", "write"}, "days": 7})

	// A read token reads as its person and writes nothing.
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", reader.Token, nil, nil); res.StatusCode != http.StatusOK {
		t.Errorf("read messages = %d", res.StatusCode)
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/messages", reader.Token, map[string]string{"body": "hi", "nonce": "pt-nonce-1"}); status != http.StatusForbidden || code != auth.CodeTokenScope {
		t.Errorf("read token posts = %d %s", status, code)
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/messages", writer.Token, map[string]string{"body": "deployed", "nonce": "pt-nonce-2"}); status != http.StatusCreated {
		t.Errorf("write token posts = %d %s", status, code)
	}

	// Never sign-in, sessions, tokens, keys, calls or the real-time connection.
	for _, path := range []string{"/api/session", "/api/sessions", "/api/me/tokens", "/api/me/assistants", "/api/e2e/devices", "/api/me/export"} {
		if status, code := problemCode(t, s, http.MethodGet, path, writer.Token, nil); status != http.StatusForbidden || code != auth.CodeTokenNotAllowed {
			t.Errorf("GET %s = %d %s", path, status, code)
		}
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/ws/ticket", writer.Token, nil); status != http.StatusForbidden || code != auth.CodeTokenNotAllowed {
		t.Errorf("ws ticket = %d %s", status, code)
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/calls", writer.Token, map[string]any{}); status != http.StatusForbidden || code != auth.CodeTokenNotAllowed {
		t.Errorf("start a call = %d %s", status, code)
	}

	// An administrator's token does not administer, under /api/admin or elsewhere.
	_, adminToken := mk(admin, map[string]any{"name": "Ops", "scopes": []string{"read", "write"}, "days": 7})
	if status, code := problemCode(t, s, http.MethodGet, "/api/admin/overview", adminToken.Token, nil); status != http.StatusForbidden || code != auth.CodeTokenNotAllowed {
		t.Errorf("admin overview = %d %s", status, code)
	}
	if status, code := problemCode(t, s, http.MethodPut, "/api/banner", adminToken.Token, map[string]any{"text": "x", "level": "info"}); status != http.StatusForbidden || code != auth.CodeAdminToken {
		t.Errorf("admin banner = %d %s", status, code)
	}

	// Revoked, or the installation stopping them: they stop working.
	if res := s.call(http.MethodDelete, "/api/me/tokens/"+reader.ID, ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("revoke = %d", res.StatusCode)
	}
	if res := s.call(http.MethodDelete, "/api/me/tokens/"+reader.ID, ayse, nil, nil); res.StatusCode != http.StatusNotFound {
		t.Errorf("revoke again = %d", res.StatusCode)
	}
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", reader.Token, nil, nil); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("revoked token = %d", res.StatusCode)
	}
	s.call(http.MethodPut, "/api/admin/personal-tokens", admin, map[string]bool{"enabled": false}, nil)
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", writer.Token, nil, nil); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("token while off = %d", res.StatusCode)
	}
	s.call(http.MethodPut, "/api/admin/personal-tokens", admin, map[string]bool{"enabled": true}, nil)
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", writer.Token, nil, nil); res.StatusCode != http.StatusOK {
		t.Errorf("token allowed again = %d", res.StatusCode)
	}

	// Deactivated people's tokens stop.
	ayseID := s.userID(ayse)
	if _, err := s.pool.Exec(ctx, "UPDATE users SET deactivated_at = now() WHERE id = $1", pg(t, ayseID)); err != nil {
		t.Fatal(err)
	}
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", writer.Token, nil, nil); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("deactivated person's token = %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action IN ('personal_token.created', 'personal_token.revoked', 'personal_token.policy_changed')`); n != 7 {
		t.Errorf("audit = %d", n)
	}
}
