<?php
/**
 * 纯 PHP CENC(AES-128-CTR) MP4 解密 + 去加密壳。
 * 仅用于多人影院网页端回退片源：App 取流返回整段渐进 MP4（moov 在前、moov 内 senc 逐样本 IV），
 * 解密后把 moov 中的 CENC 信令盒原地改为 free（保持偏移不变），输出可直接 <video> 播放的明文 MP4。
 */

function wm_u16($b, $p) { $a = unpack('n', substr($b, $p, 2)); return $a ? $a[1] : 0; }
function wm_u32($b, $p) { $a = unpack('N', substr($b, $p, 4)); return $a ? $a[1] : 0; }
function wm_u64($b, $p) { $a = unpack('J', substr($b, $p, 8)); return $a ? $a[1] : 0; }

function wm_boxes($buf, $off, $end, $withChildren = true) {
    static $containers = [
        'moov' => 1, 'trak' => 1, 'mdia' => 1, 'minf' => 1, 'stbl' => 1,
        'edts' => 1, 'dinf' => 1, 'mvex' => 1, 'moof' => 1, 'traf' => 1,
    ];
    $out = [];
    $p = $off;
    while ($p + 8 <= $end) {
        $size = wm_u32($buf, $p);
        $type = substr($buf, $p + 4, 4);
        $hs = 8;
        if ($size === 1) {
            if ($p + 16 > $end) break;
            $size = wm_u64($buf, $p + 8);
            $hs = 16;
        } elseif ($size === 0) {
            $size = $end - $p;
        }
        if ($size < $hs || $p + $size > $end) break;
        $box = ['t' => $type, 'off' => $p, 'hs' => $hs, 'size' => $size, 'end' => $p + $size, 'ps' => $p + $hs, 'ch' => []];
        if ($withChildren) {
            if (isset($containers[$type])) {
                $box['ch'] = wm_boxes($buf, $p + $hs, $p + $size, true);
            } elseif ($type === 'stsd') {
                $box['ch'] = wm_boxes($buf, $p + $hs + 8, $p + $size, true);
            }
        }
        $out[] = $box;
        $p += $size;
    }
    return $out;
}

function wm_find($box, $type) {
    foreach ($box['ch'] as $c) {
        if ($c['t'] === $type) return $c;
    }
    foreach ($box['ch'] as $c) {
        $r = wm_find($c, $type);
        if ($r) return $r;
    }
    return null;
}

function wm_free(&$buf, $box) {
    $p = $box['off'] + 4;
    $buf[$p] = 'f'; $buf[$p + 1] = 'r'; $buf[$p + 2] = 'e'; $buf[$p + 3] = 'e';
}

function wm_entry_fixed($type) {
    static $visual = ['encv' => 1, 'hvc1' => 1, 'hev1' => 1, 'avc1' => 1, 'av01' => 1, 'mp4v' => 1, 'vp08' => 1, 'vp09' => 1, 'dvav' => 1, 'dva1' => 1, 'vvc1' => 1, 'vvi1' => 1, 'bv2C' => 1, 'bvc2' => 1];
    static $audio = ['enca' => 1, 'mp4a' => 1, 'ac-3' => 1, 'ec-3' => 1, 'Opus' => 1, 'fLaC' => 1, 'samr' => 1, 'sawb' => 1];
    if (isset($visual[$type])) return 78;
    if (isset($audio[$type])) return 28;
    return -1;
}

/**
 * 解密一个 App CENC MP4 到 outPath。
 * @return array{ok:bool,error?:string,size?:int,samples?:int}
 */
