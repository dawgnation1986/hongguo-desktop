// @ts-nocheck
'use strict';

/**
 * 账号登录管理（应用内自绘登录弹窗）：
 *   - 主界面只显示自绘登录弹窗，不再弹出官方登录窗口；
 *   - 主进程维护一个不可见、不可聚焦的官网同源会话，用它生成二维码、发送/校验验证码并轮询登录态；
 *   - 登录成功后同步官网 Cookie 到 API 客户端并持久化账号信息；
 *   - 退出时清理官网 Cookie、账号信息与隐藏会话。
 */
const { BrowserWindow, session } = require('electron');
const { ORIGIN, UA } = require('./api');

const COOKIE_URL = ORIGIN + '/';
const LOGIN_PAGE = ORIGIN + '/';
const PHONE_RE = /^1[3-9]\d{9}$/;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sameProfile(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return String(a.userId || '') === String(b.userId || '') && String(a.nickname || '') === String(b.nickname || '') && String(a.avatarUrl || '') === String(b.avatarUrl || '');
}

class AuthManager {
  constructor({ api, store, bridge, log = () => {}, getParentWindow = () => null, onUpdate = () => {}, onLoginSuccess = () => {}, onLogout = () => {} }) {
    this.api = api;
    this.store = store;
    this.bridge = bridge;
    this.log = log;
    this.getParentWindow = getParentWindow;
    this.onUpdate = onUpdate;
    this.onLoginSuccess = onLoginSuccess;
    this.onLogout = onLogout;
    this.loginWin = null;
    this._ensurePromise = null;
    this.pollTimer = null;
    this.resolvers = [];
    this._finished = false;
    this._finishing = false;
    this._polling = false;
    this._destroyed = false;
  }

  getProfile() {
    return this.store.getProfile();
  }

  _emitProfile(profile) {
    try {
      this.onUpdate(profile || null);
    } catch (_) {}
  }

  async refreshProfile() {
    let p;
    try {
      p = await this.bridge.profile();
    } catch (e) {
      return this.store.getProfile();
    }
    const prev = this.store.getProfile();
    if (!sameProfile(prev, p)) {
      this.store.setProfile(p);
      this._emitProfile(p);
    }
    return p;
  }

  _finish(result) {
    const list = this.resolvers;
    this.resolvers = [];
    for (const r of list) {
      try {
        r(result);
      } catch (_) {}
    }
  }

  _stopPoll() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async _pollOnce() {
    if (this._finishing || this._polling || this._finished || !this.loginWin || this.loginWin.isDestroyed()) return;
    this._polling = true;
    try {
      const p = await this.bridge.profile();
      if (p && this.loginWin && !this.loginWin.isDestroyed() && !this._finishing) {
        await this._completeLogin(p);
      }
    } catch (_) {
      // 登录过程中轮询失败不打断隐藏会话，等待下一次轮询
    } finally {
      this._polling = false;
    }
  }

  async _syncCookies() {
    try {
      const list = await session.defaultSession.cookies.get({ domain: 'hongguoduanju.com' });
      if (list && list.length) this.api.importCookies(list);
      return list || [];
    } catch (e) {
      this.log('[auth] sync cookies failed: ' + e.message);
      return [];
    }
  }

  async _completeLogin(p) {
    if (this._finishing || this._finished) return;
    this._finishing = true;
    this._finished = true;
    this._stopPoll();
    try {
      const cookies = await this._syncCookies();
      const profile = {
        userId: String(p.userId || ''),
        nickname: String(p.nickname || '用户'),
        avatarUrl: String(p.avatarUrl || ''),
        loginAt: Date.now(),
      };
      this.store.setProfile(profile);
      this._emitProfile(profile);
      try {
        Promise.resolve(this.onLoginSuccess(profile)).catch((err) => this.log('[auth] cloud session hook failed: ' + ((err && err.message) || err)));
      } catch (err) {
        this.log('[auth] cloud session hook failed: ' + ((err && err.message) || err));
      }
      this.log(`[auth] login success: ${profile.nickname} (${profile.userId}), cookies=${cookies.length}`);
      const win = this.loginWin;
      this.loginWin = null;
      this._finish({ profile });
      if (win && !win.isDestroyed()) {
        try {
          win.close();
        } catch (_) {}
      }
    } catch (e) {
      this._finishing = false;
      this._finished = false;
      this.log('[auth] complete login failed: ' + (e && e.message));
    }
  }

