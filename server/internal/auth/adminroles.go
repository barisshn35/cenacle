// SPDX-License-Identifier: AGPL-3.0-only

package auth

import (
	"context"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Administrative permissions (ADR 0060): the parts of the system console a
// role gives. Instance administrators (users.is_admin) hold all of them and
// alone manage roles; nobody else may.
const (
	// AdminView reads the console: overview, people, workspaces, bots, settings.
	AdminView        = "console.view"
	AdminSessions    = "users.sessions"
	AdminData        = "users.data"
	AdminWorkspaces  = "workspaces.create"
	AdminBots        = "bots.manage"
	AdminSettings    = "settings.manage"
	AdminSecurity    = "security.manage"
	AdminAudit       = "audit.manage"
	CodeAdminMissing = "admin_permission"
)

// AdminPermissions are all of them, in order.
var AdminPermissions = []string{
	AdminView, AdminSessions, AdminData, AdminWorkspaces, AdminBots, AdminSettings, AdminSecurity, AdminAudit,
}

// AdminSource is what AdminPermissionsOf reads.
type AdminSource interface {
	AdminPermissionsOf(ctx context.Context, userID pgtype.UUID) ([]string, error)
}

// AdminPermissionsOf is what a person may do in the system console: all for
// instance administrators, else what their roles give (theirs, or their
// directory groups').
func AdminPermissionsOf(ctx context.Context, q AdminSource, u store.User) ([]string, error) {
	if u.IsAdmin {
		return slices.Clone(AdminPermissions), nil
	}
	if u.IsBot {
		return []string{}, nil
	}
	return q.AdminPermissionsOf(ctx, u.ID)
}

// RequireAdmin answers 403 unless the user holds one of perms (none: only
// instance administrators), from a network the session policy lets
// administer.
func RequireAdmin(w http.ResponseWriter, r *http.Request, p Principal, q AdminSource, perms ...string) bool {
	// Tokens never administer, whoever made them (ADR 0061).
	if p.Delegated != nil || p.Bot != nil || p.Assistant != nil {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusForbidden, Code: CodeAdminToken,
			Detail: "The administration is not available with a token; sign in to Cenacle for it."})
		return false
	}
	allowed := p.User.IsAdmin
	if !allowed && len(perms) > 0 {
		held, err := AdminPermissionsOf(r.Context(), q, p.User)
		if err != nil {
			httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusServiceUnavailable, Code: httpx.CodeUnavailable,
				Detail: "The administrative roles cannot be read right now."})
			return false
		}
		allowed = slices.ContainsFunc(perms, func(perm string) bool { return slices.Contains(held, perm) })
	}
	if !allowed {
		code, detail := httpx.CodeForbidden, "Only instance administrators do this."
		if len(perms) > 0 {
			code, detail = CodeAdminMissing, "Your administrative roles do not allow this."
		}
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusForbidden, Code: code, Detail: detail})
		return false
	}
	if !p.AdminNetwork {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusForbidden, Code: CodeAdminNetwork,
			Detail: "The administration is not available from this network."})
		return false
	}
	return true
}
