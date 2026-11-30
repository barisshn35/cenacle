// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// App surfaces (ADR 0065): message actions, link cards, views and the app
// directory. All of them go to the bot's interactions address or socket.

// Limits of app surfaces.
const (
	MaxMessageActions = 5
	MaxLinkDomains    = 10
	MaxUnfurlCards    = 3
	MaxViewCards      = 10
	// unfurlWait is how long the link job waits for an app's cards.
	unfurlWait = 5 * time.Second
)

// Problem codes of app surfaces.
const (
	CodeDomainTaken = "domain_taken"
	CodeNoApp       = "no_app"
)

var domainRE = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)

// cleanDomain checks a domain a bot claims: a lowercase host name of two
// labels or more, not an address.
func cleanDomain(s string) (string, bool) {
	d := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".")
	return d, len(d) <= 253 && domainRE.MatchString(d) && net.ParseIP(d) == nil
}

// GetBotFeatures implements api.ServerInterface.
func (h *Handlers) GetBotFeatures(w http.ResponseWriter, r *http.Request, botID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	b, ok := h.managedBot(w, r, botID, p.User)
	if !ok {
		return
	}
	out, err := h.botFeatures(r.Context(), h.Queries, b.Bot)
	if err != nil {
		h.unavailable(w, r, "get features", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *Handlers) botFeatures(ctx context.Context, q store.Querier, b store.Bot) (api.BotFeatures, error) {
	out := api.BotFeatures{MessageActions: []api.MessageActionDef{}, LinkDomains: []string{}, Views: b.Views}
	actions, err := q.ListBotMessageActions(ctx, b.ID)
	if err != nil {
		return out, err
	}
	for _, a := range actions {
		out.MessageActions = append(out.MessageActions, api.MessageActionDef{ActionId: a.ActionID, Label: a.Label, Description: a.Description})
	}
	domains, err := q.ListBotLinkDomains(ctx, b.ID)
	if err != nil {
		return out, err
	}
	out.LinkDomains = append(out.LinkDomains, domains...)
	return out, nil
}

// SetBotFeatures implements api.ServerInterface.
func (h *Handlers) SetBotFeatures(w http.ResponseWriter, r *http.Request, botID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.BotFeatures
	if !decode(w, r, &in) {
		return
	}
	b, ok := h.managedBot(w, r, botID, p.User)
	if !ok {
		return
	}
	actions, domains, problem := cleanFeatures(in)
	interactive := b.Bot.InteractionsUrl.Valid || b.Bot.SocketMode
	if problem == "" && !interactive && (len(actions) > 0 || len(domains) > 0 || in.Views) {
		problem = "The bot needs an interactions address or socket mode first."
	}
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	ctx := r.Context()
	var out api.BotFeatures
	var taken string
	err := h.inTx(ctx, func(q *store.Queries) error {
		if err := q.DeleteBotMessageActions(ctx, b.Bot.ID); err != nil {
			return err
		}
		for i, a := range actions {
			if err := q.InsertBotMessageAction(ctx, store.InsertBotMessageActionParams{
				BotID: b.Bot.ID, ActionID: a.ActionId, Label: a.Label, Description: a.Description, Position: int32(i), //nolint:gosec // at most 5
			}); err != nil {
				return err
			}
		}
		if err := q.DeleteBotLinkDomains(ctx, b.Bot.ID); err != nil {
			return err
		}
		for _, d := range domains {
			err := q.InsertBotLinkDomain(ctx, store.InsertBotLinkDomainParams{BotID: b.Bot.ID, WorkspaceID: b.Bot.WorkspaceID, Domain: d})
			if isUniqueViolation(err) {
				taken = d
			}
			if err != nil {
				return err
			}
		}
		if err := q.SetBotViews(ctx, store.SetBotViewsParams{ID: b.Bot.ID, Views: in.Views}); err != nil {
			return err
		}
		if !in.Views {
			channels, err := q.DeleteAppTabs(ctx, b.Bot.ID)
			if err != nil {
				return err
			}
			told := map[pgtype.UUID]bool{}
			for _, c := range channels {
				if told[c] {
					continue
				}
				told[c] = true
				if err := emit(ctx, q, events.TabsChanged, TabsEvent{ChannelID: uuid(c).String()}); err != nil {
					return err
				}
			}
		}
		b.Bot.Views = in.Views
		var err error
		out, err = h.botFeatures(ctx, q, b.Bot)
		return err
	})
	if taken != "" {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeDomainTaken,
			Detail: "Another app of this workspace already draws links to " + taken + "."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "set features", err)
		return
	}
	h.record(r, b.Bot.WorkspaceID, audit.BotFeaturesChanged, "bot", botID.String(), map[string]any{
		"bot": b.DisplayName, "message_actions": len(out.MessageActions), "link_domains": out.LinkDomains, "views": out.Views,
	})
	httpx.WriteJSON(w, http.StatusOK, out)
}

// cleanFeatures checks a bot's message actions and domains.
func cleanFeatures(in api.BotFeatures) ([]api.MessageActionDef, []string, string) {
	if len(in.MessageActions) > MaxMessageActions {
		return nil, nil, "A bot has up to 5 message actions."
	}
	if len(in.LinkDomains) > MaxLinkDomains {
		return nil, nil, "A bot claims up to 10 domains."
	}
	actions := make([]api.MessageActionDef, 0, len(in.MessageActions))
	seen := map[string]bool{}
	for _, a := range in.MessageActions {
		if !nameRE.MatchString(a.ActionId) || seen[a.ActionId] {
			return nil, nil, "Each message action needs its own id: 1–64 lowercase letters, digits, - or _."
		}
		seen[a.ActionId] = true
		label, ok := cleanLine(a.Label, 40)
		if !ok || label == "" {
			return nil, nil, "A message action's label has 1 to 40 characters."
		}
		description, ok := cleanLine(a.Description, 200)
		if !ok {
			return nil, nil, "A message action's description has up to 200 characters."
		}
		actions = append(actions, api.MessageActionDef{ActionId: a.ActionId, Label: label, Description: description})
	}
	domains := make([]string, 0, len(in.LinkDomains))
	for _, raw := range in.LinkDomains {
		d, ok := cleanDomain(raw)
		if !ok {
			return nil, nil, fmt.Sprintf("%q is not a domain name (like example.com).", raw)
		}
		if !slices.Contains(domains, d) {
			domains = append(domains, d)
		}
	}
	return actions, domains, ""
}

// ListApps implements api.ServerInterface.
func (h *Handlers) ListApps(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	role, ok := h.workspaceRole(w, r, workspaceID, p.User)
	if !ok {
		return
	}
	if role == WorkspaceGuest {
		forbidden(w, r, httpx.CodeForbidden, "Guests do not see the workspace's apps.")
		return
	}
	ctx := r.Context()
	ws := pgUUID(workspaceID)
	bots, err := h.Queries.ListApps(ctx, ws)
	if err != nil {
		h.unavailable(w, r, "list apps", err)
		return
	}
	commands, err := h.Queries.ListWorkspaceCommands(ctx, ws)
	if err != nil {
		h.unavailable(w, r, "list commands", err)
		return
	}
	actions, err := h.Queries.ListWorkspaceMessageActions(ctx, ws)
	if err != nil {
		h.unavailable(w, r, "list actions", err)
		return
	}
	domains, err := h.Queries.ListWorkspaceLinkDomains(ctx, ws)
	if err != nil {
		h.unavailable(w, r, "list domains", err)
		return
	}
	out := make([]api.App, 0, len(bots))
	for _, b := range bots {
		app := api.App{BotId: uuid(b.ID), UserId: uuid(b.UserID), Name: b.DisplayName, Description: b.Description,
			Commands: []api.CommandInfo{}, MessageActions: []api.MessageActionDef{}, LinkDomains: []string{},
			Views: b.Views && b.Interactive}
		for _, c := range commands {
			if c.BotID == b.ID {
				app.Commands = append(app.Commands, api.CommandInfo{Trigger: c.Trigger, Description: c.Description, Hint: c.Hint})
			}
		}
		// Actions and domains work only while the bot takes interactions.
		if b.Interactive {
			for _, a := range actions {
				if a.BotID == b.ID {
					app.MessageActions = append(app.MessageActions, api.MessageActionDef{ActionId: a.ActionID, Label: a.Label, Description: a.Description})
				}
			}
			for _, d := range domains {
				if d.BotID == b.ID {
					app.LinkDomains = append(app.LinkDomains, d.Domain)
				}
			}
		}
		out = append(out, app)
	}
	httpx.WriteJSON(w, http.StatusOK, struct {
		Apps []api.App `json:"apps"`
	}{out})
}

// OpenAppConversation implements api.ServerInterface.
func (h *Handlers) OpenAppConversation(w http.ResponseWriter, r *http.Request, botID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	ctx := r.Context()
	noApp := func() {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: CodeNoApp, Detail: "No such app."})
	}
	b, err := h.Queries.GetBot(ctx, pgUUID(botID))
	if isNoRows(err) || (err == nil && (b.Bot.IsSystem || b.Bot.DisabledAt.Valid)) {
		noApp()
		return
	} else if err != nil {
		h.unavailable(w, r, "get app", err)
		return
	}
	role, ok := h.workspaceRole(w, r, uuid(b.Bot.WorkspaceID), p.User)
	if !ok {
		return
	}
	if role == WorkspaceGuest {
		forbidden(w, r, httpx.CodeForbidden, "Guests do not see the workspace's apps.")
		return
	}
	botUser, err := h.Queries.GetUser(ctx, b.Bot.UserID)
	if err != nil {
		h.unavailable(w, r, "get app", err)
		return
	}
	var dm store.Channel
	err = h.inTx(ctx, func(q *store.Queries) error {
		var err error
		dm, err = botConversation(ctx, q, b.Bot.WorkspaceID, botUser, p.User.ID)
		return err
	})
	if err != nil {
		h.unavailable(w, r, "open conversation", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, struct {
		ChannelID openapi_types.UUID `json:"channel_id"`
	}{uuid(dm.ID)})
}

