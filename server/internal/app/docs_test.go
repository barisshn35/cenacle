// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/chat"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

func uuidStr(id pgtype.UUID) string {
	v, _ := id.Value()
	return v.(string)
}

func pg(t *testing.T, id string) pgtype.UUID {
	t.Helper()
	var u pgtype.UUID
	if err := u.Scan(id); err != nil {
		t.Fatal(err)
	}
	return u
}

// Shared documents (ADR 0058): the server numbers the updates, hands them
// out, folds them into snapshots kept as versions, and keeps outsiders out.
func TestSharedDocuments(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	ctx := context.Background()
	ayse := s.user("doc-a", "Ayşe")
	mert := s.user("doc-m", "Mert")
	outsider := s.user("doc-o", "Zeynep")
	s.general(ayse)
	s.general(mert)
	var room struct {
		ID string `json:"id"`
	}
	admin := s.admin()
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "drafts", "visibility": "private"}, &room)
	s.call(http.MethodPost, "/api/channels/"+room.ID+"/members", admin, map[string]any{"user_id": s.userID(ayse)}, nil)
	q := store.New(s.pool)
	d, err := chat.CreateDoc(ctx, q, pg(t, room.ID), pg(t, s.userID(ayse)), "canvas")
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/docs/" + uuidStr(d.ID)

	var doc api.Doc
	if res := s.call(http.MethodGet, path, ayse, nil, &doc); res.StatusCode != http.StatusOK || doc.State != nil || doc.LastSeq != 0 || !doc.CanEdit {
		t.Fatalf("empty = %d %+v", res.StatusCode, doc)
	}
	for _, who := range []string{mert, outsider} {
		if res := s.call(http.MethodGet, path, who, nil, nil); res.StatusCode != http.StatusForbidden && res.StatusCode != http.StatusNotFound {
			t.Errorf("not a member reads it: %d", res.StatusCode)
		}
		if res := s.call(http.MethodPost, path+"/updates", who, map[string]any{"data": []byte{1}}, nil); res.StatusCode != http.StatusForbidden && res.StatusCode != http.StatusNotFound {
			t.Errorf("not a member writes: %d", res.StatusCode)
		}
	}

	// Mert joins and listens; Ayşe's updates reach him in order, small ones inline.
	s.call(http.MethodPost, "/api/channels/"+room.ID+"/members", admin, map[string]any{"user_id": s.userID(mert)}, nil)
	conn := s.connect(mert, "")
	read(t, conn)
	for i := 1; i <= 3; i++ {
		var out struct{ Seq int64 }
		if res := s.call(http.MethodPost, path+"/updates", ayse, map[string]any{"data": []byte{byte(i), 2, 3}}, &out); res.StatusCode != http.StatusOK || out.Seq != int64(i) {
			t.Fatalf("update %d = %d %+v", i, res.StatusCode, out)
		}
		var ev chat.DocUpdatedEvent
		_ = json.Unmarshal(readEphemeral(t, conn, "doc.updated").Data, &ev)
		if ev.DocID != uuidStr(d.ID) || ev.Seq != int64(i) || !bytes.Equal(ev.Data, []byte{byte(i), 2, 3}) || ev.ChannelID != room.ID {
			t.Errorf("event %d = %+v", i, ev)
		}
	}
	big := bytes.Repeat([]byte{7}, 5000)
	s.call(http.MethodPost, path+"/updates", ayse, map[string]any{"data": big}, nil)
	var ev chat.DocUpdatedEvent
	_ = json.Unmarshal(readEphemeral(t, conn, "doc.updated").Data, &ev)
	if ev.Seq != 4 || len(ev.Data) != 0 {
		t.Errorf("big update inline: seq %d, %d bytes", ev.Seq, len(ev.Data))
	}
	var after api.DocUpdates
	s.call(http.MethodGet, path+"/updates?after=2", mert, nil, &after)
	if len(after.Updates) != 2 || after.Updates[0].Seq != 3 || !bytes.Equal(after.Updates[1].Data, big) || after.LastSeq != 4 {
		t.Errorf("after 2 = %+v", after)
	}

	// Presence goes out, never stored; too much of it is dropped quietly.
	if res := s.call(http.MethodPost, path+"/presence", ayse, map[string]any{"data": []byte("cursor")}, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("presence = %d", res.StatusCode)
	}
	var pres chat.DocPresenceEvent
	_ = json.Unmarshal(readEphemeral(t, conn, "doc.presence").Data, &pres)
	if string(pres.Data) != "cursor" || pres.UserID != s.userID(ayse) {
		t.Errorf("presence event = %+v", pres)
	}

	// Limits: size, rate.
	if status, _ := problemCode(t, s, http.MethodPost, path+"/updates", ayse, map[string]any{"data": bytes.Repeat([]byte{1}, 64<<10+1)}); status != http.StatusBadRequest {
		t.Errorf("oversized update = %d", status)
	}
	if status, _ := problemCode(t, s, http.MethodPost, path+"/updates", ayse, map[string]any{"data": []byte{}}); status != http.StatusBadRequest {
		t.Errorf("empty update = %d", status)
	}
	limited := false
	for i := 0; i < 25 && !limited; i++ {
		res := s.call(http.MethodPost, path+"/updates", mert, map[string]any{"data": []byte{9}}, nil)
		limited = res.StatusCode == http.StatusTooManyRequests
	}
	if !limited {
		t.Error("no rate limit on updates")
	}
	time.Sleep(time.Second) // past the rate window

	// A snapshot folds the log; stale ones are refused; versions are kept.
	s.call(http.MethodGet, path, ayse, nil, &doc)
	upTo := doc.LastSeq
	snap := map[string]any{"seq": upTo, "state": []byte("whole-doc"), "text": "Plan\nShip it"}
	if res := s.call(http.MethodPost, path+"/snapshot", ayse, snap, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("snapshot = %d", res.StatusCode)
	}
	if status, code := problemCode(t, s, http.MethodPost, path+"/snapshot", mert, snap); status != http.StatusConflict || code != "snapshot_stale" {
		t.Errorf("same snapshot again = %d %s", status, code)
	}
	time.Sleep(time.Second) // one snapshot a second per person
	if status, _ := problemCode(t, s, http.MethodPost, path+"/snapshot", mert, map[string]any{"seq": upTo + 5, "state": []byte("x"), "text": ""}); status != http.StatusConflict {
		t.Errorf("snapshot of the future = %d", status)
	}
	s.call(http.MethodGet, path, mert, nil, &doc)
	if doc.State == nil || string(*doc.State) != "whole-doc" || doc.StateSeq != upTo || len(doc.Updates) != 0 {
		t.Errorf("after snapshot = %+v", doc)
	}
	if status, code := problemCode(t, s, http.MethodGet, path+"/updates?after=1", mert, nil); status != http.StatusConflict || code != chat.CodeDocUpdatesFolded {
		t.Errorf("folded updates = %d %s", status, code)
	}
	var versions struct{ Versions []api.DocVersion }
	s.call(http.MethodGet, path+"/versions", mert, nil, &versions)
	if len(versions.Versions) != 1 || versions.Versions[0].AuthorName != "Ayşe" || versions.Versions[0].Seq != upTo {
		t.Fatalf("versions = %+v", versions)
	}
	var version struct {
		Text  string
		State []byte
	}
	s.call(http.MethodGet, path+"/versions/"+versions.Versions[0].Id.String(), mert, nil, &version)
	if version.Text != "Plan\nShip it" || string(version.State) != "whole-doc" {
		t.Errorf("version = %+v", version)
	}

	// The log has a limit: past it, a snapshot is asked for.
	if _, err := s.pool.Exec(ctx, "UPDATE docs SET log_count = 5000 WHERE id = $1", d.ID); err != nil {
		t.Fatal(err)
	}
	if status, code := problemCode(t, s, http.MethodPost, path+"/updates", ayse, map[string]any{"data": []byte{1}}); status != http.StatusConflict || code != chat.CodeSnapshotNeeded {
		t.Errorf("full log = %d %s", status, code)
	}

	// Old versions go beyond the newest kept, but not under legal hold.
	if _, err := s.pool.Exec(ctx, `INSERT INTO doc_versions (doc_id, seq, state, text, created_by, created_at)
		SELECT $1, g, 'x', '', $2, now() - interval '60 days' FROM generate_series(1, 60) g`, d.ID, pg(t, s.userID(ayse))); err != nil {
		t.Fatal(err)
	}
	pruner := &chat.DocVersionPruner{Queries: q}
	if _, err := s.pool.Exec(ctx, `INSERT INTO legal_holds (workspace_id, name, channel_ids) VALUES ($1, 'Case', ARRAY[$2::uuid])`,
		pg(t, s.defaultWS), pg(t, room.ID)); err != nil {
		t.Fatal(err)
	}
	if n, err := pruner.Run(ctx); err != nil || n != 0 {
		t.Errorf("pruned under hold = %d, %v", n, err)
	}
	if _, err := s.pool.Exec(ctx, "UPDATE legal_holds SET released_at = now()"); err != nil {
		t.Fatal(err)
	}
	if n, err := pruner.Run(ctx); err != nil || n != 10 {
		t.Errorf("pruned = %d, %v (60 old versions, the newest 50 kept)", n, err)
	}

	// Not in encrypted channels; and it goes with its channel.
	if _, err := s.pool.Exec(ctx, "UPDATE channels SET encrypted = true WHERE id = $1", pg(t, room.ID)); err != nil {
		t.Fatal(err)
	}
	if status, _ := problemCode(t, s, http.MethodGet, path, ayse, nil); status != http.StatusBadRequest {
		t.Errorf("encrypted channel = %d", status)
	}
	if _, err := s.pool.Exec(ctx, "DELETE FROM channels WHERE id = $1", pg(t, room.ID)); err != nil {
		t.Fatal(err)
	}
	var left int
	_ = s.pool.QueryRow(ctx, "SELECT (SELECT count(*) FROM docs) + (SELECT count(*) FROM doc_updates) + (SELECT count(*) FROM doc_versions)").Scan(&left)
	if left != 0 {
		t.Errorf("left after the channel = %d", left)
	}
}
