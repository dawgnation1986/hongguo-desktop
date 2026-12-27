<?php
if (!defined('HG_ROOT')) define('HG_ROOT', __DIR__);
$GLOBALS['HG_CONFIG'] = require HG_ROOT . '/config.php';
date_default_timezone_set($GLOBALS['HG_CONFIG']['timezone'] ?: 'Asia/Shanghai');

function cfg($key = null) {
    $c = $GLOBALS['HG_CONFIG'];
    return $key === null ? $c : ($c[$key] ?? null);
}

function db() {
    static $pdo = null;
    if ($pdo) return $pdo;
    $c = $GLOBALS['HG_CONFIG'];
    $dsn = 'mysql:host=' . $c['db_host'] . ';port=' . $c['db_port'] . ';dbname=' . $c['db_name'] . ';charset=utf8mb4';
    $pdo = new PDO($dsn, $c['db_user'], $c['db_pass'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $pdo->exec("SET time_zone = '+08:00'");
    return $pdo;
}

function json_out($data, $code = 200) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail_json($msg, $code = 400, $extra = []) {
    json_out(array_merge(['ok' => false, 'error' => $msg], $extra), $code);
}

function ok_json($data = []) {
    json_out(array_merge(['ok' => true], $data));
}

function body_json() {
    $raw = file_get_contents('php://input');
    $j = json_decode($raw, true);
    return is_array($j) ? $j : [];
}

function h($s) {
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

function base_url($path = '') {
    return rtrim(cfg('site_url'), '/') . '/' . ltrim($path, '/');
}

function cf_ipv4_cidrs() {
    // Cloudflare 官方 IPv4 回源段（https://www.cloudflare.com/ips-v4）
    return ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
}

function ip_in_v4_cidr($ip, $cidr) {
    if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) return false;
    $parts = explode('/', (string)$cidr);
    $bits = intval($parts[1] ?? 32);
    $ipLong = ip2long($ip);
    $netLong = ip2long($parts[0] ?? '');
    if ($ipLong === false || $netLong === false) return false;
    $mask = $bits >= 32 ? 0xFFFFFFFF : ((~((1 << (32 - $bits)) - 1)) & 0xFFFFFFFF);
    return ($ipLong & $mask) === ($netLong & $mask);
}

// 只有直连来源是本机 / 内网反代 / Cloudflare 节点时才采信转发头；否则客户端可伪造 CF-Connecting-IP 绕过限流与审计
function client_ip() {
    $remote = trim((string)($_SERVER['REMOTE_ADDR'] ?? ''));
    $trusted = false;
    if ($remote === '127.0.0.1' || $remote === '::1') {
        $trusted = true;
    } elseif (filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)
        && !filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
        $trusted = true;
    } else {
        foreach (cf_ipv4_cidrs() as $cidr) {
            if (ip_in_v4_cidr($remote, $cidr)) { $trusted = true; break; }
        }
    }
    if (!$trusted) return $remote;
    $cf = trim((string)($_SERVER['HTTP_CF_CONNECTING_IP'] ?? ''));
    if ($cf !== '' && filter_var($cf, FILTER_VALIDATE_IP)) return $cf;
    $xff = trim((string)($_SERVER['HTTP_X_FORWARDED_FOR'] ?? ''));
    if ($xff !== '') {
        $first = trim(explode(',', $xff)[0]);
        if (filter_var($first, FILTER_VALIDATE_IP)) return $first;
    }
    return $remote;
}

/* ---------------- 轻量文件限流（/tmp/hg-rl，无需数据库表） ---------------- */

function rl_file($bucket, $key) {
    $dir = rtrim(sys_get_temp_dir(), '/') . '/hg-rl';
    if (!is_dir($dir)) @mkdir($dir, 0777, true);
    // 约 1% 概率顺手清理一天前的旧计数文件
    if (mt_rand(1, 100) === 1) {
        foreach ((array)glob($dir . '/*.json') as $f) {
            if (is_file($f) && @filemtime($f) < time() - 86400) @unlink($f);
        }
    }
    return $dir . '/' . preg_replace('/[^a-z0-9_-]/i', '', (string)$bucket) . '-' . sha1((string)$key) . '.json';
}

function rl_load($file) {
    $j = is_file($file) ? json_decode((string)@file_get_contents($file), true) : null;
    return is_array($j) ? $j : ['n' => 0, 'at' => 0, 'until' => 0];
}

function rl_store($file, $st) {
    @file_put_contents($file, json_encode($st), LOCK_EX);
}

// 计数型限流：$windowSec 内最多 $max 次；超出后锁 $lockSec 秒。返回 0=放行，>0=需等待的秒数
function rate_limit_take($bucket, $key, $max, $windowSec, $lockSec = 0) {
    $file = rl_file($bucket, $key);
    $now = time();
    $st = rl_load($file);
    if (!empty($st['until']) && intval($st['until']) > $now) return intval($st['until']) - $now;
    if (intval($st['at'] ?? 0) <= 0 || $now - intval($st['at']) > $windowSec) {
        $st = ['n' => 0, 'at' => $now, 'until' => 0];
    }
    $st['n'] = intval($st['n'] ?? 0) + 1;
    if ($st['n'] > $max) {
        if ($lockSec > 0) $st['until'] = $now + $lockSec;
        rl_store($file, $st);
        return max(1, $lockSec > 0 ? $lockSec : intval($windowSec - ($now - intval($st['at']))));
    }
    rl_store($file, $st);
    return 0;
}

// 登录防爆破：连续失败 $maxFails 次锁 $lockSec 秒（窗口 $windowSec），成功后清零
function login_guard($bucket, $key, $maxFails = 5, $windowSec = 900, $lockSec = 900) {
    $st = rl_load(rl_file($bucket, $key));
    $now = time();
    if (!empty($st['until']) && intval($st['until']) > $now) return intval($st['until']) - $now;
    return 0;
}

function login_fail($bucket, $key, $maxFails = 5, $windowSec = 900, $lockSec = 900) {
    $file = rl_file($bucket, $key);
    $now = time();
    $st = rl_load($file);
    if (intval($st['at'] ?? 0) <= 0 || $now - intval($st['at']) > $windowSec) {
        $st = ['n' => 0, 'at' => $now, 'until' => 0];
    }
    $st['n'] = intval($st['n'] ?? 0) + 1;
    if ($st['n'] >= $maxFails) {
        $st = ['n' => 0, 'at' => $now, 'until' => $now + $lockSec];
    }
    rl_store($file, $st);
}

function login_clear($bucket, $key) {
    @unlink(rl_file($bucket, $key));
}

function cover_of($drama) {
    if (!empty($drama['cover_url'])) return $drama['cover_url'];
    return '/cover.php?id=' . intval($drama['id'] ?? 0) . '&t=' . rawurlencode($drama['title'] ?? '红果短剧') . '&c=' . rawurlencode($drama['category'] ?? '短剧');
}

function admin_bootstrap() {
    if (session_status() !== PHP_SESSION_ACTIVE) {
        session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax', 'secure' => (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https']);
        session_name('HGADMIN');
        session_start();
    }
}

