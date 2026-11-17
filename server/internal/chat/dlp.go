// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/dlp"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Data loss prevention (ADR 0059): the DLP rules of a workspace look at what
// people write where the server can read it (messages, canvases, files,
// shared documents). A blocking rule refuses the text; a flagging rule lets
// it through and records an incident. Incidents never hold the text, so
// conversations are checked like channels.

const (
	CodeDLPBlocked = "dlp_blocked"
	CodeDLPLimit   = "dlp_limit"

	MaxDLPRules = 50
	// DLPIncidentDays is how long incidents are kept.
	DLPIncidentDays = 365
)

// What DLP rules look at.
const (
	dlpMessage = "message"
	dlpCanvas  = "canvas"
	dlpFile    = "file"
	dlpDoc     = "doc"
)

// dlpHit is a DLP rule's finds in a text by a person.
type dlpHit struct {
	rule   store.DlpRule
	user   pgtype.UUID
	counts dlp.Counts
}

// dlpPatterns keeps compiled custom patterns by rule, while the rule is unchanged.
var dlpPatterns sync.Map // rule id → dlpPattern

type dlpPattern struct {
	updated time.Time
	re      *regexp.Regexp
}

func dlpPatternOf(rule store.DlpRule) *regexp.Regexp {
	if rule.Pattern == "" {
		return nil
	}
	key := uuid(rule.ID)
	if v, ok := dlpPatterns.Load(key); ok {
		if p, ok := v.(dlpPattern); ok && p.updated.Equal(rule.UpdatedAt) {
			return p.re
		}
	}
	re, err := dlp.Compile(rule.Pattern)
	if err != nil {
		// Checked when saved: a pattern that no longer compiles finds nothing.
		re = nil
	}
	dlpPatterns.Store(key, dlpPattern{updated: rule.UpdatedAt, re: re})
	return re
}

// dlpScan applies the enabled DLP rules of a workspace to text written by
// someone with a workspace role: the first blocking rule that applies, and
// the flagging rules that do.
func dlpScan(ctx context.Context, q store.Querier, ws pgtype.UUID, wsRole string, user pgtype.UUID, text string) (*dlpHit, []dlpHit, error) {
	if strings.TrimSpace(text) == "" {
		return nil, nil, nil
	}
	rules, err := q.ListEnabledDLPRules(ctx, ws)
	if err != nil || len(rules) == 0 {
		return nil, nil, err
	}
	var flags []dlpHit
	for _, rule := range rules {
		if slices.Contains(rule.ExemptRoles, wsRole) {
			continue
		}
		counts := dlp.Scan(text, rule.Detectors, dlpPatternOf(rule))
		if counts.Total() < int(rule.MinMatches) {
			continue
		}
		hit := dlpHit{rule: rule, user: user, counts: counts}
		if rule.Action == "block" {
			return &hit, flags, nil
		}
		flags = append(flags, hit)
	}
	return nil, flags, nil
}

// dlpRules is dlpScan for text bound for channel c: a blocking rule refuses
// it (its incident is recorded); flagging rules are returned, to be recorded
// once the text is saved.
func dlpRules(ctx context.Context, q store.Querier, c store.Channel, role access, user pgtype.UUID, target, text string) ([]dlpHit, *postRefusal, error) {
	block, flags, err := dlpScan(ctx, q, c.WorkspaceID, role.ws, user, text)
	if err != nil || block == nil {
		return flags, nil, err
	}
	if err := recordDLP(ctx, q, c.WorkspaceID, c.ID, target, pgtype.UUID{}, "blocked", *block); err != nil {
		return nil, nil, err
	}
	return nil, dlpRefusal(*block), nil
}

// dlpRefusal says which rule refused a text and what it found there (never
// the text found).
func dlpRefusal(hit dlpHit) *postRefusal {
	found := "text the workspace protects"
	for _, d := range append(slices.Clone(dlp.Detectors), dlp.Custom) {
		if hit.counts[d] > 0 {
			found = dlp.Describe(d)
			break
		}
	}
	return &postRefusal{status: http.StatusBadRequest, code: CodeDLPBlocked,
		detail: "The workspace's rule “" + hit.rule.Name + "” does not allow sharing " + found + " here."}
}

