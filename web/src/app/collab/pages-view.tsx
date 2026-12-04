// SPDX-License-Identifier: AGPL-3.0-only
// Pages (ADR 0069): the canvases and pages of one's channels in the
// workspace, the workspace's wiki within the channels' access rules.
import { useDeferredValue, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { FileTextIcon, SearchIcon } from 'lucide-react';
import { ApiError } from '@cenacle/core/api';
import { ErrorState } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { useActiveWorkspace } from '../chat/active-workspace';
import { channelsQuery } from '../chat/data';
import { sinceText } from '../profile/format';
import { workspacePagesQuery, type WorkspacePage } from './collab';

export function PagesView() {
  const { t, i18n } = useTranslation();
  const id = useId();
  const ws = useActiveWorkspace().id ?? '';
  const [q, setQ] = useState('');
  const query = useDeferredValue(q.trim());
  const pages = useQuery({ ...workspacePagesQuery(ws, query), enabled: !!ws });
  const channels = useQuery(channelsQuery).data;
  // Conversations are named after the people in them on this side.
  const nameOf = (p: WorkspacePage) =>
    channels?.find((c) => c.id === p.channel_id)?.name ?? p.channel_name;
  const groups = new Map<string, WorkspacePage[]>();
  for (const p of pages.data ?? [])
    groups.set(p.channel_id, [...(groups.get(p.channel_id) ?? []), p]);
  const titleOf = (p: WorkspacePage) =>
    p.root_id && p.root_id !== p.parent_id
      ? pages.data?.find((x) => x.id === p.parent_id)?.title
      : undefined;

  return (
    <div className="flex flex-col gap-4 max-sm:px-4">
      <div className="relative max-w-md">
        <label htmlFor={id} className="sr-only">
          {t('collab.pagesView.search')}
        </label>
        <SearchIcon
          aria-hidden
          className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          strokeWidth={1.75}
        />
        <Input
          id={id}
          type="search"
          value={q}
          maxLength={80}
          placeholder={t('collab.pagesView.search')}
          onChange={(e) => setQ(e.target.value)}
          className="ps-8"
        />
      </div>
      {pages.isPending ? (
        <Skeleton className="h-24" />
      ) : pages.isError ? (
        <ErrorState
          problem={pages.error instanceof ApiError ? pages.error.problem : { status: 500 }}
        />
      ) : groups.size === 0 ? (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          {query ? t('collab.pagesView.noMatch') : t('collab.pagesView.empty')}
        </p>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          {[...groups.entries()].map(([channelId, list]) => (
            <section key={channelId} aria-labelledby={`${id}-${channelId}`}>
              <h2
                id={`${id}-${channelId}`}
                className="mb-1 text-xs font-medium tracking-wide text-muted-foreground"
              >
                {nameOf(list[0]!)}
              </h2>
              <ul className="flex flex-col">
                {list.map((p) => (
                  <li key={p.id}>
                    <Link
                      to="/c/$channelId"
                      params={{ channelId: p.channel_id }}
                      search={{ tab: p.tab_id, page: p.root_id ? p.id : undefined }}
                      className="flex min-h-target items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover"
                    >
                      <FileTextIcon
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{p.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          {titleOf(p)
                            ? t('collab.pagesView.under', {
                                title: titleOf(p),
                                when: sinceText(new Date(p.updated_at), i18n.language),
                              })
                            : sinceText(new Date(p.updated_at), i18n.language)}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
