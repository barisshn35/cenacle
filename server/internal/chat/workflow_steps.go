// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/policy"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Workflow branches, list and form triggers and steps (ADR 0071).

// Trigger kinds of ADR 0071.
const (
	TriggerListRow       = "list_row"
	TriggerFormSubmitted = "form_submitted"
)

// conditionHolds reports whether a branch's condition holds for the run's variables.
func conditionHolds(c api.WorkflowCondition, vars runVars) bool {
	left := strings.TrimSpace(vars.render(c.Left))
	right := strings.TrimSpace(vars.render(deref1(c.Right)))
	switch c.Op {
	case api.WorkflowConditionOpEquals:
		return strings.EqualFold(left, right)
	case api.WorkflowConditionOpNotEquals:
		return !strings.EqualFold(left, right)
	case api.WorkflowConditionOpContains:
		return strings.Contains(strings.ToLower(left), strings.ToLower(right))
	case api.WorkflowConditionOpEmpty:
		return left == ""
	case api.WorkflowConditionOpNotEmpty:
		return left != ""
	case api.WorkflowConditionOpGreater, api.WorkflowConditionOpLess:
		a, err1 := strconv.ParseFloat(left, 64)
		b, err2 := strconv.ParseFloat(right, 64)
		if err1 != nil || err2 != nil {
			return false
		}
		if c.Op == api.WorkflowConditionOpGreater {
			return a > b
		}
		return a < b
	}
	return false
}

// workflowList is a list a workflow may write in: of its workspace, in a
// channel that is not a conversation, not encrypted and not archived.
func workflowList(ctx context.Context, q store.Querier, workspace pgtype.UUID, id openapi_types.UUID) (listRef, string, error) {
	var ref listRef
	l, err := q.GetList(ctx, pgUUID(id))
	if isNoRows(err) {
		return ref, "The list is gone.", nil
	}
	if err != nil {
		return ref, "", err
	}
	c, err := q.GetChannel(ctx, l.ChannelID)
	if err != nil {
		return ref, "", err
	}
	if c.WorkspaceID != workspace || isConversation(c) {
		return ref, "The list is not a list of this workspace.", nil
	}
	if c.Encrypted || c.ArchivedAt.Valid {
		return ref, "The list's channel is encrypted or archived.", nil
	}
	ref.list, ref.channel = l, c
	if err := json.Unmarshal(l.Columns, &ref.columns); err != nil {
		return ref, "", err
	}
	return ref, "", nil
}

// stepValues checks the column values of a list step against the list.
func stepValues(l listRef, in *map[string]string) (*map[string]string, string) {
	if in == nil || len(*in) == 0 {
		return nil, ""
	}
	out := map[string]string{}
	for col, v := range *in {
		if _, ok := l.column(col); !ok {
			return nil, "the list has no column " + col + "."
		}
		v = strings.TrimSpace(v)
		if utf8.RuneCountInString(v) > 2000 {
			return nil, "a value has up to 2000 characters."
		}
		if v != "" {
			out[col] = v
		}
	}
	return &out, ""
}

// renderValues fills a list step's values with the run's variables and keeps
// those that fit their column (a mention of a person is their id).
func renderValues(ctx context.Context, q store.Querier, l listRef, vars runVars, in *map[string]string) map[string]string {
	out := map[string]string{}
	if in == nil {
		return out
	}
	for colID, tmpl := range *in {
		col, ok := l.column(colID)
		if !ok {
			continue
		}
		v := strings.TrimSpace(vars.render(tmpl))
		if col.Kind == api.ListColumnKindPerson {
			v = strings.TrimSuffix(strings.TrimPrefix(v, "<@"), ">")
		}
		if v, ok := cleanValue(ctx, q, l.channel.WorkspaceID, col, v); ok && v != "" {
			out[colID] = v
		}
	}
	return out
}

