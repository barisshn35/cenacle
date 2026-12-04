-- name: ListChannelTabs :many
SELECT * FROM channel_tabs WHERE channel_id = @channel_id ORDER BY position, id;

-- name: GetChannelTab :one
SELECT * FROM channel_tabs WHERE id = @id;

-- name: GetTabByCanvas :one
SELECT * FROM channel_tabs WHERE canvas_id = @canvas_id;

-- name: GetTabByList :one
SELECT * FROM channel_tabs WHERE list_id = @list_id;

-- name: CountChannelTabs :one
SELECT count(*)::int FROM channel_tabs WHERE channel_id = @channel_id;

-- name: CreateChannelTab :one
INSERT INTO channel_tabs (channel_id, kind, title, url, canvas_id, list_id, bot_id, position, created_by)
VALUES (@channel_id, @kind, @title, sqlc.narg(url), sqlc.narg(canvas_id), sqlc.narg(list_id), sqlc.narg(bot_id),
        (SELECT coalesce(max(position), -1) + 1 FROM channel_tabs WHERE channel_id = @channel_id),
        @created_by)
RETURNING *;

-- name: RenameChannelTab :one
UPDATE channel_tabs SET title = @title, url = coalesce(sqlc.narg(url), url)
WHERE id = @id
RETURNING *;

-- name: SetChannelTabPosition :exec
UPDATE channel_tabs SET position = @position WHERE id = @id;

-- name: DeleteChannelTab :exec
DELETE FROM channel_tabs WHERE id = @id;

-- name: CreateCanvas :one
INSERT INTO canvases (channel_id, body, updated_by, created_by, doc_id) VALUES (@channel_id, @body, @updated_by, @updated_by, @doc_id)
RETURNING *;

-- name: CreatePage :one
-- CreatePage adds a page under a canvas of the same tab, after its last one.
INSERT INTO canvases (channel_id, body, updated_by, created_by, doc_id, parent_id, root_id, title, position)
VALUES (@channel_id, @body, @user_id, @user_id, @doc_id, @parent_id, @root_id, @title,
    (SELECT coalesce(max(p.position), 0) + 1 FROM canvases p WHERE p.parent_id = @parent_id))
RETURNING *;

-- name: ListPages :many
-- ListPages lists the pages under a tab's canvas, in order.
SELECT id, parent_id, title, position, created_by, updated_at FROM canvases
WHERE root_id = @root_id
ORDER BY position, id;

-- name: CountPages :one
SELECT count(*)::int FROM canvases WHERE root_id = @root_id;

-- name: UpdatePage :exec
UPDATE canvases SET title = coalesce(sqlc.narg(title), title), parent_id = coalesce(sqlc.narg(parent_id), parent_id),
    position = coalesce(sqlc.narg(position), position)
WHERE id = @id AND root_id IS NOT NULL;

-- name: DeletePage :exec
-- DeletePage deletes a page with the pages under it and their documents.
WITH RECURSIVE sub AS (
    SELECT c.id FROM canvases c WHERE c.id = @id AND c.root_id IS NOT NULL
    UNION ALL
    SELECT c.id FROM canvases c JOIN sub ON c.parent_id = sub.id
), gone AS (
    DELETE FROM canvases c WHERE c.id IN (SELECT sub.id FROM sub) RETURNING c.doc_id
)
DELETE FROM docs d WHERE d.id IN (SELECT gone.doc_id FROM gone);

-- name: ListWorkspacePages :many
-- ListWorkspacePages lists the canvases and pages of a person's channels in a
-- workspace, the latest changed first, optionally by a part of their title.
SELECT v.id, v.parent_id, v.root_id, coalesce(v.title, t.title)::text AS title, v.updated_at,
       t.id AS tab_id, c.id AS channel_id, c.name AS channel_name, c.kind AS channel_kind
FROM canvases v
JOIN channel_tabs t ON t.canvas_id = coalesce(v.root_id, v.id)
JOIN channel_members cm ON cm.channel_id = v.channel_id AND cm.user_id = @user_id
JOIN channels c ON c.id = v.channel_id
WHERE c.workspace_id = @workspace_id AND NOT c.encrypted
  AND (sqlc.narg(query)::text IS NULL OR strpos(lower(coalesce(v.title, t.title)), lower(sqlc.narg(query)::text)) > 0)
ORDER BY v.updated_at DESC
LIMIT 300;

-- name: ListCanvasTemplates :many
SELECT k.*, coalesce(u.display_name, '')::text AS author_name
FROM canvas_templates k LEFT JOIN users u ON u.id = k.created_by
WHERE k.workspace_id = @workspace_id
ORDER BY lower(k.name), k.id;

