// SPDX-License-Identifier: AGPL-3.0-only
// Canvas templates (ADR 0069): built-in ones in the person's language, and
// the workspace's own; a canvas or a page starts from one.
import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2Icon } from 'lucide-react';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import { ConfirmDialog } from '@cenacle/ui/components/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Input } from '@cenacle/ui/components/input';
import { Label } from '@cenacle/ui/components/label';
import { cn } from '@cenacle/ui/lib/utils';
import { toast } from 'sonner';
import { createTemplate, deleteTemplate, templatesQuery, type CanvasTemplate } from './collab';
import { BUILTIN_TEMPLATES, type TemplateChoice } from './templates';

function Choice({
  name,
  value,
  checked,
  title,
  description,
  onChange,
  action,
}: {
  name: string;
  value: string;
  checked: boolean;
  title: string;
  description: string;
  onChange: (value: string) => void;
  action?: React.ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'relative flex items-start gap-2 rounded-lg border p-2.5 text-sm has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
        checked ? 'border-primary bg-primary/5' : 'border-border hover:bg-hover',
      )}
    >
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={() => onChange(value)}
        className="mt-0.5 size-4 shrink-0 accent-primary"
      />
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block font-medium">{title}</span>
        {description && <span className="block text-xs text-muted-foreground">{description}</span>}
      </label>
      {action}
    </div>
  );
}

/** Chooses what a new canvas or page starts with. */
export function TemplatePicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: TemplateChoice;
  onChange: (value: TemplateChoice) => void;
}) {
  const { t } = useTranslation();
  const name = useId();
  const queryClient = useQueryClient();
  const templates = useQuery(templatesQuery(workspaceId)).data ?? [];
  const [deleting, setDeleting] = useState<CanvasTemplate | null>(null);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">{t('collab.templates.startFrom')}</legend>
      <div className="grid max-h-72 gap-2 overflow-y-auto pe-1 sm:grid-cols-2">
        <Choice
          name={name}
          value="blank"
          checked={value === 'blank'}
          title={t('collab.templates.blank')}
          description={t('collab.templates.blankHint')}
          onChange={onChange}
        />
        {BUILTIN_TEMPLATES.map((key) => (
          <Choice
            key={key}
            name={name}
            value={`builtin:${key}`}
            checked={value === `builtin:${key}`}
            title={t(`collab.templates.builtin.${key}.name`)}
            description={t(`collab.templates.builtin.${key}.description`)}
            onChange={onChange}
          />
        ))}
        {templates.map((k) => (
          <Choice
            key={k.id}
            name={name}
            value={k.id}
            checked={value === k.id}
            title={k.name}
            description={k.description || t('collab.templates.byWorkspace')}
            onChange={onChange}
            action={
              k.can_edit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('collab.templates.delete', { name: k.name })}
                  onClick={() => setDeleting(k)}
                >
                  <Trash2Icon strokeWidth={1.75} />
                </Button>
              )
            }
          />
        ))}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        severity="s2"
        irreversible
        title={t('collab.templates.deleteTitle', { name: deleting?.name ?? '' })}
        description={t('collab.templates.deleteHint')}
        confirmLabel={t('collab.templates.deleteConfirm')}
        onConfirm={async () => {
          if (!deleting) return;
          await deleteTemplate(deleting.id);
          if (value === deleting.id) onChange('blank');
          await queryClient.invalidateQueries({ queryKey: ['canvas-templates', workspaceId] });
          setDeleting(null);
        }}
      />
    </fieldset>
  );
}

/** Keeps a canvas's text as a template of the workspace. */
export function SaveTemplateDialog({
  workspaceId,
  title,
  body,
  open,
  setOpen,
}: {
  workspaceId: string;
  title: string;
  body: () => string;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(title);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              createTemplate(workspaceId, {
                name: name.trim(),
                description: description.trim(),
                body: body(),
              })
                .then(() => {
                  setOpen(false);
                  toast.success(t('collab.templates.saved'));
                  return queryClient.invalidateQueries({
                    queryKey: ['canvas-templates', workspaceId],
                  });
                })
                .catch(setError)
                .finally(() => setBusy(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('collab.templates.saveTitle')}</DialogTitle>
              <DialogDescription>{t('collab.templates.saveHint')}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>{t('collab.templates.name')}</Label>
              <Input
                id={`${id}-name`}
                value={name}
                required
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-description`}>{t('collab.templates.description')}</Label>
              <Input
                id={`${id}-description`}
                value={description}
                maxLength={200}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            {error !== null && (
              <InlineError
                title={t('collab.templates.saveFailed')}
                problem={error instanceof ApiError ? error.problem : { status: 500 }}
                reason={
                  error instanceof ApiError && error.problem.code === 'dlp_blocked'
                    ? error.problem.detail
                    : undefined
                }
              />
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t('collab.cancel')}
              </Button>
              <Button type="submit" disabled={busy || !name.trim()} aria-busy={busy || undefined}>
                {t('collab.templates.saveConfirm')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
