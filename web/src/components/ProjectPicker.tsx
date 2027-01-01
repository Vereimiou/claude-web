import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, Folder, LoaderCircle, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { setState, useStore } from '@/lib/store';
import type { Provider } from '@/lib/types';
import { Button } from './ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { CliHistory } from './CliHistory';

interface Project { id: string; name: string; cwd: string }

export function ProjectPicker({ provider, children, back }: {
  provider: Provider; children: ReactNode; back: () => void;
}) {
  const boot = useStore(s => s.boot);
  const shared = boot?.sharedProject;
  const cwd = useStore(s => s.cwd);
  const [projects, setProjects] = useState<Project[]>();
  const [selected, select] = useState<Project>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    api<{ projects: Project[] }>('/api/cli/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider }), signal: request.signal,
    }).then(data => {
      if (!request.signal.aborted) setProjects(data.projects);
    }).catch(e => { if (!request.signal.aborted) setError(e.message); });
    return () => request.abort();
  }, [provider, retry]);

  const current = shared ? projects?.[0] : selected;
  if (current) return <CliHistory provider={provider} cwd={current.cwd} project={current}
    back={() => shared ? setState({ newChatOpen: false }) : select(undefined)} />;

  const filtered = projects?.filter(p => (p.name + ' ' + p.cwd).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <DialogHeader>
      <DialogTitle>{shared || '切换项目'}</DialogTitle>
      <DialogDescription>{shared ? '读取共享项目…' : '选择项目后，可以继续历史对话或新建对话。'}</DialogDescription>
    </DialogHeader>
    {!shared && children}
    {!shared && <Input value={query} placeholder="搜索项目名称或路径" aria-label="搜索项目"
      className="max-lg:h-11" onChange={e => setQuery(e.target.value)} />}
    <div className="min-h-12 max-h-[min(43dvh,24rem)] overflow-y-auto overscroll-contain">
      {!projects && !error && <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />正在读取项目…</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {filtered?.length === 0 && <p className="text-sm text-muted-foreground">
        {query ? '没有匹配的项目。' : '没有可用的本机项目。'}{!query && boot?.remoteCap && !shared && '仅列出远程浏览范围内的项目。'}
      </p>}
      {filtered?.map(p => (
        <button key={p.id} type="button" data-project-id={p.id} onClick={() => select(p)}
          className="flex w-full items-center gap-3 px-2 py-3 rounded-xl hover:bg-accent text-left">
          <Folder className="size-5 shrink-0 text-primary" />
          <span className="flex-1 min-w-0">
            <span className="flex gap-2 items-center text-sm font-medium">
              <span className="truncate">{p.name}</span>
              {p.cwd === cwd && <span className="shrink-0 text-xs text-primary">当前目录</span>}
            </span>
            <span className="block truncate font-mono text-xs text-muted-foreground" title={p.cwd}>{p.cwd}</span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
    <div className="flex justify-between">
      <Button type="button" variant="ghost" onClick={() => shared ? setState({ newChatOpen: false }) : back()}>
        {shared ? '关闭' : '手动选择目录'}
      </Button>
      <Button type="button" variant="outline" onClick={() => { setError(''); setProjects(undefined); setRetry(n => n + 1); }}>
        <RefreshCw />刷新
      </Button>
    </div>
  </>;
}
