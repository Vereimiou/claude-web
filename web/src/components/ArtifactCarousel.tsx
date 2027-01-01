import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { getState } from '@/lib/store';
import { rasterMime, readProjectFile, resolveProjectLink } from '@/lib/preview';
import { Button } from './ui/button';
import { CodeBlock } from './CodeBlock';

function Slide({ path, label, zoom }: { path: string; label: string; zoom: boolean }) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    async function load() {
      const location = resolveProjectLink(path);
      const cwd = getState().boot?.defaultCwd;
      if (!cwd || 'error' in location || !location.file || !location.artifact) return setFailed(true);
      const response = await readProjectFile(cwd, location, controller.signal);
      const blob = await response.blob();
      const mime = rasterMime(String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer())));
      if (controller.signal.aborted) return;
      if (!mime) return setFailed(true);
      url = URL.createObjectURL(blob.slice(0, blob.size, mime));
      setSrc(url);
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (failed) return <p className="px-3 text-sm text-muted-foreground" role="alert">图片未共享或无法读取。</p>;
  if (!src) return <p className="px-3 text-sm text-muted-foreground" role="status">正在加载图片…</p>;
  return <div className="overflow-x-auto overscroll-contain bg-white">
    <img src={src} alt={label} onError={() => setFailed(true)}
      className={zoom ? 'h-auto w-[240%] max-w-none' : 'h-auto w-full'} />
  </div>;
}

// Antigravity 的 carousel 围栏只解析单图幻灯片，不执行原始 HTML 或向远程地址发请求。
export function ArtifactCarousel({ text }: { text: string }) {
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(false);
  const touch = useRef<{ clientX: number; clientY: number } | null>(null);
  const slides = text.split(/<!--\s*slide\s*-->/i).map(s => s.trim().match(/^!\[([^\]\n]*)\]\((.+)\)$/));
  const slide = slides[index];
  if (!slide || slides.some(s => !s)) return <CodeBlock lang="carousel" code={text} />;
  const change = (n: number) => setIndex(i => (i + n + slides.length) % slides.length);
  return <figure aria-label="图片轮播" className="my-4 overflow-hidden rounded-xl border bg-card">
    <div className="flex items-center justify-between border-b px-2 py-1">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-lg" aria-label="上一张" onClick={() => change(-1)}><ChevronLeft /></Button>
        <span aria-live="polite" className="text-xs tabular-nums">{index + 1} / {slides.length}</span>
        <Button variant="ghost" size="icon-lg" aria-label="下一张" onClick={() => change(1)}><ChevronRight /></Button>
      </div>
      <Button variant="ghost" size="sm" aria-pressed={zoom} onClick={() => setZoom(v => !v)}>
        {zoom ? <><ZoomOut />适应宽度</> : <><ZoomIn />放大</>}
      </Button>
    </div>
    <div className={zoom ? '' : 'touch-pan-y'} onTouchStart={e => { touch.current = e.touches[0]; }}
      onTouchEnd={e => {
        if (zoom || !touch.current || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - touch.current.clientX;
        const dy = e.changedTouches[0].clientY - touch.current.clientY;
        if (Math.abs(dx) > Math.max(40, Math.abs(dy))) change(dx < 0 ? 1 : -1);
      }}>
      <Slide key={slide[2]} path={slide[2]} label={slide[1]} zoom={zoom} />
    </div>
    <figcaption className="px-3 py-2 text-xs leading-relaxed text-muted-foreground">{slide[1]}</figcaption>
  </figure>;
}
