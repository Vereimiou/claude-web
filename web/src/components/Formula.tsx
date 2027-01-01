import { memo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { CopyButton } from './CopyButton';

// 只把 KaTeX 生成的受限 HTML 交给浏览器。解析失败时由 React 转义原文。
export default memo(function Formula({ tex, display, original }: {
  tex: string; display: boolean; original: string;
}) {
  let html: string;
  try {
    if (tex.length > 12000) return <code>{original}</code>;
    html = katex.renderToString(tex, {
      displayMode: display, output: 'htmlAndMathml', throwOnError: true,
      strict: 'ignore', trust: false, maxExpand: 500, maxSize: 20,
    });
  } catch {
    return <code className="math-source">{original}</code>;
  }
  if (!display) {
    return <span className="formula-inline" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return (
    <span className="formula-block">
      <span className="formula-scroll" tabIndex={0} role="group" aria-label="公式" dangerouslySetInnerHTML={{ __html: html }} />
      <CopyButton label="复制 LaTeX 公式" text={tex} />
    </span>
  );
});
