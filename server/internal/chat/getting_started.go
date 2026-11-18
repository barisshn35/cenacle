// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"net/http"
	"slices"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/policy"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Getting started (G49): the steps of a person's first days, and of an
// instance administrator's. What Cenacle can tell (a picture, a channel
// joined, a message sent, the desktop app, the mail server…) counts by
// itself; the person marks the rest done.

var (
	personSteps = []api.GettingStartedStep{api.GettingStartedStepPicture, api.GettingStartedStepChannel, api.GettingStartedStepMessage, api.GettingStartedStepNotifications, api.GettingStartedStepDesktop}
	// Guests are added to channels; they do not join them.
	guestSteps = []api.GettingStartedStep{api.GettingStartedStepPicture, api.GettingStartedStepMessage, api.GettingStartedStepNotifications, api.GettingStartedStepDesktop}
	adminSteps = []api.GettingStartedStep{api.GettingStartedStepMail, api.GettingStartedStepPeople, api.GettingStartedStepPrivacy, api.GettingStartedStepCalls, api.GettingStartedStepBackups}
)

// gettingStarted works out the steps of a person now.
func (h *Handlers) gettingStarted(ctx context.Context, p auth.Principal) (api.GettingStarted, error) {
	row, err := h.Queries.GettingStarted(ctx, p.User.ID)
	if err != nil {
		return api.GettingStarted{}, err
	}
	known := map[api.GettingStartedStep]bool{
		api.GettingStartedStepPicture: row.Picture, api.GettingStartedStepChannel: row.Channel, api.GettingStartedStepMessage: row.Message,
		// The desktop app notifies by itself; browsers once allowed to.
		api.GettingStartedStepNotifications: row.Push || row.Desktop, api.GettingStartedStepDesktop: row.Desktop,
	}
	steps := personSteps
	if policy.IsGuest(p.User) {
		steps = guestSteps
	}
	item := func(key api.GettingStartedStep) api.GettingStartedItem {
		marked := slices.Contains(row.Marked, string(key))
		return api.GettingStartedItem{Key: key, Done: known[key] || marked, Marked: marked}
	}
	out := api.GettingStarted{Hidden: row.Hidden, Steps: []api.GettingStartedItem{}, AdminSteps: []api.GettingStartedItem{}}
	for _, key := range steps {
		out.Steps = append(out.Steps, item(key))
	}
	if !p.User.IsAdmin {
		return out, nil
	}
	if h.Mail != nil {
		relay, err := h.Mail.Relay(ctx)
		if err != nil {
			return out, err
		}
		known[api.GettingStartedStepMail] = relay != nil
	}
	if known[api.GettingStartedStepPeople], err = h.Queries.PeopleBesides(ctx, p.User.ID); err != nil {
		return out, err
	}
	known[api.GettingStartedStepPrivacy] = h.PrivacyURL != ""
	known[api.GettingStartedStepCalls] = h.Calls != nil
	// Backups happen outside Cenacle: only the administrator can say.
	for _, key := range adminSteps {
		out.AdminSteps = append(out.AdminSteps, item(key))
	}
	return out, nil
}

// GetGettingStarted implements api.ServerInterface.
func (h *Handlers) GetGettingStarted(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	out, err := h.gettingStarted(r.Context(), p)
	if err != nil {
		h.unavailable(w, r, "getting started", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

// SetGettingStarted implements api.ServerInterface.
func (h *Handlers) SetGettingStarted(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	var in api.GettingStartedInput
	if !decode(w, r, &in) {
		return
	}
	valid := func(k *api.GettingStartedStep) bool {
		return k == nil || slices.Contains(personSteps, *k) || slices.Contains(adminSteps, *k)
	}
	if !valid(in.Mark) || !valid(in.Unmark) {
		badRequest(w, r, "Unknown step.")
		return
	}
	row, err := h.Queries.GettingStarted(r.Context(), p.User.ID)
	if err != nil {
		h.unavailable(w, r, "getting started", err)
		return
	}
	marked, hidden := row.Marked, row.Hidden
	if in.Mark != nil && !slices.Contains(marked, string(*in.Mark)) {
		marked = append(marked, string(*in.Mark))
	}
	if in.Unmark != nil {
		marked = slices.DeleteFunc(marked, func(k string) bool { return k == string(*in.Unmark) })
	}
	if in.Hidden != nil {
		hidden = *in.Hidden
	}
	if err := h.Queries.SetGettingStarted(r.Context(), store.SetGettingStartedParams{
		UserID: p.User.ID, Marked: marked, Hidden: hidden,
	}); err != nil {
		h.unavailable(w, r, "set getting started", err)
		return
	}
	out, err := h.gettingStarted(r.Context(), p)
	if err != nil {
		h.unavailable(w, r, "getting started", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}