// recordDLP records what rules found in a text (blocked or flagged).
func recordDLP(ctx context.Context, q store.Querier, ws, channel pgtype.UUID, target string, targetID pgtype.UUID, action string, hits ...dlpHit) error {
	for _, hit := range hits {
		matches, err := json.Marshal(hit.counts)
		if err != nil {
			return err
		}
		if err := q.CreateDLPIncident(ctx, store.CreateDLPIncidentParams{
			WorkspaceID: ws, RuleID: hit.rule.ID, RuleName: hit.rule.Name, Action: action,
			UserID: hit.user, ChannelID: channel, Target: target, TargetID: targetID, Matches: matches,
		}); err != nil {
			return err
		}
	}
	return nil
}

// dlpGrown keeps the hits that find more than the text before held: a
// canvas or document saved again and again records an incident when
// something new appears, not at each save.
func dlpGrown(before string, hits []dlpHit) []dlpHit {
	var out []dlpHit
	for _, hit := range hits {
		if hit.counts.Total() > dlp.Scan(before, hit.rule.Detectors, dlpPatternOf(hit.rule)).Total() {
			out = append(out, hit)
		}
	}
	return out
}

// dlpForDoc is what the DLP rules newly find in a shared document's
// snapshot, to be recorded with it. Every rule only flags here: refusing a
// snapshot would stop the document (its log fills up and asks for one), and
// its updates went out already.
func dlpForDoc(ctx context.Context, q store.Querier, c store.Channel, user pgtype.UUID, before, text string) ([]dlpHit, error) {
	wsRole, err := q.GetWorkspaceRole(ctx, store.GetWorkspaceRoleParams{WorkspaceID: c.WorkspaceID, UserID: user})
	if err != nil && !isNoRows(err) {
		return nil, err
	}
	block, flags, err := dlpScan(ctx, q, c.WorkspaceID, wsRole, user, text)
	if err != nil {
		return nil, err
	}
	if block != nil {
		flags = append(flags, *block)
	}
	return dlpGrown(before, flags), nil
}

// dlpForFile applies the DLP rules to a file's text once it is read: the
// file was already sent, so a blocking rule withholds it (no download, no
// search) and both kinds record an incident. It reports whether the file is
// withheld.
func dlpForFile(ctx context.Context, q *store.Queries, file store.PendingFileTextsRow, text string) (bool, error) {
	role, err := q.GetWorkspaceRole(ctx, store.GetWorkspaceRoleParams{WorkspaceID: file.WorkspaceID, UserID: file.UploaderID})
	if err != nil && !isNoRows(err) {
		return false, err
	}
	block, flags, err := dlpScan(ctx, q, file.WorkspaceID, role, file.UploaderID, text)
	if err != nil {
		return false, err
	}
	if err := recordDLP(ctx, q, file.WorkspaceID, file.ChannelID, dlpFile, file.ID, "flagged", flags...); err != nil {
		return false, err
	}
	if block == nil {
		return false, nil
	}
	if err := q.BlockFile(ctx, file.ID); err != nil {
		return false, err
	}
	return true, recordDLP(ctx, q, file.WorkspaceID, file.ChannelID, dlpFile, file.ID, "blocked", *block)
}

// DLPIncidentPruner removes incidents older than DLPIncidentDays.
type DLPIncidentPruner struct {
	Queries *store.Queries
}

// Run implements jobs.Runner.
func (p *DLPIncidentPruner) Run(ctx context.Context) (int, error) {
	n, err := p.Queries.PruneDLPIncidents(ctx, DLPIncidentDays)
	return int(n), err
}

// --------------------------------------------------------------- rules ---

func dlpRuleAPI(rule store.DlpRule) api.DLPRule {
	out := api.DLPRule{
		Id: uuid(rule.ID), Name: rule.Name, Action: api.DLPRuleAction(rule.Action), Pattern: rule.Pattern,
		MinMatches: int(rule.MinMatches), Enabled: rule.Enabled,
		Detectors:   make([]api.DLPRuleDetectors, len(rule.Detectors)),
		ExemptRoles: make([]api.DLPRuleExemptRoles, len(rule.ExemptRoles)),
	}
	for i, d := range rule.Detectors {
		out.Detectors[i] = api.DLPRuleDetectors(d)
	}
	for i, role := range rule.ExemptRoles {
		out.ExemptRoles[i] = api.DLPRuleExemptRoles(role)
	}
	return out
}

