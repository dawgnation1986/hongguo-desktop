# 红果短剧桌面版 v1.12.5

本版本把更新包体积从约 212MB 降到约 25MB，并补上下载续传、多人影院转码成品跨房复用与官网侧加固。

## 修复与优化

- **应用增量更新包（更新包瘦身）**：
  - Release 新增 `HongGuoDesktop-1.12.5-win-x64-app.zip`（约 25MB，只含 `resources/app.asar` 与 `resources/update-helper.js`），`update.json` 的 `assets["win-x64-app"]` 带 `base`（适配的 Electron 版本）。
  - 客户端优先下载应用包并校验 SHA256；`base` 与当前 Electron 不符、应用包下载/校验失败、或没有应用包时自动回退完整包，不会卡住更新。差量替换仍走原有 `planDiff` + 更新助手。
  - 官网后台「客户端版本」新增应用增量包地址 / SHA256 / 大小 / Electron 版本；`api.php?action=update` 自动下发 `win-x64-app`，`api.php?action=package_latest&variant=app` 走代理跳转。
  - 打包命令：`npm run pack:app`（`scripts/build-app-pack.mjs`）。Electron 运行时或 `ffmpeg.exe` 有变动的版本不要提供应用包。
- **多人影院转码成品跨房复用**：服务端新增 `h264_status`，成品文件按 `item_id` 全服共享；房主端转码前先查，命中则直接跳过转码与上传，别的房间传过的分集秒复用。
- **下载断点续传**：分段下载与旧版直链下载都会在 `data/tmp/dl-<分集>-<清晰度>/` 保留进度（`dl-state.json` / `legacy.mp4`），中断后界面出现「重试」按钮，只补没下完的分段；移除任务或下载成功后清理断点目录。
- **渲染层拆分第一步**：`app.ts` 里的纯函数工具抽到 `src/renderer/util.ts`（`window.HGUtil`），封面/卡片等 UI 片段抽到 `src/renderer/ui.ts`（`window.HGUI`），调用点不变；新增 `scripts/css-audit.mjs`（重复选择器 / `!important` / 硬编码颜色体检，当前基线：12,712 行、2,169 条规则、345 个重复选择器、29 处 `!important`）。
- **官网安全加固**：
  - `admin_api.php` 登录连续失败 5 次锁 15 分钟（按 IP + 账号，文件计数 `/tmp/hg-rl`），失败响应额外延时 250ms。
  - `db.php client_ip()` 只有来源是本机/内网反代/Cloudflare IPv4 回源段时才采信 `CF-Connecting-IP` / `X-Forwarded-For`。
  - `api.php` 的 `device` 上报（设备 5 秒 2 次、IP 10 分钟 120 次）与 `feedback` 提交（设备 10 分钟 2 条、IP 10 分钟 5 条）加限流，超限返回 429。
  - `install.php` 成功后写 `storage/.installed` 安装锁（再次访问 409），不再内置固定管理员密码（未传 `admin_pass` 时随机生成并只打印一次）。
- **运维巡检**：新增 `tools/disk_watch.sh`（根分区使用率 ≥80%、`/tmp/hg-watch-media` ≥1GB、`/tmp` ≥2GB 告警，退出码 2），可挂 cron。

## 说明

- 全量包沿用 v1.12.4 的已签名托管底座（`HongGuoDesktop.exe` 仍为 Rain 本地自签证书签名），仅替换 `resources/app.asar`；exe 文件属性里的版本号仍显示 1.12.4，客户端内版本号与更新器版本为 1.12.5。
- 已知限制：应用包依赖 Electron 运行时与 ffmpeg 未变；升级运行时/ffmpeg 的版本需要走全量包（清空后台应用包或不下发 `win-x64-app` 即可）。