// messageActionRequest is what an app receives when its message action is used.
type messageActionRequest struct {
	Type        string             `json:"type"`
	ActionID    string             `json:"action_id"`
	Message     actionMessage      `json:"message"`
	User        interactionUser    `json:"user"`
	Channel     interactionChannel `json:"channel"`
	WorkspaceID string             `json:"workspace_id"`
}

// actionMessage is the message a message action was used on.
type actionMessage struct {
	ID        string          `json:"id"`
	Text      string          `json:"text"`
	Author    interactionUser `json:"author"`
	CreatedAt time.Time       `json:"created_at"`
	RootID    string          `json:"root_id,omitempty"`
	Files     []string        `json:"files"`
}

// RunAppMessageAction implements api.ServerInterface.
func (h *Handlers) RunAppMessageAction(w http.ResponseWriter, r *http.Request, channelID, messageID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.RunAppMessageActionJSONBody
	if !decode(w, r, &in) {
		return
	}
	c, _, m, ok := h.message(w, r, channelID, messageID, p.User)
	if !ok || !serverReadable(w, r, c) {
		return
	}
	if m.DeletedAt.Valid || c.ArchivedAt.Valid {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such message."})
		return
	}
	if m.BurnSeconds.Valid {
		badRequest(w, r, "Burn-on-read messages are not sent to apps.")
		return
	}
	if h.timedOut(w, r, c.WorkspaceID, p.User) {
		return
	}
	ctx := r.Context()
	noAction := func() {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: CodeNoApp, Detail: "No such app action."})
	}
	bot, err := h.Queries.GetAppBot(ctx, pgUUID(in.BotId))
	if isNoRows(err) || (err == nil && bot.WorkspaceID != c.WorkspaceID) {
		noAction()
		return
	} else if err != nil {
		h.unavailable(w, r, "get app", err)
		return
	}
	action, err := h.Queries.GetBotMessageAction(ctx, store.GetBotMessageActionParams{BotID: bot.ID, ActionID: in.ActionId})
	if isNoRows(err) {
		noAction()
		return
	} else if err != nil {
		h.unavailable(w, r, "get app action", err)
		return
	}
	msgs := []api.Message{messageAPI(storeMessage(m), m.AuthorName, m.AuthorIsBot)}
	if err := decorate(ctx, h.Queries, p.User.ID, msgs); err != nil {
		h.unavailable(w, r, "read message", err)
		return
	}
	files := make([]string, 0, len(msgs[0].Files))
	for _, f := range msgs[0].Files {
		files = append(files, f.Name)
	}
	am := actionMessage{ID: uuid(m.ID).String(), Text: m.Body, CreatedAt: m.CreatedAt, Files: files,
		Author: interactionUser{ID: uuid(m.AuthorID).String(), Name: m.AuthorName}}
	if m.RootID.Valid {
		am.RootID = uuid(m.RootID).String()
	}
	answer, err := h.callBot(ctx, botTarget{ID: bot.ID, URL: bot.Url, Secret: bot.Secret, Socket: bot.SocketMode}, "message_action", messageActionRequest{
		Type: "message_action", ActionID: action.ActionID, Message: am,
		User:        interactionUser{ID: uuid(p.User.ID).String(), Name: p.User.DisplayName},
		Channel:     interactionChannel{ID: uuid(c.ID).String(), Name: c.Name},
		WorkspaceID: uuid(c.WorkspaceID).String(),
	})
	if err != nil {
		h.botFailed(w, r, err)
		return
	}
	h.answerInteraction(w, r, answer, bot.ID, bot.UserID, p.User, c, m.ID)
}

