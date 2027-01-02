'use strict';
/* 在没有 Claude、也没有 ~/.claude/projects 的主机上端到端测试两个 RPC 后端。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { serverUrl } = require('./cdp-fixture');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { codex } = require('../server/codex');
const { antigravity } = require('../server/antigravity');
const { createApprovals } = require('../server/approvals');
const { createTurn } = require('../server/agent-turn');

async function start(t, overrides = {}, share = false, setup) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-agents-'));
  const cwd = path.join(home, '测试 项目');
  fs.mkdirSync(cwd);
  const token = 'mock-token';
  const log = path.join(home, 'agent.jsonl');
  const mock = path.join(__dirname, 'mock-agent.js');
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
    CLAUDE_EXE: path.join(home, 'missing'), CODEX_EXE: mock, AGY_EXE: mock,
    AGENT_LOG: log, MOCK_NATIVE_ID: 'same-id', CLAUDE_WEB_PASSWORD: 'mock-password', CLAUDE_WEB_TOKEN: token,
    MOCK_PROJECT_DIR: cwd, MOCK_LOG: log, ...overrides,
  };
  const extra = setup ? await setup({ home, cwd, env }) : [];
  const server = spawn(process.execPath, [path.join(__dirname, '../server/index.js'),
    '--host', '127.0.0.1', '--port', '0', '--token', token, '--secure-remote', '--open', 'false',
    ...(share ? ['--share-project', cwd] : []), ...(share === 'projectFull' ? ['--allow-project-full', '--project-files'] : []), ...extra],
  { env, cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(async () => {
    if (server.exitCode === null) {
      const done = once(server, 'exit');
      server.kill();
      await done;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const base = await serverUrl(server);
  async function api(route, body, status = 200) {
    const response = await fetch(base + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  async function stream(chatId) {
    const ws = new WebSocket(base.replace('http', 'ws') + '/api/events?chatId=' + chatId + '&token=' + token);
    t.after(() => ws.close());
    const frames = [];
    ws.onmessage = e => frames.push(JSON.parse(e.data));
    await once(ws, 'open');
    const wait = async predicate => {
      for (let i = 0; i < 320; i++) {
        const match = frames.find(predicate);
        if (match) return match;
        await delay(25);
      }
      assert.fail('未收到预期事件，最后几帧 ' + JSON.stringify(frames.slice(-4)));
    };
    return { frames, wait, close: () => ws.close() };
  }
  return { api, base, token, cwd, stream, log: () => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) };
}

test('三个 CLI 只列出浏览范围内的目录，Claude 与 Codex 能直接续聊本机历史', async t => {
  const { api, cwd, stream, log } = await start(t, { CLAUDE_EXE: path.join(__dirname, 'mock-claude.js') });
  const home = path.dirname(cwd);
  const uri = require('node:url').pathToFileURL(cwd).href;
  const config = path.join(home, '.gemini', 'config', 'projects');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'a.json'), JSON.stringify({ id: 'a', name: '项目 A', projectResources: {
    resources: [{ gitFolder: { folderUri: uri } }, { folderUri: require('node:url').pathToFileURL(home).href }],
  } }));
  const claude = path.join(home, 'claude', 'projects', 'sample');
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(home, 'claude', '.claude.json'), JSON.stringify({ projects: { [home]: {} } }));
  fs.writeFileSync(path.join(claude, 'existing.jsonl'), JSON.stringify({ cwd, sessionId: 'existing',
    type: 'user', message: { content: '本机历史' } }) + '\n');
  const ids = {};
  for (const provider of ['antigravity', 'codex', 'claude']) {
    const { projects } = await api('cli/projects', { provider });
    assert.deepEqual(projects.map(p => p.cwd), [cwd]);
    const projectId = ids[provider] = projects[0].id;
    const params = { provider, projectId };
    await api('cli/sessions', { ...params, projectId: '0'.repeat(64) }, 409);
    const page = await api('cli/sessions', params);
    assert.equal(page.sessions.length, 1);
    const entry = page.sessions[0];
    if (provider === 'antigravity') {
      assert.equal(projects[0].name, '项目 A');
      continue;
    }
    if (provider === 'codex') {
      assert.equal(projects[0].name, '桌面工作区');
      assert.ok(log().some(l => l.method === 'thread/list' && l.params.currentAccountOnly));
    }
    const record = provider === 'claude' ? entry : await api('cli/sessions', { ...params, sessionId: entry.id });
    assert.ok(record.recordKey);
    const chatId = 's:' + record.id;
    const live = await stream(chatId);
    await api('chat', { provider, cwd, chatId, sessionId: record.id, recordKey: record.recordKey,
      permissionMode: 'manual', text: '续聊' });
    await live.wait(m => m.d?.type === 'result');
    await api('close', { chatId });
  }
  assert.ok(log().some(l => l.argv?.includes('--resume') && l.argv.includes('existing')));
  assert.ok(log().some(l => l.method === 'thread/resume' && l.params.threadId === 'terminal'));
  await api('cli/sessions', { provider: 'codex', projectId: ids.antigravity }, 409);
});

test('桌面会话只读备份，按版本复用副本，恢复时仍用独立 ACP 目录', async t => {
  let sqlite;
  try { sqlite = require('node:sqlite'); } catch { /* compatible with older Node */ }
  if (!sqlite?.backup) return t.skip('node:sqlite.backup unavailable');
  let index;
  t.after(() => index?.close());
  const { api, cwd, log, stream } = await start(t);
  const gemini = path.join(path.dirname(cwd), '.gemini');
  const dir = path.join(gemini, 'antigravity');
  const config = path.join(gemini, 'config', 'projects');
  fs.mkdirSync(config, { recursive: true });
  fs.mkdirSync(path.join(dir, 'conversations'), { recursive: true });
  const folderUri = require('node:url').pathToFileURL(cwd).href;
  fs.writeFileSync(path.join(config, 'demo.json'), JSON.stringify({ name: '样例', id: 'demo',
    projectResources: { resources: [{ folderUri }] } }));
  const id = '00000000-0000-4000-8000-000000000001';
  const source = path.join(dir, 'conversations', id + '.db');
  const db = new sqlite.DatabaseSync(source);
  db.exec('CREATE TABLE mock(id TEXT)');
  db.close();
  const original = fs.readFileSync(source);
  index = new sqlite.DatabaseSync(path.join(dir, 'conversation_summaries.db'));
  index.exec('CREATE TABLE conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, status, project_id, app_data_dir, step_count)');
  index.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?)').run(
    id, '桌面对话', '2026-01-01 14:20:00+00:00', JSON.stringify([folderUri]), 'CASCADE_RUN_STATUS_RUNNING', 'demo', 'antigravity', 5);
  const provider = 'antigravity';
  const projectId = (await api('cli/projects', { provider })).projects[0].id;
  const params = { provider, projectId };
  const entry = (await api('cli/sessions', params)).sessions.find(s => s.source === 'desktop');
  assert.equal(entry.busy, true);
  const request = { ...params, sessionId: entry.id, source: 'desktop' };
  await api('cli/sessions', request, 409);
  index.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE'");
  await api('cli/sessions', { ...request, sessionId: id }, 409);
  const record = await api('cli/sessions', request);
  assert.equal(record.id, 'antigravity:desktop-' + entry.id);
  assert.equal(log().some(l => l.method === 'session/prompt'), false);
  const chatId = 's:' + record.id;
  const live = await stream(chatId);
  await api('chat', { provider, cwd, chatId, sessionId: record.id, recordKey: record.recordKey, text: '继续' });
  await live.wait(m => m.d?.type === 'result');
  await api('close', { chatId });
  const page = await api('cli/sessions', params);
  assert.ok(page.sessions.find(s => s.source === 'copy' && s.id === record.id && s.recordKey === record.recordKey));
  assert.ok(log().some(l => l.method === 'session/resume' && l.params.sessionId === id));
  assert.equal(log().filter(l => l.args?.includes('claude-web/' + entry.id)).length, 2);
  assert.deepEqual(fs.readFileSync(source), original);
  index.exec("UPDATE conversation_summaries SET last_modified_time='2026-01-02 00:00:00+00:00'");
  await api('cli/sessions', request, 409);
});

