// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strconv"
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
	"github.com/Cenacle-TR/cenacle/server/internal/policy"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Playbook runs with updates, a timeline and a retrospective (ADR 0072).
const (
	maxRunUpdate   = 4000
	maxRetro       = 20000
	maxInvite      = 50
	runRemindBatch = 50
)

var metricIDRE = stepIDRE

// cleanPlaybookSettings checks how a playbook's runs go.
func (h *Handlers) cleanPlaybookSettings(ctx context.Context, ws pgtype.UUID, in *api.PlaybookSettings, member func(openapi_types.UUID) (bool, error)) (api.PlaybookSettings, string, error) {
	out := api.PlaybookSettings{}
	if in == nil {
		return out, "", nil
	}
	ch := api.PlaybookSettingsChannelChoose
	if in.Channel != nil {
		ch = *in.Channel
	}
	if ch != api.PlaybookSettingsChannelChoose && ch != api.PlaybookSettingsChannelPublic && ch != api.PlaybookSettingsChannelPrivate {
		return out, "A run happens in a chosen channel, or a new public or private one.", nil
	}
	out.Channel = &ch
	if in.Invite != nil {
		if len(*in.Invite) > maxInvite {
			return out, "A run channel invites up to 50 people.", nil
		}
		invite := []openapi_types.UUID{}
		for _, id := range *in.Invite {
			ok, err := member(id)
			if err != nil {
				return out, "", err
			}
			if !ok {
				return out, "Someone to invite is not in the workspace.", nil
			}
			if !slices.Contains(invite, id) {
				invite = append(invite, id)
			}
		}
		out.Invite = &invite
	}
	if in.BroadcastChannelId != nil {
		c, err := h.Queries.GetChannel(ctx, pgUUID(*in.BroadcastChannelId))
		if err != nil && !isNoRows(err) {
			return out, "", err
		}
		if err != nil || c.WorkspaceID != ws || isConversation(c) || c.Encrypted || c.ArchivedAt.Valid {
			return out, "The broadcast channel is not a channel of this workspace (nor encrypted or archived).", nil
		}
		out.BroadcastChannelId = in.BroadcastChannelId
	}
	if in.UpdateEveryMinutes != nil && *in.UpdateEveryMinutes != 0 {
		if *in.UpdateEveryMinutes < 15 || *in.UpdateEveryMinutes > 10080 {
			return out, "Status updates are asked for every 15 minutes to 7 days.", nil
		}
		out.UpdateEveryMinutes = in.UpdateEveryMinutes
	}
	retro := in.Retro != nil && *in.Retro
	out.Retro = &retro
	if retro {
		t := strings.TrimSpace(deref1(in.RetroTemplate))
		if utf8.RuneCountInString(t) > maxRetro {
			return out, "A retrospective template has up to 20,000 characters.", nil
		}
		out.RetroTemplate = &t
		metrics := deref(in.Metrics)
		if len(metrics) > 4 {
			return out, "A playbook has up to 4 metrics.", nil
		}
		seen := map[string]bool{}
		clean := []api.PlaybookMetric{}
		for _, m := range metrics {
			m.Name = strings.TrimSpace(m.Name)
			switch {
			case !metricIDRE.MatchString(m.Id) || seen[m.Id]:
				return out, "Each metric has a different id of 1 to 32 lowercase letters, digits or _.", nil
			case m.Name == "" || utf8.RuneCountInString(m.Name) > 80:
				return out, "A metric's name has 1 to 80 characters.", nil
			case m.Kind != api.PlaybookMetricKindNumber && m.Kind != api.PlaybookMetricKindDuration && m.Kind != api.PlaybookMetricKindAmount:
				return out, "A metric is a number, a duration or an amount.", nil
			case m.Target != nil && (math.IsNaN(*m.Target) || math.IsInf(*m.Target, 0)):
				return out, "A metric's target is a number.", nil
			}
			seen[m.Id] = true
			clean = append(clean, m)
		}
		out.Metrics = &clean
	}
	return out, "", nil
}

// addRunEvent records what happened in a run (its timeline).
func addRunEvent(ctx context.Context, q *store.Queries, run pgtype.UUID, kind string, user pgtype.UUID, text string) error {
	return q.AddRunEvent(ctx, store.AddRunEventParams{RunID: run, Kind: kind, UserID: user, Text: truncate(text, maxRunUpdate)})
}

