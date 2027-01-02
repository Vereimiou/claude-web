/* 单条消息渲染：用户气泡 / 助手块序列 / 系统通知。
 * live 表示这是正在进行的流式回合（工具卡片显示「执行中…」而非「已完成」）。 */
import { memo, useEffect, useRef, useState } from 'react';
import { CirclePause, LoaderCircle, Play, RefreshCw, RotateCcw, X } from 'lucide-react';
import { imageDataUrl } from '@/lib/image';
import { useStore } from '@/lib/store';
import { openImage } from '@/lib/preview';
import { providerLabel } from '@/lib/providers';
import { ProviderIcon } from '@/components/ProviderIcon';
import { dismissIssue, ownsDraft, userMessage } from '@/lib/delivery';
import { continueTurn, retryMessage } from '@/lib/stream';
import type { Block, Msg, SendIssue } from '@/lib/types';
import { Markdown } from './Markdown';
import { ThinkingBlock } from './ThinkingBlock';
import { ToolCard } from './ToolCard';
import { RunningIndicator } from './RunningIndicator';
import { CopyButton } from './CopyButton';
import { cn } from '@/lib/utils';

function messageText(blocks: Block[]) {
  return blocks
    .map((b) => (b && b.type === 'text' ? b.text : ''))
    .filter(Boolean)
    .join('\n\n');
}

const MathPreview = memo(Markdown);

// 流式公式按 250 毫秒批量排版，避免每个增量都重新解析整篇 Markdown。
function StreamingMath({ text }: { text: string }) {
  const [preview, setPreview] = useState(text);
  const pending = preview !== text;
  const latest = useRef(text);
  useEffect(() => { latest.current = text; }, [text]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPreview(latest.current), 250);
    return () => clearTimeout(timer);
  }, [pending]);
  return <MathPreview text={preview} />;
}

const BlockView = memo(function BlockView({
  block,
  live,
}: {
  block: NonNullable<Msg['blocks']>[number];
  live: boolean;
}) {
  if (block.type === 'thinking') return <ThinkingBlock text={block.text} />;
  if (block.type === 'tool_use') return <ToolCard block={block} pending={live} />;
  if (block.type === 'image') {
    const src = imageDataUrl(block);
    return (
      <img
        src={src}
        alt="图片"
        role="button" tabIndex={0} onClick={() => openImage(src)}
        onKeyDown={e => { if (e.key === 'Enter') openImage(src); }}
        className="my-1.5 max-h-60 max-w-[min(100%,20rem)] rounded-lg border border-border/60 object-cover cursor-zoom-in hover:brightness-105 transition"
      />
    );
  }
  // 普通流式文本保持轻量。历史记录没有 done 字段，视为已完成。
  if (block.done === false) {
    if (/\$[^$]+\$|\\[)\]]/.test(block.text)) return <StreamingMath text={block.text} />;
    return <div className="whitespace-pre-wrap wrap-anywhere text-[14.5px] leading-[1.75]">{block.text}</div>;
  }
  return <Markdown text={block.text} />;
});

