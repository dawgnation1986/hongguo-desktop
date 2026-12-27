# 红果短剧官网（hongguo-site）

红果短剧桌面版配套官网源码，技术栈为原生 PHP 8.2 + MySQL + 少量原生 JavaScript/CSS，无框架和 Composer 依赖，可直接放到宝塔/Nginx/Apache 的 PHP 站点根目录运行。

## 功能

- 官网首页、短剧详情、分类与搜索（`index.php`、`detail.php`、`pc.php`、`cover.php`）
- 客户端 API：版本更新检查、安装包分发、设备上报、反馈、通知（`api.php`）
- 管理后台：短剧/通知/反馈/版本/设置管理（`admin.php`、`admin_api.php`）
- 多人影院网页端：房主端负责播放与兼容浏览器转码（H.264 360p），网页端仅接收同步状态并本地播放片源（`watch.php`、`watch_api.php`、`watch_mp4.php`、`assets/watch-web-player.js`）
- 数据库初始化脚本（`install.php`）

## 目录结构

```
.
├── index.php / detail.php / pc.php / cover.php / 404.html   官网页面
├── api.php                                                  客户端公开 API
├── admin.php / admin_api.php                                管理后台与后台 API
├── watch.php / watch_api.php / watch_mp4.php                多人影院网页端与接口
├── assets/                                                  样式、脚本、字体与图标
├── db.php                                                   数据库连接与公共函数
├── install.php                                              建表与初始化数据
├── config.example.php                                       配置示例
├── docs/                                                    官网分析与页面截图
└── storage/                                                运行时缓存目录（需可写）
```

## 部署

1. 环境要求：PHP 8.2+（扩展 `pdo_mysql`、`curl`、`openssl`、`mbstring`、`fileinfo`），MySQL 5.7+/8.0，Nginx 或 Apache。
2. 上传除 `config.example.php` 外的程序文件到站点根目录，确保 `storage/` 对 PHP 进程可写。
3. 复制配置并填写数据库信息：
   ```
   cp config.example.php config.php
   ```
   将 `db_host`、`db_port`、`db_name`、`db_user`、`db_pass`、`site_url` 改为实际值，并把 `install_key` 替换为随机长字符串。
4. 初始化数据库（首次部署执行一次）：
   ```
   https://你的域名/install.php?key=你的install_key
   ```
   建议同时传入初始管理员密码：`https://你的域名/install.php?key=你的install_key&admin_pass=你的强密码`（至少 8 位）；不传 `admin_pass` 时会随机生成一个密码并只打印本次输出。看到 `INSTALL_OK` 后即为成功，初始管理员账号为 `admin`。
   成功后 `install.php` 会写入 `storage/.installed` 安装锁，再次访问会直接返回 409；确实需要重跑时手动删除该锁文件。
5. 访问 `/admin.php` 进入管理后台，首次登录后请修改管理员密码。
6. 检查 `watch_api.php` 中房主端 `watch_prepare_asset` 内部回调地址（`http://127.0.0.1/api.php?...`）是否与服务器本机站点路径一致；如果站点不在本机 80 端口或不在默认站点根目录，请改为实际的本机可达地址。
7. 建议为站点配置 HTTPS，并在 CDN/Cloudflare 场景下确认 SSL 模式与源站一致，避免重定向循环。

## 运维巡检

- `tools/disk_watch.sh`：只读检查根分区使用率（默认 ≥80% 告警）、`/tmp/hg-watch-media` 体积（默认 ≥1024MB）与 `/tmp` 总量（默认 ≥2048MB），正常时输出一行状态，有告警时退出码 2。
- 阈值可用环境变量 `ROOT_WARN` / `MEDIA_WARN_MB` / `TMP_WARN_MB` 覆盖；`--quiet` 仅在告警时输出。可挂 cron 每 30 分钟跑一次并把输出追加到 `/tmp/hg-disk-watch.log`（或接入现有监控）。

## 安全说明

- `config.php` 含有数据库密码，已被 `.gitignore` 排除，请勿提交到版本库。
- 生产环境请替换 `install_key`，首次安装后删除 `install.php`（或依赖 `storage/.installed` 安装锁兜底），部署时不要再把 `install.php` 上传到线上。
- `install.php` 未传 `admin_pass` 时随机生成初始管理员密码，不再有内置固定默认密码。
- 管理后台登录接口（`admin_api.php?action=login`）连续失败 5 次会锁定 15 分钟（`/tmp/hg-rl` 文件计数，按 IP + 账号）；`api.php` 的 `device` / `feedback` 公开写入也带设备与 IP 限流；`client_ip()` 只在来源为本机反代或 Cloudflare 回源段时才采信 `CF-Connecting-IP` / `X-Forwarded-For`。
- `storage/` 为缓存与运行时文件目录，不纳入版本控制。
- 仓库中不包含任何真实数据库导出、管理员密码或服务器凭据。

## 相关仓库

- 桌面客户端：[dawgnation1986/hongguo-desktop](https://github.com/dawgnation1986/hongguo-desktop)
- 安卓客户端：[dawgnation1986/hongguo-android](https://github.com/dawgnation1986/hongguo-android)