test('仅跟踪主机选定的共享桌面对话，空闲后追加消息，网页续聊分叉时保留两个上下文', async t => {
  let sqlite;
  try { sqlite = require('node:sqlite'); } catch { /* older Node */ }
  if (!sqlite?.backup) return t.skip('node:sqlite.backup unavailable');
  const id = '00000000-0000-4000-8000-000000000001';
  const other = id.slice(0, -1) + '2';
  const original = id + '-' + Date.parse('2026-01-01T00:00:00Z');
  let dbPath, source, bytes;
  function update(day, status) {
    const db = new sqlite.DatabaseSync(dbPath);
    db.prepare('UPDATE conversation_summaries SET last_modified_time=?, status=? WHERE conversation_id=?')
      .run('2026-01-0' + day + ' 00:00:00+00:00', 'CASCADE_RUN_STATUS_' + status, id);
    db.close();
  }
  const { api, base, token, log, cwd, stream } = await start(t, {}, true, ({ home, cwd, env }) => {
    const gemini = path.join(home, '.gemini');
    const dir = path.join(gemini, 'antigravity');
    const brain = path.join(dir, 'brain', id);
    fs.mkdirSync(brain, { recursive: true });
    fs.writeFileSync(path.join(brain, 'demo.md'), '# demo');
    fs.writeFileSync(path.join(brain, 'private.md'), 'private');
    fs.linkSync(path.join(brain, 'private.md'), path.join(brain, 'linked.md'));
    const config = path.join(gemini, 'config', 'projects');
    const folderUri = require('node:url').pathToFileURL(cwd).href;
    fs.mkdirSync(config, { recursive: true });
    fs.mkdirSync(path.join(dir, 'conversations'), { recursive: true });
    fs.writeFileSync(path.join(config, 'demo.json'), JSON.stringify({ id: 'demo',
      projectResources: { resources: [{ folderUri }] } }));
    dbPath = path.join(dir, 'conversation_summaries.db');
    const index = new sqlite.DatabaseSync(dbPath);
    index.exec('CREATE TABLE conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, status, project_id, app_data_dir, step_count)');
    for (const uuid of [id, other]) {
      const db = new sqlite.DatabaseSync(path.join(dir, 'conversations', uuid + '.db'));
      db.exec('CREATE TABLE mock(id TEXT)');
      db.close();
      index.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?)').run(
        uuid, '示例', '2026-01-01 00:00:00+00:00', JSON.stringify([folderUri]), 'CASCADE_RUN_STATUS_IDLE', 'demo', 'antigravity', 3);
    }
    index.close();
    source = path.join(dir, 'conversations', id + '.db');
    bytes = fs.readFileSync(source);
    require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, '../server/share-desktop.js'),
      '--share-project', cwd, '--desktop-id', original], { env, cwd, timeout: 15000 });
    update(2, 'RUNNING');
    return ['--follow-desktop', original, '--project-files', '--desktop-artifacts', 'demo.md,linked.md'];
  });
  const list = async () => (await api('sessions')).sessions;
  const read = async s => (await api('session?id=' + encodeURIComponent(s.id) + '&recordKey=' + s.recordKey)).items;
  const [initial] = await list();
  assert.equal(initial.desktopSync, 'live');
  assert.deepEqual((await api('bootstrap')).desktopArtifacts, { id, files: ['demo.md', 'linked.md'] });
  const file = { cwd, parts: [], artifact: id, file: 'demo.md' };
  const response = await fetch(base + '/api/project-files', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(file),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '# demo');
  for (const change of [{ file: undefined }, { file: 'private.md' }, { file: 'linked.md' },
    { artifact: other }, { cwd: path.dirname(cwd) }, { parts: ['nested'] }]) {
    await api('project-files', { ...file, ...change }, 403);
  }
  await api('project-files', { ...file, file: '../demo.md' }, 400);
  assert.equal((await read(initial)).length, 2);
  assert.equal(log().filter(r => r.method === 'session/load').length, 1);
  update(2, 'IDLE');
  const waitFor = async predicate => {
    for (let i = 0; i < 175; i++) {
      if (await predicate()) return;
      await delay(100);
    }
    assert.fail('等待桌面同步超时');
  };
  await waitFor(async () => (await read(initial)).length === 4);
  assert.deepEqual((await read(initial)).map(m => m.blocks[0].text), ['来自终端', '终端回复', '问题1', '回答1']);
  const chatId = 's:' + initial.id;
  const live = await stream(chatId);
  await api('chat', { provider: 'antigravity', chatId, cwd, sessionId: initial.id, recordKey: initial.recordKey, text: '网页续聊' });
  await live.wait(m => m.d?.type === 'result');
  assert.ok(log().some(r => r.args?.includes('claude-web/sync-' + id + '-' + Date.parse('2026-01-02T00:00:00Z'))
    && r.args.includes('--sandbox')));
  update(3, 'IDLE');
  await waitFor(async () => (await list()).length === 2);
  const copies = await list();
  const current = copies.find(s => s.desktopSync === 'live');
  assert.equal(copies.find(s => s.desktopSync === 'branch').id, initial.id);
  assert.equal((await read(current)).at(-1).blocks[0].text, '回答2');
  assert.ok((await read(initial)).some(m => m.blocks[0].text === '网页续聊'));
  assert.equal(log().filter(r => r.method === 'session/load').length, 3);
  assert.ok(!log().some(r => r.params?.sessionId === other));
  assert.deepEqual(fs.readFileSync(source), bytes);
  await api('session/delete', { id: initial.id, recordKey: initial.recordKey });
  await api('project-files', file, 403);
  assert.equal((await api('bootstrap')).desktopArtifacts, undefined);
});

