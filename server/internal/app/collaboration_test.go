// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/chat"
)

func TestChannelTabs(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	general := s.general(ayse)
	path := "/api/channels/" + general + "/tabs"

	conn := s.connect(admin, "")
	read(t, conn)
	var link api.Tab
	if res := s.call(http.MethodPost, path, ayse, map[string]any{"kind": "link", "title": "Runbook", "url": "https://wiki.example.com/run"}, &link); res.StatusCode != http.StatusCreated {
		t.Fatalf("add link = %d", res.StatusCode)
	}
	if ev := read(t, conn); ev.Type != "tabs.changed" {
		t.Fatalf("event = %s, want tabs.changed", ev.Type)
	}
	if link.CreatedBy == nil || link.CreatedBy.String() != s.userID(ayse) || link.CreatedAt == nil {
		t.Errorf("link added by %v at %v", link.CreatedBy, link.CreatedAt)
	}
	if status, _ := problemCode(t, s, http.MethodPost, path, ayse, map[string]any{"kind": "link", "title": "X", "url": "javascript:alert(1)"}); status != http.StatusBadRequest {
		t.Errorf("javascript link = %d", status)
	}
	var canvas, list api.Tab
	s.call(http.MethodPost, path, ayse, map[string]any{"kind": "canvas", "title": "Notes"}, &canvas)
	s.call(http.MethodPost, path, admin, map[string]any{"kind": "list", "title": "Tasks"}, &list)
	if canvas.CanvasId == nil || list.ListId == nil || list.Position != 2 {
		t.Fatalf("canvas = %+v, list = %+v", canvas, list)
	}

	// Move the list first.
	var moved api.Tab
	s.call(http.MethodPatch, "/api/tabs/"+list.Id.String(), ayse, map[string]any{"position": 0}, &moved)
	var tabs struct{ Tabs []api.Tab }
	s.call(http.MethodGet, path, ayse, nil, &tabs)
	titles := []string{}
	for _, tab := range tabs.Tabs {
		titles = append(titles, tab.Title)
	}
	if strings.Join(titles, ",") != "Tasks,Runbook,Notes" {
		t.Errorf("tabs = %v", titles)
	}
	if tabs.Tabs[0].CanDelete || !tabs.Tabs[1].CanDelete {
		t.Errorf("Ayşe deletes the admin's tab = %v, her own = %v", tabs.Tabs[0].CanDelete, tabs.Tabs[1].CanDelete)
	}

	// Only who added a tab (and managers) delete it; its canvas goes with it.
	if status, _ := problemCode(t, s, http.MethodDelete, "/api/tabs/"+list.Id.String(), ayse, nil); status != http.StatusForbidden {
		t.Errorf("Ayşe deletes the admin's list = %d", status)
	}
	if res := s.call(http.MethodDelete, "/api/tabs/"+canvas.Id.String(), admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("admin deletes canvas tab = %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM canvases`); n != 0 {
		t.Errorf("canvases left = %d", n)
	}
	if res := s.call(http.MethodGet, "/api/canvases/"+canvas.CanvasId.String(), ayse, nil, nil); res.StatusCode != http.StatusNotFound {
		t.Errorf("deleted canvas = %d", res.StatusCode)
	}

	// Outsiders see nothing; read-only channels take no tabs.
	var private channel
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "Gizli", "visibility": "private"}, &private)
	if res := s.call(http.MethodGet, "/api/channels/"+private.ID+"/tabs", ayse, nil, nil); res.StatusCode != http.StatusNotFound {
		t.Errorf("tabs of a private channel = %d", res.StatusCode)
	}
	central := s.channelID(ayse, "Central")
	if status, _ := problemCode(t, s, http.MethodPost, "/api/channels/"+central+"/tabs", ayse, map[string]any{"kind": "canvas", "title": "X"}); status != http.StatusForbidden {
		t.Errorf("tab in an announcement channel = %d", status)
	}
}

