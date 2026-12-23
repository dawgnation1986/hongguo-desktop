// @ts-nocheck
'use strict';

/**
 * 官方解密 Worker 的 Node 侧封装。
 * 每个实例拥有独立的 vm 上下文（内含 WASM），避免多任务共享状态；
 * 所有解密操作串行执行，保证 Worker 内部状态不被并发打乱。
 */
const fs = require('fs');
const vm = require('vm');
const { EventEmitter } = require('events');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class Decryptor extends EventEmitter {
  constructor(workerPath, { timeout = 45000 } = {}) {
    super();
    this.workerPath = workerPath;
    this.timeout = timeout;
    this.pending = new Map();
    this.nextId = 1;
    this.currentKey = null;
    this.closed = false;
    this._chain = Promise.resolve();
    this._load();
  }

  _load() {
    const code = fs.readFileSync(this.workerPath, 'utf8');
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      queueMicrotask,
      WebAssembly,
      TextDecoder,
      TextEncoder,
      atob,
      btoa,
      URL,
      URLSearchParams,
      performance,
      crypto: globalThis.crypto,
    };
    vm.createContext(sandbox);
    vm.runInContext(
      `globalThis.self = globalThis;
       globalThis.location = { href: 'blob:http://localhost/decrypt-worker', origin: 'http://localhost', protocol: 'blob:' };
       globalThis.navigator = { userAgent: 'Mozilla/5.0', hardwareConcurrency: 4 };`,
      sandbox
    );
    // 浏览器 WorkerGlobalScope 预置了 onmessage 访问器；严格模式下 Worker 会直接给 onmessage 赋值。
    sandbox.onmessage = null;
    sandbox.onerror = null;
    sandbox.postMessage = (msg) => this._onMessage(msg);
    vm.runInContext(code, sandbox, { filename: 'decrypt-worker.js' });

    this.sandbox = sandbox;
    this._sendRaw = (data) => {
      if (typeof sandbox.onmessage !== 'function') throw new Error('解密 Worker 未就绪');
      sandbox.onmessage({ data });
    };
    this._toVmArrayBuffer = vm.runInContext(
      '(function copy(src) { const u = new Uint8Array(src.length); u.set(src); return u.buffer; })',
      sandbox
    );
    this.ready = sandbox.p ? Promise.resolve(sandbox.p) : Promise.resolve();
  }

  _onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const key = `${msg.method}:${msg.id}`;
    const pending = this.pending.get(key);
    if (pending) {
      this.pending.delete(key);
      clearTimeout(pending.timer);
      pending.resolve(msg);
      return;
    }
    if (msg.method === 'decryptHeader' || msg.method === 'decryptBody') {
      // 已超时的迟到响应
      return;
    }
    this.emit('message', msg);
  }

  _waitFor(key) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error('解密 Worker 超时: ' + key));
      }, this.timeout);
      this.pending.set(key, { resolve, reject, timer });
    });
  }

  _enqueue(fn) {
    const run = this._chain.then(fn, fn);
    this._chain = run.then(() => {}, () => {});
    return run;
  }

  _extract(msg, method) {
    if (!msg) throw new Error('解密 Worker 无响应');
    if (msg.success === false || (msg.args && msg.args.success === false)) {
      throw new Error(`解密失败 (${method}): ${msg.error || (msg.args && msg.args.error) || 'unknown'}`);
    }
    const res =
      msg.args && msg.args.data && msg.args.data.res !== undefined
        ? msg.args.data.res
        : msg.data && msg.data.res !== undefined
          ? msg.data.res
          : msg.res;
    if (!res) throw new Error(`解密结果为空 (${method})`);
    return Buffer.from(res);
  }

  setKey(secretKey) {
    return this._enqueue(async () => {
      await this.ready;
      if (this.closed) throw new Error('解密器已关闭');
      if (!secretKey) throw new Error('缺少播放密钥');
      if (this.currentKey === secretKey) return;
      this._sendRaw({
        method: 'updateValue',
        value: { method: 'getLicense', success: true, secretKey },
      });
      this.currentKey = secretKey;
      await sleep(80);
    });
  }

  decryptHeader(buffer, isVideo, secretKey) {
    return this._enqueue(async () => {
      await this.ready;
      if (this.closed) throw new Error('解密器已关闭');
      if (secretKey && this.currentKey !== secretKey) {
        this._sendRaw({ method: 'updateValue', value: { method: 'getLicense', success: true, secretKey } });
        this.currentKey = secretKey;
        await sleep(80);
      }
      const id = this.nextId++;
      const wait = this._waitFor(`decryptHeader:${id}`);
      this._sendRaw({
        method: 'decryptHeader',
        id,
        buf: this._toVmArrayBuffer(buffer),
        isVideo: !!isVideo,
        needRemux: true,
      });
      return this._extract(await wait, 'decryptHeader');
    });
  }

  decryptBody(buffer, isVideo) {
    return this._enqueue(async () => {
      await this.ready;
      if (this.closed) throw new Error('解密器已关闭');
      const id = this.nextId++;
      const wait = this._waitFor(`decryptBody:${id}`);
      this._sendRaw({
        method: 'decryptBody',
        id,
        args: {
          buf: this._toVmArrayBuffer(buffer),
          isVideo: !!isVideo,
          needRemux: true,
        },
      });
      return this._extract(await wait, 'decryptBody');
    });
  }

  close() {
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
    }
    this.pending.clear();
  }
}

module.exports = { Decryptor };