func (h *Handlers) runChanged(ctx context.Context, q *store.Queries, run store.PlaybookRun, owner string) error {
	return emit(ctx, q, events.RunUpdated, RunEvent{ChannelID: uuid(run.ChannelID).String(), Run: runAPI(run, owner)})
}

// runChannel makes the channel a run happens in: named after the run (a
// number added when the name is taken), managed by who starts it, with the
// playbook's people invited where the channel's rules let them in.
func (h *Handlers) runChannel(ctx context.Context, q *store.Queries, pb store.Playbook, name string, private bool, starter store.User, invite []openapi_types.UUID) (store.Channel, error) {
	visibility := Public
	if private {
		visibility = Private
	}
	var c store.Channel
	for n := 1; ; n++ {
		try := name
		if n > 1 {
			try = fmt.Sprintf("%s (%d)", name, n)
		}
		var err error
		c, err = q.CreateRunChannel(ctx, store.CreateRunChannelParams{WorkspaceID: pb.WorkspaceID, Name: try,
			Visibility: visibility, CreatedBy: starter.ID})
		if err == nil {
			break
		}
		if !isNoRows(err) || n >= 20 {
			return c, err
		}
	}
	if _, err := q.AddMember(ctx, store.AddMemberParams{ChannelID: c.ID, UserID: starter.ID, Role: RoleManager}); err != nil {
		return c, err
	}
	if err := emit(ctx, q, events.ChannelJoined, ChannelEvent{Channel: toAPI(c, access{ch: RoleManager}), UserID: uuid(starter.ID).String()}); err != nil {
		return c, err
	}
	for _, id := range invite {
		who := pgUUID(id)
		if who == starter.ID {
			continue
		}
		role, err := q.GetWorkspaceRole(ctx, store.GetWorkspaceRoleParams{WorkspaceID: c.WorkspaceID, UserID: who})
		if err != nil {
			return c, err
		}
		why, err := policy.Entry(ctx, q, c, who)
		if err != nil {
			return c, err
		}
		if role == "" || why != "" {
			continue // left the workspace, or kept out by the channel's rules
		}
		if _, err := q.AddMember(ctx, store.AddMemberParams{ChannelID: c.ID, UserID: who, Role: RoleMember}); err != nil {
			return c, err
		}
		if err := emit(ctx, q, events.ChannelJoined, ChannelEvent{Channel: toAPI(c, access{ch: RoleMember, ws: role}), UserID: id.String()}); err != nil {
			return c, err
		}
	}
	detail, _ := json.Marshal(map[string]any{"channel": c.Name, "visibility": c.Visibility, "kind": c.Kind, "playbook": pb.Name})
	err := q.InsertAuditEvent(ctx, store.InsertAuditEventParams{ActorID: starter.ID, WorkspaceID: c.WorkspaceID,
		Action: audit.ChannelCreated, TargetType: "channel", TargetID: uuid(c.ID).String(), Detail: detail})
	return c, err
}

