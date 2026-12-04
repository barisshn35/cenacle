// SPDX-License-Identifier: AGPL-3.0-only
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { apiFetch, type components } from '@cenacle/core/api';

export type Tab = components['schemas']['Tab'];
export type TabInput = components['schemas']['TabInput'];
export type Canvas = components['schemas']['Canvas'];
export type ListColumn = components['schemas']['ListColumn'];
export type ListInput = components['schemas']['ListInput'];
export type ListItem = components['schemas']['ListItem'];
export type ListValues = components['schemas']['ListValues'];
export type ItemList = components['schemas']['ItemList'];
export type AssignedItem = components['schemas']['AssignedItem'];

/** The values of a status column, in order. */
export const STATUSES = ['todo', 'doing', 'done'] as const;

const json = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

// --- tabs ------------------------------------------------------------------------

export const tabsQuery = (channelId: string) =>
  queryOptions({
    queryKey: ['tabs', channelId],
    queryFn: () => apiFetch<{ tabs: Tab[] }>(`/api/channels/${channelId}/tabs`).then((r) => r.tabs),
  });

export const createTab = (channelId: string, input: TabInput) =>
  apiFetch<Tab>(`/api/channels/${channelId}/tabs`, json(input));
export const updateTab = (
  id: string,
  change: { title?: string; url?: string; position?: number },
) => apiFetch<Tab>(`/api/tabs/${id}`, json(change, 'PATCH'));
export const deleteTab = (id: string) => apiFetch<void>(`/api/tabs/${id}`, { method: 'DELETE' });

// --- canvases ----------------------------------------------------------------------

export const canvasQuery = (id: string) =>
  queryOptions({
    queryKey: ['canvas', id],
    queryFn: () => apiFetch<Canvas>(`/api/canvases/${id}`),
  });

export type CanvasComment = components['schemas']['CanvasComment'];
export type ListViewDef = components['schemas']['ListView'];
export type ListViewInput = components['schemas']['ListViewInput'];
export type ListItemComment = components['schemas']['ListItemComment'];
export type WorkspaceList = components['schemas']['WorkspaceList'];

// --- list views, row comments (ADR 0070) ------------------------------------------------

export const createListView = (listId: string, input: ListViewInput) =>
  apiFetch<ListViewDef>(`/api/lists/${listId}/views`, json(input));
export const updateListView = (id: string, input: ListViewInput) =>
  apiFetch<ListViewDef>(`/api/list-views/${id}`, json(input, 'PUT'));
export const deleteListView = (id: string) =>
  apiFetch<void>(`/api/list-views/${id}`, { method: 'DELETE' });

export const itemCommentsQuery = (itemId: string) =>
  queryOptions({
    queryKey: ['item-comments', itemId],
    queryFn: () =>
      apiFetch<{ comments: ListItemComment[] }>(`/api/list-items/${itemId}/comments`).then(
        (r) => r.comments,
      ),
  });
export const createItemComment = (itemId: string, body: string) =>
  apiFetch<ListItemComment>(`/api/list-items/${itemId}/comments`, json({ body }));
export const updateItemComment = (id: string, body: string) =>
  apiFetch<ListItemComment>(`/api/list-item-comments/${id}`, json({ body }, 'PATCH'));
export const deleteItemComment = (id: string) =>
  apiFetch<void>(`/api/list-item-comments/${id}`, { method: 'DELETE' });

/** The lists a form may add rows to (workspace admins). */
export const workspaceListsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: ['workspace-lists', workspaceId],
    queryFn: () =>
      apiFetch<{ lists: WorkspaceList[] }>(`/api/workspaces/${workspaceId}/lists`).then(
        (r) => r.lists,
      ),
  });
export type CanvasPage = components['schemas']['CanvasPage'];
export type WorkspacePage = components['schemas']['WorkspacePage'];
export type CanvasTemplate = components['schemas']['CanvasTemplate'];
export type CanvasTemplateInput = components['schemas']['CanvasTemplateInput'];

// --- pages and templates (ADR 0069) ---------------------------------------------------

/** The pages of the tab a canvas belongs to. */
export const pagesQuery = (canvasId: string) =>
  queryOptions({
    queryKey: ['canvas-pages', canvasId],
    queryFn: () =>
      apiFetch<{ root_id: string; pages: CanvasPage[] }>(`/api/canvases/${canvasId}/pages`),
  });
export const createPage = (parentId: string, input: { title: string; body?: string }) =>
  apiFetch<Canvas>(`/api/canvases/${parentId}/pages`, json(input));
export const updatePage = (
  id: string,
  input: { title?: string; parent_id?: string; position?: number },
) => apiFetch<Canvas>(`/api/canvases/${id}`, json(input, 'PATCH'));
export const deletePage = (id: string) =>
  apiFetch<void>(`/api/canvases/${id}`, { method: 'DELETE' });

