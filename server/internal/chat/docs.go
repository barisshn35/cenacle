// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"errors"
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Shared documents (ADR 0058): Yjs documents of a channel. The server keeps
// their updates in order and never reads them.
const (
	maxDocUpdate     = 64 << 10
	maxDocSnapshot   = 8 << 20
	maxDocText       = 1_000_000
	maxDocPresence   = 4 << 10
	maxDocLogCount   = 5000
	maxDocLogBytes   = 8 << 20
	docUpdatesPage   = 500
	docInlineUpdate  = 4 << 10
	docPostsPerSec   = 20
	docPresencePerS  = 5
	docVersionsShown = 50
	// DocVersionsKept and DocVersionsFor: the newest kept always, others for this long.
	DocVersionsKept = 50
	DocVersionsFor  = 30 * 24 * time.Hour
)

// CodeSnapshotNeeded: the update log is full; post a snapshot first.
const CodeSnapshotNeeded = "snapshot_needed"

// CodeDocUpdatesFolded: the updates asked for are in the snapshot now.
const CodeDocUpdatesFolded = "doc_updates_folded"

// CodeDocNotEmpty: a first update was posted to a document that has updates.
const CodeDocNotEmpty = "doc_not_empty"

// DocUpdatedEvent is the data of doc.updated: Data is the update when small,
// else empty (fetch it by number).
type DocUpdatedEvent struct {
	ChannelID string `json:"channel_id"`
	DocID     string `json:"doc_id"`
	Seq       int64  `json:"seq"`
	UserID    string `json:"user_id"`
	Data      []byte `json:"data,omitempty"`
}

// DocPresenceEvent is the data of doc.presence: an awareness update.
type DocPresenceEvent struct {
	ChannelID string `json:"channel_id"`
	DocID     string `json:"doc_id"`
	UserID    string `json:"user_id"`
	Data      []byte `json:"data"`
}

// CreateDoc makes an empty shared document in a channel (for the features
// built on them: canvases, pages, whiteboards).
func CreateDoc(ctx context.Context, q store.Querier, channel, by pgtype.UUID, kind string) (store.Doc, error) {
	return q.CreateDoc(ctx, store.CreateDocParams{ChannelID: channel, Kind: kind, CreatedBy: by})
}

// doc loads a shared document the user may read; edit says they may change it.
func (h *Handlers) doc(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (d store.Doc, c store.Channel, edit bool, ok bool) {
	d, err := h.Queries.GetDoc(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such document."})
		return d, c, false, false
	}
	if err != nil {
		h.unavailable(w, r, "get document", err)
		return d, c, false, false
	}
	c, role, ok := h.memberChannel(w, r, uuid(d.ChannelID), user)
	if !ok || !serverReadable(w, r, c) {
		return d, c, false, false
	}
	return d, c, canPost(c, role), true
}

// editableDoc loads a shared document the user may change.
func (h *Handlers) editableDoc(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.Doc, store.Channel, bool) {
	d, c, edit, ok := h.doc(w, r, id, user)
	if ok && !edit {
		forbidden(w, r, httpx.CodeForbidden, "Only people who can post here edit its documents.")
		return d, c, false
	}
	return d, c, ok
}

// docRate counts one post of the user to the document; false: answered with 429.
func (h *Handlers) docRate(w http.ResponseWriter, r *http.Request, kind string, d store.Doc, user pgtype.UUID, perSec int64) bool {
	n, _, err := h.Limiter.Hit(r.Context(), "cenacle:doc:"+kind+":"+uuid(d.ID).String()+":"+uuid(user).String(), time.Second)
	if err != nil {
		h.unavailable(w, r, "document rate limit", err)
		return false
	}
	if n > perSec {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusTooManyRequests, Code: httpx.CodeRateLimited,
			Detail: "Too many changes at once; send them together."})
		return false
	}
	return true
}

func docUpdates(rows []store.DocUpdatesAfterRow) []api.DocUpdate {
	out := make([]api.DocUpdate, len(rows))
	for i, u := range rows {
		out[i] = api.DocUpdate{Seq: u.Seq, Data: u.Data}
	}
	return out
}

