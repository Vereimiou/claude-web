import { defaultUrlTransform } from 'react-markdown';
import { getState, setState } from './store';
import { apiResponse } from './api';

export type ProjectLocation = { parts: string[]; offset: number; file?: string; line?: number; artifact?: string };
export type PreviewTarget = ProjectLocation | { src: string; label: string } | { error: string };

const drive = /^\/?[a-z]:[\\/]/i;
const fileUrl = /^file:/i;
const local = (url: string) => fileUrl.test(url) || drive.test(url);
const outside = '此链接指向当前项目以外的位置，无法预览。';

// react-markdown 默认清空 file: 和 Windows 盘符。它们只交给下面的项目入口，绝不作为浏览器 URL。
export function messageUrl(url: string, key: string) {
  if ((key === 'href' || key === 'src') && local(url)) return url;
  return defaultUrlTransform(url);
}

export function isProjectLink(url: string) {
  return local(url) || (!!url && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|[?#])/i.test(url));
}

export function isWebImage(url: string) {
  return /^https?:\/\/[^/]+\/[^?#]*\.(?:png|jpeg|jpg|gif|webp|avif|svg)(?:[?#]|$)/i.test(url);
}

export function resolveProjectLink(url: string): ProjectLocation | { error: string } {
  const { boot, cwd: current, sessionId } = getState();
  const cwd = boot?.sharedProject ? boot.defaultCwd : current;
  if (!boot?.projectFiles || !cwd) return { error: '当前项目未开启文件浏览。' };
  // 先按路径分量核对项目根，不将工作目录外的绝对路径、主机名或 .. 传给文件接口。
  const windows = drive.test(cwd);
  const root = cwd.replaceAll('\\', '/').replace(/\/+$/, '');
  const file = fileUrl.test(url);
  let path = url.split(/[?#]/, 1)[0];
  if (file) {
    if (!/^file:\/\/(?:localhost)?\//i.test(path)) return { error: outside };
    path = path.replace(/^file:\/\/(?:localhost)?/i, '');
  }
  try { path = decodeURIComponent(path).replaceAll('\\', '/'); }
  catch { return { error: '文件链接中的路径编码无效。' }; }
  if (windows && drive.test(path)) path = path.replace(/^\//, '');
  if (file || drive.test(path) || path.startsWith('/')) {
    const scope = boot.desktopArtifacts;
    if (scope && sessionId?.startsWith('antigravity:desktop-' + scope.id + '-')) {
      const base = boot.home.replaceAll('\\', '/') + '/.gemini/antigravity/brain/' + scope.id + '/';
      const fold = (s: string) => windows ? s.toLowerCase() : s;
      const name = scope.files.find(f => fold(base + f) === fold(path));
      if (name) return { artifact: scope.id, parts: [], file: name, offset: 0 };
    }
    const prefix = path.slice(0, root.length + 1);
    if (windows ? prefix.toLowerCase() !== root.toLowerCase() + '/' : prefix !== root + '/') return { error: outside };
    path = path.slice(root.length + 1);
  }
  const line = Number(url.match(/#L(\d+)/i)?.[1] || path.match(/:(\d+)(?::\d+)?$/)?.[1]);
  const parts = path.replace(/:\d+(?::\d+)?$/, '').split('/').filter(p => p !== '.');
  if (!parts.length || parts.some(p => !p || p === '..' || /[:\p{Cc}]/u.test(p))) return { error: outside };
  return { file: parts.pop(), parts, offset: 0, line: Number.isSafeInteger(line) && line > 0 ? line : undefined };
}

export function openProjectLink(url: string) {
  setState({ previewPanel: resolveProjectLink(url) });
}

export function readProjectFile(cwd: string, { parts, offset, file, artifact }: ProjectLocation, signal: AbortSignal) {
  return apiResponse('/api/project-files', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd, parts, offset, file, artifact }), signal,
  });
}

export function rasterMime(magic: string) {
  if (magic.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (magic.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(magic)) return 'image/gif';
  if (/^RIFF....WEBP/s.test(magic)) return 'image/webp';
}

export function openImage(src: string, label = '图片') {
  setState({ previewPanel: { src, label } });
}
