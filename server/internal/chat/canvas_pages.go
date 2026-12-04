// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Pages (ADR 0069): canvases under a tab's canvas, five levels deep.
const (
	MaxPagesPerTab = 200
	MaxPageDepth   = 5
	// CodePagesFull: the tab has MaxPagesPerTab pages, or the page would be too deep.
	CodePagesFull = "pages_full"
	maxPageTitle  = 80
)

// CanvasPagesEvent tells a channel's members that the pages of a tab changed.
type CanvasPagesEvent struct {
	ChannelID string `json:"channel_id"`
	RootID    string `json:"root_id"`
}

func (h *Handlers) pagesChanged(r *http.Request, c store.Channel, root pgtype.UUID) {
	h.publish(r.Context(), events.CanvasPages, CanvasPagesEvent{ChannelID: uuid(c.ID).String(), RootID: uuid(root).String()})
}

func pageTitle(w http.ResponseWriter, r *http.Request, title string) (string, bool) {
	title = strings.TrimSpace(title)
	if title == "" || !utf8.ValidString(title) || utf8.RuneCountInString(title) > maxPageTitle {
		badRequest(w, r, "A page's title has 1 to 80 characters.")
		return "", false
	}
	return title, true
}

// pageTree is a tab's pages by id, with their parents.
type pageTree map[pgtype.UUID]pgtype.UUID

// depth is how far below the tab's canvas a canvas is (the canvas itself: 0).
func (t pageTree) depth(id pgtype.UUID) int {
	n := 0
	for {
		parent, ok := t[id]
		if !ok || n > MaxPagesPerTab {
			return n
		}
		id = parent
		n++
	}
}

// under reports whether id is page or a page below it.
func (t pageTree) under(id, page pgtype.UUID) bool {
	for i := 0; i <= MaxPagesPerTab; i++ {
		if id == page {
			return true
		}
		parent, ok := t[id]
		if !ok {
			return false
		}
		id = parent
	}
	return false
}

// height is how many levels a page and the pages below it take.
func (t pageTree) height(page pgtype.UUID) int {
	h := 1
	for id := range t {
		if id != page && t.under(id, page) {
			h = max(h, t.depth(id)-t.depth(page)+1)
		}
	}
	return h
}

func (h *Handlers) loadTree(r *http.Request, root pgtype.UUID) (pageTree, []store.ListPagesRow, error) {
	rows, err := h.Queries.ListPages(r.Context(), root)
	if err != nil {
		return nil, nil, err
	}
	tree := make(pageTree, len(rows))
	for _, p := range rows {
		tree[p.ID] = p.ParentID
	}
	return tree, rows, nil
}

// ListCanvasPages implements api.ServerInterface.
func (h *Handlers) ListCanvasPages(w http.ResponseWriter, r *http.Request, canvasID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	cv, _, c, _, ok := h.canvas(w, r, canvasID, p.User)
	if !ok || !serverReadable(w, r, c) {
		return
	}
	_, rows, err := h.loadTree(r, rootOf(cv))
	if err != nil {
		h.unavailable(w, r, "list pages", err)
		return
	}
	out := make([]api.CanvasPage, len(rows))
	for i, pg := range rows {
		out[i] = api.CanvasPage{Id: uuid(pg.ID), ParentId: uuid(pg.ParentID), Title: pg.Title.String, Position: pg.Position, UpdatedAt: pg.UpdatedAt}
	}
	httpx.WriteJSON(w, http.StatusOK, struct {
		RootID openapi_types.UUID `json:"root_id"`
		Pages  []api.CanvasPage   `json:"pages"`
	}{uuid(rootOf(cv)), out})
}

// CreateCanvasPage implements api.ServerInterface.
func (h *Handlers) CreateCanvasPage(w http.ResponseWriter, r *http.Request, canvasID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	parent, t, c, role, ok := h.editableCanvas(w, r, canvasID, p.User)
	if !ok {
		return
	}
	var in api.CreateCanvasPageJSONBody
	if !decodeLimit(w, r, &in, 1<<20) {
		return
	}
	title, ok := pageTitle(w, r, in.Title)
	if !ok {
		return
	}
	body := deref1(in.Body)
	if !utf8.ValidString(body) || utf8.RuneCountInString(body) > MaxCanvasBody {
		badRequest(w, r, "A canvas has up to 200,000 characters.")
		return
	}
	root := rootOf(parent)
	tree, _, err := h.loadTree(r, root)
	if err != nil {
		h.unavailable(w, r, "list pages", err)
		return
	}
	if len(tree) >= MaxPagesPerTab || tree.depth(parent.ID)+1 > MaxPageDepth {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodePagesFull,
			Detail: "A tab has up to 200 pages, five levels deep."})
		return
	}
	hits, no, err := dlpRules(r.Context(), h.Queries, c, role, p.User.ID, dlpCanvas, body)
	if h.refused(w, r, "dlp")(no, err) {
		return
	}
	var page store.Canvase
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		d, err := CreateDoc(r.Context(), q, c.ID, p.User.ID, "canvas")
		if err != nil {
			return err
		}
		if page, err = q.CreatePage(r.Context(), store.CreatePageParams{
			ChannelID: c.ID, Body: body, UserID: p.User.ID, DocID: d.ID, ParentID: parent.ID, RootID: root,
			Title: pgtype.Text{String: title, Valid: true},
		}); err != nil {
			return err
		}
		return recordDLP(r.Context(), q, c.WorkspaceID, c.ID, dlpCanvas, page.ID, "flagged", hits...)
	})
	if err != nil {
		h.unavailable(w, r, "create page", err)
		return
	}
	h.pagesChanged(r, c, root)
	cv, err := h.Queries.GetCanvas(r.Context(), page.ID)
	if err != nil {
		h.unavailable(w, r, "get canvas", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, canvasAPI(cv, t, c, role, p.User.ID))
}

