// SPDX-License-Identifier: AGPL-3.0-only
// A canvas's history (ADR 0068): the kept versions of its shared document,
// each shown as it was; restoring one is an ordinary edit.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ApiError } from '@cenacle/core/api';
import { Button } from '@cenacle/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { InlineError } from '@cenacle/ui/components/error-state';
import { Skeleton } from '@cenacle/ui/components/skeleton';
import { useSession } from '../auth/session';
import { MessageBody } from '../chat/markdown/message-body';
import { sinceText } from '../profile/format';
import { getVersion, versionsQuery } from './collab';

export function CanvasHistoryDialog({
  docId,
  title,
  open,
  setOpen,
  onRestore,
}: {
  docId: string;
  title: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Restores a version's text; absent for people who cannot edit. */
  onRestore?: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const self = useSession().user.id;
  const [chosen, setChosen] = useState<string | null>(null);
  const versions = useQuery({ ...versionsQuery(docId), enabled: open });
  const version = useQuery({
    queryKey: ['doc-version', docId, chosen],
    queryFn: () => getVersion(docId, chosen!),
    enabled: open && !!chosen,
    staleTime: Infinity,
  });
  const close = (o: boolean) => {
    setOpen(o);
    if (!o) setChosen(null);
  };
  return (
    <>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('collab.history.title', { title })}</DialogTitle>
            <DialogDescription>{t('collab.history.hint')}</DialogDescription>
          </DialogHeader>
          {versions.isPending ? (
            <Skeleton className="h-24" />
          ) : versions.isError ? (
            <InlineError
              title={t('collab.history.loadFailed')}
              problem={
                versions.error instanceof ApiError ? versions.error.problem : { status: 500 }
              }
            />
          ) : versions.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('collab.history.empty')}
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
              <ul className="grid content-start gap-1" aria-label={t('collab.history.versions')}>
                {versions.data.map((v) => (
                  <li key={v.id}>
                    <Button
                      variant={chosen === v.id ? 'secondary' : 'ghost'}
                      aria-pressed={chosen === v.id}
                      className="h-auto w-full flex-col items-start py-1.5 text-start"
                      onClick={() => setChosen(v.id)}
                    >
                      <span>{sinceText(new Date(v.created_at), i18n.language)}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {v.author_name || t('collab.comments.someone')}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
              <div className="min-w-0 rounded-lg border border-border p-4">
                {!chosen ? (
                  <p className="text-sm text-muted-foreground">{t('collab.history.choose')}</p>
                ) : version.isPending ? (
                  <Skeleton className="h-40" />
                ) : version.isError ? (
                  <InlineError
                    title={t('collab.history.loadFailed')}
                    problem={
                      version.error instanceof ApiError ? version.error.problem : { status: 500 }
                    }
                  />
                ) : version.data.text ? (
                  <div className="[&_ol]:list-decimal [&_ol]:ps-6 [&_ul]:list-disc [&_ul]:ps-6 [&>div>*+*]:mt-3">
                    <MessageBody body={version.data.text} mentions={[]} selfId={self} document />
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{t('collab.canvas.empty')}</p>
                )}
              </div>
            </div>
          )}
          {onRestore && version.data && (
            <DialogFooter>
              <Button
                onClick={() => {
                  onRestore(version.data.text);
                  close(false);
                  toast.success(t('collab.history.restored'));
                }}
              >
                {t('collab.history.restore')}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