-- name: CountCanvasTemplates :one
SELECT count(*)::int FROM canvas_templates WHERE workspace_id = @workspace_id;

-- name: GetCanvasTemplate :one
SELECT * FROM canvas_templates WHERE id = @id;

-- name: CreateCanvasTemplate :one
INSERT INTO canvas_templates (workspace_id, name, description, body, created_by)
VALUES (@workspace_id, @name, @description, @body, @created_by)
RETURNING *;

-- name: UpdateCanvasTemplate :one
UPDATE canvas_templates SET name = @name, description = @description, body = @body, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: DeleteCanvasTemplate :exec
DELETE FROM canvas_templates WHERE id = @id;

-- name: GetCanvas :one
SELECT c.*, coalesce(u.display_name, '') AS updated_by_name
FROM canvases c
LEFT JOIN users u ON u.id = c.updated_by
WHERE c.id = @id;

-- name: GetCanvasByDoc :one
SELECT * FROM canvases WHERE doc_id = @doc_id;

-- name: ReplaceCanvas :one
-- ReplaceCanvas writes a new body over the version it was replaced from and
-- gives the canvas a new, empty shared document (ADR 0068); no row means the
-- canvas changed in between.
UPDATE canvases SET body = @body, version = version + 1, updated_by = @user_id, updated_at = now(), doc_id = @doc_id
WHERE id = @id AND version = @version
RETURNING id;

-- name: MoveDocVersions :exec
UPDATE doc_versions SET doc_id = @to_doc WHERE doc_id = @from_doc;

-- name: DeleteDoc :exec
DELETE FROM docs WHERE id = @id;

-- name: SetCanvasFromSnapshot :exec
-- SetCanvasFromSnapshot keeps a canvas's text as of its document's latest snapshot.
UPDATE canvases SET body = left(@body::text, 200000), version = version + 1 WHERE doc_id = @doc_id;

-- name: TouchCanvas :exec
-- TouchCanvas records who changed a canvas last, at most every ten seconds per person.
UPDATE canvases SET updated_by = @user_id, updated_at = now()
WHERE doc_id = @doc_id AND (updated_by IS DISTINCT FROM @user_id OR updated_at < now() - interval '10 seconds');

-- name: DeleteCanvas :exec
-- DeleteCanvas deletes a tab's canvas with its pages and their documents.
WITH gone AS (DELETE FROM canvases c WHERE c.id = @id OR c.root_id = @id RETURNING c.doc_id)
DELETE FROM docs d WHERE d.id IN (SELECT gone.doc_id FROM gone);

-- name: ListCanvasComments :many
SELECT k.*, coalesce(u.display_name, '')::text AS author_name, coalesce(r.display_name, '')::text AS resolved_by_name
FROM canvas_comments k
LEFT JOIN users u ON u.id = k.author_id
LEFT JOIN users r ON r.id = k.resolved_by
WHERE k.canvas_id = @canvas_id
ORDER BY k.id
LIMIT 1000;

-- name: CountCanvasComments :one
SELECT count(*)::int FROM canvas_comments WHERE canvas_id = @canvas_id;

-- name: GetCanvasComment :one
SELECT * FROM canvas_comments WHERE id = @id;

-- name: CreateCanvasComment :one
INSERT INTO canvas_comments (canvas_id, parent_id, author_id, body, quote, anchor)
VALUES (@canvas_id, sqlc.narg(parent_id), @author_id, @body, @quote, sqlc.narg(anchor))
RETURNING *;

-- name: EditCanvasComment :exec
UPDATE canvas_comments SET body = @body, edited_at = now() WHERE id = @id;

-- name: ResolveCanvasComment :exec
UPDATE canvas_comments SET resolved_by = sqlc.narg(user_id),
    resolved_at = CASE WHEN sqlc.narg(user_id)::uuid IS NULL THEN NULL ELSE now() END
WHERE id = @id;

-- name: DeleteCanvasComment :exec
DELETE FROM canvas_comments WHERE id = @id;

-- name: CreateList :one
INSERT INTO lists (channel_id, columns, board_column) VALUES (@channel_id, @columns, sqlc.narg(board_column))
RETURNING *;

-- name: GetList :one
SELECT * FROM lists WHERE id = @id;

-- name: UpdateList :one
UPDATE lists SET columns = @columns, board_column = sqlc.narg(board_column), updated_at = now()
WHERE id = @id
RETURNING *;

