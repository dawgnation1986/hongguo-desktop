<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
$siteUrl = rtrim(cfg('site_url'), '/');
$roomCode = preg_replace('/\D/', '', (string)($_GET['room'] ?? ($_GET['code'] ?? '')));
$invite = preg_replace('/[^a-f0-9]/i', '', (string)($_GET['invite'] ?? ''));
$roomTitle = '多人影院';
try {
    $pdo = db();
    if (!table_exists($pdo, 'watch_rooms')) {
        // 首次访问时表还没建，页面 JS 的 info 接口会自动建表
    } else if ($invite !== '') {
        $st = $pdo->prepare("SELECT title,series_name FROM watch_rooms WHERE invite_token=? AND status<>'closed' AND expires_at>NOW(3) LIMIT 1");
        $st->execute([$invite]);
        $r = $st->fetch();
        if ($r) $roomTitle = $r['title'] . ' · 多人影院';
    } else if (strlen($roomCode) === 4) {
        $st = $pdo->prepare("SELECT title,series_name FROM watch_rooms WHERE code=? AND status<>'closed' AND expires_at>NOW(3) ORDER BY id DESC LIMIT 1");
        $st->execute([$roomCode]);
        $r = $st->fetch();
        if ($r) $roomTitle = $r['title'] . ' · 多人影院';
    }
} catch (Throwable $e) {}
?>

