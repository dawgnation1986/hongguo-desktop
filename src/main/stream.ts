// @ts-nocheck
'use strict';

/**
 * 本地流媒体服务：
 * 主进程拉取加密 DASH 的 init / sidx / moof+mdat 分片，用官方 WASM Worker 解密，
 * 再通过 127.0.0.1 的临时 HTTP 服务提供给渲染进程的 MSE 播放器（边下边解边播）。
 */
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { Decryptor } = require('./decryptor');

let heicConvert = null;
try {
  // App 书城/创作者头像封面大量使用 HEIC，Chromium 对部分 HEIC 变体无法直接解码，这里统一转成 JPEG
  heicConvert = require('heic-convert');
} catch (_) {}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ORIGIN = 'https://hongguoduanju.com';

function parseRange(range) {
  const [a, b] = String(range || '').split('-').map((x) => parseInt(x, 10));
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) throw new Error('无效的 Range: ' + range);
  return { start: a, end: b, length: b - a + 1 };
}

function parseSidx(buf) {
  if (buf.length < 32 || buf.toString('latin1', 4, 8) !== 'sidx') {
    throw new Error('index_range 不是 sidx 盒子');
  }
  let o = 8;
  const version = buf[o];
  o += 4; // version + flags
  o += 4; // reference_ID
  const timescale = buf.readUInt32BE(o);
  o += 4;
  if (version === 0) o += 8;
  else o += 16;
  o += 2; // reserved
  const count = buf.readUInt16BE(o);
  o += 2;
  const refs = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    if (o + 12 > buf.length) break;
    const a = buf.readUInt32BE(o);
    const dur = buf.readUInt32BE(o + 4);
    o += 12;
    refs.push({
      size: a & 0x7fffffff,
      durationSec: dur / timescale,
      startSec: t / timescale,
    });
    t += dur;
  }
  return { timescale, refs, totalSec: t / timescale };
}

function deriveCodecs(init, isVideo) {
  if (isVideo) {
    const i = init.indexOf(Buffer.from('avcC'));
    if (i >= 0 && i + 8 <= init.length) {
      const hex = (n) => n.toString(16).padStart(2, '0');
      return `avc1.${hex(init[i + 5])}${hex(init[i + 6])}${hex(init[i + 7])}`;
    }
    return 'avc1.640020';
  }
  return 'mp4a.40.2';
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchRange(urls, range, timeout = 30000, gate = null) {
  const { start, end } = typeof range === 'string' ? parseRange(range) : range;
  let lastErr = null;
  for (const url of urls.filter(Boolean)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': UA,
            Referer: ORIGIN + '/',
            Origin: ORIGIN,
            Range: `bytes=${start}-${end}`,
          },
          signal: AbortSignal.timeout(timeout),
        });
        if (res.status !== 206 && res.status !== 200) {
          throw new Error('媒体请求 HTTP ' + res.status);
        }
        let buf = Buffer.from(await res.arrayBuffer());
        if (res.status === 200 && start > 0) {
          // 服务端忽略 Range 时兜底切片
          buf = buf.subarray(start, end + 1);
        }
        if (typeof gate === 'function') await gate(buf.length);
        return buf;
      } catch (e) {
        lastErr = e;
        if (attempt === 0) await sleep(200);
      }
    }
  }
  throw lastErr || new Error('媒体地址不可用');
}

class StreamSession {
  constructor({ id, playInfo, workerPath }) {
    this.id = id;
    this.pi = playInfo;
    this.workerPath = workerPath;
    this.vDec = new Decryptor(workerPath);
    this.aDec = new Decryptor(workerPath);
    this.cache = { video: new Map(), audio: new Map() };
    this.inflight = new Map();
    this.maxCache = 28;
    this.prepared = false;
  }

  _trackInfo(track) {
    if (track === 'video') {
      return {
        urls: [this.pi.mainUrl, this.pi.backupUrl],
        initRange: this.pi.initRange,
        indexRange: this.pi.indexRange,
        firstMoofRange: this.pi.firstMoofRange,
        size: this.pi.size,
        key: this.pi.key,
        dec: this.vDec,
        isVideo: true,
      };
    }
    const a = this.pi.audio;
    return {
      urls: [a.mainUrl, a.backupUrl],
      initRange: a.initRange,
      indexRange: a.indexRange,
      firstMoofRange: this.pi.firstMoofRange,
      size: a.size,
      key: a.key,
      dec: this.aDec,
      isVideo: false,
    };
  }