function admin_require() {
    admin_bootstrap();
    if (empty($_SESSION['admin_id'])) fail_json('未登录或会话已过期', 401);
    return intval($_SESSION['admin_id']);
}

function table_exists($pdo, $table) {
    $st = $pdo->prepare('SHOW TABLES LIKE ?');
    $st->execute([$table]);
    return (bool)$st->fetchColumn();
}

// 低版本数据库按需补列：releases 增加应用增量包（app-only）信息；可重复调用
function releases_ensure_app_cols($pdo) {
    static $done = false;
    if ($done) return;
    try {
        $cols = $pdo->query('SHOW COLUMNS FROM releases')->fetchAll(PDO::FETCH_COLUMN);
        $defs = [
            'app_url' => "VARCHAR(600) NOT NULL DEFAULT ''",
            'app_sha256' => "VARCHAR(80) NOT NULL DEFAULT ''",
            'app_size_bytes' => "BIGINT NOT NULL DEFAULT 0",
            'app_base' => "VARCHAR(40) NOT NULL DEFAULT ''",
        ];
        foreach ($defs as $name => $def) {
            if (!in_array($name, $cols, true)) $pdo->exec("ALTER TABLE releases ADD COLUMN {$name} {$def}");
        }
    } catch (Throwable $e) {
        // 表缺失或权限不足时静默跳过，调用方按空值处理
    }
    $done = true;
}