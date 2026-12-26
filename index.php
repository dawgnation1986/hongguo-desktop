<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
$pdo = db();
$tab = $_GET['tab'] ?? 'home';
$q = trim((string)($_GET['q'] ?? ''));
$cat = trim((string)($_GET['cat'] ?? '全部'));

function site_setting($pdo, $key, $default = '') {
    try {
        $st = $pdo->prepare("SELECT svalue FROM site_settings WHERE skey=?");
        $st->execute([$key]);
        $v = $st->fetchColumn();
        return $v !== false ? $v : $default;
    } catch (Throwable $e) { return $default; }
}

function norm($r) {
    $r['tags_arr'] = array_values(array_filter(array_map('trim', explode(',', $r['tags'] ?? '')), fn($x) => $x !== ''));
    $r['cover'] = cover_of($r);
    return $r;
}

try {
    $featured = array_map('norm', $pdo->query("SELECT * FROM dramas WHERE status=1 AND is_featured=1 ORDER BY heat DESC LIMIT 7")->fetchAll());
    $sections = [];
    foreach (['真人剧', '漫剧', 'AI剧'] as $c) {
        $st = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND category=? ORDER BY heat DESC LIMIT 10");
        $st->execute([$c]);
        $sections[$c] = array_map('norm', $st->fetchAll());
    }
    $rank = array_map('norm', $pdo->query("SELECT * FROM dramas WHERE status=1 ORDER BY heat DESC LIMIT 10")->fetchAll());
    $all = array_map('norm', $pdo->query("SELECT * FROM dramas WHERE status=1 ORDER BY heat DESC LIMIT 60")->fetchAll());
    $total = intval($pdo->query("SELECT COUNT(*) FROM dramas WHERE status=1")->fetchColumn());
    $searchItems = [];
    if ($q !== '') {
        $like = '%' . $q . '%';
        $st = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND (title LIKE ? OR tags LIKE ? OR category LIKE ? OR description LIKE ?) ORDER BY heat DESC LIMIT 60");
        $st->execute([$like, $like, $like, $like]);
        $searchItems = array_map('norm', $st->fetchAll());
    }
    $dbOk = true;
} catch (Throwable $e) {
    $dbOk = false;
    $dbError = $e->getMessage();
    $featured = []; $sections = []; $rank = []; $all = []; $searchItems = []; $total = 0;
}
$notice = $dbOk ? site_setting($pdo, 'site_notice', '海量热门短剧，App 免费高清看全集') : '';
$downloadUrl = $dbOk ? site_setting($pdo, 'app_download_url', '/api.php?action=package_latest') : '/api.php?action=package_latest';
if ($downloadUrl === '' || stripos($downloadUrl, 'github.com') !== false) $downloadUrl = '/api.php?action=package_latest';
$siteTitle = $dbOk ? site_setting($pdo, 'site_title', '红果短剧 - 免费短剧在线看') : '红果短剧';

function card_html($d, $rankNo = 0) {
    $tags = array_slice($d['tags_arr'] ?? [], 0, 3);
    $tagHtml = '';
    foreach ($tags as $t) $tagHtml .= '<span>' . h($t) . '</span>';
    $rank = $rankNo ? '<span class="rank-no' . ($rankNo <= 3 ? ' top' : '') . '">' . $rankNo . '</span>' : '';
    return '<a class="d-card" href="/detail.php?id=' . intval($d['id']) . '">'
        . '<div class="d-cover">' . $rank . '<img loading="lazy" src="' . h($d['cover']) . '" alt="' . h($d['title']) . '" onerror="this.classList.add(\'img-fail\')"/>'
        . '<span class="d-eps">全' . intval($d['total_episodes']) . '集</span>'
        . '<span class="d-play"><svg viewBox="0 0 24 24" width="24" height="24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></span></div>'
        . '<div class="d-title">' . h($d['title']) . '</div>'
        . '<div class="d-tags">' . $tagHtml . '</div></a>';
}
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title><?= h($siteTitle) ?></title>
<meta name="description" content="红果短剧剧集合集，免费短剧在线看，热门真人剧、漫剧、AI 剧高清看全集。"/>
<link rel="icon" href="/assets/logo.svg" type="image/svg+xml"/>
<link rel="stylesheet" href="/assets/site.css?v=3"/>
</head>
<body class="tab-<?= h($tab) ?>">
<header class="topbar" id="topbar">
  <div class="topbar-inner">
    <a class="logo" href="/" aria-label="红果短剧">
      <img src="/assets/logo.svg" alt=""/>
      <span>红果短剧</span>
    </a>
    <nav class="nav">
      <a class="<?= $tab === 'home' ? 'active' : '' ?>" href="/">首页</a>
      <a class="<?= $tab === 'category' ? 'active' : '' ?>" href="/?tab=category">分类</a>
      <a class="<?= $tab === 'rank' ? 'active' : '' ?>" href="/?tab=rank">榜单</a>
      <a href="/?tab=category&cat=真人剧">真人剧</a>
      <a href="/?tab=category&cat=漫剧">漫剧</a>
      <a href="/?tab=category&cat=AI剧">AI剧</a>
      <a href="/watch.php">多人影院</a>
      <a href="/#download">下载App</a>
    </nav>
    <form class="search" action="/" method="get">
      <input type="hidden" name="tab" value="search"/>
      <input type="text" name="q" value="<?= h($q) ?>" placeholder="搜索短剧、题材、演员" autocomplete="off"/>
      <button type="submit" aria-label="搜索"><svg viewBox="0 0 24 24" width="18" height="18"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2" fill="none"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2"/></svg></button>
    </form>
    <div class="top-actions">
      <a class="top-login" href="/admin.php">登录</a>
      <a class="top-admin" href="/admin.php">管理后台</a>
      <a class="btn-download small" href="<?= h($downloadUrl) ?>" download>下载App</a>
    </div>
    <button class="mobile-menu" id="mobileMenu" aria-label="菜单">☰</button>
  </div>