// addRowStep adds a row to a step's list as the system bot; "" or why not.
func addRowStep(ctx context.Context, q *store.Queries, run store.WorkflowRun, s api.WorkflowStep, vars runVars, bot store.User) (string, error) {
	if s.ListId == nil {
		return "No list to add the row to.", nil
	}
	l, why, err := workflowList(ctx, q, run.WorkspaceID, *s.ListId)
	if why != "" || err != nil {
		return why, err
	}
	n, err := q.CountListItems(ctx, l.list.ID)
	if err != nil {
		return "", err
	}
	if n >= MaxListItems {
		return "The list is full.", nil
	}
	title := strings.TrimSpace(vars.render(deref1(s.Text)))
	if utf8.RuneCountInString(title) > 500 {
		title = string([]rune(title)[:500])
	}
	if title == "" {
		title = run.WorkflowName
	}
	values := renderValues(ctx, q, l, vars, s.Values)
	raw, _ := json.Marshal(values)
	assignees, done, due := derived(l.columns, values)
	if _, err := q.CreateListItem(ctx, store.CreateListItemParams{ListID: l.list.ID, Title: title, Values: raw,
		Assignees: assignees, Done: done, Due: due, CreatedBy: bot.ID}); err != nil {
		return "", err
	}
	return "", emit(ctx, q, events.ListChanged, ListEvent{ChannelID: uuid(l.channel.ID).String(), ListID: uuid(l.list.ID).String()})
}

// updateRowStep sets values of the row that started the run.
func updateRowStep(ctx context.Context, q *store.Queries, run store.WorkflowRun, s api.WorkflowStep, vars runVars, bot store.User) (string, error) {
	row, err := q.GetListItem(ctx, pgUUIDString(vars["row.id"]))
	if isNoRows(err) || !row.ID.Valid {
		return "The row is gone.", nil
	}
	if err != nil {
		return "", err
	}
	l, why, err := workflowList(ctx, q, run.WorkspaceID, uuid(row.ListID))
	if why != "" || err != nil {
		return why, err
	}
	current := map[string]string{}
	_ = json.Unmarshal(row.Values, &current)
	for k, v := range renderValues(ctx, q, l, vars, s.Values) {
		current[k] = v
	}
	raw, _ := json.Marshal(current)
	assignees, done, due := derived(l.columns, current)
	if _, err := q.UpdateListItem(ctx, store.UpdateListItemParams{ID: row.ID, Title: row.Title, Values: raw, Position: row.Position,
		Assignees: assignees, Done: done, Due: due, UpdatedBy: bot.ID}); err != nil {
		return "", err
	}
	return "", emit(ctx, q, events.ListChanged, ListEvent{ChannelID: uuid(l.channel.ID).String(), ListID: uuid(l.list.ID).String()})
}

// addToChannelStep adds a person to a channel as an admin would, with the
// channel's access rules and information barriers; "" or why not.
func addToChannelStep(ctx context.Context, q *store.Queries, run store.WorkflowRun, s api.WorkflowStep, bot store.User) (string, error) {
	who := run.TriggerUserID
	if s.To != nil && *s.To != "" {
		who = pgUUIDString(*s.To)
	}
	if !who.Valid || s.ChannelId == nil {
		return "Nobody to add, or no channel.", nil
	}
	c, err := q.GetChannel(ctx, pgUUID(*s.ChannelId))
	if isNoRows(err) {
		return "The channel is gone.", nil
	}
	if err != nil {
		return "", err
	}
	if c.WorkspaceID != run.WorkspaceID || isConversation(c) || c.ArchivedAt.Valid || c.Encrypted || c.GroupManaged {
		return "The channel cannot take members from a workflow (archived, encrypted or following directory groups).", nil
	}
	role, err := q.GetWorkspaceRole(ctx, store.GetWorkspaceRoleParams{WorkspaceID: c.WorkspaceID, UserID: who})
	if err != nil {
		return "", err
	}
	if role == "" {
		return "The person is no longer in the workspace.", nil
	}
	switch why, err := policy.Entry(ctx, q, c, who); {
	case err != nil:
		return "", err
	case why != "":
		return "The channel's access rules or an information barrier keep the person out.", nil
	}
	n, err := q.AddMember(ctx, store.AddMemberParams{ChannelID: c.ID, UserID: who, Role: RoleMember})
	if err != nil || n == 0 { // already a member: nothing to do
		return "", err
	}
	u, err := q.GetUser(ctx, who)
	if err != nil {
		return "", err
	}
	ch := toAPI(c, access{ch: RoleMember, ws: role})
	if err := emit(ctx, q, events.ChannelJoined, ChannelEvent{Channel: ch, UserID: uuid(who).String()}); err != nil {
		return "", err
	}
	if err := emit(ctx, q, events.ChannelMembersChanged, ChannelEvent{ChannelID: uuid(c.ID).String()}); err != nil {
		return "", err
	}
	if err := writeChannelLine(ctx, q, c, LineAdded, who, bot.ID, nil); err != nil {
		return "", err
	}
	detail, _ := json.Marshal(map[string]any{"channel": c.Name, "user_id": uuid(who).String(), "user": u.DisplayName,
		"workflow": run.WorkflowName})
	if err := q.InsertAuditEvent(ctx, store.InsertAuditEventParams{ActorID: bot.ID, WorkspaceID: c.WorkspaceID,
		Action: audit.ChannelMemberAdded, TargetType: "channel", TargetID: uuid(c.ID).String(), Detail: detail}); err != nil {
		return "", err
	}
	// Joining greets them like any other join.
	return "", triggerWorkflows(ctx, q, TriggerMemberJoined, c, u, pgtype.UUID{}, nil, runVars{})
}

