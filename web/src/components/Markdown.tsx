import { lazy, Suspense } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { normalizeMath } from '@/lib/math';
import { CodeBlock } from './CodeBlock';

const Formula = lazy(() => import('./Formula'));

export function Markdown({ text }: { text: string }) {
  const source = normalizeMath(text);
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        components={{
          /* 块级代码交给 CodeBlock（自带 pre 和头部条），剥掉默认 pre 包装 */
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, node }) => {
            const m = /language-([\w+#.-]+)/.exec(className || '');
            const text = String(children);
            if (m?.[1] === 'math') {
              const pos = node?.position;
              const raw = pos ? source.slice(pos.start.offset, pos.end.offset) : '';
              // 同一行的双美元符号也按独立公式排版。保留诸如 $5 到 $10 的价格区间。
              if (/^\$\d/.test(raw) && /\s\$$/.test(raw) && /^\d/.test(source[pos?.end.offset ?? -1])) return raw;
              const display = !className?.includes('math-inline') || raw.startsWith('$$');
              const tex = text.replace(/\n$/, '');
              const original = raw || '$$\n' + tex + '\n$$';
              return <Suspense fallback={<code>{original}</code>}>
                <Formula tex={tex} display={display} original={original} />
              </Suspense>;
            }
            if (m || text.includes('\n')) {
              return <CodeBlock lang={m?.[1] || ''} code={text.replace(/\n$/, '')} />;
            }
            return <code>{children}</code>;
          },
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
