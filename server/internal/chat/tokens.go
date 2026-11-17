// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"net/http"
	"slices"
	"strings"
	"time"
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

// Personal access tokens (ADR 0061): people call the API as themselves from
// their own scripts and tools. The checks of what a token reaches are
// auth.RestrictDelegated and auth.RequireAdmin.

// MaxPersonalTokens is how many working tokens one person may have.
const MaxPersonalTokens = 20

// CodePersonalTokensOff: the installation does not allow personal tokens.
const CodePersonalTokensOff = "personal_tokens_off"

func personalTokenAPI(id pgtype.UUID, name string, scopes []string, created, expires time.Time, used pgtype.Timestamptz) api.PersonalToken {
	out := api.PersonalToken{Id: uuid(id), Name: name, CreatedAt: created, ExpiresAt: expires, LastUsedAt: timePtr(used),
		Scopes: make([]api.TokenScope, len(scopes))}
	for i, s := range scopes {
		out.Scopes[i] = api.TokenScope(s)
	}
	return out
}

// tokenPerson: people signed in to Cenacle, not guests, manage their tokens.
func tokenPerson(w http.ResponseWriter, r *http.Request, p auth.Principal) bool {
	if !person(w, r, p) {
		return false
	}
	if policy.IsGuest(p.User) {
		forbidden(w, r, httpx.CodeForbidden, "Guests do not make tokens.")
		return false
	}
	return true
}

// ListPersonalTokens implements api.ServerInterface.
func (h *Handlers) ListPersonalTokens(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !tokenPerson(w, r, p) {
		return
	}
	allowed, err := h.Queries.GetPersonalTokensEnabled(r.Context())
	if err != nil {
		h.unavailable(w, r, "personal tokens policy", err)
		return
	}
	rows, err := h.Queries.ListPersonalTokens(r.Context(), p.User.ID)
	if err != nil {
		h.unavailable(w, r, "personal tokens", err)
		return
	}
	out := make([]api.PersonalToken, 0, len(rows))
	for _, t := range rows {
		out = append(out, personalTokenAPI(t.ID, t.Name, t.Scopes, t.CreatedAt, t.ExpiresAt, t.LastUsedAt))
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"allowed": allowed, "tokens": out})
}

// CreatePersonalToken implements api.ServerInterface.
func (h *Handlers) CreatePersonalToken(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !tokenPerson(w, r, p) {
		return
	}
	var in struct {
		Name   string   `json:"name"`
		Scopes []string `json:"scopes"`
		Days   int      `json:"days"`
	}
	if !decode(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	scopes := []string{auth.ScopeRead}
	for _, s := range in.Scopes {
		switch s {
		case auth.ScopeRead:
		case auth.ScopeWrite:
			if !slices.Contains(scopes, s) {
				scopes = append(scopes, s)
			}
		default:
			badRequest(w, r, "Scopes are read and write.")
			return
		}
	}
	if name == "" || utf8.RuneCountInString(name) > 80 || !slices.Contains([]int{7, 30, 90, 365}, in.Days) {
		badRequest(w, r, "A token has a name of 1 to 80 characters and lasts 7, 30, 90 or 365 days.")
		return
	}
	allowed, err := h.Queries.GetPersonalTokensEnabled(r.Context())
	if err != nil {
		h.unavailable(w, r, "personal tokens policy", err)
		return
	}
	if !allowed {
		forbidden(w, r, CodePersonalTokensOff, "This server does not allow personal access tokens.")
		return
	}
	if n, err := h.Queries.CountPersonalTokens(r.Context(), p.User.ID); err != nil {
		h.unavailable(w, r, "count personal tokens", err)
		return
	} else if n >= MaxPersonalTokens {
		badRequest(w, r, "At most 20 personal tokens; revoke one first.")
		return
	}
	token, hash := auth.NewPersonalToken()
	t, err := h.Queries.CreatePersonalToken(r.Context(), store.CreatePersonalTokenParams{
		UserID: p.User.ID, Name: name, TokenHash: hash, Scopes: scopes,
		ExpiresAt: time.Now().Add(time.Duration(in.Days) * 24 * time.Hour),
	})
	if err != nil {
		h.unavailable(w, r, "create personal token", err)
		return
	}
	h.record(r, pgtype.UUID{}, audit.PersonalTokenCreated, "personal_token", uuid(t.ID).String(),
		map[string]any{"name": name, "scopes": scopes, "days": in.Days})
	out := personalTokenAPI(t.ID, t.Name, t.Scopes, t.CreatedAt, t.ExpiresAt, t.LastUsedAt)
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"id": out.Id, "name": out.Name, "scopes": out.Scopes, "created_at": out.CreatedAt,
		"expires_at": out.ExpiresAt, "last_used_at": out.LastUsedAt, "token": token,
	})
}

// RevokePersonalToken implements api.ServerInterface.
func (h *Handlers) RevokePersonalToken(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	name, err := h.Queries.RevokePersonalToken(r.Context(), store.RevokePersonalTokenParams{ID: pgUUID(id), UserID: p.User.ID})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such token."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "revoke personal token", err)
		return
	}
	h.record(r, pgtype.UUID{}, audit.PersonalTokenRevoked, "personal_token", id.String(), map[string]any{"name": name})
	w.WriteHeader(http.StatusNoContent)
}

// GetPersonalTokensPolicy implements api.ServerInterface.
func (h *Handlers) GetPersonalTokensPolicy(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminView, auth.AdminSecurity) {
		return
	}
	on, err := h.Queries.GetPersonalTokensEnabled(r.Context())
	if err != nil {
		h.unavailable(w, r, "personal tokens policy", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, api.PersonalTokensPolicy{Enabled: on})
}

// SetPersonalTokensPolicy implements api.ServerInterface.
func (h *Handlers) SetPersonalTokensPolicy(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminSecurity) {
		return
	}
	var in api.PersonalTokensPolicy
	if !decode(w, r, &in) {
		return
	}
	if err := h.Queries.SetPersonalTokensEnabled(r.Context(), in.Enabled); err != nil {
		h.unavailable(w, r, "set personal tokens policy", err)
		return
	}
	h.record(r, pgtype.UUID{}, audit.PersonalTokensChanged, "instance", "personal_tokens", map[string]any{"enabled": in.Enabled})
	httpx.WriteJSON(w, http.StatusOK, in)
}
