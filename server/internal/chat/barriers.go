// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/policy"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Information barriers (ADR 0059): instance administrators separate two
// directory groups; their people may not share a conversation or a private
// channel. Groups come from the directory for the whole instance, so
// barriers are the instance's, not a workspace's. The checks live in policy
// (Entry for channels, BarredAmong for conversations).

const (
	CodeInfoBarrier   = "information_barrier"
	CodeBarrierExists = "barrier_exists"
	CodeBarrierLimit  = "barrier_limit"

	MaxInfoBarriers = 100
)

const barrierDetail = "An information barrier separates you from someone here."

func barrierAPI(b store.InfoBarrier) api.InfoBarrier {
	return api.InfoBarrier{Id: uuid(b.ID), GroupA: b.GroupA, GroupB: b.GroupB, CreatedAt: b.CreatedAt}
}

// barredConversation answers 403 when a barrier separates any two people
// of a conversation (opening it, or opening it again).
func (h *Handlers) barredConversation(w http.ResponseWriter, r *http.Request, people []pgtype.UUID) bool {
	barred, err := policy.BarredAmong(r.Context(), h.Queries, people)
	if err != nil {
		h.unavailable(w, r, "information barriers", err)
		return true
	}
	if barred {
		forbidden(w, r, CodeInfoBarrier, "An information barrier separates people in this conversation.")
	}
	return barred
}

// ListInfoBarriers implements api.ServerInterface.
func (h *Handlers) ListInfoBarriers(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminView, auth.AdminSecurity) {
		return
	}
	rows, err := h.Queries.ListInfoBarriers(r.Context())
	if err != nil {
		h.unavailable(w, r, "list information barriers", err)
		return
	}
	out := make([]api.InfoBarrier, len(rows))
	for i, b := range rows {
		out[i] = barrierAPI(b)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.InfoBarrier{"barriers": out})
}

// CreateInfoBarrier implements api.ServerInterface.
func (h *Handlers) CreateInfoBarrier(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminSecurity) {
		return
	}
	var in api.InfoBarrierInput
	if !decode(w, r, &in) {
		return
	}
	a, b := strings.ToLower(strings.TrimSpace(in.GroupA)), strings.ToLower(strings.TrimSpace(in.GroupB))
	switch {
	case a == "" || b == "" || utf8.RuneCountInString(a) > 256 || utf8.RuneCountInString(b) > 256:
		badRequest(w, r, "A group's name has 1 to 256 characters.")
		return
	case a == b:
		badRequest(w, r, "A barrier separates two different groups.")
		return
	case b < a:
		a, b = b, a
	}
	n, err := h.Queries.CountInfoBarriers(r.Context())
	if err != nil {
		h.unavailable(w, r, "count information barriers", err)
		return
	}
	if n >= MaxInfoBarriers {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeBarrierLimit,
			Detail: "An instance has up to 100 information barriers."})
		return
	}
	barrier, err := h.Queries.CreateInfoBarrier(r.Context(), store.CreateInfoBarrierParams{GroupA: a, GroupB: b, CreatedBy: p.User.ID})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeBarrierExists,
			Detail: "These groups are separated already."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "create information barrier", err)
		return
	}
	// What the two sides share already stays: the administrator sees it.
	shared, err := h.Queries.BarredChannels(r.Context(), store.BarredChannelsParams{GroupA: a, GroupB: b})
	if err != nil {
		h.unavailable(w, r, "channels across the barrier", err)
		return
	}
	h.Audit.Record(r.Context(), audit.Event{Actor: p.User.ID, Action: audit.InfoBarrierChanged, IP: p.IP,
		TargetType: "info_barrier", TargetID: uuid(barrier.ID).String(),
		Detail: map[string]any{"change": "created", "group_a": a, "group_b": b, "shared_channels": len(shared)}})
	out := barrierAPI(barrier)
	ids := make([]openapi_types.UUID, len(shared))
	for i, id := range shared {
		ids[i] = uuid(id)
	}
	out.SharedChannels = &ids
	httpx.WriteJSON(w, http.StatusCreated, out)
}

// DeleteInfoBarrier implements api.ServerInterface.
func (h *Handlers) DeleteInfoBarrier(w http.ResponseWriter, r *http.Request, barrierID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminSecurity) {
		return
	}
	barrier, err := h.Queries.DeleteInfoBarrier(r.Context(), pgUUID(barrierID))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such barrier."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "delete information barrier", err)
		return
	}
	h.Audit.Record(r.Context(), audit.Event{Actor: p.User.ID, Action: audit.InfoBarrierChanged, IP: p.IP,
		TargetType: "info_barrier", TargetID: uuid(barrier.ID).String(),
		Detail: map[string]any{"change": "deleted", "group_a": barrier.GroupA, "group_b": barrier.GroupB}})
	w.WriteHeader(http.StatusNoContent)
}