// StartRun implements api.ServerInterface.
func (h *Handlers) StartRun(w http.ResponseWriter, r *http.Request, playbookID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.StartRunJSONBody
	if !decode(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 120 {
		badRequest(w, r, "A run's name has 1 to 120 characters.")
		return
	}
	pb, err := h.Queries.GetPlaybook(r.Context(), pgUUID(playbookID))
	if isNoRows(err) || (err == nil && pb.ArchivedAt.Valid) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such playbook."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "get playbook", err)
		return
	}
	var settings api.PlaybookSettings
	_ = json.Unmarshal(pb.Settings, &settings)
	newChannel := settings.Channel != nil && *settings.Channel != api.PlaybookSettingsChannelChoose
	var c store.Channel
	role := access{ch: RoleManager}
	if newChannel {
		if _, _, ok := h.requirePermission(w, r, uuid(pb.WorkspaceID), p.User, PermCreateChannels,
			"This playbook makes a channel for each run; your role does not create channels."); !ok {
			return
		}
		wsRole, ok := h.workspaceRole(w, r, uuid(pb.WorkspaceID), p.User)
		if !ok {
			return
		}
		role.ws = wsRole
	} else {
		if in.ChannelId == nil {
			badRequest(w, r, "Choose the channel the run happens in.")
			return
		}
		if c, role, ok = h.memberChannel(w, r, *in.ChannelId, p.User); !ok {
			return
		}
		if c.WorkspaceID != pb.WorkspaceID || !canPost(c, role) {
			forbidden(w, r, httpx.CodeForbidden, "Start runs in channels of the playbook's workspace you can post in.")
			return
		}
		if !serverReadable(w, r, c) { // the run's name is kept as the server reads it
			return
		}
	}
	// The run's notice is written in the caller's name: it follows their posting rules.
	body := fmt.Sprintf("▶️ Started **%s** (playbook “%s”).", name, pb.Name)
	var notice postVerdict
	if !newChannel {
		if notice, ok = h.postingAllowed(w, r, c, role, p.User, body, postOptions{}); !ok {
			return
		}
	} else if no, err := memberTimeout(r.Context(), h.Queries, pb.WorkspaceID, p.User); h.refused(w, r, "timeout")(no, err) {
		return
	}
	now := time.Now().UTC()
	var lists []api.PlaybookChecklist
	_ = json.Unmarshal(pb.Checklists, &lists)
	runLists := make([]runChecklist, len(lists))
	for i, l := range lists {
		runLists[i] = runChecklist{Title: l.Title, Items: make([]runItem, len(l.Items))}
		for j, it := range l.Items {
			item := runItem{Title: it.Title, Description: deref1(it.Description)}
			if it.AssigneeId != nil { // kept below only for a person in the run's channel
				a := it.AssigneeId.String()
				item.AssigneeID = &a
			}
			if it.DueAfterMinutes != nil {
				due := now.Add(time.Duration(*it.DueAfterMinutes) * time.Minute)
				item.DueAt = &due
			}
			runLists[i].Items[j] = item
		}
	}
	plan, _ := json.Marshal(runPlan{Retro: deref0b(settings.Retro), RetroTemplate: deref1(settings.RetroTemplate), Metrics: deref(settings.Metrics)})
	every := deref0(settings.UpdateEveryMinutes)
	var next pgtype.Timestamptz
	if every > 0 {
		next = pgtype.Timestamptz{Time: now.Add(time.Duration(every) * time.Minute), Valid: true}
	}
	var broadcast pgtype.UUID
	if settings.BroadcastChannelId != nil {
		broadcast = pgUUID(*settings.BroadcastChannelId)
	}
	var run store.PlaybookRun
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		if newChannel {
			var err error
			if c, err = h.runChannel(r.Context(), q, pb, name, *settings.Channel == api.PlaybookSettingsChannelPrivate, p.User, deref(settings.Invite)); err != nil {
				return err
			}
		}
		// Items go only to people of the run's channel: they are told about them.
		for i := range runLists {
			for j := range runLists[i].Items {
				it := &runLists[i].Items[j]
				if it.AssigneeID == nil {
					continue
				}
				member, err := q.GetMemberRole(r.Context(), store.GetMemberRoleParams{ChannelID: c.ID, UserID: pgUUIDString(*it.AssigneeID)})
				if err != nil && !isNoRows(err) {
					return err
				}
				if member == "" {
					it.AssigneeID = nil
				}
			}
		}
		raw, _ := json.Marshal(runLists)
		var err error
		run, err = q.CreateRun(r.Context(), store.CreateRunParams{
			PlaybookID: pb.ID, WorkspaceID: pb.WorkspaceID, ChannelID: c.ID, Name: name, OwnerID: p.User.ID, Checklists: raw,
			BroadcastChannelID: broadcast, UpdateEveryMinutes: int32(every), NextUpdateAt: next, Plan: plan, //nolint:gosec // at most 10080
		})
		if err != nil {
			return err
		}
		if err := addRunEvent(r.Context(), q, run.ID, "started", p.User.ID, pb.Name); err != nil {
			return err
		}
		if err := postNotice(r.Context(), q, c, p.User, body, "run-"+uuid(run.ID).String(), notice); err != nil {
			return err
		}
		return h.runChanged(r.Context(), q, run, p.User.DisplayName)
	})
	if err != nil {
		h.unavailable(w, r, "start run", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, runAPI(run, p.User.DisplayName))
}

func deref0b(p *bool) bool { return p != nil && *p }

// GetRun implements api.ServerInterface.
func (h *Handlers) GetRun(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	run, _, _, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	httpx.WriteJSON(w, http.StatusOK, runAPI(run, h.ownerName(r, run)))
}

// manageRun: the run's owner, its channel's managers and workspace admins.
func manageRun(run store.PlaybookRun, c store.Channel, role access, user pgtype.UUID) bool {
	return run.OwnerID == user || canManage(c, role) || role.admin()
}

