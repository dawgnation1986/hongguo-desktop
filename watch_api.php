<?php
/**
 * 多人影院（Watch Together）服务端接口
 * 由 api.php 在 action 以 watch_ 开头时加载，支持房间码/邀请链接/可选密码/固定成员名单/聊天/同步播放。
 */
require_once __DIR__ . '/watch_mp4.php';

function watch_now_ms() {
    return (int)round(microtime(true) * 1000);
}

function watch_tables($pdo) {
    static $done = false;
    if ($done) return;
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_rooms (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        code CHAR(4) NOT NULL,
        invite_token CHAR(40) NOT NULL,
        host_token CHAR(64) NOT NULL,
        title VARCHAR(80) NOT NULL DEFAULT '',
        series_id VARCHAR(80) NOT NULL DEFAULT '',
        series_name VARCHAR(120) NOT NULL DEFAULT '',
        cover VARCHAR(500) NOT NULL DEFAULT '',
        series_json MEDIUMTEXT NULL,
        item_index INT NOT NULL DEFAULT 0,
        item_id VARCHAR(120) NOT NULL DEFAULT '',
        episode_name VARCHAR(120) NOT NULL DEFAULT '',
        host_name VARCHAR(40) NOT NULL DEFAULT '房主',
        password_hash VARCHAR(255) NOT NULL DEFAULT '',
        max_members INT NOT NULL DEFAULT 6,
        roster_json TEXT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'open',
        playing TINYINT NOT NULL DEFAULT 0,
        position_ms BIGINT NOT NULL DEFAULT 0,
        playback_rate DECIMAL(5,2) NOT NULL DEFAULT 1.00,
        state_seq BIGINT NOT NULL DEFAULT 1,
        state_updated_ms BIGINT NOT NULL DEFAULT 0,
        playback_item_index INT NOT NULL DEFAULT 0,
        playback_item_id VARCHAR(120) NOT NULL DEFAULT '',
        live_browser TINYINT NOT NULL DEFAULT 0,
        host_last_seen_at DATETIME(3) NULL,
        created_at DATETIME(3) NOT NULL,
        updated_at DATETIME(3) NOT NULL,
        expires_at DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_invite_token (invite_token),
        KEY idx_code (code),
        KEY idx_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_members (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        room_id BIGINT UNSIGNED NOT NULL,
        name VARCHAR(40) NOT NULL,
        role VARCHAR(10) NOT NULL DEFAULT 'guest',
        member_token CHAR(64) NOT NULL,
        device_id VARCHAR(80) NOT NULL DEFAULT '',
        client_type VARCHAR(10) NOT NULL DEFAULT 'desktop',
        status VARCHAR(10) NOT NULL DEFAULT 'active',
        joined_at DATETIME(3) NOT NULL,
        last_seen_at DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_member_token (member_token),
        UNIQUE KEY uq_room_name (room_id, name),
        KEY idx_room_status (room_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_messages (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        room_id BIGINT UNSIGNED NOT NULL,
        member_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
        sender_name VARCHAR(40) NOT NULL DEFAULT '',
        sender_role VARCHAR(10) NOT NULL DEFAULT 'guest',
        kind VARCHAR(10) NOT NULL DEFAULT 'chat',
        content VARCHAR(500) NOT NULL DEFAULT '',
        created_at DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_room_id (room_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_signals (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        room_id BIGINT UNSIGNED NOT NULL,
        from_member_id BIGINT UNSIGNED NOT NULL,
        to_member_id BIGINT UNSIGNED NOT NULL,
        payload MEDIUMTEXT NOT NULL,
        created_at DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_to_member (to_member_id, id),
        KEY idx_room (room_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_records (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        room_id BIGINT UNSIGNED NOT NULL,
        account_id VARCHAR(80) NOT NULL DEFAULT '',
        role VARCHAR(10) NOT NULL DEFAULT 'guest',
        member_name VARCHAR(40) NOT NULL DEFAULT '',
        created_at DATETIME(3) NOT NULL,
        updated_at DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_record_room_account (room_id, account_id),
        KEY idx_record_account (account_id, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_streams (
        token CHAR(40) NOT NULL,
        payload MEDIUMTEXT NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (token),
        KEY idx_stream_expire (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS watch_room_assets (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        room_id BIGINT UNSIGNED NOT NULL,
        item_id VARCHAR(120) NOT NULL,
        asset_json MEDIUMTEXT NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        error VARCHAR(255) NOT NULL DEFAULT '',
        prepared_path VARCHAR(500) NOT NULL DEFAULT '',
        created_at DATETIME(3) NOT NULL,
        updated_at DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_room_item (room_id, item_id),
        KEY idx_item_status (item_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $done = true;
}

function watch_record_touch($pdo, $roomId, $accountId, $role, $memberName) {
    $accountId = mb_substr(trim((string)$accountId), 0, 80);
    if ($accountId === '' || $roomId <= 0) return;
    try {
        $st = $pdo->prepare("INSERT INTO watch_records (room_id,account_id,role,member_name,created_at,updated_at)
            VALUES (?,?,?,?,NOW(3),NOW(3))
            ON DUPLICATE KEY UPDATE role=VALUES(role), member_name=VALUES(member_name), updated_at=NOW(3)");
        $st->execute([intval($roomId), $accountId, $role === 'host' ? 'host' : 'guest', mb_substr((string)$memberName, 0, 40)]);
    } catch (Throwable $e) {
        // 记录失败不影响主流程
    }
}

function watch_cleanup($pdo) {
    // 轮询间隔缩短到 250~300ms 后，全量清理不能每个请求都跑；45 秒最多执行一次。
    $stamp = sys_get_temp_dir() . '/hg-watch-cleanup.stamp';
    $last = @filemtime($stamp);
    if ($last !== false && (time() - $last) < 45) return;
    @touch($stamp);
    try {
        // 房主异常退出（崩溃、断电、断网）时不再立刻关房：房间保留到 expires_at，
        // 期间房主重新打开客户端可恢复原房间；成员看到的只是“房主暂时离线”。
        $pdo->exec("UPDATE watch_rooms SET status='closed', playing=0, live_browser=0, updated_at=NOW(3)
            WHERE status<>'closed' AND expires_at <= NOW(3)");
        $old = $pdo->query("SELECT id FROM watch_rooms WHERE status='closed' AND updated_at < DATE_SUB(NOW(3), INTERVAL 2 DAY) LIMIT 100")->fetchAll();
        if ($old) {
            $ids = array_map(fn($r) => intval($r['id']), $old);
            $ph = implode(',', array_fill(0, count($ids), '?'));
            foreach (['watch_signals', 'watch_messages', 'watch_members', 'watch_records', 'watch_rooms'] as $tb) {
                $st = $pdo->prepare("DELETE FROM $tb WHERE " . ($tb === 'watch_rooms' ? 'id' : 'room_id') . " IN ($ph)");
                $st->execute($ids);
            }
        }
        $pdo->exec("DELETE FROM watch_signals WHERE created_at < DATE_SUB(NOW(3), INTERVAL 15 MINUTE)");
        $pdo->exec("DELETE FROM watch_streams WHERE expires_at < NOW()");
        $pdo->exec("DELETE FROM watch_room_assets WHERE updated_at < DATE_SUB(NOW(3), INTERVAL 2 DAY)");
        foreach ((array)glob(watch_cache_dir('media') . '/*.h264.*') as $hf) {
            if (is_file($hf) && @filemtime($hf) < time() - 172800) @unlink($hf);
        }
    } catch (Throwable $e) {
        // 清理失败不影响主流程
    }
}

function watch_room_roster($room) {
    $arr = json_decode((string)($room['roster_json'] ?? ''), true);
    if (!is_array($arr)) return [];
    return array_values(array_filter(array_map(fn($x) => trim((string)$x), $arr), fn($x) => $x !== ''));
}

function watch_member_public($m) {
    return [
        'id' => intval($m['id']),
        'name' => (string)$m['name'],
        'role' => (string)$m['role'],
        'client_type' => (string)($m['client_type'] ?? 'desktop'),
        'joined_at' => (string)($m['joined_at'] ?? ''),
    ];
}

function watch_room_public($pdo, $room, $includeSeries = false) {
    $nowMs = watch_now_ms();
    $playing = intval($room['playing']) === 1;
    $pos = intval($room['position_ms']);
    $hostOnline = false;
    $hostLastMs = 0;
    if (!empty($room['host_last_seen_at'])) {
        $hostTs = strtotime($room['host_last_seen_at']);
        if ($hostTs !== false) {
            $hostLastMs = $hostTs * 1000;
            $hostOnline = (time() - $hostTs) <= 20;
        }
    }
    if ($playing && intval($room['state_updated_ms']) > 0) {
        // 房主在线时按服务器时间推进；房主掉线后冻结在最后一次心跳的位置，等房主恢复后再继续。
        $refNow = $nowMs;
        if (!$hostOnline && $hostLastMs > 0) $refNow = min($nowMs, $hostLastMs + 1800);
        $delta = $refNow - intval($room['state_updated_ms']);
        if ($delta > 0) $pos += min($delta, 600000);
    }
    $active = 0;
    // 房主掉线时 playing 保留原值并冻结进度，host_online=false 由前端提示并暂停跟随。
    $st = $pdo->prepare("SELECT COUNT(*) FROM watch_members WHERE room_id=? AND status='active' AND (role='host' OR last_seen_at >= DATE_SUB(NOW(3), INTERVAL 25 SECOND))");
    $st->execute([intval($room['id'])]);
    $active = intval($st->fetchColumn());
    $out = [
        'id' => intval($room['id']),
        'code' => (string)$room['code'],
        'title' => (string)$room['title'],
        'series_id' => (string)$room['series_id'],
        'series_name' => (string)$room['series_name'],
        'cover' => (string)$room['cover'],
        'host_name' => (string)$room['host_name'],
        'has_password' => (string)($room['password_hash'] ?? '') !== '',
        'max_members' => intval($room['max_members']),
        'roster' => watch_room_roster($room),
        'status' => (string)$room['status'],
        'playing' => $playing,
        'position_ms' => max(0, $pos),
        'state_seq' => intval($room['state_seq']),
        'state_updated_ms' => intval($room['state_updated_ms']),
        'playback_item_index' => intval($room['playback_item_index']),
        'playback_item_id' => (string)$room['playback_item_id'],
        'playback_rate' => floatval($room['playback_rate'] ?? 1),
        'item_index' => intval($room['item_index']),
        'item_id' => (string)$room['item_id'],
        'episode_name' => (string)$room['episode_name'],
        'live_browser' => intval($room['live_browser']) === 1,
        'host_online' => $hostOnline,
        'active_count' => $active,
        'created_at' => (string)$room['created_at'],
        'expires_at' => (string)$room['expires_at'],
    ];
    if ($includeSeries) {
        $s = json_decode((string)($room['series_json'] ?? ''), true);
        $out['series'] = is_array($s) ? $s : null;
    }
    return $out;
}

function watch_room_members($pdo, $roomId) {
    $st = $pdo->prepare("SELECT id,name,role,client_type,joined_at,last_seen_at FROM watch_members
        WHERE room_id=? AND status='active' AND (role='host' OR last_seen_at >= DATE_SUB(NOW(3), INTERVAL 25 SECOND))
        ORDER BY FIELD(role,'host','guest'), joined_at ASC, id ASC");
    $st->execute([$roomId]);
    $items = [];
    $now = time();
    foreach ($st->fetchAll() as $m) {
        $it = watch_member_public($m);
        $ts = strtotime($m['last_seen_at']);
        $it['online'] = $ts !== false && ($now - $ts) <= 25;
        $items[] = $it;
    }
    return $items;
}

/**
 * 房主离开后自动移交：按加入时间选第一位仍在线（25 秒内活跃）的普通成员接任房主。
 * 没有在线成员时返回 null，房间保持开放等待房主恢复。
 */
function watch_transfer_host($pdo, $room) {
    $roomId = intval($room['id']);
    $st = $pdo->prepare("SELECT * FROM watch_members WHERE room_id=? AND role='guest' AND status='active' AND last_seen_at >= DATE_SUB(NOW(3), INTERVAL 25 SECOND) ORDER BY joined_at ASC, id ASC LIMIT 1");
    $st->execute([$roomId]);
    $next = $st->fetch();
    if (!$next) return null;
    $pdo->prepare("UPDATE watch_members SET role='guest' WHERE room_id=? AND role='host'")->execute([$roomId]);
    $pdo->prepare("UPDATE watch_members SET role='host' WHERE id=?")->execute([intval($next['id'])]);
    $pdo->prepare("UPDATE watch_rooms SET host_name=?, host_token=?, state_seq=state_seq+1, updated_at=NOW(3) WHERE id=?")
        ->execute([(string)$next['name'], (string)$next['member_token'], $roomId]);
    watch_system_msg($pdo, $roomId, $next['name'] . ' 接任新房主，原房主已离开');
    return $next;
}

function watch_find_room($pdo, $in) {
    $invite = trim((string)($in['invite'] ?? ''));
    $code = preg_replace('/\D/', '', (string)($in['code'] ?? ''));
    if ($invite !== '') {
        $st = $pdo->prepare("SELECT * FROM watch_rooms WHERE invite_token=? AND status<>'closed' AND expires_at > NOW(3) ORDER BY id DESC LIMIT 1");
        $st->execute([$invite]);
        $room = $st->fetch();
        if ($room) return $room;
        // 兼容直接把邀请链接/房间码粘贴到 code 字段
        if ($code === '' && preg_match('/invite=([a-f0-9]{16,40})/i', $invite, $m)) {
            $st->execute([$m[1]]);
            $room = $st->fetch();
            if ($room) return $room;
        }
        fail_json('邀请链接已失效，请让房主重新生成邀请链接', 400, ['code' => 'NOT_FOUND']);
    }
    if (strlen($code) < 4) fail_json('请输入 4 位房间码', 400, ['code' => 'BAD_CODE']);
    $st = $pdo->prepare("SELECT * FROM watch_rooms WHERE code=? AND status<>'closed' AND expires_at > NOW(3) ORDER BY id DESC LIMIT 1");
    $st->execute([$code]);
    $room = $st->fetch();
    if (!$room) fail_json('房间不存在或已结束，请核对房间码', 400, ['code' => 'NOT_FOUND']);
    return $room;
}

function watch_auth($pdo, $in, $hostOnly = false) {
    $roomId = intval($in['room_id'] ?? 0);
    $token = trim((string)($in['token'] ?? ''));
    if ($roomId <= 0 || $token === '') fail_json('缺少房间凭证，请重新加入房间', 401, ['code' => 'AUTH']);
    $st = $pdo->prepare("SELECT * FROM watch_members WHERE room_id=? AND member_token=? LIMIT 1");
    $st->execute([$roomId, $token]);
    $member = $st->fetch();
    if (!$member) fail_json('房间凭证已失效，请重新加入房间', 401, ['code' => 'AUTH']);
    $rs = $pdo->prepare("SELECT * FROM watch_rooms WHERE id=? LIMIT 1");
    $rs->execute([$roomId]);
    $room = $rs->fetch();
    if (!$room) fail_json('房间不存在或已结束', 410, ['code' => 'CLOSED']);
    if ($room['status'] === 'closed' || strtotime($room['expires_at']) <= time()) {
        fail_json('放映厅已结束', 410, ['code' => 'CLOSED']);
    }
    if ($member['status'] === 'kicked') fail_json('你已被房主移出放映厅', 403, ['code' => 'KICKED']);
    if ($member['status'] === 'left') fail_json('你已离开放映厅', 409, ['code' => 'LEFT']);
    if ($hostOnly && $member['role'] !== 'host') fail_json('只有房主可以执行该操作', 403, ['code' => 'FORBIDDEN']);
    return [$room, $member];
}

function watch_system_msg($pdo, $roomId, $content) {
    $st = $pdo->prepare("INSERT INTO watch_messages (room_id,member_id,sender_name,sender_role,kind,content,created_at) VALUES (?,0,'系统','system','system',?,NOW(3))");
    $st->execute([$roomId, mb_substr($content, 0, 500)]);
}

function watch_message_public($r) {
    return [
        'id' => intval($r['id']),
        'member_id' => intval($r['member_id']),
        'name' => (string)$r['sender_name'],
        'role' => (string)$r['sender_role'],
        'kind' => (string)$r['kind'],
        'content' => (string)$r['content'],
        'created_at' => (string)$r['created_at'],
    ];
}

function watch_unique_code($pdo) {
    for ($i = 0; $i < 40; $i++) {
        $code = (string)random_int(1000, 9999);
        $st = $pdo->prepare("SELECT COUNT(*) FROM watch_rooms WHERE code=? AND status<>'closed' AND expires_at > NOW(3)");
        $st->execute([$code]);
        if (intval($st->fetchColumn()) === 0) return $code;
    }
    fail_json('当前房间数量较多，请稍后重试', 503, ['code' => 'BUSY']);
}

function watch_upstream_play_info($seriesId, $itemId, $definition = '720p') {
    if (!function_exists('curl_init')) return ['_err' => 'NO_CURL'];
    $url = 'https://hongguoduanju.com/api/video/protected/play-info/?aid=8662';
    $body = json_encode(['series_id' => (string)$seriesId, 'item_id' => (string)$itemId, 'definition' => $definition], JSON_UNESCAPED_UNICODE);
    $headers = [
        'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Referer: https://hongguoduanju.com/',
        'Origin: https://hongguoduanju.com',
        'Accept: application/json, text/plain, */*',
        'Content-Type: application/json',
        'X-Xs-From-Web: 1',
    ];
    for ($attempt = 0; $attempt < 2; $attempt++) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 2,
            CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4,
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_SSL_VERIFYHOST => 0,
        ]);
        $raw = curl_exec($ch);
        $code = intval(curl_getinfo($ch, CURLINFO_HTTP_CODE));
        $cerr = curl_error($ch);
        curl_close($ch);
        if ($code === 200 && is_string($raw)) {
            $j = json_decode($raw, true);
            if (is_array($j) && (!empty($j['play_info']) || !empty($j['legacy_play_info']))) return $j;
            $last = 'PARSE ' . substr((string)$raw, 0, 160);
        } else {
            $last = 'HTTP ' . $code . ' ' . $cerr;
        }
        usleep(300000);
    }
    return ['_err' => $last ?? 'UNKNOWN'];
}

function watch_media_serve($pdo) {
    @ini_set('zlib.output_compression', '0');
    while (ob_get_level() > 0) { @ob_end_clean(); }
    ignore_user_abort(false);
    $token = trim((string)($_GET['token'] ?? ''));
    if (!preg_match('/^[a-f0-9]{20,60}$/', $token)) { http_response_code(404); exit; }
    $st = $pdo->prepare("SELECT * FROM watch_streams WHERE token=? AND expires_at > NOW() LIMIT 1");
    $st->execute([$token]);
    $row = $st->fetch();
    if (!$row) { http_response_code(404); exit; }
    $p = json_decode((string)$row['payload'], true);
    if (!is_array($p)) { http_response_code(500); exit; }
    $localPath = (string)($p['local_path'] ?? '');
    if ($localPath !== '' && is_file($localPath)) {
        watch_serve_local_mp4($localPath);
        exit;
    }
    $mode = (string)($p['mode'] ?? '');
    $urls = [];
    $rangeHeader = '';
    if ($mode === 'legacy') {
        $urls = [(string)($p['main'] ?? '')];
        if (!empty($_SERVER['HTTP_RANGE'])) $rangeHeader = 'Range: ' . $_SERVER['HTTP_RANGE'];
    } elseif ($mode === 'dash') {
        $track = ($_GET['track'] ?? '') === 'audio' ? 'audio' : 'video';
        $range = trim((string)($_GET['range'] ?? ''));
        if (!preg_match('/^\d+-\d+$/', $range)) { http_response_code(400); exit; }
        if ($track === 'audio') {
            $a = is_array($p['audio'] ?? null) ? $p['audio'] : [];
            $urls = [(string)($a['main'] ?? ''), (string)($a['backup'] ?? '')];
        } else {
            $urls = [(string)($p['main'] ?? ''), (string)($p['backup'] ?? '')];
        }
        $rangeHeader = 'Range: bytes=' . $range;
    }
    $urls = array_values(array_filter($urls));
    if (!$urls) { http_response_code(404); exit; }
    $isDash = $mode === 'dash';
    $sent = false;
    $lastCode = 0;
    foreach ($urls as $u) {
        $state = ['status' => 0, 'headers' => [], 'sent' => false];
        $ch = curl_init($u);
        $headers = [
            'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Referer: https://hongguoduanju.com/',
            'Origin: https://hongguoduanju.com',
            'Accept: */*',
            'Accept-Encoding: identity',
            'Connection: close',
        ];
        if ($rangeHeader !== '') $headers[] = $rangeHeader;
        $headerFn = function ($ch, $line) use (&$state) {
            $len = strlen($line);
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $m)) {
                $state['status'] = intval($m[1]);
                $state['headers'] = [];
            } elseif (strpos($line, ':') !== false) {
                $kv = explode(':', $line, 2);
                $state['headers'][strtolower(trim($kv[0]))] = trim($kv[1]);
            }
            return $len;
        };
        $writeFn = function ($ch, $chunk) use (&$state, &$sent, $isDash) {
            if (($state['status'] < 200 || $state['status'] >= 300) && $state['status'] !== 0) return strlen($chunk);
            if (!$state['sent']) {
                $state['sent'] = true;
                $sent = true;
                http_response_code($state['status'] === 206 ? 206 : 200);
                $ct = $state['headers']['content-type'] ?? ($isDash ? 'application/octet-stream' : 'video/mp4');
                header('Content-Type: ' . $ct);
                header('Accept-Ranges: bytes');
                header('Cache-Control: no-store');
                header('Access-Control-Allow-Origin: *');
                header('X-Accel-Buffering: no');
                if (!empty($state['headers']['content-range'])) header('Content-Range: ' . $state['headers']['content-range']);
                if (!empty($state['headers']['content-length'])) header('Content-Length: ' . $state['headers']['content-length']);
            }
            echo $chunk;
            @flush();
            return connection_aborted() ? 1 : strlen($chunk);
        };
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_HEADERFUNCTION => $headerFn,
            CURLOPT_WRITEFUNCTION => $writeFn,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 3,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => 45,
            CURLOPT_LOW_SPEED_LIMIT => 1,
            CURLOPT_LOW_SPEED_TIME => 20,
        ]);
        curl_exec($ch);
        $lastCode = $state['status'] ?: intval(curl_getinfo($ch, CURLINFO_HTTP_CODE));
        curl_close($ch);
        if ($sent) break;
        if ($lastCode === 403 || $lastCode === 404 || $lastCode === 410 || $lastCode === 502 || $lastCode === 503) continue;
        if (ob_get_level() > 0) @ob_end_clean();
        http_response_code(502);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['ok' => false, 'error' => 'upstream_' . $lastCode]);
        break;
    }
    if (!$sent && http_response_code() === 200) {
        http_response_code(502);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['ok' => false, 'error' => 'upstream_unavailable']);
    }
}


function watch_fetch_upstream_range($urls, $range, &$err = '') {
    if (!preg_match('/^(\d+)-(\d+)$/', $range, $m)) { $err = 'BAD_RANGE'; return null; }
    $start = intval($m[1]); $end = intval($m[2]);
    if ($end < $start) { $err = 'BAD_RANGE'; return null; }
    foreach ($urls as $u) {
        if (!$u) continue;
        $ch = curl_init($u);
        $headers = [
            'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Referer: https://hongguoduanju.com/',
            'Origin: https://hongguoduanju.com',
            'Accept: */*',
            'Accept-Encoding: identity',
            'Range: bytes=' . $range,
        ];
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 3,
            CURLOPT_CONNECTTIMEOUT => 6,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_ENCODING => '',
        ]);
        $raw = curl_exec($ch);
        $code = intval(curl_getinfo($ch, CURLINFO_HTTP_CODE));
        curl_close($ch);
        if ($code === 206 && is_string($raw) && strlen($raw) === ($end - $start + 1)) return $raw;
        if ($code === 200 && is_string($raw) && strlen($raw) >= $end + 1) return substr($raw, $start, $end - $start + 1);
        $err = 'HTTP ' . $code;
    }
    return null;
}

function watch_batch_fetch_spans($spans) {
    $mh = curl_multi_init();
    $handles = [];
    $results = [];
    foreach ($spans as $i => $sp) {
        $u = $sp['urls'][0] ?? '';
        if (!$u) { $results[$i] = null; continue; }
        $ch = curl_init($u);
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER => [
                'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Referer: https://hongguoduanju.com/',
                'Origin: https://hongguoduanju.com',
                'Accept: */*',
                'Accept-Encoding: identity',
                'Range: bytes=' . $sp['range'],
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 3,
            CURLOPT_CONNECTTIMEOUT => 6,
            CURLOPT_TIMEOUT => 30,
        ]);
        curl_multi_add_handle($mh, $ch);
        $handles[$i] = $ch;
    }
    if ($handles) {
        do {
            $mrc = curl_multi_exec($mh, $running);
            if ($running) curl_multi_select($mh, 0.2);
        } while ($running && $mrc === CURLM_OK);
        foreach ($handles as $i => $ch) {
            $raw = curl_multi_getcontent($ch);
            $code = intval(curl_getinfo($ch, CURLINFO_HTTP_CODE));
            curl_multi_remove_handle($mh, $ch);
            curl_close($ch);
            $sp = $spans[$i];
            $len = $sp['end'] - $sp['start'] + 1;
            if ($code === 206 && is_string($raw) && strlen($raw) === $len) {
                $results[$i] = $raw;
            } elseif ($code === 200 && is_string($raw) && strlen($raw) >= $sp['end'] + 1) {
                $results[$i] = substr($raw, $sp['start'], $len);
            } else {
                $results[$i] = null;
            }
        }
        curl_multi_close($mh);
    }
    // 失败的分片换备用线路再试一次
    foreach ($spans as $i => $sp) {
        if (!empty($results[$i])) continue;
        $err = '';
        $results[$i] = watch_fetch_upstream_range(array_reverse($sp['urls']), $sp['range'], $err);
    }
    return $results;
}

function watch_cache_dir($name) {
    $d = rtrim(sys_get_temp_dir(), '/\\') . '/hg-watch-' . $name;
    if (!is_dir($d)) @mkdir($d, 0777, true);
    return $d;
}

function watch_meta_cache_path($key) {
    return watch_cache_dir('meta') . '/' . md5($key) . '.json';
}

function watch_meta_cache_read($key, $ttl) {
    $f = watch_meta_cache_path($key);
    if (!is_file($f) || (time() - filemtime($f)) > $ttl) return null;
    $j = json_decode((string)@file_get_contents($f), true);
    return is_array($j) ? $j : null;
}

function watch_meta_cache_write($key, $data) {
    $f = watch_meta_cache_path($key);
    $tmp = $f . '.' . getmypid() . '.tmp';
    if (@file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) !== false) {
        @rename($tmp, $f);
    } else {
        @unlink($tmp);
    }
}

function watch_asset_paths($itemId) {
    $safe = preg_replace('/[^0-9A-Za-z_-]/', '_', (string)$itemId);
    $dir = watch_cache_dir('media');
    return [
        'plain' => $dir . '/' . $safe . '.mp4',
        'enc' => $dir . '/' . $safe . '.enc.mp4',
        'lock' => $dir . '/' . $safe . '.lock',
    ];
}

function watch_h264_paths($itemId) {
    $safe = preg_replace('/[^0-9A-Za-z_-]/', '_', (string)$itemId);
    $dir = watch_cache_dir('media');
    return [
        'final' => $dir . '/' . $safe . '.360.h264.mp4',
        'part' => $dir . '/' . $safe . '.360.h264.part',
        'meta' => $dir . '/' . $safe . '.360.h264.json',
        'lock' => $dir . '/' . $safe . '.360.h264.lock',
    ];
}

function watch_h264_write_meta($itemId, $meta) {
    $p = watch_h264_paths($itemId);
    $tmp = $p['meta'] . '.' . getmypid() . '.tmp';
    @file_put_contents($tmp, json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    @rename($tmp, $p['meta']);
}

function watch_h264_meta($itemId) {
    $p = watch_h264_paths($itemId);
    if (!is_file($p['meta'])) return null;
    $j = json_decode((string)@file_get_contents($p['meta']), true);
    return is_array($j) ? $j : null;
}

function watch_asset_row($pdo, $roomId, $itemId) {
    $st = $pdo->prepare("SELECT * FROM watch_room_assets WHERE room_id=? AND item_id=? LIMIT 1");
    $st->execute([intval($roomId), (string)$itemId]);
    $row = $st->fetch();
    if ($row) return $row;
    $st = $pdo->prepare("SELECT * FROM watch_room_assets WHERE item_id=? ORDER BY updated_at DESC LIMIT 1");
    $st->execute([(string)$itemId]);
    return $st->fetch() ?: null;
}

function watch_asset_prepare_row($pdo, $row) {
    if (!$row) return ['ok' => false, 'error' => 'NO_ROW'];
    $itemId = (string)$row['item_id'];
    $asset = json_decode((string)$row['asset_json'], true);
    if (!is_array($asset)) $asset = [];
    $url = trim((string)($asset['url'] ?? ''));
    $key = strtolower(trim((string)($asset['content_key'] ?? '')));
    $paths = watch_asset_paths($itemId);
    if (is_file($paths['plain']) && filesize($paths['plain']) > 10000) {
        $pdo->prepare("UPDATE watch_room_assets SET status='ready', error='', prepared_path=?, updated_at=NOW(3) WHERE id=?")
            ->execute([$paths['plain'], intval($row['id'])]);
        return ['ok' => true, 'path' => $paths['plain'], 'cached' => true];
    }
    if (!preg_match('#^https://#i', $url) || !preg_match('/^[a-f0-9]{32}$/', $key)) {
        $pdo->prepare("UPDATE watch_room_assets SET status='failed', error=?, updated_at=NOW(3) WHERE id=?")
            ->execute(['BAD_ASSET', intval($row['id'])]);
        return ['ok' => false, 'error' => 'BAD_ASSET'];
    }
    $lock = @fopen($paths['lock'], 'c');
    if (!$lock) return ['ok' => false, 'error' => 'LOCK_FAIL'];
    @flock($lock, LOCK_EX);
    try {
        if (is_file($paths['plain']) && filesize($paths['plain']) > 10000) {
            $pdo->prepare("UPDATE watch_room_assets SET status='ready', error='', prepared_path=?, updated_at=NOW(3) WHERE id=?")
                ->execute([$paths['plain'], intval($row['id'])]);
            return ['ok' => true, 'path' => $paths['plain'], 'cached' => true];
        }
        $encTmp = $paths['enc'] . '.' . getmypid() . '.tmp';
        $fp = @fopen($encTmp, 'wb');
        if (!$fp) return ['ok' => false, 'error' => 'ENC_OPEN_FAIL'];
        $ua = trim((string)($asset['user_agent'] ?? ''));
        if ($ua === '') $ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_FILE => $fp,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 3,
            CURLOPT_USERAGENT => $ua,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => 90,
            CURLOPT_LOW_SPEED_LIMIT => 1024,
            CURLOPT_LOW_SPEED_TIME => 20,
            CURLOPT_HTTPHEADER => ['Accept: */*', 'Accept-Encoding: identity'],
        ]);
        curl_exec($ch);
        $code = intval(curl_getinfo($ch, CURLINFO_HTTP_CODE));
        curl_close($ch);
        fclose($fp);
        clearstatcache(true, $encTmp);
        if ($code !== 200 || !is_file($encTmp) || filesize($encTmp) < 10000) {
            @unlink($encTmp);
            $pdo->prepare("UPDATE watch_room_assets SET status='failed', error=?, updated_at=NOW(3) WHERE id=?")
                ->execute(['DOWNLOAD_HTTP_' . $code, intval($row['id'])]);
            return ['ok' => false, 'error' => 'DOWNLOAD_HTTP_' . $code];
        }
        $plainTmp = $paths['plain'] . '.' . getmypid() . '.tmp';
        $res = watch_mp4_decrypt_to_file($encTmp, $plainTmp, $key);
        @unlink($encTmp);
        if (empty($res['ok'])) {
            @unlink($plainTmp);
            $pdo->prepare("UPDATE watch_room_assets SET status='failed', error=?, updated_at=NOW(3) WHERE id=?")
                ->execute([substr((string)($res['error'] ?? 'DECRYPT_FAIL'), 0, 200), intval($row['id'])]);
            return ['ok' => false, 'error' => 'DECRYPT_FAIL'];
        }
        if (!@rename($plainTmp, $paths['plain'])) {
            @unlink($plainTmp);
            return ['ok' => false, 'error' => 'RENAME_FAIL'];
        }
        $pdo->prepare("UPDATE watch_room_assets SET status='ready', error='', prepared_path=?, updated_at=NOW(3) WHERE id=?")
            ->execute([$paths['plain'], intval($row['id'])]);
        return ['ok' => true, 'path' => $paths['plain'], 'cached' => false];
    } finally {
        @flock($lock, LOCK_UN);
        @fclose($lock);
    }
}

function watch_prepare_asset_background($pdo, $rowId) {
    ignore_user_abort(true);
    @set_time_limit(240);
    try {
        $st = $pdo->prepare("SELECT * FROM watch_room_assets WHERE id=? LIMIT 1");
        $st->execute([intval($rowId)]);
        $row = $st->fetch();
        if ($row) watch_asset_prepare_row($pdo, $row);
    } catch (Throwable $e) {
        try {
            $pdo->prepare("UPDATE watch_room_assets SET status='failed', error=?, updated_at=NOW(3) WHERE id=?")
                ->execute([substr($e->getMessage(), 0, 200), intval($rowId)]);
        } catch (Throwable $ignore) {}
    }
}

function watch_spawn_prepare_asset($pdo, $rowId) {
    try {
        $host = parse_url(base_url('/'), PHP_URL_HOST) ?: 'hg.miyuku.dpdns.org';
        $u = 'http://127.0.0.1/api.php?action=watch_prepare_asset&id=' . intval($rowId) . '&k=' . rawurlencode((string)cfg('install_key'));
        $ch = curl_init($u);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT_MS => 150,
            CURLOPT_TIMEOUT_MS => 250,
            CURLOPT_HTTPHEADER => ['Host: ' . $host],
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => '',
        ]);
        curl_exec($ch);
        curl_close($ch);
    } catch (Throwable $e) {}
}

