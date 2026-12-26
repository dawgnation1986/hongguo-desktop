// @ts-nocheck
'use strict';

/**
 * 多人影院云端通信：房间创建/加入/轮询/同步状态/聊天/WebRTC 信令。
 * 只负责与官网 api.php?action=watch_* 通信，不保存业务状态。
 */
const http = require('http');
const https = require('https');

const SITE_BASE = (process.env.HONGGUO_SITE_URL || 'https://hg.miyuku.dpdns.org').replace(/\/+$/, '');
let getDeviceId = () => '';

function requestWatch(action, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(SITE_BASE + '/api.php?action=watch_' + action); } catch (e) { reject(new Error('服务器地址无效')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = Buffer.from(JSON.stringify(body || {}), 'utf8');
    const headers = {
      'User-Agent': 'HongGuoDesktop-Watch/1.0',
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Content-Length': payload.length,
    };
    const req = lib.request(u, { method: 'POST', headers, timeout: action === 'poll' ? 8000 : 12000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const status = res.statusCode || 0;
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch (_) {}
        if (!data) {
          const err = new Error(`多人影院服务返回异常 HTTP ${status}`);
          err.code = 'HTTP_' + status;
          reject(err);
          return;
        }
        if (status < 200 || status >= 300 || data.ok === false) {
          const err = new Error(data.error || `多人影院服务返回异常 HTTP ${status}`);
          err.code = data.code || ('HTTP_' + status);
          if (data.roster) err.roster = data.roster;
          reject(err);
          return;
        }
        resolve(data);
      });
      res.on('error', (e) => reject(e));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('连接多人影院服务超时'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => reject(e));
    req.write(payload);
    req.end();
  });
}

function init(config) {
  if (config && typeof config.getDeviceId === 'function') getDeviceId = config.getDeviceId;
}

function create(payload) {
  return requestWatch('create', { ...(payload || {}), device_id: getDeviceId() || '' });
}
function info(payload) {
  return requestWatch('info', payload || {});
}
function join(payload) {
  return requestWatch('join', { ...(payload || {}), client_type: 'desktop', device_id: getDeviceId() || '' });
}
function poll(payload) {
  return requestWatch('poll', payload || {});
}
function state(payload) {
  return requestWatch('state', payload || {});
}
function chat(payload) {
  return requestWatch('chat', payload || {});
}
function signal(payload) {
  return requestWatch('signal', payload || {});
}
function leave(payload) {
  return requestWatch('leave', payload || {});
}
function kick(payload) {
  return requestWatch('kick', payload || {});
}
function close(payload) {
  return requestWatch('close', payload || {});
}
function refreshInvite(payload) {
  return requestWatch('refresh_invite', payload || {});
}

module.exports = { init, create, info, join, poll, state, chat, signal, leave, kick, close, refreshInvite };
