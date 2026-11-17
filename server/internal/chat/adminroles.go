// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Administrative roles (ADR 0060): instance administrators give parts of the
// system console (auth.AdminPermissions) to people and directory groups.
// Only instance administrators manage roles, so no role can give itself
// more; the permission checks are auth.RequireAdmin.

const (
	CodeAdminTarget = "admin_target"
	CodeRoleExists  = "role_exists"
	CodeRoleLimit   = "role_limit"
	CodeBuiltinRole = "builtin_role"

	MaxAdminRoles = 50
)

// roleInput is a role as sent, checked.
type roleInput struct {
	name, description string
	permissions       []string
	users             []pgtype.UUID
	groups            []string
}

// sortPermissions puts permissions in the order of auth.AdminPermissions, so
// equal sets compare equal.
func sortPermissions(perms []string) {
	slices.SortFunc(perms, func(a, b string) int {
		return slices.Index(auth.AdminPermissions, a) - slices.Index(auth.AdminPermissions, b)
	})
}

func cleanRole(in api.AdminRoleInput) (roleInput, string) {
	out := roleInput{name: strings.TrimSpace(in.Name), description: strings.TrimSpace(deref1(in.Description)),
		permissions: []string{}, users: []pgtype.UUID{}, groups: []string{}}
	switch {
	case out.name == "" || utf8.RuneCountInString(out.name) > 80:
		return out, "A role's name has 1 to 80 characters."
	case utf8.RuneCountInString(out.description) > 300:
		return out, "A role's description has up to 300 characters."
	}
	for _, perm := range in.Permissions {
		if !slices.Contains(auth.AdminPermissions, string(perm)) {
			return out, "Unknown permission " + string(perm) + "."
		}
		if !slices.Contains(out.permissions, string(perm)) {
			out.permissions = append(out.permissions, string(perm))
		}
	}
	if len(out.permissions) == 0 {
		return out, "A role gives at least one permission."
	}
	sortPermissions(out.permissions)
	if in.UserIds != nil {
		if len(*in.UserIds) > 500 {
			return out, "A role has up to 500 people (directory groups hold more)."
		}
		for _, id := range *in.UserIds {
			out.users = append(out.users, pgUUID(id))
		}
	}
	if in.Groups != nil {
		if len(*in.Groups) > 100 {
			return out, "A role has up to 100 directory groups."
		}
		for _, g := range *in.Groups {
			g = strings.ToLower(strings.TrimSpace(g))
			if g == "" || utf8.RuneCountInString(g) > 256 {
				return out, "A group's name has 1 to 256 characters."
			}
			if !slices.Contains(out.groups, g) {
				out.groups = append(out.groups, g)
			}
		}
	}
	return out, ""
}

// rolesAPI gives the roles with who holds them.
func (h *Handlers) rolesAPI(r *http.Request, only pgtype.UUID) ([]api.AdminRole, error) {
	ctx := r.Context()
	rows, err := h.Queries.ListAdminRoles(ctx)
	if err != nil {
		return nil, err
	}
	members, err := h.Queries.ListAdminRoleMembers(ctx)
	if err != nil {
		return nil, err
	}
	groups, err := h.Queries.ListAdminRoleGroups(ctx)
	if err != nil {
		return nil, err
	}
	out := []api.AdminRole{}
	for _, role := range rows {
		if only.Valid && role.ID != only {
			continue
		}
		a := api.AdminRole{Id: uuid(role.ID), Name: role.Name, Description: role.Description,
			Builtin: role.Key.Valid, Members: []api.Person{}, Groups: []string{},
			Permissions: make([]api.AdminPermission, len(role.Permissions))}
		if role.Key.Valid {
			key := api.AdminRoleKey(role.Key.String)
			a.Key = &key
		}
		for i, perm := range role.Permissions {
			a.Permissions[i] = api.AdminPermission(perm)
		}
		for _, m := range members {
			if m.RoleID == role.ID {
				a.Members = append(a.Members, api.Person{Id: uuid(m.ID), DisplayName: m.DisplayName, Email: m.Email})
			}
		}
		for _, g := range groups {
			if g.RoleID == role.ID {
				a.Groups = append(a.Groups, g.GroupName)
			}
		}
		out = append(out, a)
	}
	return out, nil
}

// ListAdminRoles implements api.ServerInterface.
func (h *Handlers) ListAdminRoles(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p) {
		return
	}
	roles, err := h.rolesAPI(r, pgtype.UUID{})
	if err != nil {
		h.unavailable(w, r, "list roles", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string][]api.AdminRole{"roles": roles})
}

// setHolders replaces who holds a role, in the transaction of its change.
func setHolders(r *http.Request, q *store.Queries, role pgtype.UUID, in roleInput) error {
	ctx := r.Context()
	if err := q.ClearAdminRoleMembers(ctx, role); err != nil {
		return err
	}
	if err := q.AddAdminRoleMembers(ctx, store.AddAdminRoleMembersParams{RoleID: role, UserIds: in.users}); err != nil {
		return err
	}
	if err := q.ClearAdminRoleGroups(ctx, role); err != nil {
		return err
	}
	return q.AddAdminRoleGroups(ctx, store.AddAdminRoleGroupsParams{RoleID: role, GroupNames: in.groups})
}

