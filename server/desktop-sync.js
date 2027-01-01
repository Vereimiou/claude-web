'use strict';
/* 主机明确指定一条已共享的桌面记录。只从桌面向共享项目同步，网页续聊始终在副本上进行。 */
const fs = require('node:fs');
const { SHARE } = require('./config');
const agy = require('./desktop-agy');
const { resolveTranscript, appendWebRecords } = require('./transcripts');
const { readNativeSessions } = require('./cli-history');
const { broadcastSessionsChanged } = require('./channel');

function createDesktopSync(key, resolve, findChat) {
  if (!SHARE || typeof key !== 'string') throw new Error('--follow-desktop 需要已共享的项目和桌面副本编号');
  const { id } = agy.copyInfo(agy.prefix + key);
  const prefix = agy.prefix + id + '-';
  const initial = Number(key.slice(37));
  if (!Number.isSafeInteger(initial)) throw new Error('桌面副本编号无效');
  let pending, timer, controller, lastWarning;

  // 只沿本机写入的、同一 UUID 下时间递增的分支标识查找。已删除的共享记录不会被重新公开。
  function head() {
    let stamp = initial;
    for (;;) {
      const record = resolveTranscript(prefix + stamp);
      if (record.error || resolve(record.cwd) !== SHARE.root) return null;
      if (!record.desktopFork) return { ...record, version: record.desktopRevision || stamp };
      if (record.desktopFork <= stamp) return null;
      stamp = record.desktopFork;
    }
  }

  function source() {
    const project = { cwd: SHARE.root, ids: new Set() };
    agy.addProjects((dir, name, mtime, projectId) => {
      if (resolve(dir) === SHARE.root) project.ids.add(projectId);
    });
    return agy.sessions(project, resolve, id).find(s => !s.busy);
  }

  async function sync(signal) {
    const before = head();
    if (!before) return;
    const entry = source();
    if (!entry || entry.mtime <= before.version) return;
    const currentChat = () => findChat('s:' + before.id);
    const busy = chat => chat && (chat.restarting || chat.terminating || chat.status === 'running' || chat.status === 'starting');
    if (busy(currentChat())) return;
    const { rows, title } = await agy.prepareCopy(entry, signal, copy =>
      readNativeSessions({ provider: 'antigravity', cwd: SHARE.root, sessionId: id,
        copy: { ...copy, replayOnly: true } }, signal), true);
    signal.throwIfAborted();
    // 异步回放期间两端都可能发生变更，提交前再次核验。下面的检查和追加在同一轮事件循环完成。
    const target = head();
    const chat = currentChat();
    if (!target || target.id !== before.id || target.recordKey !== before.recordKey
        || target.version !== before.version || busy(chat) || source()?.id !== entry.id) return;
    const old = fs.readFileSync(target.file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line))
      .filter(row => row.type === 'user' || row.type === 'assistant');
    const same = old.length <= rows.length && old.every((r, i) => r.type === rows[i].type
      && JSON.stringify(r.message) === JSON.stringify(rows[i].message));
    const marker = { type: 'desktop-sync', revision: entry.mtime };
    if (same) {
      // 正在使用的 ACP 进程不能被换掉底层上下文。
      if (chat?.proc) return;
      appendWebRecords(target.id, target.recordKey, [...rows.slice(old.length), marker]);
      if (target.desktopRevision) void agy.retireSnapshot(id, target.desktopRevision).catch(() => {});
    } else {
      // 网页已续聊或桌面编辑了旧消息，避免把不同上下文拼在一起。原分支仍能继续。
      const next = prefix + entry.mtime;
      appendWebRecords(next, null, [{ type: 'ai-title', cwd: SHARE.root, aiTitle: title }, ...rows, marker]);
      appendWebRecords(target.id, target.recordKey, [{ type: 'desktop-sync', fork: entry.mtime }]);
    }
    broadcastSessionsChanged();
    return { added: same ? rows.length - old.length : rows.length, fork: !same };
  }

  function refresh() {
    if (pending) return pending;
    controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
    pending = sync(signal).finally(() => { pending = null; });
    return pending;
  }

  function start(log) {
    const poll = () => !pending && refresh().then(result => {
      if (result) log('桌面同步完成', result.added, result.fork ? '另存分支' : '追加');
      lastWarning = false;
    }, () => {
      if (!lastWarning) log('暂时无法同步指定的桌面对话，将自动重试');
      lastWarning = true;
    });
    timer = setInterval(poll, 10000);
    timer.unref();
    poll();
  }
  function mark(sessions) {
    const current = head();
    if (!current) return;
    for (const s of sessions) {
      if (s.id === current.id && s.recordKey === current.recordKey) s.desktopSync = 'live';
      else if (s.id.startsWith(prefix)) s.desktopSync = 'branch';
    }
  }
  return { id, active: () => !!head(), mark, start, refresh, stop() { clearInterval(timer); controller?.abort(); } };
}

module.exports = { createDesktopSync };
