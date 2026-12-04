// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/chat"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// A test card (Luhn-valid, issued to no one), written in groups.
var testCard = "4111" + strings.Repeat(" 1111", 3)

// DLP rules (ADR 0059): what they block, what they record, and that the
// record never holds the text.
func TestDLPRules(t *testing.T) {
	s := newStack(t, newShared(t), options{files: true})
	ctx := context.Background()
	admin := s.admin()
	ayse := s.user("dlp-a", "Ayşe")
	mert := s.user("dlp-m", "Mert")
	general := s.general(ayse)
	s.general(mert)
	rules := "/api/workspaces/" + s.defaultWS + "/dlp-rules"

	// Only the workspace's owners and admins set rules; bad ones are refused.
	if status, _ := problemCode(t, s, http.MethodPost, rules, ayse, map[string]any{"name": "Cards", "detectors": []string{"card"}, "action": "block"}); status != http.StatusForbidden {
		t.Errorf("a member sets a rule: %d", status)
	}
	for _, bad := range []map[string]any{
		{"name": "Nothing", "action": "block"},
		{"name": "Empty match", "pattern": "a*", "action": "flag"},
		{"name": "Broken", "pattern": "(", "action": "flag"},
		{"name": "Warn", "detectors": []string{"card"}, "action": "warn"},
	} {
		if status, _ := problemCode(t, s, http.MethodPost, rules, admin, bad); status != http.StatusBadRequest {
			t.Errorf("rule %v = %d", bad, status)
		}
	}
	var cards, project api.DLPRule
	if res := s.call(http.MethodPost, rules, admin, map[string]any{"name": "Cards", "detectors": []string{"card", "iban"}, "action": "block"}, &cards); res.StatusCode != http.StatusCreated || len(cards.ExemptRoles) != 0 {
		t.Fatalf("create = %d %+v", res.StatusCode, cards)
	}
	s.call(http.MethodPost, rules, admin, map[string]any{"name": "Project", "pattern": `(?i)\bORION-\d+\b`, "action": "flag"}, &project)

	// Blocked, naming what it found and never the text; no one is exempt by default.
	for _, who := range []string{ayse, admin} {
		status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/messages", who,
			map[string]any{"body": "my card " + testCard, "nonce": "dlp-" + who[:6]})
		if status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
			t.Errorf("card sent = %d %s", status, code)
		}
	}
	if n := s.count(`SELECT count(*) FROM messages WHERE body LIKE '%1111%'`); n != 0 {
		t.Error("a blocked message was stored")
	}
	if n := s.count(`SELECT count(*) FROM dlp_incidents WHERE action = 'blocked' AND target = 'message' AND target_id IS NULL AND matches = '{"card": 1}'`); n != 2 {
		t.Errorf("blocked incidents = %d", n)
	}

	// Flagged: sent, recorded with the message, in conversations too.
	m, res := s.send(ayse, general, "ORION-7 ships with ORION-8", "dlp-flag-1")
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("flagged message = %d", res.StatusCode)
	}
	var dm struct{ ID string }
	s.call(http.MethodPost, "/api/workspaces/"+s.defaultWS+"/conversations", ayse, map[string]any{"user_ids": []string{s.userID(mert)}}, &dm)
	s.send(ayse, dm.ID, "orion-9 notes", "dlp-flag-2")
	var page struct{ Incidents []api.DLPIncident }
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/dlp-incidents", admin, nil, &page)
	if len(page.Incidents) != 4 {
		t.Fatalf("incidents = %+v", page.Incidents)
	}
	inDM, inGeneral := page.Incidents[0], page.Incidents[1]
	if inGeneral.Action != "flagged" || inGeneral.RuleName != "Project" || inGeneral.Matches["custom"] != 2 ||
		inGeneral.TargetId == nil || inGeneral.TargetId.String() != m.ID || inGeneral.ChannelName != "General" || inGeneral.UserName != "Ayşe" {
		t.Errorf("incident = %+v", inGeneral)
	}
	if inDM.ChannelName != "" || inDM.ChannelId == nil || inDM.ChannelId.String() != dm.ID {
		t.Errorf("conversation incident = %+v", inDM)
	}
	if n := s.count(`SELECT count(*) FROM message_reports`); n != 0 {
		t.Error("DLP filed a moderation report")
	}
	if status, _ := problemCode(t, s, http.MethodGet, "/api/workspaces/"+s.defaultWS+"/dlp-incidents", ayse, nil); status != http.StatusForbidden {
		t.Errorf("a member reads incidents: %d", status)
	}
	var older struct{ Incidents []api.DLPIncident }
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/dlp-incidents?limit=2&before="+inGeneral.Id.String(), admin, nil, &older)
	if len(older.Incidents) != 2 || older.Incidents[0].Action != "blocked" {
		t.Errorf("older page = %+v", older.Incidents)
	}

	// Edits and forwards are held to the rules (a forward carries its message).
	if status, code := problemCode(t, s, http.MethodPatch, "/api/channels/"+general+"/messages/"+m.ID, ayse, map[string]string{"body": "now " + testCard}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("edit = %d %s", status, code)
	}
	if _, err := s.pool.Exec(ctx, "UPDATE dlp_rules SET enabled = false WHERE id = $1", pg(t, cards.Id.String())); err != nil {
		t.Fatal(err)
	}
	card, _ := s.send(ayse, dm.ID, testCard, "dlp-card-dm")
	if _, err := s.pool.Exec(ctx, "UPDATE dlp_rules SET enabled = true, updated_at = now() WHERE id = $1", pg(t, cards.Id.String())); err != nil {
		t.Fatal(err)
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+dm.ID+"/messages/"+card.ID+"/forward", ayse,
		map[string]any{"channel_id": general, "comment": "fyi"}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("forward = %d %s", status, code)
	}

	// Canvases: blocked; flagged once per new find, not at every save.
	var tab api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "canvas", "title": "Plan"}, &tab)
	canvas := "/api/canvases/" + tab.CanvasId.String()
	var cv api.Canvas
	s.call(http.MethodGet, canvas, ayse, nil, &cv)
	if status, code := problemCode(t, s, http.MethodPut, canvas, ayse, map[string]any{"body": "pay to " + testCard, "version": cv.Version}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("canvas = %d %s", status, code)
	}
	for i, body := range []string{"ORION-1", "ORION-1 again", "ORION-1, ORION-2"} {
		if res := s.call(http.MethodPut, canvas, ayse, map[string]any{"body": body, "version": cv.Version + i}, nil); res.StatusCode != http.StatusOK {
			t.Fatalf("canvas save %d = %d", i, res.StatusCode)
		}
	}
	if n := s.count(`SELECT count(*) FROM dlp_incidents WHERE target = 'canvas' AND action = 'flagged'`); n != 2 {
		t.Errorf("canvas incidents = %d, want 2 (a new find each)", n)
	}
	// Templates (ADR 0069), pages and comments meet the blocking rule too.
	if status, code := problemCode(t, s, http.MethodPost, "/api/workspaces/"+s.defaultWS+"/canvas-templates", ayse,
		map[string]any{"name": "Billing", "body": "pay to " + testCard}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("template = %d %s", status, code)
	}
	if status, code := problemCode(t, s, http.MethodPost, canvas+"/pages", ayse, map[string]any{"title": "P", "body": "pay to " + testCard}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("page = %d %s", status, code)
	}
	if status, code := problemCode(t, s, http.MethodPost, canvas+"/comments", ayse, map[string]any{"body": "pay to " + testCard}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("comment = %d %s", status, code)
	}
	var rows api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "list", "title": "L"}, &rows)
	var row api.ListItem
	s.call(http.MethodPost, "/api/lists/"+rows.ListId.String()+"/items", ayse, map[string]any{"title": "R"}, &row)
	if status, code := problemCode(t, s, http.MethodPost, "/api/list-items/"+row.Id.String()+"/comments", ayse, map[string]any{"body": "pay to " + testCard}); status != http.StatusBadRequest || code != chat.CodeDLPBlocked {
		t.Errorf("row comment = %d %s", status, code)
	}

	// Files are read after they are sent: a blocking rule withholds one.
	doc := s.uploadFile(ayse, general, "iban.txt", "text/plain", []byte("Send it to "+testCard+" please."))
	s.call(http.MethodPost, "/api/channels/"+general+"/messages", ayse, map[string]any{"body": "", "nonce": "dlp-file", "file_ids": []string{doc.ID}}, nil)
	reader := &chat.FileTextReader{Queries: store.New(s.pool), Files: s.bg.Files}
	if _, err := reader.Run(ctx); err != nil {
		t.Fatal(err)
	}
	if n := s.count(`SELECT count(*) FROM files WHERE id = $1 AND status = 'blocked' AND content_text IS NULL`, doc.ID); n != 1 {
		t.Error("the file was not withheld")
	}
	if res := s.call(http.MethodGet, "/api/files/"+doc.ID, mert, nil, nil); res.StatusCode == http.StatusOK || res.StatusCode == http.StatusFound {
		t.Errorf("a withheld file downloads: %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM dlp_incidents WHERE target = 'file' AND action = 'blocked' AND target_id = $1`, doc.ID); n != 1 {
		t.Errorf("file incidents = %d", n)
	}

	// Shared documents only flag: a refused snapshot would stop the document.
	q := store.New(s.pool)
	d, err := chat.CreateDoc(ctx, q, pg(t, general), pg(t, s.userID(ayse)), "canvas")
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/docs/" + uuidStr(d.ID)
	s.call(http.MethodPost, path+"/updates", ayse, map[string]any{"data": []byte{1}}, nil)
	if res := s.call(http.MethodPost, path+"/snapshot", ayse, map[string]any{"seq": 1, "state": []byte("s"), "text": "card " + testCard}, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("snapshot with a card = %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM dlp_incidents WHERE target = 'doc' AND action = 'flagged' AND rule_name = 'Cards'`); n != 1 {
		t.Errorf("document incidents = %d", n)
	}

	// Exempt roles; removed rules keep their incidents; changes are audited.
	s.call(http.MethodPut, "/api/dlp-rules/"+cards.Id.String(), admin, map[string]any{"name": "Cards", "detectors": []string{"card"}, "action": "block", "exempt_roles": []string{"owner"}}, nil)
	if _, res := s.send(admin, general, testCard, "dlp-owner"); res.StatusCode != http.StatusCreated {
		t.Errorf("an exempt owner = %d", res.StatusCode)
	}
	if res := s.call(http.MethodDelete, "/api/dlp-rules/"+cards.Id.String(), admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete = %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM dlp_incidents WHERE rule_name = 'Cards' AND rule_id IS NULL`); n == 0 {
		t.Error("incidents went with their rule")
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action = 'compliance.dlp_rule_changed'`); n != 4 {
		t.Errorf("audit = %d", n)
	}

	// An erased person's incidents stay, without them.
	ayseID := s.userID(ayse)
	if _, err := s.pool.Exec(ctx, "SELECT erase_user_traces($1)", pg(t, ayseID)); err != nil {
		t.Fatal(err)
	}
	if n := s.count(`SELECT count(*) FROM dlp_incidents WHERE user_id = $1`, ayseID); n != 0 {
		t.Errorf("incidents of an erased person = %d", n)
	}

	// Old incidents go.
	if _, err := s.pool.Exec(ctx, "UPDATE dlp_incidents SET created_at = now() - interval '400 days' WHERE target = 'canvas'"); err != nil {
		t.Fatal(err)
	}
	if n, err := (&chat.DLPIncidentPruner{Queries: q}).Run(ctx); err != nil || n != 5 {
		t.Errorf("pruned = %d %v (the canvas's: one blocked, two flagged; a template's and a page's blocked)", n, err)
	}
}

// Information barriers (ADR 0059): two directory groups that may not share a
// conversation or a private channel.
func TestInformationBarriers(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	ctx := context.Background()
	admin := s.admin()
	trader := s.user("ib-t", "Tüccar")
	analyst := s.user("ib-a", "Analist")
	colleague := s.user("ib-c", "Meslektaş")
	for _, tok := range []string{trader, analyst, colleague} {
		s.general(tok)
	}
	for who, group := range map[string]string{trader: "Trading", colleague: "trading", analyst: "Research"} {
		if _, err := s.pool.Exec(ctx, "INSERT INTO user_groups (user_id, group_name) VALUES ($1, $2)", pg(t, s.userID(who)), group); err != nil {
			t.Fatal(err)
		}
	}
	conversation := func(token string, others ...string) (int, string) {
		ids := []string{}
		for _, o := range others {
			ids = append(ids, s.userID(o))
		}
		return problemCode(t, s, http.MethodPost, "/api/workspaces/"+s.defaultWS+"/conversations", token, map[string]any{"user_ids": ids})
	}
	// A conversation from before the barrier.
	if status, _ := conversation(trader, analyst); status != http.StatusCreated && status != http.StatusOK {
		t.Fatalf("before = %d", status)
	}
	var room struct{ ID string }
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "deals", "visibility": "private"}, &room)
	s.call(http.MethodPost, "/api/channels/"+room.ID+"/members", admin, map[string]any{"user_id": s.userID(trader)}, nil)

	barriers := "/api/admin/barriers"
	if status, _ := problemCode(t, s, http.MethodPost, barriers, trader, map[string]any{"group_a": "Trading", "group_b": "Research"}); status != http.StatusForbidden {
		t.Errorf("a member sets a barrier: %d", status)
	}
	if status, _ := problemCode(t, s, http.MethodPost, barriers, admin, map[string]any{"group_a": "Trading", "group_b": "trading"}); status != http.StatusBadRequest {
		t.Errorf("one group = %d", status)
	}
	var barrier api.InfoBarrier
	if res := s.call(http.MethodPost, barriers, admin, map[string]any{"group_a": "Trading", "group_b": "Research"}, &barrier); res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}
	if barrier.GroupA != "research" || barrier.GroupB != "trading" || barrier.SharedChannels == nil || len(*barrier.SharedChannels) != 1 {
		t.Errorf("barrier = %+v", barrier)
	}
	if status, code := problemCode(t, s, http.MethodPost, barriers, admin, map[string]any{"group_a": "research", "group_b": "TRADING"}); status != http.StatusConflict || code != chat.CodeBarrierExists {
		t.Errorf("again = %d %s", status, code)
	}

	// Conversations across it: neither new nor reopened, alone or in a group.
	for _, others := range [][]string{{analyst}, {analyst, colleague}} {
		if status, code := conversation(trader, others...); status != http.StatusForbidden || code != chat.CodeInfoBarrier {
			t.Errorf("conversation with %d = %d %s", len(others), status, code)
		}
	}
	if status, _ := conversation(trader, colleague); status != http.StatusCreated && status != http.StatusOK {
		t.Errorf("same side = %d", status)
	}

	// Private channels: no one joins where the other side is, admins included.
	if status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+room.ID+"/members", admin, map[string]any{"user_id": s.userID(analyst)}); status != http.StatusForbidden || code != chat.CodeInfoBarrier {
		t.Errorf("add across = %d %s", status, code)
	}
	if res := s.call(http.MethodPost, "/api/channels/"+room.ID+"/members", admin, map[string]any{"user_id": s.userID(colleague)}, nil); res.StatusCode >= 300 {
		t.Errorf("add same side = %d", res.StatusCode)
	}
	var open struct{ ID string }
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "markets", "visibility": "public"}, &open)
	s.call(http.MethodPost, "/api/channels/"+open.ID+"/join", trader, nil, nil)
	if res := s.call(http.MethodPost, "/api/channels/"+open.ID+"/join", analyst, nil, nil); res.StatusCode >= 300 {
		t.Errorf("public channel = %d (readable by all, no barrier)", res.StatusCode)
	}

	// Removed: they may talk again; changes are audited.
	if res := s.call(http.MethodDelete, barriers+"/"+barrier.Id.String(), admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete = %d", res.StatusCode)
	}
	if status, _ := conversation(trader, analyst); status != http.StatusCreated && status != http.StatusOK {
		t.Errorf("after = %d", status)
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action = 'instance.info_barrier_changed'`); n != 2 {
		t.Errorf("audit = %d", n)
	}
}