</header>

<?php if ($tab === 'home'): ?>
<?php $heroItems = array_slice($featured, 0, 6); ?>
<section class="hero-stage" id="heroStage">
  <div class="hero" id="hero">
    <div class="hero-bg" id="heroBg">
      <?php foreach ($all as $f): ?><img src="<?= h($f['cover']) ?>" alt="" loading="lazy"/> <?php endforeach; ?>
    </div>
    <div class="hero-shade" id="heroShade"></div>
    <div class="hero-center" id="heroCenter">
      <div class="hero-brand"><img src="/assets/logo.svg" alt=""/><span>红果短剧</span></div>
      <h1>免费好剧　尽在红果</h1>
      <p class="hero-notice"><?= h($notice) ?></p>
      <div class="hero-actions">
        <a class="btn-download big" href="<?= h($downloadUrl) ?>" download>下载红果短剧App</a>
        <a class="btn-ghost big" href="/?tab=category">浏览全部短剧</a>
      </div>
      <a class="scroll-hint" id="scrollHint" href="#feed"><span>滑动查看更多短剧</span><i></i></a>
    </div>
    <div class="poster-fan" id="posterFan">
      <?php foreach ($heroItems as $i => $f): ?>
        <a class="fan-card fan-<?= $i ?>" href="/detail.php?id=<?= intval($f['id']) ?>" aria-label="<?= h($f['title']) ?>">
          <div class="fan-poster">
            <img src="<?= h($f['cover']) ?>" alt="<?= h($f['title']) ?>"/>
            <span class="fan-eps">全<?= intval($f['total_episodes']) ?>集</span>
          </div>
          <div class="fan-meta">
            <div class="fan-title"><?= h($f['title']) ?></div>
            <div class="fan-tags"><?php foreach (array_slice($f['tags_arr'], 0, 3) as $t): ?><span><?= h($t) ?></span><?php endforeach; ?></div>
          </div>
        </a>
      <?php endforeach; ?>
    </div>
  </div>
</section>

<main class="main" id="feed">
  <section class="block">
    <div class="block-head">
      <h2>热播短剧<span>HOT DRAMA</span></h2>
      <a href="/?tab=category">查看全部 ›</a>
    </div>
    <div class="grid">
      <?php foreach ($all as $i => $d): if ($i >= 12) break; echo card_html($d); endforeach; ?>
    </div>
  </section>

  <section class="block split">
    <div class="rank-col">
      <div class="block-head"><h2>热播榜<span>RANKING</span></h2><a href="/?tab=rank">完整榜单 ›</a></div>
      <div class="rank-list">
        <?php foreach (array_slice($rank, 0, 8) as $i => $d): ?>
        <a class="rank-row" href="/detail.php?id=<?= intval($d['id']) ?>">
          <span class="rank-num<?= $i < 3 ? ' hot' : '' ?>"><?= $i + 1 ?></span>
          <img src="<?= h($d['cover']) ?>" alt=""/>
          <div class="rank-info"><div class="rank-title"><?= h($d['title']) ?></div><div class="rank-meta"><?= h($d['category']) ?> · 全<?= intval($d['total_episodes']) ?>集</div></div>
          <span class="rank-heat"><?= number_format($d['heat'] / 10000, 1) ?>万热度</span>
        </a>
        <?php endforeach; ?>
      </div>
    </div>
    <div class="category-col">
      <div class="block-head"><h2>按分类找剧<span>CATEGORIES</span></h2></div>
      <div class="cat-grid">
        <a href="/?tab=category&cat=真人剧" class="cat-tile c1"><b>真人剧</b><span>都市情感 · 古装爱情</span></a>
        <a href="/?tab=category&cat=漫剧" class="cat-tile c2"><b>漫剧</b><span>玄幻仙侠 · 奇幻脑洞</span></a>
        <a href="/?tab=category&cat=AI剧" class="cat-tile c3"><b>AI 剧</b><span>古装谋略 · 年代热血</span></a>
        <a href="/?tab=category&cat=全部" class="cat-tile c4"><b>全部短剧</b><span>共 <?= $total ?> 部热播</span></a>
      </div>
    </div>
  </section>

  <?php foreach ($sections as $catName => $items): ?>
  <section class="block">
    <div class="block-head"><h2>热播<?= h($catName) ?><span><?= $catName === '真人剧' ? 'REAL DRAMA' : ($catName === '漫剧' ? 'COMIC DRAMA' : 'AI DRAMA') ?></span></h2><a href="/?tab=category&cat=<?= urlencode($catName) ?>">查看全部 ›</a></div>
    <div class="grid"><?php foreach ($items as $d) echo card_html($d); ?></div>
  </section>
  <?php endforeach; ?>

  <section class="download-cta" id="download">
    <div class="cta-glow"></div>
    <div class="cta-text">
      <span class="cta-badge">Windows 桌面客户端</span>
      <h2>海量热门短剧，App 免费高清看全集</h2>
      <p>沉浸暗场刷剧、完整分集、云端收藏与观看进度同步、弹幕评论、离线下载、自动更新与通知反馈，一套客户端全搞定。</p>
      <div class="cta-actions">
        <a class="btn-download big" href="<?= h($downloadUrl) ?>" download>立即下载 Windows 版</a>
        <a class="btn-ghost big" href="/admin.php">进入管理后台</a>
      </div>
      <div class="cta-stats"><span><b><?= $total ?>+</b> 热播短剧</span><span><b>3</b> 大频道</span><span><b>免费</b> 高清观看</span></div>
    </div>
    <a class="cta-qr" href="/pc.php" target="_blank" rel="noopener" aria-label="打开手机专属页面">
      <img src="/assets/qr.png?v=2" alt="扫码打开手机专属页面"/>
      <span>扫码打开手机专属页面</span>
    </a>
  </section>
