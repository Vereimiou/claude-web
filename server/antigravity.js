'use strict';
/* Antigravity CLI 的 Agent Client Protocol (ACP v1)。CLI 自己负责文件和终端操作。 */
const { configOption, antigravityVariant } = require('./model-options');
const { SHARE } = require('./config');
const { commandFailure, restriction } = require('./antigravity-status');
// 共享项目始终保留 CLI 的权限检查，只对符合下方条件的沙箱命令逐次作答。
const modes = { manual: 'default', projectFull: 'default', acceptEdits: 'accept-edits', plan: 'plan' };

const nonempty = value => typeof value === 'string' && !!value.trim();

// 标题和位置本身不能证明会执行什么。只根据实际展示的参数核对命令或改动。
function canPreview(kind, input) {
  const command = input.command ?? input.CommandLine ?? input.commandLine ?? input.command_line;
  if (kind === 'execute' || (kind !== 'edit' && command != null)) {
    return nonempty(command) || (Array.isArray(command) && nonempty(command[0]) && command.every(s => typeof s === 'string'));
  }
  const diffs = Array.isArray(input.content) ? input.content.filter(c => c?.type === 'diff') : [];
  if (kind === 'edit' || diffs.length) {
    if (diffs.length) return diffs.every(d => nonempty(d.path) && typeof d.newText === 'string'
      && d.oldText !== d.newText && (d.newText || nonempty(d.oldText)));
    const target = input.file_path ?? input.path ?? input.TargetFile ?? input.AbsolutePath;
    if (!nonempty(target)) return false;
    return nonempty(input.diff) || nonempty(input.patch) || nonempty(input.content) || nonempty(input.CodeContent)
      || (typeof input.old_string === 'string' && typeof input.new_string === 'string' && input.old_string !== input.new_string)
      || (typeof input.TargetContent === 'string' && typeof input.ReplacementContent === 'string'
        && input.TargetContent !== input.ReplacementContent);
  }
  return Object.entries(input).some(([key, value]) =>
    !['description', 'title', 'name', 'kind', 'cwd'].includes(key)
      && (nonempty(value) || (Array.isArray(value) && value.some(v => nonempty(v?.path) || nonempty(v?.content?.text)))));
}

async function configureModel(rpc, session, model, effort) {
  const { sessionId } = session;
  const config = key => configOption(session.configOptions, key);
  const supports = (option, value) => option?.options.some(o => o.value === value);
  const unsupported = () => new Error('当前 Antigravity 模型不支持所选思考强度，请重新选择');
  async function set(option, value) {
    if (option.currentValue === value) return;
    const result = await rpc.call('session/set_config_option', { sessionId, configId: option.id, value });
    // 切换模型后，只有新的配置才反映该模型支持的思考强度。
    session.configOptions = result.configOptions;
    if (result.configOptions?.find(o => o.id === option.id)?.currentValue !== value) {
      throw new Error('Antigravity 未应用所选模型或思考强度');
    }
  }

  const selector = config('model');
  if (selector && (!model || selector.currentValue === model || supports(selector, model))) {
    if (model) await set(selector, model);
    const level = config('thought_level');
    if (!effort || level) {
      if (effort) {
        if (!supports(level, effort)) throw unsupported();
        await set(level, effort);
      }
      return { model: model || selector.currentValue, effort: effort || level?.currentValue || '' };
    }
  }

  // 兼容旧版 ACP 和此前手填的完整 ID（如 gemini-4-neon-high）。
  const variant = antigravityVariant(session, model, effort);
  if (effort && !variant) throw unsupported();
  const modelId = variant?.modelId || model || session.models?.currentModelId || '';
  if (modelId && modelId !== session.models?.currentModelId) {
    await rpc.call('session/set_model', { sessionId, modelId });
  }
  return { model: variant?.id || modelId, effort: variant?.effort || '' };
}