<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<title><?= h($roomTitle) ?> - 红果短剧</title>
<meta name="description" content="红果短剧多人影院：打开邀请链接或输入 4 位房间码加入放映厅，和房主同步看剧、实时聊天。"/>
<link rel="icon" href="/assets/logo.svg" type="image/svg+xml"/>
<style>
@font-face{font-family:'Material Symbols Rounded';src:url('data:font/woff2;base64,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') format('woff2');font-weight:100 700;font-style:normal;font-display:block}
.msi{font-family:'Material Symbols Rounded';font-weight:normal;font-style:normal;font-size:20px;line-height:1;letter-spacing:normal;text-transform:none;display:inline-block;white-space:nowrap;word-wrap:normal;direction:ltr;-webkit-font-smoothing:antialiased;user-select:none;font-variation-settings:'FILL' 0,'wght' 400,'GRAD' 0,'opsz' 24}
.msi-fill{font-variation-settings:'FILL' 1,'wght' 500,'GRAD' 0,'opsz' 24}
:root{
  --bg:#0b0b0d;--bg-2:#111114;--panel:#17171b;--panel-2:#1e1e24;--line:rgba(255,255,255,.08);--line-strong:rgba(255,255,255,.16);
  --text:#f4f4f6;--text-2:#a9a9b3;--text-3:#71717a;--orange:#fa7705;--orange-2:#ff9233;--red:#ff2f4f;
  --grad:linear-gradient(135deg,#ff9a2e 0%,#fa7705 48%,#ff4b2b 100%);--green:#63c79a;--amber:#e5b567;--radius:12px;
  --sans:"PingFang SC","Microsoft YaHei UI","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{background:var(--bg);color:var(--text);font-family:var(--sans);-webkit-font-smoothing:antialiased;line-height:1.6}
a{color:inherit;text-decoration:none}
button,input,select{font-family:inherit;font-size:inherit}
img{display:block}
.hidden{display:none!important}
::selection{background:rgba(250,119,5,.4)}
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-thumb{background:#2c2c33;border-radius:99px}
::-webkit-scrollbar-track{background:transparent}

/* 顶栏：与主站一致 */
.topbar{position:sticky;top:0;z-index:40;height:68px;background:rgba(11,11,13,.92);backdrop-filter:blur(16px);border-bottom:1px solid var(--line)}
.topbar-in{max-width:1360px;height:68px;margin:0 auto;padding:0 28px;display:flex;align-items:center;gap:28px}
.brand{display:flex;align-items:center;gap:9px;font-size:21px;font-weight:800;letter-spacing:.4px;white-space:nowrap}
.brand img{width:32px;height:32px}
.nav{display:flex;align-items:center;gap:26px;font-size:15px;color:#d6d6dc}
.nav a{position:relative;padding:8px 0;white-space:nowrap;transition:color .15s}
.nav a:hover,.nav a.active{color:#fff}
.nav a.active::after{content:"";position:absolute;left:50%;bottom:-2px;width:16px;height:3px;margin-left:-8px;border-radius:99px;background:var(--grad)}
.top-actions{margin-left:auto;display:flex;align-items:center;gap:14px;flex-shrink:0}
.top-link{font-size:14px;color:var(--text-2)}
.top-link:hover{color:#fff}
.btn-download{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 18px;border-radius:99px;background:var(--grad);color:#fff;font-size:13px;font-weight:700;box-shadow:0 6px 18px rgba(250,119,5,.24);white-space:nowrap}
.btn-download:hover{filter:brightness(1.06)}
.btn-download .msi{font-size:17px}

.shell{max-width:1180px;margin:0 auto;padding:28px 22px 64px}
.center-card{max-width:560px;margin:72px auto;padding:38px 32px;text-align:center;background:var(--panel);border:1px solid var(--line);border-radius:14px}
.center-card h2{margin:14px 0 8px;font-size:21px;font-weight:800;letter-spacing:0}
.center-card p{margin:0 0 22px;color:var(--text-2);font-size:13.5px;line-height:1.8}
.spinner{display:inline-block;width:16px;height:16px;border:2px solid rgba(255,255,255,.16);border-top-color:var(--orange);border-radius:50%;animation:spin .8s linear infinite;vertical-align:-3px;margin-right:8px}
@keyframes spin{to{transform:rotate(360deg)}}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;box-shadow:none}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:42px;padding:0 16px;border-radius:10px;border:1px solid var(--line-strong);background:var(--panel-2);color:var(--text);font-size:13.5px;font-weight:600;cursor:pointer;transition:filter .15s,background .15s,border-color .15s;white-space:nowrap}
.btn:hover{background:#26262e;border-color:rgba(255,255,255,.24)}
.btn:disabled{opacity:.5;cursor:default}
.btn .msi{font-size:18px}
.btn.accent{background:var(--grad);border-color:transparent;color:#fff;font-weight:700;box-shadow:0 8px 22px rgba(250,119,5,.24)}
.btn.accent:hover{background:var(--grad);filter:brightness(1.07)}
.btn.small{height:34px;padding:0 13px;font-size:12.5px;border-radius:99px}
.input,.select{width:100%;height:42px;padding:0 13px;border-radius:10px;border:1px solid var(--line-strong);background:var(--bg-2);color:var(--text);font-size:13.5px;outline:none;transition:border-color .15s,box-shadow .15s}
.input::placeholder{color:#5f5f68}
.input:focus,.select:focus{border-color:var(--orange);box-shadow:0 0 0 3px rgba(250,119,5,.14)}
.select{appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--text-3) 50%),linear-gradient(135deg,var(--text-3) 50%,transparent 50%);background-position:calc(100% - 17px) 18px,calc(100% - 12px) 18px;background-size:5px 5px,5px 5px;background-repeat:no-repeat;padding-right:34px}
.error{margin:8px 0 0;min-height:18px;color:#ff8a80;font-size:12.5px;line-height:1.5}
.muted{color:var(--text-2)}

/* 落地页 */
.landing-grid{display:grid;grid-template-columns:minmax(0,1fr) 420px;gap:32px;align-items:start;padding-top:8px}
.landing-grid.preview-mode{grid-template-columns:minmax(0,1fr) 420px}
.landing-left{min-width:0}
.intro h1{margin:0 0 10px;font-size:32px;line-height:1.3;font-weight:800;letter-spacing:0}
.intro .lead{margin:0 0 22px;font-size:14px;line-height:1.85;color:var(--text-2);max-width:34em}
.feature-list{display:flex;flex-direction:column;gap:10px}
.feature{display:flex;align-items:flex-start;gap:12px;padding:15px 16px;background:var(--panel);border:1px solid var(--line);border-radius:12px}
.feature .msi{width:36px;height:36px;flex-shrink:0;display:grid;place-items:center;border-radius:10px;background:rgba(250,119,5,.12);color:#ffb066;font-size:20px}
.feature b{display:block;font-size:14px;font-weight:700;color:var(--text)}
.feature span{display:block;margin-top:2px;font-size:12.5px;color:var(--text-3);line-height:1.65}
.form-card{padding:24px}
.card-head{margin-bottom:18px}
.card-head h2{margin:0 0 6px;font-size:20px;font-weight:800;letter-spacing:0}
.card-head p{margin:0;font-size:12.5px;color:var(--text-3);line-height:1.7}
.field-block{margin-bottom:4px}
.field-block>label{display:block;margin-bottom:7px;font-size:12px;font-weight:600;color:var(--text-2)}
.input-row{display:flex;gap:8px;align-items:stretch}
.input-row .input{flex:1;min-width:0}
.input-row .btn{flex-shrink:0}
.code-input{letter-spacing:7px;font-size:17px!important;font-weight:800;font-variant-numeric:tabular-nums;padding-left:15px;font-family:"DIN Alternate","Bahnschrift","Segoe UI",sans-serif}
.field-hint{display:block;margin-top:6px;font-size:11.5px;color:var(--text-3);line-height:1.6}
.or-sep{display:flex;align-items:center;gap:12px;margin:18px 0 14px;font-size:11.5px;color:var(--text-3)}
.or-sep::before,.or-sep::after{content:"";flex:1;height:1px;background:var(--line)}
.desktop-link{display:flex;align-items:center;gap:7px;margin-top:17px;padding-top:15px;border-top:1px solid var(--line);font-size:12px;color:var(--text-3);line-height:1.6}
.desktop-link .msi{color:var(--orange);font-size:17px;flex-shrink:0}
.desktop-link:hover{color:var(--text-2)}
.preview-card{padding:22px;display:flex;gap:20px;align-items:flex-start}
.preview-cover-wrap{flex-shrink:0}
.preview-cover{width:116px;height:156px;border-radius:8px;object-fit:cover;background:var(--panel-2);border:1px solid var(--line)}
.preview-main{flex:1;min-width:0}
.preview-kicker{font-size:12px;font-weight:700;color:#ffb066;margin-bottom:5px}
.preview-title{font-size:23px;font-weight:800;line-height:1.35;margin-bottom:6px;word-break:break-word}
.preview-sub{font-size:12.5px;color:var(--text-2);line-height:1.75}
.preview-meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.chip{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:99px;background:rgba(255,255,255,.05);border:1px solid var(--line);font-size:11.5px;color:var(--text-2);line-height:1.5}
.chip.warm{color:#ffb066;border-color:rgba(250,119,5,.3);background:rgba(250,119,5,.12)}
.preview-roster{margin-top:14px;padding:10px 12px;border-radius:10px;border:1px solid rgba(250,119,5,.22);background:rgba(250,119,5,.06);font-size:12px;color:var(--text-2);line-height:1.7}
.preview-roster b{color:var(--text)}
.join-fields{display:grid;grid-template-columns:1fr;gap:12px}
.join-fields .field{display:flex;flex-direction:column;gap:7px}
.join-fields .field.full{grid-column:1/-1}
.join-fields label{font-size:12px;font-weight:600;color:var(--text-2)}
.join-action{display:flex;flex-direction:column;gap:9px;margin-top:14px}
.join-action .btn{width:100%;height:44px}
.join-hint{margin:14px 0 0;padding-top:13px;border-top:1px solid var(--line);font-size:11.5px;color:var(--text-3);line-height:1.75}

/* 放映厅 */
.room-head{display:flex;align-items:center;gap:16px;padding:16px 18px;margin-bottom:14px}
.room-cover{width:64px;height:86px;border-radius:8px;object-fit:cover;background:var(--panel-2);border:1px solid var(--line);flex-shrink:0}
.room-head-main{flex:1;min-width:0}
.room-kicker{font-size:11.5px;color:var(--text-3);margin-bottom:2px}
.room-head h1{margin:0 0 7px;font-size:23px;font-weight:800;letter-spacing:0;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.room-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;font-size:12px;color:var(--text-3)}
.room-meta>span:not(.status-chip){position:relative}
.room-meta>span:not(.status-chip):not(:empty)::before{content:"";display:inline-block;width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.55;vertical-align:middle;margin-right:8px}
#room-series-pill:empty,#room-count-pill:empty{display:none}
.status-chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:99px;font-size:11.5px;border:1px solid rgba(255,255,255,.12);color:var(--text-2);background:rgba(255,255,255,.04);font-weight:600}
.status-chip::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--text-3)}
.status-chip.live{color:#6fd4a5;border-color:rgba(111,212,165,.3);background:rgba(111,212,165,.1)}
.status-chip.live::before{background:#6fd4a5}
.status-chip.wait{color:#ffb066;border-color:rgba(250,119,5,.3);background:rgba(250,119,5,.12)}
.status-chip.wait::before{background:var(--orange)}
.status-chip.warn{color:#e8bc6d;border-color:rgba(232,188,109,.32);background:rgba(232,188,109,.08)}
.status-chip.warn::before{background:var(--amber)}
.status-chip.end{color:#ff8a80;border-color:rgba(255,138,128,.3);background:rgba(255,138,128,.08)}
.status-chip.end::before{background:#ff8a80}
.room-head-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.code-ticket{display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 12px;border-radius:99px;border:1px solid var(--line-strong);background:var(--bg-2);color:var(--text-3);font-size:11.5px;cursor:pointer;transition:border-color .15s}
.code-ticket b{font-family:"DIN Alternate","Bahnschrift","Segoe UI",sans-serif;font-size:15px;font-weight:800;letter-spacing:2px;color:#fff;font-variant-numeric:tabular-nums}
.code-ticket:hover{border-color:rgba(250,119,5,.55)}
.room-grid{display:grid;grid-template-columns:minmax(0,1fr) 356px;gap:16px;align-items:start}
.stage-col{min-width:0;display:flex;flex-direction:column;gap:12px}
.video-shell{position:relative;background:#000;border:1px solid var(--line);border-radius:12px;overflow:hidden;aspect-ratio:16/9;box-shadow:0 20px 50px rgba(0,0,0,.38)}
.video-shell video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;display:none}
.video-shell.live video{display:block}
.video-shell:fullscreen{width:100vw;height:100vh;border:0;border-radius:0;aspect-ratio:auto;background:#000}
.video-shell:fullscreen video{object-fit:contain}
.stage-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:28px;gap:9px;background:#0d0d10;transition:opacity .25s ease}
.video-shell.live:not(.user-started) .stage-overlay{background:rgba(9,9,12,.62)}
.stage-buffering{position:absolute;left:14px;top:14px;z-index:6;padding:6px 12px;border-radius:99px;background:rgba(12,12,15,.78);border:1px solid rgba(255,255,255,.12);color:#f4f4f6;font-size:12px;font-weight:600;backdrop-filter:blur(10px)}
.video-shell.live.user-started .stage-overlay{opacity:0;pointer-events:none}
.ov-badge{width:54px;height:54px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:1px solid rgba(250,119,5,.3);background:rgba(250,119,5,.12);color:#ffb066;margin-bottom:4px}
.ov-badge .msi{font-size:26px}
.ov-title{font-size:19px;font-weight:800;letter-spacing:0;color:#f4f4f6}
.ov-sub{font-size:12.5px;color:var(--text-2);line-height:1.75;max-width:32em}
.ov-actions{display:flex;gap:9px;margin-top:8px}
.stage-tools{position:absolute;right:14px;bottom:14px;z-index:5;display:none;align-items:center;gap:5px;padding:6px;border-radius:12px;background:rgba(12,12,15,.78);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(10px)}
.video-shell.live.user-started .stage-tools{display:flex}
.stage-tools button{display:inline-flex;align-items:center;gap:5px;height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:#f4f4f6;font-size:12px;font-weight:600;cursor:pointer}
.stage-tools button:hover{background:rgba(255,255,255,.12)}
.stage-tools .msi{font-size:18px}
.video-shell:fullscreen .stage-tools{right:24px;bottom:24px}
.under-stage{display:flex;align-items:center;gap:13px;padding:13px 15px}
.np-cover{width:38px;height:52px;border-radius:6px;object-fit:cover;background:var(--panel-2);flex-shrink:0;border:1px solid var(--line)}
.np-main{min-width:0;flex-shrink:0;max-width:44%}
.np-label{font-size:10.5px;letter-spacing:1px;color:#ffb066;font-weight:700;margin-bottom:2px}
.np-main b{display:block;font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.np-main span{display:block;font-size:11.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.np-tip{margin-left:auto;padding-left:15px;border-left:1px solid var(--line);font-size:11.5px;color:var(--text-3);line-height:1.7;max-width:25em}
.side-col{display:flex;flex-direction:column;height:min(610px,calc(100vh - 186px));min-height:470px;overflow:hidden;position:sticky;top:84px}
.side-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:15px 16px 12px;border-bottom:1px solid var(--line);flex-shrink:0}
.side-head b{display:block;font-size:15px;font-weight:800;letter-spacing:0}
.side-head span#chat-count{display:block;margin-top:2px;font-size:11px;color:var(--text-3)}
.role-chip{font-size:11.5px;padding:3px 10px;border-radius:99px;border:1px solid rgba(250,119,5,.3);background:rgba(250,119,5,.12);color:#ffb066;white-space:nowrap}
.role-chip.guest{border-color:var(--line);background:rgba(255,255,255,.04);color:var(--text-2)}
.chat-list{flex:1;min-height:0;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:11px}
.chat-empty{margin:auto;text-align:center;color:var(--text-3);font-size:12.5px;line-height:1.9;padding:16px}
.msg{display:flex;flex-direction:column;gap:4px;max-width:90%}
.msg.own{align-self:flex-end;align-items:flex-end}
.msg-meta{display:flex;gap:6px;align-items:center;padding:0 2px;font-size:11px;color:var(--text-3)}
.msg-meta b{font-weight:600;color:var(--text-2)}
.msg-bubble{padding:7px 11px;border-radius:4px 11px 11px 11px;background:var(--panel-2);border:1px solid var(--line);font-size:13px;line-height:1.6;word-break:break-word;white-space:pre-wrap}
.msg.own .msg-bubble{background:rgba(250,119,5,.16);border-color:rgba(250,119,5,.27);border-radius:11px 4px 11px 11px;color:#fff}
.msg-system{align-self:center;text-align:center;font-size:11px;color:var(--text-3);padding:2px 8px}
.chat-form{display:flex;gap:7px;padding:11px 13px;border-top:1px solid var(--line);flex-shrink:0}
.chat-form .input{height:38px;font-size:13px;border-radius:10px}
.chat-form .btn{height:38px;padding:0 14px;font-size:12.5px;border-radius:10px}
.members-panel{border-top:1px solid var(--line);padding:11px 14px 13px;flex-shrink:0;max-height:140px;overflow-y:auto}
.members-title{display:flex;justify-content:space-between;margin-bottom:8px;font-size:11.5px;color:var(--text-3)}
.members-list{display:flex;flex-wrap:wrap;gap:6px}
.member-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:99px;background:rgba(255,255,255,.04);border:1px solid var(--line);font-size:11.5px;color:var(--text-2)}
.member-chip i{display:block;width:6px;height:6px;border-radius:50%;background:var(--green)}
.member-chip.offline i{background:var(--text-3)}
.member-chip.host{border-color:rgba(250,119,5,.28);color:#ffb066;background:rgba(250,119,5,.1)}
.member-chip.me{border-color:rgba(255,255,255,.2);color:var(--text)}
.member-chip small{font-size:10px;color:var(--text-3)}

.ended-ico{width:56px;height:56px;margin:0 auto;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(250,119,5,.12);border:1px solid rgba(250,119,5,.26);color:#ffb066}
.ended-ico .msi{font-size:26px}
.ended-actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
#watch-toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);z-index:99;max-width:86vw;padding:10px 16px;border-radius:10px;background:var(--panel-2);border:1px solid var(--line-strong);color:var(--text);font-size:12.5px;box-shadow:0 14px 36px rgba(0,0,0,.48);text-align:center}
@media(max-width:1040px){
  .nav{display:none}
  .room-grid{grid-template-columns:minmax(0,1fr) 320px}
}
@media(max-width:980px){
  .landing-grid,.landing-grid.preview-mode{grid-template-columns:1fr;gap:24px}
  .room-grid{grid-template-columns:1fr}
  .side-col{height:auto;min-height:420px;max-height:72vh;position:static}
  .np-tip{display:none}
  .np-main{max-width:none}
  .room-head{flex-wrap:wrap}
  .room-head-actions{width:100%;justify-content:space-between}
}
@media(max-width:620px){
  .topbar-in{padding:0 14px;gap:12px}
  .brand{font-size:18px}
  .top-link{display:none}
  .btn-download{padding:0 13px;height:34px;font-size:12.5px}
  .shell{padding:18px 14px 44px}
  .form-card,.preview-card{padding:19px}
  .preview-card{flex-direction:column}
  .preview-cover{width:92px;height:124px}
  .input-row{flex-wrap:wrap}
  .input-row .input{flex:1 1 100%}
  .input-row .btn{width:100%}
  .room-head h1{font-size:20px}
  .ov-title{font-size:17px}
  .stage-overlay{padding:18px}
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-in">
    <a class="brand" href="/"><img src="/assets/logo.svg" alt=""/><span>红果短剧</span></a>
    <nav class="nav">
      <a href="/">首页</a>
      <a href="/?tab=category">分类</a>
      <a href="/?tab=rank">榜单</a>
      <a class="active" href="/watch.php">多人影院</a>
    </nav>
    <div class="top-actions">
      <a class="top-link" href="/">返回官网</a>
      <a class="btn-download" href="/api.php?action=package_latest" download><span class="msi msi-fill" aria-hidden="true">download</span>下载App</a>
    </div>
  </div>
</header>
<main class="shell">
  <section id="loading-view" class="center-card hidden">
    <div><span class="spinner"></span><span class="muted">正在连接放映厅…</span></div>
  </section>

  <section id="landing-view" class="landing hidden">
    <div class="landing-grid" id="landing-grid">
      <div class="landing-left">
        <div id="landing-intro" class="intro">
          <h1>多人影院</h1>
          <p class="lead">和好友在同一个放映厅看短剧。房主在桌面客户端创建房间，其他人打开邀请链接或输入 4 位房间码即可加入。</p>
          <div class="feature-list">
            <div class="feature"><span class="msi" aria-hidden="true">link</span><div><b>邀请链接，点开即加入</b><span>链接自带房间码与邀请信息，不需要再手动输入。</span></div></div>
            <div class="feature"><span class="msi" aria-hidden="true">chat_bubble</span><div><b>边看边聊</b><span>房主、桌面端成员和网页观众在同一个聊天室里。</span></div></div>
            <div class="feature"><span class="msi" aria-hidden="true">cast</span><div><b>浏览器直接观看</b><span>免安装，浏览器本地加载片源，只同步房主的播放操作。</span></div></div>
          </div>
        </div>
        <div id="room-preview" class="panel preview-card hidden"></div>
      </div>
      <div class="landing-right">
        <div id="join-form" class="panel form-card join-card hidden">
          <div class="card-head">
            <h2>加入放映厅</h2>
            <p id="join-lead">填写昵称后即可进入放映厅，和房间里的朋友一起观看、聊天。</p>
          </div>
          <div class="join-fields">
            <div class="field full hidden" id="join-password-field">
              <label for="join-password">房间密码</label>
              <input class="input" id="join-password" type="password" maxlength="24" placeholder="请输入房主设置的房间密码" autocomplete="off"/>
            </div>
            <div class="field full" id="join-name-field">
              <label for="join-name" id="join-name-label">你的昵称</label>
              <input class="input" id="join-name" maxlength="20" placeholder="输入昵称，朋友会在成员和聊天里看到" autocomplete="off"/>
            </div>
          </div>
          <p class="error" id="join-error"></p>
          <div class="join-action">
            <button class="btn accent" id="join-btn" type="button"><span class="msi" aria-hidden="true">login</span>加入放映厅</button>
            <a class="btn" id="deep-link-btn" href="#"><span class="msi" aria-hidden="true">desktop_windows</span>用桌面客户端加入</a>
          </div>
          <p class="join-hint">网页版在你的浏览器本地加载片源，只同步房主的播放、暂停、进度、倍速和选集，建议使用电脑 Chrome 或 Edge。网络较慢时可在网址后加 &quality=480p 或 &quality=360p；也可以打开桌面客户端，在「多人影院」输入房间码加入。</p>
        </div>

        <div id="landing-code-box" class="panel form-card">
          <div class="card-head">
            <h2>加入放映厅</h2>
            <p>粘贴朋友发来的邀请链接，或输入 4 位房间码。</p>
          </div>
          <div class="field-block">
            <label for="invite-input">邀请链接</label>
            <div class="input-row">
              <input class="input" id="invite-input" placeholder="粘贴邀请链接" autocomplete="off"/>
              <button class="btn accent" id="invite-go" type="button"><span class="msi" aria-hidden="true">arrow_forward</span>打开链接</button>
            </div>
            <span class="field-hint">链接自带房间码与邀请信息，粘贴后会自动识别。</span>
          </div>
          <div class="or-sep"><span>或输入房间码</span></div>
          <div class="field-block">
            <label for="code-input">4 位房间码</label>
            <div class="input-row">
              <input class="input code-input" id="code-input" inputmode="numeric" maxlength="4" placeholder="0000" autocomplete="off"/>
              <button class="btn" id="code-go" type="button">查询房间</button>
            </div>
          </div>
          <p class="error" id="landing-error"></p>
          <a class="desktop-link" href="/api.php?action=package_latest" download><span class="msi" aria-hidden="true">desktop_windows</span>想用桌面客户端跟随房主同步播放？下载 Windows 客户端，在「多人影院」粘贴邀请链接即可。</a>
        </div>
      </div>
    </div>
  </section>

  <section id="room-view" class="hidden">
    <div class="room-head panel">
      <img class="room-cover" id="room-cover" alt=""/>
      <div class="room-head-main">
        <div class="room-kicker" id="room-kicker">放映厅</div>
        <h1 id="room-title"></h1>
        <div class="room-meta">
          <span class="status-chip" id="room-status-pill">等待开始</span>
          <span id="room-series-pill"></span>
          <span id="room-count-pill"></span>
        </div>
      </div>
      <div class="room-head-actions">
        <button class="code-ticket" id="code-copy-btn" type="button" title="复制房间码"><span>房间码</span><b id="room-code-text">0000</b></button>
        <button class="btn small" id="room-leave-btn" type="button">离开放映厅</button>
      </div>
    </div>
    <div class="room-grid">
      <div class="stage-col">
        <div class="video-shell" id="video-shell">
          <video id="remote-video" playsinline preload="auto"></video>
          <div class="stage-buffering hidden" id="stage-buffering"></div>
          <div class="stage-overlay" id="stage-overlay">
            <div class="ov-badge"><span class="msi" aria-hidden="true">movie</span></div>
            <div class="ov-title" id="ov-title">等待房主开始放映…</div>
            <div class="ov-sub" id="ov-sub">房主开始播放后，这里会自动加载当前分集，可以边看边在右侧聊天。</div>
            <div class="ov-actions">
              <button class="btn accent hidden" id="view-btn" type="button"><span class="msi msi-fill" aria-hidden="true">play_arrow</span>点击观看并开启声音</button>
              <button class="btn accent hidden" id="unmute-btn" type="button"><span class="msi msi-fill" aria-hidden="true">volume_up</span>开启声音</button>
            </div>
          </div>
          <div class="stage-tools" id="stage-tools">
            <button id="web-play-btn" type="button" title="暂停/继续"><span class="msi msi-fill" aria-hidden="true">pause</span><span id="web-play-label">暂停</span></button>
            <button id="web-mute-btn" type="button" title="静音/开启声音"><span class="msi msi-fill" aria-hidden="true">volume_up</span><span id="web-mute-label">静音</span></button>
            <button id="web-fs-btn" type="button" title="全屏"><span class="msi" aria-hidden="true">fullscreen</span><span id="web-fs-label">全屏</span></button>
          </div>
        </div>
        <div class="under-stage panel">
          <img id="stage-cover" class="np-cover" alt=""/>
          <div class="np-main">
            <div class="np-label" id="stage-label">正在放映</div>
            <b id="stage-title"></b>
            <span id="stage-sub"></span>
          </div>
          <div class="np-tip">网页端在本地播放片源，只跟随房主的操作同步播放、暂停、进度、倍速和选集。静音和全屏只作用于你的浏览器，播放进度以房主为准。</div>
        </div>
      </div>
      <aside class="side-col panel">
        <div class="side-head"><div><b>放映厅聊天</b><span id="chat-count"></span></div><span class="role-chip guest" id="role-chip">观众</span></div>
        <div class="chat-list" id="chat-list"></div>
        <form class="chat-form" id="chat-form" autocomplete="off">
          <input class="input" id="chat-input" maxlength="300" placeholder="说点什么…" aria-label="聊天内容"/>
          <button class="btn accent" id="chat-send-btn" type="submit">发送</button>
        </form>
        <div class="members-panel">
          <div class="members-title"><span>房间成员</span><span id="members-count"></span></div>
          <div class="members-list" id="members-list"></div>
        </div>
      </aside>
    </div>
  </section>

  <section id="ended-view" class="center-card panel hidden">
    <div class="ended-ico"><span class="msi" aria-hidden="true">door_front</span></div>
    <h2 id="ended-title">放映厅已结束</h2>
    <p id="ended-sub">房主已关闭放映厅，或房间已过期。</p>
    <div class="ended-actions">
      <button class="btn accent" id="ended-back-btn" type="button">重新输入房间码</button>
      <button class="btn" type="button" onclick="location.href='/'">回到首页</button>
    </div>
  </section>
</main>
<div id="watch-toast" style="display:none"></div>
<script src="assets/watch-web-player.js?v=20261227a"></script>
<script>

(function () {
  'use strict';
  var API = 'api.php?action=watch_';
  var S = {
    invite: '', code: '', lookupInvite: '', info: null, session: null, room: null, members: [], messages: [], lastMsgId: 0,
    pollTimer: null, pollBusy: false, ended: false, sending: false, lookupBusy: false, joining: false,
    player: null, playerReady: false, playerItemId: '', playerRoomId: 0, playerLoadingItemId: '', playerLoading: false,
    loadSeq: 0, loadRetry: 0, prepareRetry: 0, retryTimer: null, buffering: false, loadingText: '',
    requireH264: false, requireH264Item: '', hevcSupport: null,
    streamError: '', userStarted: false, lastSeq: 0, lastPlaying: null, seekGuardUntil: 0,
    definition: '480p', roomServerTimeMs: 0, roomClockOffset: 0, lastHostPosMs: null, lastHostServerMs: 0, lastHostPlaying: null, lastHostRate: 1
  };
  var $ = function (id) { return document.getElementById(id); };
  function show(id) { ['loading-view', 'landing-view', 'room-view', 'ended-view'].forEach(function (x) { $(x).classList.toggle('hidden', x !== id); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function safeUrl(u) { u = String(u || ''); return /^https?:\/\//i.test(u) ? u : ''; }
  function fmtTime(str) {
    if (!str) return '';
    var m = String(str).match(/(\d{2}):(\d{2})/);
    if (m && /^\d{4}-\d{2}-\d{2} /.test(String(str))) return m[1] + ':' + m[2];
    return '';
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { try { return sessionStorage.getItem(k); } catch (e2) { return null; } } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return; } catch (e) {} try { sessionStorage.setItem(k, v); } catch (e2) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} try { sessionStorage.removeItem(k); } catch (e2) {} }
  function deviceId() {
    var k = 'hg_watch_device_id', v = lsGet(k);
    if (!v || !/^[a-f0-9]{16,40}$/i.test(v)) {
      var arr = new Uint8Array(16);
      if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr);
      else for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
      v = Array.prototype.map.call(arr, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      lsSet(k, v);
    }
    return v;
  }
  function api(action, body, opts) {
    opts = opts || {};
    return fetch(API + action, {
      method: opts.method || 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: (opts.method === 'GET') ? undefined : JSON.stringify(body || {}),
      cache: 'no-store'
    }).then(function (r) {
      return r.text().then(function (t) {
        var d = null;
        try { d = JSON.parse(t); } catch (e) {}
        if (!r.ok || !d || d.ok === false) {
          var err = new Error((d && d.error) || ('请求失败 HTTP ' + r.status));
          err.code = (d && d.code) || ('HTTP_' + r.status);
          err.status = r.status;
          err.retryMs = Number(d && d.retry_ms) || 0;
          throw err;
        }
        return d;
      });
    });
  }
  function parseInviteText(text) {
    var s = String(text || '').trim();
    if (!s) return { code: '', invite: '' };
    var invite = (s.match(/invite=([a-f0-9]{16,40})/i) || [])[1] || '';
    var code = (s.match(/[?&](?:room|code)=(\d{4})/i) || [])[1] || '';
    if (!code && /^\d{4}$/.test(s)) code = s;
    if (s.length >= 16 && /^[a-f0-9]+$/i.test(s) && !code) invite = s;
    return { code: code || '', invite: invite || '' };
  }
  function sessionKey() { return 'hg_watch_session_' + (S.code || S.invite || 'room'); }
  function saveSession() {
    if (!S.session || !S.code) return;
    lsSet(sessionKey(), JSON.stringify(Object.assign({ code: S.code, invite: S.invite || S.lookupInvite || '' }, S.session)));
  }
  function clearSession() { lsDel(sessionKey()); }
  function setLandingError(msg) { $('landing-error').textContent = msg || ''; }
  function setJoinError(msg) { $('join-error').textContent = msg || ''; }

  function showLanding() {
    S.ended = false;
    $('landing-grid').classList.remove('preview-mode');
    $('landing-intro').classList.remove('hidden');
    $('landing-code-box').classList.remove('hidden');
    $('room-preview').classList.add('hidden');
    $('join-form').classList.add('hidden');
    show('landing-view');
  }
  function showEnded(title, sub) {
    S.ended = true;
    stopPolling();
    resetPlayer();
    show('ended-view');
    $('ended-title').textContent = title || '放映厅已结束';
    $('ended-sub').textContent = sub || '房主已关闭放映厅，或房间已过期。';
  }
  function resetPlayer() {
    if (S.retryTimer) { clearTimeout(S.retryTimer); S.retryTimer = null; }
    if (S.player) {
      try { S.player.destroy(); } catch (e) {}
      S.player = null;
    }
    S.playerReady = false; S.playerItemId = ''; S.playerRoomId = 0; S.playerLoadingItemId = ''; S.playerLoading = false;
    S.loadSeq = (S.loadSeq || 0) + 1; S.loadRetry = 0; S.buffering = false; S.loadingText = ''; S.streamError = ''; S.lastHostPosMs = null; S.lastHostServerMs = 0; S.lastHostPlaying = null; S.lastHostRate = 1;
    S.lastSeq = 0; S.lastPlaying = null; S.seekGuardUntil = 0;
    var shell = $('video-shell');
    shell.classList.remove('live', 'user-started');
    var v = $('remote-video');
    try { v.pause(); v.removeAttribute('src'); v.srcObject = null; v.load(); } catch (e) {}
    $('view-btn').classList.add('hidden');
    $('unmute-btn').classList.add('hidden');
    var sb = $('stage-buffering'); if (sb) sb.classList.add('hidden');
  }
  function resetClient() {
    stopPolling();
    resetPlayer();
    S.session = null; S.room = null; S.members = []; S.messages = []; S.lastMsgId = 0;
    S.ended = false; S.streamError = ''; S.userStarted = false;
    $('chat-list').innerHTML = '';
  }

  /* ---------- 房间查询与加入 ---------- */
  function lookupRoom(code, invite) {
    code = String(code || '').replace(/\D/g, '');
    invite = String(invite || '').trim();
    if (!invite && code.length !== 4) { setLandingError('请输入 4 位数字房间码，或粘贴朋友发来的邀请链接'); return; }
    if (S.lookupBusy) return;
    S.lookupBusy = true;
    resetClient();
    setLandingError('');
    S.lookupInvite = invite;
    show('loading-view');
    api('info', { code: code, invite: invite }).then(function (res) {
      S.lookupBusy = false;
      S.info = res.room; S.code = res.room.code; S.invite = invite;
      try { history.replaceState(null, '', '/watch.php?room=' + encodeURIComponent(S.code) + (invite ? '&invite=' + encodeURIComponent(invite) : '')); } catch (e) {}
      // 本机已有该房间的浏览器会话：直接恢复，不再要求重新输入昵称
      var saved = null;
      try { saved = JSON.parse(lsGet(sessionKey()) || 'null'); } catch (e) {}
      if (saved && saved.token && saved.room_id) {
        S.info = res.room; S.code = res.room.code;
        var restoreT0 = Date.now();
        api('poll', { room_id: saved.room_id, token: saved.token, since_message_id: 0 }).then(function (p) {
          setRoomClock(p.server_time_ms, restoreT0);
          enterRoom(p.room, saved);
          pushMessages(p.messages || []);
        }).catch(function (err) {
          clearSession();
          S.session = null; S.room = null;
          var ec = err && err.code;
          if (ec === 'LEFT' || ec === 'AUTH') {
            renderJoin();
            setJoinError('上次的连接已结束，请重新点击「加入放映厅」。');
          } else if (ec === 'KICKED' || ec === 'CLOSED') {
            showLanding(); setLandingError(err.message || '房间已结束');
          } else {
            renderJoin(); setJoinError((err && err.message) || '恢复连接失败，请重新点击「加入放映厅」');
          }
        });
      } else {
        renderJoin();
      }
    }).catch(function (err) {
      S.lookupBusy = false;
      showLanding(); setLandingError((err && err.message) || '房间不存在或已结束');
    });
  }

  function renderJoin() {
    var r = S.info;
    if (!r) { showLanding(); return; }
    show('landing-view');
    $('landing-grid').classList.add('preview-mode');
    $('landing-intro').classList.add('hidden');
    $('landing-code-box').classList.add('hidden');
    var cover = safeUrl(r.cover);
    var pills = [];
    pills.push({ text: (r.active_count || 1) + ' / ' + (r.max_members || 6) + ' 人', warm: false });
    pills.push({ text: r.has_password ? '需要密码' : '无需密码', warm: r.has_password });
    pills.push({ text: r.status === 'playing' && r.host_online !== false ? '正在放映' : (r.host_online === false ? '房主暂时离线' : '等待开始'), warm: r.status === 'playing' && r.host_online !== false });
    if (r.roster && r.roster.length) pills.push({ text: '限指定成员', warm: false });
    var preview = $('room-preview');
    preview.classList.remove('hidden');
    preview.innerHTML = '<div class="preview-cover-wrap">' + (cover ? '<img class="preview-cover" src="' + esc(cover) + '" alt=""/ onerror="this.style.visibility=\'hidden\'"/>' : '<div class="preview-cover"></div>') + '</div>' +
      '<div class="preview-main"><div class="preview-kicker">放映厅 ' + esc(r.code) + '</div>' +
      '<div class="preview-title">' + esc(r.title || r.series_name) + '</div>' +
      '<div class="preview-sub">' + esc(r.series_name || '') + (r.episode_name ? ' · ' + esc(r.episode_name) : '') + '</div>' +
      '<div class="preview-sub">房主：' + esc(r.host_name || '房主') + '</div>' +
      '<div class="preview-meta">' + pills.map(function (p) { return '<span class="chip' + (p.warm ? ' warm' : '') + '">' + esc(p.text) + '</span>'; }).join('') + '</div>' +
      (r.roster && r.roster.length ? '<div class="preview-roster">本房间仅限固定成员加入：<b>' + r.roster.map(esc).join('、') + '</b>。加入时请选择自己的成员昵称。</div>' : '') +
      '</div>';
    var form = $('join-form');
    form.classList.remove('hidden');
    $('join-password-field').classList.toggle('hidden', !r.has_password);
    $('join-password').value = '';
    var nameField = $('join-name-field');
    var roster = Array.isArray(r.roster) ? r.roster : [];
    if (roster.length) {
      $('join-name-label').textContent = '选择你的固定成员昵称';
      nameField.innerHTML = '<label for="join-name" id="join-name-label">选择你的固定成员昵称</label><select class="select" id="join-name">' + roster.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + '</option>'; }).join('') + '</select>';
    } else {
      nameField.innerHTML = '<label for="join-name" id="join-name-label">你的昵称</label><input class="input" id="join-name" maxlength="20" placeholder="输入昵称，朋友会在成员和聊天里看到" autocomplete="off"/>';
    }
    $('join-lead').textContent = r.status === 'playing' ? '放映已经开始，加入后网页端会自动加载片源，跟随房主同步播放。' : '填写昵称后即可进入放映厅，和房间里的朋友一起观看、聊天。';
    $('deep-link-btn').href = 'hongguo://join?code=' + encodeURIComponent(r.code) + (S.lookupInvite ? '&invite=' + encodeURIComponent(S.lookupInvite) : '');
    setJoinError('');
  }

  function doJoin() {
    if (S.joining || !S.info) return;
    var nameEl = $('join-name');
    var name = String(nameEl && nameEl.value || '').trim();
    var password = String($('join-password').value || '').trim();
    if (!name) { setJoinError(S.info.roster && S.info.roster.length ? '请选择你的成员昵称' : '请输入昵称'); return; }
    if (S.info.has_password && !password) { setJoinError('请输入房间密码'); return; }
    S.joining = true; $('join-btn').disabled = true; setJoinError('');
    api('join', { code: S.code, invite: S.lookupInvite, name: name, password: password, client_type: 'web', device_id: deviceId() }).then(function (res) {
      S.joining = false; $('join-btn').disabled = false;
      var session = { room_id: res.room_id, token: res.member_token, member_id: res.member_id, name: res.member_name, role: res.role };
      S.session = session; S.code = res.code || S.code; S.room = res.room; S.roomServerTimeMs = Date.now(); saveSession();
      enterRoom(res.room, session);
    }).catch(function (err) {
      S.joining = false; $('join-btn').disabled = false;
      setJoinError((err && err.message) || '加入失败，请稍后重试');
    });
  }

  /* ---------- 放映厅界面 ---------- */
  function currentItemId(r) {
    if (!r) return '';
    var id = String(r.playback_item_id || '').trim();
    if (!id) id = String(r.item_id || '').trim();
    return /^\d{1,30}$/.test(id) ? id : '';
  }
  function episodeNo(r) {
    var i = Number(r && r.playback_item_index);
    return (isFinite(i) && i >= 0) ? Math.floor(i) : 0;
  }
  function setBufferingChip(text) {
    var el = $('stage-buffering');
    if (!el) return;
    if (text) { el.textContent = text; el.classList.remove('hidden'); }
    else el.classList.add('hidden');
  }

  function enterRoom(room, session) {
    S.ended = false;
    S.session = session;
    S.room = room;
    S.code = room.code || S.code;
    S.members = room.members || [];
    S.messages = [];
    S.lastMsgId = 0;
    S.userStarted = false;
    S.loadRetry = 0;
    if (!S.roomServerTimeMs) S.roomServerTimeMs = Date.now();
    resetPlayer();
    $('chat-list').innerHTML = '';
    var v = $('remote-video');
    v.removeAttribute('controls'); v.controls = false;
    try { history.replaceState(null, '', '/watch.php?room=' + encodeURIComponent(S.code) + (S.lookupInvite ? '&invite=' + encodeURIComponent(S.lookupInvite) : '') + (S.definition !== '480p' ? '&quality=' + encodeURIComponent(S.definition) : '')); } catch (e) {}
    show('room-view');
    updateRoomUI();
    renderMembers();
    renderChatEmpty();
    startPolling();
    updateWebControls();
    syncRoomPlayback();
  }

  function updateRoomUI() {
    var r = S.room; if (!r) return;
    var cover = safeUrl(r.cover);
    $('room-cover').src = cover || '';
    $('room-cover').style.visibility = cover ? 'visible' : 'hidden';
    $('room-kicker').textContent = '放映厅 ' + (r.code || S.code || '0000');
    $('room-title').textContent = r.title || r.series_name || '放映厅';
    $('room-code-text').textContent = r.code || S.code || '0000';
    var epText = '第 ' + (episodeNo(r) + 1) + ' 集';
    $('room-series-pill').textContent = (r.series_name || '') + (epText ? ' · ' + epText : '');
    $('room-count-pill').textContent = (r.active_count || S.members.length || 1) + ' / ' + (r.max_members || 6) + ' 人';
    var st = $('room-status-pill');
    if (r.status === 'closed') { st.textContent = '已结束'; st.className = 'status-chip end'; }
    else if (r.host_online === false) { st.textContent = '房主暂时离线'; st.className = 'status-chip warn'; }
    else if (r.playing) { st.textContent = '正在放映 · ' + epText; st.className = 'status-chip live'; }
    else { st.textContent = (Number(r.state_seq) > 1 ? '已暂停 · ' : '等待开始 · ') + epText; st.className = 'status-chip wait'; }
    $('role-chip').textContent = S.session && S.session.role === 'host' ? '房主' : '观众';
    $('role-chip').className = 'role-chip' + (S.session && S.session.role === 'host' ? '' : ' guest');
    $('stage-cover').src = cover || '';
    $('stage-cover').style.visibility = cover ? 'visible' : 'hidden';
    $('stage-title').textContent = r.title || r.series_name || '放映厅';
    $('stage-sub').textContent = (r.series_name || '') + ' · ' + epText + ' · 房主 ' + (r.host_name || '房主');
    $('room-leave-btn').textContent = S.session && S.session.role === 'host' ? '结束放映厅' : '离开放映厅';
    var sl = $('stage-label');
    if (sl) sl.textContent = r.status === 'closed' ? '已结束' : (r.host_online === false ? '房主离线' : (r.playing ? '正在放映' : '已暂停'));
    updateStageOverlay();
  }

  function updateStageOverlay() {
    var r = S.room || {};
    var shell = $('video-shell');
    var hostOffline = r.host_online === false && r.status !== 'closed';
    var hostPlaying = !!r.playing && !hostOffline;
    if (hostOffline) {
      shell.classList.remove('user-started');
      $('view-btn').classList.add('hidden');
      $('unmute-btn').classList.add('hidden');
      setBufferingChip('');
      $('ov-title').textContent = '房主暂时离线';
      $('ov-sub').textContent = '放映厅会保留，进度已冻结。等房主重新打开客户端并继续放映后，这里会自动恢复播放。';
      return;
    }
    if (!S.playerReady) {
      shell.classList.remove('user-started', 'live');
      $('view-btn').classList.add('hidden');
      $('unmute-btn').classList.add('hidden');
      setBufferingChip('');
      if (S.streamError) {
        $('ov-title').textContent = '网页播放暂时不可用';
        $('ov-sub').textContent = S.streamError;
      } else if (S.playerLoading) {
        $('ov-title').textContent = S.loadingText || '正在加载片源…';
        $('ov-sub').textContent = '网页端在本地加载片源，加载完成后会自动跟随房主的播放进度。';
      } else if (!currentItemId(r)) {
        $('ov-title').textContent = '等待房主开始放映…';
        $('ov-sub').textContent = '房主开始播放后，这里会自动加载当前分集并跟随房主同步播放。';
      } else if (!r.host_online) {
        $('ov-title').textContent = '房主暂时离线';
        $('ov-sub').textContent = '放映厅会保留一段时间，等房主重新打开客户端后会恢复放映。';
      } else if (!r.playing) {
        $('ov-title').textContent = '等待房主开始放映…';
        $('ov-sub').textContent = '房主开始播放后，这里会自动在本地播放当前分集，可以边看边在右侧聊天。';
      } else {
        $('ov-title').textContent = '正在准备片源…';
        $('ov-sub').textContent = '网页端正在获取当前分集的播放信息，随后会自动开始播放。';
      }
      return;
    }
    shell.classList.add('live');
    if (S.userStarted) {
      shell.classList.add('user-started');
      $('view-btn').classList.add('hidden');
      $('unmute-btn').classList.add('hidden');
      setBufferingChip(S.buffering ? '缓冲中…' : (hostPlaying ? '' : '房主已暂停'));
      return;
    }
    shell.classList.remove('user-started');
    setBufferingChip(hostPlaying ? '' : '房主已暂停');
    if (!hostPlaying && Number(r.state_seq) <= 1) {
      $('ov-title').textContent = '等待房主开始放映…';
      $('ov-sub').textContent = '当前分集已在本地准备好。房主开始播放后会自动同步播放；也可以点击下方按钮开启声音。';
    } else {
      $('ov-title').textContent = hostPlaying ? '片源已就绪' : '房主已暂停';
      $('ov-sub').textContent = '网页端已在本地加载当前分集。点击下方按钮开启声音，并跟随房主同步观看。';
    }
    $('view-btn').classList.remove('hidden');
    $('unmute-btn').classList.add('hidden');
  }
  function renderChatEmpty() {
    if (S.messages.length) return;
    $('chat-list').innerHTML = '<div class="chat-empty">还没有人说话<br/>和房间里的朋友打个招呼吧</div>';
  }

  function pushMessages(list) {
    if (!Array.isArray(list) || !list.length) return;
    var added = false;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || !m.id) continue;
      if (m.id > S.lastMsgId) S.lastMsgId = m.id;
      var exists = false;
      for (var k = 0; k < S.messages.length; k++) if (S.messages[k].id === m.id) { exists = true; break; }
      if (exists) continue;
      S.messages.push(m); added = true;
    }
    if (!added) return;
    S.messages.sort(function (a, b) { return a.id - b.id; });
    if (S.messages.length > 300) S.messages = S.messages.slice(-300);
    renderChatList(added);
  }
  function renderChatList(scroll) {
    var box = $('chat-list');
    var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    if (!S.messages.length) { renderChatEmpty(); return; }
    var html = S.messages.map(function (m) {
      if (m.kind === 'system' || m.member_id === 0) return '<div class="msg-system">' + esc(m.content || '') + '</div>';
      var own = S.session && Number(m.member_id) === Number(S.session.member_id);
      var meta = (own ? '' : '<b>' + esc(m.name || '观众') + (m.role === 'host' ? ' · 房主' : '') + '</b>') + '<span>' + esc(fmtTime(m.created_at)) + '</span>';
      return '<div class="msg' + (own ? ' own' : '') + '"><div class="msg-meta">' + meta + '</div><div class="msg-bubble">' + esc(m.content || '') + '</div></div>';
    }).join('');
    box.innerHTML = html;
    $('chat-count').textContent = S.messages.filter(function (m) { return m.kind !== 'system'; }).length + ' 条消息';
    if (nearBottom || scroll) box.scrollTop = box.scrollHeight;
  }
  function renderMembers() {
    var list = S.members || [];
    $('members-count').textContent = list.length + ' 人在线';
    $('members-list').innerHTML = list.map(function (m) {
      var cls = 'member-chip' + (m.role === 'host' ? ' host' : '') + (m.online === false ? ' offline' : '') + (S.session && Number(m.id) === Number(S.session.member_id) ? ' me' : '');
      return '<span class="' + cls + '"><i></i>' + esc(m.name || '成员') + (m.role === 'host' ? ' · 房主' : '') + (m.role === 'host' && m.online === false ? ' · 离线' : '') + (m.client_type === 'web' ? ' <small>网页</small>' : '') + (S.session && Number(m.id) === Number(S.session.member_id) ? ' <small>我</small>' : '') + '</span>';
    }).join('');
  }

  /* ---------- 轮询与本地播放同步 ---------- */
  function startPolling() {
    stopPolling();
    S.pollTimer = setTimeout(pollLoop, 110);
    pollOnce();
  }
  function stopPolling() {
    if (S.pollTimer) { clearTimeout(S.pollTimer); S.pollTimer = null; }
    if (S.retryTimer) { clearTimeout(S.retryTimer); S.retryTimer = null; }
  }
  function pollLoop() {
    if (S.ended || !S.session) return;
    var p = pollOnce();
    var next = function () { if (!S.ended && S.session) S.pollTimer = setTimeout(pollLoop, 110); };
    if (p && typeof p.then === 'function') p.then(next, next); else next();
  }
  function pollOnce() {
    if (S.pollBusy || S.ended || !S.session) return Promise.resolve();
    S.pollBusy = true;
    var pollT0 = Date.now();
    return api('poll', { room_id: S.session.room_id, token: S.session.token, since_message_id: S.lastMsgId }).then(function (res) {
      S.pollBusy = false;
      if (S.ended || !S.session) return;
      var prev = S.room || {};
      S.room = Object.assign({}, prev, res.room, { series: prev.series || (res.room && res.room.series) });
      setRoomClock(res.server_time_ms, pollT0);
      if (res.room && res.room.members) S.members = res.room.members;
      updateRoomUI();
      renderMembers();
      pushMessages(res.messages || []);
      syncRoomPlayback();
      applyRoomState(false);
      updateWebControls();
    }).catch(function (err) {
      S.pollBusy = false;
      var code = err && err.code;
      if (code === 'KICKED') { clearSession(); showEnded('你已被移出放映厅', '房主已将你移出当前放映厅，可以联系房主后重新加入。'); }
      else if (code === 'CLOSED') { clearSession(); showEnded('放映厅已结束', '房主已结束放映厅，或房间已过期。'); }
      else if (code === 'AUTH' || code === 'LEFT') { clearSession(); showEnded('放映厅连接已断开', '房间可能仍在进行，请重新输入房间码或打开新的邀请链接加入。'); }
    });
  }

  function setRoomClock(serverTimeMs, requestStartedAt) {
    var now = Date.now();
    var srv = Number(serverTimeMs) || 0;
    if (srv > 0) {
      S.roomServerTimeMs = srv;
      S.roomClockOffset = srv - (Number(requestStartedAt || now) + now) / 2;
    } else {
      S.roomServerTimeMs = now;
      S.roomClockOffset = 0;
    }
  }

  function liveTargetSec() {
    var r = S.room;
    if (!r) return 0;
    var pos = Number(r.position_ms) || 0;
    if (r.playing && r.host_online !== false && r.status !== 'closed' && S.roomServerTimeMs) {
      var d = (Date.now() + (S.roomClockOffset || 0)) - S.roomServerTimeMs;
      if (d > 0 && d < 3600000) pos += d;
    }
    return Math.max(0, pos / 1000);
  }

  function canPlayHevc() {
    if (S.hevcSupport !== null) return S.hevcSupport;
    try {
      var v = document.createElement('video');
      S.hevcSupport = !!(v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') || v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"'));
    } catch (e) { S.hevcSupport = false; }
    return S.hevcSupport;
  }

  function ensurePlayer() {
    if (S.player) return S.player;
    S.player = new WatchWebPlayer($('remote-video'), {
      getRate: function () { return Number((S.room && S.room.playback_rate) || 1) || 1; },
      getStartTime: liveTargetSec,
      onStatus: onPlayerStatus,
      onReady: onPlayerReady,
      onError: onPlayerError
    });
    return S.player;
  }

  function onPlayerStatus(state, text) {
    if (state === 'buffering') S.buffering = true;
    else if (state === 'playing') S.buffering = false;
    else if (state === 'paused') S.buffering = false;
    else if (state === 'loading') { if (text) S.loadingText = text; }
    else return;
    updateStageOverlay();
    updateWebControls();
  }

  function onPlayerReady(meta) {
    if (!S.session || S.ended) return;
    S.playerReady = true;
    S.playerLoading = false;
    S.playerLoadingItemId = '';
    S.loadRetry = 0;
    S.prepareRetry = 0;
    S.streamError = '';
    S.buffering = false;
    S.loadingText = '';
    $('video-shell').classList.add('live');
    if (!S.userStarted) { try { $('remote-video').muted = true; } catch (e) {} }
    updateStageOverlay();
    updateWebControls();
    applyRoomState(false);
  }

  function onPlayerError(err) {
    if (S.ended || !S.session) return;
    S.playerReady = false;
    S.playerLoading = false;
    S.playerLoadingItemId = '';
    S.buffering = false;
    var itemId = currentItemId(S.room);
    S.loadRetry = (S.loadRetry || 0) + 1;
    if (itemId && S.loadRetry <= 3) {
      S.loadingText = '片源播放中断，正在重新加载…';
      S.playerLoading = true;
      S.playerLoadingItemId = itemId;
      updateStageOverlay();
      if (S.retryTimer) clearTimeout(S.retryTimer);
      S.retryTimer = setTimeout(function () {
        S.retryTimer = null;
        if (S.session && !S.ended && currentItemId(S.room) === itemId) loadEpisode(itemId);
      }, 700);
    } else {
      S.streamError = (err && err.message) || '网页播放出错，请稍后重试';
      updateStageOverlay();
    }
    updateWebControls();
  }

  function loadEpisode(itemId) {
    if (!S.session || S.ended) return;
    if (S.requireH264Item !== itemId) { S.requireH264 = false; S.requireH264Item = itemId; S.prepareRetry = 0; }
    var seq = ++S.loadSeq;
    var slowTimer = null;
    S.playerLoading = true;
    S.playerLoadingItemId = itemId;
    S.playerReady = false;
    S.playerItemId = '';
    S.playerRoomId = 0;
    S.streamError = '';
    S.buffering = false;
    S.seekGuardUntil = 0;
    S.loadingText = '正在加载第 ' + (episodeNo(S.room) + 1) + ' 集…';
    if (S.retryTimer) { clearTimeout(S.retryTimer); S.retryTimer = null; }
    $('video-shell').classList.remove('live', 'user-started');
    var v = $('remote-video');
    try { v.pause(); } catch (e) {}
    if (S.player) { try { S.player.destroy(); } catch (e) {} }
    updateStageOverlay();
    updateWebControls();
    // 首次切到尚未缓存的分集时上游解析可能较慢：超过 2.5 秒仍未返回就更新提示，避免一直停在“正在加载第 N 集”
    slowTimer = setTimeout(function () {
      slowTimer = null;
      if (seq !== S.loadSeq || S.ended || !S.session || !S.playerLoading || S.playerLoadingItemId !== itemId) return;
      S.loadingText = S.requireH264 ? '正在准备兼容浏览器的画面，请稍候…' : '正在解析第 ' + (episodeNo(S.room) + 1) + ' 集片源，请稍候…';
      updateStageOverlay();
    }, 2500);
    api('web_play_info', { room_id: S.session.room_id, token: S.session.token, item_id: itemId, definition: S.definition, require_h264: !!S.requireH264 }).then(function (info) {
      if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
      if (seq !== S.loadSeq || S.ended || !S.session) return;
      if (!info || !info.ok) throw new Error('片源加载失败');
      var latestId = currentItemId(S.room);
      if (latestId && latestId !== String(info.item_id)) {
        S.playerLoading = false;
        S.playerLoadingItemId = '';
        syncRoomPlayback();
        return;
      }
      if (info.mode === 'legacy' && String(info.codec || '').toLowerCase() === 'hevc' && !canPlayHevc()) {
        // 浏览器没有 HEVC 解码能力：请求服务端改发房主转码上传的 H.264 版本，期间保持加载态轮询等待
        S.requireH264 = true;
        S.playerLoading = true;
        S.playerLoadingItemId = itemId;
        S.streamError = '';
        S.loadingText = '正在准备兼容浏览器的画面，请稍候…';
        updateStageOverlay();
        updateWebControls();
        if (S.retryTimer) clearTimeout(S.retryTimer);
        S.retryTimer = setTimeout(function () {
          S.retryTimer = null;
          if (S.session && !S.ended && currentItemId(S.room) === itemId) loadEpisode(itemId);
        }, 250);
        return;
      }
      var player = ensurePlayer();
      var video = $('remote-video');
      video.muted = !S.userStarted;
      video.playsInline = true;
      S.playerItemId = itemId;
      S.playerRoomId = S.session.room_id;
      S.loadingText = '正在缓冲…';
      var r = S.room || {};
      var offline = r.host_online === false || r.status === 'closed';
      var hostPlaying = !!r.playing && !offline;
      var target = liveTargetSec();
      updateStageOverlay();
      player.load(info, { startTime: target, autoplay: hostPlaying });
    }).catch(function (err) {
      if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
      if (seq !== S.loadSeq || S.ended || !S.session) return;
      var code = err && err.code;
      if (code === 'AUTH' || code === 'LEFT') {
        S.playerLoading = false;
        clearSession();
        showEnded('放映厅连接已断开', '房间可能仍在进行，请重新输入房间码或打开新的邀请链接加入。');
        return;
      }
      if (code === 'NO_ITEM' || code === 'NO_STREAM') {
        S.playerLoading = false;
        S.streamError = '当前分集暂不支持网页播放，房主切换分集后会自动恢复。';
        updateStageOverlay();
        updateWebControls();
        return;
      }
      if (code === 'PREPARING' || code === 'ASSET_MISSING' || code === 'TRANSCODING') {
        // 房主客户端正在推送/转码该集片源：保持“正在准备…”的加载态短间隔重试，
        // 不进入报错页，也不触发“网页播放暂时不可用”的大字。
        S.prepareRetry = (S.prepareRetry || 0) + 1;
        var maxRetry = code === 'TRANSCODING' ? 90 : 30;
        if (S.prepareRetry <= maxRetry) {
          S.streamError = '';
          S.playerLoading = true;
          S.playerLoadingItemId = itemId;
          S.loadingText = (err && err.message) || '正在准备当前分集片源，请稍候…';
          updateStageOverlay();
          updateWebControls();
          if (S.retryTimer) clearTimeout(S.retryTimer);
          S.retryTimer = setTimeout(function () {
            S.retryTimer = null;
            if (S.session && !S.ended && currentItemId(S.room) === itemId) loadEpisode(itemId);
          }, Math.max(350, Number(err.retryMs) || 600));
          return;
        }
        S.playerLoading = false;
        S.streamError = '当前分集片源准备较慢，请稍候重试或切换分集';
        updateStageOverlay();
        updateWebControls();
        return;
      }
      S.playerLoading = false;
      S.loadRetry = (S.loadRetry || 0) + 1;
      if (S.loadRetry <= 2) {
        S.loadingText = '片源加载失败，正在重试（' + S.loadRetry + '/2）…';
        S.playerLoading = true;
        S.playerLoadingItemId = itemId;
        updateStageOverlay();
        if (S.retryTimer) clearTimeout(S.retryTimer);
        S.retryTimer = setTimeout(function () {
          S.retryTimer = null;
          if (S.session && !S.ended && currentItemId(S.room) === itemId) loadEpisode(itemId);
        }, 1200);
      } else {
        S.streamError = (err && err.message) || '片源加载失败，请稍后重试';
        updateStageOverlay();
      }
      updateWebControls();
    });
  }

  function syncRoomPlayback() {
    if (S.ended || !S.session || !S.room) return;
    var itemId = currentItemId(S.room);
    if (!itemId) { updateStageOverlay(); return; }
    if (itemId !== S.playerItemId || S.playerRoomId !== S.session.room_id) {
      if (S.playerLoading && S.playerLoadingItemId === itemId) return;
      S.loadRetry = 0;
      S.prepareRetry = 0;
      loadEpisode(itemId);
    }
  }

  function seekToHost(target, autoplay) {
    if (!S.player || !S.playerReady) return;
    S.seekGuardUntil = Date.now() + 3200;
    S.player.seek(target, autoplay);
  }

  function applyRoomState(force) {
    if (!S.player || !S.playerReady || !S.room || S.ended) return;
    var r = S.room;
    var itemId = currentItemId(r);
    if (!itemId || itemId !== S.playerItemId) return;
    var v = $('remote-video');
    var offline = r.host_online === false || r.status === 'closed';
    var hostPlaying = !!r.playing && !offline;
    var target = liveTargetSec();
    var rate = Math.max(0.25, Math.min(4, Number(r.playback_rate) || 1));
    S.player.setRate(rate);
    var cur = S.player.getTime();
    var drift = target - cur;
    var playChanged = S.lastPlaying !== null && S.lastPlaying !== hostPlaying;
    var stateServerMs = Number(r.state_updated_ms) || S.roomServerTimeMs;
    var interval = (S.lastHostServerMs && stateServerMs > S.lastHostServerMs) ? (stateServerMs - S.lastHostServerMs) : 0;
    var hostSeeked = false;
    if (S.lastHostPosMs !== null && interval >= 0 && interval < 8000) {
      var expected = Number(S.lastHostPosMs) || 0;
      if (S.lastHostPlaying) expected += interval * Math.max(0.25, Math.min(4, Number(S.lastHostRate) || 1));
      if (Math.abs((Number(r.position_ms) || 0) - expected) > 1500) hostSeeked = true;
    }
    var guard = Date.now() < (S.seekGuardUntil || 0);
    if (offline) {
      if (!v.paused) S.player.pause();
    } else if (hostPlaying) {
      var th = force ? 0.8 : ((playChanged || hostSeeked) ? 1.2 : 5.0);
      var playingSmooth = !v.paused && v.readyState >= 3;
      var canSeek = !guard && (force || playChanged || hostSeeked || playingSmooth);
      if (canSeek && Math.abs(drift) > th) seekToHost(target, true);
      else if (v.paused) S.player.play();
    } else {
      if (!v.paused) S.player.pause();
      var pth = force ? 0.8 : ((playChanged || hostSeeked) ? 1.2 : 1.2);
      if (!guard && Math.abs(drift) > pth) seekToHost(target, false);
    }
    S.lastPlaying = hostPlaying;
    S.lastSeq = Number(r.state_seq) || 0;
    S.lastHostPosMs = Number(r.position_ms) || 0;
    S.lastHostServerMs = stateServerMs;
    S.lastHostPlaying = hostPlaying;
    S.lastHostRate = rate;
    updateStageOverlay();
    updateWebControls();
  }

  function startViewing() {
    S.userStarted = true;
    var v = $('remote-video');
    v.muted = false;
    v.volume = 1;
    if (!S.playerReady) { updateStageOverlay(); updateWebControls(); return; }
    $('video-shell').classList.add('live', 'user-started');
    applyRoomState(true);
    updateStageOverlay();
    updateWebControls();
  }

  function resyncFromHost() {
    if (!S.room || !S.playerReady) { updateStageOverlay(); return; }
    S.seekGuardUntil = 0;
    var r = S.room;
    var hostPlaying = !!r.playing && r.host_online !== false && r.status !== 'closed';
    var target = liveTargetSec();
    if (Math.abs(target - S.player.getTime()) > 0.25) seekToHost(target, hostPlaying);
    else applyRoomState(true);
    flashToast('已同步房主进度');
  }

  function updateWebControls() {
    var v = $('remote-video');
    var r = S.room || {};
    var playIcon = $('web-play-btn') && $('web-play-btn').querySelector('.msi');
    var playLabel = $('web-play-label');
    var muteIcon = $('web-mute-btn') && $('web-mute-btn').querySelector('.msi');
    var muteLabel = $('web-mute-label');
    var fsIcon = $('web-fs-btn') && $('web-fs-btn').querySelector('.msi');
    var fsLabel = $('web-fs-label');
    if (playIcon && playLabel) {
      var offline = r.host_online === false;
      var hostPlaying = !!r.playing && !offline;
      playIcon.className = 'msi' + (hostPlaying ? '' : ' msi-fill');
      playIcon.textContent = hostPlaying ? 'pause' : 'play_arrow';
      playLabel.textContent = offline ? '房主离线' : (hostPlaying ? '房主播放中' : '房主已暂停');
    }
    if (muteIcon && muteLabel) {
      var muted = !v || v.muted || v.volume === 0;
      muteIcon.className = 'msi msi-fill';
      muteIcon.textContent = muted ? 'volume_off' : 'volume_up';
      muteLabel.textContent = muted ? '开启声音' : '静音';
    }
    if (fsIcon && fsLabel) {
      var fs = document.fullscreenElement === $('video-shell');
      fsIcon.className = 'msi';
      fsIcon.textContent = fs ? 'fullscreen_exit' : 'fullscreen';
      fsLabel.textContent = fs ? '退出全屏' : '全屏';
    }
  }

  function toggleWebMute() {
    var v = $('remote-video');
    v.muted = !v.muted;
    if (!v.muted) {
      if (v.volume === 0) v.volume = 1;
      var r = S.room || {};
      if (S.playerReady && r.playing && r.host_online !== false && v.paused) S.player.play();
    }
    updateWebControls();
  }

  function toggleWebFullscreen() {
    var shell = $('video-shell');
    if (!document.fullscreenElement) {
      if (shell.requestFullscreen) shell.requestFullscreen().catch(function () { flashToast('当前浏览器不支持全屏'); });
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  /* ---------- 聊天与离开 ---------- */
  function sendChat(ev) {
    if (ev) ev.preventDefault();
    var input = $('chat-input');
    var text = String(input.value || '').trim();
    if (!text || S.sending || !S.session) return;
    S.sending = true; $('chat-send-btn').disabled = true;
    api('chat', { room_id: S.session.room_id, token: S.session.token, text: text }).then(function (res) {
      S.sending = false; $('chat-send-btn').disabled = false;
      input.value = '';
      if (res.message) pushMessages([res.message]);
    }).catch(function (err) {
      S.sending = false; $('chat-send-btn').disabled = false;
      if (err && err.code === 'SLOW') return;
      flashToast((err && err.message) || '消息发送失败，请重试');
    });
  }
  function leaveRoom() {
    if (!S.session || S.ended) return;
    var isHost = S.session.role === 'host';
    if (isHost) {
      if (!confirm('结束放映厅后，所有成员都会退出，确定结束吗？')) return;
      api('close', { room_id: S.session.room_id, token: S.session.token }).catch(function () {}).then(function () {
        clearSession(); showEnded('放映厅已结束', '你已结束本次放映厅，成员已收到结束提示。');
      });
    } else {
      var sess = S.session;
      clearSession();
      resetClient();
      S.info = null; S.code = ''; S.invite = ''; S.lookupInvite = '';
      try { history.replaceState(null, '', '/watch.php'); } catch (e) {}
      showLanding();
      setLandingError('');
      api('leave', { room_id: sess.room_id, token: sess.token }).catch(function () {});
    }
  }
  function copyText(text, label) {
    var done = function () { flashToast((label || '已复制') + '：' + text); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
    else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) {}
    ta.remove();
  }
  var toastTimer = null;
  function flashToast(msg) {
    var el = document.getElementById('watch-toast');
    if (!el) { el = document.createElement('div'); el.id = 'watch-toast'; document.body.appendChild(el); }
    el.textContent = msg; el.style.display = 'block';
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.style.display = 'none'; }, 2400);
  }

  /* ---------- 启动 ---------- */
  function boot() {
    var params = new URLSearchParams(location.search);
    var code = (params.get('room') || params.get('code') || '').replace(/\D/g, '');
    var invite = (params.get('invite') || '').replace(/[^a-f0-9]/gi, '');
    var quality = (params.get('quality') || '').toLowerCase();
    S.definition = '480p';
    if (quality === '720p' || quality === '480p' || quality === '360p') S.definition = quality;
    $('code-input').value = code;
    $('code-go').addEventListener('click', function () { lookupRoom($('code-input').value, ''); });
    $('code-input').addEventListener('input', function (e) { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); if (e.target.value.length === 4) lookupRoom(e.target.value, ''); });
    $('code-input').addEventListener('keydown', function (e) { if (e.key === 'Enter') lookupRoom($('code-input').value, ''); });
    $('invite-go').addEventListener('click', function () {
      var p = parseInviteText($('invite-input').value);
      if (!p.code && !p.invite) { setLandingError('没有识别到有效的邀请链接或房间码'); return; }
      lookupRoom(p.code, p.invite);
    });
    $('invite-input').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('invite-go').click(); });
    $('invite-input').addEventListener('paste', function () { setTimeout(function () { var p = parseInviteText($('invite-input').value); if (p.code || p.invite) $('invite-go').click(); }, 30); });
    $('join-btn').addEventListener('click', doJoin);
    $('join-form').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doJoin(); } });
    $('view-btn').addEventListener('click', startViewing);
    $('unmute-btn').addEventListener('click', startViewing);
    $('web-play-btn').addEventListener('click', function (e) { e.stopPropagation(); resyncFromHost(); });
    $('web-mute-btn').addEventListener('click', function (e) { e.stopPropagation(); toggleWebMute(); });
    $('web-fs-btn').addEventListener('click', function (e) { e.stopPropagation(); toggleWebFullscreen(); });
    $('remote-video').addEventListener('dblclick', function (e) { e.preventDefault(); if (S.userStarted && S.playerReady) toggleWebFullscreen(); });
    $('remote-video').addEventListener('play', updateWebControls);
    $('remote-video').addEventListener('pause', updateWebControls);
    $('remote-video').addEventListener('volumechange', updateWebControls);
    document.addEventListener('fullscreenchange', updateWebControls);
    $('chat-form').addEventListener('submit', sendChat);
    $('room-leave-btn').addEventListener('click', leaveRoom);
    $('code-copy-btn').addEventListener('click', function () { copyText(S.code || (S.room && S.room.code) || '', '房间码已复制'); });
    $('ended-back-btn').addEventListener('click', function () {
      resetClient();
      S.info = null; S.code = ''; S.invite = ''; S.lookupInvite = '';
      try { history.replaceState(null, '', '/watch.php'); } catch (e) {}
      $('landing-error').textContent = '';
      showLanding();
    });
    // 注意：不在这里用 beforeunload/sendBeacon 主动 leave。
    // 刷新页面或关闭标签页时应保留会话并允许自动恢复；成员掉线由服务端 25 秒在线窗口判定。
    if (invite || code) {
      $('invite-input').value = location.href;
      lookupRoom(code, invite);
    } else {
      showLanding();
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();

</script>
</body>
</html>