// ------------------------------------------------------------ link cards ---

// linkSharedRequest is what an app receives for a link to one of its domains.
type linkSharedRequest struct {
	Type        string             `json:"type"`
	URL         string             `json:"url"`
	MessageID   string             `json:"message_id"`
	User        interactionUser    `json:"user"`
	Channel     interactionChannel `json:"channel"`
	WorkspaceID string             `json:"workspace_id"`
}

// linkDomains returns a link's host and its parent domains (two labels or more).
func linkDomains(link string) []string {
	u, err := url.Parse(link)
	if err != nil {
		return nil
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if net.ParseIP(host) != nil {
		return nil
	}
	var out []string
	for strings.Count(host, ".") >= 1 {
		out = append(out, host)
		host = host[strings.Index(host, ".")+1:]
	}
	return out
}

// UnfurlLink offers a message's first link to the app that claims its domain,
// when the app could know of the message (public channels, or ones it is a
// member of); it returns the cards the app drew. ok is false when no app
// drew any: the usual preview is shown.
func (h *Handlers) UnfurlLink(ctx context.Context, message, channel pgtype.UUID, link string) (bot pgtype.UUID, cards []byte, ok bool) {
	domains := linkDomains(link)
	if len(domains) == 0 {
		return bot, nil, false
	}
	m, err := h.Queries.GetLinkMessage(ctx, message)
	if err != nil {
		return bot, nil, false
	}
	b, err := h.Queries.LinkDomainBot(ctx, store.LinkDomainBotParams{WorkspaceID: m.WorkspaceID, Domains: domains})
	if err != nil {
		if !isNoRows(err) {
			h.Log.WarnContext(ctx, "link card lookup failed", "err", err)
		}
		return bot, nil, false
	}
	c, err := h.Queries.GetChannel(ctx, channel)
	if err != nil || c.Encrypted {
		return bot, nil, false
	}
	if c.Visibility == Private || isConversation(c) {
		member, err := h.Queries.IsChannelMember(ctx, store.IsChannelMemberParams{ChannelID: channel, UserID: b.UserID})
		if err != nil || !member {
			return bot, nil, false
		}
	}
	ctx, cancel := context.WithTimeout(ctx, unfurlWait)
	defer cancel()
	body, err := h.askBot(ctx, botTarget{ID: b.ID, URL: b.Url, Secret: b.Secret, Socket: b.SocketMode}, "link_shared", linkSharedRequest{
		Type: "link_shared", URL: link, MessageID: uuid(message).String(),
		User:        interactionUser{ID: uuid(m.AuthorID).String(), Name: m.AuthorName},
		Channel:     interactionChannel{ID: uuid(channel).String(), Name: m.ChannelName},
		WorkspaceID: uuid(m.WorkspaceID).String(),
	})
	if err != nil {
		h.Log.InfoContext(ctx, "app did not draw a link", "err", err)
		return bot, nil, false
	}
	var answer struct {
		Attachments *[]api.Attachment `json:"attachments"`
	}
	if len(strings.TrimSpace(string(body))) == 0 || json.Unmarshal(body, &answer) != nil || answer.Attachments == nil {
		return bot, nil, false
	}
	if len(*answer.Attachments) > MaxUnfurlCards {
		h.Log.InfoContext(ctx, "app drew too many link cards")
		return bot, nil, false
	}
	clean, raw, problem := cleanAttachments(answer.Attachments)
	if problem != "" || len(clean) == 0 {
		h.Log.InfoContext(ctx, "app drew unusable link cards", "problem", problem)
		return bot, nil, false
	}
	// The card belongs to the person's message: no buttons or menus.
	for _, a := range clean {
		if a.Actions != nil && len(*a.Actions) > 0 {
			h.Log.InfoContext(ctx, "app drew link cards with buttons")
			return bot, nil, false
		}
	}
	return b.ID, raw, true
}

// unfurlAPI turns stored link cards into the API's form.
func unfurlAPI(link string, attachments []byte, appUser pgtype.UUID, appName string) *api.Unfurl {
	out := &api.Unfurl{Url: link, AppUserId: uuid(appUser), AppName: appName, Attachments: []api.Attachment{}}
	_ = json.Unmarshal(attachments, &out.Attachments)
	return out
}

// ----------------------------------------------------------------- views ---

// viewSpec is a page an app drew.
type viewSpec struct {
	Text        string           `json:"text"`
	Attachments []api.Attachment `json:"attachments"`
	// Context is home or tab.
	Context string `json:"context"`
}

// viewRequest is what an app receives when its page is opened or used.
type viewRequest struct {
	Type        string             `json:"type"`
	Context     string             `json:"context"`
	ViewID      string             `json:"view_id,omitempty"`
	TabID       string             `json:"tab_id,omitempty"`
	ActionID    string             `json:"action_id,omitempty"`
	Value       string             `json:"value,omitempty"`
	Attachment  int                `json:"attachment,omitempty"`
	User        interactionUser    `json:"user"`
	Channel     interactionChannel `json:"channel"`
	WorkspaceID string             `json:"workspace_id"`
}

// cleanView checks a page an app drew.
func cleanView(v *viewAnswer, kind string) (viewSpec, error) {
	out := viewSpec{Attachments: []api.Attachment{}, Context: kind}
	if text := trimBody(v.Text); text != "" {
		clean, problem := validBody(text)
		if problem != "" {
			return out, fmt.Errorf("%w: %s", errBot, problem)
		}
		out.Text = clean
	}
	if len(v.Attachments) > MaxViewCards {
		return out, fmt.Errorf("%w: a page has up to 10 cards", errBot)
	}
	for start := 0; start < len(v.Attachments); start += MaxAttachments {
		chunk := v.Attachments[start:min(start+MaxAttachments, len(v.Attachments))]
		clean, _, problem := cleanAttachments(&chunk)
		if problem != "" {
			return out, fmt.Errorf("%w: %s", errBot, problem)
		}
		out.Attachments = append(out.Attachments, clean...)
	}
	if out.Text == "" && len(out.Attachments) == 0 {
		return out, fmt.Errorf("%w: an empty page", errBot)
	}
	return out, nil
}

// viewAnswer is a page in an app's answer.
type viewAnswer struct {
	Text        string           `json:"text"`
	Attachments []api.Attachment `json:"attachments"`
}

// OpenAppView implements api.ServerInterface.
func (h *Handlers) OpenAppView(w http.ResponseWriter, r *http.Request, channelID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.OpenAppViewJSONBody
	if !decode(w, r, &in) {
		return
	}
	c, _, ok := h.memberChannel(w, r, channelID, p.User)
	if !ok || !serverReadable(w, r, c) {
		return
	}
	ctx := r.Context()
	noApp := func() {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: CodeNoApp, Detail: "No app page here."})
	}
	kind := "home"
	var botID, tabID pgtype.UUID
	if in.TabId != nil {
		t, err := h.Queries.GetChannelTab(ctx, pgUUID(*in.TabId))
		if isNoRows(err) || (err == nil && (t.ChannelID != c.ID || !t.BotID.Valid)) {
			noApp()
			return
		} else if err != nil {
			h.unavailable(w, r, "get tab", err)
			return
		}
		kind, botID, tabID = "tab", t.BotID, t.ID
	} else {
		other, err := h.appOfConversation(ctx, c, p.User.ID)
		if err != nil {
			h.unavailable(w, r, "find app", err)
			return
		}
		if !other.Valid {
			noApp()
			return
		}
		botID = other
	}
	bot, err := h.Queries.GetAppBot(ctx, botID)
	if isNoRows(err) || (err == nil && (!bot.Views || bot.WorkspaceID != c.WorkspaceID)) {
		noApp()
		return
	} else if err != nil {
		h.unavailable(w, r, "get app", err)
		return
	}
	req := viewRequest{Type: "view_open", Context: kind,
		User:        interactionUser{ID: uuid(p.User.ID).String(), Name: p.User.DisplayName},
		Channel:     interactionChannel{ID: uuid(c.ID).String(), Name: c.Name},
		WorkspaceID: uuid(c.WorkspaceID).String(),
	}
	if tabID.Valid {
		req.TabID = uuid(tabID).String()
	}
	body, err := h.askBot(ctx, botTarget{ID: bot.ID, URL: bot.Url, Secret: bot.Secret, Socket: bot.SocketMode}, "view", req)
	if err != nil {
		h.botFailed(w, r, err)
		return
	}
	var answer struct {
		View *viewAnswer `json:"view"`
	}
	if json.Unmarshal(body, &answer) != nil || answer.View == nil {
		h.botFailed(w, r, fmt.Errorf("%w: no page", errBot))
		return
	}
	spec, err := cleanView(answer.View, kind)
	if err != nil {
		h.botFailed(w, r, err)
		return
	}
	raw, _ := json.Marshal(spec)
	id, err := h.Queries.CreateAppView(ctx, store.CreateAppViewParams{BotID: bot.ID, UserID: p.User.ID, ChannelID: c.ID, TabID: tabID, Spec: raw})
	if err != nil {
		h.unavailable(w, r, "keep page", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, viewAPI(id, bot.ID, bot.DisplayName, spec))
}

