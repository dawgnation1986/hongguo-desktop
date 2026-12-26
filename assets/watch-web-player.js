/* 红果多人影院网页端本地播放器
 * 服务端只代理片源分片；浏览器内用官方 WASM Worker 解密，再通过 MSE 播放。
 * 播放进度完全跟随房间状态（房主操作），不做任何画面推流。
 */
(function () {
  'use strict';

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function b64ToBytes(b64) {
    var bin = atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function parseRange(range) {
    var m = String(range || '').match(/^(\d+)-(\d+)$/);
    if (!m) throw new Error('片源范围无效');
    var start = parseInt(m[1], 10), end = parseInt(m[2], 10);
    if (!isFinite(start) || !isFinite(end) || end < start) throw new Error('片源范围无效');
    return { start: start, end: end, length: end - start + 1 };
  }

  function parseSidx(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.length < 32 || String.fromCharCode(u8[4], u8[5], u8[6], u8[7]) !== 'sidx') throw new Error('片源索引格式异常');
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var o = 8;
    var version = u8[o];
    o += 4; o += 4;
    var timescale = dv.getUint32(o); o += 4;
    if (version === 0) o += 8; else o += 16;
    o += 2;
    var count = dv.getUint16(o); o += 2;
    var refs = [], t = 0;
    for (var i = 0; i < count; i++) {
      if (o + 12 > u8.length) break;
      var a = dv.getUint32(o), dur = dv.getUint32(o + 4);
      o += 12;
      refs.push({ size: a & 0x7fffffff, durationSec: dur / timescale, startSec: t / timescale });
      t += dur;
    }
    return { timescale: timescale, refs: refs, totalSec: t / timescale };
  }

  function findAscii(bytes, str) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var needle = str.split('').map(function (c) { return c.charCodeAt(0); });
    outer: for (var i = 0; i <= u8.length - needle.length; i++) {
      for (var j = 0; j < needle.length; j++) if (u8[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }

  function deriveCodecs(initBytes, isVideo) {
    if (!isVideo) return 'mp4a.40.2';
    var u8 = initBytes instanceof Uint8Array ? initBytes : new Uint8Array(initBytes);
    var i = findAscii(u8, 'avcC');
    if (i >= 0 && i + 8 <= u8.length) {
      function hex(n) { return (n < 16 ? '0' : '') + n.toString(16); }
      return 'avc1.' + hex(u8[i + 5]) + hex(u8[i + 6]) + hex(u8[i + 7]);
    }
    return 'avc1.640020';
  }

  function resultBytes(msg) {
    if (!msg) throw new Error('解密服务无响应');
    if (msg.success === false || (msg.args && msg.args.success === false)) {
      throw new Error('片源解密失败');
    }
    var res = (msg.args && msg.args.data && msg.args.data.res !== undefined) ? msg.args.data.res
      : (msg.data && msg.data.res !== undefined) ? msg.data.res : msg.res;
    if (!res) throw new Error('片源解密结果为空');
    if (res instanceof Uint8Array) return res;
    if (res instanceof ArrayBuffer) return new Uint8Array(res);
    if (ArrayBuffer.isView(res)) return new Uint8Array(res.buffer, res.byteOffset, res.byteLength);
    if (Array.isArray(res)) return new Uint8Array(res);
    throw new Error('片源解密结果格式不支持');
  }

  function DecryptBridge(workerUrl, key) {
    this.worker = new Worker(workerUrl);
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.key = null;
    var self = this;
    this.worker.onmessage = function (ev) {
      var msg = ev.data || {};
      var k = msg.method + ':' + msg.id;
      var p = self.pending.get(k);
      if (!p) return;
      self.pending.delete(k);
      clearTimeout(p.timer);
      if (msg.success === false || (msg.args && msg.args.success === false)) p.reject(new Error('片源解密失败'));
      else p.resolve(msg);
    };
    this.worker.onerror = function () {
      var err = new Error('解密组件加载失败');
      self.pending.forEach(function (p) { clearTimeout(p.timer); p.reject(err); });
      self.pending.clear();
    };
    this.ready = this.setKey(key);
  }

  DecryptBridge.prototype._call = function (method, payload, timeout) {
    var self = this;
    if (this.closed) return Promise.reject(new Error('cancelled'));
    var id = this.nextId++;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        self.pending.delete(method + ':' + id);
        reject(new Error('片源解密超时'));
      }, timeout || 30000);
      self.pending.set(method + ':' + id, { resolve: resolve, reject: reject, timer: timer });
      payload.method = method;
      payload.id = id;
      try { self.worker.postMessage(payload); }
      catch (e) { clearTimeout(timer); self.pending.delete(method + ':' + id); reject(e); }
    });
  };

  DecryptBridge.prototype.setKey = async function (key) {
    if (this.closed) throw new Error('cancelled');
    if (!key) throw new Error('缺少播放密钥');
    this.key = key;
    // postMessage 本身严格有序：updateValue 之后的 decryptHeader/decryptBody 一定在 Worker 内先更新密钥再执行，
    // 不再固定等 100ms，直接返回可在起播路径上省掉一次无谓等待。
    this.worker.postMessage({ method: 'updateValue', value: { method: 'getLicense', success: true, secretKey: key } });
  };

  DecryptBridge.prototype.decryptHeader = async function (buf, isVideo) {
    var ab = buf instanceof Uint8Array ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf;
    var msg = await this._call('decryptHeader', { buf: ab, isVideo: !!isVideo, needRemux: true }, 20000);
    return resultBytes(msg);
  };

  DecryptBridge.prototype.decryptBody = async function (buf, isVideo) {
    var ab = buf instanceof Uint8Array ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf;
    var msg = await this._call('decryptBody', { args: { buf: ab, isVideo: !!isVideo, needRemux: true } }, 30000);
    return resultBytes(msg);
  };

  DecryptBridge.prototype.close = function () {
    if (this.closed) return;
    this.closed = true;
    var err = new Error('cancelled');
    this.pending.forEach(function (p) { clearTimeout(p.timer); p.reject(err); });
    this.pending.clear();
    try { this.worker.terminate(); } catch (e) {}
  };

  function parseBatchResponse(buffer) {
    var u8 = new Uint8Array(buffer);
    if (u8.length < 8 || u8[0] !== 0x48 || u8[1] !== 0x47 || u8[2] !== 0x42 || u8[3] !== 0x31) {
      try {
        var txt = new TextDecoder('utf-8').decode(u8);
        var j = JSON.parse(txt);
        throw new Error((j && j.error) || '片源分片读取失败');
      } catch (e) {
        if (e && e.message && e.message !== 'Unexpected end of JSON input') throw e;
        throw new Error('片源分片返回格式异常');
      }
    }
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var count = dv.getUint32(4);
    var off = 8;
    var chunks = [];
    for (var i = 0; i < count; i++) {
      if (off + 4 > u8.length) throw new Error('片源分片数据不完整');
      var len = dv.getUint32(off); off += 4;
      if (off + len > u8.length) throw new Error('片源分片数据不完整');
      chunks.push(u8.slice(off, off + len));
      off += len;
    }
    return chunks;
  }

  async function postBatch(token, items) {
    var body = JSON.stringify({ token: token, items: items });
    var lastErr = null;
    var delays = [0, 400, 1000];
    for (var attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) await sleep(delays[attempt]);
      try {
        var res = await fetch('/api.php?action=watch_media_batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body,
          cache: 'no-store'
        });
        if (res.status === 404) {
          var e404 = new Error('片源链接已失效，请重新进入放映厅');
          e404.fatal = true;
          throw e404;
        }
        var buf = await res.arrayBuffer();
        if (!res.ok) {
          var msg = '片源分片读取失败 (HTTP ' + res.status + ')';
          try {
            var j = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buf)));
            if (j && j.error) msg = j.error;
          } catch (e) {}
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        }
        return parseBatchResponse(buf);
      } catch (e) {
        lastErr = e;
        if (e && e.fatal) break;
      }
    }
    throw lastErr || new Error('片源分片读取失败');
  }

  function WatchWebPlayer(video, handlers) {
    this.video = video;
    this.handlers = handlers || {};
    this.generation = 0;
    this.workers = null;
    this.info = null;
    this.duration = 0;
    this.segments = null;
    this.vInit = null;
    this.aInit = null;
    this.vCodec = '';
    this.aCodec = '';
    this.ms = null;
    this.objectUrl = null;
    this.sbs = {};
    this.cache = { video: new Map(), audio: new Map() };
    this.mode = '';
    this._bind();
  }

  WatchWebPlayer.prototype._bind = function () {
    var self = this;
    this.video.addEventListener('playing', function () { self._emit('playing', ''); });
    this.video.addEventListener('waiting', function () { if (self.mode && !self._seeking) self._emit('buffering', '缓冲中…'); });
    this.video.addEventListener('error', function () {
      if (!self.mode) return;
      var err = self.video.error;
      self._fail(new Error('视频播放出错：' + ((err && (err.message || err.code)) || '未知错误')));
    });
  };

  WatchWebPlayer.prototype._emit = function (state, text) {
    if (this.handlers.onStatus) { try { this.handlers.onStatus(state, text || ''); } catch (e) {} }
  };

  WatchWebPlayer.prototype._fail = function (err) {
    if (this.handlers.onError) { try { this.handlers.onError(err); } catch (e) {} }
  };

  WatchWebPlayer.prototype._isCurrent = function (gen) { return gen === this.generation; };

  WatchWebPlayer.prototype._resetMedia = function () {
    this.sbs = {};
    this.ms = null;
    if (this.objectUrl) {
      try { URL.revokeObjectURL(this.objectUrl); } catch (e) {}
      this.objectUrl = null;
    }
    try {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    } catch (e) {}
  };

  WatchWebPlayer.prototype._teardown = function () {
    if (this.workers) {
      try { this.workers.video.close(); } catch (e) {}
      try { this.workers.audio.close(); } catch (e) {}
      this.workers = null;
    }
    this._resetMedia();
    this.info = null;
    this.duration = 0;
    this.segments = null;
    this.vInit = null;
    this.aInit = null;
    this.cache.video.clear();
    this.cache.audio.clear();
    this.mode = '';
  };

  WatchWebPlayer.prototype.destroy = function () {
    this.generation++;
    this._teardown();
    this._emit('idle', '');
  };

  WatchWebPlayer.prototype.load = async function (info, opts) {
    opts = opts || {};
    var gen = ++this.generation;
    this._teardown();
    this.info = info || {};
    this.duration = Number(this.info.duration) || 0;
    this.mode = this.info.mode === 'legacy' ? 'legacy' : 'dash';
    this._emit('loading', this.mode === 'legacy' ? '正在加载视频…' : '正在加载片源…');
    try {
      if (this.mode === 'legacy') {
        await this._startLegacy(gen, Number(opts.startTime) || 0, !!opts.autoplay);
      } else {
        await this._prepareDash(gen);
        if (!this._isCurrent(gen)) return;
        var start = Math.max(0, Number(opts.startTime) || 0);
        var vStart = this._segmentIndexAt('video', start);
        var aStart = this._segmentIndexAt('audio', start);
        await this._startMse(gen, start, !!opts.autoplay, vStart, aStart);
      }
    } catch (e) {
      if (this._isCurrent(gen) && e && e.message !== 'cancelled') this._fail(e);
    }
  };

  WatchWebPlayer.prototype._setRate = function (rate) {
    var r = Math.max(0.25, Math.min(4, Number(rate) || 1));
    try { this.video.defaultPlaybackRate = r; this.video.playbackRate = r; } catch (e) {}
  };

  WatchWebPlayer.prototype._startLegacy = async function (gen, startTime, autoplay) {
    var self = this;
    var url = '/api.php?action=watch_media&token=' + encodeURIComponent(this.info.token || '');
    await new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () { finish(reject, new Error('视频加载超时')); }, 20000);
      function cleanup() {
        clearTimeout(timer);
        self.video.removeEventListener('loadedmetadata', onMeta);
        self.video.removeEventListener('error', onErr);
      }
      function finish(fn, val) { if (settled) return; settled = true; cleanup(); fn(val); }
      function onMeta() { finish(resolve); }
      function onErr() {
        var err = self.video.error;
        finish(reject, new Error('视频加载失败：' + ((err && (err.message || err.code)) || '未知错误')));
      }
      self.video.addEventListener('loadedmetadata', onMeta);
      self.video.addEventListener('error', onErr);
      try { self.video.src = url; self.video.load(); } catch (e) { finish(reject, e); }
    });
    if (!this._isCurrent(gen)) return;
    var legacyStart = startTime;
    if (this.handlers.getStartTime) { var ls = Number(this.handlers.getStartTime()); if (isFinite(ls)) legacyStart = ls; }
    if (legacyStart > 0.05) { try { this.video.currentTime = legacyStart; } catch (e) {} }
    this._setRate(this.handlers.getRate ? this.handlers.getRate() : 1);
    if (this.handlers.onReady) { try { this.handlers.onReady({ mode: 'legacy', width: this.video.videoWidth || this.info.width || 0, height: this.video.videoHeight || this.info.height || 0, duration: this.video.duration || this.duration }); } catch (e) {} }
    if (autoplay) { try { await this.video.play(); } catch (e) { this._emit('paused', ''); } }
    else this._emit('paused', '');
  };

  WatchWebPlayer.prototype._prepareDash = async function (gen) {
    var info = this.info;
    var keys = info.keys || {};
    var ranges = info.ranges || {};
    var vRange = ranges.video || {}, aRange = ranges.audio || {};
    if (!info.token || !keys.video || !vRange.init || !vRange.index) throw new Error('片源信息不完整');
    var workerUrl = '/assets/decrypt-worker.js';
    this.workers = {
      video: new DecryptBridge(workerUrl, keys.video),
      audio: new DecryptBridge(workerUrl, keys.audio || keys.video)
    };
    await Promise.all([this.workers.video.ready, this.workers.audio.ready]);
    if (!this._isCurrent(gen)) return;

    var vRawInit = null, aRawInit = null;
    if (info.fast && info.init && info.segments && info.init.video && info.init.audio &&
        Array.isArray(info.segments.video) && Array.isArray(info.segments.audio)) {
      // 服务端已预取 init 与 sidx（随 play_info 一次返回）：浏览器直接解码，省掉 4 个串行 range 请求
      vRawInit = b64ToBytes(info.init.video);
      aRawInit = b64ToBytes(info.init.audio);
      var mapSegs = function (arr) {
        return arr.map(function (s, i) {
          var a = Number(s[0]), b = Number(s[1]);
          return { index: i, start: a, end: b, size: b - a + 1, startSec: Number(s[2]) || 0, durationSec: Number(s[3]) || 0 };
        });
      };
      this.segments = { video: mapSegs(info.segments.video), audio: mapSegs(info.segments.audio) };
      if (!this.segments.video.length || !this.segments.audio.length) throw new Error('片源分片信息为空');
    } else {
      var fetched = await postBatch(info.token, [
        { track: 'video', range: vRange.init },
        { track: 'video', range: vRange.index },
        { track: 'audio', range: aRange.init || vRange.init },
        { track: 'audio', range: aRange.index || vRange.index }
      ]);
      if (!this._isCurrent(gen)) return;
      if (!fetched || fetched.length !== 4) throw new Error('片源初始化数据不完整');
      vRawInit = fetched[0];
      aRawInit = fetched[2];
      function buildSegments(sidx, indexRange) {
        var offset = parseRange(indexRange).end + 1;
        return sidx.refs.map(function (r, i) {
          var seg = { index: i, start: offset, end: offset + r.size - 1, size: r.size, startSec: r.startSec, durationSec: r.durationSec };
          offset += r.size;
          return seg;
        });
      }
      var vSidx = parseSidx(fetched[1]);
      var aSidx = parseSidx(fetched[3]);
      this.segments = {
        video: buildSegments(vSidx, vRange.index),
        audio: buildSegments(aSidx, aRange.index || vRange.index)
      };
      if (!this.segments.video.length || !this.segments.audio.length) throw new Error('片源分片信息为空');
    }
    var dec = await Promise.all([
      this.workers.video.decryptHeader(vRawInit, true),
      this.workers.audio.decryptHeader(aRawInit, false)
    ]);
    if (!this._isCurrent(gen)) return;
    this.vInit = dec[0];
    this.aInit = dec[1];
    this.vCodec = deriveCodecs(this.vInit, true);
    this.aCodec = deriveCodecs(this.aInit, false);
  };

  WatchWebPlayer.prototype._segmentIndexAt = function (track, time) {
    var segs = (this.segments && this.segments[track]) || [];
    if (!segs.length || time <= 0) return 0;
    var idx = 0;
    for (var i = 0; i < segs.length; i++) {
      if (segs[i].startSec <= time + 0.05) idx = i;
      else break;
    }
    return idx;
  };

  WatchWebPlayer.prototype._batchGet = async function (gen, reqs) {
    var results = new Array(reqs.length);
    var missing = [];
    for (var i = 0; i < reqs.length; i++) {
      var req = reqs[i];
      var cache = this.cache[req.track];
      if (cache && cache.has(req.index)) {
        var val = cache.get(req.index);
        cache.delete(req.index); cache.set(req.index, val);
        results[i] = val;
      } else {
        var seg = this.segments[req.track][req.index];
        if (!seg) throw new Error('片源分片不存在');
        missing.push({ i: i, track: req.track, index: req.index, seg: seg });
      }
    }
    if (!missing.length) return results;
    var items = missing.map(function (m) {
      return { track: m.track, range: m.seg.start + '-' + m.seg.end };
    });
    var raw = await postBatch(this.info.token, items);
    if (!this._isCurrent(gen)) throw new Error('cancelled');
    if (!raw || raw.length !== missing.length) throw new Error('片源分片返回数量异常');
    // 拆到独立 Worker 只能按消息串行处理，但可以一次性全部投递，减少往返次数
    var clearList = await Promise.all(missing.map(function (m, k) {
      return this.workers[m.track].decryptBody(raw[k], m.track === 'video');
    }, this));
    if (!this._isCurrent(gen)) throw new Error('cancelled');
    for (var k = 0; k < missing.length; k++) {
      var m = missing[k];
      var clear = clearList[k];
      var c = this.cache[m.track];
      c.set(m.index, clear);
      while (c.size > 24) c.delete(c.keys().next().value);
      results[m.i] = clear;
    }
    return results;
  };

  WatchWebPlayer.prototype._append = function (sb, bytes, gen) {
    var self = this;
    return new Promise(function (resolve, reject) {
      if (!self._isCurrent(gen)) return resolve();
      var ab = bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
      var done = false, timer = null;
      function cleanup() {
        if (timer) clearTimeout(timer);
        sb.removeEventListener('updateend', onEnd);
        sb.removeEventListener('error', onErr);
      }
      function finish(err) { if (done) return; done = true; cleanup(); if (err) reject(err); else resolve(); }
      function onEnd() { finish(null); }
      function onErr() { finish(new Error('媒体缓冲区写入失败')); }
      function run() {
        if (!self._isCurrent(gen)) return resolve();
        if (sb.updating) { sb.addEventListener('updateend', run, { once: true }); return; }
        timer = setTimeout(function () { finish(new Error('媒体缓冲区写入超时')); }, 25000);
        sb.addEventListener('updateend', onEnd, { once: true });
        sb.addEventListener('error', onErr, { once: true });
        try { sb.appendBuffer(ab); }
        catch (e) { finish(new Error('媒体缓冲区写入失败：' + (e && e.message ? e.message : e))); }
      }
      run();
    });
  };

  WatchWebPlayer.prototype._bufferedEnd = function () {
    var b = this.video.buffered, end = 0;
    for (var i = 0; i < b.length; i++) end = Math.max(end, b.end(i));
    return end;
  };

  WatchWebPlayer.prototype._startMse = async function (gen, startTime, autoplay, vStart, aStart) {
    var self = this;
    this._resetMedia();
    this._seeking = true;
    this._emit('loading', '正在缓冲…');
    var vLen0 = this.segments.video.length, aLen0 = this.segments.audio.length;
    // 首屏只取到约 2.3 秒可播数据就立刻起播；后续由 _prefetchLoop 紧跟预取，不再先攒满 3+3 段
    var vCount = 0, aCount = 0, vDur = 0, aDur = 0;
    while (vCount < 3 && (vStart + vCount) < vLen0 && vDur < 2.3) {
      vDur += Math.max(0.2, Number(this.segments.video[vStart + vCount].durationSec) || 2.2);
      vCount++;
    }
    while (aCount < 3 && (aStart + aCount) < aLen0 && aDur < 2.3) {
      aDur += Math.max(0.2, Number(this.segments.audio[aStart + aCount].durationSec) || 2.2);
      aCount++;
    }
    var reqs0 = [];
    for (var vi = 0; vi < vCount; vi++) reqs0.push({ track: 'video', index: vStart + vi });
    for (var ai = 0; ai < aCount; ai++) reqs0.push({ track: 'audio', index: aStart + ai });
    // 分片请求与 MediaSource 初始化并行：不再等数据回来才创建播放器
    var firstPromise = this._batchGet(gen, reqs0);
    firstPromise.catch(function () {});
    var ms = new MediaSource();
    this.ms = ms;
    this.objectUrl = URL.createObjectURL(ms);
    var opened = new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('播放器初始化超时')); }, 15000);
      ms.addEventListener('sourceopen', function () { clearTimeout(timer); resolve(); }, { once: true });
    });
    this.video.pause();
    this.video.src = this.objectUrl;
    this.video.load();
    await opened;
    if (!this._isCurrent(gen)) return;
    var first = await firstPromise;
    if (!this._isCurrent(gen)) return;
    if (this.duration > 0) { try { ms.duration = this.duration; } catch (e) {} }
    var vsb, asb;
    try {
      vsb = ms.addSourceBuffer('video/mp4; codecs="' + this.vCodec + '"');
      asb = ms.addSourceBuffer('audio/mp4; codecs="' + this.aCodec + '"');
    } catch (e) {
      throw new Error('当前浏览器不支持该视频编码');
    }
    this.sbs = { video: vsb, audio: asb };
    await this._append(vsb, this.vInit, gen);
    if (!this._isCurrent(gen)) return;
    await this._append(asb, this.aInit, gen);
    if (!this._isCurrent(gen)) return;
    var fi = 0;
    for (var vj = 0; vj < vCount; vj++, fi++) {
      await this._append(vsb, first[fi], gen);
      if (!this._isCurrent(gen)) return;
    }
    for (var aj = 0; aj < aCount; aj++, fi++) {
      await this._append(asb, first[fi], gen);
      if (!this._isCurrent(gen)) return;
    }
    this._seeking = false;
    this._beginPlayback(gen, startTime, autoplay);
    this._prefetchLoop(gen, vStart + vCount, aStart + aCount);
  };

  WatchWebPlayer.prototype._beginPlayback = function (gen, target, autoplay) {
    var self = this;
    var begin = async function () {
      if (!self._isCurrent(gen)) return;
      var dur = self.duration || 0;
      var wanted = target;
      if (self.handlers.getStartTime) {
        var live = Number(self.handlers.getStartTime());
        if (isFinite(live)) wanted = live;
      }
      var t = Math.max(0, Math.min(Number(wanted) || 0, dur > 0 ? dur - 0.08 : Number(wanted) || 0));
      var bEnd = self._bufferedEnd();
      if (bEnd > 0.5 && t > bEnd - 0.35) t = Math.max(0, bEnd - 0.6);
      try { if (t > 0.05) self.video.currentTime = t; } catch (e) {}
      self._setRate(self.handlers.getRate ? self.handlers.getRate() : 1);
      if (self.handlers.onReady) {
        try { self.handlers.onReady({ mode: 'dash', width: self.info.width || 0, height: self.info.height || 0, duration: dur }); } catch (e) {}
      }
      if (autoplay) {
        try { await self.video.play(); }
        catch (e) { self._emit('paused', ''); }
      } else {
        self._emit('paused', '');
      }
    };
    if (this.video.readyState >= 1) begin();
    else {
      var onMeta = function () {
        self.video.removeEventListener('loadedmetadata', onMeta);
        begin();
      };
      this.video.addEventListener('loadedmetadata', onMeta);
    }
  };

  WatchWebPlayer.prototype._prefetchLoop = async function (gen, nextV, nextA) {
    try {
      while (this._isCurrent(gen)) {
        var guard = 0;
        while (this._isCurrent(gen) && this.video.currentTime > 0 &&
               this._bufferedEnd() - this.video.currentTime > 38 && guard < 600) {
          await sleep(400);
          guard++;
        }
        if (!this._isCurrent(gen)) return;
        var vLen = this.segments.video.length, aLen = this.segments.audio.length;
        if (nextV >= vLen && nextA >= aLen) return;
        var nV = nextV < vLen ? Math.min(3, vLen - nextV) : 0;
        var nA = nextA < aLen ? Math.min(3, aLen - nextA) : 0;
        var reqs = [];
        for (var i = 0; i < nV; i++) reqs.push({ track: 'video', index: nextV + i });
        for (var j = 0; j < nA; j++) reqs.push({ track: 'audio', index: nextA + j });
        var bufs = await this._batchGet(gen, reqs);
        if (!this._isCurrent(gen)) return;
        var k = 0;
        for (var a = 0; a < nV; a++, k++) {
          await this._append(this.sbs.video, bufs[k], gen);
          if (!this._isCurrent(gen)) return;
        }
        for (var b = 0; b < nA; b++, k++) {
          await this._append(this.sbs.audio, bufs[k], gen);
          if (!this._isCurrent(gen)) return;
        }
        nextV += nV;
        nextA += nA;
      }
    } catch (e) {
      if (this._isCurrent(gen) && e && e.message !== 'cancelled') this._fail(e);
    }
  };

  WatchWebPlayer.prototype._isBuffered = function (time) {
    var b = this.video.buffered;
    for (var i = 0; i < b.length; i++) {
      if (time >= b.start(i) + 0.15 && time <= b.end(i) - 0.2) return true;
      if (time < 0.2 && b.start(i) <= 0.15 && b.end(i) > time + 0.4) return true;
    }
    return false;
  };

  WatchWebPlayer.prototype.seek = function (time, autoplay) {
    if (!this.mode) return;
    var dur = this.duration || 0;
    var target = Math.max(0, Math.min(Number(time) || 0, dur > 0 ? dur - 0.08 : Number(time) || 0));
    if (this.mode === 'legacy') {
      try { this.video.currentTime = target; } catch (e) {}
      if (autoplay === true) this.play(); else if (autoplay === false) this.pause();
      return;
    }
    if (this._isBuffered(target)) {
      try { this.video.currentTime = target; } catch (e) {}
      if (autoplay === true) this.play(); else if (autoplay === false) this.pause();
      return;
    }
    var self = this;
    var gen = ++this.generation;
    this._resetMedia();
    var wasPlaying = autoplay === true ? true : autoplay === false ? false : !this.video.paused;
    this._seeking = true;
    this._emit('loading', '正在跳转…');
    var vStart = this._segmentIndexAt('video', target);
    var aStart = this._segmentIndexAt('audio', target);
    this._startMse(gen, target, wasPlaying, vStart, aStart).catch(function (e) {
      if (self._isCurrent(gen) && e && e.message !== 'cancelled') self._fail(e);
    });
  };

  WatchWebPlayer.prototype.play = function () {
    if (!this.mode) return Promise.resolve();
    try { return this.video.play().catch(function () {}); } catch (e) { return Promise.resolve(); }
  };

  WatchWebPlayer.prototype.pause = function () {
    if (!this.mode) return;
    try { this.video.pause(); } catch (e) {}
  };

  WatchWebPlayer.prototype.setRate = function (rate) { this._setRate(rate); };
  WatchWebPlayer.prototype.getTime = function () { return Number(this.video.currentTime) || 0; };
  WatchWebPlayer.prototype.isPlaying = function () { return !!this.mode && !this.video.paused && !this.video.ended; };

  window.WatchWebPlayer = WatchWebPlayer;
})();