test('共享实例锁定目录、提供方及 ACP 沙箱，不列出个人对话', async t => {
  const { api, cwd, log } = await start(t, {}, true);
  const provider = 'antigravity';
  const parent = path.dirname(cwd);
  const personal = path.join(parent, '.claude-web', 'sessions', provider);
  fs.mkdirSync(personal, { recursive: true });
  fs.writeFileSync(path.join(personal, 'private.jsonl'), JSON.stringify({ cwd, sessionId: provider + ':private' }));
  assert.deepEqual((await api('sessions')).sessions, []);
  assert.deepEqual((await api('bootstrap')).providers.map(p => p.id), [provider]);
  const list = await api('cli/projects', { provider });
  assert.deepEqual(list.projects.map(p => p.cwd), [cwd]);
  await api('folders', {}, 403);
  await api('project-files', { cwd, parts: [] }, 403);
  await api('cli/sessions', { provider, cwd: parent }, 403);
  await api('cli/projects', { provider: 'codex' }, 403);
  const projectId = list.projects[0].id;
  await api('cli/sessions', { provider, projectId, source: 'desktop', sessionId: 'unshared' }, 409);
  const q = { provider, chatId: 'n:outside', text: '不可发送', cwd };
  for (const denied of [{ cwd: parent }, { provider: 'claude' }, { permissionMode: 'bypassPermissions' },
    { permissionMode: 'projectFull' }, { extraArgs: '--add-dir' }]) {
    await api('chat', { ...q, ...denied }, 403);
  }
  await api('cli/sessions', { provider, projectId });
  assert.ok(log().some(l => l.args?.includes('--sandbox') && l.args.includes('--gemini-dir')));
  assert.ok(!log().some(l => l.method === 'session/prompt'));
});

test('共享项目文件仅登录后在固定根目录内只读，拒绝路径穿越、链接、特殊文件和超限文件', async t => {
  const { api, base, token, cwd } = await start(t, {}, 'projectFull');
  const parent = path.dirname(cwd);
  const dir = path.join(cwd, '论文');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '正文.tex'), '示例 $x$');
  for (const file of ['.env', 'private.key', 'id_ed25519', 'draft.md']) fs.writeFileSync(path.join(cwd, file), 'sample');
  const request = (body, auth) => fetch(base + '/api/project-files', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body),
  });
  const q = { cwd, parts: [] };
  assert.equal((await request(q, false)).status, 401);
  assert.equal((await api('bootstrap')).projectFiles, true);
  const list = await api('project-files', q);
  assert.deepEqual(list.entries, [{ name: '论文', directory: true }, { name: 'draft.md', directory: false }]);
  const res = await request({ cwd, parts: ['论文'], file: '正文.tex' }, true);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(await res.text(), '示例 $x$');
  for (const file of ['.env', 'id_ed25519', 'private.key', '../outside', '..\\outside', 'a:b', 'NUL', '']) {
    await api('project-files', { ...q, file }, 400);
  }
  await api('project-files', { ...q, parts: ['..'] }, 400);
  await api('project-files', { ...q, cwd: parent }, 403);
  await api('project-files', { ...q, cwd: dir }, 403);
  fs.symlinkSync(parent, path.join(cwd, 'link'), 'junction');
  await api('project-files', { ...q, parts: ['link'] }, 403);
  fs.writeFileSync(path.join(parent, 'outside'), 'private');
  fs.linkSync(path.join(parent, 'outside'), path.join(dir, 'hardlink'));
  await api('project-files', { cwd, parts: ['论文'], file: 'hardlink' }, 403);
  fs.truncateSync(path.join(cwd, 'draft.md'), 32 * 1024 * 1024 + 1);
  await api('project-files', { ...q, file: 'draft.md' }, 413);
});

