import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, LoaderCircle, Minus, Plus, MoveHorizontal } from 'lucide-react';
import { getDocument, GlobalWorkerOptions, version, type PDFDocumentLoadingTask, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Button } from './ui/button';

const assets = new URL('/assets/pdfjs-' + version + '/', window.location.href).href;
GlobalWorkerOptions.workerSrc = assets + 'pdf.worker.js';

function Pending() {
  return <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
    <LoaderCircle className="size-4 animate-spin" />正在渲染 PDF…
  </div>;
}

function Failure({ password = false }: { password?: boolean }) {
  return <p role="alert" className="flex-1 p-6 text-center text-sm text-muted-foreground">
    {password ? '此 PDF 需要密码' : '此 PDF 暂时无法预览'}，请使用下方按钮打开或下载。
  </p>;
}

function Page({ pdf, number, zoom }: { pdf: PDFDocumentProxy; number: number; zoom: number }) {
  const view = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const box = view.current!;
    let timer: number;
    const measure = () => setWidth(Math.max(1, box.clientWidth - 24));
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(measure, 100);
    });
    observer.observe(box);
    measure();
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!width) return;
    let stopped = false;
    let render: RenderTask | undefined;
    async function draw() {
      const page = await pdf.getPage(number);
      if (stopped) return;
      const natural = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: width * zoom / natural.width });
      // 限制单页像素数，避免高分屏手机放大长页时耗尽画布内存。
      const ratio = Math.min(Math.max(window.devicePixelRatio, 1.5), 2.5,
        4096 / Math.max(viewport.width, viewport.height),
        Math.sqrt(8_000_000 / (viewport.width * viewport.height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = viewport.width + 'px';
      canvas.className = 'block h-auto max-w-none rounded-sm bg-white shadow-sm';
      canvas.setAttribute('aria-label', 'PDF 第 ' + number + ' 页');
      canvas.setAttribute('role', 'img');
      render = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0], background: 'white' });
      await render.promise;
      if (stopped) return;
      // 完成后才替换当前页，拖动分隔线时保留原画面。
      paper.current!.replaceChildren(canvas);
      page.cleanup();
      setStatus('ready');
    }
    void draw().catch(() => { if (!stopped) setStatus('failed'); });
    return () => { stopped = true; render?.cancel(); };
  }, [pdf, number, width, zoom]);

  return <div ref={view} className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/50 [scrollbar-gutter:stable]">
    {status !== 'ready' && <div className="absolute inset-0 flex items-center">
      {status === 'failed' ? <Failure /> : <Pending />}
    </div>}
    <div ref={paper} hidden={status !== 'ready'} className="mx-auto w-fit p-3" />
  </div>;
}

export default function PdfPreview({ file }: { file: Blob }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failure, setFailure] = useState<'password' | 'invalid'>();
  const [number, setNumber] = useState(1);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    let stopped = false;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      // 复用已经鉴权取回的数据，不让 PDF.js 再请求项目路径或 blob URL。
      const data = await file.arrayBuffer();
      if (stopped) return;
      task = getDocument({
        data, disableWorkerRendering: true, useWasm: false,
        cMapUrl: assets + 'cmaps/', standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/',
      });
      const doc = await task.promise;
      if (!stopped) setPdf(doc);
    }
    void load().catch(e => { if (!stopped) setFailure(e.name === 'PasswordException' ? 'password' : 'invalid'); });
    return () => { stopped = true; void task?.destroy(); };
  }, [file]);

  if (failure) return <Failure password={failure === 'password'} />;
  if (!pdf) return <Pending />;
  return <>
    <div role="group" aria-label="PDF 阅读工具" className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-border px-2 py-1 text-xs tabular-nums">
      <div className="flex items-center">
        {pdf.numPages > 1 && <Button size="icon-lg" variant="ghost" aria-label="上一页" disabled={number <= 1}
          onClick={() => setNumber(number - 1)}><ChevronLeft /></Button>}
        <span aria-live="polite" className="px-1">{number} / {pdf.numPages}</span>
        {pdf.numPages > 1 && <Button size="icon-lg" variant="ghost" aria-label="下一页" disabled={number >= pdf.numPages}
          onClick={() => setNumber(number + 1)}><ChevronRight /></Button>}
      </div>
      <div className="flex items-center">
        <Button size="icon-lg" variant="ghost" aria-label="缩小" disabled={zoom <= 0.5} onClick={() => setZoom(zoom - 0.25)}><Minus /></Button>
        <Button variant="ghost" title="适应宽度" aria-label="适应宽度" className="h-10 min-w-16 gap-1 px-1 text-xs"
          onClick={() => setZoom(1)}>{zoom === 1 ? <><MoveHorizontal />适宽</> : zoom * 100 + '%'}</Button>
        <Button size="icon-lg" variant="ghost" aria-label="放大" disabled={zoom >= 4} onClick={() => setZoom(zoom + 0.25)}><Plus /></Button>
      </div>
    </div>
    <Page key={number} pdf={pdf} number={number} zoom={zoom} />
  </>;
}
