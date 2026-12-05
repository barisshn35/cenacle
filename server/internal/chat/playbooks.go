// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// CodeRunFinished answers changes to a finished run.
const CodeRunFinished = "run_finished"

// runItem is a checklist item of a run with its state.
type runItem struct {
	Title       string     `json:"title"`
	Description string     `json:"description"`
	DoneAt      *time.Time `json:"done_at"`
	DoneBy      *string    `json:"done_by"`
	Skipped     bool       `json:"skipped"`
	AssigneeID  *string    `json:"assignee_id"`
	DueAt       *time.Time `json:"due_at"`
	// DueTold: the assignee was told the item is past due (ADR 0072).
	DueTold bool `json:"due_told,omitempty"`
}

// runPlan is what a run copied from its playbook for its retrospective.
type runPlan struct {
	Retro         bool                 `json:"retro"`
	RetroTemplate string               `json:"retro_template"`
	Metrics       []api.PlaybookMetric `json:"metrics"`
}

type runChecklist struct {
	Title string    `json:"title"`
	Items []runItem `json:"items"`
}

// cleanChecklists checks a playbook's checklists as sent.
func cleanChecklists(in []api.PlaybookChecklist) ([]api.PlaybookChecklist, string) {
	if len(in) == 0 || len(in) > 20 {
		return nil, "A playbook has 1 to 20 checklists."
	}
	out := make([]api.PlaybookChecklist, len(in))
	for i, c := range in {
		c.Title = strings.TrimSpace(c.Title)
		if c.Title == "" || utf8.RuneCountInString(c.Title) > 120 {
			return nil, "A checklist's title has 1 to 120 characters."
		}
		if len(c.Items) == 0 || len(c.Items) > 50 {
			return nil, "A checklist has 1 to 50 items."
		}
		for j, it := range c.Items {
			it.Title = strings.TrimSpace(it.Title)
			if it.Title == "" || utf8.RuneCountInString(it.Title) > 200 {
				return nil, "An item's title has 1 to 200 characters."
			}
			if it.DueAfterMinutes != nil && (*it.DueAfterMinutes < 1 || *it.DueAfterMinutes > 43200) {
				return nil, "An item is due 1 minute to 30 days after the run starts."
			}
			if it.Description != nil {
				d := strings.TrimSpace(*it.Description)
				if utf8.RuneCountInString(d) > 1000 {
					return nil, "An item's description is longer than 1000 characters."
				}
				it.Description = &d
			}
			c.Items[j] = it
		}
		out[i] = c
	}
	return out, ""
}

func playbookAPI(p store.Playbook, active int32) api.Playbook {
	out := api.Playbook{Id: uuid(p.ID), Name: p.Name, Description: p.Description, UpdatedAt: p.UpdatedAt,
		RunsActive: int(active), Checklists: []api.PlaybookChecklist{}}
	_ = json.Unmarshal(p.Checklists, &out.Checklists)
	settings := api.PlaybookSettings{}
	if json.Unmarshal(p.Settings, &settings) == nil {
		out.Settings = &settings
	}
	return out
}

func runAPI(r store.PlaybookRun, owner string) api.Run {
	out := api.Run{Id: uuid(r.ID), ChannelId: uuid(r.ChannelID), Name: r.Name, Status: api.RunStatus(r.Status),
		CreatedAt: r.CreatedAt, FinishedAt: timePtr(r.FinishedAt), Summary: &r.Summary, SummaryAt: timePtr(r.SummaryAt),
		BroadcastChannelId: uuidPtr(r.BroadcastChannelID), NextUpdateAt: timePtr(r.NextUpdateAt)}
	every := int(r.UpdateEveryMinutes)
	out.UpdateEveryMinutes = &every
	var plan runPlan
	_ = json.Unmarshal(r.Plan, &plan)
	out.HasRetro = &plan.Retro
	if plan.Retro {
		out.Retro, out.RetroAt = &r.Retro, timePtr(r.RetroAt)
		if !r.RetroAt.Valid {
			out.RetroTemplate = &plan.RetroTemplate
		}
		values := map[string]float64{}
		_ = json.Unmarshal(r.Metrics, &values)
		metrics := make([]api.RunMetric, len(plan.Metrics))
		for i, m := range plan.Metrics {
			metrics[i] = api.RunMetric{Id: m.Id, Name: m.Name, Kind: api.RunMetricKind(m.Kind), Target: m.Target}
			if v, ok := values[m.Id]; ok {
				metrics[i].Value = &v
			}
		}
		out.Metrics = &metrics
	}
	if r.PlaybookID.Valid {
		out.PlaybookId = ptr(uuid(r.PlaybookID))
	}
	if r.OwnerID.Valid {
		out.Owner = &api.Author{Id: uuid(r.OwnerID), DisplayName: owner}
	}
	var lists []runChecklist
	_ = json.Unmarshal(r.Checklists, &lists)
	raw, _ := json.Marshal(lists)
	_ = json.Unmarshal(raw, &out.Checklists)
	if out.Checklists == nil {
		out.Checklists = []api.RunChecklist{}
	}
	return out
}