// answerRole audits a role's change and answers with it.
func (h *Handlers) answerRole(w http.ResponseWriter, r *http.Request, p auth.Principal, id pgtype.UUID, change string, status int) {
	roles, err := h.rolesAPI(r, id)
	if err != nil || len(roles) != 1 {
		h.unavailable(w, r, "get role", err)
		return
	}
	role := roles[0]
	people := make([]string, len(role.Members))
	for i, m := range role.Members {
		people[i] = m.Id.String()
	}
	h.Audit.Record(r.Context(), audit.Event{Actor: p.User.ID, Action: audit.AdminRoleChanged, IP: p.IP,
		TargetType: "admin_role", TargetID: role.Id.String(), Detail: map[string]any{
			"change": change, "name": role.Name, "permissions": role.Permissions, "people": people, "groups": role.Groups,
		}})
	httpx.WriteJSON(w, status, role)
}

// CreateAdminRole implements api.ServerInterface.
func (h *Handlers) CreateAdminRole(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p) {
		return
	}
	var in api.AdminRoleInput
	if !decode(w, r, &in) {
		return
	}
	role, problem := cleanRole(in)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	n, err := h.Queries.CountAdminRoles(r.Context())
	if err != nil {
		h.unavailable(w, r, "count roles", err)
		return
	}
	if n >= MaxAdminRoles {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRoleLimit, Detail: "An instance has up to 50 roles."})
		return
	}
	var made store.AdminRole
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		var err error
		if made, err = q.CreateAdminRole(r.Context(), store.CreateAdminRoleParams{
			Name: role.name, Description: role.description, Permissions: role.permissions,
		}); err != nil {
			return err
		}
		return setHolders(r, q, made.ID, role)
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRoleExists, Detail: "A role has this name already."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "create role", err)
		return
	}
	h.answerRole(w, r, p, made.ID, "created", http.StatusCreated)
}

// adminRole loads a role for an instance administrator.
func (h *Handlers) adminRole(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) (auth.Principal, store.AdminRole, bool) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p) {
		return p, store.AdminRole{}, false
	}
	role, err := h.Queries.GetAdminRole(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such role."})
		return p, role, false
	}
	if err != nil {
		h.unavailable(w, r, "get role", err)
		return p, role, false
	}
	return p, role, true
}

// UpdateAdminRole implements api.ServerInterface.
func (h *Handlers) UpdateAdminRole(w http.ResponseWriter, r *http.Request, roleID openapi_types.UUID) {
	p, current, ok := h.adminRole(w, r, roleID)
	if !ok {
		return
	}
	var in api.AdminRoleInput
	if !decode(w, r, &in) {
		return
	}
	role, problem := cleanRole(in)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	sortPermissions(current.Permissions)
	if current.Key.Valid && (role.name != current.Name || role.description != current.Description ||
		!slices.Equal(role.permissions, current.Permissions)) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusBadRequest, Code: CodeBuiltinRole,
			Detail: "A built-in role keeps its name, description and permissions; who holds it may change."})
		return
	}
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		if current.Key.Valid {
			if err := q.TouchAdminRole(r.Context(), current.ID); err != nil {
				return err
			}
		} else if _, err := q.UpdateAdminRole(r.Context(), store.UpdateAdminRoleParams{
			ID: current.ID, Name: role.name, Description: role.description, Permissions: role.permissions,
		}); err != nil {
			return err
		}
		return setHolders(r, q, current.ID, role)
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeRoleExists, Detail: "A role has this name already."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "update role", err)
		return
	}
	h.answerRole(w, r, p, current.ID, "updated", http.StatusOK)
}

// DeleteAdminRole implements api.ServerInterface.
func (h *Handlers) DeleteAdminRole(w http.ResponseWriter, r *http.Request, roleID openapi_types.UUID) {
	p, role, ok := h.adminRole(w, r, roleID)
	if !ok {
		return
	}
	if role.Key.Valid {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusBadRequest, Code: CodeBuiltinRole,
			Detail: "A built-in role cannot be removed; take its holders away instead."})
		return
	}
	if _, err := h.Queries.DeleteAdminRole(r.Context(), role.ID); err != nil && !isNoRows(err) {
		h.unavailable(w, r, "delete role", err)
		return
	}
	h.Audit.Record(r.Context(), audit.Event{Actor: p.User.ID, Action: audit.AdminRoleChanged, IP: p.IP,
		TargetType: "admin_role", TargetID: uuid(role.ID).String(),
		Detail: map[string]any{"change": "deleted", "name": role.Name, "permissions": role.Permissions}})
	w.WriteHeader(http.StatusNoContent)
}