func TestListsAndAssignedItems(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	general := s.general(ayse)
	ayseID := s.userID(ayse)
	columns := []map[string]any{
		{"id": "status", "name": "Status", "kind": "status"},
		{"id": "owner", "name": "Owner", "kind": "person"},
		{"id": "due", "name": "Due", "kind": "date"},
		{"id": "size", "name": "Size", "kind": "select", "options": []string{"S", "M", "L"}},
	}
	var tab api.Tab
	if res := s.call(http.MethodPost, "/api/channels/"+general+"/tabs", admin,
		map[string]any{"kind": "list", "title": "Launch", "columns": columns, "board_column": "status"}, &tab); res.StatusCode != http.StatusCreated {
		t.Fatalf("create list = %d", res.StatusCode)
	}
	bad := map[string]any{"kind": "list", "title": "X", "columns": columns, "board_column": "owner"}
	if status, _ := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/tabs", admin, bad); status != http.StatusBadRequest {
		t.Errorf("board by person = %d", status)
	}
	path := "/api/lists/" + tab.ListId.String()
	add := func(title string, values map[string]string) api.ListItem {
		t.Helper()
		var it api.ListItem
		if res := s.call(http.MethodPost, path+"/items", admin, map[string]any{"title": title, "values": values}, &it); res.StatusCode != http.StatusCreated {
			t.Fatalf("add %s = %d", title, res.StatusCode)
		}
		return it
	}
	a := add("Write notes", map[string]string{"status": "todo", "owner": ayseID, "due": "2026-11-02"})
	b := add("Book room", map[string]string{"status": "doing", "owner": ayseID, "due": "2026-10-30", "size": "M"})
	c := add("Order cake", map[string]string{"owner": s.userID(admin)})
	if status, _ := problemCode(t, s, http.MethodPost, path+"/items", admin, map[string]any{"title": "x", "values": map[string]string{"size": "XL"}}); status != http.StatusBadRequest {
		t.Errorf("unknown option = %d", status)
	}
	if status, _ := problemCode(t, s, http.MethodPost, path+"/items", admin, map[string]any{"title": "x", "values": map[string]string{"owner": "00000000-0000-7000-8000-000000000001"}}); status != http.StatusBadRequest {
		t.Errorf("stranger as owner = %d", status)
	}

	var mine struct{ Items []api.AssignedItem }
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/assigned-items", ayse, nil, &mine)
	if len(mine.Items) != 2 || mine.Items[0].Item.Id != b.Id || mine.Items[0].ListTitle != "Launch" || mine.Items[0].ChannelName != "General" {
		t.Fatalf("assigned = %+v", mine.Items)
	}
	// Done rows leave the list of assigned rows.
	var done api.ListItem
	s.call(http.MethodPatch, "/api/list-items/"+b.Id.String(), ayse, map[string]any{"values": map[string]string{"status": "done"}}, &done)
	if done.Values["size"] != "M" || done.Values["status"] != "done" {
		t.Errorf("values kept = %v", done.Values)
	}
	// Who added the row and who changed it last.
	adminID := s.userID(admin)
	if b.CreatedBy == nil || b.CreatedBy.String() != adminID || b.UpdatedBy != nil {
		t.Errorf("new row by = %v, %v", b.CreatedBy, b.UpdatedBy)
	}
	if done.CreatedBy == nil || done.CreatedBy.String() != adminID || done.UpdatedBy == nil || done.UpdatedBy.String() != ayseID {
		t.Errorf("changed row by = %v, %v", done.CreatedBy, done.UpdatedBy)
	}
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/assigned-items", ayse, nil, &mine)
	if len(mine.Items) != 1 || mine.Items[0].Item.Id != a.Id {
		t.Errorf("assigned after done = %+v", mine.Items)
	}

	// Moving: c before a, then a to the end.
	order := func() string {
		var l api.ItemList
		s.call(http.MethodGet, path, ayse, nil, &l)
		titles := []string{}
		for _, it := range l.Items {
			titles = append(titles, it.Title)
		}
		return strings.Join(titles, ",")
	}
	s.call(http.MethodPatch, "/api/list-items/"+c.Id.String(), ayse, map[string]any{"before": a.Id}, nil)
	s.call(http.MethodPatch, "/api/list-items/"+a.Id.String(), ayse, map[string]any{"to_end": true}, nil)
	if got := order(); got != "Order cake,Book room,Write notes" {
		t.Errorf("order = %s", got)
	}
	for range 30 {
		s.call(http.MethodPatch, "/api/list-items/"+a.Id.String(), ayse, map[string]any{"before": b.Id}, nil)
		s.call(http.MethodPatch, "/api/list-items/"+b.Id.String(), ayse, map[string]any{"before": a.Id}, nil)
	}
	if got := order(); got != "Order cake,Book room,Write notes" {
		t.Errorf("order after many moves = %s", got)
	}

	// Removing a column drops its values; the board column must stay valid.
	var updated api.ItemList
	if res := s.call(http.MethodPut, path, admin, map[string]any{"columns": columns[1:], "board_column": "size"}, &updated); res.StatusCode != http.StatusOK {
		t.Fatalf("update columns = %d", res.StatusCode)
	}
	for _, it := range updated.Items {
		if _, ok := it.Values["status"]; ok {
			t.Errorf("%s keeps status", it.Title)
		}
	}
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/assigned-items", ayse, nil, &mine)
	if len(mine.Items) != 2 {
		t.Errorf("without a status column every row is open: %d", len(mine.Items))
	}
	if res := s.call(http.MethodDelete, "/api/list-items/"+c.Id.String(), ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete row = %d", res.StatusCode)
	}
}

