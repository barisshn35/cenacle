// SPDX-License-Identifier: AGPL-3.0-only
import { lazy, Suspense, useEffect, useState } from 'react';
import { DownloadIcon, FileWarningIcon, MinusIcon, PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, buttonVariants } from '@cenacle/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@cenacle/ui/components/dialog';
import { fileUrl, formatSize, previewUrl, type FileInfo } from './files';
import type { PdfProblem } from './pdf-pages';

const PdfPages = lazy(() => import('./pdf-pages'));

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/**
 * Shows a PDF, or an Office file as PDF, page after page in the app (G31).
 * Download stays a separate, explicit action and keeps the original file.
 */
export function PdfViewer({ file, onClose }: { file: FileInfo | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [zoom, setZoom] = useState(1);
  const [pages, setPages] = useState<number | null>(null);
  const [problem, setProblem] = useState<PdfProblem | null>(null);
  const [shown, setShown] = useState(file?.id);
  if (file?.id !== shown) {
    setShown(file?.id);
    setZoom(1);
    setPages(null);
    setProblem(null);
  }
  const [width, setWidth] = useState(0);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      // Pages fill the width, less a margin; they never grow past 900px at 100%.
      if (e) setWidth(Math.min(900, Math.max(0, e.contentRect.width - 24)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);

  const at = ZOOMS.indexOf(zoom);
  return (
    <Dialog open={!!file} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[95svh] w-full flex-col gap-0 p-0 sm:max-w-[min(95vw,1000px)]">
        {file && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b p-3 pe-12">
              {/* On a phone the name has its own line, the controls the next. */}
              <div className="min-w-0 basis-full sm:flex-1 sm:basis-auto">
                <DialogTitle className="truncate text-sm font-semibold">{file.name}</DialogTitle>
                <DialogDescription className="text-xs">
                  {[
                    pages === null ? null : t('files.preview.pages', { count: pages }),
                    formatSize(file.size, i18n.language),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </DialogDescription>
              </div>
              <div className="flex flex-1 items-center gap-1 sm:flex-none">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('files.preview.zoomOut')}
                  disabled={at <= 0 || !!problem}
                  onClick={() => setZoom(ZOOMS[at - 1] ?? zoom)}
                >
                  <MinusIcon strokeWidth={1.75} />
                </Button>
                <output
                  aria-live="polite"
                  aria-label={t('files.preview.zoom')}
                  className="w-12 text-center text-xs tabular-nums"
                >
                  {Math.round(zoom * 100)}%
                </output>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('files.preview.zoomIn')}
                  disabled={at >= ZOOMS.length - 1 || !!problem}
                  onClick={() => setZoom(ZOOMS[at + 1] ?? zoom)}
                >
                  <PlusIcon strokeWidth={1.75} />
                </Button>
              </div>
              <a
                href={fileUrl(file.id, true)}
                download={file.name}
                className={buttonVariants({ size: 'sm', variant: 'outline' })}
              >
                <DownloadIcon aria-hidden strokeWidth={1.75} />
                {t('files.download')}
              </a>
            </div>
            <div
              ref={setEl}
              // Scrolled with the keyboard too: the pages hold nothing to focus.
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
              tabIndex={0}
              aria-label={t('files.preview.pagesOf', { name: file.name })}
              role="region"
              className="min-h-0 flex-1 overflow-auto rounded-b-xl bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {problem ? (
                <div
                  role="alert"
                  className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
                >
                  <FileWarningIcon
                    aria-hidden
                    strokeWidth={1.75}
                    className="size-8 text-muted-foreground"
                  />
                  <p className="font-medium">{t(`files.preview.${problem}`)}</p>
                  <p className="text-muted-foreground">{t('files.preview.downloadInstead')}</p>
                </div>
              ) : (
                <Suspense fallback={<Loading />}>
                  {pages === null && <Loading />}
                  <PdfPages
                    url={previewUrl(file)}
                    width={width}
                    zoom={zoom}
                    onPages={setPages}
                    onProblem={setProblem}
                  />
                </Suspense>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Loading() {
  const { t } = useTranslation();
  return (
    <p role="status" className="py-10 text-center text-sm text-muted-foreground">
      {t('files.preview.loading')}
    </p>
  );
}
