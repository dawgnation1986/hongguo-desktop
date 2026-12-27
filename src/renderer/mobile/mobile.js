/* 手机端遥控页逻辑（v1.12.6）：轮询电脑端播放状态 + 下发遥控指令 + 局域网看已下载 MP4 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var RATES = [0.75, 1, 1.25, 1.5, 2, 3];
  var ICON_PLAY = '<path d="M8 5.2v13.6c0 .7.8 1.2 1.4.8l10-6.8c.6-.4.6-1.2 0-1.6l-10-6.8c-.6-.4-1.4 0-1.4.8Z" />';
  var ICON_PAUSE = '<rect x="6.5" y="5" width="3.6" height="14" rx="1" /><rect x="13.9" y="5" width="3.6" height="14" rx="1" />';

  var st = {
    state: null,
    fetchedAt: 0,
    connected: false,
    dragging: false,
    dragRatio: 0,
    sending: false,
    timer: null,
    downloadsLoaded: false,
    activeTab: 'remote',
  };

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function fmtTime(ms) {
    var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var h = Math.floor(s / 3600);
    s = s % 3600;
    var m = Math.floor(s / 60);
    s = s % 60;
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }
  function fmtSize(bytes) {
    var n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function api(path, options) {
    return fetch(path, options || {}).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function command(payload) {
    if (st.sending) return;
    st.sending = true;
    api('api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    })
      .then(function () { return pollState(); })
      .catch(function () { setConn(false); })
      .then(function () { st.sending = false; });
  }

  function setConn(ok) {
    st.connected = !!ok;
    var box = $('conn');
    var text = $('conn-text');
    box.classList.toggle('ok', !!ok);
    box.classList.toggle('bad', !ok);
    text.textContent = ok ? '已连接电脑' : '连接中断，正在重试…';
  }

  function applyDisabled(has) {
    var ids = ['btn-prev', 'btn-next', 'btn-toggle', 'btn-back', 'btn-fwd'];
    ids.forEach(function (id) {
      var el = $(id);
      if (el) el.disabled = !has;
    });
    var chips = document.querySelectorAll('.rate-chip');
    for (var i = 0; i < chips.length; i++) chips[i].disabled = !has;
  }

  function currentPositionMs() {
    var s = st.state;
    if (!s || !s.hasPlayer) return 0;
    var pos = Number(s.positionMs) || 0;
    if (st.dragging) {
      var dur = Number(s.durationMs) || 0;
      return Math.round(dur * st.dragRatio);
    }
    if (s.playing) pos += (Date.now() - st.fetchedAt) * (Number(s.rate) || 1);
    var dur = Number(s.durationMs) || 0;
    if (dur > 0) pos = Math.min(pos, dur);
    return Math.max(0, Math.round(pos));
  }

  function renderProgress() {
    var s = st.state;
    var has = !!(s && s.hasPlayer);
    var dur = has ? Number(s.durationMs) || 0 : 0;
    var pos = currentPositionMs();
    var pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : st.dragging ? st.dragRatio * 100 : 0;
    $('progress-fill').style.width = pct.toFixed(2) + '%';
    $('progress-thumb').style.left = pct.toFixed(2) + '%';
    $('time-cur').textContent = fmtTime(has ? pos : 0);
    $('time-dur').textContent = fmtTime(dur);
    var track = $('progress-track');
    track.setAttribute('aria-valuenow', String(Math.round(pct)));
    track.classList.toggle('dragging', st.dragging);
  }

  function renderState() {
    var s = st.state;
    var has = !!(s && s.hasPlayer);
    $('series-name').textContent = has ? (s.seriesName || '正在播放') : '未在播放';
    $('episode-name').textContent = has
      ? '第 ' + (s.episodeIndex || 1) + ' 集' + (s.episodeTotal ? ' / 共 ' + s.episodeTotal + ' 集' : '') + (s.episodeName ? ' · ' + s.episodeName : '')
      : '在电脑客户端打开一部剧并进入播放页，这里就会出现剧名和进度';
    var nowState = $('now-state');
    var pulse = $('hero-pulse');
    if (!has) {
      nowState.textContent = '电脑端当前没有播放';
      pulse.classList.remove('on');
    } else if (s.guestControlled) {
      nowState.textContent = '放映厅成员跟随房主 · 遥控不可用';
      pulse.classList.remove('on');
    } else if (s.playing) {
      nowState.textContent = '正在播放';
      pulse.classList.add('on');
    } else {
      nowState.textContent = '已暂停';
      pulse.classList.remove('on');
    }
    var icon = $('icon-play');
    if (icon) icon.innerHTML = has && s.playing ? ICON_PAUSE : ICON_PLAY;
    applyDisabled(has && !s.guestControlled);
    if (has && !s.guestControlled) {
      $('btn-prev').disabled = s.canPrev === false;
      $('btn-next').disabled = s.canNext === false;
    }
    if (!st.dragging) renderProgress();
    var chips = document.querySelectorAll('.rate-chip');
    var curRate = has ? Number(s.rate) || 1 : 1;
    for (var i = 0; i < chips.length; i++) {
      var r = Number(chips[i].getAttribute('data-rate'));
      chips[i].classList.toggle('active', Math.abs(r - curRate) < 0.01);
    }
  }

  function pollState() {
    return api('api/state')
      .then(function (res) {
        setConn(true);
        st.state = res && res.state ? res.state : { hasPlayer: false };
        st.fetchedAt = Date.now();
        renderState();
      })
      .catch(function () {
        setConn(false);
      });
  }

  function buildRateChips() {
    var box = $('rate-chips');
    box.innerHTML = '';
    RATES.forEach(function (r) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'rate-chip';
      b.setAttribute('data-rate', String(r));
      b.textContent = (r === 1 ? '1.0' : String(r)) + 'x';
      b.addEventListener('click', function () { command({ cmd: 'rate', rate: r }); });
      box.appendChild(b);
    });
  }

  function setupProgressDrag() {
    var track = $('progress-track');
    function ratioFromEvent(e) {
      var rect = track.getBoundingClientRect();
      var x = e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX;
      return Math.max(0, Math.min(1, (x - rect.left) / Math.max(1, rect.width)));
    }
    function start(e) {
      var s = st.state;
      if (!s || !s.hasPlayer || s.guestControlled) return;
      st.dragging = true;
      st.dragRatio = ratioFromEvent(e);
      renderProgress();
      e.preventDefault();
    }
    function move(e) {
      if (!st.dragging) return;
      st.dragRatio = ratioFromEvent(e);
      renderProgress();
      e.preventDefault();
    }
    function end(e) {
      if (!st.dragging) return;
      st.dragging = false;
      var dur = st.state && st.state.hasPlayer ? Number(st.state.durationMs) || 0 : 0;
      var target = Math.round(dur * st.dragRatio);
      if (dur > 0) command({ cmd: 'seek', positionMs: target });
      if (e && e.preventDefault) e.preventDefault();
    }
    track.addEventListener('pointerdown', start);
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    track.addEventListener('touchstart', start, { passive: false });
    track.addEventListener('touchmove', move, { passive: false });
    track.addEventListener('touchend', end);
    track.addEventListener('keydown', function (e) {
      var s = st.state;
      if (!s || !s.hasPlayer || s.guestControlled) return;
      var dur = Number(s.durationMs) || 0;
      var pos = currentPositionMs();
      if (e.key === 'ArrowLeft') { command({ cmd: 'seek', positionMs: Math.max(0, pos - 5000) }); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { command({ cmd: 'seek', positionMs: Math.min(dur, pos + 5000) }); e.preventDefault(); }
    });
  }

  function bindRemote() {
    $('btn-toggle').addEventListener('click', function () { command({ cmd: 'toggle' }); });
    $('btn-prev').addEventListener('click', function () { command({ cmd: 'prev' }); });
    $('btn-next').addEventListener('click', function () { command({ cmd: 'next' }); });
    $('btn-back').addEventListener('click', function () { command({ cmd: 'seekBy', seconds: -15 }); });
    $('btn-fwd').addEventListener('click', function () { command({ cmd: 'seekBy', seconds: 15 }); });
  }

  function showTab(name) {
    st.activeTab = name === 'offline' ? 'offline' : 'remote';
    var remote = st.activeTab === 'remote';
    $('tab-remote').classList.toggle('active', remote);
    $('tab-remote').setAttribute('aria-selected', String(remote));
    $('tab-offline').classList.toggle('active', !remote);
    $('tab-offline').setAttribute('aria-selected', String(!remote));
    $('panel-remote').classList.toggle('hidden', !remote);
    $('panel-offline').classList.toggle('hidden', remote);
    $('viewer').classList.add('hidden');
    stopViewer();
    if (!remote) loadDownloads(false);
  }

  function loadDownloads(force) {
    if (st.downloadsLoaded && !force) return;
    var box = $('dl-list');
    box.innerHTML = '<div class="empty">正在读取下载列表…</div>';
    api('api/downloads')
      .then(function (res) {
        st.downloadsLoaded = true;
        var items = (res && res.items) || [];
        if (!items.length) {
          box.innerHTML = '<div class="empty">电脑上还没有下载好的短剧。<br />在电脑客户端下载完成后，这里就能直接观看。</div>';
          return;
        }
        box.innerHTML = '';
        items.forEach(function (it) {
          var row = document.createElement('div');
          row.className = 'dl-item';
          var main = document.createElement('div');
          main.className = 'dl-item-main';
          var title = document.createElement('div');
          title.className = 'dl-item-title';
          title.textContent = it.seriesName || '未命名';
          var sub = document.createElement('div');
          sub.className = 'dl-item-sub';
          sub.textContent = '第 ' + (it.episodeNo || 1) + ' 集 · ' + (it.definition || '720p') + (it.size ? ' · ' + fmtSize(it.size) : '');
          main.appendChild(title);
          main.appendChild(sub);
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn primary small';
          btn.textContent = '播放';
          btn.addEventListener('click', function () { openViewer(it); });
          row.appendChild(main);
          row.appendChild(btn);
          box.appendChild(row);
        });
      })
      .catch(function () {
        box.innerHTML = '<div class="empty">读取下载列表失败，请确认手机和电脑仍在同一 Wi-Fi，然后点刷新重试。</div>';
      });
  }

  function openViewer(it) {
    $('panel-remote').classList.add('hidden');
    $('panel-offline').classList.add('hidden');
    $('viewer').classList.remove('hidden');
    $('viewer-title').textContent = (it.seriesName || '') + ' · 第 ' + (it.episodeNo || 1) + ' 集';
    var v = $('mobile-video');
    v.src = 'api/file?id=' + encodeURIComponent(it.id);
    try { v.play().catch(function () {}); } catch (_) {}
  }

  function stopViewer() {
    var v = $('mobile-video');
    if (!v) return;
    try { v.pause(); } catch (_) {}
    v.removeAttribute('src');
    try { v.load(); } catch (_) {}
  }

  function boot() {
    buildRateChips();
    setupProgressDrag();
    bindRemote();
    $('tab-remote').addEventListener('click', function () { showTab('remote'); });
    $('tab-offline').addEventListener('click', function () { showTab('offline'); });
    $('btn-refresh-dl').addEventListener('click', function () { loadDownloads(true); });
    $('viewer-back').addEventListener('click', function () {
      $('viewer').classList.add('hidden');
      stopViewer();
      if (st.activeTab === 'offline') $('panel-offline').classList.remove('hidden');
      else $('panel-remote').classList.remove('hidden');
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) pollState();
    });
    pollState();
    st.timer = setInterval(function () {
      if (document.hidden) return;
      pollState();
      if (st.state && st.state.hasPlayer && st.state.playing && !st.dragging) renderProgress();
    }, 1000);
    setInterval(function () {
      if (!document.hidden && !st.dragging) renderProgress();
    }, 250);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