// UpdateRun implements api.ServerInterface: another owner.
func (h *Handlers) UpdateRun(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.UpdateRunJSONBody
	if !decode(w, r, &in) {
		return
	}
	run, c, role, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	if !manageRun(run, c, role, p.User.ID) {
		forbidden(w, r, httpx.CodeForbidden, "Only the run's owner or a channel manager gives it another owner.")
		return
	}
	owner, err := h.Queries.GetUser(r.Context(), pgUUID(in.OwnerId))
	if err != nil && !isNoRows(err) {
		h.unavailable(w, r, "get user", err)
		return
	}
	if err == nil {
		member, merr := h.Queries.GetMemberRole(r.Context(), store.GetMemberRoleParams{ChannelID: c.ID, UserID: owner.ID})
		if merr != nil && !isNoRows(merr) {
			h.unavailable(w, r, "get membership", merr)
			return
		}
		if member == "" || owner.IsBot {
			err = errNoOwner
		}
	}
	if err != nil {
		badRequest(w, r, "The owner is a person in the run's channel.")
		return
	}
	var updated store.PlaybookRun
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if updated, err = q.SetRunOwner(r.Context(), store.SetRunOwnerParams{ID: run.ID, OwnerID: owner.ID}); err != nil {
			return err
		}
		if err := addRunEvent(r.Context(), q, run.ID, "owner", p.User.ID, owner.DisplayName); err != nil {
			return err
		}
		return h.runChanged(r.Context(), q, updated, owner.DisplayName)
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRunFinished, Detail: "The run is finished."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "update run", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, runAPI(updated, owner.DisplayName))
}

var errNoOwner = errors.New("not an owner")

// PostRunUpdate implements api.ServerInterface: a status update, posted in
// the run's channel in the writer's name and by the workspace's bot in the
// broadcast channel.
func (h *Handlers) PostRunUpdate(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.PostRunUpdateJSONBody
	if !decode(w, r, &in) {
		return
	}
	run, c, role, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	if run.Status != "active" {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRunFinished, Detail: "The run is finished."})
		return
	}
	text := strings.TrimSpace(in.Text)
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxRunUpdate {
		badRequest(w, r, "An update has 1 to 4,000 characters.")
		return
	}
	if !serverReadable(w, r, c) || !h.allowMessage(w, r, p.User) {
		return
	}
	body := fmt.Sprintf("**Status update: %s**\n\n%s", run.Name, text)
	verdict, ok := h.postingAllowed(w, r, c, role, p.User, body, postOptions{})
	if !ok {
		return
	}
	var updated store.PlaybookRun
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if updated, err = q.SetRunSummary(r.Context(), store.SetRunSummaryParams{ID: run.ID, Summary: text}); err != nil {
			return err
		}
		if err := addRunEvent(r.Context(), q, run.ID, "update", p.User.ID, text); err != nil {
			return err
		}
		if err := postNotice(r.Context(), q, c, p.User, body, "run-update-"+uuid(run.ID).String()+"-"+strconv.FormatInt(time.Now().UnixNano(), 36), verdict); err != nil {
			return err
		}
		if err := h.broadcastUpdate(r.Context(), q, run, p.User, text); err != nil {
			return err
		}
		return h.runChanged(r.Context(), q, updated, h.ownerName(r, updated))
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRunFinished, Detail: "The run is finished."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "post run update", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, runAPI(updated, h.ownerName(r, updated)))
}

// broadcastUpdate copies an update to the run's broadcast channel, from the
// workspace's bot, its mentions made plain (nobody there is notified).
func (h *Handlers) broadcastUpdate(ctx context.Context, q *store.Queries, run store.PlaybookRun, by store.User, text string) error {
	if !run.BroadcastChannelID.Valid || run.BroadcastChannelID == run.ChannelID {
		return nil
	}
	bc, err := q.GetChannel(ctx, run.BroadcastChannelID)
	if isNoRows(err) || (err == nil && (bc.Encrypted || bc.ArchivedAt.Valid)) {
		return nil // gone, encrypted or archived since: the update stays in the run's channel
	}
	if err != nil {
		return err
	}
	bot, err := systemBot(ctx, q, run.WorkspaceID)
	if err != nil {
		return err
	}
	body := truncate(fmt.Sprintf("**%s**: update by %s\n\n%s", run.Name, by.DisplayName, quietMentions(text)), MaxBodyLength)
	v, refused, err := workflowRules(ctx, q, bc, bot, body, body)
	if err != nil || refused != "" {
		return err // a rule of the broadcast channel refuses it: not copied
	}
	_, err = postMessageTo(ctx, q, bc, bot, body, "run-broadcast-"+uuid(run.ID).String()+"-"+strconv.FormatInt(time.Now().UnixNano(), 36),
		[]byte("[]"), replyTo{}, postExtras{noGroups: v.noGroups})
	return err
}