// Once a channel is encrypted end to end, nothing the server reads is written
// into it: not its existing tabs, canvases and lists, form answers or run names.
func TestNoReadableWritesInEncryptedChannels(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	general := s.general(ayse)
	s.general(admin)
	var canvas, list api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "canvas", "title": "Plan"}, &canvas)
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "list", "title": "Tasks"}, &list)
	var item api.ListItem
	s.call(http.MethodPost, "/api/lists/"+list.ListId.String()+"/items", ayse, map[string]any{"title": "Before"}, &item)
	var form api.Form
	s.call(http.MethodPost, "/api/workspaces/"+s.defaultWS+"/forms", admin, map[string]any{"name": "F",
		"fields": []map[string]any{{"id": "q", "label": "Q", "kind": "text", "required": true}}}, &form)
	var pb api.Playbook
	s.call(http.MethodPost, "/api/workspaces/"+s.defaultWS+"/playbooks", admin, map[string]any{"name": "Incident",
		"checklists": []map[string]any{{"title": "Triage", "items": []map[string]any{{"title": "Page on-call"}}}}}, &pb)

	// As turning on end-to-end encryption leaves the channel.
	if _, err := s.pool.Exec(context.Background(), "UPDATE channels SET encrypted = true, mls = true WHERE id = $1", general); err != nil {
		t.Fatal(err)
	}
	cv := "/api/canvases/" + canvas.CanvasId.String()
	for _, w := range []struct {
		name, method, path string
		body               any
	}{
		{"new tab", http.MethodPost, "/api/channels/" + general + "/tabs", map[string]any{"kind": "canvas", "title": "X"}},
		{"rename tab", http.MethodPatch, "/api/tabs/" + canvas.Id.String(), map[string]any{"title": "PLAINTEXT"}},
		{"comment on canvas", http.MethodPost, cv + "/comments", map[string]any{"body": "PLAINTEXT"}},
		{"save canvas", http.MethodPut, cv, map[string]any{"body": "PLAINTEXT", "version": 1}},
		{"list columns", http.MethodPut, "/api/lists/" + list.ListId.String(), map[string]any{"columns": []any{}}},
		{"new row", http.MethodPost, "/api/lists/" + list.ListId.String() + "/items", map[string]any{"title": "PLAINTEXT"}},
		{"edit row", http.MethodPatch, "/api/list-items/" + item.Id.String(), map[string]any{"title": "PLAINTEXT"}},
		{"form answers", http.MethodPost, "/api/forms/" + form.Id.String() + "/submissions", map[string]any{"channel_id": general, "values": map[string]any{"q": "PLAINTEXT"}}},
		{"run name", http.MethodPost, "/api/playbooks/" + pb.Id.String() + "/runs", map[string]any{"channel_id": general, "name": "PLAINTEXT"}},
	} {
		if status, code := problemCode(t, s, w.method, w.path, ayse, w.body); status != http.StatusBadRequest || code != "encrypted_channel" {
			t.Errorf("%s = %d %s", w.name, status, code)
		}
	}
	if n := s.count(`SELECT (SELECT count(*) FROM canvases WHERE body LIKE '%PLAINTEXT%') + (SELECT count(*) FROM list_items WHERE title LIKE '%PLAINTEXT%') +
		(SELECT count(*) FROM form_submissions WHERE answers::text LIKE '%PLAINTEXT%') + (SELECT count(*) FROM playbook_runs WHERE name LIKE '%PLAINTEXT%') +
		(SELECT count(*) FROM channel_tabs WHERE title LIKE '%PLAINTEXT%')`); n != 0 {
		t.Errorf("%d plaintext rows written", n)
	}
	var shortcuts struct{ Forms []api.Form }
	s.call(http.MethodGet, "/api/channels/"+general+"/shortcuts", ayse, nil, &shortcuts)
	if len(shortcuts.Forms) != 0 {
		t.Errorf("forms offered in an encrypted channel: %d", len(shortcuts.Forms))
	}
	// What was written before can still be removed.
	if res := s.call(http.MethodDelete, "/api/list-items/"+item.Id.String(), ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete row = %d", res.StatusCode)
	}
	if res := s.call(http.MethodDelete, "/api/tabs/"+canvas.Id.String(), ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete tab = %d", res.StatusCode)
	}
}

