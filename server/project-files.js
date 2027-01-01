'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { folderName, resolveFolder } = require('./folders');

const PAGE = 100;
const LIMIT = 32 * 1024 * 1024;
const order = new Intl.Collator('zh-CN', { numeric: true });

// 文件名和每级目录都是单独的路径分量。拒绝隐藏项、设备名、备用数据流和常见密钥。
function visible(name) {
  return folderName(name) && !/[:\u202a-\u202e\u2066-\u2069]/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
    && !/^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|.*\.(?:pem|key|p12|pfx|keystore))$/i.test(name)
    && !(process.platform === 'win32' && /~\d/.test(name));
}

// 桌面产物按文件名逐个授权。只接受已跟踪的会话，不允许把 brain 目录变成浏览入口。
function createArtifactScope(names, desktopSync) {
  if (names === undefined) return () => undefined;
  const files = typeof names === 'string' ? names.split(',').map(s => s.trim()) : [];
  if (!desktopSync || !files.length || !files.every(f => visible(f) && /\.(md|png|jpe?g|gif|webp)$/i.test(f))) {
    throw new Error('--desktop-artifacts 需要 --follow-desktop、--project-files 和以逗号分隔的 Markdown 或图片文件名');
  }
  return () => desktopSync.active() ? { id: desktopSync.id, files } : undefined;
}

function createFileBrowser(enabled, roots, resolve, getArtifacts = () => undefined) {
  return async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    const denied = () => res.status(403).json({ error: '无法访问此目录或文件。' });
    if (!enabled) return denied();
    const { cwd, parts, offset = 0, file, artifact } = req.body || {};
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || /^[/\\]{2}/.test(cwd)
        || !Array.isArray(parts) || parts.length > 128 || !parts.every(visible)
        || !Number.isSafeInteger(offset) || offset < 0 || (file !== undefined && !visible(file))) {
      return res.status(400).json({ error: '目录或文件名无效。' });
    }
    let handle;
    try {
      // 远程目录只从服务端指定的根逐级进入。共享实例还要求 cwd 恰好是指定项目。
      if (roots) {
        const root = roots.find(r => {
          const rel = path.relative(r.real, cwd);
          return !rel || (!path.isAbsolute(rel) && rel.split(path.sep).every(visible));
        });
        if (!root) return denied();
        const rel = path.relative(root.real, cwd);
        if (!(await resolveFolder(root, rel ? rel.split(path.sep) : []))) return denied();
      }
      const real = resolve(cwd);
      if (!real) return denied();
      let base = real, segments = parts;
      if (artifact !== undefined) {
        const scope = getArtifacts();
        if (!scope || scope.id !== artifact || parts.length || !scope.files.includes(file)) return denied();
        base = os.homedir();
        segments = ['.gemini', 'antigravity', 'brain', scope.id];
      }
      const verifyFolder = () => resolveFolder({ real: base, path: base }, segments);
      const folder = await verifyFolder();
      if (!folder) return denied();
      if (file === undefined) {
        const entries = [];
        for await (const item of await fs.promises.opendir(folder.real)) {
          if (res.destroyed) return;
          if (visible(item.name) && (item.isDirectory() || item.isFile())) {
            entries.push({ name: item.name, directory: item.isDirectory() });
          }
        }
        if (!(await verifyFolder())) return denied();
        entries.sort((a, b) => b.directory - a.directory || order.compare(a.name, b.name));
        const end = offset + PAGE;
        return res.json({ entries: entries.slice(offset, end), total: entries.length, next: end < entries.length ? end : null });
      }

      const target = path.join(folder.real, file);
      const before = await fs.promises.lstat(target, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n) return denied();
      const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
      handle = await fs.promises.open(target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      // 只传输校验过的句柄，避免重新按名称打开。拒绝链接和打开期间被替换的文件。
      const stat = await handle.stat({ bigint: true });
      if (await fs.promises.realpath(target) !== target || !(await verifyFolder())) return denied();
      const after = await fs.promises.lstat(target, { bigint: true });
      if (![stat, after].every(s => s.isFile() && s.nlink === 1n && s.ino === before.ino && s.dev === before.dev)) return denied();
      if (stat.size > LIMIT) return res.status(413).json({ error: '文件超过 32 MB，暂不支持预览或下载。' });
      res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Content-Length': String(stat.size) });
      if (stat.size === 0n) return res.end();
      await pipeline(handle.createReadStream({ end: Number(stat.size) - 1 }), res);
    } catch {
      if (!res.headersSent && !res.destroyed) res.status(404).json({ error: '文件不存在或无法读取，请刷新目录。' });
    } finally {
      await handle?.close();
    }
  };
}

module.exports = { createArtifactScope, createFileBrowser };
