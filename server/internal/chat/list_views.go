// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// List views, row comments and form rows (ADR 0070).
const (
	MaxListViews         = 20
	MaxItemComments      = 500
	CodeListViewsFull    = "list_views_full"
	CodeItemCommentsFull = "item_comments_full"
)

// titleColumn names a row's title where a view names a column.
const titleColumn = "title"

func listViewAPI(v store.ListView, l listRef, user pgtype.UUID) api.ListView {
	out := api.ListView{Id: uuid(v.ID), ListId: uuid(v.ListID), Name: v.Name, Layout: api.ListViewLayout(v.Layout),
		CreatedBy: uuidPtr(v.CreatedBy),
		CanEdit:   canPost(l.channel, l.role) && (v.CreatedBy == user || canManage(l.channel, l.role))}
	_ = json.Unmarshal(v.Config, &out.Config)
	return out
}

// cleanListView checks a view against its list's columns.
func cleanListView(in api.ListViewInput, l listRef) (api.ListViewInput, string) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || !utf8.ValidString(in.Name) || utf8.RuneCountInString(in.Name) > 80 {
		return in, "A view's name has 1 to 80 characters."
	}
	switch in.Layout {
	case api.ListViewInputLayoutTable, api.ListViewInputLayoutBoard, api.ListViewInputLayoutCalendar, api.ListViewInputLayoutGallery:
	default:
		return in, "A view is a table, a board, a calendar or a gallery."
	}
	cfg := api.ListViewConfig{}
	if in.Config != nil {
		cfg = *in.Config
	}
	known := func(id string) bool { _, ok := l.column(id); return ok || id == titleColumn }
	kindOf := func(id string) api.ListColumnKind { c, _ := l.column(id); return c.Kind }
	filters := deref(cfg.Filters)
	if len(filters) > 10 {
		return in, "A view has up to 10 filters."
	}
	for i, f := range filters {
		if !known(f.Column) {
			return in, "A filter names a column the list does not have."
		}
		v := strings.TrimSpace(deref1(f.Value))
		if utf8.RuneCountInString(v) > 200 {
			return in, "A filter's value has up to 200 characters."
		}
		switch f.Op {
		case api.ListViewFilterOpIs, api.ListViewFilterOpIsNot, api.ListViewFilterOpContains:
		case api.ListViewFilterOpEmpty, api.ListViewFilterOpNotEmpty:
			v = ""
		case api.ListViewFilterOpBefore, api.ListViewFilterOpAfter:
			if kindOf(f.Column) != api.ListColumnKindDate {
				return in, "Before and after compare date columns."
			}
			if _, err := time.Parse(time.DateOnly, v); err != nil && v != "today" {
				return in, "Before and after take a date (YYYY-MM-DD) or today."
			}
		case api.ListViewFilterOpMe:
			if kindOf(f.Column) != api.ListColumnKindPerson {
				return in, "“Is me” compares person columns."
			}
			v = ""
		default:
			return in, "Unknown filter."
		}
		filters[i].Value = &v
	}
	if len(filters) > 0 {
		cfg.Filters = &filters
	}
	if cfg.Sort != nil && !known(cfg.Sort.Column) {
		return in, "The view sorts by a column the list does not have."
	}
	if g := deref1(cfg.Group); g != "" {
		if k := kindOf(g); k != api.ListColumnKindStatus && k != api.ListColumnKindSelect {
			return in, "A board groups by a status or choice column."
		}
	}
	if d := deref1(cfg.Date); d != "" && kindOf(d) != api.ListColumnKindDate {
		return in, "A calendar places rows by a date column."
	}
	if in.Layout == api.ListViewInputLayoutCalendar && deref1(cfg.Date) == "" {
		return in, "A calendar needs a date column."
	}
	if in.Layout == api.ListViewInputLayoutBoard && deref1(cfg.Group) == "" {
		return in, "A board needs a status or choice column."
	}
	fields := deref(cfg.Fields)
	if len(fields) > 6 {
		return in, "A gallery shows up to 6 columns."
	}
	for _, f := range fields {
		if _, ok := l.column(f); !ok {
			return in, "A gallery shows columns of the list."
		}
	}
	in.Config = &cfg
	return in, ""
}