function watch_mp4_decrypt_to_file($encPath, $outPath, $keyHex) {
    $keyHex = strtolower(trim((string)$keyHex));
    if (!preg_match('/^[a-f0-9]{32}$/', $keyHex)) return ['ok' => false, 'error' => 'BAD_KEY'];
    if (!is_file($encPath)) return ['ok' => false, 'error' => 'NO_FILE'];
    $buf = @file_get_contents($encPath);
    if (!is_string($buf) || strlen($buf) < 64) return ['ok' => false, 'error' => 'READ_FAIL'];
    $fileLen = strlen($buf);
    $top = wm_boxes($buf, 0, $fileLen, false);
    $moov = null; $mdat = null;
    foreach ($top as $b) {
        if ($b['t'] === 'moov') $moov = $b;
        if ($b['t'] === 'mdat' && $mdat === null) $mdat = $b;
    }
    if (!$moov || !$mdat) return ['ok' => false, 'error' => 'BAD_MP4'];
    $moov = wm_boxes($buf, $moov['off'], $moov['end'], true)[0] ?? null;
    if (!$moov) return ['ok' => false, 'error' => 'BAD_MOOV'];
    $mdatPayload = $mdat['off'] + $mdat['hs'];
    $keyBin = hex2bin($keyHex);
    $allSamples = [];
    $tracks = [];
    foreach ($moov['ch'] as $trak) {
        if ($trak['t'] !== 'trak') continue;
        $stbl = wm_find($trak, 'stbl');
        if (!$stbl) continue;
        $stsz = wm_find($stbl, 'stsz');
        if (!$stsz) continue;
        $p = $stsz['ps'] + 4;
        $uniform = wm_u32($buf, $p);
        $n = wm_u32($buf, $p + 4);
        if ($n <= 0 || $n > 2000000) return ['ok' => false, 'error' => 'BAD_STSZ'];
        if ($uniform > 0) {
            $sizes = array_fill(0, $n, $uniform);
        } else {
            if ($p + 8 + 4 * $n > $stsz['end']) return ['ok' => false, 'error' => 'BAD_STSZ'];
            $sizes = array_values(unpack('N*', substr($buf, $p + 8, 4 * $n)));
        }
        $chunkOffsets = [];
        $stco = wm_find($stbl, 'stco');
        if ($stco) {
            $p = $stco['ps'] + 4;
            $cn = wm_u32($buf, $p);
            if ($cn <= 0 || $p + 4 + 4 * $cn > $stco['end']) return ['ok' => false, 'error' => 'BAD_STCO'];
            $chunkOffsets = array_values(unpack('N*', substr($buf, $p + 4, 4 * $cn)));
        } else {
            $co64 = wm_find($stbl, 'co64');
            if (!$co64) return ['ok' => false, 'error' => 'NO_STCO'];
            $p = $co64['ps'] + 4;
            $cn = wm_u32($buf, $p);
            if ($cn <= 0 || $p + 4 + 8 * $cn > $co64['end']) return ['ok' => false, 'error' => 'BAD_CO64'];
            $chunkOffsets = array_values(unpack('J*', substr($buf, $p + 4, 8 * $cn)));
        }
        $stsc = wm_find($stbl, 'stsc');
        if (!$stsc) return ['ok' => false, 'error' => 'NO_STSC'];
        $p = $stsc['ps'] + 4;
        $sn = wm_u32($buf, $p);
        if ($sn <= 0 || $p + 4 + 12 * $sn > $stsc['end']) return ['ok' => false, 'error' => 'BAD_STSC'];
        $entries = [];
        for ($i = 0; $i < $sn; $i++) {
            $q = $p + 4 + 12 * $i;
            $entries[] = [wm_u32($buf, $q), wm_u32($buf, $q + 4), wm_u32($buf, $q + 8)];
        }
        $sampleOffsets = [];
        $ec = count($entries);
        for ($e = 0; $e < $ec; $e++) {
            $cur = $entries[$e];
            $last = ($e + 1 < $ec) ? ($entries[$e + 1][0] - 1) : count($chunkOffsets);
            for ($ch = $cur[0]; $ch <= $last; $ch++) {
                $ci = $ch - 1;
                if ($ci < 0 || $ci >= count($chunkOffsets)) break;
                $off = $chunkOffsets[$ci];
                for ($s = 0; $s < $cur[1]; $s++) {
                    $idx = count($sampleOffsets);
                    if ($idx >= count($sizes)) break;
                    $sampleOffsets[] = $off;
                    $off += $sizes[$idx];
                }
            }
        }
        if (count($sampleOffsets) !== $n) return ['ok' => false, 'error' => 'SAMPLE_TABLE_MISMATCH'];
        $senc = wm_find($stbl, 'senc');
        if (!$senc) return ['ok' => false, 'error' => 'NO_SENC'];
        $sp = $senc['ps'];
        $flags = (ord($buf[$sp + 1]) << 16) | (ord($buf[$sp + 2]) << 8) | ord($buf[$sp + 3]);
        $count = wm_u32($buf, $sp + 4);
        if ($count !== $n || ($flags & 2) !== 0) return ['ok' => false, 'error' => 'UNSUPPORTED_SENC'];
        $remaining = $senc['end'] - ($sp + 8);
        if ($remaining === $count * 8) $ivLen = 8;
        elseif ($remaining === $count * 16) $ivLen = 16;
        else return ['ok' => false, 'error' => 'BAD_IV_TABLE'];
        $q = $sp + 8;
        $decryptedCount = 0;
        for ($i = 0; $i < $n; $i++) {
            $size = $sizes[$i];
            $off = $sampleOffsets[$i];
            $iv = substr($buf, $q, $ivLen);
            $q += $ivLen;
            if ($size <= 0) continue;
            if ($off < $mdatPayload || $off + $size > $fileLen) return ['ok' => false, 'error' => 'SAMPLE_OUT_OF_RANGE'];
            if ($ivLen < 16) $iv .= str_repeat("\0", 16 - $ivLen);
            $plain = openssl_decrypt(substr($buf, $off, $size), 'aes-128-ctr', $keyBin, OPENSSL_RAW_DATA, $iv);
            if ($plain === false || strlen($plain) !== $size) return ['ok' => false, 'error' => 'AES_FAIL'];
            $allSamples[] = ['off' => $off, 'plain' => $plain];
            $decryptedCount++;
        }
        $tracks[] = ['stbl' => $stbl, 'handler' => (function ($trak) use ($buf) {
            $h = wm_find($trak, 'hdlr');
            return $h ? substr($buf, $h['ps'] + 8, 4) : '';
        })($trak)];
    }
    if (!$allSamples) return ['ok' => false, 'error' => 'NO_TRACKS'];

    foreach ($tracks as $tr) {
        $stbl = $tr['stbl'];
        foreach ($stbl['ch'] as $c) {
            if (in_array($c['t'], ['senc', 'saio', 'saiz'], true)) {
                wm_free($buf, $c);
            } elseif (in_array($c['t'], ['sgpd', 'sbgp'], true)) {
                $gt = substr($buf, $c['ps'] + 4, 4);
                if ($gt === 'seig') wm_free($buf, $c);
            }
        }
        $stsd = wm_find($stbl, 'stsd');
        if ($stsd) {
            foreach ($stsd['ch'] as $entry) {
                $fh = wm_entry_fixed($entry['t']);
                if ($fh < 0) continue;
                $kids = wm_boxes($buf, $entry['off'] + 8 + $fh, $entry['end'], false);
                $sinf = null;
                foreach ($kids as $k) if ($k['t'] === 'sinf') { $sinf = $k; break; }
                if (!$sinf) continue;
                $inner = wm_boxes($buf, $sinf['off'] + 8, $sinf['end'], false);
                $newType = '';
                foreach ($inner as $ib) {
                    if ($ib['t'] === 'frma' && $ib['size'] >= 12) {
                        $f = substr($buf, $ib['off'] + 8, 4);
                        if ($f !== 'encv' && $f !== 'enca') $newType = $f;
                    }
                }
                if ($newType === '') {
                    foreach ($kids as $k) {
                        if ($k['t'] === 'hvcC') { $newType = 'hvc1'; break; }
                        if ($k['t'] === 'avcC') { $newType = 'avc1'; break; }
                        if ($k['t'] === 'av1C') { $newType = 'av01'; break; }
                        if ($k['t'] === 'esds') { $newType = 'mp4a'; break; }
                    }
                }
                if ($newType === '') return ['ok' => false, 'error' => 'UNKNOWN_ENTRY'];
                $tp = $entry['off'] + 4;
                for ($z = 0; $z < 4; $z++) $buf[$tp + $z] = $newType[$z];
                wm_free($buf, $sinf);
            }
        }
    }
    foreach ($moov['ch'] as $c) {
        if ($c['t'] === 'pssh') wm_free($buf, $c);
    }

    usort($allSamples, function ($a, $b) { return $a['off'] <=> $b['off']; });
    $tmp = $outPath . '.tmp' . getmypid();
    $out = @fopen($tmp, 'wb');
    if (!$out) return ['ok' => false, 'error' => 'OUT_OPEN_FAIL'];
    $cur = 0;
    $ok = true;
    foreach ($allSamples as $s) {
        $off = $s['off'];
        if ($off < $cur) { $ok = false; break; }
        if ($off > $cur) {
            $chunk = substr($buf, $cur, $off - $cur);
            if (fwrite($out, $chunk) !== strlen($chunk)) { $ok = false; break; }
        }
        if (fwrite($out, $s['plain']) !== strlen($s['plain'])) { $ok = false; break; }
        $cur = $off + strlen($s['plain']);
    }
    if ($ok && $cur < $fileLen) {
        $chunk = substr($buf, $cur);
        if (fwrite($out, $chunk) !== strlen($chunk)) $ok = false;
    }
    fclose($out);
    if (!$ok) { @unlink($tmp); return ['ok' => false, 'error' => 'WRITE_FAIL']; }
    if (!@rename($tmp, $outPath)) { @unlink($tmp); return ['ok' => false, 'error' => 'RENAME_FAIL']; }
    return ['ok' => true, 'size' => filesize($outPath), 'samples' => count($allSamples)];
}