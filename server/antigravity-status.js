'use strict';

// ACP 的 completed 表示工具调用结束。命令本身仍可能返回非零退出码。
function commandFailure(output) {
  if (typeof output === 'string' && output.trimStart().startsWith('{')) {
    try { output = JSON.parse(output); } catch { return ''; }
  }
  const code = output?.exit_code ?? output?.exitCode;
  if ((typeof code !== 'number' && typeof code !== 'string') || !/^-?\d{1,12}$/.test(String(code)) || Number(code) === 0) return '';
  if ([output.output, output.stderr].some(s => typeof s === 'string' && /ssh:\s*Could not resolve hostname/i.test(s))) {
    return 'SSH 无法解析主机名。';
  }
  return '命令退出码为 ' + code + '。';
}

function restriction(input, args) {
  if (input?.BypassSandbox === true || args?.BypassSandbox === true) {
    return '共享项目不允许在沙箱外执行命令。';
  }
  if (input?.CommandLine && (input.BypassSandbox !== false || args?.BypassSandbox !== false)) {
    return '命令未明确声明在沙箱内执行，已被共享项目拒绝。';
  }
  if (input?.CommandLine && args?.CommandLine !== input.CommandLine) {
    return '审批参数中的命令不一致，已拒绝执行。';
  }
  return '这项操作需要共享项目以外的权限，已被拒绝。';
}

// 旧版没有保留结束原因。只在回放时标注已有证据，不改写对话或改变搜索结果的消息下标。
function annotateHistory(items, shared) {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.role !== 'assistant') continue;
    let failure = '', denied = '';
    for (const b of item.blocks) {
      if (b.type === 'text' && b.text.trim()) { failure = denied = ''; continue; }
      if (b.type !== 'tool_use') continue;
      if (b.name === 'run_command' || b.input?.CommandLine) {
        const issue = commandFailure(b.result);
        if (issue) {
          b.isError = true;
          failure ||= issue;
        }
      }
      if (b.isError && /^permission check failed\b/i.test(b.result || '')) {
        denied = shared && b.input?.BypassSandbox !== false
          ? restriction(b.input, b.input) : '操作未获授权，未收到后续回复。';
      }
    }
    if (denied && items[i + 1]?.role !== 'system') item.interruption = { reason: failure + denied };
  }
}

module.exports = { commandFailure, restriction, annotateHistory };
