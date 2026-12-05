// SPDX-License-Identifier: AGPL-3.0-only
// Workflow templates (ADR 0071): working examples written in the person's
// language. They only fill the editor; the admin chooses the channels,
// lists, forms and people, and saves.
import type { WorkflowInput } from './automation';

export const WORKFLOW_TEMPLATES = [
  'welcome',
  'approval',
  'reminder',
  'formToList',
  'rowDone',
] as const;
export type WorkflowTemplate = (typeof WORKFLOW_TEMPLATES)[number];

export function workflowTemplate(key: WorkflowTemplate, t: (key: string) => string): WorkflowInput {
  const text = (k: string) => t(`automation.templates.${key}.${k}`);
  const base = { name: text('name'), description: text('description'), enabled: true };
  switch (key) {
    case 'welcome':
      return {
        ...base,
        trigger: { kind: 'member_joined', channel_id: null },
        steps: [{ id: 'greet', kind: 'message', text: text('message') }],
      };
    case 'approval':
      return {
        ...base,
        trigger: { kind: 'manual' },
        steps: [
          { id: 'ask', kind: 'approval', text: text('request'), approvers: [] },
          {
            id: 'check',
            kind: 'branch',
            condition: { left: '{{approval.status}}', op: 'equals', right: 'approved' },
            then: 'yes',
            else: 'no',
          },
          { id: 'yes', kind: 'dm', text: text('approved') },
          { id: 'end', kind: 'stop' },
          { id: 'no', kind: 'dm', text: text('rejected') },
        ],
      };
    case 'reminder':
      return {
        ...base,
        trigger: {
          kind: 'schedule',
          channel_id: null,
          schedule: {
            every: 'weekday',
            time: '09:30',
            time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        },
        steps: [{ id: 'remind', kind: 'message', text: text('message') }],
      };
    case 'formToList':
      return {
        ...base,
        trigger: { kind: 'form_submitted' },
        steps: [
          { id: 'file', kind: 'list_row', text: text('title'), values: {} },
          { id: 'thank', kind: 'dm', text: text('thanks') },
        ],
      };
    case 'rowDone':
      return {
        ...base,
        trigger: { kind: 'list_row', on: 'done', channel_id: null },
        steps: [{ id: 'tell', kind: 'message', text: text('message') }],
      };
  }
}
