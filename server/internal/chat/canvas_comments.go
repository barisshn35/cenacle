// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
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

// Comments on a canvas (ADR 0068): on the canvas or a passage of it, with
// replies one level deep. The anchor is the client's; the server keeps it.
const (
	maxCommentBody   = 4000
	maxCommentQuote  = 500
	maxCommentAnchor = 1024
	// MaxCanvasComments bounds a canvas's comments, replies included.
	MaxCanvasComments = 1000
	// CodeCommentsFull: the canvas has MaxCanvasComments comments.
	CodeCommentsFull = "comments_full"
)

// CanvasCommentsEvent tells a channel's members to reload a canvas's comments.
type CanvasCommentsEvent struct {
	ChannelID string `json:"channel_id"`
	CanvasID  string `json:"canvas_id"`
}

func canvasCommentAPI(k store.CanvasComment, author, resolver string, c store.Channel, a access, user pgtype.UUID) api.CanvasComment {
	out := api.CanvasComment{
		Id: uuid(k.ID), CanvasId: uuid(k.CanvasID), ParentId: uuidPtr(k.ParentID), Body: k.Body, Quote: k.Quote,
		CreatedAt: k.CreatedAt, EditedAt: timePtr(k.EditedAt), ResolvedAt: timePtr(k.ResolvedAt),
		CanEdit:   k.AuthorID.Valid && k.AuthorID == user && canPost(c, a),
		CanDelete: (k.AuthorID.Valid && k.AuthorID == user && canPost(c, a)) || canManage(c, a),
	}
	if len(k.Anchor) > 0 {
		anchor := k.Anchor
		out.Anchor = &anchor
	}
	if k.AuthorID.Valid {
		out.Author = &api.Author{Id: uuid(k.AuthorID), DisplayName: author}
	}
	if k.ResolvedBy.Valid {
		out.ResolvedBy = &api.Author{Id: uuid(k.ResolvedBy), DisplayName: resolver}
	}
	return out
}

func (h *Handlers) canvasCommentsChanged(r *http.Request, c store.Channel, canvas pgtype.UUID) {
	h.publish(r.Context(), events.CanvasComments, CanvasCommentsEvent{ChannelID: uuid(c.ID).String(), CanvasID: uuid(canvas).String()})
}

// commentRules applies the channel's posting rules to a comment's text: who
// may post, timeouts, AutoMod and DLP blocks; DLP flags are recorded.
func (h *Handlers) commentRules(w http.ResponseWriter, r *http.Request, c store.Channel, role access, user store.User, canvas pgtype.UUID, text string) bool {
	v, ok := h.postingAllowed(w, r, c, role, user, text, postOptions{})
	if !ok {
		return false
	}
	var hits []dlpHit
	for _, f := range v.flags {
		if f.dlp != nil {
			hits = append(hits, *f.dlp)
		}
	}
	if err := recordDLP(r.Context(), h.Queries, c.WorkspaceID, c.ID, dlpCanvas, canvas, "flagged", hits...); err != nil {
		h.unavailable(w, r, "record dlp incident", err)
		return false
	}
	return true
}

func cleanCommentBody(w http.ResponseWriter, r *http.Request, body string) (string, bool) {
	body = strings.TrimSpace(body)
	if body == "" || !utf8.ValidString(body) || utf8.RuneCountInString(body) > maxCommentBody {
		badRequest(w, r, "A comment has 1 to 4,000 characters.")
		return "", false
	}
	return body, true
}

// ListCanvasComments implements api.ServerInterface.
func (h *Handlers) ListCanvasComments(w http.ResponseWriter, r *http.Request, canvasID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	cv, _, c, role, ok := h.canvas(w, r, canvasID, p.User)
	if !ok || !serverReadable(w, r, c) {
		return
	}
	rows, err := h.Queries.ListCanvasComments(r.Context(), cv.ID)
	if err != nil {
		h.unavailable(w, r, "list canvas comments", err)
		return
	}
	out := make([]api.CanvasComment, len(rows))
	for i, k := range rows {
		out[i] = canvasCommentAPI(store.CanvasComment{
			ID: k.ID, CanvasID: k.CanvasID, ParentID: k.ParentID, AuthorID: k.AuthorID, Body: k.Body, Quote: k.Quote,
			Anchor: k.Anchor, ResolvedBy: k.ResolvedBy, ResolvedAt: k.ResolvedAt, CreatedAt: k.CreatedAt, EditedAt: k.EditedAt,
		}, k.AuthorName, k.ResolvedByName, c, role, p.User.ID)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.CanvasComment{"comments": out})
}

