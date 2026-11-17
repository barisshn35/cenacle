// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/chat"
)

// Administrative roles (ADR 0060): parts of the system console for people
// who are not instance administrators, and nothing more.
func TestAdminRoles(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	ctx := context.Background()
	admin := s.admin()
	viewer := s.user("ar-v", "Viewer")
	helpdesk := s.user("ar-h", "Helpdesk")
	officer := s.user("ar-o", "Officer")
	plain := s.user("ar-p", "Plain")
	member := s.user("ar-m", "Member")

	var list struct{ Roles []api.AdminRole }
	if res := s.call(http.MethodGet, "/api/admin/roles", admin, nil, &list); res.StatusCode != http.StatusOK || len(list.Roles) != 3 {
		t.Fatalf("roles = %d %+v", res.StatusCode, list.Roles)
	}
	builtin := map[api.AdminRoleKey]api.AdminRole{}
	for _, r := range list.Roles {
		if !r.Builtin || r.Key == nil {
			t.Errorf("seeded role = %+v", r)
			continue
		}
		builtin[*r.Key] = r
	}
	hold := func(r api.AdminRole, users []string, groups []string) int {
		ids := []string{}
		for _, u := range users {
			ids = append(ids, s.userID(u))
		}
		return s.call(http.MethodPut, "/api/admin/roles/"+r.Id.String(), admin, map[string]any{
			"name": r.Name, "description": r.Description, "permissions": r.Permissions, "user_ids": ids, "groups": groups,
		}, nil).StatusCode
	}
	if st := hold(builtin[api.Viewer], []string{viewer}, nil); st != http.StatusOK {
		t.Fatalf("viewer = %d", st)
	}
	if st := hold(builtin[api.ComplianceOfficer], []string{officer}, nil); st != http.StatusOK {
		t.Fatalf("officer = %d", st)
	}
	// A role held through a directory group.
	if _, err := s.pool.Exec(ctx, "INSERT INTO user_groups (user_id, group_name) VALUES ($1, 'IT Helpdesk')", pg(t, s.userID(helpdesk))); err != nil {
		t.Fatal(err)
	}
	if st := hold(builtin[api.UserManager], nil, []string{"it helpdesk"}); st != http.StatusOK {
		t.Fatalf("user manager = %d", st)
	}

	// Viewers read the console and change nothing; roles stay with administrators.
	if res := s.call(http.MethodGet, "/api/admin/overview", viewer, nil, nil); res.StatusCode != http.StatusOK {
		t.Errorf("viewer overview = %d", res.StatusCode)
	}
	if res := s.call(http.MethodGet, "/api/admin/mail-server", viewer, nil, nil); res.StatusCode != http.StatusOK {
		t.Errorf("viewer mail server = %d", res.StatusCode)
	}
	if status, code := problemCode(t, s, http.MethodPut, "/api/banner", viewer, map[string]any{"text": "x", "level": "info"}); status != http.StatusForbidden || code != auth.CodeAdminMissing {
		t.Errorf("viewer banner = %d %s", status, code)
	}
	if status, _ := problemCode(t, s, http.MethodGet, "/api/admin/audit", viewer, nil); status != http.StatusForbidden {
		t.Errorf("viewer audit = %d", status)
	}
	for _, who := range []string{viewer, helpdesk, officer} {
		if status, _ := problemCode(t, s, http.MethodGet, "/api/admin/roles", who, nil); status != http.StatusForbidden {
			t.Errorf("a role holder lists roles: %d", status)
		}
		if status, _ := problemCode(t, s, http.MethodPost, "/api/admin/roles", who, map[string]any{"name": "Mine", "permissions": []string{"settings.manage"}}); status != http.StatusForbidden {
			t.Errorf("a role holder makes a role: %d", status)
		}
	}
	if status, _ := problemCode(t, s, http.MethodGet, "/api/admin/overview", plain, nil); status != http.StatusForbidden {
		t.Errorf("no role = %d", status)
	}

	// User managers sign people out, never those who administer.
	if res := s.call(http.MethodDelete, "/api/admin/users/"+s.userID(member)+"/sessions", helpdesk, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("sign out a member = %d", res.StatusCode)
	}
	for _, target := range []string{admin, officer} {
		if status, code := problemCode(t, s, http.MethodDelete, "/api/admin/users/"+s.userID(target)+"/sessions", helpdesk, nil); status != http.StatusForbidden || code != chat.CodeAdminTarget {
			t.Errorf("sign out an administrator = %d %s", status, code)
		}
	}
	if status, _ := problemCode(t, s, http.MethodGet, "/api/admin/users/"+s.userID(admin)+"/export", officer, nil); status != http.StatusForbidden {
		t.Errorf("officer exports an administrator = %d", status)
	}

	// Built-in roles keep their name and permissions and stay.
	v := builtin[api.Viewer]
	if status, code := problemCode(t, s, http.MethodPut, "/api/admin/roles/"+v.Id.String(), admin, map[string]any{
		"name": v.Name, "description": v.Description, "permissions": []string{"console.view", "settings.manage"},
	}); status != http.StatusBadRequest || code != chat.CodeBuiltinRole {
		t.Errorf("widen a built-in = %d %s", status, code)
	}
	if status, code := problemCode(t, s, http.MethodDelete, "/api/admin/roles/"+v.Id.String(), admin, nil); status != http.StatusBadRequest || code != chat.CodeBuiltinRole {
		t.Errorf("remove a built-in = %d %s", status, code)
	}

	// A role of one's own: the session says what it gives.
	var made api.AdminRole
	if res := s.call(http.MethodPost, "/api/admin/roles", admin, map[string]any{
		"name": "Workspace makers", "permissions": []string{"workspaces.create"}, "user_ids": []string{s.userID(plain)},
	}, &made); res.StatusCode != http.StatusCreated || len(made.Members) != 1 {
		t.Fatalf("create = %d %+v", res.StatusCode, made)
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/admin/roles", admin, map[string]any{"name": "Viewer", "permissions": []string{"console.view"}}); status != http.StatusConflict || code != chat.CodeRoleExists {
		t.Errorf("same name = %d %s", status, code)
	}
	if status, _ := problemCode(t, s, http.MethodPost, "/api/admin/roles", admin, map[string]any{"name": "Roles", "permissions": []string{"roles.manage"}}); status != http.StatusBadRequest {
		t.Errorf("an unknown permission = %d", status)
	}
	var session api.Session
	s.call(http.MethodGet, "/api/session", plain, nil, &session)
	if !session.Permissions.CreateWorkspaces || session.Permissions.SystemAdmin == nil || *session.Permissions.SystemAdmin ||
		session.Permissions.Admin == nil || len(*session.Permissions.Admin) != 1 {
		t.Errorf("session = %+v", session.Permissions)
	}
	if res := s.call(http.MethodPost, "/api/workspaces", plain, map[string]string{"name": "Plain's"}, nil); res.StatusCode != http.StatusCreated {
		t.Errorf("create a workspace = %d", res.StatusCode)
	}
	s.call(http.MethodGet, "/api/session", admin, nil, &session)
	if session.Permissions.Admin == nil || len(*session.Permissions.Admin) != len(auth.AdminPermissions) || !*session.Permissions.SystemAdmin {
		t.Errorf("administrator's session = %+v", session.Permissions)
	}
	if res := s.call(http.MethodDelete, "/api/admin/roles/"+made.Id.String(), admin, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete = %d", res.StatusCode)
	}
	if status, _ := problemCode(t, s, http.MethodPost, "/api/workspaces", plain, map[string]string{"name": "Again"}); status != http.StatusForbidden {
		t.Errorf("after the role = %d", status)
	}

	// Erased people hold no role; every change is audited.
	viewerID := s.userID(viewer)
	if _, err := s.pool.Exec(ctx, "SELECT erase_user_traces($1)", pg(t, viewerID)); err != nil {
		t.Fatal(err)
	}
	if n := s.count(`SELECT count(*) FROM admin_role_members WHERE user_id = $1`, viewerID); n != 0 {
		t.Error("an erased person keeps a role")
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action = 'instance.admin_role_changed'`); n != 5 {
		t.Errorf("audit = %d", n)
	}
}