// ListRunTimeline implements api.ServerInterface.
func (h *Handlers) ListRunTimeline(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	run, _, _, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	rows, err := h.Queries.ListRunEvents(r.Context(), run.ID)
	if err != nil {
		h.unavailable(w, r, "run timeline", err)
		return
	}
	out := make([]api.RunEvent, len(rows))
	for i, e := range rows {
		out[i] = api.RunEvent{Id: uuid(e.ID), Kind: api.RunEventKind(e.Kind), Text: e.Text, CreatedAt: e.CreatedAt}
		if e.UserID.Valid {
			out[i].User = &api.Author{Id: uuid(e.UserID), DisplayName: e.UserName}
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.RunEvent{"events": out})
}

// SaveRunRetrospective implements api.ServerInterface.
func (h *Handlers) SaveRunRetrospective(w http.ResponseWriter, r *http.Request, runID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.SaveRunRetrospectiveJSONBody
	if !decodeLimit(w, r, &in, 256<<10) {
		return
	}
	run, c, role, ok := h.memberRun(w, r, runID, p.User)
	if !ok {
		return
	}
	if !manageRun(run, c, role, p.User.ID) {
		forbidden(w, r, httpx.CodeForbidden, "Only the run's owner or a channel manager writes its retrospective.")
		return
	}
	var plan runPlan
	_ = json.Unmarshal(run.Plan, &plan)
	if !plan.Retro {
		badRequest(w, r, "This run's playbook has no retrospective.")
		return
	}
	if run.Status != "finished" {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: "run_active", Detail: "Finish the run first."})
		return
	}
	text := strings.TrimSpace(in.Text)
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxRetro {
		badRequest(w, r, "A retrospective has up to 20,000 characters.")
		return
	}
	values := map[string]float64{}
	if in.Metrics != nil {
		for id, v := range *in.Metrics {
			if !slices.ContainsFunc(plan.Metrics, func(m api.PlaybookMetric) bool { return m.Id == id }) || math.IsNaN(v) || math.IsInf(v, 0) {
				badRequest(w, r, "A value names a metric of the playbook, and is a number.")
				return
			}
			values[id] = v
		}
	}
	if !serverReadable(w, r, c) {
		return
	}
	hits, no, err := dlpRules(r.Context(), h.Queries, c, role, p.User.ID, dlpMessage, text)
	if h.refused(w, r, "dlp")(no, err) {
		return
	}
	raw, _ := json.Marshal(values)
	var updated store.PlaybookRun
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if updated, err = q.SetRunRetro(r.Context(), store.SetRunRetroParams{ID: run.ID, Retro: text, Metrics: raw}); err != nil {
			return err
		}
		if err := recordDLP(r.Context(), q, c.WorkspaceID, c.ID, dlpMessage, pgtype.UUID{}, "flagged", hits...); err != nil {
			return err
		}
		if err := addRunEvent(r.Context(), q, run.ID, "retro", p.User.ID, ""); err != nil {
			return err
		}
		return h.runChanged(r.Context(), q, updated, h.ownerName(r, updated))
	})
	if err != nil {
		h.unavailable(w, r, "save retrospective", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, runAPI(updated, h.ownerName(r, updated)))
}