// GetDoc implements api.ServerInterface.
func (h *Handlers) GetDoc(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, _, edit, ok := h.doc(w, r, id, p.User)
	if !ok {
		return
	}
	d, rows, err := h.readDoc(r.Context(), d.ID)
	if err != nil {
		h.unavailable(w, r, "document updates", err)
		return
	}
	more := len(rows) > docUpdatesPage
	if more {
		rows = rows[:docUpdatesPage]
	}
	httpx.WriteJSON(w, http.StatusOK, api.Doc{
		Id: uuid(d.ID), ChannelId: uuid(d.ChannelID), Kind: api.DocKind(d.Kind), State: nilIfEmpty(d.State),
		StateSeq: d.StateSeq, Updates: docUpdates(rows), LastSeq: d.LastSeq, More: more, CanEdit: edit,
	})
}

// readDoc reads the snapshot and the updates after it as of one moment: a
// snapshot taken in between would fold updates the reply then lacks.
func (h *Handlers) readDoc(ctx context.Context, id pgtype.UUID) (store.Doc, []store.DocUpdatesAfterRow, error) {
	tx, err := h.DB.Begin(ctx)
	if err != nil {
		return store.Doc{}, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"); err != nil {
		return store.Doc{}, nil, err
	}
	q := store.New(tx)
	d, err := q.GetDoc(ctx, id)
	if err != nil {
		return d, nil, err
	}
	rows, err := q.DocUpdatesAfter(ctx, store.DocUpdatesAfterParams{DocID: d.ID, After: d.StateSeq, RowLimit: docUpdatesPage + 1})
	return d, rows, err
}

func nilIfEmpty(b []byte) *[]byte {
	if len(b) == 0 {
		return nil
	}
	return &b
}

// ListDocUpdates implements api.ServerInterface.
func (h *Handlers) ListDocUpdates(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, params api.ListDocUpdatesParams) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, _, _, ok := h.doc(w, r, id, p.User)
	if !ok {
		return
	}
	if params.After < 0 || params.After > d.LastSeq {
		badRequest(w, r, "after is a number of an update of this document.")
		return
	}
	if params.After < d.StateSeq {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeDocUpdatesFolded,
			Detail: "Those updates are in the snapshot now: load the document again."})
		return
	}
	rows, err := h.Queries.DocUpdatesAfter(r.Context(), store.DocUpdatesAfterParams{DocID: d.ID, After: params.After, RowLimit: docUpdatesPage + 1})
	if err != nil {
		h.unavailable(w, r, "document updates", err)
		return
	}
	more := len(rows) > docUpdatesPage
	if more {
		rows = rows[:docUpdatesPage]
	}
	httpx.WriteJSON(w, http.StatusOK, api.DocUpdates{Updates: docUpdates(rows), LastSeq: d.LastSeq, More: more})
}

var (
	errSnapshotNeeded = errors.New("snapshot needed")
	errDocNotEmpty    = errors.New("document not empty")
)

