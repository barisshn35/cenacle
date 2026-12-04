// SPDX-License-Identifier: AGPL-3.0-only
// What a list view shows (ADR 0070): its filters (all must match) and its
// sort, applied in the app to the list's rows (at most 2,000).
import type { ListColumn, ListItem } from './collab';
import type { components } from '@cenacle/core/api';

export type ListViewConfig = components['schemas']['ListViewConfig'];
export type ListViewFilter = components['schemas']['ListViewFilter'];

/** A row's value for a column id, or its title. */
function valueOf(item: ListItem, column: string): string {
  return column === 'title' ? item.title : (item.values[column] ?? '');
}

/** YYYY-MM-DD of a date in the person's time zone. */
export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function matches(
  item: ListItem,
  f: ListViewFilter,
  columns: ListColumn[],
  self: string,
  today: string,
): boolean {
  // A filter on a column the list no longer has is ignored.
  if (f.column !== 'title' && !columns.some((c) => c.id === f.column)) return true;
  const v = valueOf(item, f.column);
  const want = (f.value ?? '').trim();
  switch (f.op) {
    case 'is':
      return v === want;
    case 'is_not':
      return v !== want;
    case 'contains':
      return v.toLocaleLowerCase().includes(want.toLocaleLowerCase());
    case 'empty':
      return v === '';
    case 'not_empty':
      return v !== '';
    case 'before':
    case 'after': {
      const day = want === 'today' ? today : want;
      if (!v) return false;
      return f.op === 'before' ? v < day : v > day;
    }
    case 'me':
      return v === self;
  }
  return true;
}

/** The rows a view shows, in its order. */
export function viewItems(
  items: ListItem[],
  columns: ListColumn[],
  config: ListViewConfig | undefined,
  self: string,
  now = new Date(),
): ListItem[] {
  const today = isoDay(now);
  const filters = config?.filters ?? [];
  let out = items.filter((i) => filters.every((f) => matches(i, f, columns, self, today)));
  const sort = config?.sort;
  if (sort && (sort.column === 'title' || columns.some((c) => c.id === sort.column))) {
    const kind = columns.find((c) => c.id === sort.column)?.kind;
    const key = (i: ListItem) => valueOf(i, sort.column);
    out = [...out].sort((a, b) => {
      const x = key(a);
      const y = key(b);
      // Rows without a value go last either way.
      if (!x || !y) return x === y ? 0 : x ? -1 : 1;
      const order =
        kind === 'number'
          ? Number(x) - Number(y)
          : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
      return sort.desc ? -order : order;
    });
  }
  return out;
}

/** The weeks (Monday first) of the month around a day, as YYYY-MM-DD. */
export function monthWeeks(year: number, month: number): string[][] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - ((first.getDay() + 6) % 7));
  const weeks: string[][] = [];
  for (let d = new Date(start); weeks.length < 6;) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(isoDay(d));
      d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    }
    weeks.push(week);
    // Stop once the month is over.
    if (d.getMonth() !== month && weeks.length >= 4) break;
  }
  return weeks;
}