function antigravity(ctx) {
  const { rpc, approvals } = ctx;
  let sessionId;
  let projectFull = false;
  let imagesSupported;
  let part = 0;
  let previous;
  let denied = '', failure = '', replied = false;
  const kinds = new Map();

  function validate({ images }) {
    if (images?.length && !imagesSupported) {
      throw Object.assign(new Error('当前 agy 版本不支持图片，请更新后重试'), { code: 'UNSUPPORTED_IMAGES' });
    }
  }

  async function open({ cwd, model, effort, permissionMode }, resume, req) {
    const init = await rpc.initialize();
    const caps = init.agentCapabilities || {};
    imagesSupported = caps.promptCapabilities?.image === true;
    if (req) validate(req);
    // 旧版本只实现 load，回放阶段没有活动 turn，避免把旧消息再次追加到页面。
    const method = !resume ? 'session/new' : caps.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
    const session = await rpc.call(method, { cwd, mcpServers: [], ...(resume && { sessionId: resume }) });
    sessionId = session.sessionId || resume;
    if (!sessionId || (resume && resume !== sessionId)) throw new Error('Antigravity 返回的会话 ID 无效');

    const modeId = modes[permissionMode];
    if (modeId && session.modes?.currentModeId !== modeId) {
      await rpc.call('session/set_mode', { sessionId, modeId });
    }
    projectFull = SHARE?.allowProjectFull && permissionMode === 'projectFull';
    return { id: sessionId, ...await configureModel(rpc, { ...session, sessionId }, model, effort) };
  }

  async function prompt({ text, images }) {
    validate({ images });
    previous = null;
    denied = failure = '';
    replied = false;
    kinds.clear();
    const prompt = images.map(img => ({ type: 'image', mimeType: img.mediaType, data: img.data }));
    if (text.trim()) prompt.push({ type: 'text', text });
    // ACP 在整轮结束时才应答。审批、流式输出和取消都在等待期间处理。
    const result = await rpc.call('session/prompt', { sessionId, prompt }, 0);
    // 部分 ACP 版本在工具授权被拒后取消整轮，甚至会返回 end_turn。只报告停止，不自动补发。
    const reason = result.stopReason;
    if (ctx.stopping) return ctx.finish(null, '已收到停止请求，本轮已结束。');
    if (reason === 'refusal') return ctx.finish('Antigravity 拒绝了本次请求');
    if (reason === 'max_tokens' || reason === 'max_turn_requests') {
      return ctx.finish(null, '已达到本轮生成上限。');
    }
    if (denied) return ctx.finish(null, failure + denied);
    if (reason === 'cancelled') return ctx.finish(null, failure + 'Antigravity 取消了本轮。');
    if (failure || !replied) return ctx.finish(null, failure + 'Antigravity 未返回后续回复。');
    ctx.finish();
  }

  function notify(method, p) {
    const turn = ctx.turn;
    if (!turn || method !== 'session/update' || p.sessionId !== sessionId) return;
    const u = p.update;
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (u.content?.type !== 'text') break;
        if (u.sessionUpdate === 'agent_message_chunk' && u.content.text?.trim()) {
          replied = true;
          denied = failure = '';
        }
        const key = u.sessionUpdate + ':' + (u.messageId || '');
        if (key !== previous) part++;
        previous = key;
        turn.text(part, u.content.text, u.sessionUpdate === 'agent_thought_chunk');
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        previous = null;
        const id = u.toolCallId;
        if (u.kind) kinds.set(id, u.kind);
        const input = u.rawInput ?? turn.toolInput(id) ?? { description: u.title };
        turn.tool(id, u.name || u.title, input);
        if (u.status === 'completed' || u.status === 'failed') {
          const output = u.content?.map(c => c.content?.text || c).filter(Boolean);
          const command = kinds.get(id) === 'execute' || u.name === 'run_command' || input?.CommandLine;
          const issue = command ? commandFailure(u.rawOutput) : '';
          const failed = u.status === 'failed' || !!issue;
          if (issue) failure = issue;
          else if (failed && !failure && !denied) failure = '工具执行失败。';
          turn.result(id, u.rawOutput ?? output ?? u.status, failed);
        }
        break;
      }
      case 'usage_update': turn.usage(u.used, u.size); break;
    }
  }

  function request(method, p, id, respond) {
    if (method !== 'session/request_permission') return false;
    const call = p.toolCall;
    const once = kind => p.options?.find(o => o.kind === kind)?.optionId;
    const yes = once('allow_once');
    const no = once('reject_once');
    const answer = optionId => respond({ outcome: optionId
      ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } });
    if (p.sessionId !== sessionId || !ctx.turn || !call?.toolCallId || !yes || ctx.stopping) {
      answer(null);
      return true;
    }
    if (SHARE && !(call.kind === 'execute' && call.name === 'run_command'
        && call.rawInput?.BypassSandbox === false && call.args?.BypassSandbox === false
        && call.args.CommandLine === call.rawInput.CommandLine && nonempty(call.rawInput.CommandLine))) {
      // 项目内的读写由 CLI 直接处理。越界、缺少沙箱标记或参数不一致时一律拒绝。
      denied = restriction(call.rawInput, call.args);
      answer(no);
      return true;
    }
    const raw = call.rawInput ?? ctx.turn.toolInput(call.toolCallId);
    const kind = call.kind || kinds.get(call.toolCallId);
    const input = { ...((raw && typeof raw === 'object') ? raw : { input: raw }),
      ...(call.locations?.length && { locations: call.locations }), ...(call.content?.length && { content: call.content }) };
    if (!canPreview(kind, input)) {
      denied = '工具参数不足，无法核对操作，已拒绝授权。';
      answer(null);
      ctx.notice?.('已拒绝 Antigravity 的审批请求，操作信息不足，无法核对命令或文件改动。');
      return true;
    }
    if (projectFull) {
      answer(yes);
      return true;
    }
    approvals.requestOnce(id, {
      toolUseId: call.toolCallId, toolName: call.name || kind || 'Antigravity', description: call.title, input,
    }, allow => {
      if (!allow) denied = '操作未获批准。';
      return answer(ctx.stopping ? null : allow ? yes : no);
    });
    return true;
  }

  function interrupt() {
    if (!ctx.turn) return false;
    return rpc.notify('session/cancel', { sessionId });
  }

  return { open, validate, prompt, notify, request, interrupt };
}

module.exports = { antigravity };