// PostDocUpdate implements api.ServerInterface.
func (h *Handlers) PostDocUpdate(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, _, ok := h.editableDoc(w, r, id, p.User)
	if !ok || !h.docRate(w, r, "update", d, p.User.ID, docPostsPerSec) {
		return
	}
	var in api.PostDocUpdateJSONBody
	if !decodeLimit(w, r, &in, maxDocUpdate*4/3+1024) {
		return
	}
	if len(in.Data) == 0 || len(in.Data) > maxDocUpdate {
		badRequest(w, r, "An update has 1 byte to 64 KiB.")
		return
	}
	var seq int64
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		cur, err := q.LockDoc(r.Context(), d.ID)
		if err != nil {
			return err
		}
		// Only one first update: the text it fills in is written once (ADR 0068).
		if in.First != nil && *in.First && cur.LastSeq > 0 {
			return errDocNotEmpty
		}
		if cur.LogCount >= maxDocLogCount || cur.LogBytes+int64(len(in.Data)) > maxDocLogBytes {
			return errSnapshotNeeded
		}
		if seq, err = q.AppendDocUpdate(r.Context(), store.AppendDocUpdateParams{ID: d.ID, Data: in.Data}); err != nil {
			return err
		}
		if err := q.InsertDocUpdate(r.Context(), store.InsertDocUpdateParams{DocID: d.ID, Seq: seq, Data: in.Data, UserID: p.User.ID}); err != nil {
			return err
		}
		if d.Kind == "canvas" {
			return q.TouchCanvas(r.Context(), store.TouchCanvasParams{DocID: d.ID, UserID: p.User.ID})
		}
		return nil
	})
	if errors.Is(err, errDocNotEmpty) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeDocNotEmpty,
			Detail: "Someone filled the document in first: load it again."})
		return
	}
	if errors.Is(err, errSnapshotNeeded) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeSnapshotNeeded,
			Detail: "The document has many unfolded changes: post a snapshot, then this update again."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "add document update", err)
		return
	}
	if h.Ephemeral != nil {
		ev := DocUpdatedEvent{ChannelID: uuid(d.ChannelID).String(), DocID: uuid(d.ID).String(), Seq: seq, UserID: uuid(p.User.ID).String()}
		if len(in.Data) <= docInlineUpdate {
			ev.Data = in.Data
		}
		if err := h.Ephemeral.Publish(r.Context(), events.DocUpdated, ev); err != nil {
			// The others fetch it at their next change or reconnection.
			h.Log.WarnContext(r.Context(), "publish document update", "error", err)
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]int64{"seq": seq})
}

// PostDocSnapshot implements api.ServerInterface.
func (h *Handlers) PostDocSnapshot(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, c, ok := h.editableDoc(w, r, id, p.User)
	if !ok || !h.docRate(w, r, "snapshot", d, p.User.ID, 1) {
		return
	}
	var in api.PostDocSnapshotJSONBody
	if !decodeLimit(w, r, &in, maxDocSnapshot*4/3+maxDocText*6+4096) {
		return
	}
	if len(in.State) == 0 || len(in.State) > maxDocSnapshot {
		badRequest(w, r, "A snapshot has 1 byte to 8 MiB.")
		return
	}
	if !utf8.ValidString(in.Text) || utf8.RuneCountInString(in.Text) > maxDocText {
		badRequest(w, r, "The text has up to 1,000,000 characters.")
		return
	}
	text := in.Text
	before := d.Text
	var canvas store.Canvase
	if d.Kind == "canvas" {
		cv, err := h.Queries.GetCanvasByDoc(r.Context(), d.ID)
		if err != nil && !isNoRows(err) {
			h.unavailable(w, r, "get canvas", err)
			return
		}
		if err == nil {
			if d.StateSeq == 0 { // its text so far was the canvas's
				before = cv.Body
			}
			canvas = cv
		}
	}
	// Scanned before the document is locked (up to a million characters).
	hits, err := dlpForDoc(r.Context(), h.Queries, c, p.User.ID, before, text)
	if err != nil {
		h.unavailable(w, r, "dlp", err)
		return
	}
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		cur, err := q.LockDoc(r.Context(), d.ID)
		if err != nil {
			return err
		}
		// A snapshot of updates not yet given out, or older than the current one, is refused.
		if in.Seq > cur.LastSeq || in.Seq <= cur.StateSeq {
			return errStaleSnapshot
		}
		if err := q.SaveDocSnapshot(r.Context(), store.SaveDocSnapshotParams{ID: d.ID, State: in.State, Seq: in.Seq, Text: text}); err != nil {
			return err
		}
		if err := q.DeleteDocUpdatesUpTo(r.Context(), store.DeleteDocUpdatesUpToParams{DocID: d.ID, Seq: in.Seq}); err != nil {
			return err
		}
		if _, err = q.InsertDocVersion(r.Context(), store.InsertDocVersionParams{DocID: d.ID, Seq: in.Seq, State: in.State, Text: text, CreatedBy: p.User.ID}); err != nil {
			return err
		}
		// A canvas keeps the text for search, AI and export (ADR 0068).
		if canvas.ID.Valid {
			if err := q.SetCanvasFromSnapshot(r.Context(), store.SetCanvasFromSnapshotParams{DocID: d.ID, Body: text}); err != nil {
				return err
			}
		}
		return recordDLP(r.Context(), q, c.WorkspaceID, c.ID, dlpDoc, d.ID, "flagged", hits...)
	})
	if errors.Is(err, errStaleSnapshot) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: "snapshot_stale",
			Detail: "A newer snapshot exists, or the snapshot names an update that does not."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "save document snapshot", err)
		return
	}
	if canvas.ID.Valid {
		canvas.Version++
		h.canvasUpdated(r.Context(), canvas)
	}
	w.WriteHeader(http.StatusNoContent)
}

