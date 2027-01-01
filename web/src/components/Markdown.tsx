import { lazy, Suspense, type ReactNode } from 'react';
import { FileText, Image as ImageIcon } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { normalizeMath } from '@/lib/math';
import { isProjectLink, isWebImage, messageUrl, openImage, openProjectLink } from '@/lib/preview';
import { CodeBlock } from './CodeBlock';
import { ArtifactCarousel } from './ArtifactCarousel';

const Formula = lazy(() => import('./Formula'));

function FileLink({ url, children, image }: { url: string; children: ReactNode; image?: boolean }) {
  const Icon = image || /\.(?:png|jpeg|jpg|webp|gif|avif|svg)(?:[?#]|$)/i.test(url) ? ImageIcon : FileText;
  return <button type="button" data-file-link title="在右侧预览" className="message-file"
    onClick={() => isWebImage(url) ? openImage(url, typeof children === 'string' ? children : '图片') : openProjectLink(url)}>
    <Icon aria-hidden="true" className="mr-1 inline-block size-[1em] align-[-0.12em]" />{children || '查看文件'}
  </button>;
}

export function Markdown({ text, artifact = false }: { text: string; artifact?: boolean }) {
  const source = normalizeMath(text);
  return (
    <div className="md">
      <ReactMarkdown
        urlTransform={messageUrl}
        remarkPlugins={[remarkGfm, remarkMath]}
        components={{
          /* 块级代码交给 CodeBlock（自带 pre 和头部条），剥掉默认 pre 包装 */
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, node }) => {
            const m = /language-([\w+#.-]+)/.exec(className || '');
            const text = String(children);
            if (artifact && m?.[1] === 'carousel') return <ArtifactCarousel text={text} />;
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
          a: ({ href, children, node }) => {
            if (!href) return <span>{children}</span>;
            if (!isProjectLink(href) && !isWebImage(href)) {
              return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
            }
            const image = node?.children.find(n => n.type === 'element' && n.tagName === 'img');
            const label = image?.type === 'element' ? String(image.properties.alt || '查看图片') : children;
            return <FileLink url={href}>{label}</FileLink>;
          },
          img: ({ src, alt }) => {
            if (typeof src !== 'string' || !src) return <span>{alt}</span>;
            if (isProjectLink(src)) return <FileLink url={src} image>{alt || '查看图片'}</FileLink>;
            if (artifact) return <span>{alt || '外部图片'}</span>;
            return <img src={src} alt={alt || '图片'} loading="lazy" referrerPolicy="no-referrer"
              className="my-2 max-h-64 max-w-full cursor-zoom-in rounded-lg object-contain"
              role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') openImage(src, alt); }}
              onClick={e => { e.preventDefault(); openImage(src, alt); }} />;
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