// CreateListView implements api.ServerInterface.
func (h *Handlers) CreateListView(w http.ResponseWriter, r *http.Request, listID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	l, ok := h.editableList(w, r, pgUUID(listID), p.User)
	if !ok {
		return
	}
	var in api.ListViewInput
	if !decode(w, r, &in) {
		return
	}
	in, problem := cleanListView(in, l)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	n, err := h.Queries.CountListViews(r.Context(), l.list.ID)
	if err != nil {
		h.unavailable(w, r, "count list views", err)
		return
	}
	if n >= MaxListViews {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeListViewsFull,
			Detail: "A list has up to 20 views; delete one first."})
		return
	}
	raw, _ := json.Marshal(in.Config)
	var v store.ListView
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if v, err = q.CreateListView(r.Context(), store.CreateListViewParams{ListID: l.list.ID, Name: in.Name,
			Layout: string(in.Layout), Config: raw, CreatedBy: p.User.ID}); err != nil {
			return err
		}
		return h.listChanged(r.Context(), q, l)
	})
	if err != nil {
		h.unavailable(w, r, "create list view", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, listViewAPI(v, l, p.User.ID))
}

// editableView loads a view the user may change.
func (h *Handlers) editableView(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.ListView, listRef, bool) {
	v, err := h.Queries.GetListView(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such view."})
		return v, listRef{}, false
	}
	if err != nil {
		h.unavailable(w, r, "get list view", err)
		return v, listRef{}, false
	}
	l, ok := h.changeableList(w, r, v.ListID, user)
	if !ok {
		return v, l, false
	}
	if !listViewAPI(v, l, user.ID).CanEdit {
		forbidden(w, r, httpx.CodeForbidden, "Only who made the view and the channel's managers change it.")
		return v, l, false
	}
	return v, l, true
}

// UpdateListView implements api.ServerInterface.
func (h *Handlers) UpdateListView(w http.ResponseWriter, r *http.Request, viewID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	v, l, ok := h.editableView(w, r, viewID, p.User)
	if !ok {
		return
	}
	var in api.ListViewInput
	if !decode(w, r, &in) {
		return
	}
	in, problem := cleanListView(in, l)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	raw, _ := json.Marshal(in.Config)
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if v, err = q.UpdateListView(r.Context(), store.UpdateListViewParams{ID: v.ID, Name: in.Name, Layout: string(in.Layout), Config: raw}); err != nil {
			return err
		}
		return h.listChanged(r.Context(), q, l)
	})
	if err != nil {
		h.unavailable(w, r, "update list view", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, listViewAPI(v, l, p.User.ID))
}

// DeleteListView implements api.ServerInterface.
func (h *Handlers) DeleteListView(w http.ResponseWriter, r *http.Request, viewID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	v, l, ok := h.editableView(w, r, viewID, p.User)
	if !ok {
		return
	}
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		if err := q.DeleteListView(r.Context(), v.ID); err != nil {
			return err
		}
		return h.listChanged(r.Context(), q, l)
	})
	if err != nil {
		h.unavailable(w, r, "delete list view", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- row comments --------------------------------------------------------------

func itemCommentAPI(k store.ListItemComment, author string, l listRef, user pgtype.UUID) api.ListItemComment {
	mine := k.AuthorID.Valid && k.AuthorID == user && canPost(l.channel, l.role)
	out := api.ListItemComment{Id: uuid(k.ID), ItemId: uuid(k.ItemID), Body: k.Body, CreatedAt: k.CreatedAt,
		EditedAt: timePtr(k.EditedAt), CanEdit: mine, CanDelete: mine || canManage(l.channel, l.role)}
	if k.AuthorID.Valid {
		out.Author = &api.Author{Id: uuid(k.AuthorID), DisplayName: author}
	}
	return out
}

// readableItem loads a row of a list of a channel the user is a member of.
func (h *Handlers) readableItem(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.ListItem, listRef, bool) {
	it, err := h.Queries.GetListItem(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such row."})
		return it, listRef{}, false
	}
	if err != nil {
		h.unavailable(w, r, "get item", err)
		return it, listRef{}, false
	}
	l, ok := h.listFor(w, r, it.ListID, user)
	return it, l, ok && serverReadable(w, r, l.channel)
}

// ListItemComments implements api.ServerInterface.
func (h *Handlers) ListItemComments(w http.ResponseWriter, r *http.Request, itemID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	it, l, ok := h.readableItem(w, r, itemID, p.User)
	if !ok {
		return
	}
	rows, err := h.Queries.ListItemComments(r.Context(), it.ID)
	if err != nil {
		h.unavailable(w, r, "list item comments", err)
		return
	}
	out := make([]api.ListItemComment, len(rows))
	for i, k := range rows {
		out[i] = itemCommentAPI(store.ListItemComment{ID: k.ID, ItemID: k.ItemID, AuthorID: k.AuthorID, Body: k.Body,
			CreatedAt: k.CreatedAt, EditedAt: k.EditedAt}, k.AuthorName, l, p.User.ID)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.ListItemComment{"comments": out})
}

// CreateItemComment implements api.ServerInterface.
func (h *Handlers) CreateItemComment(w http.ResponseWriter, r *http.Request, itemID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	it, l, ok := h.readableItem(w, r, itemID, p.User)
	if !ok {
		return
	}
	var in api.CreateItemCommentJSONBody
	if !decode(w, r, &in) {
		return
	}
	body, ok := cleanCommentBody(w, r, in.Body)
	if !ok {
		return
	}
	n, err := h.Queries.CountItemComments(r.Context(), it.ID)
	if err != nil {
		h.unavailable(w, r, "count item comments", err)
		return
	}
	if n >= MaxItemComments {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeItemCommentsFull,
			Detail: "A row has up to 500 comments."})
		return
	}
	if !h.commentRules(w, r, l.channel, l.role, p.User, l.list.ID, body) {
		return
	}
	var k store.ListItemComment
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if k, err = q.CreateItemComment(r.Context(), store.CreateItemCommentParams{ItemID: it.ID, AuthorID: p.User.ID, Body: body}); err != nil {
			return err
		}
		return h.listChanged(r.Context(), q, l)
	})
	if err != nil {
		h.unavailable(w, r, "create item comment", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, itemCommentAPI(k, p.User.DisplayName, l, p.User.ID))
}

