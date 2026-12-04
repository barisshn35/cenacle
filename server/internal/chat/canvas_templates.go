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
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Canvas templates of a workspace (ADR 0069).
const (
	MaxCanvasTemplates = 100
	// CodeTemplatesFull: the workspace has MaxCanvasTemplates templates.
	CodeTemplatesFull = "templates_full"
)

func canvasTemplateAPI(k store.CanvasTemplate, author, role string, user pgtype.UUID) api.CanvasTemplate {
	out := api.CanvasTemplate{
		Id: uuid(k.ID), WorkspaceId: uuid(k.WorkspaceID), Name: k.Name, Description: k.Description, Body: k.Body,
		UpdatedAt: k.UpdatedAt, CanEdit: isWorkspaceAdmin(role) || (k.CreatedBy.Valid && k.CreatedBy == user && role != WorkspaceGuest),
	}
	if k.CreatedBy.Valid {
		out.Author = &api.Author{Id: uuid(k.CreatedBy), DisplayName: author}
	}
	return out
}

// cleanTemplate checks a template's fields, and that no blocking DLP rule
// finds protected text in it: every member of the workspace reads it.
func (h *Handlers) cleanTemplate(w http.ResponseWriter, r *http.Request, ws pgtype.UUID, role string, user pgtype.UUID, in api.CanvasTemplateInput) (api.CanvasTemplateInput, bool) {
	in.Name = strings.TrimSpace(in.Name)
	desc := strings.TrimSpace(deref1(in.Description))
	in.Description = &desc
	switch {
	case in.Name == "" || !utf8.ValidString(in.Name) || utf8.RuneCountInString(in.Name) > 80:
		badRequest(w, r, "A template's name has 1 to 80 characters.")
		return in, false
	case !utf8.ValidString(desc) || utf8.RuneCountInString(desc) > 200:
		badRequest(w, r, "A template's description has up to 200 characters.")
		return in, false
	case !utf8.ValidString(in.Body) || utf8.RuneCountInString(in.Body) > MaxCanvasBody:
		badRequest(w, r, "A template has up to 200,000 characters.")
		return in, false
	}
	block, _, err := dlpScan(r.Context(), h.Queries, ws, role, user, in.Name+"\n"+desc+"\n"+in.Body)
	if err != nil {
		h.unavailable(w, r, "dlp", err)
		return in, false
	}
	if block != nil {
		if err := recordDLP(r.Context(), h.Queries, ws, pgtype.UUID{}, dlpCanvas, pgtype.UUID{}, "blocked", *block); err != nil {
			h.unavailable(w, r, "record dlp incident", err)
			return in, false
		}
		dlpRefusal(*block).write(w, r)
		return in, false
	}
	return in, true
}

// ListCanvasTemplates implements api.ServerInterface.
func (h *Handlers) ListCanvasTemplates(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	role, ok := h.workspaceRole(w, r, workspaceID, p.User)
	if !ok {
		return
	}
	rows, err := h.Queries.ListCanvasTemplates(r.Context(), pgUUID(workspaceID))
	if err != nil {
		h.unavailable(w, r, "list canvas templates", err)
		return
	}
	out := make([]api.CanvasTemplate, len(rows))
	for i, k := range rows {
		out[i] = canvasTemplateAPI(store.CanvasTemplate{
			ID: k.ID, WorkspaceID: k.WorkspaceID, Name: k.Name, Description: k.Description, Body: k.Body,
			CreatedBy: k.CreatedBy, CreatedAt: k.CreatedAt, UpdatedAt: k.UpdatedAt,
		}, k.AuthorName, role, p.User.ID)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.CanvasTemplate{"templates": out})
}

// CreateCanvasTemplate implements api.ServerInterface.
func (h *Handlers) CreateCanvasTemplate(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	role, ok := h.workspaceRole(w, r, workspaceID, p.User)
	if !ok {
		return
	}
	if role == WorkspaceGuest {
		forbidden(w, r, httpx.CodeForbidden, "Guests do not add templates.")
		return
	}
	var in api.CanvasTemplateInput
	if !decodeLimit(w, r, &in, 1<<20) {
		return
	}
	ws := pgUUID(workspaceID)
	if in, ok = h.cleanTemplate(w, r, ws, role, p.User.ID, in); !ok {
		return
	}
	n, err := h.Queries.CountCanvasTemplates(r.Context(), ws)
	if err != nil {
		h.unavailable(w, r, "count canvas templates", err)
		return
	}
	if n >= MaxCanvasTemplates {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeTemplatesFull,
			Detail: "A workspace has up to 100 canvas templates; delete one first."})
		return
	}
	k, err := h.Queries.CreateCanvasTemplate(r.Context(), store.CreateCanvasTemplateParams{
		WorkspaceID: ws, Name: in.Name, Description: *in.Description, Body: in.Body, CreatedBy: p.User.ID,
	})
	if err != nil {
		h.unavailable(w, r, "create canvas template", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, canvasTemplateAPI(k, p.User.DisplayName, role, p.User.ID))
}

// editableTemplate loads a template the user may change.
func (h *Handlers) editableTemplate(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.CanvasTemplate, string, bool) {
	k, err := h.Queries.GetCanvasTemplate(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such template."})
		return k, "", false
	}
	if err != nil {
		h.unavailable(w, r, "get canvas template", err)
		return k, "", false
	}
	role, ok := h.workspaceRole(w, r, uuid(k.WorkspaceID), user)
	if !ok {
		return k, role, false
	}
	if !canvasTemplateAPI(k, "", role, user.ID).CanEdit {
		forbidden(w, r, httpx.CodeForbidden, "Only its author and workspace admins change a template.")
		return k, role, false
	}
	return k, role, true
}

// UpdateCanvasTemplate implements api.ServerInterface.
func (h *Handlers) UpdateCanvasTemplate(w http.ResponseWriter, r *http.Request, templateID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	k, role, ok := h.editableTemplate(w, r, templateID, p.User)
	if !ok {
		return
	}
	var in api.CanvasTemplateInput
	if !decodeLimit(w, r, &in, 1<<20) {
		return
	}
	if in, ok = h.cleanTemplate(w, r, k.WorkspaceID, role, p.User.ID, in); !ok {
		return
	}
	k, err := h.Queries.UpdateCanvasTemplate(r.Context(), store.UpdateCanvasTemplateParams{
		ID: k.ID, Name: in.Name, Description: *in.Description, Body: in.Body,
	})
	if err != nil {
		h.unavailable(w, r, "update canvas template", err)
		return
	}
	author := ""
	if k.CreatedBy == p.User.ID {
		author = p.User.DisplayName
	}
	httpx.WriteJSON(w, http.StatusOK, canvasTemplateAPI(k, author, role, p.User.ID))
}

// DeleteCanvasTemplate implements api.ServerInterface.
func (h *Handlers) DeleteCanvasTemplate(w http.ResponseWriter, r *http.Request, templateID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	k, _, ok := h.editableTemplate(w, r, templateID, p.User)
	if !ok {
		return
	}
	if err := h.Queries.DeleteCanvasTemplate(r.Context(), k.ID); err != nil {
		h.unavailable(w, r, "delete canvas template", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
