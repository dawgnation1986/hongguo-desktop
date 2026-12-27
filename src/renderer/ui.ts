// @ts-nocheck
/* 红果短剧桌面版 - 通用 UI 片段（封面代理、卡片模板；依赖 window.HGUtil 与注入的 state/icon） */
(function () {
  'use strict';
  const { esc, fmtTime } = window.HGUtil || {};
  let ctx = { state: { appInfo: {} }, icon: () => '' };

  function init(c) {
    if (!c || typeof c !== 'object') return;
    // 保留 getter（app.ts 里 state 用 getter 延迟取，init 时还未初始化）
    for (const k of Object.keys(c)) {
      const d = Object.getOwnPropertyDescriptor(c, k);
      if (d && (d.get || d.set)) Object.defineProperty(ctx, k, d);
      else ctx[k] = c[k];
    }
  }

  function imgUrl(url) {
    if (!url) return '';
    if (String(url).startsWith('data:')) return url;
    const port = ctx.state.appInfo && ctx.state.appInfo.streamPort;
    if (!port) return url;
    return `http://127.0.0.1:${port}/img?url=${encodeURIComponent(url)}`;
  }

  function coverTag(url, cls, seriesId = '') {
    if (!url) return `<div class="${cls} img-placeholder"></div>`;
    const fb = seriesId ? ` data-cover-series="${esc(seriesId)}"` : '';
    return `<img class="${cls}" src="${esc(imgUrl(url))}" alt="" loading="lazy" draggable="false"${fb} />`;
  }

  function tagsHTML(tags, limit = 4) {
    return (tags || [])
      .slice(0, limit)
      .map((t) => `<span class="chip">${esc(t)}</span>`)
      .join('');
  }

  function seriesCard(item, opts = {}) {
    const tags = (item.tags || []).slice(0, 2).map((t) => esc(t)).join(' · ');
    const resume = opts.resumeDirect && opts.resume && opts.resume.series_id ? opts.resume : null;
    const action = opts.resumeDirect ? 'favorite-resume' : 'open-detail';
    let resumeHTML = '';
    if (resume) {
      const epNo = Math.max(1, Math.floor(Number(resume.item_index) || 1));
      const pos = Math.max(0, Number(resume.progress) || 0);
      const dur = Math.max(0, Number(resume.duration) || 0);
      const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
      resumeHTML = `<div class="card-resume">
        <div class="card-resume-row"><b>第 ${epNo} 集</b><span>看到 ${fmtTime(pos)}</span></div>
        ${dur > 0 ? `<div class="card-resume-bar"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
      </div>`;
    }
    const favAttrs = opts.favTools
      ? ` data-fav-key="1" data-fav-hay="${esc(opts.favHay || '')}"`
      : '';
    return `<div class="card${resume ? ' resume-card' : ''}" data-action="${action}" data-series-id="${esc(item.series_id)}" title="${esc(resume ? `继续第 ${Math.max(1, Math.floor(Number(resume.item_index) || 1))} 集 ${item.name}` : item.name)}"${favAttrs}>
      <div class="card-cover">
        ${coverTag(item.cover, 'card-img', item.series_id)}
        <div class="card-shade"></div>
        <div class="card-play"><span>${ctx.icon('play')}</span></div>
        ${item.right_text ? `<span class="card-badge">${esc(item.right_text)}</span>` : ''}
        ${opts.removeFav ? `<button class="fav-remove" data-action="fav-remove" data-series-id="${esc(item.series_id)}" title="移出片单">${ctx.icon('close')}</button>` : ''}
        ${opts.removeLike ? `<button class="fav-remove" data-action="like-remove" data-series-id="${esc(item.series_id)}" title="取消点赞">${ctx.icon('close')}</button>` : ''}
        ${resumeHTML}
      </div>
      <div class="card-title">${esc(item.name)}</div>
      <div class="card-sub">${tags || '短剧'}${resume ? ` · ${resume.resume_source === 'account' ? '账号进度' : '本机进度'}` : ''}</div>
      ${item.note ? `<div class="card-note" title="${esc(item.note)}">${esc(item.note)}</div>` : ''}
      ${opts.favTools ? `<div class="card-fav-tools">
        <button class="card-tool" type="button" data-action="fav-folder-pick" data-series-id="${esc(item.series_id)}" title="设置分组">${ctx.icon('folder')}<span>${esc(item.folder || '未分组')}</span></button>
        <button class="card-tool" type="button" data-action="fav-note-edit" data-series-id="${esc(item.series_id)}" title="编辑备注">${ctx.icon('edit')}<span>${item.note ? '改备注' : '备注'}</span></button>
      </div>` : ''}
    </div>`;
  }

  window.HGUI = { init, imgUrl, coverTag, tagsHTML, seriesCard };
})();
