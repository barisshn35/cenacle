// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/chat"
)

type draftList struct {
	Enabled bool `json:"enabled"`
	Drafts  []struct {
		ChannelID   string  `json:"channel_id"`
		RootID      *string `json:"root_id"`
		WorkspaceID string  `json:"workspace_id"`
		Body        string  `json:"body"`
	} `json:"drafts"`
}

// Drafts kept on the server (G30, ADR 0063): they follow the person, stay
// theirs, and never hold an encrypted channel's text.
func TestDrafts(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("dr-a", "Ayşe")
	mert := s.user("dr-m", "Mert")
	general := s.general(ayse)
	list := func(who string) draftList {
		var l draftList
		if res := s.call(http.MethodGet, "/api/me/drafts", who, nil, &l); res.StatusCode != http.StatusOK {
			t.Fatalf("list = %d", res.StatusCode)
		}
		return l
	}
	put := func(who, channel, query, body string) int {
		return s.call(http.MethodPut, "/api/me/drafts/"+channel+query, who, map[string]string{"body": body}, nil).StatusCode
	}

	// A channel draft and a thread draft are kept apart, and replaced in place.
	root, _ := s.send(ayse, general, "plans?", "dr-nonce-1")
	if code := put(ayse, general, "", "first"); code != http.StatusOK {
		t.Fatalf("put = %d", code)
	}
	if code := put(ayse, general, "", "second"); code != http.StatusOK {
		t.Fatalf("replace = %d", code)
	}
	if code := put(ayse, general, "?root_id="+root.ID, "in the thread"); code != http.StatusOK {
		t.Fatalf("thread draft = %d", code)
	}
	l := list(ayse)
	if !l.Enabled || len(l.Drafts) != 2 || l.Drafts[0].Body != "in the thread" || l.Drafts[0].RootID == nil || l.Drafts[1].Body != "second" || l.Drafts[1].RootID != nil {
		t.Fatalf("drafts = %+v", l)
	}
	// They are the person's own.
	if l := list(mert); len(l.Drafts) != 0 {
		t.Errorf("another person sees %+v", l.Drafts)
	}

	// Bad input, foreign threads, channels one is not in, too long.
	reply, _ := s.reply(ayse, general, root.ID, "a reply", "dr-nonce-2", false)
	if code := put(ayse, general, "?root_id="+reply.Id.String(), "x"); code != http.StatusNotFound {
		t.Errorf("draft under a reply = %d", code)
	}
	var private channel
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "dr-private", "visibility": "private"}, &private)
	if code := put(ayse, private.ID, "", "x"); code != http.StatusNotFound {
		t.Errorf("a private channel one is not in = %d", code)
	}
	if code := put(ayse, general, "", strings.Repeat("x", 4001)); code != http.StatusBadRequest {
		t.Errorf("too long = %d", code)
	}
	if code := put(ayse, general, "", ""); code != http.StatusBadRequest {
		t.Errorf("empty = %d", code)
	}

	// Encrypted channels' drafts never reach the server.
	var vault channel
	if res := s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "dr-vault", "encrypted": true, "key_check": keyCheck}, &vault); res.StatusCode != http.StatusCreated {
		t.Fatalf("vault = %d", res.StatusCode)
	}
	if status, code := problemCode(t, s, http.MethodPut, "/api/me/drafts/"+vault.ID, admin, map[string]string{"body": "secret"}); status != http.StatusForbidden || code != chat.CodeEncrypted {
		t.Errorf("encrypted = %d %s", status, code)
	}

	// Leaving a channel takes its drafts away.
	var plans channel
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "dr-plans"}, &plans)
	s.call(http.MethodPost, "/api/channels/"+plans.ID+"/join", ayse, nil, nil)
	if code := put(ayse, plans.ID, "", "about plans"); code != http.StatusOK {
		t.Fatalf("plans draft = %d", code)
	}
	s.call(http.MethodPost, "/api/channels/"+plans.ID+"/leave", ayse, nil, nil)
	if l := list(ayse); len(l.Drafts) != 2 {
		t.Errorf("after leaving = %+v", l.Drafts)
	}
	if _, err := s.sessions.DeleteExpired(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := s.count(`SELECT count(*) FROM drafts WHERE channel_id = $1`, plans.ID); n != 0 {
		t.Errorf("drafts of a channel left = %d", n)
	}

	// Sent (or thrown away): deleting twice is fine.
	for range 2 {
		if res := s.call(http.MethodDelete, "/api/me/drafts/"+general+"?root_id="+root.ID, ayse, nil, nil); res.StatusCode != http.StatusNoContent {
			t.Fatalf("delete = %d", res.StatusCode)
		}
	}
	if l := list(ayse); len(l.Drafts) != 1 || l.Drafts[0].Body != "second" {
		t.Errorf("after delete = %+v", l.Drafts)
	}

	// Devices only: every draft on the server goes, and none is taken.
	var policy struct{ Enabled bool }
	if res := s.call(http.MethodPut, "/api/admin/drafts", ayse, map[string]bool{"enabled": false}, nil); res.StatusCode != http.StatusForbidden {
		t.Errorf("a member sets the policy = %d", res.StatusCode)
	}
	if res := s.call(http.MethodPut, "/api/admin/drafts", admin, map[string]bool{"enabled": false}, &policy); res.StatusCode != http.StatusOK || policy.Enabled {
		t.Fatalf("policy = %d %+v", res.StatusCode, policy)
	}
	if n := s.count(`SELECT count(*) FROM drafts`); n != 0 {
		t.Errorf("drafts left = %d", n)
	}
	if l := list(ayse); l.Enabled || len(l.Drafts) != 0 {
		t.Errorf("devices only = %+v", l)
	}
	if status, code := problemCode(t, s, http.MethodPut, "/api/me/drafts/"+general, ayse, map[string]string{"body": "x"}); status != http.StatusForbidden || code != chat.CodeDraftsOff {
		t.Errorf("devices only put = %d %s", status, code)
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action = 'draft.policy_changed'`); n != 1 {
		t.Errorf("audit = %d", n)
	}
}
