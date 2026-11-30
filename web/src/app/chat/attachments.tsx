// SPDX-License-Identifier: AGPL-3.0-only
import { CardChart } from './card-chart';
import { cn } from '@cenacle/ui/lib/utils';
import { CardActions } from './interactions';
import type { Result } from './interactions-state';
import type { components } from '@cenacle/core/api';
import { MessageBody } from './markdown/message-body';
import { CallSummaryCard } from '../calls/summary';
import { summaryOf } from '../calls/summary-data';

type Attachment = components['schemas']['Attachment'];

const STRIPE: Record<NonNullable<Attachment['color']>, string> = {
  neutral: 'border-s-attachment-stripe-default',
  info: 'border-s-attachment-stripe-info',
  success: 'border-s-attachment-stripe-success',
  warning: 'border-s-attachment-stripe-warning',
  danger: 'border-s-attachment-stripe-danger',
};

/**
 * Cards under a message (issues, alerts from bots). The stripe color only
 * repeats what the card says: meaning is never in the color alone.
 */
export function Attachments({
  items,
  selfId,
  message,
  view,
}: {
  items: Attachment[];
  selfId: string;
  /** The message the cards are in: their buttons and menus work there only. */
  message?: { id: string; channel_id: string };
  /** Or the app page they are on, and what to do with the app's answer. */
  view?: { id: string; onResult: (r: Result) => void };
}) {
  const endpoint = message
    ? `/api/channels/${message.channel_id}/messages/${message.id}/actions`
    : view && `/api/app-views/${view.id}/actions`;
  // An automatic reply and an AI agent's answer are marked on the message itself, not as cards.
  const cards = items.filter((a) => !a.auto_reply && !a.ai_answer);
  if (cards.length === 0) return null;
  return (
    <div className="mt-1 flex max-w-xl flex-col gap-1.5">
      {cards.map((a, i) =>
        summaryOf(a) ? (
          <CallSummaryCard key={i} summary={summaryOf(a)!} />
        ) : (
          <article
            key={i}
            data-testid="attachment"
            className={cn(
              'rounded-md border border-s-4 bg-card px-3 py-2 text-sm',
              STRIPE[a.color ?? 'neutral'],
            )}
          >
            {a.title &&
              (a.title_link ? (
                <a
                  href={a.title_link}
                  target="_blank"
                  rel="noopener noreferrer nofollow ugc"
                  className="font-semibold text-accent-brand underline-offset-2 hover:underline"
                  data-target-exempt
                >
                  {a.title}
                </a>
              ) : (
                <p className="font-semibold">{a.title}</p>
              ))}
            {a.text && <MessageBody body={a.text} mentions={[]} selfId={selfId} />}
            {a.fields && a.fields.length > 0 && (
              <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1">
                {a.fields.map((f, j) => (
                  <div key={j} className={f.short ? 'col-span-1' : 'col-span-2'}>
                    <dt className="text-xs font-medium text-muted-foreground">{f.title}</dt>
                    <dd className="whitespace-pre-wrap">{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {a.chart && <CardChart chart={a.chart} />}
            {a.footer && <p className="mt-1 text-xs text-muted-foreground">{a.footer}</p>}
            {endpoint && a.actions && a.actions.length > 0 && (
              <CardActions
                endpoint={endpoint}
                index={i}
                actions={a.actions}
                onResult={view?.onResult}
              />
            )}
          </article>
        ),
      )}
    </div>
  );
}
