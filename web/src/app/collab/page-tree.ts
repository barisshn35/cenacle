// SPDX-License-Identifier: AGPL-3.0-only
// The pages of a canvas tab as a tree (ADR 0069).
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { pagesQuery, type CanvasPage, type Tab } from './collab';

/** Pages go five levels below their tab's canvas (the server says so too). */
export const MAX_DEPTH = 5;

export interface PageTree {
  rootId: string;
  pages: CanvasPage[];
  byId: Map<string, CanvasPage>;
  children: (parent: string) => CanvasPage[];
  /** The canvases from the tab's down to this one. */
  path: (id: string) => CanvasPage[];
  depth: (id: string) => number;
  under: (id: string, page: string) => boolean;
}

export function usePageTree(tab: Tab): PageTree | null {
  const root = tab.canvas_id ?? '';
  const query = useQuery({ ...pagesQuery(root), enabled: !!root });
  return useMemo(() => {
    if (!query.data) return null;
    const { pages } = query.data;
    const byId = new Map(pages.map((p) => [p.id, p]));
    const kids = new Map<string, CanvasPage[]>();
    for (const p of pages) kids.set(p.parent_id, [...(kids.get(p.parent_id) ?? []), p]);
    const path = (id: string) => {
      const out: CanvasPage[] = [];
      for (let p = byId.get(id); p && out.length <= pages.length; p = byId.get(p.parent_id)) {
        out.unshift(p);
      }
      return out;
    };
    return {
      rootId: root,
      pages,
      byId,
      children: (parent) => kids.get(parent) ?? [],
      path,
      depth: (id) => path(id).length,
      under: (id, page) => path(id).some((p) => p.id === page),
    };
  }, [query.data, root]);
}
