// @ts-nocheck
'use strict';

/**
 * 局域网「手机扫码看 / 遥控」服务：
 * - 仅监听 0.0.0.0 的随机端口，所有路径都带本次会话随机 token，关闭后旧链接立即失效
 * - /m/<token>/               手机端页面（assetsDir 内的 index.html）
 * - /m/<token>/mobile.css|js  页面静态资源
 * - /m/<token>/api/state      电脑端播放器上报的当前状态
 * - /m/<token>/api/cmd        下发遥控命令（播放/暂停/切集/进度/倍速）
 * - /m/<token>/api/downloads  电脑已下载的 MP4 列表
 * - /m/<token>/api/file?id=   按 Range 流式读取已下载 MP4，手机可直接播放
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const ALLOWED_CMDS = ['toggle', 'prev', 'next', 'seek', 'seekBy', 'rate'];

function pickLanIp() {
  const ifs = os.networkInterfaces();
  const cands = [];
  for (const name of Object.keys(ifs || {})) {
    for (const it of ifs[name] || []) {
      if (!it || it.internal) continue;
      const fam = it.family === 4 || it.family === 'IPv4' ? 4 : 0;
      if (fam !== 4) continue;
      if (/^169\.254\./.test(it.address)) continue;
      let score = 1;
      if (/^192\.168\./.test(it.address)) score = 5;
      else if (/^10\./.test(it.address)) score = 4;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(it.address)) score = 3;
      // 常见虚拟网卡（VMware / Hyper-V / WSL / Docker / VPN）排后面，优先真实 Wi-Fi 或有线网卡
      if (/vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|tailscale|zerotier|loopback|npcap|tun|tap|wintun/i.test(String(name || ''))) score = 0;
      cands.push({ address: it.address, score });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  return cands.length ? cands[0].address : '127.0.0.1';
}

class LanServer {
  constructor({ assetsDir, getDownloads, getDownloadTask, onCommand, log = () => {} }) {
    this.assetsDir = assetsDir;
    this.getDownloads = getDownloads || (() => []);
    this.getDownloadTask = getDownloadTask || (() => null);
    this.onCommand = onCommand || (() => {});
    this.log = log;
    this.server = null;
    this.port = 0;
    this.token = '';
    this.ip = '';
    this.playerState = { hasPlayer: false, updatedAt: Date.now() };
  }

  start() {
    if (this.server && this.port) return this.info();
    this.token = this.token || crypto.randomBytes(16).toString('hex');
    this.ip = pickLanIp();
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        try {
          this._handle(req, res);
        } catch (e) {
          this.log('[lan] handler error: ' + ((e && e.stack) || e));
          try { this._json(res, 500, { ok: false, error: 'server error' }); } catch (_) {}
        }
      });
      srv.on('error', (e) => {
        this.log('[lan] listen failed: ' + ((e && e.message) || e));
        reject(new Error('局域网服务启动失败：' + ((e && e.message) || '端口不可用')));
      });
      srv.listen(0, '0.0.0.0', () => {
        this.server = srv;
        this.port = srv.address().port;
        this.log(`[lan] listening ${this.ip}:${this.port}`);
        resolve(this.info());
      });
    });
  }

  stop() {
    if (this.server) {
      try { this.server.close(); } catch (_) {}
      try { if (this.server.closeAllConnections) this.server.closeAllConnections(); } catch (_) {}
    }
    this.server = null;
    this.port = 0;
    this.token = '';
    this.playerState = { hasPlayer: false, updatedAt: Date.now() };
    return true;
  }

  info() {
    const base = `http://${this.ip}:${this.port}`;
    return {
      url: `${base}/m/${this.token}/`,
      base,
      ip: this.ip,
      port: this.port,
      token: this.token,
    };
  }

  setPlayerState(st) {
    const s = st && typeof st === 'object' ? st : { hasPlayer: false };
    this.playerState = { ...s, updatedAt: Date.now() };
  }

  _json(res, status, data) {
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  _text(res, status, text) {
    const body = Buffer.from(String(text), 'utf8');
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
    res.end(body);
  }

  _serveAsset(res, name, headOnly) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(name) || name.indexOf('..') !== -1) return this._text(res, 404, 'not found');
    const file = path.join(this.assetsDir, name);
    let stat;
    try { stat = fs.statSync(file); } catch (_) { return this._text(res, 404, 'not found'); }
    if (!stat.isFile()) return this._text(res, 404, 'not found');
    const ext = path.extname(name).toLowerCase();
    res.writeHead(200, {
      'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });
    if (headOnly) return res.end();
    fs.createReadStream(file).pipe(res);
  }

  _serveDownload(req, res, id, headOnly) {
    const task = this.getDownloadTask(id);
    if (!task || !task.filePath) return this._text(res, 404, 'file not found');
    let stat;
    try { stat = fs.statSync(task.filePath); } catch (_) { return this._text(res, 404, 'file not found'); }
    if (!stat.isFile()) return this._text(res, 404, 'file not found');
    const size = stat.size;
    const headers = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    const range = String(req.headers.range || '');
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      let start = m && m[1] !== '' ? Number(m[1]) : 0;
      let end = m && m[2] !== '' ? Number(m[2]) : size - 1;
      if (!isFinite(start) || start < 0) start = 0;
      if (!isFinite(end) || end >= size) end = size - 1;
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': end - start + 1,
      });
      if (headOnly) return res.end();
      const stream = fs.createReadStream(task.filePath, { start, end });
      stream.on('error', () => { try { res.destroy(); } catch (_) {} });
      stream.pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': size });
    if (headOnly) return res.end();
    const stream = fs.createReadStream(task.filePath);
    stream.on('error', () => { try { res.destroy(); } catch (_) {} });
    stream.pipe(res);
  }

  _handle(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const headOnly = method === 'HEAD';
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') return this._text(res, 405, 'method not allowed');
    let u;
    try { u = new URL(req.url || '/', 'http://lan.local'); } catch (_) { return this._text(res, 400, 'bad request'); }
    const prefix = `/m/${this.token}`;
    if (u.pathname === prefix) {
      res.writeHead(302, { Location: prefix + '/' });
      return res.end();
    }
    if (!u.pathname.startsWith(prefix + '/')) return this._text(res, 404, 'not found');
    const rest = u.pathname.slice(prefix.length + 1);

    if (rest === '' || rest === 'index.html') return this._serveAsset(res, 'index.html', headOnly);
    if (rest === 'mobile.css' || rest === 'mobile.js') return this._serveAsset(res, rest, headOnly);

    if (rest === 'api/state' && (method === 'GET' || headOnly)) {
      return this._json(res, 200, { ok: true, serverNow: Date.now(), state: { ...this.playerState, serverNow: Date.now() } });
    }
    if (rest === 'api/downloads' && (method === 'GET' || headOnly)) {
      let items = [];
      try {
        items = (this.getDownloads() || [])
          .filter((t) => t && t.id && t.filePath && t.status === 'done')
          .map((t) => ({
            id: String(t.id),
            seriesName: t.seriesName || '',
            episodeNo: Number(t.episodeNo) || 1,
            definition: t.definition || '720p',
            size: Number(t.size) || 0,
            createdAt: Number(t.createdAt) || 0,
          }))
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      } catch (_) {}
      return this._json(res, 200, { ok: true, items });
    }
    if (rest === 'api/file' && (method === 'GET' || headOnly)) {
      return this._serveDownload(req, res, u.searchParams.get('id') || '', headOnly);
    }
    if (rest === 'api/cmd' && method === 'POST') {
      let size = 0;
      const chunks = [];
      let aborted = false;
      req.on('data', (c) => {
        if (aborted) return;
        size += c.length;
        if (size > 4096) { aborted = true; try { this._json(res, 413, { ok: false, error: 'payload too large' }); } catch (_) {} req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (aborted) return;
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) { body = null; }
        if (!body || typeof body !== 'object') return this._json(res, 400, { ok: false, error: 'bad json' });
        const cmd = String(body.cmd || '');
        if (!ALLOWED_CMDS.includes(cmd)) return this._json(res, 400, { ok: false, error: 'unknown cmd' });
        const payload = { cmd };
        if (cmd === 'seek') payload.positionMs = Math.max(0, Math.min(86400000, Math.round(Number(body.positionMs) || 0)));
        if (cmd === 'seekBy') payload.seconds = Math.max(-120, Math.min(120, Number(body.seconds) || 0));
        if (cmd === 'rate') payload.rate = Math.max(0.5, Math.min(3, Math.round((Number(body.rate) || 1) * 100) / 100));
        try {
          this.onCommand(payload);
        } catch (e) {
          return this._json(res, 500, { ok: false, error: 'command failed' });
        }
        return this._json(res, 200, { ok: true });
      });
      req.on('error', () => {});
      return;
    }
    return this._text(res, 404, 'not found');
  }
}

module.exports = { LanServer, pickLanIp };