test('共享项目完全权限只对沙箱内的命令单次放行，切回人工后重新询问', async t => {
  const { api, cwd, log, stream } = await start(t, {}, 'projectFull');
  const boot = await api('bootstrap');
  assert.deepEqual(boot.providers[0].permissionModes, ['manual', 'plan', 'projectFull']);
  const q = { provider: 'antigravity', cwd, chatId: 'n:shared', permissionMode: 'projectFull', text: '共享审批' };
  await api('chat', { ...q, permissionMode: 'bypassPermissions' }, 403);
  await api('chat', { ...q, cwd: path.dirname(cwd) }, 403);
  const { frames, wait } = await stream(q.chatId);
  for (const [text, decision] of [['共享审批', 'yes'], ['共享审批越界', 'no'], ['共享审批未知', 'no'], ['共享审批不一致', 'no']]) {
    frames.length = 0;
    await api('chat', { ...q, text });
    await wait(m => m.d?.type === 'result');
    assert.equal(log().filter(l => l.id === 'permission').at(-1).result.outcome.optionId, decision);
    assert.equal(frames.some(m => m.approvals?.length), false);
  }
  frames.length = 0;
  await api('chat', { ...q, permissionMode: 'manual' });
  const approval = (await wait(m => m.approvals?.length)).approvals[0];
  await api('approval', { chatId: q.chatId, approvalId: approval.id, decision: 'deny' });
  await wait(m => m.d?.type === 'result');
  assert.ok(log().filter(l => l.args).every(l => l.args.includes('--sandbox') && !l.args.includes('--dangerously-skip-permissions')));
  assert.ok(!log().some(l => l.method === 'session/set_mode' && l.params.modeId === 'auto'));
});

test('旧版 Antigravity 记录对齐退出码与权限结果，成功恢复后不再显示中断', () => {
  const { annotateHistory } = require('../server/antigravity-status');
  const shell = { type: 'tool_use', name: 'run_command', result: JSON.stringify({ exit_code: 1,
    output: 'ssh: Could not resolve hostname example.invalid' }), isError: false };
  const denied = { type: 'tool_use', name: 'run_command', input: { CommandLine: 'echo test', BypassSandbox: true },
    result: 'permission check failed for unsandboxed command', isError: true };
  const answer = { type: 'text', text: '已完成剩余工作' };
  const items = [
    { role: 'assistant', blocks: [shell, denied] },
    { role: 'assistant', blocks: [{ ...denied, input: { CommandLine: 'echo test' } }] },
    { role: 'assistant', blocks: [denied, answer] },
    { role: 'assistant', blocks: [{ ...shell, result: '{"exit_code":0}', isError: false }] },
  ];
  annotateHistory(items, true);
  assert.equal(shell.isError, true);
  assert.match(items[0].interruption.reason, /SSH 无法解析主机名.*沙箱外/);
  assert.match(items[1].interruption.reason, /未明确声明/);
  assert.equal(items[2].interruption, undefined);
  assert.equal(items[3].blocks[0].isError, false);
  assert.equal(items.length, 4);
});

test('共享项目拒绝后只报告原因，不自动重发，跨页面手动继续只接受一次', async t => {
  const { api, cwd, log, stream } = await start(t, {}, 'projectFull');
  const q = { provider: 'antigravity', cwd, chatId: 'n:interrupted', permissionMode: 'projectFull' };
  const live = await stream(q.chatId);
  const calls = () => log().filter(r => r.method === 'session/prompt');
  await api('chat', { ...q, text: '模拟权限中断' });
  const { session_id: id, interruption } = (await live.wait(m => m.d?.type === 'result')).d;
  assert.match(interruption.reason, /SSH 无法解析主机名.*沙箱外/);
  assert.ok(interruption.version);
  assert.equal(log().find(l => l.id === 'permission').result.outcome.optionId, 'no');
  const load = () => api('session?id=' + encodeURIComponent(id));
  const record = await load();
  assert.deepEqual(record.items.at(-1).interruption, interruption);
  assert.equal(record.items.at(-2).blocks.find(b => b.name === 'run_command').isError, true);
  assert.equal(calls().length, 1);
  const next = { ...q, chatId: 's:' + id, sessionId: id, recordKey: record.recordKey, text: '核对后继续',
    continueFrom: interruption.version };
  live.frames.length = 0;
  await api('chat', next);
  const done = await live.wait(m => m.d?.type === 'result');
  assert.equal(done.d.interruption, undefined);
  await api('chat', next, 409);
  assert.equal(calls().length, 2);
  assert.equal(calls()[1].params.prompt[0].text, next.text);
  const updated = await load();
  assert.equal(updated.items.at(-1).blocks.at(-1).text, '收到：核对后继续');
  assert.equal(updated.items.find(m => m.interruption).interruption.version, undefined);
  assert.equal(updated.items.filter(m => m.interruption).length, 1);
  live.frames.length = 0;
  await api('chat', { ...q, text: '模拟取消' });
  const cancelled = (await live.wait(m => m.d?.type === 'result')).d;
  assert.equal(cancelled.interruption.reason, 'Antigravity 取消了本轮。');
  assert.notEqual(cancelled.interruption.version, interruption.version);
  assert.equal(calls().length, 3);
});

