<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: Content-Type');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }

require HG_ROOT . '/watch_api.php';

$action = $_GET['action'] ?? $_POST['action'] ?? '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function normalize_drama($r) {
    return [
        'id' => intval($r['id']),
        'series_id' => $r['source_series_id'] ?: ('site-' . $r['id']),
        'title' => $r['title'],
        'subtitle' => $r['subtitle'],
        'category' => $r['category'],
        'tags' => array_values(array_filter(array_map('trim', explode(',', $r['tags'] ?? '')), fn($x) => $x !== '')),
        'total_episodes' => intval($r['total_episodes']),
        'description' => $r['description'],
        'cover' => cover_of($r),
        'heat' => intval($r['heat']),
        'is_featured' => intval($r['is_featured']),
        'updated_at' => $r['updated_at'] ?? null,
    ];
}

function latest_release($pdo) {
    $rel = $pdo->query("SELECT * FROM releases WHERE is_latest=1 ORDER BY id DESC LIMIT 1")->fetch();
    if (!$rel) $rel = $pdo->query("SELECT * FROM releases ORDER BY id DESC LIMIT 1")->fetch();
    return $rel ?: null;
}

// 更新包不在本站存储：302 跳转到 GitHub 直连或当前可用的加速节点（测速结果按类型缓存 5 分钟）
function package_redirect($url, $cacheKey = 'full') {
    $prefixes = ['https://gh-proxy.org/', 'https://gh-proxy.com/', 'https://ghfast.top/', 'https://ghproxy.net/', 'https://github.moeyy.xyz/', 'https://gh.llkk.cc/', 'https://ghproxy.cfd/', 'https://ghfast.top', ''];
    $cacheFile = rtrim(sys_get_temp_dir(), '/') . '/hg_pkg_redirect_cache_' . preg_replace('/[^a-z0-9_]/i', '', $cacheKey) . '.json';
    $chosen = null;
    $now = time();
    if (is_file($cacheFile)) {
        $c = json_decode((string)@file_get_contents($cacheFile), true);
        if (is_array($c) && isset($c['at'], $c['prefix']) && ($now - intval($c['at']) < 300) && in_array($c['prefix'], $prefixes, true)) $chosen = (string)$c['prefix'];
    }
    if ($chosen === null) {
        $chosen = '';
        if (function_exists('curl_init')) {
            foreach ($prefixes as $prefix) {
                if ($prefix === '') { $chosen = ''; break; }
                $probe = rtrim($prefix, '/') . '/' . ltrim($url, '/');
                $ch = curl_init($probe);
                $got = '';
                curl_setopt_array($ch, [
                    CURLOPT_FOLLOWLOCATION => true,
                    CURLOPT_MAXREDIRS => 3,
                    CURLOPT_CONNECTTIMEOUT => 3,
                    CURLOPT_TIMEOUT => 4,
                    CURLOPT_RANGE => '0-63',
                    CURLOPT_HTTPHEADER => ['User-Agent: HongGuoDesktop-MirrorProbe/1.0'],
                    CURLOPT_WRITEFUNCTION => function ($ch, $data) use (&$got) {
                        $got .= $data;
                        return strlen($got) >= 64 ? 0 : strlen($data);
                    },
                ]);
                curl_exec($ch);
                $code = intval(curl_getinfo($ch, CURLINFO_HTTP_CODE));
                curl_close($ch);
                if (($code === 200 || $code === 206) && strlen($got) > 0) { $chosen = $prefix; break; }
            }
        }
        @file_put_contents($cacheFile, json_encode(['at' => $now, 'prefix' => $chosen]));
    }
    $target = $chosen !== '' ? rtrim($chosen, '/') . '/' . ltrim($url, '/') : $url;
    header('Cache-Control: no-store, no-cache, must-revalidate');
    header('Location: ' . $target, true, 302);
    exit;
}