// GetPlaybookStats implements api.ServerInterface.
func (h *Handlers) GetPlaybookStats(w http.ResponseWriter, r *http.Request, playbookID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	pb, err := h.Queries.GetPlaybook(r.Context(), pgUUID(playbookID))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such playbook."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "get playbook", err)
		return
	}
	if _, ok := h.workspaceRole(w, r, uuid(pb.WorkspaceID), p.User); !ok {
		return
	}
	rows, err := h.Queries.PlaybookRunStats(r.Context(), store.PlaybookRunStatsParams{PlaybookID: pb.ID, UserID: p.User.ID})
	if err != nil {
		h.unavailable(w, r, "playbook stats", err)
		return
	}
	var settings api.PlaybookSettings
	_ = json.Unmarshal(pb.Settings, &settings)
	out := api.PlaybookStats{Runs: len(rows), Metrics: []api.PlaybookMetricStats{}}
	var minutes float64
	sums := map[string]float64{}
	counts := map[string]int{}
	lastFinished := 0
	for _, row := range rows {
		if row.Status == "active" {
			out.Active++
			continue
		}
		out.Finished++
		if row.FinishedAt.Valid {
			minutes += row.FinishedAt.Time.Sub(row.CreatedAt).Minutes()
		}
		// Metrics over the last 50 finished runs (the latest first).
		if lastFinished++; lastFinished > 50 {
			continue
		}
		values := map[string]float64{}
		_ = json.Unmarshal(row.Metrics, &values)
		for id, v := range values {
			sums[id] += v
			counts[id]++
		}
	}
	if out.Finished > 0 {
		avg := minutes / float64(out.Finished)
		out.AverageMinutes = &avg
	}
	for _, m := range deref(settings.Metrics) {
		s := api.PlaybookMetricStats{Id: m.Id, Name: m.Name, Kind: api.PlaybookMetricStatsKind(m.Kind), Target: m.Target, Count: counts[m.Id]}
		if counts[m.Id] > 0 {
			avg := sums[m.Id] / float64(counts[m.Id])
			s.Average = &avg
		}
		out.Metrics = append(out.Metrics, s)
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

// RunReminders tells runs' owners that a status update is due and items'
// assignees that an item is past due, from the workspace's bot (a periodic
// job; ADR 0072).
type RunReminders struct {
	DB      TxBeginner
	Queries *store.Queries
	Log     *slog.Logger
}

// Run implements jobs.Runner.
func (rr *RunReminders) Run(ctx context.Context) (int, error) {
	n := 0
	err := inTx(ctx, rr.DB, func(q *store.Queries) error {
		runs, err := q.ClaimRunReminders(ctx, runRemindBatch)
		if err != nil {
			return err
		}
		for _, run := range runs {
			if !run.OwnerID.Valid {
				continue
			}
			if err := tellPerson(ctx, q, run.WorkspaceID, run.OwnerID, fmt.Sprintf("A status update on **%s** is due.", run.Name),
				"run-remind-"+uuid(run.ID).String()+"-"+strconv.FormatInt(run.NextUpdateAt.Time.Unix(), 36)); err != nil {
				return err
			}
			n++
		}
		due, err := q.ListRunsWithDueItems(ctx, runRemindBatch)
		if err != nil {
			return err
		}
		now := time.Now()
		for _, run := range due {
			var lists []runChecklist
			if err := json.Unmarshal(run.Checklists, &lists); err != nil {
				return err
			}
			for i := range lists {
				for j := range lists[i].Items {
					it := &lists[i].Items[j]
					if it.DueAt == nil || it.DueAt.After(now) || it.DoneAt != nil || it.Skipped || it.DueTold || it.AssigneeID == nil {
						continue
					}
					it.DueTold = true
					if err := tellPerson(ctx, q, run.WorkspaceID, pgUUIDString(*it.AssigneeID),
						fmt.Sprintf("“%s” in **%s** is past due.", it.Title, run.Name),
						fmt.Sprintf("run-due-%s-%d-%d", uuid(run.ID).String(), i, j)); err != nil {
						return err
					}
					n++
				}
			}
			raw, _ := json.Marshal(lists)
			if err := q.SetRunChecklistsAny(ctx, store.SetRunChecklistsAnyParams{ID: run.ID, Checklists: raw}); err != nil {
				return err
			}
		}
		return nil
	})
	return n, err
}

// tellPerson sends someone a message from the workspace's bot; nothing when
// they left the workspace or their conversation with it is encrypted.
func tellPerson(ctx context.Context, q *store.Queries, ws, person pgtype.UUID, body, nonce string) error {
	bot, err := systemBot(ctx, q, ws)
	if err != nil {
		return err
	}
	dm, err := botConversation(ctx, q, ws, bot, person)
	if errors.Is(err, errNotInWorkspace) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = postMessageTo(ctx, q, dm, bot, body, nonce, []byte("[]"), replyTo{}, postExtras{})
	if errors.Is(err, errEncrypted) {
		return nil
	}
	return err
}
