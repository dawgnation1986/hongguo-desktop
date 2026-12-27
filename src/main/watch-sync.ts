// @ts-nocheck
'use strict';

/**
 * 多人影院云端通信：房间创建/加入/轮询/同步状态/聊天/WebRTC 信令。
 * 只负责与官网 api.php?action=watch_* 通信，不保存业务状态。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const SITE_BASE = (process.env.HONGGUO_SITE_URL || 'https://hg.miyuku.dpdns.org').replace(/\/+$/, '');
let getDeviceId = () => '';
let recordFile = path.join(process.cwd(), 'data', 'watch-records.json');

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
    const reqTimeout = action === 'poll' ? 8000 : ((action === 'host_h264_chunk' || action === 'h264_chunk') ? 45000 : 12000);
    const req = lib.request(u, { method: 'POST', headers, timeout: reqTimeout }, (res) => {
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
  if (config && config.dataDir) recordFile = path.join(config.dataDir, 'watch-records.json');
}

function readRecords() {
  try {
    const raw = fs.readFileSync(recordFile, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data && data.records) ? data.records : [];
  } catch (_) { return []; }
}
function writeRecords(records) {
  try {
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    const tmp = recordFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, records: records.slice(0, 12) }, null, 2), 'utf8');
    fs.renameSync(tmp, recordFile);
  } catch (_) {}
  return readRecords();
}
function getRecords() {
  return readRecords();
}
function saveRecord(record) {
  if (!record || !record.room_id) return readRecords();
  const now = Date.now();
  const list = readRecords().filter((r) => Number(r.room_id) !== Number(record.room_id));
  list.unshift({ ...record, room_id: Number(record.room_id), updated_at: record.updated_at || now });
  return writeRecords(list);
}
function removeRecord(roomId) {
  if (!roomId) return readRecords();
  return writeRecords(readRecords().filter((r) => Number(r.room_id) !== Number(roomId)));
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
function hostAsset(payload) {
  return requestWatch('host_asset', payload || {});
}
function h264Status(payload) {
  return requestWatch('h264_status', payload || {});
}
function h264Chunk(payload) {
  return requestWatch('host_h264_chunk', payload || {});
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
function records(payload) {
  return requestWatch('records', payload || {});
}

module.exports = { init, create, info, join, poll, state, hostAsset, h264Status, h264Chunk, chat, signal, leave, kick, close, refreshInvite, records, getRecords, saveRecord, removeRecord };