// ListPlaybooks implements api.ServerInterface.
func (h *Handlers) ListPlaybooks(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	if _, ok := h.workspaceRole(w, r, workspaceID, p.User); !ok {
		return
	}
	rows, err := h.Queries.ListPlaybooks(r.Context(), pgUUID(workspaceID))
	if err != nil {
		h.unavailable(w, r, "list playbooks", err)
		return
	}
	out := make([]api.Playbook, len(rows))
	for i, row := range rows {
		out[i] = playbookAPI(store.Playbook{ID: row.ID, WorkspaceID: row.WorkspaceID, Name: row.Name,
			Description: row.Description, Checklists: row.Checklists, UpdatedAt: row.UpdatedAt}, row.RunsActive)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.Playbook{"playbooks": out})
}

// playbookInput checks a playbook as sent: its checklists, the people its
// items go to and its settings (ADR 0072).
func (h *Handlers) playbookInput(ctx context.Context, ws pgtype.UUID, in api.PlaybookInput) (name, description string, checklists, settings []byte, problem string, err error) {
	name = strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 120 {
		return "", "", nil, nil, "A playbook's name has 1 to 120 characters.", nil
	}
	if in.Description != nil {
		description = strings.TrimSpace(*in.Description)
	}
	if utf8.RuneCountInString(description) > 4000 {
		return "", "", nil, nil, "The description is longer than 4000 characters.", nil
	}
	lists, problem := cleanChecklists(in.Checklists)
	if problem != "" {
		return "", "", nil, nil, problem, nil
	}
	member := func(id openapi_types.UUID) (bool, error) {
		role, err := h.Queries.GetWorkspaceRole(ctx, store.GetWorkspaceRoleParams{WorkspaceID: ws, UserID: pgUUID(id)})
		return role != "", err
	}
	for _, l := range lists {
		for _, it := range l.Items {
			if it.AssigneeId == nil {
				continue
			}
			if ok, err := member(*it.AssigneeId); err != nil || !ok {
				return "", "", nil, nil, "An item goes to someone who is not in the workspace.", err
			}
		}
	}
	set, problem, err := h.cleanPlaybookSettings(ctx, ws, in.Settings, member)
	if problem != "" || err != nil {
		return "", "", nil, nil, problem, err
	}
	checklists, _ = json.Marshal(lists)
	settings, _ = json.Marshal(set)
	return name, description, checklists, settings, "", nil
}

// CreatePlaybook implements api.ServerInterface.
func (h *Handlers) CreatePlaybook(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.PlaybookInput
	if !decode(w, r, &in) || !h.requireWorkspaceAdmin(w, r, workspaceID, p.User, "Only the workspace's owners and admins write playbooks.") {
		return
	}
	name, description, lists, settings, problem, err := h.playbookInput(r.Context(), pgUUID(workspaceID), in)
	if err != nil {
		h.unavailable(w, r, "check playbook", err)
		return
	}
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	pb, err := h.Queries.CreatePlaybook(r.Context(), store.CreatePlaybookParams{
		WorkspaceID: pgUUID(workspaceID), Name: name, Description: description, Checklists: lists, CreatedBy: p.User.ID,
		Settings: settings,
	})
	if err != nil {
		h.unavailable(w, r, "create playbook", err)
		return
	}
	h.record(r, pb.WorkspaceID, audit.PlaybookChanged, "playbook", uuid(pb.ID).String(), map[string]any{"name": name, "change": "created"})
	httpx.WriteJSON(w, http.StatusCreated, playbookAPI(pb, 0))
}

// adminPlaybook loads a playbook of a workspace the user administers.
func (h *Handlers) adminPlaybook(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.Playbook, bool) {
	pb, err := h.Queries.GetPlaybook(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such playbook."})
		return pb, false
	}
	if err != nil {
		h.unavailable(w, r, "get playbook", err)
		return pb, false
	}
	return pb, h.requireWorkspaceAdmin(w, r, uuid(pb.WorkspaceID), user, "Only the workspace's owners and admins change playbooks.")
}

