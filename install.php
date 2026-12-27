<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
header('Content-Type: text/plain; charset=utf-8');

$key = $_GET['key'] ?? '';
if ($key === '' || !hash_equals((string)cfg('install_key'), (string)$key)) {
    http_response_code(403);
    echo "forbidden: install key required\n";
    exit;
}

// 安装锁：初始化成功后写 storage/.installed（已被 .gitignore 忽略）；
// 之后即使 install.php 被误传到线上、key 泄露，也不会再次执行建表/种数据/建管理员。
$lockFile = HG_ROOT . '/storage/.installed';
if (is_file($lockFile)) {
    http_response_code(409);
    echo "already installed: storage/.installed exists. Remove the lock file manually only if you really need to re-run.\n";
    exit;
}

$pdo = db();
$sqls = [];

$sqls[] = "CREATE TABLE IF NOT EXISTS admins (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS dramas (
  id INT AUTO_INCREMENT PRIMARY KEY,
  source_series_id VARCHAR(64) DEFAULT '',
  title VARCHAR(160) NOT NULL,
  subtitle VARCHAR(160) DEFAULT '',
  category VARCHAR(40) NOT NULL DEFAULT '真人剧',
  tags VARCHAR(160) DEFAULT '',
  total_episodes INT NOT NULL DEFAULT 60,
  description TEXT,
  cover_url VARCHAR(500) DEFAULT '',
  heat INT NOT NULL DEFAULT 0,
  is_featured TINYINT(1) NOT NULL DEFAULT 0,
  status TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_category (category), INDEX idx_featured (is_featured), INDEX idx_heat (heat)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS devices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  device_id VARCHAR(80) NOT NULL UNIQUE,
  app_version VARCHAR(40) DEFAULT '',
  platform VARCHAR(30) DEFAULT '',
  arch VARCHAR(30) DEFAULT '',
  os_version VARCHAR(120) DEFAULT '',
  hostname VARCHAR(120) DEFAULT '',
  cpu_model VARCHAR(180) DEFAULT '',
  cpu_cores INT DEFAULT 0,
  total_memory BIGINT DEFAULT 0,
  free_memory BIGINT DEFAULT 0,
  screen VARCHAR(80) DEFAULT '',
  locale VARCHAR(40) DEFAULT '',
  timezone VARCHAR(60) DEFAULT '',
  data_dir VARCHAR(300) DEFAULT '',
  last_ip VARCHAR(80) DEFAULT '',
  meta_json TEXT,
  first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_last_seen (last_seen_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS feedbacks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  device_id VARCHAR(80) NOT NULL,
  type VARCHAR(20) NOT NULL DEFAULT 'suggestion',
  title VARCHAR(180) DEFAULT '',
  content TEXT NOT NULL,
  contact VARCHAR(160) DEFAULT '',
  app_version VARCHAR(40) DEFAULT '',
  device_info_json TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  admin_reply TEXT,
  replied_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_device (device_id), INDEX idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS notifications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  content TEXT NOT NULL,
  type VARCHAR(30) NOT NULL DEFAULT 'system',
  target VARCHAR(20) NOT NULL DEFAULT 'all',
  device_id VARCHAR(80) DEFAULT '',
  feedback_id INT DEFAULT NULL,
  link VARCHAR(400) DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_device (device_id), INDEX idx_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id INT NOT NULL,
  device_id VARCHAR(80) NOT NULL,
  read_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (notification_id, device_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS releases (
  id INT AUTO_INCREMENT PRIMARY KEY,
  version VARCHAR(40) NOT NULL,
  notes TEXT,
  package_url VARCHAR(600) NOT NULL,
  sha256 VARCHAR(80) DEFAULT '',
  size_bytes BIGINT DEFAULT 0,
  app_url VARCHAR(600) NOT NULL DEFAULT '',
  app_sha256 VARCHAR(80) NOT NULL DEFAULT '',
  app_size_bytes BIGINT NOT NULL DEFAULT 0,
  app_base VARCHAR(40) NOT NULL DEFAULT '',
  is_latest TINYINT(1) NOT NULL DEFAULT 0,
  published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

$sqls[] = "CREATE TABLE IF NOT EXISTS site_settings (
  skey VARCHAR(80) PRIMARY KEY,
  svalue TEXT,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

foreach ($sqls as $sql) $pdo->exec($sql);

// 初始管理员账号：不再使用内置固定默认密码；未传 admin_pass 时随机生成并只打印这一次
$admin = $pdo->query("SELECT id FROM admins LIMIT 1")->fetch();
if (!$admin) {
    $initPass = trim((string)($_GET['admin_pass'] ?? ''));
    $generated = false;
    if ($initPass === '') {
        $initPass = 'Hg-' . bin2hex(random_bytes(6)) . '!';
        $generated = true;
    }
    if (strlen($initPass) < 8) {
        http_response_code(400);
        echo "admin_pass too short (min 8 chars)\n";
        exit;
    }
    $st = $pdo->prepare("INSERT INTO admins (username, password_hash) VALUES (?, ?)");
    $st->execute(['admin', password_hash($initPass, PASSWORD_BCRYPT)]);
    echo "admin created: admin / {$initPass}" . ($generated ? "  (随机生成，请立即记录并登录后台修改)" : "") . "\n";
}

// 站点设置
$defaults = [
    'site_title' => '红果短剧 - 免费短剧在线看',
    'site_notice' => '海量热门短剧，App 免费高清看全集',
    'app_download_url' => '/api.php?action=package_latest',
];
foreach ($defaults as $k => $v) {
    $st = $pdo->prepare("INSERT IGNORE INTO site_settings (skey, svalue) VALUES (?, ?)");
    $st->execute([$k, $v]);
}

if (intval($pdo->query("SELECT COUNT(*) FROM dramas")->fetchColumn()) === 0) {
    $seed = [
        ['7717711678774709310', '天物觉醒：我能刻印一切魔法', '少年觉醒刻印之力，万物皆可化为己用', '漫剧', '奇幻,奇幻脑洞,时空穿梭', 1000, 'https://p3-novel.byteimg.com/novel-pic/7c52d1329908eca3cc76730a380e0fe9~tplv-shrink:640:0.image', 982000, 1],
        ['7718655454674439230', '凡人百世书第十一季', '凡人百世轮回，执笔改写命运长卷', '漫剧', '玄幻,玄幻仙侠,系统', 200, 'https://p6-novel.byteimg.com/novel-pic/cfda9f0612a1d649c73389fe171aaf40~tplv-shrink:640:0.image', 921000, 1],
        ['7719756167643155480', '万妖图录传第十六季', '收尽天下妖灵，绘就万妖图录', '漫剧', '玄幻,玄幻仙侠,系统', 210, 'https://p6-novel.byteimg.com/novel-pic/65fab4701f29b15e2206e53d37b39ad3~tplv-shrink:640:0.image', 876000, 1],
        ['7720137581140118552', '持械入宋：第十二季', '现代军械师误入大宋，朝堂江湖皆震动', 'AI剧', '古装,朝堂谋略,热血', 142, 'https://p6-novel.byteimg.com/novel-pic/bc7dd0c73318556f14e0a0337bebfe96~tplv-shrink:640:0.image', 812000, 1],
        ['7717982127119141950', '谁让这个文盲修仙的第八季', '别人修仙靠天赋，他修仙全靠离谱运气', '漫剧', '玄幻,玄幻仙侠,势力纷争', 176, 'https://p3-novel.byteimg.com/novel-pic/27098128803fb9e918e0f142a3958fee~tplv-shrink:640:0.image', 794000, 1],
        ['7720108385269468184', '全球终考第四季', '全人类迎来终考，通关才能活下去', '漫剧', '冒险,奇幻脑洞,时空穿梭', 398, 'https://p6-novel.byteimg.com/novel-pic/ff66dabe803329ebba11a1a7b2cc7187~tplv-shrink:640:0.image', 760000, 0],
        ['7720607270081399833', '伪人降临！我是全场唯一预言家第八季', '伪人混入人群，只有他能看穿一切', 'AI剧', '奇幻,奇幻脑洞,高智商', 295, 'https://p3-novel.byteimg.com/novel-pic/f7832f5463dfdf21396ea4520f4a8f2d~tplv-shrink:640:0.image', 738000, 0],
        ['', '闪婚老公动了心', '一纸婚约先婚后爱，冷面老公步步沦陷', '真人剧', '爱情,都市爱情,先婚后爱', 84, '', 698000, 1],
        ['', '不过尔尔', '暗恋成真，兜兜转转还是你', '真人剧', '爱情,都市爱情,暗恋成真', 75, '', 652000, 1],
        ['', '星野昭昭', '日久生情，星光落进她眼里', '真人剧', '爱情,都市爱情,日久生情', 65, '', 611000, 0],
        ['', '与君朝朝赴明月', '替嫁入府，却嫁给了全京城最疼她的人', '真人剧', '爱情,古风爱情,替嫁', 79, '', 588000, 0],
        ['', '后妈养出来的省状元', '继母真心持家，寒门少年逆风翻盘', '真人剧', '家庭,家庭温情,困境突破', 80, '', 542000, 1],
        ['', '假扮乞丐退婚，岂料遇上一生挚爱', '隐藏身份退婚，意外收获真心', '真人剧', '都市,都市玄幻,隐藏实力', 85, '', 521000, 0],
        ['', '七零小媳妇，婆家撑腰步步高', '年代小媳妇被全家宠上天', '真人剧', '爱情,年代爱情,先婚后爱', 83, '', 498000, 0],
        ['', '别惹世子他是剑圣第一季', '废柴世子一剑惊天下', 'AI剧', '古装,江湖武侠,法宝神器', 660, '', 472000, 0],
        ['', '高武世界：最严厉的父亲', '虎爸式教育，把儿子逼成武道天骄', 'AI剧', '都市,人生转折,时空穿梭', 200, '', 449000, 0],
        ['', '大唐憨婿之我姐姐是太子妃第七季', '憨厚女婿纵横朝堂，笑料与爽点齐飞', 'AI剧', '古装,朝堂谋略,正反交锋', 130, '', 432000, 0],
        ['', '八五养娃兴家两相宜', '八五年代带娃创业，日子越过越红火', 'AI剧', '年代,新生成长,奇幻脑洞', 486, '', 408000, 0],
        ['', '全村抢着接我回家', '小村姑娘凭本事带全村致富', '真人剧', '成长,经营奋斗,邻里互助', 79, '', 385000, 0],
        ['', '荣耀归来，这个保镖不好惹第五季', '退役兵王化身保镖，都市暗流涌动', 'AI剧', '都市,经营奋斗,热血', 100, '', 364000, 0],
        ['', '锦年岁月，恰逢良人', '岁月静好，恰逢良人共度余生', '真人剧', '年代,年代创业,年代爱情', 74, '', 342000, 0],
        ['', '摆摊丹医：我靠丹经定风云', '地摊小贩得丹经，一手丹药搅动风云', 'AI剧', '都市,都市玄幻,传承觉醒', 215, '', 328000, 0],
        ['', '豪情在天：我觉醒SSS异能', '觉醒SSS级异能，从此横推一切', 'AI剧', '奇幻,奇幻脑洞,系统', 341, '', 315000, 0],
        ['', '七零满仓过寒冬，我在林场狂炫肉', '林场小日子红红火火，寒冬也能满仓肉', 'AI剧', '年代,年代爱情,奇幻脑洞', 163, '', 296000, 0],
    ];
    $st = $pdo->prepare("INSERT INTO dramas (source_series_id,title,subtitle,category,tags,total_episodes,description,cover_url,heat,is_featured) VALUES (?,?,?,?,?,?,?,?,?,?)");
    foreach ($seed as $r) {
        $desc = $r[2] . '。' . ($r[3] === '漫剧' ? '高燃漫剧' : ($r[3] === 'AI剧' ? 'AI 生成短剧' : '真人短剧')) . '，全 ' . $r[5] . ' 集，红果短剧官网热播中。';
        $st->execute([$r[0], $r[1], $r[2], $r[3], $r[4], $r[5], $desc, $r[6], $r[7], $r[8]]);
    }
    echo "seeded dramas: " . count($seed) . "\n";
}

if (@file_put_contents($lockFile, date('c') . "\n") === false) {
    echo "WARN: 无法写入 storage/.installed，请给 storage/ 写权限后手动创建该文件以启用安装锁\n";
} else {
    echo "lock written: storage/.installed\n";
}

echo "INSTALL_OK\n";