function watch_parse_range_bounds($range) {
    if (!preg_match('/^(\d+)-(\d+)$/', trim((string)$range), $m)) return null;
    $a = intval($m[1]); $b = intval($m[2]);
    if ($b < $a) return null;
    return [$a, $b];
}

function watch_parse_sidx($bytes) {
    if (!is_string($bytes) || strlen($bytes) < 32) return null;
    if (substr($bytes, 4, 4) !== 'sidx') return null;
    $o = 8;
    $ver = ord($bytes[$o]); $o += 4;
    $o += 4; // reference_ID
    $timescale = wm_u32($bytes, $o); $o += 4;
    if ($timescale <= 0) return null;
    if ($ver === 0) $o += 8; else $o += 16;
    $o += 2;
    if ($o + 4 > strlen($bytes)) return null;
    $count = wm_u16($bytes, $o); $o += 2;
    $refs = []; $t = 0;
    for ($i = 0; $i < $count; $i++) {
        if ($o + 12 > strlen($bytes)) break;
        $size = wm_u32($bytes, $o) & 0x7fffffff;
        $dur = wm_u32($bytes, $o + 4);
        $o += 12;
        if ($size <= 0) continue;
        $refs[] = ['size' => $size, 'startSec' => $t / $timescale, 'durationSec' => $dur / $timescale];
        $t += $dur;
    }
    return $refs ? ['refs' => $refs, 'totalSec' => $t / $timescale] : null;
}

