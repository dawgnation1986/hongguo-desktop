// @ts-nocheck
/* 自绘线性图标集（24x24，currentColor） */
(function () {
  const wrap = (inner, extra = '') =>
    `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${inner}</svg>`;

  window.ICONS = {
    home: wrap('<path d="M3.5 10.5 12 3.8l8.5 6.7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.8 20v-5.6h4.4V20"/>'),
    search: wrap('<circle cx="10.8" cy="10.8" r="6.6"/><path d="m15.8 15.8 4.7 4.7"/>'),
    user: wrap('<circle cx="12" cy="8.2" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/>'),
    logout: wrap('<path d="M10 4.5H6.2A1.7 1.7 0 0 0 4.5 6.2v11.6a1.7 1.7 0 0 0 1.7 1.7H10"/><path d="m14.5 8.2 3.8 3.8-3.8 3.8"/><path d="M18.3 12H9.2"/>'),
    rank: wrap('<path d="M5 20V11"/><path d="M12 20V4"/><path d="M19 20v-6"/><path d="M3 20h18"/>'),
    category: wrap('<rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/>'),
    history: wrap('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 2"/>'),
    download: wrap('<path d="M12 3.5v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 19.5h16"/>'),
    settings: wrap('<circle cx="12" cy="12" r="3.2"/><path d="M19.2 13.4a7.6 7.6 0 0 0 0-2.8l1.8-1.4-1.9-3.3-2.2.9a7.4 7.4 0 0 0-2.4-1.4L14.1 3h-3.8l-.4 2.4a7.4 7.4 0 0 0-2.4 1.4l-2.2-.9-1.9 3.3 1.8 1.4a7.6 7.6 0 0 0 0 2.8l-1.8 1.4 1.9 3.3 2.2-.9c.7.6 1.5 1.1 2.4 1.4l.4 2.4h3.8l.4-2.4a7.4 7.4 0 0 0 2.4-1.4l2.2.9 1.9-3.3-1.8-1.4Z"/>'),
    back: wrap('<path d="M14.5 5 7.5 12l7 7"/>'),
    play: wrap('<path d="M8 5.2v13.6c0 .7.8 1.2 1.4.8l10-6.8c.6-.4.6-1.2 0-1.6l-10-6.8c-.6-.4-1.4 0-1.4.8Z" fill="currentColor" stroke="none"/>'),
    pause: wrap('<rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/>'),
    prev: wrap('<path d="M6.5 5.5v13"/><path d="M18.5 6.2v11.6c0 .6-.7 1-1.2.7l-8.6-5.8a.8.8 0 0 1 0-1.4l8.6-5.8c.5-.3 1.2 0 1.2.7Z" fill="currentColor" stroke="none"/>'),
    next: wrap('<path d="M17.5 5.5v13"/><path d="M5.5 6.2v11.6c0 .6.7 1 1.2.7l8.6-5.8a.8.8 0 0 0 0-1.4L6.7 5.5c-.5-.3-1.2 0-1.2.7Z" fill="currentColor" stroke="none"/>'),
    'download-small': wrap('<path d="M12 4v10.5"/><path d="m8 11 4 4 4-4"/><path d="M5 19.5h14"/>'),
    volume: wrap('<path d="M4.5 9.5h3.2L12 6v12l-4.3-3.5H4.5Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.6 7.6 0 0 1 0 11"/>'),
    mute: wrap('<path d="M4.5 9.5h3.2L12 6v12l-4.3-3.5H4.5Z"/><path d="m16 9.5 5 5"/><path d="m21 9.5-5 5"/>'),
    fullscreen: wrap('<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/>'),
    exitfullscreen: wrap('<path d="M9 4v5H4"/><path d="M15 4v5h5"/><path d="M9 20v-5H4"/><path d="M15 20v-5h5"/>'),
    refresh: wrap('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4.2h-4.2"/>'),
    folder: wrap('<path d="M3.5 7.5c0-1 .8-1.8 1.8-1.8h4.1l2 2.2h7.3c1 0 1.8.8 1.8 1.8v7.8c0 1-.8 1.8-1.8 1.8H5.3c-1 0-1.8-.8-1.8-1.8Z"/>'),
    trash: wrap('<path d="M4.5 7h15"/><path d="M9.5 7V4.8h5V7"/><path d="m6.5 7 .8 12.2h9.4L17.5 7"/><path d="M10 10.5v5.5"/><path d="M14 10.5v5.5"/>'),
    check: wrap('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
    alert: wrap('<path d="M12 4 3.5 19h17Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="16.6" r=".6" fill="currentColor" stroke="none"/>'),
    lock: wrap('<rect x="5" y="10.5" width="14" height="9.5" rx="2.2"/><path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5"/>'),
    info: wrap('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r=".7" fill="currentColor" stroke="none"/>'),
    'chevron-left': wrap('<path d="m14.5 6-6 6 6 6"/>'),
    'chevron-right': wrap('<path d="m9.5 6 6 6-6 6"/>'),
    star: wrap('<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z"/>'),
    clock: wrap('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2V12l3.2 1.9"/>'),
    close: wrap('<path d="m6 6 12 12"/><path d="m18 6-12 12"/>'),
    edit: wrap('<path d="M4.5 19.5h4L19 9l-4-4L4.5 15.5Z"/><path d="m13 7 4 4"/>'),
    mini: wrap('<rect x="3.5" y="5" width="17" height="14" rx="2.4"/><rect x="11.6" y="11.4" width="6.2" height="4.4" rx="1" fill="currentColor" stroke="none"/>'),
    smartphone: wrap('<rect x="7" y="2.8" width="10" height="18.4" rx="2.2"/><path d="M10.5 18.4h3"/>'),
    external: wrap('<path d="M13.5 5H19v5.5"/><path d="M19 5 11 13"/><path d="M18 14v4.2c0 .8-.7 1.5-1.5 1.5h-10A1.5 1.5 0 0 1 5 18.2v-10c0-.8.7-1.5 1.5-1.5H11"/>'),
    spark: wrap('<path d="M12 3.5 13.8 9l5.7 1.8-5.7 1.9L12 18.5l-1.8-5.8-5.7-1.9L10.2 9Z"/><path d="M18.5 16.5v3"/><path d="M17 18h3"/>'),
    film: wrap('<rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><path d="M8 4.5v15"/><path d="M16 4.5v15"/><path d="M3.5 9.5H8"/><path d="M16 9.5h4.5"/><path d="M3.5 14.5H8"/><path d="M16 14.5h4.5"/>'),
    shorts: wrap('<rect x="6.5" y="3.5" width="11" height="17" rx="2.4"/><path d="M10.6 9.2 14.8 12l-4.2 2.8Z" fill="currentColor" stroke="none"/>'),
    discover: wrap('<circle cx="12" cy="12" r="8.5"/><path d="m15.4 8.6-2.1 4.7-4.7 2.1 2.1-4.7Z"/>'),
    heart: wrap('<path d="M12 20.2S4.6 15.7 4.6 9.8A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7.4 1.8c0 5.9-7.4 10.4-7.4 10.4Z"/>'),
    comment: wrap('<path d="M4 5.5h16v11H9.5L5.5 20v-3.5H4Z"/><path d="M8 9.5h8"/><path d="M8 12.5h5.5"/>'),
    share: wrap('<path d="M13.5 5.5 19 11l-5.5 5.5"/><path d="M19 11H9.2A4.7 4.7 0 0 0 4.5 15.7V19"/>'),
    theater: wrap('<rect x="3" y="5" width="18" height="13" rx="2.6"/><path d="M8 21h8M12 18v3"/><path d="m10.3 8.8 4.2 2.7-4.2 2.7Z" fill="currentColor" stroke="none"/>'),
    users: wrap('<circle cx="9" cy="8.2" r="3.2"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><path d="M16 5.5a3 3 0 0 1 0 5.8"/><path d="M17 14.4a4.8 4.8 0 0 1 3.5 4.6"/>'),
    link: wrap('<path d="M10 13.8a4.2 4.2 0 0 0 6 .3l2.3-2.3a4.2 4.2 0 0 0-6-6L11 7.2"/><path d="M14 10.2a4.2 4.2 0 0 0-6-.3l-2.3 2.3a4.2 4.2 0 0 0 6 6l1.3-1.3"/>'),
    send: wrap('<path d="m21 3.5-8.2 17-2.6-6.8-6.7-2.7Z"/><path d="M21 3.5 10.2 13.7"/>'),
    key: wrap('<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5"/><path d="m16 7 3 3"/><path d="m18.5 4.5 3 3"/>'),
    crown: wrap('<path d="m3.5 8 4.5 3.2L12 5l4 6.2L20.5 8l-1.7 10H5.2Z"/><path d="M6 20.5h12"/>'),
    arrowup: wrap('<path d="M12 19V5"/><path d="m6.5 10.5 5.5-5.5 5.5 5.5"/>'),
    arrowdown: wrap('<path d="M12 5v14"/><path d="m6.5 13.5 5.5 5.5 5.5-5.5"/>'),
  };

  window.iconHTML = function (name) {
    return window.ICONS[name] || '';
  };
})();