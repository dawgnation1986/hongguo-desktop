# 红果短剧桌面版 v1.11.3

## 本次修复：自动更新解压失败

- 修复自动更新在“正在解压更新包”阶段报错：`Invalid package D:\Hongguo\.hg-update-tmp\staging-1.11.2\resources\app.asar`。
- 根因：Electron 会对所有以 `.asar` 结尾的路径启用内置 asar 文件系统劫持，更新器使用普通 `fs` 写出更新包里的 `resources/app.asar` 时被 Electron 当作 asar 目录解析，因此报 `Invalid package`。旧版本更新器在解压不完整后清理了临时目录，界面显示更新失败。
- 修复：更新器与启动修复模块统一改用 Electron 提供的未劫持文件接口 `original-fs` 处理更新包/修复包的解压、遍历、SHA256 校验与对比；开发模式下自动回退普通 `fs`，不影响单元测试。
- 加固 Windows 更新脚本：等待旧进程退出最长 60 秒；替换 `HongGuoDesktop.exe` / `resources/app.asar` 时每个文件最多重试 80 次（约 24 秒），只有全部复制成功才启动新版本并清理临时目录；复制失败时保留临时目录与 `apply.log` 便于排查，避免启动半更新状态。
- 修复更新失败时设置页把同一条错误显示两遍的问题（状态行显示“更新失败”，错误详情单独一行展示）。

## 重要说明：v1.11.1 需要手动覆盖一次

- 该问题存在于 v1.11.1 自带的更新器里，v1.11.1 无法通过自动更新修复自身。
- 请手动解压 `HongGuoDesktop-1.11.3-win-x64.zip`，覆盖到原安装目录（例如 `D:\Hongguo`，替换 `HongGuoDesktop.exe` 与 `resources\app.asar`）后启动。
- 启动 v1.11.3 后，后续版本自动更新会正常解压 `resources/app.asar`、对比差异、替换变化的文件并自动重启。
- 从 v1.11.1 升级到 v1.11.3 时实际变化的文件只有 `HongGuoDesktop.exe` 与 `resources/app.asar`（其余 71 个 Electron/语言包文件字节一致，不会重复替换）。

## 下载

- Windows x64：`HongGuoDesktop-1.11.3-win-x64.zip`（185947771 字节）
- SHA256：`7290068cf82c84cc47b4867bee39dcd9cc07a4ba066e75e75144f837bf46b162`

## 验证记录

- 在真实 Electron 运行时下回归更新器解压与差异对比：
  - 原版本解压 v1.11.2 包报 `Invalid package .../staging.../resources/app.asar`，已复现截图问题。
  - 修复后解压 v1.11.3 包成功，`resources/app.asar` 为 14569568 字节且 asar 头正常；同目录自对比 73 个文件全部 unchanged。
  - 用完整 v1.11.1 安装目录对比 v1.11.3 包：71 个文件 unchanged，changed 仅 `HongGuoDesktop.exe` 与 `resources/app.asar`。
- 启动修复模块同样已替换为 `original-fs`，避免从服务器获取修复包时在 `app.asar` 上触发同类错误。