// UpdatePlaybook implements api.ServerInterface.
func (h *Handlers) UpdatePlaybook(w http.ResponseWriter, r *http.Request, playbookID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.PlaybookInput
	if !decode(w, r, &in) {
		return
	}
	pb, ok := h.adminPlaybook(w, r, playbookID, p.User)
	if !ok {
		return
	}
	name, description, lists, settings, problem, err := h.playbookInput(r.Context(), pb.WorkspaceID, in)
	if err != nil {
		h.unavailable(w, r, "check playbook", err)
		return
	}
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	pb, err = h.Queries.UpdatePlaybook(r.Context(), store.UpdatePlaybookParams{ID: pb.ID, Name: name, Description: description, Checklists: lists, Settings: settings})
	if err != nil {
		h.unavailable(w, r, "update playbook", err)
		return
	}
	active, err := h.Queries.CountActiveRuns(r.Context(), pb.ID)
	if err != nil {
		h.unavailable(w, r, "count runs", err)
		return
	}
	h.record(r, pb.WorkspaceID, audit.PlaybookChanged, "playbook", uuid(pb.ID).String(), map[string]any{"name": name, "change": "updated"})
	httpx.WriteJSON(w, http.StatusOK, playbookAPI(pb, active))
}

// ArchivePlaybook implements api.ServerInterface.
func (h *Handlers) ArchivePlaybook(w http.ResponseWriter, r *http.Request, playbookID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	pb, ok := h.adminPlaybook(w, r, playbookID, p.User)
	if !ok {
		return
	}
	if _, err := h.Queries.ArchivePlaybook(r.Context(), pb.ID); err != nil {
		h.unavailable(w, r, "archive playbook", err)
		return
	}
	h.record(r, pb.WorkspaceID, audit.PlaybookChanged, "playbook", uuid(pb.ID).String(), map[string]any{"name": pb.Name, "change": "archived"})
	w.WriteHeader(http.StatusNoContent)
}

// RunEvent is the data of run.updated.
type RunEvent struct {
	ChannelID string  `json:"channel_id"`
	Run       api.Run `json:"run"`
}

func (h *Handlers) ownerName(r *http.Request, run store.PlaybookRun) string {
	if !run.OwnerID.Valid {
		return ""
	}
	u, err := h.Queries.GetUser(r.Context(), run.OwnerID)
	if err != nil {
		return ""
	}
	return u.DisplayName
}

// runsWithOwners answers runs with their owners' names.
func (h *Handlers) runsWithOwners(w http.ResponseWriter, r *http.Request, runs []store.PlaybookRun) {
	owners := []pgtype.UUID{}
	for _, run := range runs {
		if run.OwnerID.Valid {
			owners = append(owners, run.OwnerID)
		}
	}
	people, err := h.Queries.GetUsersByIDs(r.Context(), owners)
	if err != nil {
		h.unavailable(w, r, "load owners", err)
		return
	}
	names := map[pgtype.UUID]string{}
	for _, u := range people {
		names[u.ID] = u.DisplayName
	}
	out := make([]api.Run, len(runs))
	for i, run := range runs {
		out[i] = runAPI(run, names[run.OwnerID])
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.Run{"runs": out})
}

// ListChannelRuns implements api.ServerInterface.
func (h *Handlers) ListChannelRuns(w http.ResponseWriter, r *http.Request, channelID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	c, _, ok := h.memberChannel(w, r, channelID, p.User)
	if !ok {
		return
	}
	runs, err := h.Queries.ListChannelRuns(r.Context(), c.ID)
	if err != nil {
		h.unavailable(w, r, "list runs", err)
		return
	}
	h.runsWithOwners(w, r, runs)
}

// ListWorkspaceRuns implements api.ServerInterface: the runs in progress in
// the channels the person is in.
func (h *Handlers) ListWorkspaceRuns(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	if _, ok := h.workspaceRole(w, r, workspaceID, p.User); !ok {
		return
	}
	runs, err := h.Queries.ListWorkspaceActiveRuns(r.Context(), store.ListWorkspaceActiveRunsParams{
		WorkspaceID: pgUUID(workspaceID), UserID: p.User.ID,
	})
	if err != nil {
		h.unavailable(w, r, "list runs", err)
		return
	}
	h.runsWithOwners(w, r, runs)
}

// memberRun loads a run in a channel the user belongs to.
func (h *Handlers) memberRun(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.PlaybookRun, store.Channel, access, bool) {
	run, err := h.Queries.GetRun(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such run."})
		return run, store.Channel{}, access{}, false
	}
	if err != nil {
		h.unavailable(w, r, "get run", err)
		return run, store.Channel{}, access{}, false
	}
	c, role, ok := h.memberChannel(w, r, uuid(run.ChannelID), user)
	return run, c, role, ok
}