function watch_build_segments($sidx, $indexRange) {
    $b = watch_parse_range_bounds($indexRange);
    if (!$b || !$sidx) return [];
    $offset = $b[1] + 1;
    $segs = [];
    foreach ($sidx['refs'] as $r) {
        $segs[] = [$offset, $offset + $r['size'] - 1, round($r['startSec'], 4), round($r['durationSec'], 4)];
        $offset += $r['size'];
    }
    return $segs;
}

/** 拉取 DASH 的 init/index 并解析 sidx，返回给浏览器首屏直用的内联数据；失败返回 null，浏览器仍走旧流程。 */
function watch_dash_fast_meta($payload) {
    $vRange = (string)($payload['init_range'] ?? '');
    $vIndex = (string)($payload['index_range'] ?? '');
    $audio = is_array($payload['audio'] ?? null) ? $payload['audio'] : [];
    $aRange = (string)($audio['init_range'] ?? '');
    $aIndex = (string)($audio['index_range'] ?? '');
    $bounds = [
        watch_parse_range_bounds($vRange), watch_parse_range_bounds($vIndex),
        watch_parse_range_bounds($aRange ?: $vRange), watch_parse_range_bounds($aIndex ?: $vIndex),
    ];
    foreach ($bounds as $b) if (!$b) return null;
    $vUrls = array_values(array_filter([(string)($payload['main'] ?? ''), (string)($payload['backup'] ?? '')]));
    $aUrls = array_values(array_filter([(string)($audio['main'] ?? ''), (string)($audio['backup'] ?? ''), (string)($payload['main'] ?? ''), (string)($payload['backup'] ?? '')]));
    if (!$vUrls || !$aUrls) return null;
    $ranges = [$vRange, $vIndex, ($aRange ?: $vRange), ($aIndex ?: $vIndex)];
    $spans = [];
    for ($i = 0; $i < 4; $i++) {
        $spans[] = ['urls' => $i < 2 ? $vUrls : $aUrls, 'start' => $bounds[$i][0], 'end' => $bounds[$i][1], 'range' => $ranges[$i]];
    }
    $res = watch_batch_fetch_spans($spans);
    for ($i = 0; $i < 4; $i++) if (!is_string($res[$i] ?? null)) return null;
    $vSidx = watch_parse_sidx($res[1]);
    $aSidx = watch_parse_sidx($res[3]);
    if (!$vSidx || !$aSidx) return null;
    $vSegs = watch_build_segments($vSidx, $vIndex);
    $aSegs = watch_build_segments($aSidx, $aIndex ?: $vIndex);
    if (!$vSegs || !$aSegs) return null;
    return [
        'init_video' => base64_encode($res[0]),
        'init_audio' => base64_encode($res[2]),
        'segments_video' => $vSegs,
        'segments_audio' => $aSegs,
    ];
}

