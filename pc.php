<?php
// 手机端隐藏彩蛋页：仅 PC 版提示 + 内嵌哔哩哔哩 Never Gonna Give You Up
header('Content-Type: text/html; charset=utf-8');
header('X-Robots-Tag: noindex, nofollow');
$bvid = 'BV1GJ411x7h7';
$player = 'https://player.bilibili.com/player.html?bvid=' . $bvid . '&page=1&high_quality=1&danmaku=0&autoplay=1&muted=0';
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<meta name="robots" content="noindex,nofollow"/>
<title>手机端暂未开放</title>
<style>
  :root{--bg:#08080a;--card:#17171c;--line:rgba(255,255,255,.1);--text:#f5f5f7;--muted:#9b9ba6;--orange:#fa7705;--red:#ff3b57}
  *{box-sizing:border-box}
  html,body{height:100%}
  body{margin:0;background:radial-gradient(ellipse at 50% 0%,#24140d 0%,#0b0b0e 46%,#08080a 100%);color:var(--text);font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow-x:hidden}
  .wrap{min-height:100%;display:flex;flex-direction:column;align-items:center;padding:28px 16px 40px}
  .mini-brand{display:flex;align-items:center;gap:8px;font-size:14px;color:#cfcfd6;letter-spacing:.04em;margin-bottom:20px;opacity:.85}
  .mini-brand img{width:22px;height:22px;border-radius:6px}
  .player-shell{position:relative;width:min(100%,980px);aspect-ratio:16/9;background:#000;border-radius:16px;overflow:hidden;border:1px solid var(--line);box-shadow:0 26px 80px rgba(0,0,0,.65),0 0 0 6px rgba(255,255,255,.02)}
  .player-shell iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
  .stage-note{margin-top:16px;color:var(--muted);font-size:12.5px;text-align:center;line-height:1.7}
  .stage-note a{color:#ffb066;text-decoration:none}
  .mask{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(6,6,8,.66);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:opacity .25s}
  .mask.hidden{opacity:0;pointer-events:none}
  .dialog{width:min(100%,360px);background:linear-gradient(180deg,#1d1d23 0%,#141418 100%);border:1px solid rgba(255,255,255,.12);border-radius:22px;padding:26px 22px 20px;text-align:center;box-shadow:0 30px 90px rgba(0,0,0,.75);animation:pop .32s cubic-bezier(.2,.9,.2,1.15)}
  @keyframes pop{from{transform:translateY(18px) scale(.94);opacity:0}to{transform:none;opacity:1}}
  .dialog-icon{width:62px;height:62px;margin:0 auto 14px;border-radius:20px;display:grid;place-items:center;background:linear-gradient(135deg,#ff9a2e,#fa7705 52%,#ff3b57);box-shadow:0 12px 34px rgba(250,119,5,.38)}
  .dialog h1{margin:0 0 10px;font-size:22px;font-weight:800;letter-spacing:.02em}
  .dialog .msg{margin:0 0 8px;font-size:17px;line-height:1.6;color:#ffd7b5;font-weight:700}
  .dialog .sub{margin:0 0 20px;font-size:13px;line-height:1.75;color:var(--muted)}
  .dialog button{width:100%;height:46px;border:none;border-radius:12px;background:linear-gradient(135deg,#ff9a2e,#fa7705 55%,#ff3b57);color:#fff;font-size:15px;font-weight:800;cursor:pointer;font-family:inherit;box-shadow:0 10px 26px rgba(250,119,5,.3)}
  .dialog button:active{transform:scale(.985)}
  .dialog .tip{margin-top:12px;font-size:11.5px;color:#6f6f7a}
  @media(max-width:640px){
    .wrap{padding-top:22px}
    .player-shell{border-radius:12px}
    .dialog{padding:24px 20px 18px}
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="mini-brand"><img src="/assets/logo.svg" alt=""/>红果短剧桌面版</div>
  <div class="player-shell" id="playerShell">
    <iframe id="biliPlayer" src="<?= htmlspecialchars($player, ENT_QUOTES, 'UTF-8') ?>" title="哔哩哔哩视频" scrolling="no" frameborder="0" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture"></iframe>
  </div>
  <div class="stage-note">
    视频内嵌自哔哩哔哩 · <a href="https://www.bilibili.com/video/<?= $bvid ?>/" target="_blank" rel="noopener">在哔哩哔哩打开</a><br/>
    桌面版完整功能请使用 Windows 电脑访问官网下载
  </div>
</div>

<div class="mask" id="pcMask" role="dialog" aria-modal="true" aria-labelledby="pcTitle">
  <div class="dialog">
    <div class="dialog-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="12.5" rx="1.8"/><path d="M8.5 20h7M12 16.5V20"/></svg>
    </div>
    <h1 id="pcTitle">手机端暂未开放</h1>
    <p class="msg">只有PC版本哦，亲亲~</p>
    <p class="sub">当前页面为移动端访问，请使用 Windows 电脑打开官网下载桌面客户端。</p>
    <button type="button" id="maskOk">好吧，我知道了</button>
    <div class="tip">关闭弹窗后视频会自动开始播放</div>
  </div>
</div>

<script>
(function () {
  var mask = document.getElementById('pcMask');
  var btn = document.getElementById('maskOk');
  var frame = document.getElementById('biliPlayer');
  var base = 'https://player.bilibili.com/player.html?bvid=<?= $bvid ?>&page=1&high_quality=1&danmaku=0';
  var played = false;
  function kickPlay() {
    if (!frame) return;
    try {
      // 重新加载一次带 autoplay 的播放器地址，借助用户点击手势立即开播
      frame.src = base + '&autoplay=1&muted=0&t=' + Date.now();
    } catch (e) {}
  }
  function closeMask() {
    if (mask) mask.classList.add('hidden');
    if (!played) { played = true; kickPlay(); }
  }
  if (btn) btn.addEventListener('click', closeMask);
  if (mask) mask.addEventListener('click', function (e) { if (e.target === mask) closeMask(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' || e.key === 'Enter') closeMask(); });
  // 未弹窗时页面任意点击也尝试触发播放
  document.addEventListener('click', function () { if (!played) { played = true; } }, { once: true });
})();
</script>
</body>
</html>