  async prepare() {
    const v = this._trackInfo('video');
    const a = this._trackInfo('audio');
    const [vDec, aDec] = await Promise.all([this.vDec.ready, this.aDec.ready]);
    await Promise.all([this.vDec.setKey(v.key), this.aDec.setKey(a.key)]);
    const [vInitEnc, vIdx, aInitEnc, aIdx] = await Promise.all([
      fetchRange(v.urls, v.initRange),
      fetchRange(v.urls, v.indexRange),
      fetchRange(a.urls, a.initRange),
      fetchRange(a.urls, a.indexRange),
    ]);
    const [vInit, aInit] = await Promise.all([
      this.vDec.decryptHeader(vInitEnc, true),
      this.aDec.decryptHeader(aInitEnc, false),
    ]);
    this.vInit = vInit;
    this.aInit = aInit;
    this.vSidx = parseSidx(vIdx);
    this.aSidx = parseSidx(aIdx);

    // 每条轨道第一个分片的起始字节 = 该轨道 index_range 结束位置 + 1（即紧跟在 sidx 之后）
    const buildSegments = (sidx, info) => {
      let offset = parseRange(info.indexRange).end + 1;
      return sidx.refs.map((r, i) => {
        const seg = {
          index: i,
          start: offset,
          end: offset + r.size - 1,
          size: r.size,
          startSec: r.startSec,
          durationSec: r.durationSec,
        };
        offset += r.size;
        return seg;
      });
    };
    this.segments = {
      video: buildSegments(this.vSidx, v),
      audio: buildSegments(this.aSidx, a),
    };
    this.vCodec = deriveCodecs(this.vInit, true);
    this.aCodec = deriveCodecs(this.aInit, false);
    this.prepared = true;
    return this.meta();
  }

  meta() {
    return {
      sessionId: this.id,
      mode: 'dash',
      definition: this.pi.definition,
      width: this.pi.width,
      height: this.pi.height,
      duration: this.pi.duration,
      expiresAt: this.pi.expiresAt,
      video: {
        codec: `video/mp4; codecs="${this.vCodec}"`,
        rawCodec: this.vCodec,
        timescale: this.vSidx.timescale,
        segments: this.segments.video.map((s) => ({
          index: s.index,
          startSec: s.startSec,
          durationSec: s.durationSec,
          size: s.size,
        })),
      },
      audio: {
        codec: `audio/mp4; codecs="${this.aCodec}"`,
        rawCodec: this.aCodec,
        timescale: this.aSidx.timescale,
        segments: this.segments.audio.map((s) => ({
          index: s.index,
          startSec: s.startSec,
          durationSec: s.durationSec,
          size: s.size,
        })),
      },
    };
  }

  getInit(track) {
    if (!this.prepared) throw new Error('流尚未准备完成');
    return track === 'video' ? this.vInit : this.aInit;
  }

  async getSegment(track, index) {
    if (!this.prepared) throw new Error('流尚未准备完成');
    if (track !== 'video' && track !== 'audio') throw new Error('未知轨道');
    const seg = this.segments[track][index];
    if (!seg) throw new Error('分片不存在: ' + index);
    const cache = this.cache[track];
    if (cache.has(index)) {
      const val = cache.get(index);
      cache.delete(index);
      cache.set(index, val);
      return val;
    }
    const key = `${track}:${index}`;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = (async () => {
      const info = this._trackInfo(track);
      const enc = await fetchRange(info.urls, { start: seg.start, end: seg.end });
      const clear = await info.dec.decryptBody(enc, info.isVideo);
      cache.set(index, clear);
      while (cache.size > this.maxCache) cache.delete(cache.keys().next().value);
      return clear;
    })();
    this.inflight.set(key, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(key);
    }
  }

  close() {
    this.prepared = false;
    try {
      this.vDec.close();
    } catch (_) {}
    try {
      this.aDec.close();
    } catch (_) {}
    this.cache.video.clear();
    this.cache.audio.clear();
  }
}

