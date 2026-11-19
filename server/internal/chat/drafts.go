// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"net/http"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Drafts kept on the server (G30, ADR 0063): what a person has typed and not
// sent follows them from device to device. Encrypted channels' drafts never
// leave the device; the installation may keep every draft on devices only.

const (
	// MaxDrafts a person keeps on the server; beyond it drafts stay on the device.
	MaxDrafts = 500
	// CodeDraftsOff: the installation keeps drafts on devices only.
	CodeDraftsOff = "drafts_off"
	// CodeTooManyDrafts: the person keeps as many drafts as allowed.
	CodeTooManyDrafts = "too_many_drafts"
)

// ListDrafts implements api.ServerInterface.
func (h *Handlers) ListDrafts(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	on, err := h.Queries.GetSyncedDraftsEnabled(r.Context())
	if err != nil {
		h.unavailable(w, r, "drafts policy", err)
		return
	}
	out := struct {
		Enabled bool        `json:"enabled"`
		Drafts  []api.Draft `json:"drafts"`
	}{Enabled: on, Drafts: []api.Draft{}}
	if !on {
		httpx.WriteJSON(w, http.StatusOK, out)
		return
	}
	rows, err := h.Queries.ListDrafts(r.Context(), p.User.ID)
	if err != nil {
		h.unavailable(w, r, "list drafts", err)
		return
	}
	for _, d := range rows {
		out.Drafts = append(out.Drafts, api.Draft{
			ChannelId: uuid(d.ChannelID), RootId: uuidPtr(d.RootID), WorkspaceId: uuid(d.WorkspaceID),
			Body: d.Body, UpdatedAt: d.UpdatedAt,
		})
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

// SetDraft implements api.ServerInterface.
func (h *Handlers) SetDraft(w http.ResponseWriter, r *http.Request, channelID openapi_types.UUID, params api.SetDraftParams) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	var in api.DraftInput
	if !decode(w, r, &in) {
		return
	}
	if in.Body == "" || utf8.RuneCountInString(in.Body) > MaxBodyLength {
		badRequest(w, r, "A draft has 1 to 4000 characters.")
		return
	}
	on, err := h.Queries.GetSyncedDraftsEnabled(r.Context())
	if err != nil {
		h.unavailable(w, r, "drafts policy", err)
		return
	}
	if !on {
		forbidden(w, r, CodeDraftsOff, "Drafts are kept on devices only here.")
		return
	}
	c, _, ok := h.memberChannel(w, r, channelID, p.User)
	if !ok {
		return
	}
	if c.Encrypted {
		forbidden(w, r, CodeEncrypted, "Drafts of encrypted channels stay on the device.")
		return
	}
	if c.ArchivedAt.Valid {
		forbidden(w, r, CodeChannelArchived, "The channel is archived.")
		return
	}
	if params.RootId != nil {
		root, err := h.Queries.GetMessage(r.Context(), store.GetMessageParams{ID: pgUUID(*params.RootId), ChannelID: c.ID})
		if isNoRows(err) || (err == nil && (root.DeletedAt.Valid || root.RootID.Valid)) {
			httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such thread in the channel."})
			return
		}
		if err != nil {
			h.unavailable(w, r, "draft thread", err)
			return
		}
	}
	draft := store.SetDraftParams{UserID: p.User.ID, ChannelID: c.ID, RootID: optUUID((*[16]byte)(params.RootId)), Body: in.Body}
	n, err := h.Queries.CountDrafts(r.Context(), p.User.ID)
	if err != nil {
		h.unavailable(w, r, "count drafts", err)
		return
	}
	if n >= MaxDrafts {
		// Replacing one is always possible; a new one only below the limit.
		if gone, err := h.Queries.DeleteDraft(r.Context(), store.DeleteDraftParams{UserID: p.User.ID, ChannelID: c.ID, RootID: draft.RootID}); err != nil || gone == 0 {
			if err != nil {
				h.unavailable(w, r, "replace draft", err)
				return
			}
			httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeTooManyDrafts,
				Detail: "You keep as many drafts as allowed; this one stays on this device."})
			return
		}
	}
	at, err := h.Queries.SetDraft(r.Context(), draft)
	if err != nil {
		h.unavailable(w, r, "set draft", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, api.Draft{
		ChannelId: channelID, RootId: params.RootId, WorkspaceId: uuid(c.WorkspaceID), Body: in.Body, UpdatedAt: at,
	})
}

// DeleteDraft implements api.ServerInterface. Deleting what is not there is
// not an error: the draft may have been sent from another device.
func (h *Handlers) DeleteDraft(w http.ResponseWriter, r *http.Request, channelID openapi_types.UUID, params api.DeleteDraftParams) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	if _, err := h.Queries.DeleteDraft(r.Context(), store.DeleteDraftParams{
		UserID: p.User.ID, ChannelID: pgUUID(channelID), RootID: optUUID((*[16]byte)(params.RootId)),
	}); err != nil {
		h.unavailable(w, r, "delete draft", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// GetSyncedDraftsPolicy implements api.ServerInterface.
func (h *Handlers) GetSyncedDraftsPolicy(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminView, auth.AdminSecurity) {
		return
	}
	on, err := h.Queries.GetSyncedDraftsEnabled(r.Context())
	if err != nil {
		h.unavailable(w, r, "drafts policy", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, api.SyncedDraftsPolicy{Enabled: on})
}

// SetSyncedDraftsPolicy implements api.ServerInterface. Turning it off deletes
// every draft kept on the server; devices keep their own.
func (h *Handlers) SetSyncedDraftsPolicy(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminSecurity) {
		return
	}
	var in api.SyncedDraftsPolicy
	if !decode(w, r, &in) {
		return
	}
	var deleted int64
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		if err := q.SetSyncedDraftsEnabled(r.Context(), in.Enabled); err != nil {
			return err
		}
		if in.Enabled {
			return nil
		}
		var err error
		deleted, err = q.DeleteAllDrafts(r.Context())
		return err
	})
	if err != nil {
		h.unavailable(w, r, "set drafts policy", err)
		return
	}
	h.record(r, pgtype.UUID{}, audit.SyncedDraftsChanged, "instance", "synced_drafts", map[string]any{"enabled": in.Enabled, "deleted": deleted})
	httpx.WriteJSON(w, http.StatusOK, in)
}