  _closeLoginWin(result) {
    this._stopPoll();
    const win = this.loginWin;
    this.loginWin = null;
    this._ensurePromise = null;
    if (!this._finished) {
      this._finished = true;
      this._finish(result);
    }
    if (win && !win.isDestroyed()) {
      try {
        win.close();
      } catch (_) {}
    }
  }

  async _autoOpenLoginDialog(win) {
    const script = `(() => {
      const d = document.querySelector('[role="dialog"]');
      const qr = d && d.querySelector('[class*="qrcode-wrapper__qrcode"]');
      if (d && qr && /^data:image/.test(qr.getAttribute('src') || '')) return 'already';
      const bs = Array.from(document.querySelectorAll('button'));
      const b = bs.find((x) => (x.textContent || '').trim() === '登录') || bs.find((x) => (x.textContent || '').trim() === '注册');
      if (b) { b.click(); return 'clicked'; }
      return '';
    })()`;
    for (let i = 0; i < 28; i++) {
      if (!this.loginWin || this.loginWin !== win || win.isDestroyed()) return false;
      let r = '';
      try {
        r = await win.webContents.executeJavaScript(script, true);
      } catch (_) {}
      if (r === 'already') return true;
      if (r === 'clicked') {
        await sleep(700);
        try {
          const has = await win.webContents.executeJavaScript(
            `(() => { const d = document.querySelector('[role="dialog"]'); const qr = d && d.querySelector('[class*="qrcode-wrapper__qrcode"]'); return !!(d && qr && /^data:image/.test(qr.getAttribute('src') || '')); })()`,
            true
          );
          if (has) return true;
        } catch (_) {}
      }
      await sleep(600);
    }
    return false;
  }

  async _readQrFromWin(win) {
    try {
      const state = await win.webContents.executeJavaScript(
        `(() => {
          const d = document.querySelector('[role="dialog"]');
          if (!d) return { qrDataUrl: '', hint: '', error: '', ready: false };
          const qr = d.querySelector('[class*="qrcode-wrapper__qrcode"]');
          const src = (qr && qr.getAttribute('src')) || '';
          const mask = d.querySelector('[class*="qrcode-wrapper__mask"]');
          const hint = mask ? (mask.innerText || '').trim() : '';
          const err = d.querySelector('.web-login-error');
          const error = err ? (err.innerText || '').trim() : '';
          return { qrDataUrl: /^data:image/.test(src) ? src : '', hint, error, ready: !!d };
        })()`,
        true
      );
      return state || { qrDataUrl: '', hint: '', error: '', ready: false };
    } catch (_) {
      return { qrDataUrl: '', hint: '', error: '', ready: false };
    }
  }

