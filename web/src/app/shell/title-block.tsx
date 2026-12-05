// SPDX-License-Identifier: AGPL-3.0-only
import { PencilIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { membersQuery, type Channel } from '../chat/data';
import { useActiveWorkspace } from '../chat/active-workspace';
import { ChannelSettingsDialog } from '../chat/channel-settings';
import { ChannelComplianceDialog } from '../compliance/channel-compliance';
import { classificationsQuery } from '../compliance/compliance';
import { usePeriodLabel } from '../compliance/retention-label';
import { pinsQuery } from '../threads/threads';
import { dateLocale } from '../../i18n/time-format';
import { PANEL_HEADING } from './panel-heading';

/** When a UUIDv7 was made: its first 48 bits are milliseconds since the epoch. */
function createdAt(id: string): Date | null {
  const hex = id.replace(/-/g, '').slice(0, 12);
  const ms = Number.parseInt(hex, 16);
  return id[14] === '7' && Number.isFinite(ms) ? new Date(ms) : null;
}

function Row({
  label,
  children,
  edit,
}: {
  label: string;
  children: ReactNode;
  /** Shown only on the rows the reader may change. */
  edit?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex min-h-7 items-baseline justify-between gap-4 border-b border-rule-soft py-1.5 last:border-b-0">
      <dt className="shrink-0 text-[13px] text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center justify-end gap-1 text-end text-[13px] font-medium">
        <span className="min-w-0 break-words">{children}</span>
        {edit && (
          <button
            type="button"
            aria-label={edit.label}
            onClick={edit.onClick}
            className="hit-target flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <PencilIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
          </button>
        )}
      </dd>
    </div>
  );
}

/**
 * The summary of a channel: its governance read like a statement (owner,
 * classification, retention, members, created, pinned), labels on the left and
 * values set right. Only the rows the reader may change carry a pencil; the
 * channel's own settings open from its title.
 */
export function TitleBlock({ channel }: { channel: Channel }) {
  const { t, i18n } = useTranslation();
  const { admin } = useActiveWorkspace();
  const period = usePeriodLabel();
  const members = useQuery(membersQuery(channel.id)).data;
  const pins = useQuery(pinsQuery(channel.id)).data;
  const classes = useQuery(classificationsQuery(channel.workspace_id)).data;
  const [dialog, setDialog] = useState<'settings' | 'compliance' | null>(null);

  const classId = channel.classification_id ?? classes?.default_id;
  const classification = classId ? classes?.classifications.find((c) => c.id === classId) : null;
  const managers = (members ?? []).filter((m) => m.role === 'manager');
  const created = createdAt(channel.id);
  const compliance = (label: string) =>
    admin ? { label, onClick: () => setDialog('compliance') } : undefined;

  return (
    <section aria-labelledby={`summary-${channel.id}`} className="flex flex-col gap-2">
      <div className="flex items-end gap-2 border-b border-border">
        <h3 id={`summary-${channel.id}`} className={`${PANEL_HEADING} flex-1 border-b-0`}>
          {t('channels.titleBlock.summary')}
        </h3>
        {channel.can_manage && (
          <button
            type="button"
            aria-label={t('channels.settings')}
            onClick={() => setDialog('settings')}
            className="hit-target mb-1.5 flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <PencilIcon aria-hidden className="size-4" strokeWidth={1.75} />
          </button>
        )}
      </div>
      <dl className="flex flex-col">
        <Row label={t('channels.titleBlock.owner')}>
          {managers.length > 0
            ? managers.map((m) => m.user.display_name).join(', ')
            : t('channels.titleBlock.noOwner')}
        </Row>
        <Row
          label={t('channels.titleBlock.classification')}
          edit={compliance(t('channels.titleBlock.editClassification'))}
        >
          {classification ? (
            classification.name
          ) : (
            <span className="font-normal text-muted-foreground">
              {t('channels.titleBlock.none')}
            </span>
          )}
        </Row>
        <Row
          label={t('channels.titleBlock.retention')}
          edit={compliance(t('channels.titleBlock.editRetention'))}
        >
          {channel.retention_days
            ? period(channel.retention_days)
            : t('channels.titleBlock.workspaceRetention')}
        </Row>
        <Row label={t('channels.titleBlock.members')}>{members ? members.length : '…'}</Row>
        <Row label={t('channels.titleBlock.created')}>
          {created
            ? new Intl.DateTimeFormat(dateLocale(i18n.language), { dateStyle: 'medium' }).format(
                created,
              )
            : '—'}
        </Row>
        <Row label={t('channels.titleBlock.pinned')}>{pins ? pins.length : '…'}</Row>
      </dl>
      {channel.retention_days ? (
        <p className="text-[12.5px] leading-[18px] text-muted-foreground">
          {t('channels.titleBlock.retentionNote', { period: period(channel.retention_days) })}
        </p>
      ) : null}
      {dialog === 'settings' && (
        <ChannelSettingsDialog channel={channel} open onOpenChange={() => setDialog(null)} />
      )}
      {dialog === 'compliance' && (
        <ChannelComplianceDialog channel={channel} onClose={() => setDialog(null)} />
      )}
    </section>
  );
}
