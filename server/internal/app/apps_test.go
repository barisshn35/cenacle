// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/integrations/signing"
)

// App surfaces (ADR 0065): message actions, link cards, views and the app
// directory, all through the bot's interactions address.
func TestAppSurfaces(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-a", "Ayşe")
	mert := s.user("sub-m", "Mert")
	general := s.general(ayse)
	s.general(mert)
	b := s.newBot(admin, "Tracker")
	features := "/api/bots/" + b.ID + "/features"
	want := map[string]any{
		"message_actions": []map[string]string{{"action_id": "ticket", "label": "Make a ticket", "description": "Copy the message to a ticket"}},
		"link_domains":    []string{"Tracker.Invalid", "tracker.invalid"},
		"views":           true,
	}

	// Without an interactions address there is nowhere to send them.
	if status, _ := problemCode(t, s, http.MethodPut, features, admin, want); status != http.StatusBadRequest {
		t.Errorf("features without interactions = %d", status)
	}
	rv := newReceiver(t)
	var setup struct{ Secret string }
	s.call(http.MethodPut, "/api/bots/"+b.ID+"/interactions", admin, map[string]string{"url": rv.URL}, &setup)
	// Only the workspace's admins set them.
	if status, _ := problemCode(t, s, http.MethodPut, features, ayse, want); status != http.StatusForbidden {
		t.Errorf("member sets features = %d", status)
	}
	for _, bad := range []map[string]any{
		{"message_actions": []map[string]string{{"action_id": "Bad Id", "label": "x", "description": ""}}, "link_domains": []string{}, "views": false},
		{"message_actions": []map[string]string{}, "link_domains": []string{"127.0.0.1"}, "views": false},
		{"message_actions": []map[string]string{}, "link_domains": []string{"localhost"}, "views": false},
	} {
		if status, _ := problemCode(t, s, http.MethodPut, features, admin, bad); status != http.StatusBadRequest {
			t.Errorf("bad features %v = %d", bad, status)
		}
	}
	var got api.BotFeatures
	if res := s.call(http.MethodPut, features, admin, want, &got); res.StatusCode != http.StatusOK ||
		len(got.MessageActions) != 1 || len(got.LinkDomains) != 1 || got.LinkDomains[0] != "tracker.invalid" || !got.Views {
		t.Fatalf("features = %d %+v", res.StatusCode, got)
	}
	// A domain belongs to one app of a workspace.
	other := s.newBot(admin, "Other")
	s.call(http.MethodPut, "/api/bots/"+other.ID+"/interactions", admin, map[string]string{"url": rv.URL}, nil)
	if status, code := problemCode(t, s, http.MethodPut, "/api/bots/"+other.ID+"/features", admin, map[string]any{
		"message_actions": []map[string]string{}, "link_domains": []string{"tracker.invalid"}, "views": false,
	}); status != http.StatusConflict || code != "domain_taken" {
		t.Errorf("taken domain = %d %s", status, code)
	}

	// The directory lists what each app offers.
	var dir struct{ Apps []api.App }
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/apps", mert, nil, &dir)
	var tracker *api.App
	for i, a := range dir.Apps {
		if a.BotId.String() == b.ID {
			tracker = &dir.Apps[i]
		}
	}
	if tracker == nil || tracker.Name != "Tracker" || len(tracker.MessageActions) != 1 || !tracker.Views {
		t.Fatalf("directory = %+v", dir.Apps)
	}

	// A message action sends the message, signed; the app answers with a note.
	m, _ := s.send(mert, general, "The export fails on Mondays", "nonce-app-1")
	rv.set(http.StatusOK, `{"text": "Ticket PROJ-7 made."}`)
	act := "/api/channels/" + general + "/messages/" + m.ID + "/app-actions"
	var result api.InteractionResult
	if res := s.call(http.MethodPost, act, ayse, map[string]string{"bot_id": b.ID, "action_id": "ticket"}, &result); res.StatusCode != http.StatusOK ||
		result.Text == nil || *result.Text != "Ticket PROJ-7 made." {
		t.Fatalf("message action = %d %+v", res.StatusCode, result)
	}
	reqs := rv.received()
	last := reqs[len(reqs)-1]
	if !signing.Verify(setup.Secret, last.header.Get(signing.Header), last.body, time.Now(), time.Minute) {
		t.Error("message action not signed")
	}
	var sent struct {
		Type     string `json:"type"`
		ActionID string `json:"action_id"`
		Message  struct {
			Text   string
			Author struct{ Name string }
		}
		User struct{ Name string }
	}
	_ = json.Unmarshal(last.body, &sent)
	if sent.Type != "message_action" || sent.ActionID != "ticket" || sent.Message.Text != "The export fails on Mondays" ||
		sent.Message.Author.Name != "Mert" || sent.User.Name != "Ayşe" {
		t.Errorf("sent = %s", last.body)
	}
	// An app changes only its own messages.
	rv.set(http.StatusOK, `{"update": {"text": "rewritten"}}`)
	if status, _ := problemCode(t, s, http.MethodPost, act, ayse, map[string]string{"bot_id": b.ID, "action_id": "ticket"}); status != http.StatusBadGateway {
		t.Errorf("update of another's message = %d", status)
	}
	if find(t, s.timeline(ayse, general), m.ID).Body != "The export fails on Mondays" {
		t.Error("an app changed a person's message")
	}
	if status, _ := problemCode(t, s, http.MethodPost, act, ayse, map[string]string{"bot_id": b.ID, "action_id": "nope"}); status != http.StatusNotFound {
		t.Errorf("unknown action = %d", status)
	}

	// A link to a claimed domain becomes the app's cards (no buttons allowed).
	rv.set(http.StatusOK, `{"attachments": [{"title": "PROJ-7 · Open", "text": "The export fails on Mondays"}]}`)
	linked, _ := s.send(ayse, general, "see https://jira.tracker.invalid/browse/PROJ-7", "nonce-app-2")
	if _, err := s.links.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	shown := find(t, s.timeline(mert, general), linked.ID)
	if shown.Unfurl == nil || shown.Unfurl.AppName != "Tracker" || len(shown.Unfurl.Attachments) != 1 ||
		*shown.Unfurl.Attachments[0].Title != "PROJ-7 · Open" || shown.LinkPreview != nil {
		t.Fatalf("unfurl = %+v", shown.Unfurl)
	}
	reqs = rv.received()
	_ = json.Unmarshal(reqs[len(reqs)-1].body, &sent)
	if sent.Type != "link_shared" {
		t.Errorf("link request = %s", reqs[len(reqs)-1].body)
	}
	rv.set(http.StatusOK, `{"attachments": [{"title": "x", "actions": [{"id": "a", "type": "button", "text": "Go"}]}]}`)
	buttons, _ := s.send(ayse, general, "https://tracker.invalid/x", "nonce-app-3")
	_, _ = s.links.Run(context.Background())
	if find(t, s.timeline(mert, general), buttons.ID).Unfurl != nil {
		t.Error("link cards with buttons kept")
	}
	// In a private channel the app is asked only when it is a member.
	var private api.Channel
	if res := s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "quiet", "visibility": "private"}, &private); res.StatusCode != http.StatusCreated {
		t.Fatalf("private channel = %d", res.StatusCode)
	}
	ayseID := s.userID(ayse)
	if res := s.call(http.MethodPost, "/api/channels/"+private.Id.String()+"/members", admin, map[string]string{"user_id": ayseID}, nil); res.StatusCode >= 300 {
		t.Fatalf("add member = %d", res.StatusCode)
	}
	before := len(rv.received())
	rv.set(http.StatusOK, `{"attachments": [{"title": "secret"}]}`)
	hidden, _ := s.send(ayse, private.Id.String(), "https://tracker.invalid/y", "nonce-app-4")
	_, _ = s.links.Run(context.Background())
	if len(rv.received()) != before || find(t, s.timeline(ayse, private.Id.String()), hidden.ID).Unfurl != nil {
		t.Error("an app was asked about a private channel it is not in")
	}

	// The app's home: in the conversation with it, drawn for the person.
	var dm struct {
		ChannelID string `json:"channel_id"`
	}
	if res := s.call(http.MethodPost, "/api/apps/"+b.ID+"/conversation", ayse, nil, &dm); res.StatusCode != http.StatusOK || dm.ChannelID == "" {
		t.Fatalf("conversation = %d", res.StatusCode)
	}
	rv.set(http.StatusOK, `{"view": {"text": "**3** open tickets", "attachments": [{"title": "PROJ-7",
		"actions": [{"id": "close", "type": "button", "text": "Close", "value": "PROJ-7"}]}]}}`)
	var view api.AppView
	if res := s.call(http.MethodPost, "/api/channels/"+dm.ChannelID+"/app-view", ayse, map[string]any{}, &view); res.StatusCode != http.StatusOK ||
		view.Text != "**3** open tickets" || len(view.Attachments) != 1 || view.AppName != "Tracker" {
		t.Fatalf("home = %d %+v", res.StatusCode, view)
	}
	// Its buttons: the answer replaces the page; only its person may use it.
	rv.set(http.StatusOK, `{"view": {"text": "**2** open tickets"}, "text": "Closed."}`)
	press := "/api/app-views/" + view.Id.String() + "/actions"
	if status, _ := problemCode(t, s, http.MethodPost, press, mert, map[string]any{"attachment": 0, "action_id": "close"}); status != http.StatusNotFound {
		t.Errorf("someone else's page = %d", status)
	}
	result = api.InteractionResult{}
	if res := s.call(http.MethodPost, press, ayse, map[string]any{"attachment": 0, "action_id": "close"}, &result); res.StatusCode != http.StatusOK ||
		result.View == nil || result.View.Text != "**2** open tickets" || result.Text == nil {
		t.Fatalf("page action = %d %+v", res.StatusCode, result)
	}
	reqs = rv.received()
	var pressed struct {
		Type, Value, Context string
	}
	_ = json.Unmarshal(reqs[len(reqs)-1].body, &pressed)
	if pressed.Type != "view_action" || pressed.Value != "PROJ-7" || pressed.Context != "home" {
		t.Errorf("view action = %s", reqs[len(reqs)-1].body)
	}
	// The new page has no button any more.
	if status, _ := problemCode(t, s, http.MethodPost, press, ayse, map[string]any{"attachment": 0, "action_id": "close"}); status != http.StatusNotFound {
		t.Errorf("stale button = %d", status)
	}

	// As a channel tab.
	var tab api.Tab
	if res := s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "app", "title": "Tickets", "bot_id": b.ID}, &tab); res.StatusCode != http.StatusCreated ||
		tab.BotId == nil || tab.BotId.String() != b.ID {
		t.Fatalf("app tab = %d %+v", res.StatusCode, tab)
	}
	rv.set(http.StatusOK, `{"view": {"text": "Tickets of #general"}}`)
	view = api.AppView{}
	s.call(http.MethodPost, "/api/channels/"+general+"/app-view", mert, map[string]any{"tab_id": tab.Id}, &view)
	if view.Text != "Tickets of #general" {
		t.Errorf("tab page = %+v", view)
	}
	reqs = rv.received()
	_ = json.Unmarshal(reqs[len(reqs)-1].body, &pressed)
	if pressed.Context != "tab" {
		t.Errorf("tab request = %s", reqs[len(reqs)-1].body)
	}
	// Switching views off removes the app's tabs and pages.
	want["views"] = false
	s.call(http.MethodPut, features, admin, want, nil)
	var tabs struct{ Tabs []api.Tab }
	s.call(http.MethodGet, "/api/channels/"+general+"/tabs", ayse, nil, &tabs)
	for _, x := range tabs.Tabs {
		if x.Id == tab.Id {
			t.Error("app tab kept without views")
		}
	}
	if status, _ := problemCode(t, s, http.MethodPost, "/api/channels/"+dm.ChannelID+"/app-view", ayse, map[string]any{}); status != http.StatusNotFound {
		t.Errorf("home without views = %d", status)
	}
}
