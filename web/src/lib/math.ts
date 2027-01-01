/* remark-math 识别美元符号。先转换模型常用的 LaTeX 定界符，跳过代码和双反斜线。
 * 尚未闭合的定界符留到下一次流式更新，不把余下的正文吞进公式。 */
export function normalizeMath(source: string) {
  if (!/\\[[(]/.test(source)) return source;
  const tokens = /^~{3,}|`+|\\[\\()[\]]/gm;
  let result = '', start = 0;
  let code = '', open = '', offset = 0;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    const pos = match.index;
    if (code) {
      if (token === code || (code.length >= 3 && token.startsWith(code))) code = '';
      continue;
    }
    if (token[0] !== '\\') {
      code = token;
      open = '';
    } else if (token === '\\(' || token === '\\[') {
      open = token;
      offset = pos;
    } else if ((open === '\\(' && token === '\\)') || (open === '\\[' && token === '\\]')) {
      const tex = source.slice(offset + 2, pos).trim();
      if (tex && !tex.includes('\n\n')) {
        const delimiter = open === '\\(' ? '$' : '$$';
        result += source.slice(start, offset) + delimiter + tex + delimiter;
        start = pos + 2;
      }
      open = '';
    }
  }
  return result + source.slice(start);
}
