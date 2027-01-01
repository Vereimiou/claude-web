'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { CLAUDE_HOME, SHARE } = require('./config');
const { scanSessions } = require('./transcripts');
const { withCliRpc } = require('./cli-probe');
const { readNativeSessions } = require('./cli-history');
const agy = require('./desktop-agy');

function json(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

async function codexProjects(add, signal) {
  await withCliRpc('codex', signal, async rpc => {
    // 老版本没有 project/list，仍可从当前账号的近期线程找到工作目录。
    try {
      let cursor;
      do {
        const page = await rpc.call('project/list', { ...(cursor && { cursor }) });
        for (const p of page.data) {
          for (const root of p.roots) add(root.path, p.name, p.updatedAt * 1000);
        }
        cursor = page.nextCursor;
      } while (cursor);
    } catch {
      signal.throwIfAborted();
      const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
      const state = json(path.join(home, '.codex-global-state.json'));
      for (const p of Object.values(state['local-projects'] || {})) {
        if (Array.isArray(p?.rootPaths)) for (const root of p.rootPaths) add(root, p.name, p.updatedAt);
      }
    }
    const page = await rpc.call('thread/list', { limit: 100, currentAccountOnly: true, modelProviders: [],
      sourceKinds: ['cli', 'vscode', 'appServer', 'exec'], sortKey: 'updated_at' });
    for (const t of page.data) add(t.cwd, '', t.updatedAt * 1000);
  }, { experimentalApi: true });
}

function within(root, dir) {
  const rel = path.relative(root, dir);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function createProjects(roots) {
  const catalogs = new Map();

  function resolve(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || /^[/\\]{2}/.test(dir)) return null;
    if (SHARE && path.relative(SHARE.root, dir)) return null;
    try {
      const real = fs.realpathSync.native(dir);
      if (real === path.parse(real).root || !fs.statSync(real).isDirectory()) return null;
      if (SHARE && real !== SHARE.root) return null;
      if (roots && !roots.some(r => within(r.real, real))) return null;
      return real;
    } catch { return null; }
  }

  async function list(provider, signal) {
    const catalog = new Map();
    function add(dir, name, mtime, nativeId) {
      const cwd = resolve(dir);
      if (!cwd) return;
      const id = createHash('sha256').update(provider + '\0' + cwd).digest('hex');
      // 多目录项目按工作目录列出，由用户明确选择一个，避免自动扩大读写范围。
      const project = catalog.get(id) || { id, cwd, name: '', mtime: 0, ids: new Set() };
      if (!project.name && typeof name === 'string') project.name = name.trim().slice(0, 120);
      if (nativeId) project.ids.add(nativeId);
      if (Number.isFinite(mtime)) project.mtime = Math.max(project.mtime, mtime);
      catalog.set(id, project);
    }

    if (provider === 'antigravity' && !SHARE) agy.addProjects(add);
    if (provider === 'claude') {
      const config = path.join(process.env.CLAUDE_CONFIG_DIR ? CLAUDE_HOME : os.homedir(), '.claude.json');
      for (const dir of Object.keys(json(config).projects || {})) add(dir);
    }
    if (provider === 'codex') await codexProjects(add, signal);
    if (SHARE) add(SHARE.root);
    for (const s of scanSessions()) {
      if (s.provider === provider && !s.conflict) add(s.cwd, '', s.mtime);
    }
    signal.throwIfAborted();
    catalogs.set(provider, catalog);
    return { projects: [...catalog.values()].map(({ id, name, cwd, mtime }) => ({
      id, cwd, name: name || path.basename(cwd), mtime,
    })).sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name, 'zh-CN')) };
  }

  async function history({ provider, projectId, cursor, sessionId, source }, signal) {
    const project = catalogs.get(provider)?.get(projectId);
    if (!project || resolve(project.cwd) !== project.cwd) throw new Error('项目已变更，请返回重新选择。');
    const { cwd } = project;
    if (provider === 'claude') {
      const sessions = scanSessions().filter(s => s.provider === provider && !s.conflict && resolve(s.cwd) === cwd);
      return { sessions: sessions.map(({ id, title, mtime, recordKey }) => ({ id, title, mtime, recordKey })) };
    }
    if (source === 'desktop') {
      if (SHARE || provider !== 'antigravity' || !sessionId || cursor) throw new Error('桌面会话标识无效。');
      const selected = agy.sessions(project, resolve).find(s => s.id === sessionId);
      return agy.prepareCopy(selected, signal, copy =>
        readNativeSessions({ provider, cwd, sessionId: copy.id, copy }, signal));
    }
    const native = () => readNativeSessions({ provider, cwd, sessionId, cursor }, signal);
    if (provider !== 'antigravity' || cursor || sessionId) return native();

    let desktop = [], warning = '';
    // 共享实例只提供已由主机所有者导入的副本，今后的桌面对话不会自动公开。
    if (!SHARE) {
      try { desktop = agy.sessions(project, resolve); } catch (e) { warning = e.message; }
    }
    const copies = scanSessions().filter(s => s.provider === provider && !s.conflict
      && s.id.startsWith(agy.prefix) && resolve(s.cwd) === cwd);
    const page = await native().catch(e => {
      if (!desktop.length && !copies.length) throw e;
      warning = '暂时无法列出 CLI 会话，仍可选择桌面对话。';
      return { sessions: [] };
    });
    const imported = new Set(copies.map(s => s.id));
    page.sessions.push(...copies.map(({ id, title, mtime, recordKey }) => ({ id, title, mtime, recordKey, source: 'copy' })),
      ...desktop.filter(s => !imported.has(agy.prefix + s.id)));
    page.sessions.sort((a, b) => b.mtime - a.mtime);
    return { ...page, warning };
  }
  return { list, history, resolve };
}
module.exports = { createProjects };
