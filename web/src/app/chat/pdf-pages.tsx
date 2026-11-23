// SPDX-License-Identifier: AGPL-3.0-only
// The pages of a PDF, drawn by pdf.js (Apache-2.0) in its worker. Loaded only
// when a preview is opened: pdf.js is a large download.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import './pdf-pages.css';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Drawn pages stay below this many pixels (memory on phones). */
const MAX_CANVAS_PIXELS = 16_000_000;

export type PdfProblem = 'password' | 'broken';

interface Size {
  width: number;
  height: number;
}

/**
 * Every page of the PDF at `url`, as wide as `width` times `zoom`; a page is
 * drawn when it comes near the view and let go when it is far from it.
 */
export default function PdfPages({
  url,
  width,
  zoom,
  onPages,
  onProblem,
}: {
  url: string;
  width: number;
  zoom: number;
  onPages: (count: number) => void;
  onProblem: (problem: PdfProblem) => void;
}) {
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; first: Size } | null>(null);

  useEffect(() => {
    // Nothing in a file runs: no scripts or forms, no fetching beyond the
    // file itself (pdf.js has no eval since v5).
    const task = getDocument({
      url,
      enableXfa: false,
      useWasm: false,
      maxImageSize: 25_000_000,
      disableAutoFetch: true,
    });
    let gone = false;
    task.promise.then(
      async (pdf) => {
        const page = await pdf.getPage(1);
        const vp = page.getViewport({ scale: 1 });
        if (gone) return;
        setDoc({ pdf, first: { width: vp.width, height: vp.height } });
        onPages(pdf.numPages);
      },
      (err: unknown) => {
        if (!gone) onProblem((err as Error)?.name === 'PasswordException' ? 'password' : 'broken');
      },
    );
    return () => {
      gone = true;
      void task.destroy();
    };
    // The callbacks change with every render of the viewer; the document does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  if (!doc || width <= 0) return null;
  const scale = (width / doc.first.width) * zoom;
  return (
    <div className="flex flex-col items-center gap-3 py-3">
      {Array.from({ length: doc.pdf.numPages }, (_, i) => (
        <PdfPage key={i} pdf={doc.pdf} n={i + 1} scale={scale} guess={doc.first} />
      ))}
    </div>
  );
}

function PdfPage({
  pdf,
  n,
  scale,
  guess,
}: {
  pdf: PDFDocumentProxy;
  n: number;
  scale: number;
  /** The first page's size, until this page's own is known. */
  guess: Size;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(n === 1);
  const [size, setSize] = useState<Size | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(!!e?.isIntersecting), {
      rootMargin: '100% 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current;
    const layer = text.current;
    if (!c || !layer) return;
    if (!near) {
      // Far away: the drawing goes, its place stays.
      c.width = 0;
      c.height = 0;
      layer.replaceChildren();
      return;
    }
    let stopped = false;
    let cancel = () => {};
    void pdf.getPage(n).then((page) => {
      if (stopped) return;
      const vp = page.getViewport({ scale });
      setSize({ width: vp.width / scale, height: vp.height / scale });
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        Math.sqrt(MAX_CANVAS_PIXELS / (vp.width * vp.height)),
      );
      c.width = Math.floor(vp.width * ratio);
      c.height = Math.floor(vp.height * ratio);
      const render = page.render({
        canvas: c,
        viewport: vp,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      const words = new TextLayer({
        textContentSource: page.streamTextContent(),
        container: layer,
        viewport: vp,
      });
      layer.replaceChildren();
      cancel = () => {
        render.cancel();
        words.cancel();
      };
      render.promise.catch(() => undefined);
      words.render().catch(() => undefined);
    });
    return () => {
      stopped = true;
      cancel();
    };
  }, [pdf, n, scale, near]);

  const own = size ?? guess;
  return (
    <div
      ref={box}
      role="group"
      aria-label={t('files.preview.page', { n, count: pdf.numPages })}
      data-testid="pdf-page"
      className="relative shrink-0 bg-white shadow-sm ring-1 ring-foreground/10"
      style={
        {
          width: own.width * scale,
          height: own.height * scale,
          '--total-scale-factor': scale,
          '--scale-round-x': '1px',
          '--scale-round-y': '1px',
        } as React.CSSProperties
      }
    >
      <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <div ref={text} className="textLayer" />
    </div>
  );
}
