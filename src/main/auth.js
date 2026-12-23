'use strict';

/**
 * 账号登录管理：
 *   - 登录：打开官方同源登录页窗口，自动弹出官网登录框（手机验证码 / 红果短剧 App 扫码），
 *     登录成功后把 Electron 会话里的官网 Cookie 同步给主进程 API 客户端并持久化账号信息；
 *   - 退出：清理本地官网 Cookie 与账号信息，重建隐藏搜索会话；
 *   - 启动刷新：校验本地保存的账号状态是否仍有效。
 */
const { BrowserWindow, session } = require('electron');
const { ORIGIN, UA } = require('./api');

const COOKIE_URL = ORIGIN + '/';
const LOGIN_PAGE = ORIGIN + '/';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sameProfile(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return String(a.userId || '') === String(b.userId || '') && String(a.nickname || '') === String(b.nickname || '') && String(a.avatarUrl || '') === String(b.avatarUrl || '');
}

class AuthManager {
  constructor({ api, store, bridge, log = () => {}, getParentWindow = () => null, onUpdate = () => {} }) {
    this.api = api;
    this.store = store;
    this.bridge = bridge;
    this.log = log;
    this.getParentWindow = getParentWindow;
    this.onUpdate = onUpdate;
    this.loginWin = null;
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
      // 登录过程中轮询失败不打断窗口，等待下一次轮询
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
      const d = document.querySelector('[class*="login-dialog"], [role="dialog"]');
      if (d && /登录|扫码/.test((d.innerText || ''))) return 'already';
      const bs = Array.from(document.querySelectorAll('button'));
      const b = bs.find((x) => (x.textContent || '').trim() === '登录') || bs.find((x) => (x.textContent || '').trim() === '注册');
      if (b) { b.click(); return 'clicked'; }
      return '';
    })()`;
    for (let i = 0; i < 24; i++) {
      if (!this.loginWin || this.loginWin !== win || win.isDestroyed()) return;
      let r = '';
      try {
        r = await win.webContents.executeJavaScript(script, true);
      } catch (_) {}
      if (r === 'already') return;
      if (r === 'clicked') {
        await sleep(700);
        try {
          const has = await win.webContents.executeJavaScript(
            `(() => { const d = document.querySelector('[class*="login-dialog"], [role="dialog"]'); return !!(d && /登录|扫码/.test((d.innerText || ''))); })()`,
            true
          );
          if (has) return;
        } catch (_) {}
      }
      await sleep(700);
    }
  }

  _createLoginWindow() {
    const parent = this.getParentWindow();
    const win = new BrowserWindow({
      width: 1000,
      height: 740,
      minWidth: 900,
      minHeight: 660,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      modal: false,
      show: false,
      title: '登录红果短剧（官方登录页）',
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
    } catch (_) {}

    win.once('ready-to-show', () => {
      try {
        if (!win.isDestroyed()) win.show();
      } catch (_) {}
    });

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame === false || code === -3) return;
      this.log(`[auth] login page did-fail-load: ${code} ${desc}`);
      this._closeLoginWin({ error: '登录页加载失败，请检查网络后重试' });
    });

    win.on('closed', () => {
      if (this.loginWin === win) this.loginWin = null;
      this._stopPoll();
      if (!this._finished) {
        this._finished = true;
        this._finish({ cancelled: true });
      }
    });

    win.loadURL(LOGIN_PAGE)
      .then(() => sleep(600))
      .then(() => {
        if (this.loginWin === win && !win.isDestroyed()) return this._autoOpenLoginDialog(win);
      })
      .catch(() => {});
    // 登录成功后官网通过 Cookie 体现登录态，轮询 profile 接口确认
    this.pollTimer = setInterval(() => this._pollOnce(), 1600);
    setTimeout(() => this._pollOnce(), 1600);
  }

  login() {
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
      if (this.loginWin && !this.loginWin.isDestroyed()) {
        try {
          this.loginWin.show();
          this.loginWin.focus();
        } catch (_) {}
        return;
      }
      try {
        this._createLoginWindow();
      } catch (e) {
        this.resolvers = [];
        resolve({ error: '无法打开登录窗口：' + ((e && e.message) || e) });
      }
    });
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
      this.log('[auth] clear electron cookies failed: ' + (e && e.message));
    }
    try {
      this.api.clearAllCookies();
    } catch (_) {}
    this.store.setProfile(null);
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
    this._finished = true;
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch (_) {}
    }
  }
}

module.exports = { AuthManager };