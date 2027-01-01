'use strict';
/* 仅供项目所有者从终端使用。共享 HTTP 实例不提供个人桌面索引或导入权限。 */
const { SHARE, argv } = require('./config');
const { createProjects } = require('./projects');
const { readNativeSessions } = require('./cli-history');
const agy = require('./desktop-agy');

async function main() {
  if (!SHARE) throw new Error('请用 --share-project 指定项目目录。');
  const { resolve } = createProjects([{ real: SHARE.root }]);
  const project = { cwd: SHARE.root, ids: new Set() };
  agy.addProjects((dir, name, mtime, id) => {
    if (resolve(dir) === SHARE.root) project.ids.add(id);
  });
  const entries = agy.sessions(project, resolve);
  const selected = argv['desktop-id'];
  if (!selected) {
    console.table(entries.map(({ id, title, busy }) => ({ id, title, busy })));
    console.log('使用 --desktop-id 指定上表中已结束的对话，即可将其副本共享给所有项目成员。');
    return;
  }
  const signal = AbortSignal.timeout(60000);
  const entry = entries.find(item => item.id === selected);
  await agy.prepareCopy(entry, signal, copy => readNativeSessions({
    provider: 'antigravity', cwd: SHARE.root, sessionId: copy.id, copy,
  }, signal));
  console.log('已将对话副本加入共享项目。');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
