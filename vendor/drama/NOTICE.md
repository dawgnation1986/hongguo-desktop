# vendor/drama 来源与授权说明

本目录的 16 个 Node.js 模块复制并适配自开源项目 **jackotom/hongguo-drama**：

- 仓库：https://github.com/jackotom/hongguo-drama
- 原始路径：`src/native/`
- 许可证：GPL-3.0-only（与红果短剧桌面版项目许可证一致）
- 用途：本项目的播放取流（动态多路由与播放身份轮换）、content key 解密配合、红果账号会话、观看进度/历史/收藏/点赞/关注/预约/评论等云同步接口

复制文件清单：

`account-extras.js`、`account-session.js`、`app-source.js`、`child-env.js`、`cover-url.js`、`download-quality.js`、`phone-login.js`、`playback-device.js`、`playback-signature.js`、`playback-v5.js`、`quality-options.json`、`request-signal.js`、`sdk-playback.js`、`sm3.js`、`source-policy.js`、`web-media-guard.js`

本项目在 `src/main/cloud.ts` 与 `src/main/app-sdk.ts` 中对这些模块做了 Electron 侧的适配封装；原模块内部未做破坏性修改。