// UpdateRunItem implements api.ServerInterface.
func (h *Handlers) UpdateRunItem(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.UpdateRunItemJSONBody
	if !decode(w, r, &in) {
		return
	}
	run, c, role, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	if !canPost(c, role) {
		forbidden(w, r, httpx.CodeForbidden, "You cannot post in this run's channel.")
		return
	}
	if run.Status != "active" {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRunFinished, Detail: "The run is finished."})
		return
	}
	var lists []runChecklist
	_ = json.Unmarshal(run.Checklists, &lists)
	if in.Checklist < 0 || in.Checklist >= len(lists) || in.Item < 0 || in.Item >= len(lists[in.Checklist].Items) {
		badRequest(w, r, "No such item.")
		return
	}
	item := &lists[in.Checklist].Items[in.Item]
	// What changed, for the run's timeline (ADR 0072).
	type change struct{ kind, text string }
	var changes []change
	if in.Done != nil {
		if *in.Done && item.DoneAt == nil {
			now, by := time.Now().UTC(), uuid(p.User.ID).String()
			item.DoneAt, item.DoneBy, item.Skipped = &now, &by, false
			changes = append(changes, change{"item_done", item.Title})
		} else if !*in.Done && item.DoneAt != nil {
			item.DoneAt, item.DoneBy = nil, nil
			changes = append(changes, change{"item_undone", item.Title})
		}
	}
	if in.Skipped != nil && *in.Skipped != item.Skipped {
		item.Skipped = *in.Skipped
		if item.Skipped {
			item.DoneAt, item.DoneBy = nil, nil
			changes = append(changes, change{"item_skipped", item.Title})
		}
	}
	if in.AssigneeId != nil {
		u, err := h.Queries.GetUser(r.Context(), pgUUID(*in.AssigneeId))
		if err != nil && !isNoRows(err) {
			h.unavailable(w, r, "get user", err)
			return
		}
		// Only people of the run's channel: they are told about the item.
		member := ""
		if err == nil && !u.IsBot {
			if member, err = h.Queries.GetMemberRole(r.Context(), store.GetMemberRoleParams{ChannelID: c.ID, UserID: u.ID}); err != nil && !isNoRows(err) {
				h.unavailable(w, r, "get membership", err)
				return
			}
		}
		if member == "" {
			badRequest(w, r, "An item goes to a person in the run's channel.")
			return
		}
		a := in.AssigneeId.String()
		item.AssigneeID, item.DueTold = &a, false
		changes = append(changes, change{"item_assigned", item.Title + " → " + u.DisplayName})
	}
	if in.DueAt != nil {
		due := in.DueAt.UTC()
		item.DueAt, item.DueTold = &due, false
		changes = append(changes, change{"item_due", item.Title})
	} else if in.ClearDue != nil && *in.ClearDue {
		item.DueAt, item.DueTold = nil, false
		changes = append(changes, change{"item_due", item.Title})
	}
	raw, _ := json.Marshal(lists)
	var updated store.PlaybookRun
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if updated, err = q.SetRunChecklists(r.Context(), store.SetRunChecklistsParams{ID: run.ID, Checklists: raw}); err != nil {
			return err
		}
		for _, ch := range changes {
			if err := addRunEvent(r.Context(), q, run.ID, ch.kind, p.User.ID, ch.text); err != nil {
				return err
			}
		}
		return emit(r.Context(), q, events.RunUpdated, RunEvent{ChannelID: uuid(c.ID).String(), Run: runAPI(updated, h.ownerName(r, updated))})
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRunFinished, Detail: "The run is finished."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "update run", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, runAPI(updated, h.ownerName(r, updated)))
}

// FinishRun implements api.ServerInterface.
func (h *Handlers) FinishRun(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	run, c, role, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	if run.OwnerID != p.User.ID && !canManage(c, role) && !role.admin() {
		forbidden(w, r, httpx.CodeForbidden, "Only the run's owner or a channel manager finishes it.")
		return
	}
	// Who finishes a run is its own rule; the notice in their name follows
	// the rest of their posting rules.
	body := fmt.Sprintf("✅ Finished **%s**.", run.Name)
	notice, ok := h.postingAllowed(w, r, c, role, p.User, body, postOptions{anyChannel: true})
	if !ok {
		return
	}
	var finished store.PlaybookRun
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if finished, err = q.FinishRun(r.Context(), run.ID); err != nil {
			return err
		}
		if err := addRunEvent(r.Context(), q, run.ID, "finished", p.User.ID, ""); err != nil {
			return err
		}
		if err := postNotice(r.Context(), q, c, p.User, body, "run-done-"+uuid(run.ID).String(), notice); err != nil {
			return err
		}
		return emit(r.Context(), q, events.RunUpdated, RunEvent{ChannelID: uuid(c.ID).String(), Run: runAPI(finished, h.ownerName(r, finished))})
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRunFinished, Detail: "The run is finished."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "finish run", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, runAPI(finished, h.ownerName(r, finished)))
}
