import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { providerLabel } from '@/lib/providers';
import { ProviderIcon } from '@/components/ProviderIcon';
import { openSession, startNewChat } from '@/lib/sessions';
import { getState, setState, useStore } from '@/lib/store';
import type { Provider } from '@/lib/types';
import { Button } from './ui/button';
import { DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog';

interface Entry {
  id: string; title: string; mtime: number | null; recordKey?: string;
  source?: 'desktop' | 'copy'; busy?: boolean;
  desktopSync?: 'live' | 'branch';
}
interface Page {
  sessions: Entry[];
  nextCursor?: string;
  warning?: string;
}

export function CliHistory({ provider, cwd, project, back }: {
  provider: Provider; cwd: string; project?: { id: string; name: string }; back: () => void;
}) {
  const shared = useStore(s => s.boot?.sharedProject);
  const projectId = project?.id;
  const [page, setPage] = useState<Page>();
  const [cursor, setCursor] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    api<Page>('/api/cli/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, cwd, projectId, cursor }), signal: request.signal,
    }).then(data => {
      if (!request.signal.aborted) setPage(data);
    }).catch(e => {
      if (!request.signal.aborted) setError(e.message);
    });
    return () => request.abort();
  }, [cursor, cwd, projectId, provider, retry]);

  const load = (next?: string) => {
    setPage(undefined);
    setError('');
    setCursor(next);
    setRetry(n => n + 1);
  };

  const choose = async ({ id: sessionId, recordKey, source }: Entry) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || opening) return;
    setError('');
    setOpening(sessionId);
    try {
      const ref = recordKey ? { id: sessionId, recordKey } : await api<{ id: string; recordKey: string }>('/api/cli/sessions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, cwd, projectId, cursor, sessionId, source }), signal,
      });
      if (signal.aborted) return;
      await openSession({ ...ref, cwd }, signal);
      if (!signal.aborted && getState().sessionId === ref.id) setState({ newChatOpen: false });
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      if (!signal.aborted) setOpening('');
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 max-sm:justify-center">
          <ProviderIcon provider={provider} className="size-5 shrink-0" />
          <span className="truncate">{project ? project.name : providerLabel[provider] + ' 终端会话'}</span>
        </DialogTitle>
        <DialogDescription>
          {shared ? '共享对话和项目文件，修改会直接生效。' : !project ? '选择一条会话导入对话文字并继续。已导入的会话会打开网页记录。'
            : provider === 'antigravity' ? '桌面对话会复制到网页继续，原对话保持不变。' : '选择历史对话后可在原会话继续。'}
        </DialogDescription>
      </DialogHeader>
      {!shared && <div className="font-mono text-xs text-muted-foreground truncate" title={cwd}>{cwd}</div>}
      {project && <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">历史对话</span>
        <Button type="button" variant="ghost" disabled={!!opening} onClick={() => load()}><RefreshCw />刷新</Button>
      </div>}
      {page?.warning && <p role="status" className="text-xs text-muted-foreground">{page.warning}</p>}
      <div className="min-h-16 max-h-[min(50dvh,22rem)] overflow-y-auto overscroll-contain">
        {!page && !error && <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />正在读取…</p>}
        {page?.sessions.length === 0 && <p className="text-sm text-muted-foreground">{project ? '暂无可继续的历史对话。' : '没有找到此目录的终端会话。'}</p>}
        {page?.sessions.map(s => (
          <button key={s.id} type="button" disabled={s.busy || !!opening} onClick={() => void choose(s)}
            className="flex w-full items-center gap-3 text-left text-sm px-2 py-3 rounded-lg hover:bg-accent disabled:opacity-70">
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 wrap-anywhere">{s.title}</span>
              {project && <span className="block text-xs text-muted-foreground mt-1">
                {s.source === 'desktop' ? (s.busy ? '桌面运行中，结束后刷新' : '桌面 · 创建副本')
                  : s.desktopSync === 'live' ? '桌面同步 · 继续'
                  : s.desktopSync === 'branch' ? '网页分支 · 继续'
                  : s.source === 'copy' ? '桌面副本 · 继续' : providerLabel[provider] + ' · 继续'}
              </span>}
            </span>
            {opening === s.id ? <LoaderCircle className="size-4 animate-spin" /> :
              <span className="text-xs text-muted-foreground">{s.mtime ? new Date(s.mtime).toLocaleDateString() : ''}</span>}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-xs text-destructive wrap-anywhere">{error}</p>}
      <DialogFooter className="flex-row flex-wrap">
        <Button type="button" variant="ghost" onClick={back}>{shared ? '关闭' : '返回'}</Button>
        {(cursor || error) && <Button type="button" variant="outline" disabled={!!opening} onClick={() => load()}>{error ? '重试' : '回到首页'}</Button>}
        {page?.nextCursor && <Button type="button" disabled={!!opening} onClick={() => load(page.nextCursor)}>下一页</Button>}
        {project && <Button type="button" disabled={!!opening} onClick={() => startNewChat(cwd, provider)}><Plus />新建对话</Button>}
      </DialogFooter>
    </>
  );
}
