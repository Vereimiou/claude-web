'use strict';
/* ACP 只能恢复自己数据目录中的会话。桌面索引只读，用户选中后才为这一版
 * 对话做 SQLite 快照。之后的 ACP 操作始终指向独立目录，不向桌面库写入。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { SHARE } = require('./config');

const home = path.join(os.homedir(), '.gemini');
const desktop = path.join(home, 'antigravity');
const dataRoot = SHARE ? path.join(os.homedir(), SHARE.geminiDir) : home;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const prefix = 'antigravity:desktop-';

function folder(uri) {
  try {
    const url = new URL(uri);
    if (url.protocol === 'file:' && !url.host) return fileURLToPath(url);
  } catch { /* 不是本机文件夹 */ }
}

function addProjects(add) {
  const dir = path.join(home, 'config', 'projects');
  let files;
  try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const f of files) {
    if (!f.isFile() || !f.name.endsWith('.json')) continue;
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, f.name), 'utf8'));
      if (typeof p.id !== 'string' || !p.id) continue;
      for (const resource of p.projectResources?.resources || []) {
        add(folder(resource.folderUri || resource.gitFolder?.folderUri), p.name, 0, p.id);
      }
    } catch { /* 一个损坏的配置不影响其他项目 */ }
  }
}

function sqlite() {
  try {
    const db = require('node:sqlite');
    if (db.backup) return db;
  } catch { /* 旧 Node 仍可使用 CLI 会话 */ }
  throw new Error('桌面副本需要带 node:sqlite 和 backup 的 Node.js，建议使用 Node.js 24。');
}

function regularFile(file) {
  try { return fs.lstatSync(file).isFile(); } catch { return false; }
}

function sessions(project, resolve, onlyId) {
  const index = path.join(desktop, 'conversation_summaries.db');
  if (!project.ids.size || !regularFile(index)) return [];
  const { DatabaseSync } = sqlite();
  let db;
  try {
    db = new DatabaseSync(index, { readOnly: true });
    const query = "SELECT conversation_id, title, last_modified_time, workspace_uris, status, project_id "
      + "FROM conversation_summaries WHERE app_data_dir='antigravity' AND step_count>0";
    const rows = onlyId ? db.prepare(query + ' AND conversation_id=?').all(onlyId) : db.prepare(query).all();
    const result = [];
    for (const r of rows) {
      if (!project.ids.has(r.project_id) || !uuid.test(r.conversation_id)) continue;
      let uris;
      try { uris = JSON.parse(r.workspace_uris); } catch { continue; }
      // 仅展示与选定目录匹配且所有工作目录都在浏览范围内的对话。
      if (!Array.isArray(uris) || !uris.length) continue;
      const roots = uris.map(uri => resolve(folder(uri)));
      if (roots.includes(null) || !roots.includes(project.cwd)) continue;
      if (!regularFile(path.join(desktop, 'conversations', r.conversation_id + '.db'))) continue;
      const mtime = Date.parse(r.last_modified_time.replace(' ', 'T'));
      if (!Number.isSafeInteger(mtime) || mtime < 0) continue;
      result.push({ id: r.conversation_id + '-' + mtime, title: r.title?.slice(0, 120) || '未命名对话',
        source: 'desktop', mtime, busy: r.status !== 'CASCADE_RUN_STATUS_IDLE' });
    }
    return result;
  } catch {
    throw new Error('暂时无法读取 Antigravity 桌面索引，请检查版本或稍后重试。');
  } finally { db?.close(); }
}

// 按源 ID 和桌面修改时间区分副本。仅使用服务端重新核验过的标识构造路径。
function copyInfo(webId, managed = false) {
  if (!webId?.startsWith(prefix)) return null;
  const key = webId.slice(prefix.length);
  const id = key.slice(0, 36);
  if (!uuid.test(id) || !/^-\d{1,16}$/.test(key.slice(36))) throw new Error('桌面副本编号无效');
  const app = 'claude-web/' + (managed ? 'sync-' : '') + key;
  const dir = path.join(dataRoot, app, 'conversations');
  return { id, dir, file: path.join(dir, id + '.db'), args: ['--app-data-dir', app] };
}

function checkDirs(dir, create) {
  const paths = [path.join(home, 'claude-web')];
  if (SHARE) paths.push(dataRoot, path.join(dataRoot, 'claude-web'));
  for (const location of [...paths, path.dirname(dir), dir]) {
    if (create) {
      try { fs.mkdirSync(location, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (!fs.lstatSync(location).isDirectory()) throw new Error('桌面副本目录无效');
  }
}

function copyArgs(webId, revision) {
  let info = copyInfo(webId);
  if (!info) return [];
  if (SHARE && revision) info = copyInfo(prefix + info.id + '-' + revision, true);
  checkDirs(info.dir, false);
  if (!regularFile(info.file)) throw new Error('找不到 Antigravity 桌面副本');
  return info.args;
}

const pending = new Set();
async function prepareCopy(entry, signal, open, managed = false) {
  if (!entry || entry.busy) throw new Error('桌面对话已更新或仍在运行，请刷新列表。');
  const webId = prefix + entry.id;
  if (pending.has(webId)) throw new Error('正在导入该对话，请稍后重试。');
  pending.add(webId);
  try {
    const { id, dir, file, args } = copyInfo(webId, managed);
    checkDirs(dir, true);
    if (!regularFile(file)) {
      const { DatabaseSync, backup } = sqlite();
      const source = path.join(desktop, 'conversations', id + '.db');
      if (!fs.lstatSync(path.dirname(source)).isDirectory() || !regularFile(source)) throw new Error('桌面记录已变化');
      const db = new DatabaseSync(source, { readOnly: true });
      const tmp = path.join(dir, 'snapshot-' + process.pid + '.tmp');
      try {
        await backup(db, tmp, { progress: () => signal.throwIfAborted() });
        signal.throwIfAborted();
        fs.renameSync(tmp, file);
      } finally {
        db.close();
        fs.rmSync(tmp, { force: true });
      }
    }
    return await open({ webId, id, args });
  } finally { pending.delete(webId); }
}

// 只回收同步器生成、已被完整新版替换的临时快照。初始导入和任何网页分支都保留。
async function retireSnapshot(id, revision) {
  if (!SHARE || !revision) return;
  const { dir } = copyInfo(prefix + id + '-' + revision, true);
  checkDirs(dir, false);
  const app = path.dirname(dir);
  const parent = path.join(dataRoot, 'claude-web');
  if (path.relative(parent, await fs.promises.realpath(app)) !== 'sync-' + id + '-' + revision) return;
  await fs.promises.rm(app, { recursive: true, maxRetries: 3 });
}

module.exports = { addProjects, sessions, prepareCopy, copyInfo, copyArgs, prefix, retireSnapshot };
