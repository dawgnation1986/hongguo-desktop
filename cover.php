<?php
define('HG_ROOT', __DIR__);
require HG_ROOT . '/db.php';
$id = intval($_GET['id'] ?? 0);
$title = trim((string)($_GET['t'] ?? '红果短剧'));
$cat = trim((string)($_GET['c'] ?? '短剧'));
if ($id === 0 && $title === '') $title = '红果短剧';
$palettes = [
    ['#3b0d16', '#ff3b4e', '#ff8a5b'],
    ['#0f1b3d', '#3d6bff', '#7c4dff'],
    ['#1b1033', '#8a4dff', '#ff4d8d'],
    ['#0c2b24', '#16b78a', '#9be15d'],
    ['#2c1608', '#ff7a18', '#ffc837'],
    ['#231015', '#c9184a', '#ff758f'],
];
$p = $palettes[abs($id + strlen($title)) % count($palettes)];
header('Content-Type: image/svg+xml; charset=utf-8');
header('Cache-Control: public, max-age=86400');
$lines = [];
$len = mb_strlen($title);
$per = 8;
for ($i = 0; $i < $len && $i < 32; $i += $per) $lines[] = mb_substr($title, $i, $per);
$y = 250 - count($lines) * 26;
$textSvg = '';
foreach (array_slice($lines, 0, 4) as $i => $line) {
    $textSvg .= '<text x="34" y="' . ($y + $i * 58) . '" font-family="PingFang SC,Microsoft YaHei,Noto Sans SC,sans-serif" font-size="42" font-weight="800" fill="#fff" letter-spacing="1">' . h($line) . '</text>';
}
echo '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="540" viewBox="0 0 360 540">'
    . '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' . $p[0] . '"/><stop offset="0.58" stop-color="' . $p[1] . '"/><stop offset="1" stop-color="' . $p[2] . '"/></linearGradient>'
    . '<radialGradient id="r" cx="0.8" cy="0.15" r="0.8"><stop offset="0" stop-color="#ffffff" stop-opacity="0.36"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>'
    . '<filter id="b"><feGaussianBlur stdDeviation="26"/></filter></defs>'
    . '<rect width="360" height="540" fill="url(#g)"/><rect width="360" height="540" fill="url(#r)"/>'
    . '<circle cx="285" cy="95" r="110" fill="#ffffff" opacity="0.16" filter="url(#b)"/>'
    . '<circle cx="65" cy="470" r="130" fill="#000000" opacity="0.28" filter="url(#b)"/>'
    . '<rect x="26" y="28" rx="12" width="94" height="34" fill="#000" opacity="0.32"/>'
    . '<text x="73" y="51" text-anchor="middle" font-family="PingFang SC,Microsoft YaHei,sans-serif" font-size="16" font-weight="700" fill="#fff">' . h($cat) . '</text>'
    . $textSvg
    . '<text x="34" y="510" font-family="PingFang SC,Microsoft YaHei,sans-serif" font-size="16" font-weight="600" fill="#ffffff" opacity="0.82">红果短剧 · 热播中</text>'
    . '</svg>';