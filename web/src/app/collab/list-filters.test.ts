// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { ListColumn, ListItem } from './collab';
import { monthWeeks, viewItems } from './list-filters';

const columns: ListColumn[] = [
  { id: 'status', name: 'Status', kind: 'status' },
  { id: 'owner', name: 'Owner', kind: 'person' },
  { id: 'due', name: 'Due', kind: 'date' },
  { id: 'n', name: 'N', kind: 'number' },
];
const row = (title: string, values: Record<string, string>): ListItem => ({
  id: title,
  list_id: 'l',
  title,
  values,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
});
const items = [
  row('Alpha', { status: 'todo', owner: 'me', due: '2026-12-10', n: '10' }),
  row('beta', { status: 'done', owner: 'me', due: '2026-12-01', n: '9' }),
  row('Gamma', { status: 'doing', owner: 'you', n: '100' }),
  row('delta', {}),
];
const now = new Date(2026, 11, 5);
const titles = (r: ListItem[]) => r.map((i) => i.title);

describe('viewItems', () => {
  it('keeps the rows every filter matches', () => {
    expect(
      titles(
        viewItems(
          items,
          columns,
          {
            filters: [
              { column: 'owner', op: 'me' },
              { column: 'status', op: 'is_not', value: 'done' },
            ],
          },
          'me',
          now,
        ),
      ),
    ).toEqual(['Alpha']);
    expect(
      titles(
        viewItems(
          items,
          columns,
          { filters: [{ column: 'due', op: 'after', value: 'today' }] },
          'me',
          now,
        ),
      ),
    ).toEqual(['Alpha']);
    expect(
      titles(viewItems(items, columns, { filters: [{ column: 'due', op: 'empty' }] }, 'me', now)),
    ).toEqual(['Gamma', 'delta']);
    expect(
      titles(
        viewItems(
          items,
          columns,
          { filters: [{ column: 'title', op: 'contains', value: 'ET' }] },
          'me',
          now,
        ),
      ),
    ).toEqual(['beta']);
  });

  it('ignores filters on columns that are gone', () => {
    expect(
      viewItems(items, columns, { filters: [{ column: 'gone', op: 'is', value: 'x' }] }, 'me', now),
    ).toHaveLength(4);
  });

  it('sorts numbers as numbers, text without case, empty values last', () => {
    expect(titles(viewItems(items, columns, { sort: { column: 'n' } }, 'me', now))).toEqual([
      'beta',
      'Alpha',
      'Gamma',
      'delta',
    ]);
    expect(
      titles(viewItems(items, columns, { sort: { column: 'title', desc: true } }, 'me', now)),
    ).toEqual(['Gamma', 'delta', 'beta', 'Alpha']);
  });
});

describe('monthWeeks', () => {
  it('starts weeks on Monday and covers the month', () => {
    const weeks = monthWeeks(2026, 11); // December 2026 starts on a Tuesday
    expect(weeks[0]![0]).toBe('2026-11-30');
    expect(weeks.flat()).toContain('2026-12-31');
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });
});
