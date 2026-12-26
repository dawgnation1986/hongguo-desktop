<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
$pdo = db();
$id = intval($_GET['id'] ?? 0);
$st = $pdo->prepare("SELECT * FROM dramas WHERE id=? AND status=1");
$st->execute([$id]);
$d = $st->fetch();
if (!$d) { http_response_code(404); }
if ($d) {
    $d['tags_arr'] = array_values(array_filter(array_map('trim', explode(',', $d['tags'] ?? '')), fn($x) => $x !== ''));
    $d['cover'] = cover_of($d);
    $st2 = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND category=? AND id<>? ORDER BY heat DESC LIMIT 6");
    $st2->execute([$d['category'], $id]);
    $related = $st2->fetchAll();
    foreach ($related as &$r) { $r['cover'] = cover_of($r); $r['tags_arr'] = array_values(array_filter(array_map('trim', explode(',', $r['tags'] ?? '')), fn($x) => $x !== '')); }
}
$downloadUrl = '/api.php?action=package_latest';
try { $st3 = $pdo->query("SELECT svalue FROM site_settings WHERE skey='app_download_url'"); $v = $st3->fetchColumn(); if ($v) $downloadUrl = $v; } catch (Throwable $e) {}
if ($downloadUrl === '' || stripos($downloadUrl, 'github.com') !== false) $downloadUrl = '/api.php?action=package_latest';
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title><?= $d ? h($d['title']) . ' - 红果短剧' : '短剧不存在 - 红果短剧' ?></title>
<link rel="icon" href="/assets/logo.svg" type="image/svg+xml"/>
<link rel="stylesheet" href="/assets/site.css?v=3"/>
</head>
<body>
<?php if (!$d): ?>
<main class="main subpage"><div class="empty-box"><h1>短剧不存在或已下架</h1><p>去首页看看其他热播短剧吧</p><a class="btn-download" href="/">返回首页</a></div></main>
<?php else: ?>
<div class="detail-hero">
  <div class="detail-backdrop" style="background-image:url('<?= h($d['cover']) ?>')"></div>
  <div class="detail-shade"></div>
  <div class="detail-inner">
    <header class="detail-top"><a class="logo" href="/"><img src="/assets/logo.svg" alt=""/><span>红果短剧</span></a><span style="display:inline-flex;align-items:center;gap:10px"><a class="btn-ghost" href="/watch.php">多人影院</a><a class="btn-ghost" href="/">返回首页</a></span></header>
    <div class="detail-main">
      <img class="detail-poster" src="<?= h($d['cover']) ?>" alt="<?= h($d['title']) ?>"/>
      <div class="detail-info">
        <span class="detail-cat"><?= h($d['category']) ?> · 全<?= intval($d['total_episodes']) ?>集</span>
        <h1><?= h($d['title']) ?></h1>
        <p class="detail-sub"><?= h($d['subtitle']) ?></p>
        <div class="detail-tags"><?php foreach ($d['tags_arr'] as $t): ?><span><?= h($t) ?></span><?php endforeach; ?></div>
        <p class="detail-desc"><?= h($d['description']) ?></p>
        <div class="detail-actions">
          <a class="btn-download big" href="<?= h($downloadUrl) ?>" download><svg viewBox="0 0 24 24" width="20" height="20"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg> 下载客户端看全集</a>
          <a class="btn-ghost big" href="/#download">客户端下载说明</a>
        </div>
        <div class="detail-heat">热度 <?= number_format($d['heat'] / 10000, 1) ?> 万 · 红果短剧热播中</div>
      </div>
    </div>
  </div>
</div>
<main class="main">
  <section class="block">
    <div class="block-head"><h2>选集<span>EPISODES</span></h2><span class="eps-count">全 <?= intval($d['total_episodes']) ?> 集</span></div>
    <div class="ep-grid">
      <?php for ($i = 1; $i <= min(intval($d['total_episodes']), 60); $i++): ?>
      <a class="ep-pill" href="<?= h($downloadUrl) ?>" download title="下载客户端观看第<?= $i ?>集"><?= $i ?></a>
      <?php endfor; ?>
      <?php if (intval($d['total_episodes']) > 60): ?><span class="ep-more">… 共 <?= intval($d['total_episodes']) ?> 集，请在客户端查看完整选集</span><?php endif; ?>
    </div>
    <div class="drama-note">网页端仅提供剧集展示，完整播放与选集请使用红果短剧桌面客户端。</div>
  </section>
  <?php if ($related): ?>
  <section class="block">
    <div class="block-head"><h2>相关推荐<span>YOU MAY LIKE</span></h2></div>
    <div class="grid">
      <?php foreach ($related as $r): ?>
      <a class="d-card" href="/detail.php?id=<?= intval($r['id']) ?>">
        <div class="d-cover"><img loading="lazy" src="<?= h($r['cover']) ?>" alt=""/><span class="d-eps">全<?= intval($r['total_episodes']) ?>集</span></div>
        <div class="d-title"><?= h($r['title']) ?></div>
        <div class="d-tags"><?php foreach (array_slice($r['tags_arr'], 0, 3) as $t): ?><span><?= h($t) ?></span><?php endforeach; ?></div>
      </a>
      <?php endforeach; ?>
    </div>
  </section>
  <?php endif; ?>
</main>
<?php endif; ?>
<footer class="footer"><div class="footer-inner"><div class="f-brand"><img src="/assets/logo.svg" alt=""/><div><b>红果短剧</b><p>免费好剧，尽在红果。本站为个人学习研究用仿制站点，与相关权利方无关联。</p></div></div><div class="f-copy">© <?= date('Y') ?> HongGuo Fan Site</div></div></footer>
<script src="/assets/site.js?v=3"></script>
</body>
</html>