</main>
<?php elseif ($tab === 'category'): ?>
<main class="main subpage">
  <div class="subhead"><h1>分类浏览</h1><p>按频道筛选你喜欢的短剧</p></div>
  <div class="chips">
    <?php foreach (['全部', '真人剧', '漫剧', 'AI剧'] as $c): ?>
      <a class="chip <?= $cat === $c ? 'active' : '' ?>" href="/?tab=category&cat=<?= urlencode($c) ?>"><?= h($c) ?></a>
    <?php endforeach; ?>
  </div>
  <?php $filtered = $cat === '全部' ? $all : array_values(array_filter($all, fn($d) => $d['category'] === $cat)); ?>
  <div class="grid wide"><?php foreach ($filtered as $d) echo card_html($d); ?></div>
  <?php if (!$filtered): ?><p class="empty">该分类暂无短剧</p><?php endif; ?>
</main>
<?php elseif ($tab === 'rank'): ?>
<main class="main subpage">
  <div class="subhead"><h1>热播榜单</h1><p>实时热度排行，看看大家都在追什么</p></div>
  <div class="rank-list full">
    <?php foreach ($rank as $i => $d): ?>
    <a class="rank-row" href="/detail.php?id=<?= intval($d['id']) ?>">
      <span class="rank-num<?= $i < 3 ? ' hot' : '' ?>"><?= $i + 1 ?></span>
      <img src="<?= h($d['cover']) ?>" alt=""/>
      <div class="rank-info"><div class="rank-title"><?= h($d['title']) ?></div><div class="rank-meta"><?= h($d['category']) ?> · 全<?= intval($d['total_episodes']) ?>集 · <?= h(implode(' / ', array_slice($d['tags_arr'], 0, 3))) ?></div></div>
      <span class="rank-heat"><?= number_format($d['heat'] / 10000, 1) ?>万热度</span>
    </a>
    <?php endforeach; ?>
  </div>
</main>
<?php elseif ($tab === 'search'): ?>
<main class="main subpage">
  <div class="subhead"><h1>搜索结果</h1><p>关键词「<?= h($q) ?>」，共找到 <?= count($searchItems) ?> 部短剧</p></div>
  <div class="grid wide"><?php foreach ($searchItems as $d) echo card_html($d); ?></div>
  <?php if (!$searchItems): ?><div class="empty-box"><p>没有找到相关短剧，换个关键词试试</p><a class="btn-download" href="/">返回首页</a></div><?php endif; ?>
</main>
<?php endif; ?>

<footer class="footer">
  <div class="footer-inner">
    <div class="f-brand"><img src="/assets/logo.svg" alt=""/><div><b>红果短剧</b><p>免费好剧，尽在红果。本站为个人学习研究用仿制站点，与相关权利方无关联。</p></div></div>
    <div class="f-links"><a href="/">首页</a><a href="/?tab=rank">热播榜</a><a href="/admin.php">管理后台</a><a href="/api.php?action=update">客户端更新接口</a></div>
    <div class="f-copy">© <?= date('Y') ?> HongGuo Fan Site · Powered by PHP + MySQL</div>
  </div>
</footer>
<script src="/assets/site.js?v=3"></script>
</body>
</html>