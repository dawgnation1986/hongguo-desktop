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

function client_ip() {
    $ip = $_SERVER['HTTP_CF_CONNECTING_IP'] ?? ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? ($_SERVER['REMOTE_ADDR'] ?? ''));
    $parts = explode(',', (string)$ip);
    return trim($parts[0]);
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