class StreamServer {
  constructor({ workerPath, log = () => {} }) {
    this.workerPath = workerPath;
    this.log = log;
    this.sessions = new Map();
    this.legacySessions = new Map();
    this.imageCache = new Map();
    this.imageInflight = new Map();
    this.server = http.createServer((req, res) => this._handle(req, res));
    this.port = 0;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        this.baseUrl = `http://127.0.0.1:${this.port}`;
        resolve(this.baseUrl);
      });
    });
  }

  async open(playInfo) {
    const id = crypto.randomBytes(8).toString('hex');
    const session = new StreamSession({ id, playInfo, workerPath: this.workerPath });
    const meta = await session.prepare();
    this.sessions.set(id, session);
    this.log(`[stream] opened ${id} ${playInfo.definition} ${playInfo.width}x${playInfo.height}`);
    return { ...meta, baseUrl: this.baseUrl };
  }

  async openLegacy(playInfo) {
    const id = crypto.randomBytes(8).toString('hex');
    this.legacySessions.set(id, { playInfo, createdAt: Date.now() });
    this.log(`[stream] opened legacy ${id} ${playInfo.definition} ${playInfo.width}x${playInfo.height}`);
    return {
      sessionId: id,
      mode: 'legacy',
      definition: playInfo.definition,
      width: playInfo.width,
      height: playInfo.height,
      duration: playInfo.duration,
      expiresAt: playInfo.expiresAt || 0,
      url: `${this.baseUrl}/legacy/${id}`,
      baseUrl: this.baseUrl,
    };
  }

  openLocalFile(filePath, meta = {}) {
    const id = crypto.randomBytes(8).toString('hex');
    this.legacySessions.set(id, {
      localPath: filePath,
      createdAt: Date.now(),
    });
    this.log(`[stream] opened local ${id} ${meta.definition || ''} ${meta.width || 0}x${meta.height || 0}`);
    return {
      sessionId: id,
      mode: 'legacy',
      definition: meta.definition || '720p',
      width: Number(meta.width) || 0,
      height: Number(meta.height) || 0,
      duration: Number(meta.duration) || 0,
      expiresAt: 0,
      url: `${this.baseUrl}/legacy/${id}`,
      baseUrl: this.baseUrl,
    };
  }

  closeSession(id) {
    const s = this.sessions.get(id);
    if (s) {
      s.close();
      this.sessions.delete(id);
    }
    this.legacySessions.delete(id);
  }

  _json(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  _binary(res, buf) {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': buf.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  }

  async _handle(req, res) {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return this._json(res, 405, { error: 'method_not_allowed' });
      const url = new URL(req.url, 'http://127.0.0.1');
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'ping') return this._json(res, 200, { ok: true });
      if (parts[0] === 'img') {
        const raw = url.searchParams.get('url') || '';
        return await this._serveImage(res, raw);
      }
      if (parts[0] === 'legacy' && parts[1]) {
        return await this._serveLegacy(req, res, parts[1]);
      }
      if (parts[0] === 'stream' && parts[1]) {
        const session = this.sessions.get(parts[1]);
        if (!session) return this._json(res, 404, { error: 'session_not_found' });
        if (parts[2] === 'init' && parts[3]) {
          return this._binary(res, session.getInit(parts[3]));
        }
        if (parts[2] === 'seg' && parts[3] && parts[4] !== undefined) {
          const buf = await session.getSegment(parts[3], parseInt(parts[4], 10));
          return this._binary(res, buf);
        }
      }
      this._json(res, 404, { error: 'not_found' });
    } catch (e) {
      this.log('[stream] error: ' + e.message);
      if (!res.headersSent) this._json(res, 500, { error: e.message });
      else res.end();
    }
  }

  async _serveLegacy(req, res, id) {
    const entry = this.legacySessions.get(id);
    if (!entry) return this._json(res, 404, { error: 'session_not_found' });
    if (entry.localPath) return await this._serveLocalFile(req, res, entry.localPath);
    const baseHeaders = { 'User-Agent': UA, Referer: ORIGIN + '/', Origin: ORIGIN };
    if (req.method === 'HEAD') {
      const r = await fetch(entry.playInfo.mainUrl, {
        headers: { ...baseHeaders, Range: 'bytes=0-0' },
        signal: AbortSignal.timeout(20000),
      });
      try {
        const cr = r.headers.get('content-range') || '';
        const m = cr.match(/bytes\s+\d+-\d+\/(\d+)/i);
        const total = m ? Number(m[1]) : Number(r.headers.get('content-length')) || 0;
        const type = (r.headers.get('content-type') || 'video/mp4').split(';')[0];
        res.writeHead(r.ok || r.status === 206 ? 200 : r.status, {
          'Content-Type': type,
          'Content-Length': total || 0,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        res.end();
      } finally {
        try {
          if (r.body && r.body.cancel) await r.body.cancel();
        } catch (_) {}
      }
      return;
    }
    const headers = { ...baseHeaders };
    if (req.headers.range) headers.Range = String(req.headers.range);
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.on('close', onClose);
    try {
      const r = await fetch(entry.playInfo.mainUrl, { headers, signal: ac.signal, redirect: 'follow' });
      if (r.status === 416) {
        try {
          if (r.body && r.body.cancel) await r.body.cancel();
        } catch (_) {}
        res.writeHead(416, { 'Content-Range': r.headers.get('content-range') || 'bytes */*' });
        res.end();
        return;
      }
      if (!r.ok && r.status !== 206) {
        try {
          if (r.body && r.body.cancel) await r.body.cancel();
        } catch (_) {}
        return this._json(res, 502, { error: 'legacy_upstream_' + r.status });
      }
      const out = {
        'Content-Type': (r.headers.get('content-type') || 'video/mp4').split(';')[0],
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      };
      const cl = r.headers.get('content-length');
      if (cl) out['Content-Length'] = cl;
      const cr = r.headers.get('content-range');
      if (cr) out['Content-Range'] = cr;
      res.writeHead(r.status === 206 ? 206 : 200, out);
      if (!r.body) return res.end();
      await pipeline(Readable.fromWeb(r.body), res);
    } catch (e) {
      if (!ac.signal.aborted && !res.destroyed) throw e;
    } finally {
      res.removeListener('close', onClose);
    }
  }

  async _serveLocalFile(req, res, filePath) {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (_) {
      return this._json(res, 404, { error: 'file_not_found' });
    }
    if (!stat.isFile() || stat.size <= 0) return this._json(res, 404, { error: 'file_not_found' });
    const total = stat.size;
    const baseHeaders = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    };
    const rangeHeader = req.headers.range ? String(req.headers.range) : '';
    let start = 0;
    let end = total - 1;
    let status = 200;
    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!m || (m[1] === '' && m[2] === '')) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      if (m[1] === '') {
        const suffix = Number(m[2]);
        start = Math.max(0, total - suffix);
      } else {
        start = Number(m[1]);
        if (m[2] !== '') end = Math.min(total - 1, Number(m[2]));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      status = 206;
      baseHeaders['Content-Range'] = `bytes ${start}-${end}/${total}`;
      baseHeaders['Content-Length'] = String(end - start + 1);
    } else {
      baseHeaders['Content-Length'] = String(total);
    }
    res.writeHead(status, baseHeaders);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath, { start, end });
    try {
      await pipeline(stream, res);
    } catch (_) {
      try { stream.destroy(); } catch (_) {}
    }
  }

  async _serveImage(res, rawUrl) {
    let u;
    try {
      u = new URL(rawUrl);
    } catch (_) {
      return this._json(res, 400, { error: 'bad_image_url' });
    }
    const host = u.hostname.toLowerCase();
    const allowed = /(^|\.)(byteimg\.com|fqnovelpic\.com|douyinpic\.com|ibytedtos\.com|bytecdn\.cn)$/.test(host);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !allowed) {
      return this._json(res, 403, { error: 'image_host_not_allowed' });
    }
    const cached = this.imageCache.get(rawUrl);
    if (cached) {
      this.imageCache.delete(rawUrl);
      this.imageCache.set(rawUrl, cached);
      res.writeHead(200, {
        'Content-Type': cached.type,
        'Content-Length': cached.buf.length,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(cached.buf);
    }
    let p = this.imageInflight.get(rawUrl);
    if (!p) {
      p = (async () => {
        const r = await fetch(rawUrl, {
          headers: { 'User-Agent': UA, Referer: ORIGIN + '/', Origin: ORIGIN },
          signal: AbortSignal.timeout(20000),
        });
        if (!r.ok) throw new Error('image HTTP ' + r.status);
        const type = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
        if (!type.startsWith('image/')) throw new Error('not an image');
        let buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 12 * 1024 * 1024) throw new Error('image too large');
        let outType = type;
        const head = buf.length > 12 ? buf.slice(4, 12).toString('latin1') : '';
        const isHeic = /heic|heif/i.test(type) || /^(heic|heix|hevc|hevx|mif1|msf1|heim|heis)/.test(head);
        if (isHeic && heicConvert) {
          try {
            const jpg = await heicConvert({ buffer: buf, format: 'JPEG', quality: 0.86 });
            buf = Buffer.from(jpg);
            outType = 'image/jpeg';
          } catch (e) {
            this.log('[stream] heic convert failed: ' + ((e && e.message) || e));
          }
        }
        return { buf, type: outType };
      })();
      this.imageInflight.set(rawUrl, p);
      p.finally(() => this.imageInflight.delete(rawUrl)).catch(() => {});
    }
    try {
      const item = await p;
      this.imageCache.set(rawUrl, item);
      while (this.imageCache.size > 160) this.imageCache.delete(this.imageCache.keys().next().value);
      res.writeHead(200, {
        'Content-Type': item.type,
        'Content-Length': item.buf.length,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(item.buf);
    } catch (e) {
      this.log('[stream] image error: ' + e.message);
      this._json(res, 502, { error: 'image_fetch_failed' });
    }
  }

  async stop() {
    for (const id of [...this.sessions.keys()]) this.closeSession(id);
    for (const id of [...this.legacySessions.keys()]) this.closeSession(id);
    await new Promise((resolve) => this.server.close(() => resolve()));
  }
}

module.exports = { StreamServer, StreamSession, parseSidx, parseRange, fetchRange, deriveCodecs };