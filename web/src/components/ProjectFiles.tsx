import { lazy, Suspense, useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, CornerDownLeft, Download, ExternalLink, File, Files, Folder, Minus, Plus, RefreshCw, X } from 'lucide-react';
import { apiResponse } from '@/lib/api';
import { setState, useStore } from '@/lib/store';
import type { PreviewTarget, ProjectLocation } from '@/lib/preview';
import { setHint } from '@/lib/sessions';
import { Button } from './ui/button';
import { Dialog } from 'radix-ui';
import { ErrorBoundary } from './ErrorBoundary';

const PdfPreview = lazy(() => import('./PdfPreview'));

type Listing = { entries: { name: string; directory: boolean }[]; total: number; next: number | null };
type Preview = { url: string; mime: string; size: number; text?: string; truncated?: boolean; svg?: string; pdf?: Blob };
const root: ProjectLocation = { parts: [], offset: 0 };
const textLimit = 512 * 1024;

// 只为可识别的图片和 PDF 创建对应类型的 URL。SVG 只在 img 中显示，下载保留二进制类型。
async function preview(blob: Blob, file: string): Promise<Preview> {
  const head = await blob.slice(0, textLimit).arrayBuffer();
  const magic = String.fromCharCode(...new Uint8Array(head).subarray(0, 12));
  const mime = magic.startsWith('%PDF-') ? 'application/pdf'
    : magic.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
    : magic.startsWith('\xff\xd8\xff') ? 'image/jpeg'
    : /^GIF8[79]a/.test(magic) ? 'image/gif'
    : /^RIFF....WEBP/s.test(magic) ? 'image/webp' : 'application/octet-stream';
  let text: string | undefined;
  const truncated = blob.size > textLimit;
  if (mime === 'application/octet-stream' && !new Uint8Array(head).includes(0)) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: truncated }); }
    catch { /* 非 UTF-8 文件仍可下载或引用 */ }
  }
  // data: 不继承网页源。避免给项目 SVG 分配同源、可导航的 image/svg+xml Blob URL。
  const svg = /\.svg$/i.test(file) && text && /<svg[\s>]/i.test(text)
    ? await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob.slice(0, blob.size, 'image/svg+xml'));
    }) : undefined;
  const source = blob.slice(0, blob.size, mime);
  return { svg, url: URL.createObjectURL(source), mime, text, truncated, size: blob.size,
    pdf: mime === 'application/pdf' ? source : undefined };
}