-- name: DeleteList :exec
DELETE FROM lists WHERE id = @id;

-- name: ListListItems :many
SELECT * FROM list_items WHERE list_id = @list_id ORDER BY position, id;

-- name: ListItemCommentCounts :many
SELECT c.item_id, count(*)::int AS comments
FROM list_item_comments c JOIN list_items i ON i.id = c.item_id
WHERE i.list_id = @list_id
GROUP BY c.item_id;

-- name: ListListViews :many
SELECT * FROM list_views WHERE list_id = @list_id ORDER BY position, id;

-- name: CountListViews :one
SELECT count(*)::int FROM list_views WHERE list_id = @list_id;

-- name: GetListView :one
SELECT * FROM list_views WHERE id = @id;

-- name: CreateListView :one
INSERT INTO list_views (list_id, name, layout, config, created_by, position)
VALUES (@list_id, @name, @layout, @config, @created_by,
    (SELECT coalesce(max(v.position), 0) + 1 FROM list_views v WHERE v.list_id = @list_id))
RETURNING *;

-- name: UpdateListView :one
UPDATE list_views SET name = @name, layout = @layout, config = @config, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: DeleteListView :exec
DELETE FROM list_views WHERE id = @id;

-- name: ListItemComments :many
SELECT k.*, coalesce(u.display_name, '')::text AS author_name
FROM list_item_comments k LEFT JOIN users u ON u.id = k.author_id
WHERE k.item_id = @item_id
ORDER BY k.id
LIMIT 500;

-- name: CountItemComments :one
SELECT count(*)::int FROM list_item_comments WHERE item_id = @item_id;

-- name: GetItemComment :one
SELECT * FROM list_item_comments WHERE id = @id;

-- name: CreateItemComment :one
INSERT INTO list_item_comments (item_id, author_id, body) VALUES (@item_id, @author_id, @body)
RETURNING *;

-- name: EditItemComment :one
UPDATE list_item_comments SET body = @body, edited_at = now() WHERE id = @id
RETURNING *;

-- name: DeleteItemComment :exec
DELETE FROM list_item_comments WHERE id = @id;

-- name: CountListItems :one
SELECT count(*)::int FROM list_items WHERE list_id = @list_id;

-- name: GetListItem :one
SELECT * FROM list_items WHERE id = @id;

-- name: CreateListItem :one
INSERT INTO list_items (list_id, title, "values", position, assignees, done, due, created_by)
VALUES (@list_id, @title, @values, (SELECT coalesce(max(position), 0) + 1 FROM list_items WHERE list_id = @list_id),
        @assignees, @done, sqlc.narg(due), @created_by)
RETURNING *;

-- name: UpdateListItem :one
UPDATE list_items SET title = @title, "values" = @values, position = @position, assignees = @assignees,
    done = @done, due = sqlc.narg(due), updated_at = now(),
    updated_by = coalesce(sqlc.narg(updated_by), updated_by)
WHERE id = @id
RETURNING *;

-- name: DeleteListItem :exec
DELETE FROM list_items WHERE id = @id;

-- name: ListAssignedItems :many
-- ListAssignedItems returns the open list rows assigned to a person in the
-- channels of a workspace they belong to, the soonest due first.
SELECT i.*, t.id AS tab_id, t.title AS list_title, ch.id AS channel_id, ch.name AS channel_name
FROM list_items i
JOIN channel_tabs t ON t.list_id = i.list_id
JOIN channels ch ON ch.id = t.channel_id
JOIN channel_members m ON m.channel_id = ch.id AND m.user_id = @user_id
WHERE ch.workspace_id = @workspace_id AND ch.archived_at IS NULL
  AND NOT i.done AND i.assignees @> ARRAY[@user_id::uuid]
ORDER BY i.due NULLS LAST, i.id
LIMIT 200;

-- name: SetListItemPosition :exec
UPDATE list_items SET position = @position WHERE id = @id;

-- name: ListWorkspaceLists :many
-- ListWorkspaceLists lists the lists of a workspace's channels a form may
-- add rows to: not conversations, not encrypted, not archived.
SELECT l.id, t.title, c.id AS channel_id, c.name AS channel_name, l.columns
FROM lists l
JOIN channel_tabs t ON t.list_id = l.id
JOIN channels c ON c.id = l.channel_id
WHERE c.workspace_id = @workspace_id AND NOT c.encrypted AND c.archived_at IS NULL
  AND c.kind NOT IN ('direct', 'group')
ORDER BY lower(c.name), t.position
LIMIT 500;
