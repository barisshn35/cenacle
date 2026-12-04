// SPDX-License-Identifier: AGPL-3.0-only
// A row's value in its column, edited in place.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { STATUSES, type ListColumn, type ListItem } from './collab';
import { control, useNames } from './list-hooks';

/** A text field that saves when it loses focus (or on Enter). */
export function CommitInput({
  value,
  onCommit,
  ...props
}: Omit<React.ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: string;
  onCommit: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    // Someone else changed it.
    setShown(value);
    setText(value);
  }
  const commit = () => {
    if (text.trim() !== value) onCommit(text.trim());
  };
  return (
    <input
      {...props}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

export function Cell({
  column,
  item,
  label,
  disabled,
  onChange,
}: {
  column: ListColumn;
  item: ListItem;
  label: string;
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  const { people } = useNames();
  const value = item.values[column.id] ?? '';
  const common = { 'aria-label': label, disabled, className: control };
  switch (column.kind) {
    case 'checkbox':
      return (
        <input
          type="checkbox"
          aria-label={label}
          disabled={disabled}
          checked={value === 'true'}
          onChange={(e) => onChange(e.target.checked ? 'true' : '')}
          className="size-4 accent-primary"
        />
      );
    case 'status':
    case 'select':
    case 'person': {
      const options: [string, string][] =
        column.kind === 'status'
          ? STATUSES.map((s) => [s, t(`collab.status.${s}`)])
          : column.kind === 'person'
            ? people.map((p) => [p.id, p.display_name])
            : (column.options ?? []).map((o) => [o, o]);
      return (
        <select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      );
    }
    case 'date':
      return (
        <input {...common} type="date" value={value} onChange={(e) => onChange(e.target.value)} />
      );
    case 'number':
      return <CommitInput {...common} inputMode="decimal" value={value} onCommit={onChange} />;
    default:
      return <CommitInput {...common} value={value} maxLength={2000} onCommit={onChange} />;
  }
}
