#!/bin/sh
# 服务器磁盘与多人影院临时缓存巡检（只读，不改任何文件）
# 阈值可用环境变量覆盖：ROOT_WARN=80（根分区使用率%）、MEDIA_WARN_MB=1024（/tmp/hg-watch-media 体积 MB）、TMP_WARN_MB=2048（整个 /tmp 体积 MB）
# 退出码：0 正常；2 有告警（便于 cron / 监控捕获）
# 建议 cron（每 30 分钟，日志落 /tmp/hg-disk-watch.log，注意该文件本身会被 /tmp 统计）：
#   */30 * * * * /bin/sh /www/wwwroot/hg.miyuku.dpdns.org/tools/disk_watch.sh >> /tmp/hg-disk-watch.log 2>&1

ROOT_WARN="${ROOT_WARN:-80}"
MEDIA_WARN_MB="${MEDIA_WARN_MB:-1024}"
TMP_WARN_MB="${TMP_WARN_MB:-2048}"
MEDIA_DIR="/tmp/hg-watch-media"
QUIET=0
[ "$1" = "--quiet" ] && QUIET=1

root_pct=$(df -P / 2>/dev/null | awk 'END { gsub("%", "", $5); print $5 }')
root_avail=$(df -Ph / 2>/dev/null | awk 'END { print $4 }')
[ -n "$root_pct" ] || root_pct=0

size_mb() {
  if [ -d "$1" ]; then
    du -sm "$1" 2>/dev/null | awk '{ print $1 }'
  else
    echo 0
  fi
}

media_mb=$(size_mb "$MEDIA_DIR")
[ -n "$media_mb" ] || media_mb=0
tmp_mb=$(du -sm /tmp 2>/dev/null | awk '{ print $1 }')
[ -n "$tmp_mb" ] || tmp_mb=0
mem_avail_mb=$(awk '/MemAvailable/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null)
[ -n "$mem_avail_mb" ] || mem_avail_mb="?"

now=$(date '+%Y-%m-%d %H:%M:%S')
alerts=0
msg=""

if [ "$root_pct" -ge "$ROOT_WARN" ]; then
  alerts=$((alerts + 1))
  msg="${msg}[ALERT] 根分区使用率 ${root_pct}%（阈值 ${ROOT_WARN}%，剩余 ${root_avail}）；"
fi
if [ "$media_mb" -ge "$MEDIA_WARN_MB" ]; then
  alerts=$((alerts + 1))
  msg="${msg}[ALERT] ${MEDIA_DIR} 占用 ${media_mb}MB（阈值 ${MEDIA_WARN_MB}MB，正常 2 天自动清理）；"
fi
if [ "$tmp_mb" -ge "$TMP_WARN_MB" ]; then
  alerts=$((alerts + 1))
  msg="${msg}[ALERT] /tmp 占用 ${tmp_mb}MB（阈值 ${TMP_WARN_MB}MB）；"
fi

if [ "$alerts" -gt 0 ]; then
  echo "${now} ${msg} 可用内存 ${mem_avail_mb}MB"
  exit 2
fi

if [ "$QUIET" -eq 0 ]; then
  echo "${now} [OK] 根分区 ${root_pct}%（剩 ${root_avail}） /tmp ${tmp_mb}MB · hg-watch-media ${media_mb}MB · 可用内存 ${mem_avail_mb}MB"
fi
exit 0
