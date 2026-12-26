# 红果短剧桌面版 v1.12.3

本版本集中解决多人影院网页端切集失败、起播慢、进度不同步，以及 Windows 提示“发布者未知”的问题。网页端继续坚持只跟随房主操作、浏览器本地独立播放，不推画面、不抢进度。

## 修复与优化

- **修复切到第 23 集等分集网页端“片源加载失败 / 网页播放暂时不可用”**：
  - 原因：官网网页播放接口对部分分集全部清晰度返回 403 `protected_playback_unavailable`，而 App SDK 取回的片源是 HEVC 编码，普通 Chromium 浏览器无法解码；旧版本网页端拿到 HEVC 后会黑屏或被当作加载失败。
  - 新增**房主端兼容片源转码上传**：房主进入播放器后，客户端后台通过 App SDK 取当前集与后 2 集的片源，利用安装包内置 `ffmpeg.exe` 转为 360p H.264（`veryfast`、`crf 30`、AAC 64k），分 1.2 MB 分片上传到官网临时缓存（`watch_host_h264_chunk`）。
  - 服务端 `watch_web_play_info` 优先返回已转好的 H.264 成品；浏览器不支持 HEVC 时网页端自动带 `require_h264=1` 请求并显示“正在准备兼容浏览器的画面，请稍候…”，期间自动重试而不是弹出错误大字页。准备完成后约 1 秒内切换为 H.264 原生播放。
  - 房主切集时网页端按房主 `item_index/item_id` 加载对应分集，切集/刷新会清空旧的失败计数并重新走兼容片源流程。
- **网页端解析与起播加速**：
  - 服务端新增 `watch_dash_fast_meta`：用 `curl_multi` 并行拉取 4 个 init/index 字节段，解析 sidx 直接算出全部分片区间；网页端走 `fast: true` 路径时跳过 4 个 range 往返请求。
  - `watch_media_batch` 增加磁盘分片缓存（15 分钟有效），相同分片命中缓存直接返回；服务端缓存目录为 `/tmp/hg-watch-meta`、`/tmp/hg-watch-media`、`/tmp/hg-watch-seg`。
  - 网页播放器 `DecryptBridge.setKey` 去掉人为等待；`_batchGet` 把缺失媒体分片全部并行投递解密；首屏按累计时长 ≥2.3 秒取分片，与 MediaSource 初始化并行准备，首帧更早出现。
  - `web_play_info` 的 meta 缓存改为 600 秒正/负缓存，并新增服务端自己完成 HEVC 解密的本地直出路径（含 Range 206 支持）。
  - 网页默认清晰度调整为 `480p`（可用 `?quality=720p` 或 `?quality=360p` 覆盖），减少首屏下载体积。
- **操作同步延迟优化**：
  - 网页端轮询由 900ms 缩短为 `setTimeout` 110ms 串行循环（上一次完成后才排下一次，避免请求堆积）；桌面端观众轮询 1000ms → 350ms，房主心跳 1000ms → 250ms。
  - 房主操作触发推送由 90–160ms 防抖压缩到 20–60ms，动作发生后尽快写入服务端。
  - 网页端进度对齐阈值由 1.8 秒收紧到 0.65 秒；小偏差用 ±8% 轻微变速追帧，大偏差才 seek，既减少进度差也避免频繁跳转造成卡顿。网页端仍只跟随房主操作，暂停/继续/切集/倍速以房主为准，静音与全屏只作用于本机浏览器。