// Canvases written together (ADR 0068): a shared document per canvas, the
// first update fills it once, snapshots keep the text, a replace swaps the
// document, and comments follow the channel's rules.
func TestCanvasesWrittenTogether(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	mert := s.user("sub-mert", "Mert")
	general := s.general(ayse)
	s.general(mert)
	var tab api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "canvas", "title": "Plan"}, &tab)
	path := "/api/canvases/" + tab.CanvasId.String()
	var cv api.Canvas
	if res := s.call(http.MethodGet, path, ayse, nil, &cv); res.StatusCode != http.StatusOK || cv.Body != "" || !cv.CanEdit {
		t.Fatalf("canvas = %d %+v", res.StatusCode, cv)
	}
	doc := "/api/docs/" + cv.DocId.String()

	// The first update fills the document once; the second editor's is refused.
	if res := s.call(http.MethodPost, doc+"/updates", ayse, map[string]any{"data": []byte("seed-a"), "first": true}, nil); res.StatusCode != http.StatusOK {
		t.Fatalf("first update = %d", res.StatusCode)
	}
	if status, code := problemCode(t, s, http.MethodPost, doc+"/updates", mert, map[string]any{"data": []byte("seed-m"), "first": true}); status != http.StatusConflict || code != chat.CodeDocNotEmpty {
		t.Errorf("second first update = %d %s", status, code)
	}
	if res := s.call(http.MethodPost, doc+"/updates", mert, map[string]any{"data": []byte("edit-m")}, nil); res.StatusCode != http.StatusOK {
		t.Fatalf("update = %d", res.StatusCode)
	}
	s.call(http.MethodGet, path, ayse, nil, &cv)
	if cv.UpdatedBy == nil || cv.UpdatedBy.DisplayName != "Mert" {
		t.Errorf("updated by = %+v", cv.UpdatedBy)
	}
	// A snapshot keeps the text for search and AI and raises the version.
	before := cv.Version
	if res := s.call(http.MethodPost, doc+"/snapshot", ayse, map[string]any{"seq": 2, "state": []byte("state"), "text": "# Plan\n\nShip the desktop app."}, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("snapshot = %d", res.StatusCode)
	}
	s.call(http.MethodGet, path, ayse, nil, &cv)
	if cv.Body != "# Plan\n\nShip the desktop app." || cv.Version != before+1 {
		t.Errorf("after snapshot = %+v", cv)
	}

	// A replace swaps the document; the versions stay with the canvas.
	if status, code := problemCode(t, s, http.MethodPut, path, admin, map[string]any{"body": "old", "version": before}); status != http.StatusConflict || code != "canvas_changed" {
		t.Errorf("stale replace = %d %s", status, code)
	}
	var replaced api.Canvas
	if res := s.call(http.MethodPut, path, admin, map[string]any{"body": "new", "version": cv.Version}, &replaced); res.StatusCode != http.StatusOK ||
		replaced.Body != "new" || replaced.DocId == cv.DocId || replaced.Version != cv.Version+1 {
		t.Fatalf("replace = %d %+v", res.StatusCode, replaced)
	}
	var versions struct{ Versions []api.DocVersion }
	s.call(http.MethodGet, "/api/docs/"+replaced.DocId.String()+"/versions", ayse, nil, &versions)
	if len(versions.Versions) != 1 {
		t.Errorf("versions after replace = %d", len(versions.Versions))
	}
	if n := s.count(`SELECT count(*) FROM docs WHERE id = $1`, cv.DocId.String()); n != 0 {
		t.Errorf("old document kept")
	}
	if status, _ := problemCode(t, s, http.MethodPut, path, admin, map[string]any{"body": strings.Repeat("ş", 200001), "version": replaced.Version}); status != http.StatusBadRequest {
		t.Errorf("too long = %d", status)
	}

	// Comments: on a passage, replies one level deep, resolved by anyone who posts.
	comments := path + "/comments"
	var first api.CanvasComment
	if res := s.call(http.MethodPost, comments, ayse, map[string]any{"body": "Which quarter?", "quote": "Ship", "anchor": []byte{1, 2, 3}}, &first); res.StatusCode != http.StatusCreated ||
		first.Quote != "Ship" || first.Anchor == nil || !first.CanEdit {
		t.Fatalf("comment = %d %+v", res.StatusCode, first)
	}
	var reply api.CanvasComment
	if res := s.call(http.MethodPost, comments, mert, map[string]any{"body": "The third.", "parent_id": first.Id}, &reply); res.StatusCode != http.StatusCreated || reply.ParentId == nil {
		t.Fatalf("reply = %d", res.StatusCode)
	}
	if status, _ := problemCode(t, s, http.MethodPost, comments, mert, map[string]any{"body": "x", "parent_id": reply.Id}); status != http.StatusBadRequest {
		t.Errorf("reply to a reply = %d", status)
	}
	if status, _ := problemCode(t, s, http.MethodPost, comments, mert, map[string]any{"body": "  "}); status != http.StatusBadRequest {
		t.Errorf("empty comment = %d", status)
	}
	one := "/api/canvas-comments/" + first.Id.String()
	if status, _ := problemCode(t, s, http.MethodPatch, one, mert, map[string]any{"body": "mine now"}); status != http.StatusForbidden {
		t.Errorf("editing another's comment = %d", status)
	}
	var resolved api.CanvasComment
	if res := s.call(http.MethodPatch, one, mert, map[string]any{"resolved": true}, &resolved); res.StatusCode != http.StatusOK || resolved.ResolvedAt == nil {
		t.Errorf("resolve = %d %+v", res.StatusCode, resolved)
	}
	if status, _ := problemCode(t, s, http.MethodDelete, one, mert, nil); status != http.StatusForbidden {
		t.Errorf("deleting another's comment = %d", status)
	}
	var list struct{ Comments []api.CanvasComment }
	s.call(http.MethodGet, comments, mert, nil, &list)
	if len(list.Comments) != 2 || list.Comments[0].Author == nil || list.Comments[0].Author.DisplayName != "Ayşe" || list.Comments[0].ResolvedBy == nil {
		t.Errorf("comments = %+v", list.Comments)
	}
	// A channel manager deletes it, with its replies.
	if res := s.call(http.MethodDelete, one, admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("manager delete = %d", res.StatusCode)
	}
	s.call(http.MethodGet, comments, mert, nil, &list)
	if len(list.Comments) != 0 {
		t.Errorf("replies kept: %+v", list.Comments)
	}

	// Deleting the tab deletes the canvas, its document and its comments.
	s.call(http.MethodPost, comments, ayse, map[string]any{"body": "bye"}, nil)
	if res := s.call(http.MethodDelete, "/api/tabs/"+tab.Id.String(), ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete tab = %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM docs WHERE id = $1`, replaced.DocId.String()) + s.count(`SELECT count(*) FROM canvas_comments`); n != 0 {
		t.Errorf("left behind: %d", n)
	}
}

// Canvas templates and pages (ADR 0069).
func TestCanvasTemplatesAndPages(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	mert := s.user("sub-mert", "Mert")
	general := s.general(ayse)
	s.general(mert)

	// A canvas from a template starts with its text.
	var tab api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "canvas", "title": "Wiki", "body": "# Wiki\n\nStart here."}, &tab)
	root := "/api/canvases/" + tab.CanvasId.String()
	var cv api.Canvas
	if s.call(http.MethodGet, root, ayse, nil, &cv); cv.Body != "# Wiki\n\nStart here." || cv.ParentId != nil {
		t.Fatalf("canvas from a template = %+v", cv)
	}

	// Pages: five levels deep, renamed and moved within their tab.
	var a, b, c api.Canvas
	if res := s.call(http.MethodPost, root+"/pages", mert, map[string]any{"title": "Setup", "body": "Install it."}, &a); res.StatusCode != http.StatusCreated ||
		a.Title != "Setup" || a.ParentId == nil || *a.ParentId != *tab.CanvasId || a.Body != "Install it." || a.CanDelete == nil || !*a.CanDelete {
		t.Fatalf("page = %d %+v", res.StatusCode, a)
	}
	s.call(http.MethodPost, "/api/canvases/"+a.Id.String()+"/pages", ayse, map[string]any{"title": "Linux"}, &b)
	parent := b.Id.String()
	for i := 3; i <= 5; i++ {
		var p api.Canvas
		if res := s.call(http.MethodPost, "/api/canvases/"+parent+"/pages", ayse, map[string]any{"title": "Level"}, &p); res.StatusCode != http.StatusCreated {
			t.Fatalf("level %d = %d", i, res.StatusCode)
		}
		parent = p.Id.String()
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/canvases/"+parent+"/pages", ayse, map[string]any{"title": "Too deep"}); status != http.StatusConflict || code != chat.CodePagesFull {
		t.Errorf("sixth level = %d %s", status, code)
	}
	s.call(http.MethodPost, root+"/pages", ayse, map[string]any{"title": "FAQ"}, &c)
	var pages struct {
		RootID string `json:"root_id"`
		Pages  []api.CanvasPage
	}
	s.call(http.MethodGet, "/api/canvases/"+b.Id.String()+"/pages", mert, nil, &pages)
	if pages.RootID != tab.CanvasId.String() || len(pages.Pages) != 6 {
		t.Fatalf("pages = %+v", pages)
	}
	// Moving a page under itself or below the depth limit is refused.
	if status, _ := problemCode(t, s, http.MethodPatch, "/api/canvases/"+a.Id.String(), ayse, map[string]any{"parent_id": b.Id}); status != http.StatusBadRequest {
		t.Errorf("move under itself = %d", status)
	}
	if status, code := problemCode(t, s, http.MethodPatch, "/api/canvases/"+a.Id.String(), ayse, map[string]any{"parent_id": c.Id}); status != http.StatusConflict || code != chat.CodePagesFull {
		t.Errorf("move too deep = %d %s", status, code)
	}
	var moved api.Canvas
	if res := s.call(http.MethodPatch, "/api/canvases/"+c.Id.String(), ayse, map[string]any{"parent_id": a.Id, "title": "Questions", "position": 0.5}, &moved); res.StatusCode != http.StatusOK ||
		moved.Title != "Questions" || *moved.ParentId != a.Id {
		t.Errorf("move = %d %+v", res.StatusCode, moved)
	}
	if status, _ := problemCode(t, s, http.MethodPatch, root, ayse, map[string]any{"title": "X"}); status != http.StatusBadRequest {
		t.Errorf("rename a tab's canvas as a page = %d", status)
	}
	// Search and the workspace's pages find pages too.
	var found struct {
		Canvases []struct {
			TabID  string  `json:"tab_id"`
			PageID *string `json:"page_id"`
			Title  string
		}
	}
	s.call(http.MethodGet, "/api/search/content?q=install", ayse, nil, &found)
	if len(found.Canvases) != 1 || found.Canvases[0].PageID == nil || *found.Canvases[0].PageID != a.Id.String() || found.Canvases[0].Title != "Setup" {
		t.Errorf("search = %+v", found.Canvases)
	}
	var all struct{ Pages []api.WorkspacePage }
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/pages?q=quest", mert, nil, &all)
	if len(all.Pages) != 1 || all.Pages[0].Title != "Questions" || all.Pages[0].TabId != tab.Id {
		t.Errorf("workspace pages = %+v", all.Pages)
	}
	// Deleting: who added it or managers; the pages below go too.
	if status, _ := problemCode(t, s, http.MethodDelete, "/api/canvases/"+b.Id.String(), mert, nil); status != http.StatusForbidden {
		t.Errorf("delete another's page = %d", status)
	}
	if res := s.call(http.MethodDelete, "/api/canvases/"+b.Id.String(), admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("manager delete = %d", res.StatusCode)
	}
	s.call(http.MethodGet, root+"/pages", ayse, nil, &pages)
	if len(pages.Pages) != 2 {
		t.Errorf("after delete = %d pages", len(pages.Pages))
	}
	if res := s.call(http.MethodDelete, "/api/tabs/"+tab.Id.String(), ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete tab = %d", res.StatusCode)
	}
	if n := s.count(`SELECT count(*) FROM canvases`) + s.count(`SELECT count(*) FROM docs`); n != 0 {
		t.Errorf("left behind: %d", n)
	}

	// Workspace templates: members add them; authors and admins change them.
	path := "/api/workspaces/" + s.defaultWS + "/canvas-templates"
	var tpl api.CanvasTemplate
	if res := s.call(http.MethodPost, path, mert, map[string]any{"name": "Incident", "description": "After an outage", "body": "## Timeline"}, &tpl); res.StatusCode != http.StatusCreated || !tpl.CanEdit {
		t.Fatalf("template = %d %+v", res.StatusCode, tpl)
	}
	var list struct{ Templates []api.CanvasTemplate }
	s.call(http.MethodGet, path, ayse, nil, &list)
	if len(list.Templates) != 1 || list.Templates[0].CanEdit || list.Templates[0].Author.DisplayName != "Mert" {
		t.Errorf("templates seen by another = %+v", list.Templates)
	}
	one := "/api/canvas-templates/" + tpl.Id.String()
	if status, _ := problemCode(t, s, http.MethodPut, one, ayse, map[string]any{"name": "Mine", "body": "x"}); status != http.StatusForbidden {
		t.Errorf("change another's template = %d", status)
	}
	if res := s.call(http.MethodPut, one, admin, map[string]any{"name": "Incident review", "body": "## Timeline\n\n## Causes"}, &tpl); res.StatusCode != http.StatusOK || tpl.Name != "Incident review" {
		t.Errorf("admin change = %d", res.StatusCode)
	}
	if status, _ := problemCode(t, s, http.MethodPost, path, mert, map[string]any{"name": "", "body": "x"}); status != http.StatusBadRequest {
		t.Errorf("nameless template = %d", status)
	}
	if res := s.call(http.MethodDelete, one, mert, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("author delete = %d", res.StatusCode)
	}
}

// List views, row comments and form rows (ADR 0070).
func TestListViewsCommentsAndFormRows(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	mert := s.user("sub-mert", "Mert")
	general := s.general(ayse)
	s.general(mert)
	var tab api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "list", "title": "Requests",
		"columns": []map[string]any{
			{"id": "status", "name": "Status", "kind": "status"},
			{"id": "kind", "name": "Kind", "kind": "select", "options": []string{"Vacation", "Sick"}},
			{"id": "owner", "name": "Owner", "kind": "person"},
			{"id": "due", "name": "Due", "kind": "date"},
			{"id": "days", "name": "Days", "kind": "number"},
		}}, &tab)
	list := "/api/lists/" + tab.ListId.String()

	// Views: checked against the list's columns; their maker and managers change them.
	bad := []map[string]any{
		{"name": "x", "layout": "calendar"},
		{"name": "x", "layout": "calendar", "config": map[string]any{"date": "kind"}},
		{"name": "x", "layout": "table", "config": map[string]any{"filters": []map[string]any{{"column": "nope", "op": "is", "value": "a"}}}},
		{"name": "x", "layout": "table", "config": map[string]any{"filters": []map[string]any{{"column": "kind", "op": "me"}}}},
		{"name": "x", "layout": "table", "config": map[string]any{"filters": []map[string]any{{"column": "due", "op": "before", "value": "soon"}}}},
		{"name": "x", "layout": "board", "config": map[string]any{"group": "days"}},
	}
	for i, b := range bad {
		if status, _ := problemCode(t, s, http.MethodPost, list+"/views", ayse, b); status != http.StatusBadRequest {
			t.Errorf("bad view %d = %d", i, status)
		}
	}
	var view api.ListView
	if res := s.call(http.MethodPost, list+"/views", ayse, map[string]any{"name": "Mine, open", "layout": "calendar", "config": map[string]any{
		"date": "due", "filters": []map[string]any{{"column": "owner", "op": "me"}, {"column": "status", "op": "is_not", "value": "done"}, {"column": "due", "op": "after", "value": "today"}},
		"sort": map[string]any{"column": "title"},
	}}, &view); res.StatusCode != http.StatusCreated || !view.CanEdit || len(*view.Config.Filters) != 3 {
		t.Fatalf("view = %d %+v", res.StatusCode, view)
	}
	var got api.ItemList
	s.call(http.MethodGet, list, mert, nil, &got)
	if got.Views == nil || len(*got.Views) != 1 || (*got.Views)[0].CanEdit {
		t.Errorf("views seen by another = %+v", got.Views)
	}
	one := "/api/list-views/" + view.Id.String()
	if status, _ := problemCode(t, s, http.MethodPut, one, mert, map[string]any{"name": "Mine", "layout": "table"}); status != http.StatusForbidden {
		t.Errorf("change another's view = %d", status)
	}
	if res := s.call(http.MethodPut, one, admin, map[string]any{"name": "Gallery", "layout": "gallery", "config": map[string]any{"fields": []string{"kind", "owner"}}}, &view); res.StatusCode != http.StatusOK || view.Layout != api.ListViewLayoutGallery {
		t.Errorf("manager change = %d", res.StatusCode)
	}

	// Row comments: counted on the row, held to the channel's rules.
	var row api.ListItem
	s.call(http.MethodPost, list+"/items", ayse, map[string]any{"title": "Laptop"}, &row)
	comments := "/api/list-items/" + row.Id.String() + "/comments"
	var c api.ListItemComment
	if res := s.call(http.MethodPost, comments, mert, map[string]any{"body": "Which model?"}, &c); res.StatusCode != http.StatusCreated || !c.CanEdit {
		t.Fatalf("comment = %d", res.StatusCode)
	}
	s.call(http.MethodGet, list, ayse, nil, &got)
	if got.Items[0].CommentCount == nil || *got.Items[0].CommentCount != 1 {
		t.Errorf("comment count = %v", got.Items[0].CommentCount)
	}
	cpath := "/api/list-item-comments/" + c.Id.String()
	if status, _ := problemCode(t, s, http.MethodPatch, cpath, ayse, map[string]any{"body": "mine"}); status != http.StatusForbidden {
		t.Errorf("edit another's comment = %d", status)
	}
	if res := s.call(http.MethodPatch, cpath, mert, map[string]any{"body": "Which model and size?"}, &c); res.StatusCode != http.StatusOK || c.EditedAt == nil {
		t.Errorf("edit = %d", res.StatusCode)
	}
	var cs struct{ Comments []api.ListItemComment }
	s.call(http.MethodGet, comments, ayse, nil, &cs)
	if len(cs.Comments) != 1 || cs.Comments[0].Author.DisplayName != "Mert" || cs.Comments[0].CanDelete {
		t.Errorf("comments = %+v", cs.Comments)
	}
	if res := s.call(http.MethodDelete, cpath, admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("manager delete = %d", res.StatusCode)
	}

	// A form adds a row to the list, with the answers that fit its columns.
	forms := "/api/workspaces/" + s.defaultWS + "/forms"
	form := requestForm(t)
	form["fields"] = append(form["fields"].([]map[string]any),
		map[string]any{"id": "who", "label": "Who covers", "kind": "person", "required": false},
		map[string]any{"id": "from", "label": "From", "kind": "date", "required": false})
	form["list_target"] = map[string]any{"list_id": tab.ListId, "title": "nope"}
	if status, _ := problemCode(t, s, http.MethodPost, forms, admin, form); status != http.StatusBadRequest {
		t.Errorf("title from no field = %d", status)
	}
	form["list_target"] = map[string]any{"list_id": tab.ListId, "title": "reason",
		"columns": map[string]string{"kind": "kind", "owner": "who", "due": "from", "days": "days", "status": "reason"}}
	var f api.Form
	if res := s.call(http.MethodPost, forms, admin, form, &f); res.StatusCode != http.StatusCreated || f.ListTarget == nil {
		t.Fatalf("form with list = %d %+v", res.StatusCode, f.ListTarget)
	}
	var lists struct{ Lists []api.WorkspaceList }
	if status, _ := problemCode(t, s, http.MethodGet, "/api/workspaces/"+s.defaultWS+"/lists", ayse, nil); status != http.StatusForbidden {
		t.Errorf("member lists = %d", status)
	}
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/lists", admin, nil, &lists)
	if len(lists.Lists) != 1 || lists.Lists[0].Title != "Requests" || len(lists.Lists[0].Columns) != 5 {
		t.Errorf("workspace lists = %+v", lists.Lists)
	}
	// Mert submits in a channel the list is not in; the row still comes.
	var room struct{ ID string }
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "hr-desk", "visibility": "public"}, &room)
	s.call(http.MethodPost, "/api/channels/"+room.ID+"/members", admin, map[string]any{"user_id": s.userID(mert)}, nil)
	if res := s.call(http.MethodPost, "/api/forms/"+f.Id.String()+"/submissions", mert, map[string]any{"channel_id": room.ID, "values": map[string]any{
		"reason": "Trip", "days": "2", "kind": "Sick", "agree": "true", "who": s.userID(ayse), "from": "2026-12-20",
	}}, nil); res.StatusCode != http.StatusCreated {
		t.Fatalf("submit = %d", res.StatusCode)
	}
	s.call(http.MethodGet, list, ayse, nil, &got)
	if len(got.Items) != 2 {
		t.Fatalf("rows = %d", len(got.Items))
	}
	added := got.Items[1]
	want := api.ListValues{"kind": "Sick", "owner": s.userID(ayse), "due": "2026-12-20", "days": "2"}
	if added.Title != "Trip" || len(added.Values) != len(want) || added.CreatedBy == nil || added.CreatedBy.String() != s.userID(mert) {
		t.Errorf("form row = %+v", added)
	}
	for k, v := range want {
		if added.Values[k] != v {
			t.Errorf("form row %s = %q, want %q", k, added.Values[k], v)
		}
	}
}