var errStaleSnapshot = errors.New("stale snapshot")

// PostDocPresence implements api.ServerInterface.
func (h *Handlers) PostDocPresence(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, _, _, ok := h.doc(w, r, id, p.User)
	if !ok {
		return
	}
	var in api.PostDocPresenceJSONBody
	if !decodeLimit(w, r, &in, maxDocPresence*4/3+512) {
		return
	}
	if len(in.Data) == 0 || len(in.Data) > maxDocPresence {
		badRequest(w, r, "Presence has 1 byte to 4 KiB.")
		return
	}
	n, _, err := h.Limiter.Hit(r.Context(), "cenacle:doc:presence:"+uuid(d.ID).String()+":"+uuid(p.User.ID).String(), time.Second)
	if err != nil {
		h.unavailable(w, r, "document presence rate limit", err)
		return
	}
	// Too often: dropped quietly; the next one says where they are.
	if n <= docPresencePerS && h.Ephemeral != nil {
		if err := h.Ephemeral.Publish(r.Context(), events.DocPresence, DocPresenceEvent{
			ChannelID: uuid(d.ChannelID).String(), DocID: uuid(d.ID).String(), UserID: uuid(p.User.ID).String(), Data: in.Data,
		}); err != nil {
			h.Log.WarnContext(r.Context(), "publish document presence", "error", err)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// ListDocVersions implements api.ServerInterface.
func (h *Handlers) ListDocVersions(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, _, _, ok := h.doc(w, r, id, p.User)
	if !ok {
		return
	}
	rows, err := h.Queries.ListDocVersions(r.Context(), store.ListDocVersionsParams{DocID: d.ID, RowLimit: docVersionsShown})
	if err != nil {
		h.unavailable(w, r, "document versions", err)
		return
	}
	out := make([]api.DocVersion, len(rows))
	for i, v := range rows {
		out[i] = api.DocVersion{Id: uuid(v.ID), Seq: v.Seq, CreatedAt: v.CreatedAt, AuthorName: v.AuthorName}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.DocVersion{"versions": out})
}

// GetDocVersion implements api.ServerInterface.
func (h *Handlers) GetDocVersion(w http.ResponseWriter, r *http.Request, id, versionID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	d, _, _, ok := h.doc(w, r, id, p.User)
	if !ok {
		return
	}
	v, err := h.Queries.GetDocVersion(r.Context(), store.GetDocVersionParams{ID: pgUUID(versionID), DocID: d.ID})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such version."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "document version", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, struct {
		api.DocVersion
		State []byte `json:"state"`
		Text  string `json:"text"`
	}{api.DocVersion{Id: uuid(v.ID), Seq: v.Seq, CreatedAt: v.CreatedAt}, v.State, v.Text})
}

// DocVersionPruner deletes versions of shared documents beyond the newest
// DocVersionsKept that are older than DocVersionsFor, except under legal hold.
type DocVersionPruner struct {
	Queries *store.Queries
	Now     func() time.Time
}

// Run implements jobs.Runner.
func (p *DocVersionPruner) Run(ctx context.Context) (int, error) {
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}
	n, err := p.Queries.PruneDocVersions(ctx, store.PruneDocVersionsParams{OlderThan: now().Add(-DocVersionsFor), Keep: DocVersionsKept})
	return int(n), err
}