try {
    if (strpos($action, 'watch_') === 0) { watch_handle($action); }
    switch ($action) {
        case 'home': {
            $pdo = db();
            $featured = $pdo->query("SELECT * FROM dramas WHERE status=1 AND is_featured=1 ORDER BY heat DESC LIMIT 7")->fetchAll();
            $categories = ['真人剧', '漫剧', 'AI剧'];
            $sections = [];
            foreach ($categories as $cat) {
                $st = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND category=? ORDER BY heat DESC LIMIT 10");
                $st->execute([$cat]);
                $sections[] = ['category' => $cat, 'items' => array_map('normalize_drama', $st->fetchAll())];
            }
            $rank = $pdo->query("SELECT * FROM dramas WHERE status=1 ORDER BY heat DESC LIMIT 10")->fetchAll();
            $notice = $pdo->query("SELECT svalue FROM site_settings WHERE skey='site_notice'")->fetchColumn();
            ok_json([
                'site' => ['name' => '红果短剧', 'notice' => $notice ?: '海量热门短剧，App 免费高清看全集'],
                'featured' => array_map('normalize_drama', $featured),
                'sections' => $sections,
                'rank' => array_map('normalize_drama', $rank),
                'total' => intval($pdo->query("SELECT COUNT(*) FROM dramas WHERE status=1")->fetchColumn()),
            ]);
            break;
        }
        case 'drama': {
            $pdo = db();
            $id = intval($_GET['id'] ?? 0);
            $st = $pdo->prepare("SELECT * FROM dramas WHERE id=? AND status=1");
            $st->execute([$id]);
            $d = $st->fetch();
            if (!$d) fail_json('短剧不存在', 404);
            $st2 = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND category=? AND id<>? ORDER BY heat DESC LIMIT 6");
            $st2->execute([$d['category'], $id]);
            ok_json(['drama' => normalize_drama($d), 'related' => array_map('normalize_drama', $st2->fetchAll())]);
            break;
        }
        case 'search': {
            $pdo = db();
            $q = trim($_GET['q'] ?? '');
            if ($q === '') ok_json(['items' => [], 'total' => 0]);
            $like = '%' . $q . '%';
            $st = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND (title LIKE ? OR tags LIKE ? OR category LIKE ? OR description LIKE ?) ORDER BY heat DESC LIMIT 40");
            $st->execute([$like, $like, $like, $like]);
            $items = array_map('normalize_drama', $st->fetchAll());
            ok_json(['items' => $items, 'total' => count($items)]);
            break;
        }
        case 'list': {
            $pdo = db();
            $cat = trim($_GET['category'] ?? '');
            $sort = ($_GET['sort'] ?? '') === 'new' ? 'id DESC' : 'heat DESC';
            if ($cat !== '' && $cat !== '全部') {
                $st = $pdo->prepare("SELECT * FROM dramas WHERE status=1 AND category=? ORDER BY $sort LIMIT 60");
                $st->execute([$cat]);
            } else {
                $st = $pdo->query("SELECT * FROM dramas WHERE status=1 ORDER BY $sort LIMIT 60");
            }
            ok_json(['items' => array_map('normalize_drama', $st->fetchAll())]);
            break;
        }
        case 'update': {
            $pdo = db();
            releases_ensure_app_cols($pdo);
            $rel = latest_release($pdo);
            $originUrl = $rel && $rel['package_url'] ? $rel['package_url'] : '';
            if ($originUrl !== '' && strpos($originUrl, '/') === 0) $originUrl = base_url($originUrl);
            // 客户端统一从本站更新代理下载；本站代理再向 GitHub Release 上游回源，支持 Range 断点探测
            $packageUrl = base_url('/api.php?action=package_latest');
            $ver = $rel ? $rel['version'] : '';
            $notes = $rel ? ($rel['notes'] ?? '') : '';
            $sha = $rel ? ($rel['sha256'] ?? '') : '';
            $size = $rel ? intval($rel['size_bytes']) : 0;
            $published = $rel ? ($rel['published_at'] ?? '') : '';
            $updateAssets = [
                'win-x64' => [
                    'name' => $ver ? ('HongGuoDesktop-' . ltrim($ver, 'v') . '-win-x64.zip') : 'HongGuoDesktop-win-x64.zip',
                    'url' => $packageUrl,
                    'size' => $size,
                    'sha256' => $sha,
                ],
            ];
            $appUrl = $rel ? trim((string)($rel['app_url'] ?? '')) : '';
            $appSha = $rel ? strtolower(trim((string)($rel['app_sha256'] ?? ''))) : '';
            $appSize = $rel ? intval($rel['app_size_bytes'] ?? 0) : 0;
            if ($appUrl !== '' && preg_match('/^[a-f0-9]{64}$/', $appSha)) {
                $updateAssets['win-x64-app'] = [
                    'name' => $ver ? ('HongGuoDesktop-' . ltrim($ver, 'v') . '-win-x64-app.zip') : 'HongGuoDesktop-win-x64-app.zip',
                    'url' => base_url('/api.php?action=package_latest&variant=app'),
                    'origin_url' => preg_match('#^https?://#i', $appUrl) ? $appUrl : '',
                    'size' => $appSize,
                    'sha256' => $appSha,
                    'base' => (string)($rel['app_base'] ?? ''),
                ];
            }
            ok_json([
                'self_hosted' => true,
                'version' => $ver,
                'tag' => $ver ? ('v' . ltrim($ver, 'v')) : '',
                'notes' => $notes,
                'published_at' => $published,
                'package_url' => $packageUrl,
                'origin_url' => $originUrl,
                'sha256' => $sha,
                'size' => $size,
                'repair' => [
                    'available' => $ver !== '' && $packageUrl !== '',
                    'version' => $ver,
                    'package_url' => $packageUrl,
                    'sha256' => $sha,
                    'size' => $size,
                ],
                'assets' => $updateAssets,
            ]);
            break;
        }
        case 'agreement': {
            $pdo = db();
            $st = $pdo->query("SELECT doc_key,title,version,content,updated_at FROM app_documents WHERE doc_key='user_agreement' LIMIT 1");
            $row = $st ? $st->fetch() : null;
            if (!$row) fail_json('服务器尚未配置用户协议', 404);
            ok_json(['agreement' => [
                'doc_key' => $row['doc_key'],
                'title' => $row['title'],
                'version' => intval($row['version']),
                'content' => $row['content'],
                'updated_at' => $row['updated_at'],
            ]]);
            break;
        }
        case 'package_latest': {
            $pdo = db();
            releases_ensure_app_cols($pdo);
            $rel = latest_release($pdo);
            if (!$rel) fail_json('服务器尚未配置更新包', 404);
            $variant = (string)($_GET['variant'] ?? '');
            if ($variant === 'app') {
                $appUrl = trim((string)($rel['app_url'] ?? ''));
                if ($appUrl === '') fail_json('服务器尚未配置应用增量包', 404);
                $url = strpos($appUrl, '/') === 0 ? base_url($appUrl) : $appUrl;
                if (strpos($url, base_url('/api.php')) === 0) fail_json('应用包上游地址不能指向本站接口', 500);
                package_redirect($url, 'app');
            }
            if (!$rel['package_url']) fail_json('服务器尚未配置更新包', 404);
            $url = (string)$rel['package_url'];
            if (strpos($url, '/') === 0) $url = base_url($url);
            if (strpos($url, base_url('/api.php')) === 0) fail_json('更新包上游地址不能指向本站接口', 500);
            package_redirect($url, 'full');
        }
        case 'device': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $pdo = db();
            $in = body_json();
            $deviceId = trim((string)($in['device_id'] ?? ''));
            if ($deviceId === '' || strlen($deviceId) > 80) fail_json('device_id 无效');
            // 公开写入接口限流：同一设备 5 秒内最多 2 次，同一 IP 10 分钟最多 120 次
            $rlDev = rate_limit_take('device_dev', $deviceId, 2, 5, 5);
            if ($rlDev > 0) fail_json('上报过于频繁，请稍后再试', 429, ['retry_ms' => min($rlDev, 30) * 1000]);
            $rlIp = rate_limit_take('device_ip', client_ip(), 120, 600, 60);
            if ($rlIp > 0) fail_json('请求过于频繁，请稍后再试', 429, ['retry_ms' => min($rlIp, 60) * 1000]);
            $meta = is_array($in['meta'] ?? null) ? $in['meta'] : [];
            $runtime = is_array($in['runtime'] ?? null) ? $in['runtime'] : null;
            // use_increment 仅在客户端本次启动后的首次成功注册时置 1，心跳上报为 0，用于统计累计使用次数
            $useIncrement = !empty($in['use_increment']) ? 1 : 0;
            $st = $pdo->prepare("INSERT INTO devices (device_id, app_version, platform, arch, os_version, hostname, cpu_model, cpu_cores, total_memory, free_memory, screen, locale, timezone, data_dir, last_ip, meta_json, runtime_json, launch_count, first_seen_at, last_seen_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),NOW())
                ON DUPLICATE KEY UPDATE app_version=VALUES(app_version), platform=VALUES(platform), arch=VALUES(arch), os_version=VALUES(os_version),
                hostname=VALUES(hostname), cpu_model=VALUES(cpu_model), cpu_cores=VALUES(cpu_cores), total_memory=VALUES(total_memory), free_memory=VALUES(free_memory),
                screen=VALUES(screen), locale=VALUES(locale), timezone=VALUES(timezone), data_dir=VALUES(data_dir), last_ip=VALUES(last_ip), meta_json=VALUES(meta_json), runtime_json=VALUES(runtime_json),
                launch_count=launch_count+VALUES(launch_count), last_seen_at=NOW()");
            $st->execute([
                $deviceId,
                substr((string)($in['app_version'] ?? ''), 0, 40),
                substr((string)($in['platform'] ?? ''), 0, 30),
                substr((string)($in['arch'] ?? ''), 0, 30),
                substr((string)($in['os_version'] ?? ''), 0, 120),
                substr((string)($in['hostname'] ?? ''), 0, 120),
                substr((string)($in['cpu_model'] ?? ''), 0, 180),
                intval($in['cpu_cores'] ?? 0),
                intval($in['total_memory'] ?? 0),
                intval($in['free_memory'] ?? 0),
                substr((string)($in['screen'] ?? ''), 0, 80),
                substr((string)($in['locale'] ?? ''), 0, 40),
                substr((string)($in['timezone'] ?? ''), 0, 60),
                substr((string)($in['data_dir'] ?? ''), 0, 300),
                client_ip(),
                json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE),
                $runtime !== null ? json_encode($runtime, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) : null,
                $useIncrement,
            ]);
            $cst = $pdo->prepare("SELECT launch_count FROM devices WHERE device_id=? LIMIT 1");
            $cst->execute([$deviceId]);
            ok_json(['device_id' => $deviceId, 'registered' => true, 'launch_count' => intval($cst->fetchColumn())]);
            break;
        }
        case 'feedback': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $pdo = db();
            $in = body_json();
            $deviceId = trim((string)($in['device_id'] ?? ''));
            $content = trim((string)($in['content'] ?? ''));
            if ($deviceId === '') fail_json('缺少 device_id');
            if (mb_strlen($content) < 2) fail_json('反馈内容至少 2 个字');
            if (mb_strlen($content) > 3000) fail_json('反馈内容过长（最多 3000 字）');
            // 公开写入接口限流：同一设备 10 分钟最多 2 条反馈，同一 IP 10 分钟最多 5 条
            $rlDev = rate_limit_take('fb_dev', $deviceId, 2, 600, 600);
            if ($rlDev > 0) fail_json('反馈提交过于频繁，请 ' . max(1, (int)ceil($rlDev / 60)) . ' 分钟后再试', 429, ['retry_after' => $rlDev]);
            $rlIp = rate_limit_take('fb_ip', client_ip(), 5, 600, 600);
            if ($rlIp > 0) fail_json('反馈提交过于频繁，请稍后再试', 429, ['retry_after' => $rlIp]);
            $type = in_array($in['type'] ?? '', ['bug', 'suggestion', 'other'], true) ? $in['type'] : 'suggestion';
            $title = trim((string)($in['title'] ?? ''));
            if ($title === '') $title = mb_substr($content, 0, 36);
            $deviceInfo = is_array($in['device_info'] ?? null) ? $in['device_info'] : [];
            $sendFull = !empty($in['send_full_device']) && is_array($in['full_device'] ?? null) ? 1 : 0;
            $fullDevice = $sendFull ? $in['full_device'] : null;
            $logsText = is_string($in['recent_logs'] ?? null) ? (string)$in['recent_logs'] : '';
            if (strlen($logsText) > 800000) {
                $logsText = substr($logsText, 0, 800000) . "\n[日志过长，已截断]";
            }
            $sendLogs = !empty($in['send_recent_logs']) && $logsText !== '' ? 1 : 0;
            $st = $pdo->prepare("INSERT INTO feedbacks (device_id,type,title,content,contact,app_version,device_info_json,send_full_device,send_recent_logs,full_device_json,logs_text,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'open',NOW())");
            $st->execute([
                $deviceId, $type, mb_substr($title, 0, 160), $content,
                mb_substr(trim((string)($in['contact'] ?? '')), 0, 160),
                substr((string)($in['app_version'] ?? ''), 0, 40),
                json_encode($deviceInfo, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE),
                $sendFull,
                $sendLogs,
                $sendFull ? json_encode($fullDevice, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) : null,
                $sendLogs ? $logsText : null,
            ]);
            $id = intval($pdo->lastInsertId());
            // 确认通知：让客户端铃铛立即看到工单已受理
            $nst = $pdo->prepare("INSERT INTO notifications (title,content,type,target,device_id,feedback_id,created_at) VALUES (?,?,?,?,?,?,NOW())");
            $snippet = rtrim(mb_substr($content, 0, 80), " 。，,.!！?？");
            $nst->execute(['问题反馈已收到', '我们已收到你的反馈：' . $snippet . '。处理进展与回复会通过本通知告知你。', 'system', 'device', $deviceId, $id]);
            ok_json(['id' => $id, 'status' => 'open', 'message' => '反馈已提交，感谢你的建议']);
            break;
        }
        case 'feedback_list': {
            $pdo = db();
            $deviceId = trim((string)($_GET['device_id'] ?? ''));
            if ($deviceId === '') fail_json('缺少 device_id');
            $st = $pdo->prepare("SELECT id,type,title,content,contact,status,admin_reply,replied_at,created_at FROM feedbacks WHERE device_id=? ORDER BY id DESC LIMIT 50");
            $st->execute([$deviceId]);
            $items = [];
            foreach ($st->fetchAll() as $r) {
                $items[] = [
                    'id' => intval($r['id']), 'type' => $r['type'], 'title' => $r['title'], 'content' => $r['content'],
                    'contact' => $r['contact'], 'status' => $r['status'], 'reply' => $r['admin_reply'],
                    'replied_at' => $r['replied_at'], 'created_at' => $r['created_at'],
                ];
            }
            ok_json(['items' => $items]);
            break;
        }
        case 'notifications': {
            $pdo = db();
            $deviceId = trim((string)($_GET['device_id'] ?? ''));
            if ($deviceId === '') fail_json('缺少 device_id');
            $st = $pdo->prepare("SELECT n.id,n.title,n.content,n.type,n.link,n.feedback_id,n.created_at,
                    (SELECT read_at FROM notification_reads r WHERE r.notification_id=n.id AND r.device_id=? LIMIT 1) AS read_at
                FROM notifications n
                WHERE n.is_active=1 AND (n.target='all' OR (n.target='device' AND n.device_id=?))
                ORDER BY n.id DESC LIMIT 80");
            $st->execute([$deviceId, $deviceId]);
            $items = [];
            $unread = 0;
            foreach ($st->fetchAll() as $r) {
                if (!$r['read_at']) $unread++;
                $items[] = [
                    'id' => intval($r['id']), 'title' => $r['title'], 'content' => $r['content'], 'type' => $r['type'],
                    'link' => $r['link'], 'feedback_id' => $r['feedback_id'] ? intval($r['feedback_id']) : null,
                    'created_at' => $r['created_at'], 'read_at' => $r['read_at'],
                ];
            }
            ok_json(['items' => $items, 'unread' => $unread]);
            break;
        }
        case 'read': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $pdo = db();
            $in = body_json();
            $deviceId = trim((string)($in['device_id'] ?? ''));
            if ($deviceId === '') fail_json('缺少 device_id');
            $id = intval($in['id'] ?? 0);
            if ($id > 0) {
                $st = $pdo->prepare("INSERT IGNORE INTO notification_reads (notification_id,device_id,read_at) SELECT id,?,NOW() FROM notifications WHERE id=? AND is_active=1 AND (target='all' OR device_id=?)");
                $st->execute([$deviceId, $id, $deviceId]);
            } else {
                $st = $pdo->prepare("INSERT IGNORE INTO notification_reads (notification_id,device_id,read_at) SELECT id,?,NOW() FROM notifications WHERE is_active=1 AND (target='all' OR device_id=?)");
                $st->execute([$deviceId, $deviceId]);
            }
            ok_json(['updated' => $st->rowCount()]);
            break;
        }
        default:
            fail_json('未知接口: ' . $action, 404);
    }
} catch (Throwable $e) {
    fail_json('服务器错误：' . $e->getMessage(), 500);
}