// CreateCanvasComment implements api.ServerInterface.
func (h *Handlers) CreateCanvasComment(w http.ResponseWriter, r *http.Request, canvasID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	cv, _, c, role, ok := h.editableCanvas(w, r, canvasID, p.User)
	if !ok {
		return
	}
	var in api.CreateCanvasCommentJSONBody
	if !decodeLimit(w, r, &in, 64<<10) {
		return
	}
	body, ok := cleanCommentBody(w, r, in.Body)
	if !ok {
		return
	}
	quote := strings.TrimSpace(deref1(in.Quote))
	if !utf8.ValidString(quote) || utf8.RuneCountInString(quote) > maxCommentQuote {
		badRequest(w, r, "A quote has up to 500 characters.")
		return
	}
	var anchor []byte
	if in.Anchor != nil {
		anchor = *in.Anchor
	}
	if len(anchor) > maxCommentAnchor {
		badRequest(w, r, "An anchor has up to 1 KiB.")
		return
	}
	var parent pgtype.UUID
	if in.ParentId != nil {
		k, err := h.Queries.GetCanvasComment(r.Context(), pgUUID(*in.ParentId))
		if err != nil && !isNoRows(err) {
			h.unavailable(w, r, "get canvas comment", err)
			return
		}
		// Replies go to a comment of this canvas, one level deep.
		if err != nil || k.CanvasID != cv.ID || k.ParentID.Valid {
			badRequest(w, r, "parent_id is a comment of this canvas that is not a reply.")
			return
		}
		parent = k.ID
		quote, anchor = "", nil
	}
	n, err := h.Queries.CountCanvasComments(r.Context(), cv.ID)
	if err != nil {
		h.unavailable(w, r, "count canvas comments", err)
		return
	}
	if n >= MaxCanvasComments {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeCommentsFull,
			Detail: "A canvas has up to 1,000 comments; delete resolved ones first."})
		return
	}
	if !h.commentRules(w, r, c, role, p.User, cv.ID, body) {
		return
	}
	k, err := h.Queries.CreateCanvasComment(r.Context(), store.CreateCanvasCommentParams{
		CanvasID: cv.ID, ParentID: parent, AuthorID: p.User.ID, Body: body, Quote: quote, Anchor: anchor,
	})
	if err != nil {
		h.unavailable(w, r, "create canvas comment", err)
		return
	}
	h.canvasCommentsChanged(r, c, cv.ID)
	httpx.WriteJSON(w, http.StatusCreated, canvasCommentAPI(k, p.User.DisplayName, "", c, role, p.User.ID))
}

// canvasComment loads a comment and its canvas for the user.
func (h *Handlers) canvasComment(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.CanvasComment, store.Channel, access, bool) {
	k, err := h.Queries.GetCanvasComment(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such comment."})
		return k, store.Channel{}, access{}, false
	}
	if err != nil {
		h.unavailable(w, r, "get canvas comment", err)
		return k, store.Channel{}, access{}, false
	}
	_, _, c, role, ok := h.canvas(w, r, uuid(k.CanvasID), user)
	if !ok || !serverReadable(w, r, c) {
		return k, c, role, false
	}
	return k, c, role, true
}

// UpdateCanvasComment implements api.ServerInterface.
func (h *Handlers) UpdateCanvasComment(w http.ResponseWriter, r *http.Request, commentID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	k, c, role, ok := h.canvasComment(w, r, commentID, p.User)
	if !ok {
		return
	}
	var in api.UpdateCanvasCommentJSONBody
	if !decodeLimit(w, r, &in, 64<<10) {
		return
	}
	if in.Body == nil && in.Resolved == nil {
		badRequest(w, r, "Change the body or whether it is resolved.")
		return
	}
	if in.Body != nil {
		if !canvasCommentAPI(k, "", "", c, role, p.User.ID).CanEdit {
			forbidden(w, r, httpx.CodeForbidden, "Only its author edits a comment.")
			return
		}
		body, ok := cleanCommentBody(w, r, *in.Body)
		if !ok || !h.commentRules(w, r, c, role, p.User, k.CanvasID, body) {
			return
		}
		if err := h.Queries.EditCanvasComment(r.Context(), store.EditCanvasCommentParams{ID: k.ID, Body: body}); err != nil {
			h.unavailable(w, r, "edit canvas comment", err)
			return
		}
	}
	if in.Resolved != nil {
		if !canPost(c, role) {
			forbidden(w, r, httpx.CodeForbidden, "Only people who can post here resolve comments.")
			return
		}
		if k.ParentID.Valid {
			badRequest(w, r, "Resolve the thread's first comment.")
			return
		}
		var by pgtype.UUID
		if *in.Resolved {
			by = p.User.ID
		}
		if err := h.Queries.ResolveCanvasComment(r.Context(), store.ResolveCanvasCommentParams{ID: k.ID, UserID: by}); err != nil {
			h.unavailable(w, r, "resolve canvas comment", err)
			return
		}
	}
	k, err := h.Queries.GetCanvasComment(r.Context(), k.ID)
	if err != nil {
		h.unavailable(w, r, "get canvas comment", err)
		return
	}
	h.canvasCommentsChanged(r, c, k.CanvasID)
	resolver := ""
	if k.ResolvedBy == p.User.ID {
		resolver = p.User.DisplayName
	}
	author := ""
	if k.AuthorID == p.User.ID {
		author = p.User.DisplayName
	}
	httpx.WriteJSON(w, http.StatusOK, canvasCommentAPI(k, author, resolver, c, role, p.User.ID))
}

// DeleteCanvasComment implements api.ServerInterface.
func (h *Handlers) DeleteCanvasComment(w http.ResponseWriter, r *http.Request, commentID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	k, c, role, ok := h.canvasComment(w, r, commentID, p.User)
	if !ok {
		return
	}
	if !canvasCommentAPI(k, "", "", c, role, p.User.ID).CanDelete {
		forbidden(w, r, httpx.CodeForbidden, "Only its author and the channel's managers delete a comment.")
		return
	}
	if err := h.Queries.DeleteCanvasComment(r.Context(), k.ID); err != nil {
		h.unavailable(w, r, "delete canvas comment", err)
		return
	}
	h.canvasCommentsChanged(r, c, k.CanvasID)
	w.WriteHeader(http.StatusNoContent)
}
