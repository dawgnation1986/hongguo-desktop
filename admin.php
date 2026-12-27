<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
admin_bootstrap();
?><!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>红果短剧 · 管理后台</title>
<link rel="icon" href="/assets/logo.svg" type="image/svg+xml"/>
<style>
:root{--bg:#0c0d11;--panel:#13151b;--panel2:#191c24;--line:rgba(255,255,255,.08);--text:#f2f3f7;--t2:#a8acb8;--t3:#6f7484;--orange:#fa7705;--red:#ff3b4e;--green:#22c55e;--blue:#4f8cff;--grad:linear-gradient(135deg,#ff9a2e,#fa7705 50%,#ff4b2b)}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;background:var(--bg);color:var(--text);font-family:"Microsoft YaHei UI","PingFang SC","Noto Sans SC",system-ui,sans-serif;font-size:14px}
button,input,select,textarea{font-family:inherit;font-size:14px}button{cursor:pointer}
a{color:#ffb066;text-decoration:none}
::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-thumb{background:#2b2f3a;border-radius:99px}
.login-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse at 30% 10%,rgba(250,119,5,.16),transparent 55%),radial-gradient(ellipse at 80% 90%,rgba(255,59,78,.12),transparent 55%),var(--bg)}
.login-card{width:400px;max-width:92vw;background:var(--panel);border:1px solid var(--line);border-radius:20px;padding:36px 32px;box-shadow:0 30px 80px rgba(0,0,0,.5)}
.login-brand{display:flex;align-items:center;gap:10px;font-size:21px;font-weight:800;margin-bottom:8px}.login-brand img{width:34px;height:34px}
.login-card p{color:var(--t3);margin:0 0 26px;font-size:13px}
.field{margin-bottom:16px}.field label{display:block;font-size:12.5px;color:var(--t2);margin-bottom:7px}
.inp{width:100%;height:42px;border-radius:10px;border:1px solid var(--line);background:#0e1015;color:#fff;padding:0 13px;outline:none;transition:border-color .15s}.inp:focus{border-color:rgba(250,119,5,.7)}
textarea.inp{height:auto;min-height:88px;padding:11px 13px;line-height:1.65;resize:vertical}
select.inp{appearance:none}
.btn{height:38px;padding:0 17px;border-radius:9px;border:1px solid var(--line);background:#1c1f28;color:#e7e8ed;font-weight:600;display:inline-flex;align-items:center;gap:6px;transition:all .15s}
.btn:hover{background:#252936}
.btn.primary{background:var(--grad);border-color:transparent;color:#fff;box-shadow:0 6px 18px rgba(250,119,5,.24)}.btn.primary:hover{filter:brightness(1.07)}
.btn.danger{background:rgba(255,59,78,.13);border-color:rgba(255,59,78,.3);color:#ff808c}.btn.danger:hover{background:rgba(255,59,78,.24)}
.btn.sm{height:31px;padding:0 11px;font-size:12.5px;border-radius:7px}
.btn.block{width:100%;justify-content:center;height:44px}
.layout{display:flex;min-height:100vh}
.side{width:226px;flex-shrink:0;background:linear-gradient(180deg,#13151c,#0d0e13);border-right:1px solid var(--line);display:flex;flex-direction:column;position:fixed;top:0;bottom:0;left:0;z-index:20}
.side-brand{display:flex;align-items:center;gap:10px;padding:22px 20px 18px;font-weight:800;font-size:17px}.side-brand img{width:30px;height:30px}
.side-sub{padding:0 20px 16px;color:var(--t3);font-size:11px;letter-spacing:1.2px}
.side-nav{padding:8px 12px;display:flex;flex-direction:column;gap:4px;flex:1}
.side-item{display:flex;align-items:center;gap:11px;height:43px;padding:0 13px;border:none;border-radius:10px;background:none;color:var(--t2);font-weight:600;text-align:left;transition:all .15s;width:100%}
.side-item:hover{background:rgba(255,255,255,.055);color:#fff}
.side-item.active{background:rgba(250,119,5,.14);color:#ffb066;box-shadow:inset 0 0 0 1px rgba(250,119,5,.2)}
.side-item .ico{width:20px;text-align:center;font-size:16px}
.side-item .badge{margin-left:auto;background:var(--red);color:#fff;font-size:11px;border-radius:99px;padding:1px 7px;font-weight:700}
.side-foot{padding:16px 14px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:9px}
.side-user{display:flex;align-items:center;gap:9px;padding:0 6px;color:var(--t2);font-size:12.5px}.avatar{width:28px;height:28px;border-radius:50%;background:var(--grad);display:grid;place-items:center;color:#fff;font-weight:800;font-size:12px}
.main{margin-left:226px;flex:1;min-width:0;padding:26px 30px 50px}
.page-head{display:flex;align-items:center;justify-content:space-between;gap:18px;margin-bottom:22px;flex-wrap:wrap}
.page-head h1{margin:0;font-size:22px;font-weight:800}.page-head p{margin:6px 0 0;color:var(--t3);font-size:13px}
.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.stat-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:20px}
.stat{background:linear-gradient(160deg,#181b23,#13151b);border:1px solid var(--line);border-radius:14px;padding:18px}
.stat .k{color:var(--t3);font-size:12.5px}.stat .v{font-size:29px;font-weight:800;margin:8px 0 2px;letter-spacing:-.5px}.stat .s{font-size:12px;color:var(--t2)}
.stat.orange .v{color:#ffb066}.stat.red .v{color:#ff7f8c}.stat.blue .v{color:#85adff}.stat.green .v{color:#65dd8f}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.card-head{display:flex;align-items:center;justify-content:space-between;padding:15px 18px;border-bottom:1px solid var(--line);font-weight:700;font-size:14.5px}
.card-body{padding:18px}
.two-col{display:grid;grid-template-columns:1.05fr .95fr;gap:16px}
.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:11px 14px;border-bottom:1px solid rgba(255,255,255,.055);font-size:13px;vertical-align:middle}th{color:var(--t3);font-weight:600;font-size:12px;white-space:nowrap}tr:last-child td{border-bottom:none}tbody tr:hover{background:rgba(255,255,255,.025)}
.muted{color:var(--t3);font-size:12px}.split-line{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.pill{display:inline-flex;align-items:center;height:23px;padding:0 9px;border-radius:99px;font-size:11.5px;font-weight:600;background:rgba(255,255,255,.08);color:#cfd2db}
.pill.open{background:rgba(255,59,78,.14);color:#ff8c97}.pill.processing{background:rgba(250,119,5,.16);color:#ffb066}.pill.resolved{background:rgba(34,197,94,.14);color:#71e097}
.pill.ok{background:rgba(34,197,94,.14);color:#71e097}.pill.no{background:rgba(255,255,255,.07);color:var(--t3)}
.pill.grad{background:var(--grad);color:#fff}
.bar-chart{display:flex;align-items:flex-end;gap:12px;height:150px;padding:10px 4px 0}
.bar-col{flex:1;display:flex;flex-direction:column;align-items:center;gap:7px;height:100%;justify-content:flex-end}
.bar{width:100%;max-width:38px;border-radius:7px 7px 3px 3px;background:linear-gradient(180deg,#ff9a2e,#fa7705);min-height:4px;transition:.3s}
.bar-lbl{font-size:11px;color:var(--t3)}.bar-val{font-size:11.5px;color:#ffb066;font-weight:700}
.fb-item{border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:12px;background:var(--panel2)}
.fb-top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
.fb-title{font-weight:700;font-size:14.5px}.fb-content{color:#d7dae2;line-height:1.75;white-space:pre-wrap;word-break:break-word;margin:8px 0}
.fb-meta{color:var(--t3);font-size:12px;display:flex;gap:14px;flex-wrap:wrap;margin-bottom:10px}
.fb-reply{background:rgba(250,119,5,.08);border:1px solid rgba(250,119,5,.22);border-radius:10px;padding:11px 13px;margin-top:10px;color:#ffd3a8;line-height:1.7;font-size:13px}
.reply-box{margin-top:12px;display:flex;flex-direction:column;gap:9px}
.reply-actions{display:flex;gap:9px;align-items:center;flex-wrap:wrap}
.notice-item{padding:15px 18px;border-bottom:1px solid var(--line);display:flex;gap:14px;align-items:flex-start;justify-content:space-between}
.notice-item:last-child{border-bottom:none}.notice-title{font-weight:700;margin-bottom:5px}.notice-content{color:var(--t2);line-height:1.7;font-size:13px;white-space:pre-wrap}
.modal-mask{position:fixed;inset:0;background:rgba(0,0,0,.65);backdrop-filter:blur(4px);z-index:100;display:flex;align-items:center;justify-content:center;padding:24px}
.modal{width:660px;max-width:100%;max-height:90vh;background:#151821;border:1px solid rgba(255,255,255,.1);border-radius:18px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 30px 90px rgba(0,0,0,.6)}
.modal-head{padding:17px 22px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between}.modal-head h2{margin:0;font-size:17px}
.modal-body{padding:18px 22px;overflow-y:auto}.modal-foot{padding:14px 22px;border-top:1px solid var(--line);display:flex;justify-content:flex-end;gap:10px}
.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.form-grid .full{grid-column:1/-1}
.toast-root{position:fixed;right:24px;bottom:24px;z-index:200;display:flex;flex-direction:column;gap:9px}
.toast{background:#20242f;border:1px solid var(--line);border-left:3px solid var(--green);padding:11px 16px;border-radius:10px;box-shadow:0 12px 34px rgba(0,0,0,.45);font-size:13px;animation:fadeUp .2s ease}.toast.error{border-left-color:var(--red)}
@keyframes fadeUp{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.empty-note{text-align:center;color:var(--t3);padding:34px 10px}
pre.meta{background:#0d0f14;border:1px solid var(--line);border-radius:9px;padding:11px;font-size:11.5px;color:#b9c0cf;overflow:auto;max-height:220px;white-space:pre-wrap;word-break:break-all;margin:10px 0 0}
.fb-diag{margin-top:10px;border:1px solid var(--line);border-radius:9px;background:#0d0f14;overflow:hidden}
.fb-diag summary{cursor:pointer;padding:9px 11px;color:#ffb066;font-size:12px;user-select:none}
.fb-diag summary:hover{background:rgba(255,122,69,.08)}
.fb-diag pre.meta{margin:0;border:none;border-top:1px solid var(--line);border-radius:0;max-height:360px}
.fb-diag pre.log-pre{white-space:pre;word-break:normal;max-height:440px;font-family:Consolas,monospace;line-height:1.55}
.mobile-toggle{display:none}
@media(max-width:1000px){.stat-grid{grid-template-columns:repeat(2,1fr)}.two-col{grid-template-columns:1fr}.side{transform:translateX(-100%);transition:.2s}.side.open{transform:none}.main{margin-left:0;padding:18px 16px 40px}.mobile-toggle{display:inline-flex}}
</style>
</head>
<body>
<div id="app"></div>
<div id="modal-root"></div>
<div class="toast-root" id="toast-root"></div>
<script>
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTime = (s) => { if (!s) return '-'; try { return new Date(String(s).replace(' ','T') + '+08:00').toLocaleString('zh-CN', {hour12:false}); } catch(e){ return s; } };
const bytes = (n) => { n=Number(n)||0; if (!n) return '-'; const u=['B','KB','MB','GB','TB']; let i=0; while(n>=1024&&i<u.length-1){n/=1024;i++;} return n.toFixed(i?1:0)+u[i]; };
const state = { me: null, page: 'dashboard', data: null, loading: false, filters: { fbStatus: '', devQ: '' } };

async function api(action, opts = {}) {
  const url = '/admin_api.php?action=' + encodeURIComponent(action) + (opts.query || '');
  const init = { method: opts.post ? 'POST' : 'GET', credentials: 'same-origin', headers: {} };
  if (opts.post) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.post); }
  const res = await fetch(url, init);
  let j = null;
  try { j = await res.json(); } catch(e) {}
  if (!res.ok || !j || j.ok === false) {
    const err = new Error((j && j.error) || ('请求失败 HTTP ' + res.status));
    err.status = res.status;
    throw err;
  }
  return j;
}
function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'error' ? ' error' : '');
  el.textContent = msg;
  $('#toast-root').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
function closeModal() { $('#modal-root').innerHTML = ''; }
function openModal(title, bodyHtml, footHtml) {
  $('#modal-root').innerHTML = `<div class="modal-mask" data-close="1"><div class="modal"><div class="modal-head"><h2>${esc(title)}</h2><button class="btn sm" data-close="1">关闭</button></div><div class="modal-body">${bodyHtml}</div><div class="modal-foot">${footHtml || '<button class="btn" data-close="1">取消</button>'}</div></div></div>`;
}
function confirmBox(text, onOk) {
  openModal('请确认', `<p style="color:#c8ccd6;line-height:1.7;margin:0">${esc(text)}</p>`, `<button class="btn" data-close="1">取消</button><button class="btn danger" id="confirm-ok">确认删除</button>`);
  $('#confirm-ok').onclick = async () => { closeModal(); await onOk(); };
}

/* ---------- login ---------- */
function renderLogin() {
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-card">
    <div class="login-brand"><img src="/assets/logo.svg" alt=""/><span>红果短剧管理后台</span></div>
    <p>设备监控 · 内容管理 · 反馈工单 · 通知推送 · 客户端版本</p>
    <form id="login-form">
      <div class="field"><label>管理员账号</label><input class="inp" id="login-user" value="admin" autocomplete="username" required/></div>
      <div class="field"><label>密码</label><input class="inp" id="login-pass" type="password" autocomplete="current-password" required/></div>
      <div id="login-err" style="color:#ff808c;font-size:13px;min-height:20px;margin-bottom:6px"></div>
      <button class="btn primary block" id="login-btn">登录管理后台</button>
    </form>
    <div style="text-align:center;margin-top:18px"><a href="/">← 返回官网首页</a></div>
  </div></div>`;
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    try {
      const r = await api('login', { post: { username: $('#login-user').value.trim(), password: $('#login-pass').value } });
      state.me = r.admin; state.page = 'dashboard'; await loadPage('dashboard');
    } catch (err) { $('#login-err').textContent = err.message; }
  };
}

/* ---------- shell ---------- */
const MENU = [
  ['dashboard', '概览', '◈'],
  ['dramas', '短剧管理', '▤'],
  ['devices', '设备管理', '▣'],
  ['feedbacks', '反馈工单', '✉'],
  ['notifications', '通知中心', '♢'],
  ['releases', '客户端版本', '⬡'],
  ['agreement', '用户协议', '§'],
  ['settings', '系统设置', '⚙'],
];
let fbOpenCount = 0;
function renderShell() {
  $('#app').innerHTML = `<div class="layout">
    <aside class="side" id="side">
      <div class="side-brand"><img src="/assets/logo.svg" alt=""/><span>红果短剧</span></div>
      <div class="side-sub">ADMIN CONSOLE</div>
      <nav class="side-nav" id="side-nav">${MENU.map(([k, l, ico]) => `<button class="side-item${state.page === k ? ' active' : ''}" data-page="${k}"><span class="ico">${ico}</span><span>${l}</span>${k === 'feedbacks' && fbOpenCount ? `<span class="badge">${fbOpenCount}</span>` : ''}</button>`).join('')}</nav>
      <div class="side-foot">
        <div class="side-user"><span class="avatar">A</span><span>${esc(state.me.username)}</span></div>
        <div class="split-line"><a class="btn sm" href="/" target="_blank" style="flex:1;justify-content:center">打开官网</a><button class="btn sm" id="logout-btn" style="flex:1;justify-content:center">退出登录</button></div>
      </div>
    </aside>
    <main class="main"><div id="page-content"></div></main>
  </div>`;
  document.querySelectorAll('.side-item').forEach(b => b.onclick = () => { loadPage(b.dataset.page); $('#side').classList.remove('open'); });
  $('#logout-btn').onclick = async () => { await api('logout', { post: {} }); state.me = null; renderLogin(); };
}

async function loadPage(page) {
  state.page = page;
  if (state.me) renderShell();
  const box = $('#page-content');
  box.innerHTML = '<div class="empty-note">加载中…</div>';
  try {
    if (page === 'dashboard') await pageDashboard(box);
    else if (page === 'dramas') await pageDramas(box);
    else if (page === 'devices') await pageDevices(box);
    else if (page === 'feedbacks') await pageFeedbacks(box);
    else if (page === 'notifications') await pageNotifications(box);
    else if (page === 'releases') await pageReleases(box);
    else if (page === 'agreement') await pageAgreement(box);
    else if (page === 'settings') await pageSettings(box);
  } catch (err) {
    if (err.status === 401) { state.me = null; renderLogin(); return; }
    box.innerHTML = `<div class="card"><div class="card-body"><div style="color:#ff8c97">加载失败：${esc(err.message)}</div><button class="btn sm" style="margin-top:12px" onclick="loadPage('${page}')">重试</button></div></div>`;
  }
}

/* ---------- dashboard ---------- */
async function pageDashboard(box) {
  const d = await api('dashboard');
  const c = d.counts;
  fbOpenCount = c.feedback_open;
  const maxTrend = Math.max(1, ...d.activeTrend.map(x => x.count));
  box.innerHTML = `<div class="page-head"><div><h1>概览</h1><p>官网与桌面客户端运行情况一览</p></div><div class="toolbar"><button class="btn sm" onclick="loadPage('dashboard')">刷新数据</button></div></div>
    <div class="stat-grid">
      <div class="stat orange"><div class="k">注册设备</div><div class="v">${c.devices}</div><div class="s">今日活跃 ${c.devices_today} 台</div></div>
      <div class="stat red"><div class="k">待处理反馈</div><div class="v">${c.feedback_open}</div><div class="s">累计反馈 ${c.feedback_total} 条</div></div>
      <div class="stat blue"><div class="k">短剧内容</div><div class="v">${c.dramas}</div><div class="s">真人剧 / 漫剧 / AI剧</div></div>
      <div class="stat green"><div class="k">已发布通知</div><div class="v">${c.notifications}</div><div class="s">最新版本 ${d.latestRelease ? esc(d.latestRelease.version) : '未配置'}</div></div>
    </div>
    <div class="two-col">
      <div class="card"><div class="card-head"><span>近 7 天活跃设备</span><span class="muted">按最后在线日期统计</span></div><div class="card-body"><div class="bar-chart">${d.activeTrend.map(x => `<div class="bar-col"><span class="bar-val">${x.count}</span><div class="bar" style="height:${Math.max(4, Math.round(x.count / maxTrend * 100))}%"></div><span class="bar-lbl">${x.date.slice(5)}</span></div>`).join('')}</div></div></div>
      <div class="card"><div class="card-head"><span>最新反馈</span><a href="#" onclick="loadPage('feedbacks');return false">全部 ›</a></div><div class="table-wrap"><table><tbody>${d.recentFeedbacks.length ? d.recentFeedbacks.map(f => `<tr><td><b>#${f.id}</b></td><td>${esc(f.title)}</td><td><span class="pill ${f.status}">${f.status === 'open' ? '待处理' : f.status === 'processing' ? '处理中' : '已解决'}</span></td><td class="muted">${fmtTime(f.created_at)}</td></tr>`).join('') : '<tr><td class="empty-note">暂无反馈</td></tr>'}</tbody></table></div></div>
    </div>
    <div class="card" style="margin-top:16px"><div class="card-head"><span>最近活跃设备</span><a href="#" onclick="loadPage('devices');return false">全部设备 ›</a></div><div class="table-wrap"><table><thead><tr><th>设备</th><th>版本</th><th>系统</th><th>IP</th><th>最后在线</th></tr></thead><tbody>${d.recentDevices.map(x => `<tr><td><code style="color:#ffb066">${esc(x.device_id.slice(0, 16))}…</code></td><td>${esc(x.app_version || '-')}</td><td>${esc(x.os_version || x.platform || '-')}</td><td>${esc(x.last_ip || '-')}</td><td class="muted">${fmtTime(x.last_seen_at)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty-note">暂无设备上报</td></tr>'}</tbody></table></div></div>`;
}

/* ---------- dramas ---------- */
async function pageDramas(box) {
  const r = await api('dramas');
  box.innerHTML = `<div class="page-head"><div><h1>短剧管理</h1><p>维护官网首页、分类与详情页展示内容</p></div><div class="toolbar"><button class="btn primary" id="add-drama">+ 新增短剧</button></div></div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>封面</th><th>标题</th><th>分类</th><th>集数</th><th>热度</th><th>首页推荐</th><th>状态</th><th>操作</th></tr></thead><tbody>${r.items.map(d => `<tr><td><img src="${esc(d.cover)}" style="width:40px;height:58px;border-radius:5px;object-fit:cover" loading="lazy"/></td><td><div style="font-weight:600;max-width:270px">${esc(d.title)}</div><div class="muted">${esc(d.tags)}</div></td><td>${esc(d.category)}</td><td>${d.total_episodes}</td><td>${Number(d.heat).toLocaleString()}</td><td>${d.is_featured ? '<span class="pill grad">推荐</span>' : '<span class="pill no">否</span>'}</td><td>${d.status ? '<span class="pill ok">上架</span>' : '<span class="pill no">下架</span>'}</td><td><div class="split-line"><button class="btn sm" data-edit="${d.id}">编辑</button><button class="btn sm danger" data-del="${d.id}">删除</button></div></td></tr>`).join('') || '<tr><td colspan="8" class="empty-note">暂无短剧</td></tr>'}</tbody></table></div></div>`;
  $('#add-drama').onclick = () => dramaModal(null);
  box.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => dramaModal(r.items.find(x => x.id == b.dataset.edit)));
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => confirmBox('确定删除这部短剧吗？删除后官网将不再展示。', async () => { await api('delete_drama', { post: { id: Number(b.dataset.del) } }); toast('已删除'); loadPage('dramas'); }));
}
function dramaModal(d) {
  d = d || { title:'', subtitle:'', category:'真人剧', tags:'', total_episodes:80, description:'', cover_url:'', heat:100000, is_featured:0, status:1, source_series_id:'' };
  openModal(d.id ? '编辑短剧' : '新增短剧', `<div class="form-grid">
    <div class="field full"><label>标题 *</label><input class="inp" id="fd-title" value="${esc(d.title)}"/></div>
    <div class="field"><label>分类</label><select class="inp" id="fd-cat">${['真人剧','漫剧','AI剧'].map(c => `<option ${d.category===c?'selected':''}>${c}</option>`).join('')}</select></div>
    <div class="field"><label>总集数</label><input class="inp" id="fd-eps" type="number" min="1" value="${d.total_episodes}"/></div>
    <div class="field full"><label>一句话简介</label><input class="inp" id="fd-sub" value="${esc(d.subtitle)}"/></div>
    <div class="field"><label>标签（逗号分隔）</label><input class="inp" id="fd-tags" value="${esc(d.tags)}"/></div>
    <div class="field"><label>热度值</label><input class="inp" id="fd-heat" type="number" min="0" value="${d.heat}"/></div>
    <div class="field full"><label>封面图 URL（留空自动生成渐变封面）</label><input class="inp" id="fd-cover" value="${esc(d.cover_url || '')}"/></div>
    <div class="field full"><label>详细简介</label><textarea class="inp" id="fd-desc">${esc(d.description)}</textarea></div>
    <div class="field"><label>客户端 series_id（可选）</label><input class="inp" id="fd-sid" value="${esc(d.source_series_id || '')}"/></div>
    <div class="field"><label>选项</label><div class="split-line" style="height:42px"><label><input type="checkbox" id="fd-featured" ${d.is_featured?'checked':''}/> 首页推荐</label><label style="margin-left:14px"><input type="checkbox" id="fd-status" ${d.status?'checked':''}/> 上架</label></div></div>
  </div>`, `<button class="btn" data-close="1">取消</button><button class="btn primary" id="save-drama">保存</button>`);
  $('#save-drama').onclick = async () => {
    try {
      await api('save_drama', { post: { id: d.id || 0, title: $('#fd-title').value.trim(), subtitle: $('#fd-sub').value.trim(), category: $('#fd-cat').value, tags: $('#fd-tags').value.trim(), total_episodes: Number($('#fd-eps').value), description: $('#fd-desc').value.trim(), cover_url: $('#fd-cover').value.trim(), heat: Number($('#fd-heat').value), is_featured: $('#fd-featured').checked, status: $('#fd-status').checked, source_series_id: $('#fd-sid').value.trim() } });
      closeModal(); toast('短剧已保存'); loadPage('dramas');
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* ---------- devices ---------- */
async function pageDevices(box) {
  const r = await api('devices', { query: '&q=' + encodeURIComponent(state.filters.devQ || '') });
  box.innerHTML = `<div class="page-head"><div><h1>设备管理</h1><p>客户端启动时自动上报设备信息，共 ${r.items.length} 台（最多展示 300 条）</p></div><div class="toolbar"><input class="inp" id="dev-q" style="width:240px;height:38px" placeholder="搜索设备ID / 主机名 / IP" value="${esc(state.filters.devQ || '')}"/><button class="btn" id="dev-search">搜索</button></div></div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>设备 ID</th><th>版本</th><th>使用次数</th><th>系统 / 架构</th><th>CPU / 内存</th><th>屏幕</th><th>IP</th><th>最后在线</th><th>操作</th></tr></thead><tbody>${r.items.map(d => `<tr><td><code style="color:#ffb066">${esc(d.device_id.slice(0, 18))}</code><div class="muted">${esc(d.hostname || '')}</div></td><td>${esc(d.app_version || '-')}</td><td><b style="color:#ffb066">${Number(d.launch_count) || 0}</b> <span class="muted">次</span></td><td>${esc(d.os_version || d.platform || '-')}<div class="muted">${esc(d.arch || '')}</div></td><td>${esc(d.cpu_model || '-')}<div class="muted">${d.cpu_cores || 0} 核 · ${bytes(d.total_memory)}</div></td><td>${esc(d.screen || '-')}</td><td>${esc(d.last_ip || '-')}</td><td class="muted">${fmtTime(d.last_seen_at)}</td><td><div class="split-line"><button class="btn sm" data-detail="${d.id}">详情</button><button class="btn sm" data-del="${d.id}">删除</button></div></td></tr>`).join('') || '<tr><td colspan="9" class="empty-note">暂无设备上报，客户端启动后会自动注册</td></tr>'}</tbody></table></div></div>`;
  const doSearch = () => { state.filters.devQ = $('#dev-q').value.trim(); loadPage('devices'); };
  $('#dev-search').onclick = doSearch;
  $('#dev-q').onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  box.querySelectorAll('[data-detail]').forEach(b => b.onclick = () => { const d = r.items.find(x => x.id == b.dataset.detail); openModal('设备详情 · ' + d.hostname, `<div class="form-grid"><div><div class="muted">设备 ID</div><div>${esc(d.device_id)}</div></div><div><div class="muted">客户端版本</div><div>${esc(d.app_version || '-')}</div></div><div><div class="muted">累计使用次数</div><div><b style="color:#ffb066">${Number(d.launch_count) || 0}</b> 次</div></div><div><div class="muted">系统</div><div>${esc(d.os_version || '-')} · ${esc(d.arch || '')}</div></div><div><div class="muted">主机名</div><div>${esc(d.hostname || '-')}</div></div><div><div class="muted">CPU</div><div>${esc(d.cpu_model || '-')}（${d.cpu_cores || 0} 核）</div></div><div><div class="muted">内存</div><div>${bytes(d.total_memory)}（可用 ${bytes(d.free_memory)}）</div></div><div><div class="muted">屏幕</div><div>${esc(d.screen || '-')}</div></div><div><div class="muted">语言 / 时区</div><div>${esc(d.locale || '-')} / ${esc(d.timezone || '-')}</div></div><div><div class="muted">数据目录</div><div>${esc(d.data_dir || '-')}</div></div><div><div class="muted">IP / 首次上线</div><div>${esc(d.last_ip || '-')} · ${fmtTime(d.first_seen_at)}</div></div><div><div class="muted">运行时占用</div><div>${d.runtime && d.runtime.process_memory ? (bytes(d.runtime.process_memory.rss) + ' RSS · 整机内存 ' + (d.runtime.memory ? d.runtime.memory.used_percent + '%' : '-') + ' · 运行 ' + (d.runtime.app_uptime_sec || 0) + ' 秒') : '-'}</div></div></div>
      ${d.runtime ? `<div class="muted" style="margin-top:14px">运行时快照（默认采集，最近一次心跳上报）</div><pre class="meta">${esc(JSON.stringify(d.runtime || {}, null, 2))}</pre>` : ''}
      <div class="muted" style="margin-top:14px">版本与采集元信息</div><pre class="meta">${esc(JSON.stringify(d.meta || {}, null, 2))}</pre>`, '<button class="btn" data-close="1">关闭</button>'); });
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => confirmBox('确定删除该设备记录吗？', async () => { await api('delete_device', { post: { id: Number(b.dataset.del) } }); toast('已删除'); loadPage('devices'); }));
}

/* ---------- feedback ---------- */
async function pageFeedbacks(box) {
  const st = state.filters.fbStatus;
  const r = await api('feedbacks', { query: st ? '&status=' + st : '' });
  fbOpenCount = r.items.filter(x => x.status === 'open').length;
  const label = { bug: '问题反馈', suggestion: '功能建议', other: '其他' };
  box.innerHTML = `<div class="page-head"><div><h1>反馈工单</h1><p>查看客户端提交的问题与建议，回复后 App 铃铛会立即收到通知</p></div><div class="toolbar"><button class="btn sm ${!st ? 'primary' : ''}" data-st="">全部</button><button class="btn sm ${st === 'open' ? 'primary' : ''}" data-st="open">待处理</button><button class="btn sm ${st === 'processing' ? 'primary' : ''}" data-st="processing">处理中</button><button class="btn sm ${st === 'resolved' ? 'primary' : ''}" data-st="resolved">已解决</button></div></div>
  <div id="fb-list">${r.items.map(f => { const di = f.device_info || {}; return `<div class="fb-item"><div class="fb-top"><div><span class="pill ${f.status}">${f.status === 'open' ? '待处理' : f.status === 'processing' ? '处理中' : '已解决'}</span> <span class="fb-title" style="margin-left:6px">#${f.id} ${esc(f.title)}</span></div><span class="muted">${fmtTime(f.created_at)}</span></div>
    <div class="fb-content">${esc(f.content)}</div>
    <div class="fb-meta"><span>类型：${label[f.type] || esc(f.type)}</span><span>设备：<code>${esc((f.device_id || '').slice(0, 18))}</code></span><span>版本：${esc(f.app_version || '-')}</span>${f.contact ? `<span>联系方式：${esc(f.contact)}</span>` : ''}<span>系统：${esc(di.os_version || di.platform || '-')}</span>${(f.send_full_device || f.send_recent_logs) ? `<span style="color:#ffb066">附带：${[f.send_full_device ? '完整设备信息' : '', f.send_recent_logs ? '最近 10 分钟日志' : ''].filter(Boolean).join(' + ')}</span>` : ''}</div>
    ${Object.keys(di).length ? `<details class="fb-diag"><summary>查看默认设备与运行时快照（${esc(di.os_version || di.platform || '设备')} · v${esc(f.app_version || '-')}）</summary><pre class="meta">${esc(JSON.stringify(di, null, 2))}</pre></details>` : ''}
    ${(f.send_full_device && f.full_device) ? `<details class="fb-diag"><summary>查看完整设备信息快照（显卡、显示器、磁盘、网卡与进程明细）</summary><pre class="meta">${esc(JSON.stringify(f.full_device, null, 2))}</pre></details>` : ''}
    ${(f.send_recent_logs && f.logs) ? `<details class="fb-diag"><summary>查看最近 10 分钟运行日志（${f.logs.length} 字符）</summary><pre class="meta log-pre">${esc(f.logs)}</pre></details>` : ''}
    ${f.admin_reply ? `<div class="fb-reply"><b>已回复（${fmtTime(f.replied_at)}）</b><br/>${esc(f.admin_reply)}</div>` : ''}
    <div class="reply-box"><textarea class="inp" data-reply="${f.id}" placeholder="输入回复内容，发送后会作为通知推送到该设备的铃铛…">${esc(f.admin_reply || '')}</textarea><div class="reply-actions"><select class="inp" style="width:150px;height:36px" data-status="${f.id}"><option value="processing" ${f.status==='processing'?'selected':''}>处理中</option><option value="resolved" ${f.status==='resolved'?'selected':''}>已解决</option><option value="open" ${f.status==='open'?'selected':''}>待处理</option></select><button class="btn primary" data-send="${f.id}">发送回复并通知</button></div></div></div>`; }).join('') || '<div class="card"><div class="empty-note">暂无反馈工单</div></div>'}</div>`;
  box.querySelectorAll('[data-st]').forEach(b => b.onclick = () => { state.filters.fbStatus = b.dataset.st; loadPage('feedbacks'); });
  box.querySelectorAll('[data-send]').forEach(b => b.onclick = async () => {
    const id = b.dataset.send;
    const reply = box.querySelector(`[data-reply="${id}"]`).value.trim();
    const status = box.querySelector(`[data-status="${id}"]`).value;
    if (!reply) { toast('请填写回复内容', 'error'); return; }
    try { await api('reply_feedback', { post: { id: Number(id), reply, status } }); toast('回复已发送，App 将收到通知'); loadPage('feedbacks'); } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------- notifications ---------- */
async function pageNotifications(box) {
  const r = await api('notifications');
  const typeLabel = { system:'系统通知', update:'版本更新', activity:'活动通知', maintenance:'维护公告', feedback_reply:'反馈回复' };
  box.innerHTML = `<div class="page-head"><div><h1>通知中心</h1><p>下发通知到 App 端铃铛，支持全量广播或指定设备</p></div></div>
  <div class="card" style="margin-bottom:16px"><div class="card-head">发布新通知</div><div class="card-body"><div class="form-grid">
    <div class="field"><label>标题 *</label><input class="inp" id="nt-title" placeholder="例如：v1.11.0 版本更新"/></div>
    <div class="field"><label>类型</label><select class="inp" id="nt-type"><option value="system">系统通知</option><option value="update">版本更新</option><option value="activity">活动通知</option><option value="maintenance">维护公告</option></select></div>
    <div class="field full"><label>内容 *</label><textarea class="inp" id="nt-content" placeholder="通知正文…"></textarea></div>
    <div class="field"><label>发送范围</label><select class="inp" id="nt-target"><option value="all">全部设备</option><option value="device">指定设备</option></select></div>
    <div class="field"><label>目标设备 ID（仅定向通知）</label><input class="inp" id="nt-device" placeholder="设备的 device_id"/></div>
    <div class="field full"><label>跳转链接（可选）</label><input class="inp" id="nt-link" placeholder="https://..."/></div>
  </div><div style="margin-top:8px"><button class="btn primary" id="nt-send">发布通知</button></div></div></div>
  <div class="card"><div class="card-head"><span>已发布通知</span><span class="muted">共 ${r.items.length} 条</span></div>${r.items.map(n => `<div class="notice-item"><div style="min-width:0"><div class="notice-title">${n.type === 'feedback_reply' ? '<span class="pill processing">反馈回复</span> ' : ''}<span class="notice-title">${esc(n.title)}</span></div><div class="notice-content">${esc(n.content)}</div><div class="muted" style="margin-top:7px">${typeLabel[n.type] || esc(n.type)} · ${n.target === 'all' ? '全部设备' : '设备 ' + esc(n.device_id.slice(0, 18))} · ${fmtTime(n.created_at)} · 已读 ${n.read_count || 0}</div></div><button class="btn sm danger" data-del="${n.id}">删除</button></div>`).join('') || '<div class="empty-note">暂无通知</div>'}</div>`;
  $('#nt-send').onclick = async () => {
    try {
      await api('send_notification', { post: { title: $('#nt-title').value.trim(), content: $('#nt-content').value.trim(), type: $('#nt-type').value, target: $('#nt-target').value, device_id: $('#nt-device').value.trim(), link: $('#nt-link').value.trim() } });
      toast('通知已发布'); loadPage('notifications');
    } catch (e) { toast(e.message, 'error'); }
  };
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => confirmBox('确定删除这条通知吗？', async () => { await api('delete_notification', { post: { id: Number(b.dataset.del) } }); toast('已删除'); loadPage('notifications'); }));
}

/* ---------- releases ---------- */
async function pageReleases(box) {
  const r = await api('releases');
  box.innerHTML = `<div class="page-head"><div><h1>客户端版本</h1><p>配置最新版本信息、安装包地址与 SHA256，App 自动更新与启动修复都会读取这里</p></div></div>
  <div class="card" style="margin-bottom:16px"><div class="card-head">发布 / 更新版本记录</div><div class="card-body"><div class="form-grid">
    <div class="field"><label>版本号 *（不含 v）</label><input class="inp" id="rl-version" placeholder="1.11.0"/></div>
    <div class="field"><label>安装包大小（字节）</label><input class="inp" id="rl-size" type="number" placeholder="185919703"/></div>
    <div class="field full"><label>安装包地址 *</label><input class="inp" id="rl-url" placeholder="https://github.com/dawgnation1986/hongguo-desktop/releases/download/v1.11.0/HongGuoDesktop-1.11.0-win-x64.zip"/></div>
    <div class="field full"><label>SHA256</label><input class="inp" id="rl-sha" placeholder="64 位十六进制校验值"/></div>
    <div class="field full"><label>应用增量包地址（可选，几 MB，只含 app.asar，客户端优先走它）</label><input class="inp" id="rl-app-url" placeholder="https://github.com/dawgnation1986/hongguo-desktop/releases/download/v1.12.7/HongGuoDesktop-1.12.7-win-x64-app.zip"/></div>
    <div class="field"><label>应用包 SHA256</label><input class="inp" id="rl-app-sha" placeholder="64 位十六进制校验值"/></div>
    <div class="field"><label>应用包大小（字节）</label><input class="inp" id="rl-app-size" type="number" placeholder="2600000"/></div>
    <div class="field"><label>应用包适配 Electron 版本（可选，升级运行时时清空）</label><input class="inp" id="rl-app-base" placeholder="45.8.2"/></div>
    <div class="field full"><label>更新说明</label><textarea class="inp" id="rl-notes" placeholder="本次更新内容…"></textarea></div>
    <div class="field"><label>选项</label><label style="display:flex;align-items:center;gap:8px;height:42px"><input type="checkbox" id="rl-latest" checked/> 设为当前最新版本</label></div>
  </div><div style="margin-top:8px"><button class="btn primary" id="rl-save">保存版本</button></div></div></div>
  <div class="card"><div class="card-head">历史版本</div><div class="table-wrap"><table><thead><tr><th>版本</th><th>安装包地址</th><th>SHA256</th><th>大小</th><th>应用包</th><th>状态</th><th>发布时间</th><th>操作</th></tr></thead><tbody>${r.items.map(x => `<tr><td><b>v${esc(x.version)}</b></td><td style="max-width:320px"><div class="muted" style="word-break:break-all">${esc(x.package_url)}</div></td><td><code class="muted">${esc((x.sha256 || '-').slice(0, 16))}${x.sha256 ? '…' : ''}</code></td><td>${bytes(x.size_bytes)}</td><td>${x.app_url ? `${bytes(x.app_size_bytes)}${x.app_base ? `<div class="muted">e${esc(x.app_base)}</div>` : ''}` : '<span class="muted">-</span>'}</td><td>${x.is_latest ? '<span class="pill ok">当前最新</span>' : '<span class="pill no">历史</span>'}</td><td class="muted">${fmtTime(x.published_at)}</td><td><div class="split-line">${x.is_latest ? '' : `<button class="btn sm" data-latest="${x.id}">设为最新</button>`}<button class="btn sm danger" data-del="${x.id}">删除</button></div></td></tr>`).join('') || '<tr><td colspan="8" class="empty-note">尚未配置版本</td></tr>'}</tbody></table></div></div>`;
  $('#rl-save').onclick = async () => {
    try {
      await api('save_release', { post: { version: $('#rl-version').value.trim(), notes: $('#rl-notes').value.trim(), package_url: $('#rl-url').value.trim(), sha256: $('#rl-sha').value.trim(), size_bytes: Number($('#rl-size').value || 0), app_url: $('#rl-app-url').value.trim(), app_sha256: $('#rl-app-sha').value.trim(), app_size_bytes: Number($('#rl-app-size').value || 0), app_base: $('#rl-app-base').value.trim(), is_latest: $('#rl-latest').checked } });
      toast('版本已保存'); loadPage('releases');
    } catch (e) { toast(e.message, 'error'); }
  };
  box.querySelectorAll('[data-latest]').forEach(b => b.onclick = async () => { await api('set_latest', { post: { id: Number(b.dataset.latest) } }); toast('已设为当前最新版本'); loadPage('releases'); });
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => confirmBox('确定删除该版本记录吗？', async () => { await api('delete_release', { post: { id: Number(b.dataset.del) } }); toast('已删除'); loadPage('releases'); }));
}

/* ---------- agreement ---------- */
async function pageAgreement(box) {
  const r = await api('agreement');
  const a = r.agreement || {};
  box.innerHTML = `<div class="page-head"><div><h1>用户协议</h1><p>云端下发客户端启动时展示的用户协议；每次发布都会自动升级版本号，所有客户端下次检查时会重新弹出协议并需要重新同意</p></div><div class="toolbar"><button class="btn sm" onclick="loadPage('agreement')">重新加载</button></div></div>
  <div class="card"><div class="card-body">
    <div class="split-line" style="margin-bottom:14px;gap:12px;flex-wrap:wrap">
      <div><div class="muted">当前云端版本</div><div style="font-size:20px;font-weight:700;color:#ffb066">v${Number(a.version) || 1}</div></div>
      <div><div class="muted">最近发布时间</div><div>${fmtTime(a.updated_at)}</div></div>
      <div><div class="muted">最近发布人</div><div>${esc(a.updated_by || '系统初始化')}</div></div>
      <div><div class="muted">客户端检查方式</div><div class="muted">GET /api.php?action=agreement</div></div>
    </div>
    <div class="field"><label>协议标题</label><input class="inp" id="ag-title" maxlength="120" value="${esc(a.title || '')}"/></div>
    <div class="field"><label>协议正文（纯文本，保留换行）</label><textarea class="inp" id="ag-content" style="min-height:460px;line-height:1.8;font-family:Consolas,'Microsoft YaHei',monospace">${esc(a.content || '')}</textarea></div>
    <div class="split-line" style="margin-top:14px;align-items:center">
      <div class="muted" style="line-height:1.7">保存后将生成 <b style="color:#ffb066">v${(Number(a.version) || 1) + 1}</b>，正在使用的客户端在下次检查（启动时及每 10 分钟心跳）会再次弹出协议弹窗，用户同意后才能继续使用。</div>
      <button class="btn primary" id="ag-save" style="min-width:180px">发布云端协议更新</button>
    </div>
  </div></div>`;
  $('#ag-save').onclick = () => {
    const title = $('#ag-title').value.trim();
    const content = $('#ag-content').value.trim();
    const nextVersion = (Number(a.version) || 1) + 1;
    if (!title) { toast('协议标题不能为空', 'error'); return; }
    if (content.length < 20) { toast('协议内容至少 20 个字', 'error'); return; }
    openModal('发布用户协议更新', `<p style="color:#c8ccd6;line-height:1.8;margin:0">确认发布用户协议 <b style="color:#ffb066">v${nextVersion}</b> 吗？<br/>发布后，所有在线客户端会在下次检查时重新弹出用户协议弹窗，用户必须重新同意后才能继续使用。</p>`, `<button class="btn" data-close="1">取消</button><button class="btn primary" id="ag-confirm">确认发布 v${nextVersion}</button>`);
    $('#ag-confirm').onclick = async () => {
      try {
        const res = await api('save_agreement', { post: { title, content } });
        closeModal(); toast('用户协议已发布 v' + res.agreement.version); loadPage('agreement');
      } catch (e) { toast(e.message, 'error'); }
    };
  };
}

/* ---------- settings ---------- */
async function pageSettings(box) {
  const r = await api('settings');
  const s = r.settings || {};
  box.innerHTML = `<div class="page-head"><div><h1>系统设置</h1><p>站点基础信息、客户端下载地址与管理员密码</p></div></div>
  <div class="two-col">
    <div class="card"><div class="card-head">站点信息</div><div class="card-body">
      <div class="field"><label>网站标题</label><input class="inp" id="st-title" value="${esc(s.site_title || '')}"/></div>
      <div class="field"><label>首页公告 / 副标题</label><input class="inp" id="st-notice" value="${esc(s.site_notice || '')}"/></div>
      <div class="field"><label>App 下载地址</label><input class="inp" id="st-download" value="${esc(s.app_download_url || '')}"/></div>
      <button class="btn primary" id="st-save">保存站点设置</button>
    </div></div>
    <div class="card"><div class="card-head">修改管理员密码</div><div class="card-body">
      <div class="field"><label>原密码</label><input class="inp" id="pw-old" type="password"/></div>
      <div class="field"><label>新密码（至少 8 位）</label><input class="inp" id="pw-new" type="password"/></div>
      <div class="field"><label>确认新密码</label><input class="inp" id="pw-new2" type="password"/></div>
      <button class="btn primary" id="pw-save">修改密码</button>
      <div class="muted" style="margin-top:16px;line-height:1.8">接口地址：<br/>首页数据 /api.php?action=home<br/>客户端更新 /api.php?action=update<br/>设备上报 /api.php?action=device<br/>反馈提交 /api.php?action=feedback<br/>通知列表 /api.php?action=notifications<br/>用户协议 /api.php?action=agreement</div>
    </div></div>
  </div>`;
  $('#st-save').onclick = async () => {
    try { await api('save_settings', { post: { site_title: $('#st-title').value.trim(), site_notice: $('#st-notice').value.trim(), app_download_url: $('#st-download').value.trim() } }); toast('站点设置已保存'); } catch (e) { toast(e.message, 'error'); }
  };
  $('#pw-save').onclick = async () => {
    if ($('#pw-new').value !== $('#pw-new2').value) { toast('两次输入的新密码不一致', 'error'); return; }
    try { await api('change_password', { post: { old_password: $('#pw-old').value, new_password: $('#pw-new').value } }); toast('密码已修改'); $('#pw-old').value = $('#pw-new').value = $('#pw-new2').value = ''; } catch (e) { toast(e.message, 'error'); }
  };
}

document.addEventListener('click', (e) => { if (e.target.matches('[data-close]')) closeModal(); });
(async function init() {
  try {
    const r = await api('me');
    if (r.loggedIn) { state.me = { username: r.username }; await loadPage('dashboard'); }
    else renderLogin();
  } catch (e) { renderLogin(); }
})();
</script>
</body>
</html>