<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $pdo = db();
    if ($action === 'login') {
        if ($method !== 'POST') fail_json('POST required', 405);
        $in = body_json();
        $username = trim((string)($in['username'] ?? ''));
        $password = (string)($in['password'] ?? '');
        $rlKey = client_ip() . '|' . strtolower($username);
        $wait = login_guard('admin_login', $rlKey, 5, 900, 900);
        if ($wait > 0) fail_json('登录失败次数过多，请 ' . max(1, (int)ceil($wait / 60)) . ' 分钟后再试', 429, ['retry_after' => $wait]);
        $st = $pdo->prepare("SELECT * FROM admins WHERE username=? LIMIT 1");
        $st->execute([$username]);
        $admin = $st->fetch();
        if (!$admin || !password_verify($password, $admin['password_hash'])) {
            login_fail('admin_login', $rlKey, 5, 900, 900);
            usleep(250000);
            fail_json('账号或密码错误', 401);
        }
        login_clear('admin_login', $rlKey);
        admin_bootstrap();
        session_regenerate_id(true);
        $_SESSION['admin_id'] = intval($admin['id']);
        $_SESSION['admin_name'] = $admin['username'];
        ok_json(['admin' => ['id' => intval($admin['id']), 'username' => $admin['username']]]);
    }
    if ($action === 'logout') {
        admin_bootstrap();
        $_SESSION = [];
        session_destroy();
        ok_json([]);
    }
    if ($action === 'me') {
        admin_bootstrap();
        if (empty($_SESSION['admin_id'])) ok_json(['loggedIn' => false]);
        ok_json(['loggedIn' => true, 'username' => $_SESSION['admin_name'] ?? 'admin']);
    }

    $adminId = admin_require();

    switch ($action) {
        case 'dashboard': {
            $counts = [
                'dramas' => intval($pdo->query("SELECT COUNT(*) FROM dramas")->fetchColumn()),
                'devices' => intval($pdo->query("SELECT COUNT(*) FROM devices")->fetchColumn()),
                'devices_today' => intval($pdo->query("SELECT COUNT(*) FROM devices WHERE DATE(last_seen_at)=CURDATE()")->fetchColumn()),
                'feedback_total' => intval($pdo->query("SELECT COUNT(*) FROM feedbacks")->fetchColumn()),
                'feedback_open' => intval($pdo->query("SELECT COUNT(*) FROM feedbacks WHERE status='open'")->fetchColumn()),
                'notifications' => intval($pdo->query("SELECT COUNT(*) FROM notifications")->fetchColumn()),
            ];
            $recentDevices = $pdo->query("SELECT device_id,app_version,platform,os_version,hostname,last_ip,last_seen_at FROM devices ORDER BY last_seen_at DESC LIMIT 6")->fetchAll();
            $recentFeedbacks = $pdo->query("SELECT id,device_id,type,title,status,created_at FROM feedbacks ORDER BY id DESC LIMIT 6")->fetchAll();
            $days = [];
            for ($i = 6; $i >= 0; $i--) {
                $d = date('Y-m-d', strtotime("-$i day"));
                $st = $pdo->prepare("SELECT COUNT(DISTINCT device_id) FROM devices WHERE DATE(last_seen_at)=?");
                $st->execute([$d]);
                $days[] = ['date' => $d, 'count' => intval($st->fetchColumn())];
            }
            $release = $pdo->query("SELECT version,is_latest,published_at FROM releases ORDER BY is_latest DESC, id DESC LIMIT 1")->fetch();
            ok_json(['counts' => $counts, 'recentDevices' => $recentDevices, 'recentFeedbacks' => $recentFeedbacks, 'activeTrend' => $days, 'latestRelease' => $release ?: null]);
            break;
        }
        case 'dramas': {
            $items = $pdo->query("SELECT * FROM dramas ORDER BY is_featured DESC, heat DESC, id DESC")->fetchAll();
            foreach ($items as &$it) $it['cover'] = cover_of($it);
            ok_json(['items' => $items]);
            break;
        }
        case 'save_drama': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            $fields = [
                trim((string)($in['title'] ?? '')),
                trim((string)($in['subtitle'] ?? '')),
                trim((string)($in['category'] ?? '真人剧')) ?: '真人剧',
                trim((string)($in['tags'] ?? '')),
                max(1, intval($in['total_episodes'] ?? 60)),
                trim((string)($in['description'] ?? '')),
                trim((string)($in['cover_url'] ?? '')),
                max(0, intval($in['heat'] ?? 0)),
                !empty($in['is_featured']) ? 1 : 0,
                !empty($in['status']) ? 1 : 0,
                trim((string)($in['source_series_id'] ?? '')),
            ];
            if ($fields[0] === '') fail_json('短剧标题不能为空');
            if ($id > 0) {
                $sql = "UPDATE dramas SET title=?,subtitle=?,category=?,tags=?,total_episodes=?,description=?,cover_url=?,heat=?,is_featured=?,status=?,source_series_id=? WHERE id=?";
                $st = $pdo->prepare($sql);
                $st->execute(array_merge($fields, [$id]));
                ok_json(['id' => $id, 'message' => '已保存']);
            } else {
                $sql = "INSERT INTO dramas (title,subtitle,category,tags,total_episodes,description,cover_url,heat,is_featured,status,source_series_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)";
                $st = $pdo->prepare($sql);
                $st->execute($fields);
                ok_json(['id' => intval($pdo->lastInsertId()), 'message' => '已新增']);
            }
            break;
        }
        case 'delete_drama': {
            $in = body_json();
            $id = intval($in['id'] ?? $_POST['id'] ?? 0);
            if ($id <= 0) fail_json('id 无效');
            $pdo->prepare("DELETE FROM dramas WHERE id=?")->execute([$id]);
            ok_json(['message' => '已删除']);
            break;
        }
        case 'devices': {
            $q = trim((string)($_GET['q'] ?? ''));
            if ($q !== '') {
                $like = '%' . $q . '%';
                $st = $pdo->prepare("SELECT * FROM devices WHERE device_id LIKE ? OR hostname LIKE ? OR os_version LIKE ? OR app_version LIKE ? OR last_ip LIKE ? ORDER BY last_seen_at DESC LIMIT 300");
                $st->execute([$like, $like, $like, $like, $like]);
            } else {
                $st = $pdo->query("SELECT * FROM devices ORDER BY last_seen_at DESC LIMIT 300");
            }
            $items = $st->fetchAll();
            foreach ($items as &$it) {
                $it['meta'] = json_decode($it['meta_json'] ?: '{}', true);
                $it['runtime'] = json_decode($it['runtime_json'] ?: '{}', true);
                $it['launch_count'] = intval($it['launch_count'] ?? 0);
                unset($it['meta_json'], $it['runtime_json']);
            }
            ok_json(['items' => $items]);
            break;
        }
        case 'delete_device': {
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            if ($id <= 0) fail_json('id 无效');
            $pdo->prepare("DELETE FROM devices WHERE id=?")->execute([$id]);
            ok_json(['message' => '已删除']);
            break;
        }
        case 'feedbacks': {
            $status = trim((string)($_GET['status'] ?? ''));
            if ($status !== '') {
                $st = $pdo->prepare("SELECT * FROM feedbacks WHERE status=? ORDER BY id DESC LIMIT 300");
                $st->execute([$status]);
            } else {
                $st = $pdo->query("SELECT * FROM feedbacks ORDER BY id DESC LIMIT 300");
            }
            $items = $st->fetchAll();
            foreach ($items as &$it) {
                $it['device_info'] = json_decode($it['device_info_json'] ?: '{}', true);
                $it['full_device'] = json_decode($it['full_device_json'] ?: 'null', true);
                $it['send_full_device'] = intval($it['send_full_device'] ?? 0);
                $it['send_recent_logs'] = intval($it['send_recent_logs'] ?? 0);
                $it['logs'] = $it['logs_text'] ?? '';
                unset($it['device_info_json'], $it['full_device_json'], $it['logs_text']);
            }
            ok_json(['items' => $items]);
            break;
        }
        case 'reply_feedback': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            $reply = trim((string)($in['reply'] ?? ''));
            $status = in_array($in['status'] ?? '', ['open', 'processing', 'resolved'], true) ? $in['status'] : 'resolved';
            if ($id <= 0) fail_json('工单 ID 无效');
            if ($reply === '') fail_json('回复内容不能为空');
            $st = $pdo->prepare("SELECT * FROM feedbacks WHERE id=?");
            $st->execute([$id]);
            $fb = $st->fetch();
            if (!$fb) fail_json('工单不存在', 404);
            $pdo->prepare("UPDATE feedbacks SET admin_reply=?, status=?, replied_at=NOW() WHERE id=?")->execute([$reply, $status, $id]);
            $title = '反馈回复 · ' . $fb['title'];
            $content = '关于你的反馈「' . mb_substr($fb['content'], 0, 60) . '」：' . $reply;
            $nst = $pdo->prepare("INSERT INTO notifications (title,content,type,target,device_id,feedback_id,created_at) VALUES (?,?,?,?,?,?,NOW())");
            $nst->execute([$title, $content, 'feedback_reply', 'device', $fb['device_id'], $id]);
            ok_json(['message' => '回复已发送，App 铃铛会收到通知', 'notification_id' => intval($pdo->lastInsertId())]);
            break;
        }
        case 'notifications': {
            $st = $pdo->query("SELECT n.*, (SELECT COUNT(*) FROM notification_reads r WHERE r.notification_id=n.id) AS read_count FROM notifications n ORDER BY n.id DESC LIMIT 200");
            ok_json(['items' => $st->fetchAll()]);
            break;
        }
        case 'send_notification': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $in = body_json();
            $title = trim((string)($in['title'] ?? ''));
            $content = trim((string)($in['content'] ?? ''));
            $type = in_array($in['type'] ?? '', ['system', 'update', 'activity', 'maintenance'], true) ? $in['type'] : 'system';
            $target = ($in['target'] ?? 'all') === 'device' ? 'device' : 'all';
            $deviceId = trim((string)($in['device_id'] ?? ''));
            $link = trim((string)($in['link'] ?? ''));
            if ($title === '' || $content === '') fail_json('标题和内容不能为空');
            if ($target === 'device' && $deviceId === '') fail_json('定向通知必须填写设备 ID');
            $st = $pdo->prepare("INSERT INTO notifications (title,content,type,target,device_id,link,is_active,created_at) VALUES (?,?,?,?,?,?,1,NOW())");
            $st->execute([$title, $content, $type, $target, $target === 'device' ? $deviceId : '', $link]);
            ok_json(['id' => intval($pdo->lastInsertId()), 'message' => '通知已发布']);
            break;
        }
        case 'delete_notification': {
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            if ($id <= 0) fail_json('id 无效');
            $pdo->prepare("DELETE FROM notifications WHERE id=?")->execute([$id]);
            $pdo->prepare("DELETE FROM notification_reads WHERE notification_id=?")->execute([$id]);
            ok_json(['message' => '已删除']);
            break;
        }
        case 'releases': {
            releases_ensure_app_cols($pdo);
            $items = $pdo->query("SELECT * FROM releases ORDER BY id DESC LIMIT 50")->fetchAll();
            ok_json(['items' => $items]);
            break;
        }
        case 'save_release': {
            if ($method !== 'POST') fail_json('POST required', 405);
            releases_ensure_app_cols($pdo);
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            $version = ltrim(trim((string)($in['version'] ?? '')), 'vV');
            $notes = trim((string)($in['notes'] ?? ''));
            $url = trim((string)($in['package_url'] ?? ''));
            $sha = strtolower(trim((string)($in['sha256'] ?? '')));
            $size = max(0, intval($in['size_bytes'] ?? 0));
            $appUrl = trim((string)($in['app_url'] ?? ''));
            $appSha = strtolower(trim((string)($in['app_sha256'] ?? '')));
            $appSize = max(0, intval($in['app_size_bytes'] ?? 0));
            $appBase = trim((string)($in['app_base'] ?? ''));
            if ($appBase !== '' && !preg_match('/^[0-9A-Za-z._-]{1,40}$/', $appBase)) fail_json('应用包 Electron 版本格式无效');
            $isLatest = !empty($in['is_latest']) ? 1 : 0;
            if ($version === '') fail_json('版本号不能为空');
            if ($url === '') $url = '/api.php?action=package_latest';
            if ($sha !== '' && !preg_match('/^[a-f0-9]{64}$/', $sha)) fail_json('SHA256 必须是 64 位十六进制');
            if ($appUrl !== '' && $appSha === '') fail_json('填写应用包地址时必须同时填写应用包 SHA256');
            if ($appSha !== '' && !preg_match('/^[a-f0-9]{64}$/', $appSha)) fail_json('应用包 SHA256 必须是 64 位十六进制');
            if ($id > 0) {
                $pdo->prepare("UPDATE releases SET version=?,notes=?,package_url=?,sha256=?,size_bytes=?,app_url=?,app_sha256=?,app_size_bytes=?,app_base=?,is_latest=? WHERE id=?")->execute([$version, $notes, $url, $sha, $size, $appUrl, $appSha, $appSize, $appBase, $isLatest, $id]);
            } else {
                $pdo->prepare("INSERT INTO releases (version,notes,package_url,sha256,size_bytes,app_url,app_sha256,app_size_bytes,app_base,is_latest,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,NOW(),NOW())")->execute([$version, $notes, $url, $sha, $size, $appUrl, $appSha, $appSize, $appBase, $isLatest]);
                $id = intval($pdo->lastInsertId());
            }
            if ($isLatest) $pdo->prepare("UPDATE releases SET is_latest=0 WHERE id<>?")->execute([$id]);
            ok_json(['id' => $id, 'message' => '版本已保存']);
            break;
        }
        case 'set_latest': {
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            if ($id <= 0) fail_json('id 无效');
            $pdo->beginTransaction();
            $pdo->prepare("UPDATE releases SET is_latest=0")->execute();
            $pdo->prepare("UPDATE releases SET is_latest=1 WHERE id=?")->execute([$id]);
            $pdo->commit();
            ok_json(['message' => '已设为当前最新版本']);
            break;
        }
        case 'delete_release': {
            $in = body_json();
            $id = intval($in['id'] ?? 0);
            if ($id <= 0) fail_json('id 无效');
            $pdo->prepare("DELETE FROM releases WHERE id=?")->execute([$id]);
            ok_json(['message' => '已删除']);
            break;
        }
        case 'settings': {
            $rows = $pdo->query("SELECT skey,svalue FROM site_settings")->fetchAll();
            $out = [];
            foreach ($rows as $r) $out[$r['skey']] = $r['svalue'];
            ok_json(['settings' => $out]);
            break;
        }
        case 'save_settings': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $in = body_json();
            $allowed = ['site_title', 'site_notice', 'app_download_url'];
            $st = $pdo->prepare("INSERT INTO site_settings (skey,svalue,updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE svalue=VALUES(svalue), updated_at=NOW()");
            foreach ($allowed as $k) {
                if (array_key_exists($k, $in)) $st->execute([$k, trim((string)$in[$k])]);
            }
            ok_json(['message' => '站点设置已保存']);
            break;
        }
        case 'agreement': {
            $st = $pdo->query("SELECT doc_key,title,version,content,updated_at,updated_by FROM app_documents WHERE doc_key='user_agreement' LIMIT 1");
            $row = $st ? $st->fetch() : null;
            if (!$row) fail_json('用户协议尚未初始化', 404);
            ok_json(['agreement' => [
                'doc_key' => $row['doc_key'],
                'title' => $row['title'],
                'version' => intval($row['version']),
                'content' => $row['content'],
                'updated_at' => $row['updated_at'],
                'updated_by' => $row['updated_by'] ?? '',
            ]]);
            break;
        }
        case 'save_agreement': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $in = body_json();
            $title = trim((string)($in['title'] ?? ''));
            $content = trim((string)($in['content'] ?? ''));
            if ($title === '') fail_json('协议标题不能为空', 400);
            if (mb_strlen($content) < 20) fail_json('协议内容至少 20 个字', 400);
            $st = $pdo->prepare("UPDATE app_documents SET title=?, content=?, version=version+1, updated_at=NOW(), updated_by=? WHERE doc_key='user_agreement'");
            $st->execute([substr($title, 0, 120), $content, (string)($_SESSION['admin_name'] ?? 'admin')]);
            if ($st->rowCount() < 1) {
                $first = $pdo->prepare("SELECT COUNT(*) FROM app_documents WHERE doc_key='user_agreement'");
                $first->execute();
                if (intval($first->fetchColumn()) === 0) {
                    $ins = $pdo->prepare("INSERT INTO app_documents (doc_key,title,version,content,updated_at,updated_by) VALUES ('user_agreement',?,1,?,NOW(),?)");
                    $ins->execute([substr($title, 0, 120), $content, (string)($_SESSION['admin_name'] ?? 'admin')]);
                } else {
                    fail_json('协议内容没有变化，版本号未变更', 400);
                }
            }
            $row = $pdo->query("SELECT doc_key,title,version,content,updated_at,updated_by FROM app_documents WHERE doc_key='user_agreement' LIMIT 1")->fetch();
            ok_json(['message' => '用户协议已发布，客户端下次检查时会重新弹出协议', 'agreement' => [
                'doc_key' => $row['doc_key'],
                'title' => $row['title'],
                'version' => intval($row['version']),
                'content' => $row['content'],
                'updated_at' => $row['updated_at'],
                'updated_by' => $row['updated_by'] ?? '',
            ]]);
            break;
        }
        case 'change_password': {
            if ($method !== 'POST') fail_json('POST required', 405);
            $in = body_json();
            $old = (string)($in['old_password'] ?? '');
            $new = (string)($in['new_password'] ?? '');
            if (strlen($new) < 8) fail_json('新密码至少 8 位');
            $st = $pdo->prepare("SELECT * FROM admins WHERE id=?");
            $st->execute([$adminId]);
            $admin = $st->fetch();
            if (!$admin || !password_verify($old, $admin['password_hash'])) fail_json('原密码错误', 400);
            $pdo->prepare("UPDATE admins SET password_hash=? WHERE id=?")->execute([password_hash($new, PASSWORD_BCRYPT), $adminId]);
            ok_json(['message' => '密码已修改']);
            break;
        }
        default:
            fail_json('未知管理接口: ' . $action, 404);
    }
} catch (Throwable $e) {
    fail_json('服务器错误：' . $e->getMessage(), 500);
}