func pgUUIDString(s string) pgtype.UUID {
	var u pgtype.UUID
	_ = u.Scan(strings.TrimSpace(s))
	return u
}

// rowVars are a list row's variables: row.id, row.title, row.list and its
// values by column id (a person as a mention).
func rowVars(l listRef, it store.ListItem) runVars {
	v := runVars{"row.id": uuid(it.ID).String(), "row.title": it.Title, "row.list": l.tab.Title}
	values := map[string]string{}
	_ = json.Unmarshal(it.Values, &values)
	for _, c := range l.columns {
		val := values[c.Id]
		if c.Kind == api.ListColumnKindPerson && val != "" {
			val = "<@" + val + ">"
		}
		v["row."+c.Id] = val
	}
	return v
}

// listRowTriggered starts the workflows watching a list for a row added or
// marked done (by a person; never a bot).
func listRowTriggered(ctx context.Context, q *store.Queries, l listRef, it store.ListItem, user store.User, on string) error {
	return triggerWorkflows(ctx, q, TriggerListRow, l.channel, user, pgtype.UUID{}, func(t api.WorkflowTrigger) bool {
		return t.ListId != nil && pgUUID(*t.ListId) == l.list.ID && t.On != nil && string(*t.On) == on
	}, rowVars(l, it))
}

// formSubmitted starts the workflows watching a form, in the channel it was
// filled in or anywhere.
func formSubmitted(ctx context.Context, q *store.Queries, f store.Form, c store.Channel, user store.User, answers map[string]string) error {
	if user.IsBot || isConversation(c) {
		return nil
	}
	wfs, err := q.ListFormWorkflows(ctx, store.ListFormWorkflowsParams{WorkspaceID: f.WorkspaceID, ChannelID: c.ID})
	if err != nil {
		return err
	}
	for _, wf := range wfs {
		var t api.WorkflowTrigger
		_ = json.Unmarshal(wf.Trigger, &t)
		if t.FormId == nil || pgUUID(*t.FormId) != f.ID {
			continue
		}
		if b, err := busy(ctx, q, wf); err != nil || b {
			if err != nil {
				return err
			}
			continue
		}
		v := runVars{}
		for k, val := range answers {
			v["form."+k] = val
		}
		if _, err := newRun(ctx, q, wf, user.ID, c.ID, pgtype.UUID{}, v); err != nil {
			return err
		}
	}
	return nil
}

// branchTargets checks a branch's then/else: steps after it.
func branchTargets(s api.WorkflowStep, i int, order map[string]int) string {
	for _, target := range []*string{s.Then, s.Else} {
		if target == nil || *target == "" {
			continue
		}
		at, ok := order[*target]
		if !ok || at <= i {
			return "a branch goes on at a later step."
		}
	}
	if s.Then == nil || *s.Then == "" {
		return "choose the step to go on at when the condition holds."
	}
	return ""
}

var conditionOps = []api.WorkflowConditionOp{api.WorkflowConditionOpEquals, api.WorkflowConditionOpNotEquals, api.WorkflowConditionOpContains, api.WorkflowConditionOpEmpty, api.WorkflowConditionOpNotEmpty, api.WorkflowConditionOpGreater, api.WorkflowConditionOpLess}

func cleanCondition(c *api.WorkflowCondition) (*api.WorkflowCondition, string) {
	if c == nil || !slices.Contains(conditionOps, c.Op) {
		return nil, "choose what the branch tests."
	}
	out := *c
	out.Left = strings.TrimSpace(out.Left)
	right := strings.TrimSpace(deref1(out.Right))
	if out.Left == "" || utf8.RuneCountInString(out.Left) > 500 || utf8.RuneCountInString(right) > 500 {
		return nil, "a condition compares a text of 1 to 500 characters with up to 500."
	}
	out.Right = &right
	return &out, ""
}