function Contents({ cwd, location, navigate, cite }: {
  cwd: string; location: ProjectLocation; navigate: (where: ProjectLocation) => void; cite: (path: string) => void;
}) {
  const { parts, offset, file } = location;
  const [listing, setListing] = useState<Listing>();
  const [data, setData] = useState<Preview>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    async function load() {
      const response = await apiResponse('/api/project-files', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd, parts, offset, file }), signal: controller.signal,
      });
      if (!file) {
        const page = await response.json() as Listing;
        if (!controller.signal.aborted) setListing(page);
      } else {
        const result = await preview(await response.blob(), file);
        if (controller.signal.aborted) return URL.revokeObjectURL(result.url);
        url = result.url;
        setData(result);
      }
    }
    void load().catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [cwd, parts, offset, file]);

  if (error) return <p role="alert" className="p-5 text-center text-sm text-destructive">{error}</p>;
  if (listing) return <>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
      {listing.entries.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">此目录没有可显示的文件</p>}
      {listing.entries.map(entry => (
        <button type="button" key={entry.name}
          onClick={() => navigate(entry.directory ? { parts: [...parts, entry.name], offset: 0 } : { ...location, file: entry.name })}
          className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent">
          {entry.directory ? <Folder className="size-5 shrink-0 text-primary" /> : <File className="size-5 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 flex-1 break-all">{entry.name}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
    {(offset > 0 || listing.next !== null) && <div className="flex items-center justify-between border-t p-2 text-xs">
      <Button variant="ghost" disabled={!offset} onClick={() => navigate({ parts, offset: Math.max(0, offset - 100) })}>上一页</Button>
      {offset + 1}–{offset + listing.entries.length} / {listing.total}
      <Button variant="ghost" disabled={listing.next === null} onClick={() => navigate({ parts, offset: listing.next ?? 0 })}>下一页</Button>
    </div>}
  </>;
  if (!file || !data) return <p role="status" className="p-6 text-center text-sm text-muted-foreground">正在读取…</p>;
  const image = data.svg || (data.mime.startsWith('image/') ? data.url : '');
  return <>
    {data.pdf ? <ErrorBoundary message="无法加载 PDF 预览，请使用下方按钮打开或下载。">
      <Suspense fallback={<p role="status" className="flex-1 p-6 text-center text-sm text-muted-foreground">正在加载 PDF 阅读器…</p>}>
        <PdfPreview file={data.pdf} />
      </Suspense>
    </ErrorBoundary> : image ? <ImagePreview src={image} label={file} /> : <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/30">
      {data.text !== undefined ? <pre className="whitespace-pre-wrap break-all p-4 text-[13px] leading-6 select-text">
          <FileText text={data.text || '空文件'} line={location.line} />{data.truncated && '\n\n仅预览前 512 KB，下载可查看全文。'}
        </pre> : <p className="p-6 text-center text-sm text-muted-foreground">此格式暂不支持预览，可下载后查看。</p>}
    </div>}
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-3">
      <span className="mr-auto text-xs text-muted-foreground">{data.size < 1024 ? data.size + ' B' : Math.ceil(data.size / 1024) + ' KB'}</span>
      {data.pdf && <Button variant="outline" size="lg" asChild>
        <a target="_blank" rel="noreferrer" href={data.url}><ExternalLink />打开 PDF</a>
      </Button>}
      <Button variant="outline" size="lg" asChild><a href={data.url} download={file}><Download />下载</a></Button>
      <Button size="lg" onClick={() => cite([...parts, file].join('/'))}><CornerDownLeft />引用到对话</Button>
    </div>
  </>;
}

function ImagePreview({ src, label }: { src: string; label: string }) {
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="alert" className="p-5 text-sm text-muted-foreground">无法显示此图片。</p>;
  return <div className="relative min-h-0 flex-1 bg-muted/30">
    <div className="size-full overflow-auto overscroll-contain">
      <div className="p-3" style={{ width: 100 * zoom + '%', height: 100 * zoom + '%' }}>
        <img src={src} alt={label} referrerPolicy="no-referrer" onError={() => setFailed(true)}
          className="size-full object-contain" />
      </div>
    </div>
    <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center rounded-xl border border-border bg-card/95 shadow-sm">
      <Button variant="ghost" size="icon-lg" aria-label="缩小" disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.5)}><Minus /></Button>
      <Button variant="ghost" title="适应窗口" className="text-xs tabular-nums" onClick={() => setZoom(1)}>{zoom === 1 ? '适应窗口' : zoom * 100 + '%'}</Button>
      <Button variant="ghost" size="icon-lg" aria-label="放大" disabled={zoom >= 5} onClick={() => setZoom(zoom + 0.5)}><Plus /></Button>
    </div>
  </div>;
}

function FileText({ text, line }: { text: string; line?: number }) {
  if (!line || line > text.length) return text;
  const lines = text.split('\n');
  if (line > lines.length) return text;
  return <>{lines.slice(0, line - 1).join('\n')}{line > 1 && '\n'}
    <mark className="bg-amber/25 text-inherit" ref={el => { el?.scrollIntoView({ block: 'center' }); }}>{lines[line - 1] || ' '}</mark>
    {line < lines.length && '\n'}{lines.slice(line).join('\n')}</>;
}

const close = () => setState({ previewPanel: null });
const navigate = (location: ProjectLocation) => setState({ previewPanel: location });

export function ProjectFiles() {
  const shared = useStore(s => !!s.boot?.sharedProject);
  const open = useStore(s => !!s.previewPanel);
  return <button type="button" title="项目文件" aria-label="项目文件" aria-expanded={open}
    onClick={() => navigate(root)}
    className="inline-flex h-10 min-w-10 items-center justify-center gap-1 rounded-lg text-xs text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:text-primary lg:px-2">
    <Files size={17} /><span className={shared ? '' : 'hidden lg:inline'}>文件</span>
  </button>;
}

function PanelContents({ target, cwd, chatId }: { target: PreviewTarget; cwd: string; chatId: string }) {
  const [revision, refresh] = useState(0);
  const location = 'parts' in target ? target : null;
  const { parts, file, offset } = location ?? root;
  const path = [cwd.split(/[\\/]/).filter(Boolean).at(-1), ...parts].join(' / ');
  const title = 'src' in target ? target.label : 'error' in target ? '文件预览' : file || '项目文件';
  const cite = (relative: string) => {
    useStore.setState(s => {
      const old = s.drafts[chatId] || '';
      const draft = (old ? old + '\n' : '') + '项目文件 ' + JSON.stringify(relative) + ' ';
      return { drafts: { ...s.drafts, [chatId]: draft }, draftRevs: { ...s.draftRevs, [chatId]: (s.draftRevs[chatId] || 0) + 1 } };
    });
    close();
    setHint('文件路径已加入草稿，发送后 CLI 可按路径读取。');
  };
  return <>
    <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border bg-card/60 px-2">
      {(file || parts.length > 0) && <Button variant="ghost" size="icon-lg" aria-label="返回上级目录"
        onClick={() => navigate(file ? { parts, offset } : { parts: parts.slice(0, -1), offset: 0 })}><ArrowLeft /></Button>}
      <div className="min-w-0 flex-1 px-1">
        <h2 title={title} className="truncate text-sm font-medium">{title}</h2>
        {location && <div dir="rtl" title={path} className="truncate text-left text-xs text-muted-foreground"><bdi>{path}</bdi></div>}
      </div>
      {location && <Button variant="ghost" size="icon-lg" aria-label="刷新文件" onClick={() => refresh(n => n + 1)}><RefreshCw /></Button>}
      <Button variant="ghost" size="icon-lg" title="关闭预览 (Esc)" aria-label="关闭预览" onClick={close}><X /></Button>
    </div>
    {'error' in target ? <p role="alert" className="p-6 text-center text-sm text-muted-foreground">{target.error}</p>
      : 'src' in target ? <ImagePreview key={target.src} src={target.src} label={target.label} />
      : <Contents key={JSON.stringify([target, revision])} cwd={cwd} location={target} navigate={navigate} cite={cite} />}
  </>;
}

const splitView = window.matchMedia('(min-width: 42rem)');

export function PreviewPanel() {
  const target = useStore(s => s.previewPanel);
  const cwd = useStore(s => s.boot?.sharedProject ? s.boot.defaultCwd : s.cwd);
  const chatId = useStore(s => s.chatId);
  const [split, setSplit] = useState(splitView.matches);
  const [width, setWidth] = useState<number>();
  const open = !!target;
  useEffect(() => {
    const resize = () => setSplit(splitView.matches);
    splitView.addEventListener('change', resize);
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.previewPanel && (s.chatId !== prev.chatId || s.cwd !== prev.cwd || s.loginRequired)) close();
    });
    return () => { splitView.removeEventListener('change', resize); unsubscribe(); };
  }, []);
  useEffect(() => {
    if (!open || !split) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && !document.querySelector('[role=dialog],[role=menu],[role=listbox]')) close();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open, split]);
  if (!target) return null;
  const label = 'src' in target ? '图片预览' : '文件预览';
  const contents = <PanelContents target={target} cwd={cwd} chatId={chatId} />;
  if (!split) return <Dialog.Root open onOpenChange={value => { if (!value) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
      <Dialog.Content data-slot="dialog-content" data-preview-panel aria-describedby={undefined}
        className="preview-drawer fixed right-0 z-50 flex flex-col overflow-hidden border-l border-border bg-background shadow-xl motion-safe:animate-in motion-safe:slide-in-from-right">
        <Dialog.Title className="sr-only">{label}</Dialog.Title>
        {contents}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
  return <section aria-label={label} data-preview-panel className="preview-panel relative flex min-h-0 shrink-0 flex-col border-l border-border bg-background"
    style={width ? { width } : undefined}>
    <div className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none hover:bg-primary/30 active:bg-primary/40"
      title="拖动调整预览宽度，双击复原" onDoubleClick={() => setWidth(undefined)}
      onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(Math.max(1, window.innerWidth - e.clientX));
      }} />
    {contents}
  </section>;
}