test('终端会话按项目导入，导入本身不会发送消息，重开不会覆盖已有记录', { timeout: 30000 }, async t => {
  const { api, cwd, stream, log } = await start(t);
  await api('cli/sessions', { provider: 'claude', cwd }, 400);
  for (const provider of ['codex', 'antigravity']) {
    const params = { provider, cwd };
    const page = await api('cli/sessions', params);
    assert.deepEqual(page.sessions.map(s => s.id), ['terminal']);
    await api('cli/sessions', { ...params, sessionId: 'foreign' }, 409);
    await api('cli/sessions', { ...params, sessionId: '../file' }, 400);
    const options = { ...params, sessionId: 'terminal' };
    const record = await api('cli/sessions', options);
    assert.equal(record.id, provider + ':terminal');
    const history = await api('session?id=' + record.id);
    assert.equal(history.items.length, 2);
    assert.ok(history.items[0].blocks[0].text.startsWith('来自终端'));
    assert.equal(history.items[1].blocks[0].text, '终端回复');
    assert.ok(!JSON.stringify(history).includes('/private/file'));
    const prompts = () => log().filter(l => l.provider === provider && ['turn/start', 'session/prompt'].includes(l.method));
    assert.equal(prompts().length, 0);
    const chatId = 's:' + record.id;
    const live = await stream(chatId);
    await api('chat', { ...params, chatId, sessionId: record.id, recordKey: record.recordKey, text: '继续' });
    await live.wait(m => m.d?.type === 'result');
    assert.equal(prompts().length, 1);
    assert.deepEqual(await api('cli/sessions', options), record);
    assert.equal((await api('session?id=' + record.id)).items.length, 4);
    await api('close', { chatId });
  }
});