// UpdateCanvasPage implements api.ServerInterface.
func (h *Handlers) UpdateCanvasPage(w http.ResponseWriter, r *http.Request, canvasID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	cv, t, c, role, ok := h.editableCanvas(w, r, canvasID, p.User)
	if !ok {
		return
	}
	if !cv.RootID.Valid {
		badRequest(w, r, "A tab's canvas is renamed and moved with its tab.")
		return
	}
	var in api.UpdateCanvasPageJSONBody
	if !decode(w, r, &in) {
		return
	}
	arg := store.UpdatePageParams{ID: cv.ID}
	if in.Title != nil {
		title, ok := pageTitle(w, r, *in.Title)
		if !ok {
			return
		}
		arg.Title = pgtype.Text{String: title, Valid: true}
	}
	if in.Position != nil {
		pos := *in.Position
		if math.IsNaN(pos) || math.IsInf(pos, 0) {
			badRequest(w, r, "position is a number.")
			return
		}
		arg.Position = pgtype.Float8{Float64: pos, Valid: true}
	}
	if in.ParentId != nil {
		to := pgUUID(*in.ParentId)
		tree, _, err := h.loadTree(r, cv.RootID)
		if err != nil {
			h.unavailable(w, r, "list pages", err)
			return
		}
		// Within the tab, never under itself, and no deeper than five levels.
		_, known := tree[to]
		if (!known && to != cv.RootID) || tree.under(to, cv.ID) {
			badRequest(w, r, "parent_id is the tab's canvas or one of its pages, not under this one.")
			return
		}
		if tree.depth(to)+tree.height(cv.ID) > MaxPageDepth {
			httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodePagesFull,
				Detail: "Pages go five levels deep at most."})
			return
		}
		arg.ParentID = to
	}
	if err := h.Queries.UpdatePage(r.Context(), arg); err != nil {
		h.unavailable(w, r, "update page", err)
		return
	}
	h.pagesChanged(r, c, cv.RootID)
	now, err := h.Queries.GetCanvas(r.Context(), cv.ID)
	if err != nil {
		h.unavailable(w, r, "get canvas", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, canvasAPI(now, t, c, role, p.User.ID))
}

// DeleteCanvasPage implements api.ServerInterface.
func (h *Handlers) DeleteCanvasPage(w http.ResponseWriter, r *http.Request, canvasID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	cv, t, c, role, ok := h.canvas(w, r, canvasID, p.User)
	if !ok || !serverReadable(w, r, c) {
		return
	}
	if !cv.RootID.Valid {
		badRequest(w, r, "A tab's canvas is deleted with its tab.")
		return
	}
	if out := canvasAPI(cv, t, c, role, p.User.ID); out.CanDelete == nil || !*out.CanDelete {
		forbidden(w, r, httpx.CodeForbidden, "Only who added the page and the channel's managers delete it.")
		return
	}
	if err := h.Queries.DeletePage(r.Context(), cv.ID); err != nil {
		h.unavailable(w, r, "delete page", err)
		return
	}
	h.pagesChanged(r, c, cv.RootID)
	w.WriteHeader(http.StatusNoContent)
}

// ListWorkspacePages implements api.ServerInterface.
func (h *Handlers) ListWorkspacePages(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID, params api.ListWorkspacePagesParams) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	if _, ok := h.workspaceRole(w, r, workspaceID, p.User); !ok {
		return
	}
	arg := store.ListWorkspacePagesParams{UserID: p.User.ID, WorkspaceID: pgUUID(workspaceID)}
	if q := strings.TrimSpace(deref1(params.Q)); q != "" {
		if utf8.RuneCountInString(q) > maxPageTitle {
			badRequest(w, r, "q has up to 80 characters.")
			return
		}
		arg.Query = pgtype.Text{String: q, Valid: true}
	}
	rows, err := h.Queries.ListWorkspacePages(r.Context(), arg)
	if err != nil {
		h.unavailable(w, r, "list pages", err)
		return
	}
	out := make([]api.WorkspacePage, len(rows))
	for i, pg := range rows {
		out[i] = api.WorkspacePage{
			Id: uuid(pg.ID), ParentId: uuidPtr(pg.ParentID), RootId: uuidPtr(pg.RootID), Title: pg.Title,
			TabId: uuid(pg.TabID), ChannelId: uuid(pg.ChannelID), ChannelName: pg.ChannelName, ChannelKind: pg.ChannelKind,
			UpdatedAt: pg.UpdatedAt,
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.WorkspacePage{"pages": out})
}