// itemComment loads a comment on a row and the row's list for the user.
func (h *Handlers) itemComment(w http.ResponseWriter, r *http.Request, id openapi_types.UUID, user store.User) (store.ListItemComment, listRef, bool) {
	k, err := h.Queries.GetItemComment(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such comment."})
		return k, listRef{}, false
	}
	if err != nil {
		h.unavailable(w, r, "get item comment", err)
		return k, listRef{}, false
	}
	_, l, ok := h.readableItem(w, r, uuid(k.ItemID), user)
	return k, l, ok
}

// UpdateItemComment implements api.ServerInterface.
func (h *Handlers) UpdateItemComment(w http.ResponseWriter, r *http.Request, commentID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	k, l, ok := h.itemComment(w, r, commentID, p.User)
	if !ok {
		return
	}
	if !itemCommentAPI(k, "", l, p.User.ID).CanEdit {
		forbidden(w, r, httpx.CodeForbidden, "Only its author edits a comment.")
		return
	}
	var in api.UpdateItemCommentJSONBody
	if !decode(w, r, &in) {
		return
	}
	body, ok := cleanCommentBody(w, r, in.Body)
	if !ok || !h.commentRules(w, r, l.channel, l.role, p.User, l.list.ID, body) {
		return
	}
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if k, err = q.EditItemComment(r.Context(), store.EditItemCommentParams{ID: k.ID, Body: body}); err != nil {
			return err
		}
		return h.listChanged(r.Context(), q, l)
	})
	if err != nil {
		h.unavailable(w, r, "edit item comment", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, itemCommentAPI(k, p.User.DisplayName, l, p.User.ID))
}

