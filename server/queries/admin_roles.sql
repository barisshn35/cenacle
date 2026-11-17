-- Administrative roles (ADR 0060).

-- name: AdminPermissionsOf :one
-- The permissions of the roles a person holds, themselves or by a directory group.
SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}')::text[]
FROM admin_roles r, unnest(r.permissions) AS p
WHERE EXISTS (SELECT 1 FROM admin_role_members m WHERE m.role_id = r.id AND m.user_id = @user_id)
   OR EXISTS (SELECT 1 FROM admin_role_groups g JOIN user_groups ug ON lower(ug.group_name) = g.group_name
              WHERE g.role_id = r.id AND ug.user_id = @user_id);

-- name: ListAdminRoles :many
SELECT * FROM admin_roles ORDER BY key IS NULL, created_at;

-- name: CountAdminRoles :one
SELECT count(*) FROM admin_roles;

-- name: GetAdminRole :one
SELECT * FROM admin_roles WHERE id = $1;

-- name: CreateAdminRole :one
INSERT INTO admin_roles (name, description, permissions) VALUES (@name, @description, @permissions)
ON CONFLICT (name) DO NOTHING
RETURNING *;

-- name: UpdateAdminRole :one
UPDATE admin_roles r SET name = @name, description = @description, permissions = @permissions, updated_at = now()
WHERE r.id = @id AND NOT EXISTS (SELECT 1 FROM admin_roles o WHERE o.name = @name AND o.id <> @id)
RETURNING *;

-- name: TouchAdminRole :exec
UPDATE admin_roles SET updated_at = now() WHERE id = $1;

-- name: DeleteAdminRole :one
DELETE FROM admin_roles WHERE id = $1 AND key IS NULL RETURNING *;

-- name: ListAdminRoleMembers :many
SELECT m.role_id, u.id, u.display_name, u.email FROM admin_role_members m JOIN users u ON u.id = m.user_id
ORDER BY lower(u.display_name), u.id;

-- name: ListAdminRoleGroups :many
SELECT * FROM admin_role_groups ORDER BY group_name;

-- name: ClearAdminRoleMembers :exec
DELETE FROM admin_role_members WHERE role_id = $1;

-- name: AddAdminRoleMembers :exec
INSERT INTO admin_role_members (role_id, user_id)
SELECT @role_id, u.id FROM users u WHERE u.id = ANY(@user_ids::uuid[]) AND NOT u.is_bot
ON CONFLICT DO NOTHING;

-- name: ClearAdminRoleGroups :exec
DELETE FROM admin_role_groups WHERE role_id = $1;

-- name: AddAdminRoleGroups :exec
INSERT INTO admin_role_groups (role_id, group_name)
SELECT @role_id, g FROM unnest(@group_names::text[]) AS g
ON CONFLICT DO NOTHING;
