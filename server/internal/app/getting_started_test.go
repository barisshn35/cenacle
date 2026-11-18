// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"testing"
)

type gettingStarted struct {
	Hidden bool `json:"hidden"`
	Steps  []struct {
		Key    string `json:"key"`
		Done   bool   `json:"done"`
		Marked bool   `json:"marked"`
	} `json:"steps"`
	AdminSteps []struct {
		Key  string `json:"key"`
		Done bool   `json:"done"`
	} `json:"admin_steps"`
}

func (g gettingStarted) done(key string) bool {
	for _, s := range g.Steps {
		if s.Key == key {
			return s.Done
		}
	}
	for _, s := range g.AdminSteps {
		if s.Key == key {
			return s.Done
		}
	}
	return false
}

// Getting started (G49): steps that count by themselves, steps people mark.
func TestGettingStarted(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("gs-a", "Ayşe")
	general := s.general(ayse)
	get := func(who string) gettingStarted {
		var g gettingStarted
		if res := s.call(http.MethodGet, "/api/me/getting-started", who, nil, &g); res.StatusCode != http.StatusOK {
			t.Fatalf("get = %d", res.StatusCode)
		}
		return g
	}

	g := get(ayse)
	if len(g.Steps) != 5 || len(g.AdminSteps) != 0 || g.Hidden || g.done("message") || g.done("channel") {
		t.Fatalf("a new person = %+v", g)
	}
	// Sending a message and joining a channel of one's choosing count.
	if _, res := s.send(ayse, general, "hello", "gs-nonce-1"); res.StatusCode != http.StatusCreated {
		t.Fatalf("send = %d", res.StatusCode)
	}
	var plans channel
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "gs-plans"}, &plans)
	if res := s.call(http.MethodPost, "/api/channels/"+plans.ID+"/join", ayse, nil, nil); res.StatusCode >= 300 {
		t.Fatalf("join = %d", res.StatusCode)
	}
	if g = get(ayse); !g.done("message") || !g.done("channel") || g.done("desktop") {
		t.Errorf("after a message and a channel = %+v", g)
	}

	// The rest is marked; unknown steps are refused; the list hides.
	var after gettingStarted
	s.call(http.MethodPut, "/api/me/getting-started", ayse, map[string]any{"mark": "desktop"}, &after)
	if !after.done("desktop") {
		t.Errorf("marked = %+v", after)
	}
	s.call(http.MethodPut, "/api/me/getting-started", ayse, map[string]any{"unmark": "desktop", "hidden": true}, &after)
	if after.done("desktop") || !after.Hidden {
		t.Errorf("unmarked and hidden = %+v", after)
	}
	if status, _ := problemCode(t, s, http.MethodPut, "/api/me/getting-started", ayse, map[string]any{"mark": "everything"}); status != http.StatusBadRequest {
		t.Errorf("unknown step = %d", status)
	}

	// Administrators have theirs: other people are here, no mail server, no calls.
	a := get(admin)
	if len(a.AdminSteps) != 5 || !a.done("people") || a.done("mail") || a.done("calls") || a.done("backups") {
		t.Errorf("administrator = %+v", a)
	}
	// Erased people leave nothing of it.
	if _, err := s.pool.Exec(context.Background(), "SELECT erase_user_traces($1)", pg(t, s.userID(ayse))); err != nil {
		t.Fatal(err)
	}
	if n := s.count(`SELECT count(*) FROM getting_started`); n != 0 {
		t.Errorf("rows after erasure = %d", n)
	}
}
