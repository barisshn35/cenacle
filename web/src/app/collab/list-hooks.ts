// SPDX-License-Identifier: AGPL-3.0-only
// What the list's layouts share: who is in the workspace, and changing rows.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError } from '@cenacle/core/api';
import { showUndoToast } from '@cenacle/ui/components/undo-toast';
import { useActiveWorkspace } from '../chat/active-workspace';
import { workspaceMembersQuery } from '../chat/workspaces';
import {
  applyItem,
  createItem,
  deleteItem,
  updateItem,
  type ItemList,
  type ListItem,
} from './collab';

export const control =
  'min-h-target w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm outline-none hover:border-input focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:hover:border-transparent';

export function useNames() {
  const ws = useActiveWorkspace().id;
  const members = useQuery({ ...workspaceMembersQuery(ws ?? ''), enabled: !!ws }).data ?? [];
  const people = members.filter((m) => !m.user.is_bot).map((m) => m.user);
  return { people, name: (id: string) => people.find((p) => p.id === id)?.display_name ?? '' };
}

export function useRowActions(list: ItemList) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: ['list', list.id] });
  const failed = (err: unknown) =>
    toast.error((err instanceof ApiError && err.problem.detail) || t('collab.list.changeFailed'));
  return {
    change: (item: ListItem, change: Parameters<typeof updateItem>[1]) =>
      updateItem(item.id, change)
        .then((updated) => {
          applyItem(queryClient, updated);
          if (change.before || change.to_end) void reload();
        })
        .catch(failed),
    add: (title: string, values: Record<string, string> = {}) =>
      createItem(list.id, title, values).then(reload).catch(failed),
    remove: (item: ListItem) =>
      deleteItem(item.id)
        .then(() => {
          void reload();
          showUndoToast({
            message: t('collab.list.deleted', { title: item.title }),
            onUndo: () => void createItem(list.id, item.title, item.values).then(reload),
          });
        })
        .catch(failed),
  };
}
