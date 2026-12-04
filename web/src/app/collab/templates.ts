// SPDX-License-Identifier: AGPL-3.0-only
// The built-in canvas templates (ADR 0069), written in the person's language.
import type { CanvasTemplate } from './collab';

export const BUILTIN_TEMPLATES = [
  'meeting',
  'brief',
  'decision',
  'retro',
  'weekly',
  'runbook',
  'onboarding',
] as const;

/** blank, builtin:<key>, or a workspace template's id. */
export type TemplateChoice = string;

/** The text a choice starts a canvas with. */
export function templateBody(
  choice: TemplateChoice,
  templates: CanvasTemplate[] | undefined,
  t: (key: string) => string,
): string {
  if (choice === 'blank') return '';
  if (choice.startsWith('builtin:')) return t(`collab.templates.builtin.${choice.slice(8)}.body`);
  return templates?.find((k) => k.id === choice)?.body ?? '';
}
