import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, CornerDownLeft, Download, ExternalLink, File, Files, Folder, RefreshCw } from 'lucide-react';
import { apiResponse } from '@/lib/api';
import { useStore } from '@/lib/store';
import { setHint } from '@/lib/sessions';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog';

type Listing = { entries: { name: string; directory: boolean }[]; total: number; next: number | null };
type Preview = { url: string; mime: string; size: number; text?: string; truncated?: boolean };
type Location = { parts: string[]; offset: number; file?: string };
const root: Location = { parts: [], offset: 0 };
const textLimit = 512 * 1024;

// 只为可识别的图片和 PDF 创建对应类型的 URL。网页、脚本和 SVG 都以纯文本显示。
async function preview(blob: Blob): Promise<Preview> {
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
  return { url: URL.createObjectURL(blob.slice(0, blob.size, mime)), mime, text, truncated, size: blob.size };
}

function Contents({ cwd, location, navigate, cite }: {
  cwd: string; location: Location; navigate: (where: Location) => void; cite: (path: string) => void;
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
        const result = await preview(await response.blob());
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
  return <>
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/30">
      {data.mime === 'application/pdf' ? <iframe className="size-full" title={file} src={data.url} />
        : data.mime.startsWith('image/') ? <img className="mx-auto size-full object-contain" src={data.url} alt={file} />
        : data.text !== undefined ? <pre className="whitespace-pre-wrap break-all p-4 text-[13px] leading-6 select-text">
          {data.text || '空文件'}{data.truncated && '\n\n仅预览前 512 KB，下载可查看全文。'}
        </pre> : <p className="p-6 text-center text-sm text-muted-foreground">此格式暂不支持预览，可下载后查看。</p>}
    </div>
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-3">
      <span className="mr-auto text-xs text-muted-foreground">{data.size < 1024 ? data.size + ' B' : Math.ceil(data.size / 1024) + ' KB'}</span>
      {data.mime === 'application/pdf' && <Button variant="outline" size="lg" asChild>
        <a target="_blank" rel="noreferrer" href={data.url}><ExternalLink />打开 PDF</a>
      </Button>}
      <Button variant="outline" size="lg" asChild><a href={data.url} download={file}><Download />下载</a></Button>
      <Button size="lg" onClick={() => cite([...parts, file].join('/'))}><CornerDownLeft />引用到对话</Button>
    </div>
  </>;
}

export function ProjectFiles({ cwd, chatId }: { cwd: string; chatId: string }) {
  const shared = useStore(s => !!s.boot?.sharedProject);
  const [open, setOpen] = useState(false);
  const [location, navigate] = useState(root);
  const [revision, refresh] = useState(0);
  const { parts, file, offset } = location;
  const path = [cwd.split(/[\\/]/).filter(Boolean).at(-1), ...parts].join(' / ');
  const cite = (relative: string) => {
    useStore.setState(s => {
      const old = s.drafts[chatId] || '';
      const draft = (old ? old + '\n' : '') + '项目文件 ' + JSON.stringify(relative) + ' ';
      return { drafts: { ...s.drafts, [chatId]: draft }, draftRevs: { ...s.draftRevs, [chatId]: (s.draftRevs[chatId] || 0) + 1 } };
    });
    setOpen(false);
    setHint('文件路径已加入草稿，发送后 CLI 可按路径读取。');
  };
  return <Dialog open={open} onOpenChange={value => { if (value) navigate(root); setOpen(value); }}>
    <DialogTrigger asChild>
      <button type="button" title="项目文件" aria-label="项目文件"
        className="inline-flex h-10 min-w-10 items-center justify-center gap-1 rounded-lg text-xs text-muted-foreground hover:bg-accent hover:text-foreground lg:px-2">
        <Files size={17} /><span className={shared ? '' : 'hidden lg:inline'}>文件</span>
      </button>
    </DialogTrigger>
    <DialogContent className="project-files flex h-[min(86dvh,48rem)] flex-col gap-0 overflow-hidden rounded-2xl border-border p-0 sm:max-w-3xl">
      <div className="flex items-center gap-2 border-b border-border py-2 pl-3 pr-12">
        {(file || parts.length > 0) && <Button variant="ghost" size="icon-lg" aria-label="返回上级目录"
          onClick={() => navigate(file ? { parts, offset } : { parts: parts.slice(0, -1), offset: 0 })}><ArrowLeft /></Button>}
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate text-sm">{file || '项目文件'}</DialogTitle>
          <DialogDescription dir="rtl" title={path} className="truncate text-left text-xs"><bdi>{path}</bdi></DialogDescription>
        </div>
        <Button variant="ghost" size="icon-lg" aria-label="刷新文件" onClick={() => refresh(n => n + 1)}><RefreshCw /></Button>
      </div>
      <Contents key={JSON.stringify([location, revision])} cwd={cwd} location={location} navigate={navigate} cite={cite} />
    </DialogContent>
  </Dialog>;
}