  async _waitForQr(win, timeoutMs = 10000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (!this.loginWin || this.loginWin !== win || win.isDestroyed()) return { error: '登录会话已关闭' };
      const state = await this._readQrFromWin(win);
      if (state.qrDataUrl) return state;
      await sleep(450);
    }
    return { error: '登录二维码加载超时，请检查网络后重试' };
  }

  _createLoginWindow() {
    const win = new BrowserWindow({
      width: 1100,
      height: 820,
      show: false,
      skipTaskbar: true,
      focusable: false,
      title: '红果短剧登录会话',
      backgroundColor: '#0c0d12',
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.loginWin = win;
    this._finished = false;
    this._finishing = false;
    this._ensurePromise = null;
    try {
      win.setMenuBarVisibility(false);
      win.webContents.setUserAgent(UA);
      win.webContents.setAudioMuted(true);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e, url) => {
        try {
          const u = new URL(url);
          if (!/(^|\.)hongguoduanju\.com$/.test(u.hostname)) e.preventDefault();
        } catch (_) {
          e.preventDefault();
        }
      });
      win.webContents.on('will-redirect', (e, url) => {
        try {
          const u = new URL(url);
          if (!/(^|\.)hongguoduanju\.com$/.test(u.hostname)) e.preventDefault();
        } catch (_) {
          e.preventDefault();
        }
      });
    } catch (_) {}

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame === false || code === -3) return;
      this.log(`[auth] login page did-fail-load: ${code} ${desc}`);
      this._closeLoginWin({ error: '登录服务加载失败，请检查网络后重试' });
    });

    win.on('closed', () => {
      if (this.loginWin === win) {
        this.loginWin = null;
        this._ensurePromise = null;
      }
      this._stopPoll();
      if (!this._finished) {
        this._finished = true;
        this._finish({ cancelled: true });
      }
    });

    // 登录成功后官网通过 Cookie 体现登录态，轮询 profile 接口确认
    this.pollTimer = setInterval(() => this._pollOnce(), 1300);
    setTimeout(() => this._pollOnce(), 1300);
    return win;
  }

  async _ensureLoginWindow() {
    if (this.loginWin && !this.loginWin.isDestroyed()) {
      if (!this.pollTimer) {
        this.pollTimer = setInterval(() => this._pollOnce(), 1300);
      }
      return this.loginWin;
    }
    if (this._ensurePromise) return this._ensurePromise;
    const p = (async () => {
      const win = this._createLoginWindow();
      try {
        await win.loadURL(LOGIN_PAGE);
        await sleep(600);
        if (!this.loginWin || this.loginWin !== win || win.isDestroyed()) throw new Error('登录会话已关闭');
        const opened = await this._autoOpenLoginDialog(win);
        if (!opened) throw new Error('登录组件加载超时，请检查网络后重试');
        return win;
      } catch (e) {
        if (this.loginWin === win) this._closeLoginWin({ error: (e && e.message) || '登录服务加载失败' });
        throw e;
      }
    })();
    this._ensurePromise = p;
    try {
      return await p;
    } finally {
      if (this._ensurePromise === p) this._ensurePromise = null;
    }
  }

  async startQr(options = {}) {
    try {
      if (options && options.fresh) {
        if (this.loginWin && !this.loginWin.isDestroyed()) {
          this._finished = true;
          this._stopPoll();
          try { this.loginWin.close(); } catch (_) {}
        }
        this.loginWin = null;
        this._ensurePromise = null;
      }
      const win = await this._ensureLoginWindow();
      const state = await this._waitForQr(win, 9000);
      if (state.error && !state.qrDataUrl) return { error: state.error };
      await this._pollOnce();
      return { ok: true, qrDataUrl: state.qrDataUrl || '', hint: state.hint || '' };
    } catch (e) {
      return { error: (e && e.message) || '登录二维码加载失败' };
    }
  }

  async qrStatus() {
    if (!this.loginWin || this.loginWin.isDestroyed()) return { active: false };
    const state = await this._readQrFromWin(this.loginWin);
    return { active: true, ...state };
  }

  async sendCode(phone) {
    const mobile = String(phone || '').trim();
    if (!PHONE_RE.test(mobile)) return { ok: false, message: '请输入正确的 11 位手机号' };
    try {
      const win = await this._ensureLoginWindow();
      if (win.isDestroyed()) return { ok: false, message: '登录会话已关闭' };
      const res = await win.webContents.executeJavaScript(
        `(async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const d = document.querySelector('[role="dialog"]');
          if (!d) return { error: '登录组件尚未就绪，请稍后重试' };
          const input = d.querySelector('input[placeholder="请输入手机号"]') || d.querySelector('input[type="tel"]');
          if (!input) return { error: '登录组件缺少手机号输入框' };
          input.focus();
          const setVal = (el, value) => {
            const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
            const prev = el.value;
            setter.call(el, value);
            const tracker = el._valueTracker;
            if (tracker) tracker.setValue(prev || '');
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          setVal(input, ${JSON.stringify(mobile)});
          await sleep(220);
          const findSend = () => [...d.querySelectorAll('span[role="button"],button')].find((x) => /获取验证码|重新获取|秒后|已发送/.test((x.textContent || '').trim()));
          const send = findSend();
          if (!send) return { error: '暂时找不到获取验证码按钮' };
          const sendLabel = (send.textContent || '').trim();
          if (!/获取验证码/.test(sendLabel)) return { error: '', sendText: sendLabel };
          const disabled = send.getAttribute('aria-disabled') === 'true' || /disabled/.test(String(send.className || ''));
          if (disabled) return { error: '手机号校验未通过，请检查号码后重试' };
          send.click();
          let last = '';
          for (let i = 0; i < 24; i++) {
            await sleep(250);
            const errEl = d.querySelector('.web-login-error') || d.querySelector('[role="alert"]');
            let errText = errEl ? (errEl.innerText || '').trim() : '';
            if (!errText) {
              const toast = [...document.querySelectorAll('[class*="toast"],[class*="Toast"],[class*="message"]')].map((x) => (x.innerText || '').trim()).find((t) => /验证码|失败|频繁|上限|风控|异常/.test(t));
              if (toast) errText = toast;
            }
            const cur = findSend();
            const txt = cur ? (cur.textContent || '').trim() : '';
            last = txt;
            if (errText) return { error: errText, sendText: txt };
            if (txt && txt !== sendLabel) return { error: '', sendText: txt };
            const closed = !document.querySelector('[role="dialog"]');
            if (closed) return { error: '', sendText: '已发送' };
          }
          return { error: '', sendText: last || sendLabel };
        })()`,
        true
      );
      const message = (res && res.error) || '';
      const sendText = (res && res.sendText) || '';
      const ok = !message && (/秒|重新获取|已发送/.test(sendText) || (sendText && sendText !== '获取验证码'));
      const failMsg = message
        ? `验证码发送失败：${message}`
        : '验证码发送失败。官网可能触发了频率限制或风控，请稍后重试，或直接使用「扫码登录」';
      return { ok, message: message ? failMsg : (ok ? '验证码已发送' : failMsg) };
    } catch (e) {
      return { ok: false, message: (e && e.message) || '验证码发送失败，请稍后重试' };
    }
  }

  async submitCode(phone, code) {
    const mobile = String(phone || '').trim();
    const smsCode = String(code || '').trim();
    if (!PHONE_RE.test(mobile)) return { ok: false, message: '请输入正确的 11 位手机号' };
    if (!/^\d{4,8}$/.test(smsCode)) return { ok: false, message: '请输入收到的短信验证码' };
    try {
      const win = await this._ensureLoginWindow();
      if (win.isDestroyed()) return { ok: false, message: '登录会话已关闭' };
      const res = await win.webContents.executeJavaScript(
        `(async () => {
          const d = document.querySelector('[role="dialog"]');
          if (!d) return { error: '登录组件尚未就绪，请稍后重试' };
          const setVal = (input, value) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, value);
            input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
          };
          const phoneInput = d.querySelector('input[placeholder="请输入手机号"]');
          const codeInput = d.querySelector('input[placeholder="请输入验证码"]');
          if (!phoneInput || !codeInput) return { error: '登录组件输入框不完整' };
          setVal(phoneInput, ${JSON.stringify(mobile)});
          setVal(codeInput, ${JSON.stringify(smsCode)});
          codeInput.blur();
          await new Promise((r) => setTimeout(r, 350));
          const btn = d.querySelector('button[type="submit"]') || [...d.querySelectorAll('button')].find((x) => /登录\\/注册|登录|注册/.test((x.textContent || '').trim()));
          if (!btn) return { error: '登录组件缺少提交按钮' };
          const disabled = btn.disabled || btn.getAttribute('aria-disabled') === 'true' || /disabled/.test(String(btn.className || ''));
          if (disabled) return { error: '手机号或验证码未通过校验，请检查后重试' };
          btn.click();
          await new Promise((r) => setTimeout(r, 1800));
          const errEl = d.querySelector('.web-login-error');
          return { error: errEl ? (errEl.innerText || '').trim() : '' };
        })()`,
        true
      );
      let message = (res && res.error) || '';
      if (message) return { ok: false, message };
      // 正确验证码会通过 Cookie 落到共享会话里，这里等待后台轮询确认
      const started = Date.now();
      while (Date.now() - started < 6500) {
        const profile = this.store.getProfile();
        if (profile && profile.userId) return { ok: true, profile };
        if (!this.loginWin || this.loginWin.isDestroyed()) {
          const p2 = this.store.getProfile();
          return p2 && p2.userId ? { ok: true, profile: p2 } : { ok: false, message: '登录状态未确认，请重试' };
        }
        await sleep(400);
      }
      return { ok: true, pending: true };
    } catch (e) {
      return { ok: false, message: (e && e.message) || '登录失败，请稍后重试' };
    }
  }

  async cancelLogin() {
    try {
      if (this.loginWin && !this.loginWin.isDestroyed()) {
        this._finished = true;
        this._stopPoll();
        const win = this.loginWin;
        this.loginWin = null;
        this._ensurePromise = null;
        try { win.close(); } catch (_) {}
      }
    } catch (_) {}
    return { ok: true };
  }

  login() {
    // 兼容旧调用：返回二维码登录入口，不再创建可见的官方登录窗口
    return this.startQr();
  }

  async logout() {
    this._stopPoll();
    if (this.loginWin && !this.loginWin.isDestroyed()) {
      this._finished = true;
      try {
        this.loginWin.close();
      } catch (_) {}
    }
    this.loginWin = null;
    this._ensurePromise = null;
    try {
      const ses = session.defaultSession;
      const cookies = await ses.cookies.get({ domain: 'hongguoduanju.com' });
      for (const c of cookies || []) {
        try {
          const host = String(c.domain || 'hongguoduanju.com').replace(/^\./, '') || 'hongguoduanju.com';
          const url = `https://${host}${c.path || '/'}`;
          await ses.cookies.remove(url, c.name);
        } catch (_) {}
      }
    } catch (e) {
      this.log('[auth] clear electron cookies failed: ' + e.message);
    }
    try {
      this.api.clearAllCookies();
    } catch (_) {}
    this.store.setProfile(null);
    try { this.store.clearAccountCache(); } catch (_) {}
    try {
      Promise.resolve(this.onLogout()).catch((err) => this.log('[auth] cloud logout hook failed: ' + ((err && err.message) || err)));
    } catch (err) {
      this.log('[auth] cloud logout hook failed: ' + ((err && err.message) || err));
    }
    this._emitProfile(null);
    try {
      this.bridge.reset();
    } catch (_) {}
    // 重新拿一份游客 ttwid，并预热隐藏搜索会话
    this.api.ensureCookie().catch(() => {});
    this.bridge.ensure().catch(() => {});
    this.log('[auth] logged out');
    return { ok: true };
  }

  destroy() {
    this._destroyed = true;
    this._stopPoll();
    const win = this.loginWin;
    this.loginWin = null;
    this._ensurePromise = null;
    this._finished = true;
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch (_) {}
    }
  }
}

module.exports = { AuthManager };