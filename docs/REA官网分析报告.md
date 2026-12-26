# 红果官网 REA 分析报告

## 分析环境

- 工具：REA（rea-agents）7.2.0，安装位置 `/tmp/rea-tool/node_modules/.bin/rea`
- 浏览器：Chromium 146 headless + CDP `http://127.0.0.1:9222`
- 目标页面：`https://hongguoduanju.com/?tab=home`
- 允许抓取的脚本来源：`https://hongguoduanju.com`、`https://lf-fe.fqnovelstatic.com`
- 主要命令：
  - `rea list-browser-targets http://127.0.0.1:9222 --allowed-origins https://hongguoduanju.com`
  - `rea analyze-web-bundle http://127.0.0.1:9222 <targetId> --allowed-origins https://hongguoduanju.com --allowed-origins https://lf-fe.fqnovelstatic.com --observation-ms 4000 --detail summary --view '{"kind":"web-bundle","collection":"endpoints"}' --evidence_output /tmp/rea_home_evidence2`
  - `rea capture-web-screenshot http://127.0.0.1:9222 <targetId> --allowed-origins https://hongguoduanju.com`

## 分析证据

- 证据文件：`docs/rea-home-evidence.json`（140 KB 左右，含 42 份静态脚本及分析记录）
- 汇总文件：`docs/rea-home-summary.json`
- 页面截图：`docs/rea-home.png`（REA `capture-web-screenshot` 输出，已关闭官网调研弹窗）
- 抓取脚本数：42 份，全部解析成功（`parse_failures: 0`，`visited_ast_nodes: 1,238,339`）
- 源脚本域名：官网内联脚本与 `lf-fe.fqnovelstatic.com` 静态资源（`builder-runtime`、`lib-polyfill`、`lib-router`、`lib-react`、`m`、`i6`、`8`、`main` 等 chunk）
- 框架指纹：React（`vendor_fingerprint: React`，置信度 medium）
- 静态路由清单：12 个候选路径、34 次出现，包括 `/`、`/*`、`/category`、`/rank`、`/search`、`/search/`、`/library`、`/live`、`/account-deletion`、`/comment-preview`、`/community-preview`、`/ui-preview`
- 端点候选：103 条低置信度 endpoint candidate，主要是 `app_id`、`referrer`、`device_id`、`web_id`、`user_unique_id` 等埋点字段；唯一明确的网络地址候选为 `https://mon.zijieapi.com/monitor_browser/collect/batch/?biz_id=web_bdms_cn`（性能监控）
- 限制：REA 只做静态 bundle 分析，不执行页面 JS，不建立运行时 API 可达性；页面业务接口没有在静态 bundle 中以明文出现。本次分析用于还原官网信息架构、路由与视觉风格，不涉及绕过登录、抓取私有接口或复制受版权保护内容。

## 对自建官网的指导

1. 视觉风格：深色电影感首页、黑色半透明顶栏、橙色旋涡 Logo + “红果短剧” 字样、橙色主按钮与手写感下划线标语。
2. 导航结构：首页 / 推荐 / 分类 / 榜单 / 直播等官方路由映射为官网的“首页 / 分类 / 榜单 / 真人剧 / 漫剧 / AI 剧 / 下载 App”和搜索框。
3. 首屏结构：顶部导航、全屏暗色海报拼贴 Hero、品牌 Logo、主标语、橙色下载按钮与底部 7 张扇形排布竖版海报。
4. 页面清单：依据路由清单补齐分类页、榜单页、搜索页与短剧详情页。
5. 素材边界：官网展示使用公开页面中可见的短剧标题、series_id 与公开封面地址；无公开封面的种子短剧由 `cover.php` 动态生成渐变 SVG 封面，不冒充官方海报。

## 复现步骤

```bash
cd /tmp/rea-tool
./node_modules/.bin/rea list-browser-targets http://127.0.0.1:9222 \
  --allowed-origins https://hongguoduanju.com --json
./node_modules/.bin/rea analyze-web-bundle http://127.0.0.1:9222 <targetId> \
  --allowed-origins https://hongguoduanju.com \
  --allowed-origins https://lf-fe.fqnovelstatic.com \
  --observation-ms 4000 --detail summary \
  --view '{"kind":"web-bundle","collection":"endpoints"}' \
  --evidence_output /tmp/rea_home_evidence2 --json
./node_modules/.bin/rea capture-web-screenshot http://127.0.0.1:9222 <targetId> \
  --allowed-origins https://hongguoduanju.com --json
```

CDP 浏览器需以直连方式启动，不能走访问宝塔面板时使用的本地代理：

```bash
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy \
  chromium --headless=new --no-sandbox --disable-gpu \
  --remote-debugging-port=9222 --remote-allow-origins='*' \
  --user-data-dir=/tmp/rea-chrome --window-size=1440,900 about:blank
```

然后通过 `PUT http://127.0.0.1:9222/json/new?https://hongguoduanju.com/%3Ftab%3Dhome` 新开目标页。