function watch_serve_local_mp4($path) {
    $size = @filesize($path);
    if (!$size) { http_response_code(404); exit; }
    $start = 0; $end = $size - 1; $partial = false;
    $req = trim((string)($_SERVER['HTTP_RANGE'] ?? ''));
    if ($req !== '' && preg_match('/^bytes=(\d*)-(\d*)$/i', $req, $m)) {
        if ($m[1] === '' && $m[2] !== '') {
            $suffix = intval($m[2]);
            $start = max(0, $size - $suffix);
        } else {
            $start = intval($m[1]);
            if ($m[2] !== '') $end = min($size - 1, intval($m[2]));
        }
        if ($start > $end || $start >= $size) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            exit;
        }
        $partial = true;
    }
    $length = $end - $start + 1;
    @ini_set('zlib.output_compression', '0');
    while (ob_get_level() > 0) @ob_end_clean();
    ignore_user_abort(false);
    http_response_code($partial ? 206 : 200);
    header('Content-Type: video/mp4');
    header('Accept-Ranges: bytes');
    header('Content-Length: ' . $length);
    header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    header('Cache-Control: private, max-age=600');
    header('Access-Control-Allow-Origin: *');
    header('X-Accel-Buffering: no');
    $fp = @fopen($path, 'rb');
    if (!$fp) exit;
    @fseek($fp, $start);
    $left = $length;
    while ($left > 0 && !feof($fp)) {
        $want = min(262144, $left);
        $chunk = fread($fp, $want);
        if ($chunk === false || $chunk === '') break;
        echo $chunk;
        @flush();
        $left -= strlen($chunk);
        if (connection_aborted()) break;
    }
    fclose($fp);
}

function watch_media_batch_serve($pdo) {
    @ini_set('zlib.output_compression', '0');
    while (ob_get_level() > 0) { @ob_end_clean(); }
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($method !== 'POST') { http_response_code(405); exit; }
    $in = body_json();
    $token = trim((string)($in['token'] ?? ''));
    if (!preg_match('/^[a-f0-9]{20,60}$/', $token)) { http_response_code(404); exit; }
    $st = $pdo->prepare("SELECT * FROM watch_streams WHERE token=? AND expires_at > NOW() LIMIT 1");
    $st->execute([$token]);
    $row = $st->fetch();
    if (!$row) { http_response_code(404); exit; }
    $p = json_decode((string)$row['payload'], true);
    if (!is_array($p) || ($p['mode'] ?? '') !== 'dash') { http_response_code(404); exit; }
    $items = is_array($in['items'] ?? null) ? $in['items'] : [];
    if (!$items || count($items) > 24) { http_response_code(400); exit; }
    $byTrack = ['video' => [], 'audio' => []];
    $total = 0;
    foreach ($items as $idx => $it) {
        $track = (($it['track'] ?? '') === 'audio') ? 'audio' : 'video';
        $range = trim((string)($it['range'] ?? ''));
        if (!preg_match('/^(\d+)-(\d+)$/', $range, $mm)) { http_response_code(400); exit; }
        $a = intval($mm[1]); $b = intval($mm[2]);
        if ($b < $a) { http_response_code(400); exit; }
        $total += ($b - $a + 1);
        $byTrack[$track][] = ['idx' => $idx, 'start' => $a, 'end' => $b, 'range' => $a . '-' . $b];
    }
    if ($total > 20971520) { http_response_code(413); exit; }
    $spans = [];
    foreach (['video', 'audio'] as $track) {
        if (!$byTrack[$track]) continue;
        usort($byTrack[$track], fn($x, $y) => $x['start'] <=> $y['start']);
        if ($track === 'audio') {
            $a = is_array($p['audio'] ?? null) ? $p['audio'] : [];
            $urls = [(string)($a['main'] ?? ''), (string)($a['backup'] ?? '')];
        } else {
            $urls = [(string)($p['main'] ?? ''), (string)($p['backup'] ?? '')];
        }
        $cur = null;
        foreach ($byTrack[$track] as $it) {
            if ($cur !== null && $it['start'] === $cur['end'] + 1) {
                $cur['end'] = $it['end'];
                $cur['range'] = $cur['start'] . '-' . $cur['end'];
                $cur['items'][] = $it;
            } else {
                if ($cur !== null) $spans[] = $cur;
                $cur = ['track' => $track, 'start' => $it['start'], 'end' => $it['end'], 'range' => $it['range'], 'items' => [$it], 'urls' => $urls];
            }
        }
        if ($cur !== null) $spans[] = $cur;
    }
    // 已拉过的分片在 /tmp 缓存 15 分钟：刷新、重进房间、切回已看分集直接命中磁盘，不再等上游。
    $segDir = watch_cache_dir('seg');
    $cacheTag = (string)($p['item_id'] ?? '') . '|' . (string)($p['definition'] ?? '') . '|';
    $fetched = [];
    $miss = []; $missIdx = [];
    foreach ($spans as $i => $sp) {
        $key = sha1($cacheTag . ($sp['track'] ?? '') . '|' . $sp['range']);
        $cf = $segDir . '/' . $key . '.bin';
        $need = $sp['end'] - $sp['start'] + 1;
        if (is_file($cf) && filesize($cf) === $need && (time() - filemtime($cf)) <= 900) {
            $raw = @file_get_contents($cf);
            if (is_string($raw) && strlen($raw) === $need) { $fetched[$i] = $raw; continue; }
        }
        $miss[] = $sp; $missIdx[] = $i;
    }
    if ($miss) {
        $res = watch_batch_fetch_spans($miss);
        foreach ($res as $j => $bin) {
            $fetched[$missIdx[$j]] = $bin;
            if (is_string($bin) && isset($miss[$j])) {
                $key = sha1($cacheTag . ($miss[$j]['track'] ?? '') . '|' . $miss[$j]['range']);
                $cf = $segDir . '/' . $key . '.bin';
                @file_put_contents($cf . '.' . getmypid() . '.tmp', $bin);
                @rename($cf . '.' . getmypid() . '.tmp', $cf);
            }
        }
        if (random_int(1, 150) === 1) {
            foreach ((array)glob($segDir . '/*.bin') as $old) {
                if (@filemtime($old) < time() - 3600) @unlink($old);
            }
        }
    }
    $chunks = array_fill(0, count($items), null);
    foreach ($spans as $i => $sp) {
        $bin = $fetched[$i] ?? null;
        if (!is_string($bin)) {
            http_response_code(422);
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: no-store');
            echo json_encode(['ok' => false, 'error' => '片源分片读取失败，请稍后重试', 'code' => 'UPSTREAM'], JSON_UNESCAPED_UNICODE);
            exit;
        }
        $pos = 0;
        foreach ($sp['items'] as $it) {
            $len = $it['end'] - $it['start'] + 1;
            $chunks[$it['idx']] = substr($bin, $pos, $len);
            $pos += $len;
        }
    }
    $out = 'HGB1' . pack('N', count($chunks));
    foreach ($chunks as $c) $out .= pack('N', strlen((string)$c)) . $c;
    http_response_code(200);
    header('Content-Type: application/octet-stream');
    header('Cache-Control: no-store');
    header('Access-Control-Allow-Origin: *');
    header('Content-Length: ' . strlen($out));
    echo $out;
}