- **发布者改为 Rain（本地代码签名）**：
  - 生成新的本地代码签名证书链：根证书 `Rain Code Signing Root CA`（O=Rain, C=CN），代码签名证书主体 `CN=Rain, O=Rain, C=CN`，含 Code Signing EKU；重新构建后用 jsign 对 `HongGuoDesktop.exe` 做 Authenticode 签名（PE 安全目录已写入，证书主体与颁发者均为 Rain / Rain Code Signing Root CA），版本信息作者改为 Rain。
  - 压缩包根目录附带 `Rain-CodeSigning-RootCA.cer`、`Rain-CodeSigning.cer` 与新版 `Install-Cert-And-Start.bat`：脚本把根证书装入当前用户“受信任的根证书颁发机构”、把签名证书装入“受信任的发布者”，解除下载文件锁定后启动客户端。
  - 说明：这是本地自签名证书，不是公共 CA/EV 证书。运行一次脚本信任证书后，本机 exe 属性与“数字签名”页显示发布者 Rain，SmartScreen 不再提示“发布者未知”；换到一台从未信任该证书的新电脑，首次仍可能提示“Windows 已保护你的电脑”，此时点击“仍要运行”，或先运行压缩包内的脚本完成信任。SmartScreen 的云信誉对全新自签名程序仍需时间积累，无法通过本地签名绕过。
- **服务端健壮性**：新增 `watch_room_assets` 表保存房主推送的取流信息与准备状态；`watch_cleanup` 45 秒节流并清理 2 天前的缓存行与 `/tmp/hg-watch-media/*.h264.*` 残留；`watch_media_serve` 支持本地 MP4 Range 请求（206/416）。

## 验证

- 用真实线上 `watch.php` / `watch_api.php` + Chromium 实测：
  - 第 1 集走 DASH 快速路径：`web_play_info` 返回 `fast:true`、32 个视频分片 + 83 个音频分片，854×480 画面正常播放、时间前进。
  - 第 23 集（`item_id=7722010496928320536`）：官网网页接口全清晰度 403；旧版网页端报“片源加载失败”。新链路在房主端后台转出 360p H.264（3,322,726 字节，1.2 MB 分片上传成功），`web_play_info(require_h264)` 返回 `mode:legacy, codec:h264, 640x360`；Chromium 播放器 `readyState=4`、`videoWidth=640`、`videoHeight=360`、`paused=false`，点击“开启声音”后进度连续推进，截图见 `docs/screenshots/v1.12.3/05-web-ep23-h264.png`。
  - 房主切到第 23 集后网页端自动加载 640×360 兼容画面并起播，不再出现“网页播放暂时不可用”。
- 桌面端 `npm run build` 通过；Node 实测 `watch-h264` 模块完成“App SDK 取流/解密 → ffmpeg 360p 转码（约 7 秒）→ 1.2 MB 分片上传”，服务端返回 `ready`。
- 签名验证：jsign 成功签名 `dist/win-unpacked/HongGuoDesktop.exe`，提取签名证书显示 `subject=C=CN, O=Rain, CN=Rain`、`issuer=C=CN, O=Rain, CN=Rain Code Signing Root CA`；PE 安全目录存在（偏移 242306968，长度 226635）。
- 测试环境网络到 Cloudflare 的单次请求往返约 1.2 秒，所以服务端响应数据包含该网络基线；用户本机到服务器的实际同步延迟会低于测试数据。

## 已知限制

- 兼容片源由房主电脑实时转码，首次切到新分集需要约 7–15 秒准备（取决于 CPU 与网络），期间网页端显示“正在准备兼容浏览器的画面，请稍候…”并自动重试，无需手动刷新。房主保持在播放器页面即可。
- 浏览器支持 HEVC 硬解时仍可直接播放原片源；目前 360p H.264 兼容版为清晰度与上传速度折中，后续可增加清晰度档位。
- 安装包自带 `ffmpeg.exe`，转码占用房主本机 CPU；转码队列串行执行，不影响房主播放与操作同步。
- 本地自签名证书只在信任该证书的电脑上消除“发布者未知”；公共 CA 代码签名证书需另行实名申请购买。

## 下载

- Windows x64 完整包：`HongGuoDesktop-1.12.3-win-x64.zip`（约 202.8 MB）
- SHA256：`967d6f7b8466d8f4437069fbbc53599a722220575dff67d0caaa0cd8a0ef5c28`
- 首次使用建议先运行压缩包内的 `Install-Cert-And-Start.bat`（安装 Rain 证书信任并启动客户端）。
- 已安装旧版本的用户可在 设置 → 软件更新 中检查并更新到 v1.12.3。