export const workspacePagesQuery = (workspaceId: string, q: string) =>
  queryOptions({
    queryKey: ['workspace-pages', workspaceId, q],
    queryFn: () =>
      apiFetch<{ pages: WorkspacePage[] }>(
        `/api/workspaces/${workspaceId}/pages${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      ).then((r) => r.pages),
  });

export const templatesQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: ['canvas-templates', workspaceId],
    queryFn: () =>
      apiFetch<{ templates: CanvasTemplate[] }>(
        `/api/workspaces/${workspaceId}/canvas-templates`,
      ).then((r) => r.templates),
    staleTime: 60_000,
  });
export const createTemplate = (workspaceId: string, input: CanvasTemplateInput) =>
  apiFetch<CanvasTemplate>(`/api/workspaces/${workspaceId}/canvas-templates`, json(input));
export const deleteTemplate = (id: string) =>
  apiFetch<void>(`/api/canvas-templates/${id}`, { method: 'DELETE' });
export type DocVersion = components['schemas']['DocVersion'];

export const commentsQuery = (canvasId: string) =>
  queryOptions({
    queryKey: ['canvas-comments', canvasId],
    queryFn: () =>
      apiFetch<{ comments: CanvasComment[] }>(`/api/canvases/${canvasId}/comments`).then(
        (r) => r.comments,
      ),
  });
export const createComment = (
  canvasId: string,
  input: { body: string; parent_id?: string; quote?: string; anchor?: string },
) => apiFetch<CanvasComment>(`/api/canvases/${canvasId}/comments`, json(input));
export const updateComment = (id: string, input: { body?: string; resolved?: boolean }) =>
  apiFetch<CanvasComment>(`/api/canvas-comments/${id}`, json(input, 'PATCH'));
export const deleteComment = (id: string) =>
  apiFetch<void>(`/api/canvas-comments/${id}`, { method: 'DELETE' });

export const versionsQuery = (docId: string) =>
  queryOptions({
    queryKey: ['doc-versions', docId],
    queryFn: () =>
      apiFetch<{ versions: DocVersion[] }>(`/api/docs/${docId}/versions`).then((r) => r.versions),
  });
export const getVersion = (docId: string, versionId: string) =>
  apiFetch<DocVersion & { text: string }>(`/api/docs/${docId}/versions/${versionId}`);

// --- lists -------------------------------------------------------------------------

export const listQuery = (id: string) =>
  queryOptions({
    queryKey: ['list', id],
    queryFn: () => apiFetch<ItemList>(`/api/lists/${id}`),
  });

export const updateList = (id: string, input: ListInput) =>
  apiFetch<ItemList>(`/api/lists/${id}`, json(input, 'PUT'));
export const createItem = (listId: string, title: string, values: ListValues = {}) =>
  apiFetch<ListItem>(`/api/lists/${listId}/items`, json({ title, values }));
export const updateItem = (
  id: string,
  change: { title?: string; values?: ListValues; before?: string; to_end?: boolean },
) => apiFetch<ListItem>(`/api/list-items/${id}`, json(change, 'PATCH'));
export const deleteItem = (id: string) =>
  apiFetch<void>(`/api/list-items/${id}`, { method: 'DELETE' });

export const assignedQuery = (workspaceId: string | undefined) =>
  queryOptions({
    queryKey: ['assigned', workspaceId],
    queryFn: () =>
      apiFetch<{ items: AssignedItem[] }>(`/api/workspaces/${workspaceId}/assigned-items`).then(
        (r) => r.items,
      ),
    enabled: !!workspaceId,
  });

/** Puts a row into a list as cached (a change of one's own, before the event). */
export function applyItem(queryClient: QueryClient, item: ListItem) {
  queryClient.setQueryData<ItemList>(['list', item.list_id], (l) =>
    l ? { ...l, items: l.items.map((i) => (i.id === item.id ? item : i)) } : l,
  );
}

// --- realtime ------------------------------------------------------------------------

/** Applies tabs.changed, canvas.updated, canvas.comments and list.changed. */
export function applyCollabEvent(queryClient: QueryClient, type: string, data: unknown) {
  switch (type) {
    case 'tabs.changed': {
      const { channel_id } = data as { channel_id: string };
      void queryClient.invalidateQueries({ queryKey: ['tabs', channel_id] });
      return true;
    }
    case 'canvas.updated': {
      // Its kept text changed (a snapshot), or its document was replaced.
      const { canvas_id } = data as { canvas_id: string };
      void queryClient.invalidateQueries({ queryKey: ['canvas', canvas_id] });
      return true;
    }
    case 'canvas.pages': {
      void queryClient.invalidateQueries({ queryKey: ['canvas-pages'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-pages'] });
      return true;
    }
    case 'canvas.comments': {
      const { canvas_id } = data as { canvas_id: string };
      void queryClient.invalidateQueries({ queryKey: ['canvas-comments', canvas_id] });
      return true;
    }
    case 'list.changed': {
      const { list_id } = data as { list_id: string };
      void queryClient.invalidateQueries({ queryKey: ['list', list_id] });
      void queryClient.invalidateQueries({ queryKey: ['item-comments'] });
      void queryClient.invalidateQueries({ queryKey: ['assigned'] });
      return true;
    }
  }
  return false;
}