function watch_handle($action) {
    $short = substr($action, 6);
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $pdo = db();
    try { $pdo->query('SELECT 1 FROM watch_room_assets LIMIT 1'); }
    catch (Throwable $e) { watch_tables($pdo); }
    if ($short === 'media') {
        watch_media_serve($pdo);
        exit;
    }
    if ($short === 'media_batch') {
        watch_media_batch_serve($pdo);
        exit;
    }
    if ($short === 'prepare_asset') {
        $k = (string)($_GET['k'] ?? $_POST['k'] ?? '');
        if (!hash_equals((string)cfg('install_key'), $k)) { http_response_code(403); exit('forbidden'); }
        $id = intval($_GET['id'] ?? $_POST['id'] ?? 0);
        ignore_user_abort(true);
        @set_time_limit(240);
        watch_prepare_asset_background($pdo, $id);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['ok' => true]);
        exit;
    }
    watch_cleanup($pdo);
    $in = $method === 'POST' ? body_json() : $_GET;

    try {
        switch ($short) {
            case 'host_asset': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, true);
                $roomId = intval($room['id']);
                $asset = is_array($in['asset'] ?? null) ? $in['asset'] : null;
                if (!$asset) fail_json('缺少片源信息');
                $itemId = trim((string)($asset['item_id'] ?? ''));
                $url = trim((string)($asset['url'] ?? ''));
                $key = strtolower(trim((string)($asset['content_key'] ?? $asset['contentKey'] ?? '')));
                if (!preg_match('/^\d{1,30}$/', $itemId)) fail_json('分集编号无效');
                if (!preg_match('#^https://#i', $url) || strlen($url) > 2000) fail_json('片源地址无效');
                if (!preg_match('/^[a-f0-9]{32}$/', $key)) fail_json('片源密钥无效');
                $clean = [
                    'item_id' => $itemId,
                    'url' => $url,
                    'content_key' => $key,
                    'codec' => mb_substr(trim((string)($asset['codec'] ?? '')), 0, 20),
                    'width' => max(0, intval($asset['width'] ?? 0)),
                    'height' => max(0, intval($asset['height'] ?? 0)),
                    'quality' => mb_substr(trim((string)($asset['quality'] ?? '')), 0, 20),
                    'user_agent' => mb_substr(trim((string)($asset['user_agent'] ?? '')), 0, 300),
                ];
                $json = json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                $paths = watch_asset_paths($itemId);
                $ready = is_file($paths['plain']) && filesize($paths['plain']) > 10000;
                $st = $pdo->prepare("SELECT * FROM watch_room_assets WHERE room_id=? AND item_id=? LIMIT 1");
                $st->execute([$roomId, $itemId]);
                $old = $st->fetch();
                if ($old) {
                    // 同一集文件已在本地时保留 ready；刚失败不足 20 秒也不反复重建，避免无效重试打满 CPU
                    $recentFail = ($old['status'] === 'failed' && (time() - strtotime($old['updated_at'])) < 20);
                    if ($ready) {
                        $pdo->prepare("UPDATE watch_room_assets SET asset_json=?, status='ready', error='', prepared_path=?, updated_at=NOW(3) WHERE id=?")
                            ->execute([$json, $paths['plain'], intval($old['id'])]);
                        $status = 'ready';
                    } elseif ($recentFail) {
                        $status = 'failed';
                    } else {
                        $pdo->prepare("UPDATE watch_room_assets SET asset_json=?, status='pending', error='', prepared_path='', updated_at=NOW(3) WHERE id=?")
                            ->execute([$json, intval($old['id'])]);
                        $status = 'pending';
                    }
                    $rowId = intval($old['id']);
                } else {
                    $pdo->prepare("INSERT INTO watch_room_assets (room_id,item_id,asset_json,status,error,prepared_path,created_at,updated_at) VALUES (?,?,?,?, '', '', NOW(3), NOW(3))")
                        ->execute([$roomId, $itemId, $json, $ready ? 'ready' : 'pending']);
                    $rowId = intval($pdo->lastInsertId());
                    $status = $ready ? 'ready' : 'pending';
                }
                $needPrepare = ($status === 'pending');
                $payload = json_encode(['ok' => true, 'data' => ['item_id' => $itemId, 'status' => $status]]);
                ignore_user_abort(true);
                @set_time_limit(240);
                header('Content-Type: application/json; charset=utf-8');
                header('Cache-Control: no-store');
                echo $payload;
                if (function_exists('fastcgi_finish_request')) {
                    @flush();
                    fastcgi_finish_request();
                    if ($needPrepare) watch_prepare_asset_background($pdo, $rowId);
                } else {
                    if ($needPrepare) watch_spawn_prepare_asset($pdo, $rowId);
                }
                exit;
            }
            case 'h264_status': {
                // 成品文件按 item_id 全服共享（watch_h264_paths），房主转码前先问一声，别的房间已传过就直接复用
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, false);
                $itemId = trim((string)($in['item_id'] ?? ''));
                if (!preg_match('/^\d{1,30}$/', $itemId)) fail_json('分集编号无效');
                $hp = watch_h264_paths($itemId);
                $ready = is_file($hp['final']) && filesize($hp['final']) > 20000;
                $meta = $ready ? watch_h264_meta($itemId) : null;
                ok_json([
                    'item_id' => $itemId,
                    'ready' => $ready,
                    'shared' => $ready,
                    'size' => $ready ? filesize($hp['final']) : 0,
                    'uploaded_at' => $meta && isset($meta['at']) ? intval($meta['at']) : 0,
                ]);
            }
            case 'host_h264_chunk': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, true);
                $itemId = trim((string)($in['item_id'] ?? ''));
                if (!preg_match('/^\d{1,30}$/', $itemId)) fail_json('分集编号无效');
                $offset = intval($in['offset'] ?? -1);
                $total = intval($in['total'] ?? 0);
                if ($offset < 0 || $total <= 0 || $total > 104857600) fail_json('分片参数无效');
                $bin = base64_decode((string)($in['data'] ?? ''), true);
                if ($bin === false) fail_json('分片数据无效');
                if (strlen($bin) > 3145728) fail_json('分片过大');
                $reset = !empty($in['reset']);
                $paths = watch_h264_paths($itemId);
                $lock = @fopen($paths['lock'], 'c');
                if (!$lock) fail_json('无法写入缓存', 500);
                @flock($lock, LOCK_EX);
                if (is_file($paths['final']) && filesize($paths['final']) > 20000) {
                    @unlink($paths['part']);
                    @flock($lock, LOCK_UN); @fclose($lock);
                    ok_json(['status' => 'ready', 'offset' => filesize($paths['final'])]);
                }
                clearstatcache(true, $paths['part']);
                $cur = is_file($paths['part']) ? filesize($paths['part']) : 0;
                if (!$reset && $offset !== 0 && $cur !== $offset) {
                    @flock($lock, LOCK_UN); @fclose($lock);
                    http_response_code(409);
                    header('Content-Type: application/json; charset=utf-8');
                    header('Cache-Control: no-store');
                    echo json_encode(['ok' => false, 'error' => '上传偏移不一致', 'code' => 'OFFSET_MISMATCH', 'expected' => $cur], JSON_UNESCAPED_UNICODE);
                    exit;
                }
                $fp = ($reset || $offset === 0) ? @fopen($paths['part'], 'wb') : @fopen($paths['part'], 'ab');
                if (!$fp) { @flock($lock, LOCK_UN); @fclose($lock); fail_json('无法写入分片', 500); }
                $written = fwrite($fp, $bin);
                fclose($fp);
                clearstatcache(true, $paths['part']);
                $newSize = is_file($paths['part']) ? filesize($paths['part']) : 0;
                if ($written === false || $written !== strlen($bin)) {
                    @flock($lock, LOCK_UN); @fclose($lock);
                    fail_json('片源分片写入失败', 500);
                }
                $eof = !empty($in['eof']) || $newSize >= $total;
                $done = false;
                if ($eof && $newSize >= 20000) {
                    if (@rename($paths['part'], $paths['final'])) {
                        watch_h264_write_meta($itemId, ['status' => 'ready', 'size' => $newSize, 'at' => time()]);
                        $done = true;
                    }
                }
                if (!$done) {
                    watch_h264_write_meta($itemId, ['status' => 'uploading', 'offset' => $newSize, 'total' => $total, 'at' => time()]);
                }
                @flock($lock, LOCK_UN); @fclose($lock);
                ok_json(['status' => $done ? 'ready' : 'uploading', 'offset' => $newSize]);
            }
            case 'web_play_info': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, false);
                $roomId = intval($room['id']);
                $itemId = trim((string)($room['playback_item_id'] ?? ''));
                if ($itemId === '') $itemId = trim((string)($room['item_id'] ?? ''));
                if (!preg_match('/^\d{1,30}$/', $itemId)) {
                    $itemId = trim((string)($in['item_id'] ?? ''));
                }
                if (!preg_match('/^\d{1,30}$/', $itemId)) {
                    fail_json('当前分集暂无网页可播放的片源', 404, ['code' => 'NO_ITEM']);
                }
                $seriesId = (string)($room['series_id'] ?? '');
                $allowedDefs = ['720p', '480p', '360p'];
                $def = trim((string)($in['definition'] ?? '480p'));
                if (!in_array($def, $allowedDefs, true)) $def = '480p';
                $cacheKey = $seriesId . '|' . $itemId . '|' . $def;

                $storeStream = function ($payload, $ttl = 1200) use ($pdo) {
                    $token = bin2hex(random_bytes(18));
                    $st = $pdo->prepare("INSERT INTO watch_streams (token,payload,expires_at,created_at) VALUES (?,?,DATE_ADD(NOW(), INTERVAL ? SECOND),NOW())");
                    $st->execute([$token, json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $ttl]);
                    return $token;
                };

                $assetRow = watch_asset_row($pdo, $roomId, $itemId);
                $assetPaths = watch_asset_paths($itemId);
                $assetReady = is_file($assetPaths['plain']) && filesize($assetPaths['plain']) > 10000;

                // 浏览器已明确不支持 HEVC 并请求 H.264 兼容片源时：直接检查成品，就绪立即返回，未就绪立刻回 TRANSCODING。
                // 不再先走上游 play-info 解析，避免大跨度切集时每次重试都被上游耗时拖慢。
                $earlyRequireH264 = !empty($in['require_h264']);
                if ($earlyRequireH264) {
                    $earlyH264Paths = watch_h264_paths($itemId);
                    $earlyH264Ready = is_file($earlyH264Paths['final']) && filesize($earlyH264Paths['final']) > 20000;
                    if (!$earlyH264Ready) {
                        fail_json('正在准备兼容浏览器的画面，请稍候…', 409, ['code' => 'TRANSCODING', 'retry_ms' => 500]);
                    }
                    $localPayload = [
                        'mode' => 'legacy',
                        'local_path' => $earlyH264Paths['final'],
                        'item_id' => $itemId,
                        'definition' => $def,
                        'width' => 640,
                        'height' => 360,
                        'duration' => 0,
                        'codec' => 'h264',
                    ];
                    $token = $storeStream($localPayload, 1800);
                    ok_json([
                        'mode' => 'legacy',
                        'token' => $token,
                        'width' => 640,
                        'height' => 360,
                        'duration' => 0,
                        'item_id' => $itemId,
                        'episode_index' => intval($room['playback_item_index'] ?? 0),
                        'local' => true,
                        'codec' => 'h264',
                    ]);
                }

                // 1) 已缓存过 DASH 元数据的集数直接返回，跳过上游 play-info；
                // 2) 否则只要本地已有 App 解密片源，优先直接原生流播放（零上游解析、切集最快，且 403 分集也能播）；
                // 3) 都没有才请求官网网页接口并缓存。
                $meta = watch_meta_cache_read($cacheKey, 600);
                $dashPayload = null; $fast = null;
                if ($meta && !empty($meta['payload'])) {
                    $dashPayload = $meta['payload'];
                    $fast = $meta['fast'] ?? null;
                    if ($dashPayload['mode'] === 'dash' && empty($fast)) {
                        // 旧缓存缺少内联 init/sidx 时补算一次并回写
                        $fast = watch_dash_fast_meta($dashPayload);
                        if ($fast) watch_meta_cache_write($cacheKey, ['payload' => $dashPayload, 'fast' => $fast]);
                    }
                } elseif (!$assetReady && !($meta && !empty($meta['negative']))) {
                    $up = watch_upstream_play_info($seriesId, $itemId, $def);
                    if ($up && empty($up['_err'])) {
                        if (!empty($up['play_info']) && is_array($up['play_info'])) {
                            $pi = $up['play_info'];
                            $audio = is_array($pi['audio'] ?? null) ? $pi['audio'] : [];
                            if (!empty($pi['main_url']) && !empty($pi['player_access_key'])) {
                                $dashPayload = [
                                    'mode' => 'dash',
                                    'main' => (string)$pi['main_url'],
                                    'backup' => (string)($pi['backup_url'] ?? ''),
                                    'key' => (string)$pi['player_access_key'],
                                    'width' => intval($pi['width'] ?? 0),
                                    'height' => intval($pi['height'] ?? 0),
                                    'duration' => floatval($pi['duration'] ?? 0),
                                    'init_range' => (string)($pi['init_range'] ?? ''),
                                    'index_range' => (string)($pi['index_range'] ?? ''),
                                    'audio' => [
                                        'main' => (string)($audio['main_url'] ?? ''),
                                        'backup' => (string)($audio['backup_url'] ?? ''),
                                        'key' => (string)($audio['player_access_key'] ?? $pi['player_access_key']),
                                        'init_range' => (string)($audio['init_range'] ?? ''),
                                        'index_range' => (string)($audio['index_range'] ?? ''),
                                    ],
                                ];
                            }
                        } elseif (!empty($up['legacy_play_info']) && is_array($up['legacy_play_info'])) {
                            $lp = $up['legacy_play_info'];
                            if (!empty($lp['main_url'])) {
                                $dashPayload = [
                                    'mode' => 'legacy',
                                    'main' => (string)$lp['main_url'],
                                    'width' => intval($lp['width'] ?? 0),
                                    'height' => intval($lp['height'] ?? 0),
                                    'duration' => floatval($lp['duration'] ?? 0),
                                ];
                            }
                        }
                    }
                    if ($dashPayload && $dashPayload['mode'] === 'dash') {
                        $fast = watch_dash_fast_meta($dashPayload);
                        watch_meta_cache_write($cacheKey, ['payload' => $dashPayload, 'fast' => $fast]);
                    } elseif ($dashPayload) {
                        watch_meta_cache_write($cacheKey, ['payload' => $dashPayload, 'fast' => null]);
                    } else {
                        watch_meta_cache_write($cacheKey, ['negative' => true]);
                    }
                }

                if ($dashPayload) {
                    $dashPayload['item_id'] = $itemId;
                    $dashPayload['definition'] = $def;
                    $token = $storeStream($dashPayload);
                    $res = [
                        'mode' => $dashPayload['mode'],
                        'token' => $token,
                        'width' => intval($dashPayload['width'] ?? 0),
                        'height' => intval($dashPayload['height'] ?? 0),
                        'duration' => floatval($dashPayload['duration'] ?? 0),
                        'item_id' => $itemId,
                        'episode_index' => intval($room['playback_item_index'] ?? 0),
                        'keys' => $dashPayload['mode'] === 'dash' ? [
                            'video' => $dashPayload['key'],
                            'audio' => (string)($dashPayload['audio']['key'] ?? $dashPayload['key']),
                        ] : null,
                        'ranges' => $dashPayload['mode'] === 'dash' ? [
                            'video' => ['init' => $dashPayload['init_range'], 'index' => $dashPayload['index_range']],
                            'audio' => ['init' => (string)($dashPayload['audio']['init_range'] ?? ''), 'index' => (string)($dashPayload['audio']['index_range'] ?? '')],
                        ] : null,
                    ];
                    if ($fast && $dashPayload['mode'] === 'dash') {
                        $res['fast'] = true;
                        $res['init'] = ['video' => $fast['init_video'], 'audio' => $fast['init_audio']];
                        $res['segments'] = ['video' => $fast['segments_video'], 'audio' => $fast['segments_audio']];
                    }
                    ok_json($res);
                }

                // 网页接口 403 / 不可用的分集：改走房主客户端推送并经服务端纯 PHP 解密好的本地 MP4。
                // 若房主已转码上传 H.264（480p），所有浏览器都能直接原生播放；否则先返回 HEVC 源，
                // 网页检测到浏览器不支持 HEVC 时会带 require_h264=1 重试，等房主后台转码完成再播放。
                $h264Paths = watch_h264_paths($itemId);
                $h264Ready = is_file($h264Paths['final']) && filesize($h264Paths['final']) > 20000;
                $requireH264 = !empty($in['require_h264']);
                if ($h264Ready) {
                    $localPayload = [
                        'mode' => 'legacy',
                        'local_path' => $h264Paths['final'],
                        'item_id' => $itemId,
                        'definition' => $def,
                        'width' => 640,
                        'height' => 360,
                        'duration' => 0,
                        'codec' => 'h264',
                    ];
                    $token = $storeStream($localPayload, 1800);
                    ok_json([
                        'mode' => 'legacy',
                        'token' => $token,
                        'width' => 640,
                        'height' => 360,
                        'duration' => 0,
                        'item_id' => $itemId,
                        'episode_index' => intval($room['playback_item_index'] ?? 0),
                        'local' => true,
                        'codec' => 'h264',
                    ]);
                }
                if ($requireH264) {
                    fail_json('正在准备兼容浏览器的画面，请稍候…', 409, ['code' => 'TRANSCODING', 'retry_ms' => 650]);
                }
                if ($assetRow) {
                    $ready = $assetReady;
                    if (!$ready) {
                        // 后台下载+解密需要几秒，这里是短等待窗口：就绪即返回，网页无感秒开
                        $deadline = microtime(true) + 2.0;
                        while (microtime(true) < $deadline) {
                            if (($assetRow['status'] ?? '') === 'failed') break;
                            usleep(140000);
                            clearstatcache(true, $assetPaths['plain']);
                            if (is_file($assetPaths['plain']) && filesize($assetPaths['plain']) > 10000) { $ready = true; break; }
                        }
                    }
                    if ($ready) {
                        $asset = json_decode((string)$assetRow['asset_json'], true);
                        if (!is_array($asset)) $asset = [];
                        $codec = strtolower(trim((string)($asset['codec'] ?? 'hevc')));
                        if ($codec === '') $codec = 'hevc';
                        $localPayload = [
                            'mode' => 'legacy',
                            'local_path' => $assetPaths['plain'],
                            'item_id' => $itemId,
                            'definition' => $def,
                            'width' => intval($asset['width'] ?? 1280),
                            'height' => intval($asset['height'] ?? 720),
                            'duration' => 0,
                            'codec' => $codec,
                        ];
                        $token = $storeStream($localPayload, 1800);
                        ok_json([
                            'mode' => 'legacy',
                            'token' => $token,
                            'width' => intval($asset['width'] ?? 1280),
                            'height' => intval($asset['height'] ?? 720),
                            'duration' => 0,
                            'item_id' => $itemId,
                            'episode_index' => intval($room['playback_item_index'] ?? 0),
                            'local' => true,
                            'codec' => $codec,
                        ]);
                    }
                    if (($assetRow['status'] ?? '') === 'failed') {
                        fail_json('当前分集片源正在重新获取，请稍候…', 409, ['code' => 'PREPARING', 'retry_ms' => 900]);
                    }
                    fail_json('正在准备第 ' . (intval($room['playback_item_index'] ?? 0) + 1) . ' 集片源，请稍候…', 409, ['code' => 'PREPARING', 'retry_ms' => 550]);
                }
                if ($meta && !empty($meta['negative'])) {
                    fail_json('正在同步当前分集片源，请稍候…', 409, ['code' => 'ASSET_MISSING', 'retry_ms' => 900]);
                }
                fail_json('片源暂时无法获取，请稍后重试', 422, ['code' => 'UPSTREAM']);
            }
            case 'create': {
                if ($method !== 'POST') fail_json('POST required', 405);
                $hostName = trim((string)($in['host_name'] ?? '房主'));
                if ($hostName === '') $hostName = '房主';
                if (mb_strlen($hostName) > 20) fail_json('昵称最多 20 个字');
                $series = $in['series'] ?? null;
                $seriesId = trim((string)($in['series_id'] ?? ($series['series_id'] ?? '')));
                $seriesName = trim((string)($in['series_name'] ?? ($series['name'] ?? '')));
                if (!is_array($series) || $seriesId === '' || $seriesName === '') fail_json('请先选择要放映的短剧');
                $series['series_id'] = $seriesId;
                $series['name'] = $seriesName;
                if (empty($series['cover']) && !empty($in['cover'])) $series['cover'] = (string)$in['cover'];
                $seriesJson = json_encode($series, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                if (strlen($seriesJson) > 300000) fail_json('剧集信息过大，请重新选择');
                $title = trim((string)($in['title'] ?? ''));
                if ($title === '') $title = mb_substr($seriesName, 0, 18) . ' 放映厅';
                if (mb_strlen($title) > 40) fail_json('房间名称最多 40 个字');
                $password = (string)($in['password'] ?? '');
                if (!empty($in['no_password'])) $password = '';
                if ($password !== '' && (mb_strlen($password) < 2 || mb_strlen($password) > 24)) fail_json('房间密码需为 2-24 位');
                $passwordHash = $password !== '' ? password_hash($password, PASSWORD_DEFAULT) : '';
                $maxMembers = intval($in['max_members'] ?? 6);
                if ($maxMembers < 2) $maxMembers = 2;
                if ($maxMembers > 20) $maxMembers = 20;
                $rosterIn = $in['roster'] ?? [];
                if (is_string($rosterIn)) $rosterIn = preg_split('/[\r\n,，、;；]+/u', $rosterIn);
                if (!is_array($rosterIn)) $rosterIn = [];
                $roster = [];
                foreach ($rosterIn as $name) {
                    $name = trim((string)$name);
                    if ($name === '') continue;
                    if (mb_strlen($name) > 20) fail_json('固定成员昵称最多 20 个字');
                    if ($name === $hostName) fail_json('固定成员名单里不需要填写房主自己的昵称');
                    if (!in_array($name, $roster, true)) $roster[] = $name;
                }
                if (count($roster) > 19) fail_json('固定成员最多 19 人');
                if (count($roster) > $maxMembers - 1) fail_json('固定成员人数不能超过人数上限（不含房主），请调高人数上限或减少名单');
                $itemIndex = max(0, intval($in['item_index'] ?? 0));
                $itemId = mb_substr(trim((string)($in['item_id'] ?? '')), 0, 120);
                $episodeName = mb_substr(trim((string)($in['episode_name'] ?? '')), 0, 120);
                if ($episodeName === '') $episodeName = '第 ' . ($itemIndex + 1) . ' 集';
                $cover = mb_substr(trim((string)($in['cover'] ?? ($series['cover'] ?? ''))), 0, 500);

                $code = watch_unique_code($pdo);
                $inviteToken = bin2hex(random_bytes(16));
                $hostToken = bin2hex(random_bytes(24));
                $memberToken = $hostToken;
                $nowMs = watch_now_ms();
                $st = $pdo->prepare("INSERT INTO watch_rooms
                    (code,invite_token,host_token,title,series_id,series_name,cover,series_json,item_index,item_id,episode_name,host_name,password_hash,max_members,roster_json,status,playing,position_ms,playback_rate,state_seq,state_updated_ms,playback_item_index,playback_item_id,live_browser,host_last_seen_at,created_at,updated_at,expires_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',0,0,1.00,1,?,?,?,0,NOW(3),NOW(3),NOW(3),DATE_ADD(NOW(3), INTERVAL 12 HOUR))");
                $st->execute([$code, $inviteToken, $hostToken, $title, $seriesId, mb_substr($seriesName, 0, 120), $cover, $seriesJson, $itemIndex, $itemId, $episodeName, $hostName, $passwordHash, $maxMembers, json_encode(array_values($roster), JSON_UNESCAPED_UNICODE), $nowMs, $itemIndex, $itemId]);
                $roomId = intval($pdo->lastInsertId());
                $ms = $pdo->prepare("INSERT INTO watch_members (room_id,name,role,member_token,device_id,client_type,status,joined_at,last_seen_at) VALUES (?,?,'host',?,?,'desktop','active',NOW(3),NOW(3))");
                $ms->execute([$roomId, $hostName, $memberToken, mb_substr(trim((string)($in['device_id'] ?? '')), 0, 80)]);
                $memberId = intval($pdo->lastInsertId());
                watch_system_msg($pdo, $roomId, $hostName . ' 创建了放映厅');
                watch_record_touch($pdo, $roomId, $in['account_id'] ?? '', 'host', $hostName);
                $rs = $pdo->prepare("SELECT * FROM watch_rooms WHERE id=? LIMIT 1");
                $rs->execute([$roomId]);
                $room = $rs->fetch();
                $snap = watch_room_public($pdo, $room, true);
                $snap['members'] = watch_room_members($pdo, $roomId);
                ok_json([
                    'room_id' => $roomId,
                    'code' => $code,
                    'invite_token' => $inviteToken,
                    'invite_url' => base_url('/watch.php?room=' . $code . '&invite=' . $inviteToken),
                    'host_token' => $hostToken,
                    'member_id' => $memberId,
                    'member_name' => $hostName,
                    'role' => 'host',
                    'password' => $password,
                    'room' => $snap,
                ]);
                break;
            }
            case 'info': {
                $room = watch_find_room($pdo, $in);
                $snap = watch_room_public($pdo, $room, false);
                $snap['members'] = watch_room_members($pdo, intval($room['id']));
                ok_json(['room' => $snap]);
                break;
            }
            case 'join': {
                if ($method !== 'POST') fail_json('POST required', 405);
                $room = watch_find_room($pdo, $in);
                $roomId = intval($room['id']);
                $password = (string)($in['password'] ?? '');
                if ((string)($room['password_hash'] ?? '') !== '') {
                    if ($password === '' || !password_verify($password, $room['password_hash'])) {
                        fail_json('房间密码不正确', 403, ['code' => 'PASSWORD']);
                    }
                }
                $name = trim((string)($in['name'] ?? ''));
                if ($name === '' || mb_strlen($name) > 20) fail_json('请输入 1-20 个字的昵称');
                $roster = watch_room_roster($room);
                if ($roster && !in_array($name, $roster, true)) {
                    fail_json('该房间仅限指定成员加入，请选择名单内的昵称', 403, ['code' => 'NOT_IN_ROSTER', 'roster' => $roster]);
                }
                if ($name === $room['host_name']) fail_json('该昵称已被房主使用，请更换昵称', 409, ['code' => 'NAME_TAKEN']);
                $deviceId = mb_substr(trim((string)($in['device_id'] ?? '')), 0, 80);
                $clientType = ($in['client_type'] ?? '') === 'web' ? 'web' : 'desktop';
                $st = $pdo->prepare("SELECT * FROM watch_members WHERE room_id=? AND name=? LIMIT 1");
                $st->execute([$roomId, $name]);
                $existing = $st->fetch();
                $newToken = bin2hex(random_bytes(24));
                $freshRow = false;
                if ($existing) {
                    if ($existing['role'] === 'host') fail_json('该昵称已被房主使用，请更换昵称', 409, ['code' => 'NAME_TAKEN']);
                    if ($existing['status'] === 'kicked') fail_json('你已被房主移出放映厅，暂时无法再次加入', 403, ['code' => 'KICKED']);
                    $seenTs = strtotime($existing['last_seen_at']);
                    $online = $existing['status'] === 'active' && $seenTs !== false && (time() - $seenTs) <= 25;
                    $sameDevice = $deviceId !== '' && (string)($existing['device_id'] ?? '') === $deviceId;
                    if ($online && !$sameDevice) fail_json('该昵称已在房间内，请更换昵称或等待对方离开', 409, ['code' => 'NAME_TAKEN']);
                    $up = $pdo->prepare("UPDATE watch_members SET member_token=?, device_id=?, client_type=?, status='active', last_seen_at=NOW(3) WHERE id=?");
                    $up->execute([$newToken, $deviceId, $clientType, intval($existing['id'])]);
                    $memberId = intval($existing['id']);
                    $freshRow = true;
                    if ($online && $sameDevice) {
                        watch_system_msg($pdo, $roomId, $name . ' 重新连接了放映厅');
                    }
                } else {
                    $cnt = $pdo->prepare("SELECT COUNT(*) FROM watch_members WHERE room_id=? AND status='active' AND (role='host' OR last_seen_at >= DATE_SUB(NOW(3), INTERVAL 25 SECOND))");
                    $cnt->execute([$roomId]);
                    if (intval($cnt->fetchColumn()) >= intval($room['max_members'])) {
                        fail_json('房间人数已满（上限 ' . intval($room['max_members']) . ' 人）', 409, ['code' => 'FULL']);
                    }
                    $ins = $pdo->prepare("INSERT INTO watch_members (room_id,name,role,member_token,device_id,client_type,status,joined_at,last_seen_at) VALUES (?,?,'guest',?,?,?,'active',NOW(3),NOW(3))");
                    $ins->execute([$roomId, $name, $newToken, $deviceId, $clientType]);
                    $memberId = intval($pdo->lastInsertId());
                    watch_system_msg($pdo, $roomId, $name . ' 加入了放映厅');
                }
                $rs = $pdo->prepare("SELECT * FROM watch_rooms WHERE id=? LIMIT 1");
                $rs->execute([$roomId]);
                $room = $rs->fetch();
                watch_record_touch($pdo, $roomId, $in['account_id'] ?? '', 'guest', $name);
                $snap = watch_room_public($pdo, $room, true);
                $snap['members'] = watch_room_members($pdo, $roomId);
                ok_json([
                    'room_id' => $roomId,
                    'code' => (string)$room['code'],
                    'member_id' => $memberId,
                    'member_token' => $newToken,
                    'member_name' => $name,
                    'role' => 'guest',
                    'rejoined' => $freshRow,
                    'room' => $snap,
                ]);
                break;
            }
            case 'poll': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, false);
                $roomId = intval($room['id']);
                $mid = intval($member['id']);
                $pdo->prepare("UPDATE watch_members SET last_seen_at=NOW(3) WHERE id=?")->execute([$mid]);
                if ($member['role'] === 'host') {
                    $wasOffline = true;
                    if (!empty($room['host_last_seen_at'])) {
                        $hTs = strtotime($room['host_last_seen_at']);
                        $wasOffline = $hTs === false || (time() - $hTs) > 20;
                    }
                    if ($wasOffline && intval($room['playing']) === 1) {
                        // 房主重新上线：先把进度冻结到掉线时刻并切换为暂停，等房主进入播放器后再继续放映。
                        $frozen = watch_room_public($pdo, $room, false);
                        $pdo->prepare("UPDATE watch_rooms SET playing=0, position_ms=?, live_browser=0, state_seq=state_seq+1, state_updated_ms=?, host_last_seen_at=NOW(3), updated_at=NOW(3) WHERE id=?")
                            ->execute([intval($frozen['position_ms']), watch_now_ms(), $roomId]);
                    } else {
                        $pdo->prepare("UPDATE watch_rooms SET host_last_seen_at=NOW(3) WHERE id=?")->execute([$roomId]);
                    }
                }
                $since = max(0, intval($in['since_message_id'] ?? 0));
                if ($since <= 0) {
                    $st = $pdo->prepare("SELECT * FROM watch_messages WHERE room_id=? ORDER BY id DESC LIMIT 80");
                    $st->execute([$roomId]);
                    $rows = array_reverse($st->fetchAll());
                } else {
                    $st = $pdo->prepare("SELECT * FROM watch_messages WHERE room_id=? AND id>? ORDER BY id ASC LIMIT 100");
                    $st->execute([$roomId, $since]);
                    $rows = $st->fetchAll();
                }
                $messages = array_map('watch_message_public', $rows);
                $st = $pdo->prepare("SELECT * FROM watch_signals WHERE to_member_id=? AND room_id=? ORDER BY id ASC LIMIT 30");
                $st->execute([$mid, $roomId]);
                $sigRows = $st->fetchAll();
                $signals = [];
                if ($sigRows) {
                    $ids = [];
                    foreach ($sigRows as $sr) {
                        $ids[] = intval($sr['id']);
                        $payload = json_decode((string)$sr['payload'], true);
                        if (is_array($payload)) {
                            $payload['_from'] = intval($sr['from_member_id']);
                            $payload['id'] = intval($sr['id']);
                            $signals[] = $payload;
                        }
                    }
                    $ph = implode(',', array_fill(0, count($ids), '?'));
                    $pdo->prepare("DELETE FROM watch_signals WHERE id IN ($ph)")->execute($ids);
                }
                // 重新读取房间，确保状态最新
                $rs = $pdo->prepare("SELECT * FROM watch_rooms WHERE id=? LIMIT 1");
                $rs->execute([$roomId]);
                $room = $rs->fetch();
                $snap = watch_room_public($pdo, $room, !empty($in['include_series']));
                $snap['members'] = watch_room_members($pdo, $roomId);
                ok_json([
                    'room' => $snap,
                    'messages' => $messages,
                    'signals' => $signals,
                    'member_id' => $mid,
                    'role' => $member['role'],
                    'server_time_ms' => watch_now_ms(),
                ]);
                break;
            }
            case 'state': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, true);
                $roomId = intval($room['id']);
                $playing = !empty($in['playing']) ? 1 : 0;
                $pos = max(0, min(86400000, intval($in['position_ms'] ?? 0)));
                $rate = floatval($in['rate'] ?? 1);
                if ($rate < 0.25) $rate = 0.25;
                if ($rate > 4) $rate = 4;
                $rate = round($rate, 2);
                $itemIndex = max(0, intval($in['item_index'] ?? 0));
                $itemId = mb_substr(trim((string)($in['item_id'] ?? '')), 0, 120);
                $live = !empty($in['live_browser']) ? 1 : 0;
                $nowMs = (int)round(microtime(true) * 1000);
                $st = $pdo->prepare("UPDATE watch_rooms SET playing=?, position_ms=?, playback_rate=?, playback_item_index=?, playback_item_id=?, live_browser=?, state_seq=state_seq+1, state_updated_ms=?, status=IF(status='closed','closed','playing'), host_last_seen_at=NOW(3), updated_at=NOW(3) WHERE id=?");
                $st->execute([$playing, $pos, $rate, $itemIndex, $itemId, $live, $nowMs, $roomId]);
                $seqSt = $pdo->prepare("SELECT state_seq FROM watch_rooms WHERE id=? LIMIT 1");
                $seqSt->execute([$roomId]);
                ok_json(['state_seq' => intval($seqSt->fetchColumn()), 'state_updated_ms' => $nowMs]);
                break;
            }
            case 'chat': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, false);
                $roomId = intval($room['id']);
                $mid = intval($member['id']);
                $text = trim((string)($in['text'] ?? ''));
                if ($text === '') fail_json('请输入聊天内容');
                if (mb_strlen($text) > 300) fail_json('聊天内容最多 300 个字');
                $pdo->prepare("UPDATE watch_members SET last_seen_at=NOW(3) WHERE id=?")->execute([$mid]);
                $last = $pdo->prepare("SELECT created_at FROM watch_messages WHERE room_id=? AND member_id=? ORDER BY id DESC LIMIT 1");
                $last->execute([$roomId, $mid]);
                $lastAt = $last->fetchColumn();
                if ($lastAt && (microtime(true) - strtotime($lastAt)) < 0.35) fail_json('发送太快了，请稍等片刻', 429, ['code' => 'SLOW']);
                $st = $pdo->prepare("INSERT INTO watch_messages (room_id,member_id,sender_name,sender_role,kind,content,created_at) VALUES (?,?,?,?,'chat',?,NOW(3))");
                $st->execute([$roomId, $mid, $member['name'], $member['role'], $text]);
                $id = intval($pdo->lastInsertId());
                $ms = $pdo->prepare("SELECT * FROM watch_messages WHERE id=? LIMIT 1");
                $ms->execute([$id]);
                ok_json(['message' => watch_message_public($ms->fetch())]);
                break;
            }
            case 'signal': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, false);
                $roomId = intval($room['id']);
                $toId = intval($in['to_member_id'] ?? 0);
                $payload = $in['payload'] ?? null;
                if ($toId <= 0 || !is_array($payload)) fail_json('信令参数无效');
                $ts = $pdo->prepare("SELECT id FROM watch_members WHERE id=? AND room_id=? LIMIT 1");
                $ts->execute([$toId, $roomId]);
                if (!$ts->fetchColumn()) fail_json('目标成员不存在', 400, ['code' => 'NO_TARGET']);
                $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                if (strlen($json) > 260000) fail_json('信令内容过大');
                $pdo->prepare("INSERT INTO watch_signals (room_id,from_member_id,to_member_id,payload,created_at) VALUES (?,?,?,?,NOW(3))")->execute([$roomId, intval($member['id']), $toId, $json]);
                ok_json(['queued' => true]);
                break;
            }
            case 'leave': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, false);
                $roomId = intval($room['id']);
                $mid = intval($member['id']);
                if ($member['role'] === 'host') {
                    $pdo->prepare("UPDATE watch_rooms SET playing=0, live_browser=0, state_seq=state_seq+1, state_updated_ms=?, updated_at=NOW(3) WHERE id=?")->execute([watch_now_ms(), $roomId]);
                    $pdo->prepare("UPDATE watch_members SET status='left', last_seen_at=NOW(3) WHERE id=?")->execute([$mid]);
                    $next = watch_transfer_host($pdo, $room);
                    ok_json([
                        'left' => true,
                        'transferred_to' => $next ? (string)$next['name'] : '',
                        'transferred_member_id' => $next ? intval($next['id']) : 0,
                    ]);
                }
                $pdo->prepare("UPDATE watch_members SET status='left', last_seen_at=NOW(3) WHERE id=?")->execute([$mid]);
                $pdo->prepare("DELETE FROM watch_signals WHERE from_member_id=? OR to_member_id=?")->execute([$mid, $mid]);
                watch_system_msg($pdo, $roomId, $member['name'] . ' 离开了放映厅');
                $hs = $pdo->prepare("SELECT id FROM watch_members WHERE room_id=? AND role='host' LIMIT 1");
                $hs->execute([$roomId]);
                $hostId = intval($hs->fetchColumn());
                if ($hostId > 0) {
                    $payload = json_encode(['type' => 'viewer_gone', 'member_id' => $mid], JSON_UNESCAPED_UNICODE);
                    $pdo->prepare("INSERT INTO watch_signals (room_id,from_member_id,to_member_id,payload,created_at) VALUES (?,?,?,?,NOW(3))")->execute([$roomId, $mid, $hostId, $payload]);
                }
                ok_json(['left' => true]);
                break;
            }
            case 'kick': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, true);
                $roomId = intval($room['id']);
                $targetId = intval($in['member_id'] ?? 0);
                $ts = $pdo->prepare("SELECT * FROM watch_members WHERE id=? AND room_id=? LIMIT 1");
                $ts->execute([$targetId, $roomId]);
                $target = $ts->fetch();
                if (!$target) fail_json('成员不存在', 400, ['code' => 'NO_TARGET']);
                if ($target['role'] === 'host') fail_json('不能移出房主', 400);
                $pdo->prepare("UPDATE watch_members SET status='kicked', last_seen_at=NOW(3) WHERE id=?")->execute([$targetId]);
                $pdo->prepare("DELETE FROM watch_signals WHERE from_member_id=? OR to_member_id=?")->execute([$targetId, $targetId]);
                watch_system_msg($pdo, $roomId, $target['name'] . ' 已被房主移出放映厅');
                ok_json(['kicked' => $targetId]);
                break;
            }
            case 'close': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, true);
                $roomId = intval($room['id']);
                $pdo->prepare("UPDATE watch_rooms SET status='closed', playing=0, live_browser=0, updated_at=NOW(3) WHERE id=?")->execute([$roomId]);
                $pdo->prepare("DELETE FROM watch_signals WHERE room_id=?")->execute([$roomId]);
                watch_system_msg($pdo, $roomId, '房主结束了放映厅');
                ok_json(['closed' => true]);
                break;
            }
            case 'refresh_invite': {
                if ($method !== 'POST') fail_json('POST required', 405);
                [$room, $member] = watch_auth($pdo, $in, true);
                $roomId = intval($room['id']);
                $token = bin2hex(random_bytes(16));
                $pdo->prepare("UPDATE watch_rooms SET invite_token=?, updated_at=NOW(3) WHERE id=?")->execute([$token, $roomId]);
                ok_json([
                    'invite_token' => $token,
                    'invite_url' => base_url('/watch.php?room=' . $room['code'] . '&invite=' . $token),
                    'code' => (string)$room['code'],
                ]);
                break;
            }
            case 'records': {
                $accountId = mb_substr(trim((string)($in['account_id'] ?? '')), 0, 80);
                if ($accountId === '') { ok_json(['items' => []]); break; }
                $st = $pdo->prepare("SELECT wr.room_id, wr.role, wr.member_name, wr.created_at, wr.updated_at,
                        r.code, r.title, r.series_name, r.cover, r.episode_name, r.host_name, r.status AS room_status,
                        r.playing, r.position_ms, r.host_last_seen_at, r.expires_at, r.max_members
                    FROM watch_records wr JOIN watch_rooms r ON r.id = wr.room_id
                    WHERE wr.account_id=? ORDER BY wr.updated_at DESC, wr.id DESC LIMIT 30");
                $st->execute([$accountId]);
                $items = [];
                $now = time();
                foreach ($st->fetchAll() as $row) {
                    $expired = strtotime($row['expires_at']) <= $now;
                    $closed = $row['room_status'] === 'closed' || $expired;
                    $hostTs = $row['host_last_seen_at'] ? strtotime($row['host_last_seen_at']) : false;
                    $items[] = [
                        'room_id' => intval($row['room_id']),
                        'code' => (string)$row['code'],
                        'role' => (string)$row['role'],
                        'member_name' => (string)$row['member_name'],
                        'title' => (string)$row['title'],
                        'series_name' => (string)$row['series_name'],
                        'cover' => (string)$row['cover'],
                        'episode_name' => (string)$row['episode_name'],
                        'host_name' => (string)$row['host_name'],
                        'max_members' => intval($row['max_members']),
                        'status' => $closed ? 'closed' : (string)$row['room_status'],
                        'playing' => intval($row['playing']) === 1,
                        'host_online' => $hostTs !== false && ($now - $hostTs) <= 20,
                        'position_ms' => intval($row['position_ms']),
                        'created_at' => (string)$row['created_at'],
                        'updated_at' => (string)$row['updated_at'],
                        'can_restore_local' => !$closed && $row['role'] === 'host',
                    ];
                }
                ok_json(['items' => $items]);
                break;
            }
            default:
                fail_json('未知多人影院接口: ' . $short, 400);
        }
    } catch (Throwable $e) {
        fail_json('多人影院服务错误：' . $e->getMessage(), 500);
    }
}