test('真实目录与链接导入相同历史，连续用户回合独立，分段仍合并，拒绝目录变化', async t => {
  const { api, cwd, log } = await start(t, { MOCK_HISTORY: 'turns' });
  const alias = path.join(path.dirname(cwd), 'alias');
  fs.symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const other = path.join(cwd, 'other');
  fs.mkdirSync(other);
  for (const provider of ['codex', 'antigravity']) {
    const list = (dir, sessionId, status) => api('cli/sessions', { cwd: dir, provider, sessionId }, status);
    assert.deepEqual((await list(alias)).sessions, (await list(cwd)).sessions);
    await list(alias, 'moved', 409);
    const ref = await list(alias, 'terminal');
    assert.deepEqual(await list(cwd, 'terminal'), ref);
    await list(other, 'terminal', 409);
    const { items } = await api('session?id=' + ref.id);
    assert.deepEqual(items.map(m => m.blocks[0].text), [provider === 'codex' ? 'A\n1' : 'A1', 'B', '回复']);
    if (provider === 'codex') {
      assert.deepEqual(items.slice(0, 2).map(m => m.ts), ['2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z']);
    }
    const { markdown } = await api('session/export', ref);
    assert.equal(markdown.match(/^## 你$/gm)?.length, 2);
    assert.equal(log().filter(row => row.params?.cwd === alias).length, 0);
  }
});

test('两个 CLI 共享网页协议，原生 ID 相同时也各自管理历史和权限', { timeout: 45000 }, async t => {
  const { api, cwd, stream, log } = await start(t);
  const boot = await api('bootstrap');
  assert.equal(boot.claudeVersion, null);
  assert.deepEqual(boot.providers.filter(p => p.version).map(p => p.id), ['codex', 'antigravity']);
  assert.ok(boot.providers.every(p => !p.permissionModes.includes('bypassPermissions')));
  const invalid = { chatId: 'n:invalid', text: 'hello', cwd };
  for (const provider of ['other', 'constructor', '__proto__', null]) {
    await api('chat', { ...invalid, provider }, 400);
  }
  await api('chat', { ...invalid, provider: 'codex', permissionMode: 'default' }, 400);
  await api('chat', { ...invalid, provider: 'codex', sessionId: 'codex:../file' }, 409);

  const records = [];
  for (const provider of ['codex', 'antigravity']) {
    const acp = provider === 'antigravity';
    const chatId = 'n:' + provider;
    const id = provider + ':same-id';
    const live = await stream(chatId);
    const text = '协议测试 ' + provider + ' 🌱';
    const request = { chatId, provider, text, cwd, model: 'test-model', images: [{ mediaType: 'image/png', data: 'YWJj' }],
      permissionMode: 'bypassPermissions', extraArgs: '--invalid-override', deliveryEpoch: boot.deliveryEpoch, requestId: 'first' };
    await api('chat', request);
    await api('chat', request);
    await live.wait(m => m.d?.type === 'result');
    assert.equal(live.frames.find(m => m.d?.subtype === 'init').d.session_id, id);
    assert.ok(live.frames.some(m => m.permissionMode === 'manual'));
    assert.equal(live.frames.map(m => m.d?.event?.delta?.text).filter(Boolean).join(''), '收到：' + text);
    const calls = log().filter(l => l.provider === provider);
    assert.deepEqual(calls[0].args, [acp ? 'acp' : 'app-server']);
    assert.equal(calls[0].cwd, cwd);
    const start = calls.find(l => l.method === (acp ? 'session/new' : 'thread/start')).params;
    assert.equal(start.cwd, cwd);
    if (acp) assert.equal(calls.find(l => l.method === 'session/set_model').params.modelId, 'test-model');
    else {
      assert.equal(start.model, 'test-model');
      assert.equal(start.sandbox, 'read-only');
      assert.equal(start.approvalPolicy, 'on-request');
      assert.equal(start.approvalsReviewer, 'user');
    }
    const prompts = calls.filter(l => l.method === (acp ? 'session/prompt' : 'turn/start'));
    assert.equal(prompts.length, 1);
    const input = acp ? prompts[0].params.prompt : prompts[0].params.input;
    assert.deepEqual(input[0], acp ? { type: 'image', mimeType: 'image/png', data: 'YWJj' }
      : { type: 'image', url: 'data:image/png;base64,YWJj' });
    assert.equal(input[1].text, text);
    const detail = await api('session?id=' + id);
    const ref = { id, recordKey: detail.recordKey };
    records.push(ref);
    assert.equal(detail.provider, provider);
    assert.equal(detail.contextTokens, 64);
    assert.equal(detail.contextWindow, 8192);
    assert.equal(detail.items.length, 2);
    assert.equal(detail.items[0].blocks[0].data, 'YWJj');
    const [thought, tool, reply] = detail.items[1].blocks;
    assert.equal(thought.text, '测试摘要');
    assert.equal(tool.result, '测试输出');
    assert.equal(reply.text, '收到：' + text);
    const other = acp ? 'codex' : 'antigravity';
    await api('chat', { chatId, cwd, provider: other, text }, 409);
    await api('chat', { chatId, cwd, provider, text, recordKey: 'changed' }, 409);
    await api('close', { chatId });
    live.close();

    const history = { chatId: 's:' + id, provider, cwd, sessionId: id, recordKey: ref.recordKey };
    const resumed = await stream(history.chatId);
    await api('chat', { ...history, text: '等待审批', cwd: path.dirname(cwd) }, 409);
    await api('chat', { ...history, text: '等待审批' });
    const approval = (await resumed.wait(m => m.approvals?.length)).approvals[0];
    assert.equal(approval.input.command, 'echo 测试');
    await api('chat', { ...history, text: '不能并发' }, 409);
    const decision = { chatId: history.chatId, approvalId: approval.id, decision: 'allow' };
    await api('approval', decision);
    await api('approval', decision, 409);
    await resumed.wait(m => m.d?.type === 'result');
    const resume = log().find(l => l.method === (acp ? 'session/resume' : 'thread/resume'));
    assert.equal(acp ? resume.params.sessionId : resume.params.threadId, 'same-id');
    const second = await api('session?id=' + id);
    assert.equal(second.items.length, 4);
    assert.equal(second.items.at(-1).blocks.at(-1).text, '收到：' + (acp ? 'yes' : 'accept'));

    resumed.frames.length = 0;
    await api('chat', { ...history, text: '等待停止' });
    const pending = (await resumed.wait(m => m.approvals?.length)).approvals[0];
    const user = resumed.frames.findIndex(m => m.k === 'user-message');
    const assistant = resumed.frames.findIndex(m => m.d?.event?.type === 'message_start');
    assert.ok(user >= 0 && user < assistant, '其他页面在复用进程时也先收到用户消息');
    assert.ok(!JSON.stringify(resumed.frames).includes('上一轮的迟到消息'));
    await api('stop', { chatId: history.chatId });
    await resumed.wait(m => m.d?.type === 'result');
    await api('approval', { ...decision, approvalId: pending.id }, 409);
    assert.ok(log().some(l => l.method === (acp ? 'session/cancel' : 'turn/interrupt')));
    assert.ok(log().some(l => acp ? l.result?.outcome?.outcome === 'cancelled' : l.result?.decision === 'decline'));

    resumed.frames.length = 0;
    await api('chat', { ...history, text: '换权限', permissionMode: 'plan' });
    await resumed.wait(m => m.d?.type === 'result');
    const mode = log().filter(l => l.method === (acp ? 'session/set_mode' : 'thread/resume')).at(-1).params;
    assert.equal(acp ? mode.modeId : mode.approvalPolicy, acp ? 'plan' : 'never');
    await api('chat', { ...history, text: '模拟失败', permissionMode: 'plan' });
    await resumed.wait(m => m.k === 'error' && m.text.includes('模拟 CLI 失败'));
    await api('close', { chatId: history.chatId });
    const failure = (await api('session?id=' + id)).items.at(-1);
    assert.ok(failure.isError && failure.text.endsWith('模拟 CLI 失败'));
    resumed.close();
    await api('session/flags', { ...ref, favorite: true });
    await api('session/rename', { ...ref, title: provider });
    const md = await api('session/export', ref);
    assert.ok(md.markdown.includes(acp ? '## Antigravity' : '## Codex'));
  }
  const sessions = (await api('sessions')).sessions;
  assert.equal(sessions.length, 2);
  assert.ok(sessions.every(s => s.favorite && s.title === s.provider));
  const hits = (await api('sessions/search', { query: '协议测试', favoritesOnly: true })).hits;
  assert.equal(hits.length, 4);
  assert.equal(new Set(hits.map(h => h.provider)).size, 2);
  await api('session/delete', records[0]);
  await api('session?id=' + records[0].id, undefined, 404);
  assert.equal((await api('sessions')).sessions[0].id, records[1].id);
  await api('session/delete', records[1]);
});

test('Antigravity 拒绝不支持的图片，回执、旁观页面、历史及 Markdown 都不会误报投递', async t => {
  const { api, cwd, stream, log } = await start(t, { MOCK_NO_IMAGES: '1' });
  const { deliveryEpoch } = await api('bootstrap');
  const chatId = 'n:images';
  const chat = { chatId, provider: 'antigravity', cwd };
  const live = await stream(chatId);
  const prompts = () => log().filter(row => row.method === 'session/prompt').length;
  const images = [{ mediaType: 'image/png', data: 'YWJj' }];
  async function rejected(requestId, model) {
    const receipt = { requestId, deliveryEpoch, chatId };
    live.frames.length = 0;
    const before = prompts();
    const result = await api('chat', { ...chat, ...receipt, images, text: '未投递', model }, 409);
    assert.match(result.error, /不支持图片/);
    assert.equal((await api('delivery', receipt)).status, 'rejected');
    await live.wait(m => m.k === 'exit');
    assert.equal(prompts(), before);
    assert.ok(!live.frames.some(m => m.k === 'user-message'));
  }
  await api('chat', { ...chat, text: '已投递' });
  await live.wait(m => m.d?.type === 'result');
  const { id, recordKey } = (await api('sessions')).sessions[0];
  const history = () => api('session?id=' + id);
  const original = await history();
  await rejected('reuse');
  await rejected('initial');
  await api('chat', { ...chat, text: '再次发送' });
  await live.wait(m => m.d?.type === 'result');
  await rejected('restart', 'mock-pro');
  const items = (await history()).items;
  assert.deepEqual(items.slice(0, 2), original.items);
  assert.equal(items.length, 4);
  assert.ok(!JSON.stringify(items).includes('未投递'));
  const md = await api('session/export', { id, recordKey });
  assert.equal(md.imageCount, 0);
  assert.ok(!md.markdown.includes('未投递'));
});

test('中断超时等待真实退出，期间拒绝并发，退出后恢复原 Codex 会话', { timeout: 30000 }, async t => {
  const { api, cwd, stream, log } = await start(t);
  const chatId = 'n:force-stop';
  const live = await stream(chatId);
  const post = (text, code) => api('chat', { chatId, provider: 'codex', cwd, text }, code);
  for (const text of ['忽略中断', '忽略中断和SIGTERM']) {
    live.frames.length = 0;
    await post(text);
    await live.wait(m => m.d?.type === 'assistant');
    const starts = () => log().filter(r => r.method === 'thread/start' || r.method === 'thread/resume');
    const before = starts();
    const pid = before.at(-1).pid;
    await api('stop', { chatId });
    await delay(text.endsWith('SIGTERM') && process.platform !== 'win32' ? 3100 : 400);
    await post('不能并发', 409);
    assert.equal(starts().length, before.length);
    const done = await live.wait(m => m.k === 'notice' && m.text.includes('已强制结束'));
    const exit = live.frames.find(m => m.k === 'exit');
    assert.ok(exit && live.frames.indexOf(exit) < live.frames.indexOf(done));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    if (text.endsWith('SIGTERM') && process.platform !== 'win32') assert.equal(exit.signal, 'SIGKILL');
    await post('继续');
    await live.wait(m => m.d?.type === 'result');
    assert.equal(starts().at(-1).params.threadId, 'same-id');
  }
  await api('close', { chatId });
});

test('查询额度只读、并发复用、按 CLI 区分，不传递账号原文', async t => {
  const { api, log } = await start(t);
  assert.equal((await api('bootstrap')).quota, true);
  for (const provider of ['__proto__', 'claude', null]) await api('cli/quota', { provider }, 400);
  await api('cli/quota', { provider: 'codex', refresh: 'true' }, 400);
  const read = () => api('cli/quota', { provider: 'codex' });
  const [a, b, agy] = await Promise.all([read(), read(), api('cli/quota', { provider: 'antigravity' })]);
  assert.deepEqual(a, b);
  assert.deepEqual(await read(), a);
  assert.deepEqual(a.windows.map(w => w.remainingPercent), [87, 65]);
  assert.equal(a.credits, '19.5');
  assert.ok(!JSON.stringify(a).includes('private-account-info'));
  assert.equal(agy.provider, 'antigravity');
  assert.deepEqual(agy.windows.map(w => w.remainingPercent), [62, 40, 0, undefined]);
  assert.equal(agy.windows[3].remainingCount, 8);
  assert.equal(log().filter(l => l.method === 'account/rateLimits/read').length, 1);
  assert.ok(!log().some(l => ['turn/start', 'thread/start', 'session/prompt'].includes(l.method)));
  assert.deepEqual((await api('sessions')).sessions, []);
});

test('查询模型不投递消息，切换强度后继续原会话并记录实际档位', { timeout: 30000 }, async t => {
  const { api, cwd, stream, log } = await start(t);
  assert.equal((await api('bootstrap')).modelOptions, true);
  await api('cli/models', { provider: 'constructor' }, 400);
  for (const provider of ['antigravity', 'codex']) {
    const acp = provider === 'antigravity';
    const model = acp ? 'mock-pro' : 'mock-codex';
    const query = { provider, model };
    const [list] = await Promise.all([api('cli/models', query), api('cli/models', query)]);
    assert.deepEqual(list.efforts.map(o => o.id), ['low', 'high']);
    if (acp) assert.deepEqual(list.models.find(m => m.id === 'mock-basic').efforts, []);
    const calls = method => log().filter(l => l.provider === provider && l.method === method);
    const prompts = () => calls(acp ? 'session/prompt' : 'turn/start');
    assert.equal(calls('initialize').length, 1);
    assert.equal(prompts().length, 0);
    assert.equal((await api('sessions')).sessions.length, acp ? 0 : 1);
    const chatId = 'n:select-' + provider;
    const request = { ...query, cwd, chatId, text: '切换档位' };
    await api('chat', { ...request, effort: ['low'] }, 400);
    await api('chat', { ...request, model: '--help' }, 400);
    const live = await stream(chatId);
    const id = provider + ':same-id';
    for (const effort of ['high', 'low', '']) {
      live.frames.length = 0;
      await api('chat', { ...request, effort });
      await live.wait(m => m.d?.type === 'result');
      const init = live.frames.find(m => m.d?.subtype === 'init').d;
      assert.equal(init.session_id, id);
      assert.equal(init.model, model);
      const active = effort || (acp ? 'low' : '');
      assert.equal(init.effort, active);
      assert.ok(live.frames.some(m => m.k === 'state' && m.model === model && m.effort === active));
      assert.equal((await api('session?id=' + id)).effort, active);
    }
    assert.equal(calls(acp ? 'session/resume' : 'thread/resume').length, 2);
    assert.equal(prompts().length, 3);
    if (acp) {
      const settings = calls('session/set_config_option').map(l => [l.params.configId, l.params.value]);
      assert.deepEqual(settings.slice(0, 2), [['model', model], ['thought_level', 'high']]);
      await api('chat', { ...request, model: 'mock-basic', effort: 'high' });
      await live.wait(m => m.k === 'error' && m.text.includes('思考强度'));
      assert.equal(prompts().length, 3);
    } else assert.deepEqual(prompts().map(l => l.params.effort), ['high', 'low', undefined]);
    await api('close', { chatId });
  }
});

test('Codex 只允许审批当前轮已展示的单个操作，不授予目录或会话权限', async () => {
  const changes = [{ path: 'note.md', diff: '+hello' }];
  const approvals = createApprovals({ canPrompt: () => true, changed() {} });
  const turn = createTurn('test', () => {});
  const rpc = { initialize() {}, call: () => ({ thread: { id: 't' } }) };
  const client = codex({ approvals, turn, rpc });
  await client.open({ cwd: process.cwd(), permissionMode: 'manual' });
  const p = { threadId: 't', turnId: 'now', itemId: 'edit' };
  client.notify('turn/started', { threadId: 't', turn: { id: 'now' } });
  client.notify('item/started', { ...p, item: { type: 'fileChange', id: 'edit', changes } });
  const answers = [];
  const ask = (kind, extra) => client.request('item/' + kind + '/requestApproval',
    { ...p, ...extra }, 1, result => { answers.push(result); return true; });
  ask('fileChange', { grantRoot: process.cwd() });
  ask('fileChange', { turnId: 'old' });
  ask('fileChange', { itemId: 'no-preview' });
  ask('commandExecution', { command: 'example', kind: 'writeStdin' });
  assert.deepEqual(answers, Array(4).fill({ decision: 'decline' }));
  ask('permissions', {});
  assert.deepEqual(answers.at(-1), { permissions: {}, scope: 'turn' });
  assert.equal(approvals.size, 0);
  ask('fileChange', {});
  const [edit] = approvals.snapshot();
  assert.deepEqual(edit.input.changes, changes);
  approvals.decide(edit.id, 'allow');
  assert.deepEqual(answers.at(-1), { decision: 'accept' });
  ask('commandExecution', { networkApprovalContext: { host: 'example.org' } });
  const [network] = approvals.snapshot();
  assert.equal(network.input.network.host, 'example.org');
  client.notify('serverRequest/resolved', { threadId: 't', requestId: 1 });
  assert.equal(approvals.decide(network.id, 'allow'), null);
});

test('Antigravity 兼容 session/load 回放和模型选项，不接受永久授权或无预览请求', async () => {
  const calls = [];
  const rpc = {
    initialize: () => ({ agentCapabilities: { loadSession: true } }),
    call(method, params) {
      calls.push({ method, params });
      return { modes: { currentModeId: 'default' }, configOptions: [
        { category: 'model', id: 'm', currentValue: params.value || 'auto', options: [{ value: 'test' }] },
      ] };
    },
  };
  const approvals = createApprovals({ canPrompt: () => true, changed() {} });
  const ctx = { rpc, approvals, turn: null };
  const client = antigravity(ctx);
  const session = await client.open({ cwd: process.cwd(), permissionMode: 'manual', model: 'test' }, 'saved');
  assert.equal(session.id, 'saved');
  assert.deepEqual(calls.map(c => c.method), ['session/load', 'session/set_config_option']);
  assert.deepEqual(calls[1].params, { sessionId: 'saved', configId: 'm', value: 'test' });
  ctx.turn = createTurn('test', () => {});
  const answers = [];
  const ask = (title, kind) => client.request('session/request_permission', {
    sessionId: 'saved', toolCall: { toolCallId: 'tool', title }, options: [{ kind, optionId: 'ok' }],
  }, 1, value => answers.push(value.outcome.outcome));
  ask('编辑', 'allow_always');
  ask('', 'allow_once');
  assert.deepEqual(answers, ['cancelled', 'cancelled']);
  assert.equal(approvals.size, 0);
  await assert.rejects(client.prompt({ text: '', images: [{}] }), /不支持图片/);
});

test('Antigravity 拒绝只有标题、位置或不完整参数的审批，完整操作仍可单次决定', async () => {
  const notices = [], answers = [];
  const approvals = createApprovals({ canPrompt: () => true, changed() {} });
  const rpc = { initialize: () => ({}), call: () => ({ sessionId: 'sid' }) };
  const ctx = { rpc, approvals, notice: text => notices.push(text), turn: createTurn('model', () => {}) };
  const client = antigravity(ctx);
  await client.open({ cwd: process.cwd() });
  const ask = toolCall => client.request('session/request_permission', {
    sessionId: 'sid', toolCall: { toolCallId: 'op', ...toolCall },
    options: [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }],
  }, 1, v => { answers.push(v.outcome.optionId || v.outcome.outcome); return true; });
  ask({ kind: 'execute', title: '执行' });
  ask({ kind: 'execute', rawInput: {}, locations: [{ path: '/tmp' }] });
  ask({ kind: 'execute', rawInput: { command: '  ', cwd: '/tmp' } });
  ask({ kind: 'edit', rawInput: { file_path: 'test' } });
  ask({ kind: 'edit', content: [{ type: 'diff', newText: 'new' }] });
  client.notify('session/update', { sessionId: 'sid', update: {
    sessionUpdate: 'tool_call', toolCallId: 'op', title: '执行',
  } });
  ask({});
  assert.deepEqual(answers, Array(6).fill('cancelled'));
  assert.equal(notices.length, 6);
  assert.equal(approvals.size, 0);
  ask({ kind: 'execute', rawInput: { command: 'echo preview' } });
  const [command] = approvals.snapshot();
  assert.equal(command.input.command, 'echo preview');
  approvals.decide(command.id, 'allow');
  assert.equal(approvals.decide(command.id, 'allow'), null);
  ask({ kind: 'edit', content: [{ type: 'diff', path: 'test', oldText: 'a', newText: 'b' }] });
  const [edit] = approvals.snapshot();
  assert.equal(edit.input.content[0].newText, 'b');
  approvals.decide(edit.id, 'deny');
  assert.deepEqual(answers.slice(-2), ['yes', 'no']);
});