func viewAPI(id, bot pgtype.UUID, name string, s viewSpec) api.AppView {
	return api.AppView{Id: uuid(id), BotId: uuid(bot), AppName: name, Text: s.Text, Attachments: s.Attachments}
}

// appOfConversation returns the bot a person's one-to-one conversation is
// with (none when it is not with a bot).
func (h *Handlers) appOfConversation(ctx context.Context, c store.Channel, user pgtype.UUID) (pgtype.UUID, error) {
	if c.Kind != KindDirect {
		return pgtype.UUID{}, nil
	}
	members, err := h.Queries.ListChannelMemberIDs(ctx, c.ID)
	if err != nil {
		return pgtype.UUID{}, err
	}
	for _, m := range members {
		if m == user {
			continue
		}
		b, err := h.Queries.GetBotByUser(ctx, m)
		if isNoRows(err) {
			return pgtype.UUID{}, nil
		}
		return b.ID, err
	}
	return pgtype.UUID{}, nil
}

// RunAppViewAction implements api.ServerInterface.
func (h *Handlers) RunAppViewAction(w http.ResponseWriter, r *http.Request, viewID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	var in api.RunAppViewActionJSONBody
	if !decode(w, r, &in) {
		return
	}
	ctx := r.Context()
	gone := func() {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound,
			Detail: "This page is out of date; open it again."})
	}
	v, err := h.Queries.GetAppView(ctx, store.GetAppViewParams{ID: pgUUID(viewID), UserID: p.User.ID})
	if isNoRows(err) || (err == nil && !v.Views) {
		gone()
		return
	} else if err != nil {
		h.unavailable(w, r, "get page", err)
		return
	}
	c, _, ok := h.memberChannel(w, r, uuid(v.ChannelID), p.User)
	if !ok || !serverReadable(w, r, c) || h.timedOut(w, r, c.WorkspaceID, p.User) {
		return
	}
	if v.TabID.Valid {
		if _, err := h.Queries.GetChannelTab(ctx, v.TabID); isNoRows(err) {
			gone()
			return
		} else if err != nil {
			h.unavailable(w, r, "get tab", err)
			return
		}
	}
	var spec viewSpec
	_ = json.Unmarshal(v.Spec, &spec)
	action, value, problem := pickAction(spec.Attachments, in.Attachment, in.ActionId, in.Value)
	if errors.Is(problem, errNoSuchAction) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such button or menu."})
		return
	} else if problem != nil {
		badRequest(w, r, "Choose one of the menu's options.")
		return
	}
	req := viewRequest{Type: "view_action", Context: spec.Context, ViewID: viewID.String(),
		ActionID: action, Value: value, Attachment: in.Attachment,
		User:        interactionUser{ID: uuid(p.User.ID).String(), Name: p.User.DisplayName},
		Channel:     interactionChannel{ID: uuid(c.ID).String(), Name: c.Name},
		WorkspaceID: uuid(c.WorkspaceID).String(),
	}
	if v.TabID.Valid {
		req.TabID = uuid(v.TabID).String()
	}
	target := botTarget{ID: v.BotID, URL: v.Url, Secret: v.Secret, Socket: v.SocketMode}
	body, err := h.askBot(ctx, target, "view", req)
	if err != nil {
		h.botFailed(w, r, err)
		return
	}
	var answer struct {
		botAnswer
		View *viewAnswer `json:"view"`
	}
	if len(strings.TrimSpace(string(body))) > 0 && json.Unmarshal(body, &answer) != nil {
		h.botFailed(w, r, fmt.Errorf("%w: the answer is not JSON", errBot))
		return
	}
	out := api.InteractionResult{}
	if answer.Text != "" {
		text, ok := cleanText(answer.Text, 2000, true)
		if !ok {
			h.botFailed(w, r, fmt.Errorf("%w: the text is too long", errBot))
			return
		}
		out.Text = &text
	}
	if answer.View != nil {
		next, err := cleanView(answer.View, spec.Context)
		if err != nil {
			h.botFailed(w, r, err)
			return
		}
		raw, _ := json.Marshal(next)
		if err := h.Queries.UpdateAppView(ctx, store.UpdateAppViewParams{ID: v.ID, Spec: raw}); err != nil {
			h.unavailable(w, r, "keep page", err)
			return
		}
		view := viewAPI(v.ID, v.BotID, v.AppName, next)
		out.View = &view
	}
	if answer.Dialog != nil {
		d, err := h.openDialog(ctx, *answer.Dialog, v.BotID, p.User, c, pgtype.UUID{})
		if err != nil {
			h.botFailed(w, r, err)
			return
		}
		out.Dialog = &d
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

var (
	errNoSuchAction = errors.New("no such action")
	errNoOption     = errors.New("not one of the menu's options")
)

// pickAction finds a button or menu on cards and the value it sends.
func pickAction(cards []api.Attachment, card int, id string, chosen *string) (string, string, error) {
	if card < 0 || card >= len(cards) || cards[card].Actions == nil {
		return "", "", errNoSuchAction
	}
	for _, a := range *cards[card].Actions {
		if a.Id != id {
			continue
		}
		switch a.Type {
		case api.AttachmentActionTypeButton:
			if a.Value != nil {
				return a.Id, *a.Value, nil
			}
			return a.Id, "", nil
		case api.AttachmentActionTypeSelect:
			if chosen == nil || !hasOption(a.Options, *chosen) {
				return "", "", errNoOption
			}
			return a.Id, *chosen, nil
		}
	}
	return "", "", errNoSuchAction
}