// dlpInput validates a rule as sent.
func dlpInput(in api.DLPRuleInput) (store.CreateDLPRuleParams, string) {
	out := store.CreateDLPRuleParams{Name: strings.TrimSpace(in.Name), Action: string(in.Action),
		Enabled: in.Enabled == nil || *in.Enabled, MinMatches: 1, Detectors: []string{}, ExemptRoles: []string{}}
	if out.Name == "" || utf8.RuneCountInString(out.Name) > 80 {
		return out, "A rule's name has 1 to 80 characters."
	}
	if out.Action != "block" && out.Action != "flag" {
		return out, "action must be block or flag."
	}
	for _, d := range deref(in.Detectors) {
		if !dlp.Known(string(d)) {
			return out, "Unknown detector " + string(d) + "."
		}
		if !slices.Contains(out.Detectors, string(d)) {
			out.Detectors = append(out.Detectors, string(d))
		}
	}
	if in.Pattern != nil && *in.Pattern != "" {
		if _, err := dlp.Compile(*in.Pattern); err != nil {
			return out, "The pattern " + strings.TrimPrefix(err.Error(), "the pattern ") + "."
		}
		out.Pattern = *in.Pattern
	}
	if len(out.Detectors) == 0 && out.Pattern == "" {
		return out, "A rule needs a detector or a pattern."
	}
	if in.MinMatches != nil {
		if *in.MinMatches < 1 || *in.MinMatches > dlp.MaxCount {
			return out, "min_matches is between 1 and 1000."
		}
		out.MinMatches = int32(*in.MinMatches) //nolint:gosec // checked above
	}
	for _, role := range deref(in.ExemptRoles) {
		switch r := string(role); r {
		case WorkspaceOwner, WorkspaceAdmin, WorkspaceMember, WorkspaceGuest:
			if !slices.Contains(out.ExemptRoles, r) {
				out.ExemptRoles = append(out.ExemptRoles, r)
			}
		default:
			return out, "Unknown role " + r + "."
		}
	}
	return out, ""
}

// ListDLPRules implements api.ServerInterface.
func (h *Handlers) ListDLPRules(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireWorkspaceAdmin(w, r, workspaceID, p.User, "Only the workspace's owners and admins see its DLP rules.") {
		return
	}
	rules, err := h.Queries.ListDLPRules(r.Context(), pgUUID(workspaceID))
	if err != nil {
		h.unavailable(w, r, "list dlp rules", err)
		return
	}
	out := make([]api.DLPRule, len(rules))
	for i, rule := range rules {
		out[i] = dlpRuleAPI(rule)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.DLPRule{"rules": out})
}

// CreateDLPRule implements api.ServerInterface.
func (h *Handlers) CreateDLPRule(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.DLPRuleInput
	if !decode(w, r, &in) {
		return
	}
	if !h.requireWorkspaceAdmin(w, r, workspaceID, p.User, "Only the workspace's owners and admins change its DLP rules.") {
		return
	}
	arg, problem := dlpInput(in)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	n, err := h.Queries.CountDLPRules(r.Context(), pgUUID(workspaceID))
	if err != nil {
		h.unavailable(w, r, "count dlp rules", err)
		return
	}
	if n >= MaxDLPRules {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeDLPLimit,
			Detail: "A workspace has up to 50 DLP rules."})
		return
	}
	arg.WorkspaceID = pgUUID(workspaceID)
	rule, err := h.Queries.CreateDLPRule(r.Context(), arg)
	if err != nil {
		h.unavailable(w, r, "create dlp rule", err)
		return
	}
	h.recordDLPRule(r, rule, "created")
	httpx.WriteJSON(w, http.StatusCreated, dlpRuleAPI(rule))
}

// recordDLPRule audits a change of a rule: what it looks for and does.
func (h *Handlers) recordDLPRule(r *http.Request, rule store.DlpRule, change string) {
	h.record(r, rule.WorkspaceID, audit.DLPRuleChanged, "dlp_rule", uuid(rule.ID).String(), map[string]any{
		"name": rule.Name, "change": change, "detectors": rule.Detectors, "pattern": rule.Pattern,
		"action": rule.Action, "enabled": rule.Enabled,
	})
}