function DeliveryNotice({ issue }: { issue: SendIssue }) {
  const busy = useStore(s => s.status === 'running' || s.status === 'starting' || !!s.pendingImages[s.chatId]);
  const rejected = issue.state === 'rejected';
  const action = rejected ? '重新发送' : '检查发送状态';
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-2 text-xs leading-5">
      <span role="status" className={cn('flex-1 min-w-28 wrap-anywhere', rejected ? 'text-destructive' : 'text-amber')}>
        {rejected && '未发送 · '}{issue.reason}
      </span>
      {issue.state === 'checking' ? <LoaderCircle size={14} className="animate-spin" /> : (
        <div className="flex items-center">
          {issue.state !== 'expired' && (
            <button type="button" title={action} disabled={rejected && busy}
              onClick={() => void retryMessage(issue.key)}
              className="inline-flex min-h-8 max-md:min-h-11 items-center gap-1.5 rounded-lg px-2 font-medium text-primary hover:bg-accent disabled:opacity-50">
              {rejected ? <RotateCcw size={14} /> : <RefreshCw size={14} />} {action}
            </button>
          )}
          {issue.state !== 'unknown' && (
            <button type="button" title="移除提示" aria-label="移除提示" onClick={() => dismissIssue(issue.key)}
              className="inline-flex size-8 max-md:size-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent">
              <X size={15} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function IssueMessage({ issue, noticeOnly }: { issue: SendIssue; noticeOnly: boolean }) {
  const restored = useStore(s => ownsDraft(issue, s));
  if (!noticeOnly && !restored) return <UserBubble msg={userMessage(issue)} issue={issue} />;
  return (
    <div className="mx-auto max-w-[900px] px-4 md:px-6 py-1">
      <div className="rounded-xl border border-border bg-card px-3 py-1">
        <DeliveryNotice issue={issue} />
        {noticeOnly && (
          <details className="pb-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">查看待确认内容</summary>
            <UserBubble msg={userMessage(issue)} />
          </details>
        )}
      </div>
    </div>
  );
}

function AssistantHeader({ live }: { live: boolean }) {
  const provider = useStore(s => s.provider);
  return (
    <div className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground">
      <ProviderIcon provider={provider} className="size-4 shrink-0" />
      <span className="font-medium">{providerLabel[provider]}</span>
      {live && <RunningIndicator />}
    </div>
  );
}

function StoppedTurn({ reason, version }: NonNullable<Msg['interruption']>) {
  const latest = useStore(s => version && s.messages.at(-1)?.interruption?.version === version
    && !s.sendIssues.some(issue => issue.continueFrom === version));
  const busy = useStore(s => s.status === 'running' || s.status === 'starting' || !!s.pendingImages[s.chatId]);
  return <div role="status" data-turn-stopped
    className="my-2 flex items-center gap-2 rounded-xl border border-amber/35 bg-amber/5 px-3 py-2.5">
    <CirclePause size={17} className="shrink-0 text-amber" />
    <div className="min-w-0 flex-1 text-[13px] leading-5">
      <div className="font-medium">本轮已停止</div>
      <div className="wrap-anywhere text-muted-foreground">{reason}</div>
    </div>
    {latest && version && <button type="button" disabled={busy}
      title="核对进度并继续可执行的步骤，跳过被拒绝的操作" onClick={() => void continueTurn(version)}
      className="inline-flex min-h-9 max-md:min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
      <Play size={14} />继续
    </button>}
  </div>;
}

export const MessageItem = memo(function MessageItem({ msg, live }: { msg: Msg; live: boolean }) {
  if (msg.issue) return <IssueMessage issue={msg.issue} noticeOnly={msg.role === 'system'} />;
  if (msg.role === 'system') {
    if (msg.interruption) return <div className="mx-auto max-w-[900px] px-4 md:px-6">
      <StoppedTurn {...msg.interruption} />
    </div>;
    return (
      <div className={cn('mx-auto max-w-[900px] px-4 md:px-6 py-1 text-center text-xs wrap-anywhere', msg.isError ? 'text-destructive' : 'text-muted-foreground')}>
        {msg.text}
      </div>
    );
  }

  if (msg.role === 'user') return <UserBubble msg={msg} />;

  const blocks = msg.blocks || [];
  return (
    <div className="mx-auto max-w-[900px] px-4 md:px-6 py-2">
      <AssistantHeader live={live} />
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} live={live && !!b && b.type === 'tool_use'} />
      ))}
      {blocks.some(b => b?.type === 'text' && b.text) && (
        <div className="-ml-2 mt-1">
          <CopyButton label="复制回复" caption="复制回复" text={() => messageText(blocks)} />
        </div>
      )}
      {msg.interruption && <StoppedTurn {...msg.interruption} />}
    </div>
  );
});

function UserBubble({ msg, issue }: { msg: Msg; issue?: SendIssue }) {
  const blocks = msg.blocks || [];
  const images = blocks.filter((b): b is Extract<Block, { type: 'image' }> => !!b && b.type === 'image');
  const text = messageText(blocks);
  return (
    <div className="mx-auto max-w-[900px] px-4 md:px-6 py-2 flex justify-end items-end gap-1">
      <CopyButton label="复制消息" text={text} />
      <div className={cn(
        'min-w-0 max-w-[85%] rounded-[14px_14px_4px_14px] px-4 py-2.5 bg-gradient-to-br from-primary/25 to-primary/10 border',
        issue?.state === 'rejected' ? 'border-destructive/50' : 'border-primary/20',
      )}>
        {images.length > 0 && (
          <div className={cn('flex flex-wrap gap-2', text && 'mb-2')}>
            {images.map((im, idx) => {
              const src = imageDataUrl(im);
              return (
                <img
                  key={idx}
                  src={src}
                  alt={`图片 ${idx + 1}`}
                  role="button" tabIndex={0} onClick={() => openImage(src)}
                  onKeyDown={e => { if (e.key === 'Enter') openImage(src); }}
                  className="max-h-52 max-w-[min(100%,240px)] rounded-lg border border-border/60 object-cover cursor-zoom-in hover:brightness-105 transition"
                />
              );
            })}
          </div>
        )}
        {text && <Markdown text={text} />}
        {issue && <div className="mt-2 border-t border-border/60 pt-1"><DeliveryNotice issue={issue} /></div>}
      </div>
    </div>
  );
}