// DeleteItemComment implements api.ServerInterface.
func (h *Handlers) DeleteItemComment(w http.ResponseWriter, r *http.Request, commentID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	k, l, ok := h.itemComment(w, r, commentID, p.User)
	if !ok {
		return
	}
	if !itemCommentAPI(k, "", l, p.User.ID).CanDelete {
		forbidden(w, r, httpx.CodeForbidden, "Only its author and the channel's managers delete a comment.")
		return
	}
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		if err := q.DeleteItemComment(r.Context(), k.ID); err != nil {
			return err
		}
		return h.listChanged(r.Context(), q, l)
	})
	if err != nil {
		h.unavailable(w, r, "delete item comment", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- forms that add rows ---------------------------------------------------------

// ListWorkspaceLists implements api.ServerInterface.
func (h *Handlers) ListWorkspaceLists(w http.ResponseWriter, r *http.Request, workspaceID openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireWorkspaceAdmin(w, r, workspaceID, p.User, "Only the workspace's owners and admins set up forms.") {
		return
	}
	rows, err := h.Queries.ListWorkspaceLists(r.Context(), pgUUID(workspaceID))
	if err != nil {
		h.unavailable(w, r, "list lists", err)
		return
	}
	out := make([]api.WorkspaceList, len(rows))
	for i, l := range rows {
		out[i] = api.WorkspaceList{Id: uuid(l.ID), Title: l.Title, ChannelId: uuid(l.ChannelID), ChannelName: l.ChannelName, Columns: []api.ListColumn{}}
		_ = json.Unmarshal(l.Columns, &out[i].Columns)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.WorkspaceList{"lists": out})
}

// cleanListTarget checks where a form adds rows: a list of the workspace's
// channels (not encrypted, not conversations), the title field and the
// fields of the columns. nil clears it.
func cleanListTarget(ctx context.Context, q store.Querier, workspace pgtype.UUID, fields []api.FormField, in *api.FormListTarget) ([]byte, string, error) {
	if in == nil {
		return nil, "", nil
	}
	lists, err := q.ListWorkspaceLists(ctx, workspace)
	if err != nil {
		return nil, "", err
	}
	i := slices.IndexFunc(lists, func(l store.ListWorkspaceListsRow) bool { return uuid(l.ID) == in.ListId })
	if i < 0 {
		return nil, "The form adds rows to a list of the workspace's channels.", nil
	}
	var columns []api.ListColumn
	_ = json.Unmarshal(lists[i].Columns, &columns)
	hasField := func(id string) bool {
		return slices.ContainsFunc(fields, func(f api.FormField) bool { return f.Id == id })
	}
	if !hasField(in.Title) {
		return nil, "The row's title comes from a field of the form.", nil
	}
	for col, field := range deref2(in.Columns) {
		if !slices.ContainsFunc(columns, func(c api.ListColumn) bool { return c.Id == col }) || !hasField(field) {
			return nil, "Each column of the list is filled by a field of the form.", nil
		}
	}
	raw, err := json.Marshal(in)
	return raw, "", err
}

func deref2(p *map[string]string) map[string]string {
	if p == nil {
		return nil
	}
	return *p
}

// formRow adds the row a submitted form asks for to its list, as the
// submitter; answers that do not fit their column are left out. vars are
// the answers as workflow variables (form.<id> without the prefix).
func formRow(ctx context.Context, q *store.Queries, f store.Form, vars map[string]string, by store.User) error {
	if len(f.ListTarget) == 0 {
		return nil
	}
	var target api.FormListTarget
	if err := json.Unmarshal(f.ListTarget, &target); err != nil {
		return err
	}
	l, err := q.GetList(ctx, pgUUID(target.ListId))
	if isNoRows(err) {
		return nil // the list was deleted: the form fills nothing
	}
	if err != nil {
		return err
	}
	c, err := q.GetChannel(ctx, l.ChannelID)
	if err != nil || c.Encrypted || c.ArchivedAt.Valid || c.WorkspaceID != f.WorkspaceID {
		return err
	}
	if n, err := q.CountListItems(ctx, l.ID); err != nil || n >= MaxListItems {
		return err
	}
	tab, err := q.GetTabByList(ctx, l.ID)
	if err != nil {
		return err
	}
	ref := listRef{list: l, channel: c, tab: tab}
	_ = json.Unmarshal(l.Columns, &ref.columns)
	title := strings.TrimSpace(vars[target.Title])
	if utf8.RuneCountInString(title) > 500 {
		title = string([]rune(title)[:500])
	}
	if title == "" {
		title = f.Name
	}
	values := map[string]string{}
	for colID, field := range deref2(target.Columns) {
		col, ok := ref.column(colID)
		if !ok {
			continue
		}
		v := strings.TrimSuffix(strings.TrimPrefix(vars[field], "<@"), ">") // a person's mention is their id
		if v, ok := cleanValue(ctx, q, f.WorkspaceID, col, v); ok && v != "" {
			values[colID] = v
		}
	}
	raw, _ := json.Marshal(values)
	assignees, done, due := derived(ref.columns, values)
	it, err := q.CreateListItem(ctx, store.CreateListItemParams{ListID: l.ID, Title: title, Values: raw,
		Assignees: assignees, Done: done, Due: due, CreatedBy: by.ID})
	if err != nil {
		return err
	}
	if err := emit(ctx, q, events.ListChanged, ListEvent{ChannelID: uuid(c.ID).String(), ListID: uuid(l.ID).String()}); err != nil {
		return err
	}
	return listRowTriggered(ctx, q, ref, it, by, "added")
}