// adminDLPRule loads a rule of a workspace the user administers.
func (h *Handlers) adminDLPRule(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.DlpRule, bool) {
	rule, err := h.Queries.GetDLPRule(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such rule."})
		return rule, false
	}
	if err != nil {
		h.unavailable(w, r, "get dlp rule", err)
		return rule, false
	}
	return rule, h.requireWorkspaceAdmin(w, r, uuid(rule.WorkspaceID), user, "Only the workspace's owners and admins change its DLP rules.")
}

// UpdateDLPRule implements api.ServerInterface.
func (h *Handlers) UpdateDLPRule(w http.ResponseWriter, r *http.Request, ruleID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.DLPRuleInput
	if !decode(w, r, &in) {
		return
	}
	rule, ok := h.adminDLPRule(w, r, ruleID, p.User)
	if !ok {
		return
	}
	arg, problem := dlpInput(in)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	rule, err := h.Queries.UpdateDLPRule(r.Context(), store.UpdateDLPRuleParams{
		ID: rule.ID, Name: arg.Name, Detectors: arg.Detectors, Pattern: arg.Pattern, MinMatches: arg.MinMatches,
		Action: arg.Action, ExemptRoles: arg.ExemptRoles, Enabled: arg.Enabled,
	})
	if err != nil {
		h.unavailable(w, r, "update dlp rule", err)
		return
	}
	h.recordDLPRule(r, rule, "updated")
	httpx.WriteJSON(w, http.StatusOK, dlpRuleAPI(rule))
}

// DeleteDLPRule implements api.ServerInterface.
func (h *Handlers) DeleteDLPRule(w http.ResponseWriter, r *http.Request, ruleID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	rule, ok := h.adminDLPRule(w, r, ruleID, p.User)
	if !ok {
		return
	}
	if _, err := h.Queries.DeleteDLPRule(r.Context(), rule.ID); err != nil {
		h.unavailable(w, r, "delete dlp rule", err)
		return
	}
	dlpPatterns.Delete(uuid(rule.ID))
	h.recordDLPRule(r, rule, "deleted")
	w.WriteHeader(http.StatusNoContent)
}

// ListDLPIncidents implements api.ServerInterface.
func (h *Handlers) ListDLPIncidents(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID, params api.ListDLPIncidentsParams) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireWorkspaceAdmin(w, r, workspaceID, p.User, "Only the workspace's owners and admins see what its DLP rules found.") {
		return
	}
	limit := 50
	if params.Limit != nil {
		if *params.Limit < 1 || *params.Limit > 200 {
			badRequest(w, r, "limit is between 1 and 200.")
			return
		}
		limit = *params.Limit
	}
	arg := store.ListDLPIncidentsParams{WorkspaceID: pgUUID(workspaceID), RowLimit: int32(limit)} //nolint:gosec // checked above
	if params.Before != nil {
		arg.Before = pgUUID(*params.Before)
	}
	rows, err := h.Queries.ListDLPIncidents(r.Context(), arg)
	if err != nil {
		h.unavailable(w, r, "list dlp incidents", err)
		return
	}
	out := make([]api.DLPIncident, len(rows))
	for i, row := range rows {
		matches := map[string]int{}
		if err := json.Unmarshal(row.Matches, &matches); err != nil {
			h.unavailable(w, r, "read dlp incident", errors.Join(errors.New("matches"), err))
			return
		}
		out[i] = api.DLPIncident{
			Id: uuid(row.ID), RuleId: uuidPtr(row.RuleID), RuleName: row.RuleName,
			Action: api.DLPIncidentAction(row.Action), UserId: uuidPtr(row.UserID), UserName: row.UserName,
			ChannelId: uuidPtr(row.ChannelID), ChannelName: row.ChannelName, Target: api.DLPIncidentTarget(row.Target),
			TargetId: uuidPtr(row.TargetID), Matches: matches, CreatedAt: row.CreatedAt,
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.DLPIncident{"incidents": out})
}
