// @ts-nocheck
/* MSE 播放器 + 弹幕层（渲染进程） */
(function () {
  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  class MsePlayer {
    constructor(video, handlers = {}) {
      this.video = video;
      this.handlers = handlers;
      this.generation = 0;
      this.sessionId = null;
      this.meta = null;
      this.ms = null;
      this.objectUrl = null;
      this.sbs = {};
      this._startGate = null;
      this._lastStatus = '';
      this._bindVideo();
    }

    _bindVideo() {
      this.video.addEventListener('playing', () => {
        if (this.meta) this._emitStatus('playing', '');
      });
      this.video.addEventListener('waiting', () => {
        if (this.meta) this._emitStatus('buffering', '缓冲中…');
      });
      this.video.addEventListener('canplay', () => {
        if (this.meta && this.video.paused) this._emitStatus('paused', '');
      });
      this.video.addEventListener('error', () => {
        if (this.meta && this.video.error) this._fail(new Error('视频播放出错: ' + (this.video.error.message || this.video.error.code)));
      });
    }

    _emitStatus(state, text) {
      if (this._lastStatus === state && state !== 'error') return;
      this._lastStatus = state;
      if (this.handlers.onStatus) this.handlers.onStatus(state, text || '');
    }

    _fail(err) {
      this._lastStatus = 'error';
      if (this.handlers.onError) this.handlers.onError(err);
      if (this.handlers.onStatus) this.handlers.onStatus('error', err.message || '播放失败');
    }

    async load({ seriesId, itemId, definition = '720p', sessionId = '', entryId = '', startTime = 0, autoplay = true, duration = 0 }) {
      const gen = ++this.generation;
      this._closeSession();
      this._resetMedia();
      this.meta = null;
      this._emitStatus('loading', '正在获取播放地址…');
      let meta;
      try {
        meta = await window.hongguo.stream.open({ seriesId, itemId, definition, sessionId, entryId, duration });
      } catch (e) {
        if (gen === this.generation) this._fail(e);
        return null;
      }
      if (gen !== this.generation) {
        window.hongguo.stream.close(meta.sessionId).catch(() => {});
        return null;
      }
      this.sessionId = meta.sessionId;
      this.meta = meta;
      try {
        if (this.handlers.onMeta) this.handlers.onMeta(meta);
      } catch (_) {}
      try {
        if (meta.mode === 'legacy') await this._startDirect(gen, Number(startTime) || 0, autoplay);
        else await this._startMse(gen, Number(startTime) || 0, autoplay);
      } catch (e) {
        if (gen === this.generation && this._lastStatus !== 'error') this._fail(e);
        return null;
      }
      if (gen !== this.generation) return null;
      return meta;
    }

    _closeSession() {
      if (this.sessionId) {
        const id = this.sessionId;
        this.sessionId = null;
        window.hongguo.stream.close(id).catch(() => {});
      }
    }

    _resetMedia() {
      this._startGate = null;
      this.sbs = {};
      this.ms = null;
      if (this.objectUrl) {
        try {
          URL.revokeObjectURL(this.objectUrl);
        } catch (_) {}
        this.objectUrl = null;
      }
      try {
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();
      } catch (_) {}
    }

    _segmentIndexAt(track, time) {
      const segs = this.meta[track].segments || [];
      if (!segs.length || time <= 0) return 0;
      let idx = 0;
      for (let i = 0; i < segs.length; i++) {
        if (segs[i].startSec <= time + 0.05) idx = i;
        else break;
      }
      return idx;
    }

    async _startDirect(gen, startTime, autoplay) {
      const video = this.video;
      video.src = this.meta.url;
      video.load();
      await new Promise((resolve, reject) => {
        if (video.readyState >= 1) return resolve();
        let settled = false;
        const cleanup = () => {
          clearTimeout(timer);
          video.removeEventListener('loadedmetadata', onMeta);
          video.removeEventListener('error', onErr);
        };
        const finish = (fn, val) => {
          if (settled) return;
          settled = true;
          cleanup();
          fn(val);
        };
        const onMeta = () => finish(resolve);
        const onErr = () => {
          const err = video.error;
          finish(reject, new Error('视频播放出错: ' + ((err && (err.message || err.code)) || '未知错误')));
        };
        const timer = setTimeout(() => finish(reject, new Error('视频加载超时，请重试')), 20000);
        video.addEventListener('loadedmetadata', onMeta);
        video.addEventListener('error', onErr);
      });
      if (gen !== this.generation) return;
      const target = Number(startTime) || 0;
      if (target > 0.05) {
        try {
          video.currentTime = target;
        } catch (_) {}
      }
      if (autoplay) {
        try {
          await video.play();
        } catch (_) {
          if (gen === this.generation) this._emitStatus('paused', '');
        }
      } else {
        this._emitStatus('paused', '');
      }
      if (gen === this.generation && this.handlers.onReady) this.handlers.onReady();
    }

    async _startMse(gen, startTime, autoplay) {
      if (gen !== this.generation) return;
      const ms = new MediaSource();
      this.ms = ms;
      if (this.objectUrl) {
        try {
          URL.revokeObjectURL(this.objectUrl);
        } catch (_) {}
      }
      this.objectUrl = URL.createObjectURL(ms);
      this._startGate = {
        target: startTime,
        autoplay,
        videoReady: false,
        audioReady: false,
        started: false,
      };
      const opened = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('MediaSource 打开超时')), 15000);
        ms.addEventListener(
          'sourceopen',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      this.video.pause();
      this.video.src = this.objectUrl;
      this.video.load();
      await opened;
      if (gen !== this.generation) return;
      try {
        if (this.meta.duration > 0) ms.duration = this.meta.duration;
      } catch (_) {}
      let vsb;
      let asb;
      try {
        vsb = ms.addSourceBuffer(this.meta.video.codec);
        asb = ms.addSourceBuffer(this.meta.audio.codec);
      } catch (e) {
        throw new Error('当前环境不支持该视频编码: ' + e.message);
      }
      this.sbs = { video: vsb, audio: asb };
      this._emitStatus('loading', '缓冲中…');
      const vStart = this._segmentIndexAt('video', startTime);
      const aStart = this._segmentIndexAt('audio', startTime);
      this._pumpTrack('video', vStart, gen).catch((e) => {
        if (gen === this.generation) this._fail(e);
      });
      this._pumpTrack('audio', aStart, gen).catch((e) => {
        if (gen === this.generation) this._fail(e);
      });
      this._pendingStartGen = gen;
    }

    _append(sb, arrayBuffer, gen) {
      return new Promise((resolve, reject) => {
        if (gen !== this.generation) return resolve();
        const run = () => {
          if (gen !== this.generation) return resolve();
          let done = false;
          const finish = (err) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onErr);
            if (err) reject(err);
            else resolve();
          };
          const onEnd = () => finish(null);
          const onErr = () => finish(new Error('媒体缓冲区写入失败'));
          const timer = setTimeout(() => finish(new Error('媒体缓冲区写入超时')), 25000);
          sb.addEventListener('updateend', onEnd, { once: true });
          sb.addEventListener('error', onErr, { once: true });
          try {
            sb.appendBuffer(arrayBuffer);
          } catch (e) {
            finish(new Error('appendBuffer 失败: ' + e.message));
          }
        };
        if (sb.updating) {
          const wait = () => {
            sb.removeEventListener('updateend', wait);
            run();
          };
          sb.addEventListener('updateend', wait, { once: true });
        } else {
          run();
        }
      });
    }

    async _fetchLocal(url, gen) {
      const res = await fetch(url);
      if (!res.ok) {
        let t = '';
        try {
          t = await res.text();
        } catch (_) {}
        throw new Error(`读取本地流失败 (${res.status}) ${t.slice(0, 120)}`);
      }
      const buf = await res.arrayBuffer();
      if (gen !== this.generation) throw new Error('cancelled');
      return buf;
    }

    _bufferedEnd() {
      const b = this.video.buffered;
      let end = 0;
      for (let i = 0; i < b.length; i++) end = Math.max(end, b.end(i));
      return end;
    }

    async _pumpTrack(track, startIndex, gen) {
      const sb = this.sbs[track];
      const segs = this.meta[track].segments || [];
      const base = this.meta.baseUrl;
      const initBuf = await this._fetchLocal(`${base}/stream/${this.sessionId}/init/${track}`, gen);
      if (gen !== this.generation) return;
      await this._append(sb, initBuf, gen);
      for (let i = startIndex; i < segs.length; i++) {
        if (gen !== this.generation) return;
        let guard = 0;
        while (gen === this.generation && this._bufferedEnd() - (this.video.currentTime || 0) > 55 && guard < 120) {
          await sleep(400);
          guard++;
        }
        if (gen !== this.generation) return;
        const buf = await this._fetchLocal(`${base}/stream/${this.sessionId}/seg/${track}/${i}`, gen);
        if (gen !== this.generation) return;
        await this._append(sb, buf, gen);
        if (i === startIndex) this._trackFirstReady(track, gen);
      }
    }

    _trackFirstReady(track, gen) {
      if (gen !== this.generation) return;
      const gate = this._startGate;
      if (!gate || gate.started) return;
      gate[track + 'Ready'] = true;
      if (!gate.videoReady || !gate.audioReady) return;
      gate.started = true;
      const target = gate.target || 0;
      const begin = () => {
        if (gen !== this.generation) return;
        try {
          if (target > 0.05) this.video.currentTime = target;
        } catch (_) {}
        if (gate.autoplay) {
          const p = this.video.play();
          if (p && p.catch) {
            p.catch(() => {
              if (gen === this.generation) this._emitStatus('paused', '');
            });
          }
        } else {
          this._emitStatus('paused', '');
        }
        if (this.handlers.onReady) this.handlers.onReady();
      };
      if (this.video.readyState >= 1) {
        begin();
      } else {
        const onMeta = () => {
          this.video.removeEventListener('loadedmetadata', onMeta);
          begin();
        };
        this.video.addEventListener('loadedmetadata', onMeta);
      }
    }

    _isBuffered(time) {
      const b = this.video.buffered;
      for (let i = 0; i < b.length; i++) {
        if (time >= b.start(i) + 0.15 && time <= b.end(i) - 0.25) return true;
        if (time < 0.25 && b.start(i) <= 0.1 && b.end(i) > time + 0.5) return true;
      }
      return false;
    }

    seek(time) {
      if (!this.meta || !this.sessionId) return;
      const dur = this.meta.duration || 0;
      const target = Math.max(0, Math.min(Number(time) || 0, dur > 0 ? dur - 0.1 : Number(time) || 0));
      if (this._isBuffered(target)) {
        try {
          this.video.currentTime = target;
        } catch (_) {}
        return;
      }
      if (this.meta.mode === 'legacy') {
        try {
          this.video.currentTime = target;
        } catch (_) {}
        return;
      }
      const gen = ++this.generation;
      const wasPlaying = !this.video.paused;
      this._emitStatus('loading', '正在跳转…');
      this._startMse(gen, target, wasPlaying).catch((e) => {
        if (gen === this.generation) this._fail(e);
      });
    }

    play() {
      if (!this.meta) return;
      const p = this.video.play();
      if (p && p.catch) p.catch(() => {});
    }

    pause() {
      this.video.pause();
    }

    toggle() {
      if (!this.meta) return;
      if (this.video.paused) this.play();
      else this.pause();
    }

    destroy() {
      this.generation++;
      this._closeSession();
      this.meta = null;
      this._resetMedia();
      this._emitStatus('idle', '');
    }
  }

  class DanmakuLayer {
    constructor(el) {
      this.el = el;
      this.items = [];
      this.nodes = new Map();
      this.raf = null;
      this.lastTime = -1;
      this.lanes = 6;
      this.windowSec = 6.5;
      this.colors = ['#ffffff', '#ffe58f', '#b7eb8f', '#91d5ff', '#ffadd2', '#d3adf7'];
      this.config = { size: 'md', opacity: 0.92, density: 'normal' };
    }

    setConfig(config = {}) {
      this.config = {
        size: config.size || this.config.size || 'md',
        opacity: Number.isFinite(Number(config.opacity)) ? Number(config.opacity) : this.config.opacity,
        density: config.density || this.config.density || 'normal',
      };
      const densityLanes = this.config.density === 'few' ? 4 : this.config.density === 'many' ? 8 : 6;
      this.lanes = densityLanes;
    }

    setItems(items) {
      this.items = Array.isArray(items) ? items.slice().sort((a, b) => a.timeMs - b.timeMs) : [];
      this.clear();
    }

    start(video) {
      this.video = video;
      this.stop();
      this.lastTime = -1;
      this._loop();
    }

    stop() {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
    }

    clear() {
      this.el.innerHTML = '';
      this.nodes.clear();
    }

    _loop() {
      const step = () => {
        this.raf = requestAnimationFrame(step);
        this._tick();
      };
      this.raf = requestAnimationFrame(step);
    }

    _tick() {
      const video = this.video;
      if (!video) return;
      const t = video.currentTime || 0;
      if (this.lastTime >= 0 && Math.abs(t - this.lastTime) > 1.3) this.clear();
      this.lastTime = t;
      const w = this.el.clientWidth || 480;
      const h = this.el.clientHeight || 700;
      const densityLanes = this.config && this.config.density === 'few' ? 4 : this.config && this.config.density === 'many' ? 8 : 6;
      const lanes = Math.max(3, Math.min(10, Math.min(densityLanes, Math.floor((h * 0.72) / 30))));
      const laneH = Math.max(26, Math.floor((h * 0.72 - 20) / lanes));
      const itemFilter = (it, i) => {
        if (this.config.density === 'few') return i % 3 === 0;
        if (this.config.density === 'many') return true;
        return i % 2 === 0 || this.items.length < 60;
      };
      const active = new Set();
      for (let i = 0; i < this.items.length; i++) {
        const it = this.items[i];
        const start = it.timeMs / 1000;
        if (t < start || t > start + this.windowSec) continue;
        if (!itemFilter(it, i)) continue;
        active.add(i);
        let node = this.nodes.get(i);
        if (!node) {
          node = document.createElement('span');
          node.className = 'danmaku-item';
          node.textContent = it.content;
          const lane = i % lanes;
          const sizeMap = { sm: 17, md: 20, lg: 24 };
          const fontSize = sizeMap[this.config.size] || 20;
          node.style.top = 12 + lane * laneH + 'px';
          node.style.fontSize = fontSize + 'px';
          node.style.opacity = String(Math.max(0.2, Math.min(1, this.config.opacity)));
          node.style.color = /^#[0-9a-fA-F]{6}$/.test(it.color || '') ? it.color : this.colors[i % this.colors.length];
          this.el.appendChild(node);
          this.nodes.set(i, node);
        }
        const progress = (t - start) / this.windowSec;
        const textW = node.offsetWidth || 160;
        const x = w + 10 - progress * (w + textW + 60);
        node.style.transform = `translate3d(${x}px, 0, 0)`;
      }
      for (const [i, node] of this.nodes) {
        if (!active.has(i)) {
          node.remove();
          this.nodes.delete(i);
        }
      }
    }
  }

  window.MsePlayer = MsePlayer;
  window.DanmakuLayer = DanmakuLayer;
})();