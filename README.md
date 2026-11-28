# 听FM网络电台（tingfm-radio）

EchoMusicNext 插件：接入听FM海量网络电台直播源，支持分区浏览、搜索收藏，直播流由宿主引擎直接播放（含 HLS 音频直播）。

## 功能

- **分区浏览**：按「大区 → 地域 → 电台」浏览全国各地电台，地域内支持按名称筛选（180ms 防抖）。
- **全目录搜索**：按台名子串匹配；点击结果先加入收藏再播放（沿用旧版行为）。
- **我的电台**：收藏列表按保存顺序展示；删除正在播放的电台会停止播放。
- **播放**：点台即播放，再点停止。播放时按电台 id 实时向 tingfm.net 取流地址（优先 HLS `.m3u8`，否则直链），交给宿主直接播放；播放栏、音量、系统媒体键均由宿主原生驱动，直播自动禁用进度条并显示「直播」标识。
- **目录缓存**：云端 `data.json` 为权威目录；插件私有存储缓存原文，每个 UTC 自然日首次激活时检查一次远端版本，仅当远端版本更高时回写。头部按钮可手动刷新。

## 与旧宿主版本的差异

本插件由 EchoMusic（旧宿主）的 1.0.6 版本迁移而来，旧版为适配旧宿主所做的变通全部废弃：

| 旧版 | 本版 |
| --- | --- |
| 浏览器 `Audio` + hls.js 播放真实声音 | 宿主引擎直接播放（0.1.10 起支持 HLS 直播流） |
| 引擎播 180 秒静音 WAV 占位 + 进度回拉 | 不再需要，直播不参与预取切歌 |
| CSS/DOM 劫持底栏红心与错误徽标 | 废弃；收藏由插件私有存储管理，卡片内有红心按钮 |
| 侧栏「发现音乐」分组 | 宿主插件分组（默认「插件」） |
| 收藏存旧宿主 `ctx.storage` | 存 `ctx.io` 私有存储，格式不变（`[{id, addedAt}]`） |

## 开发与加载

宿主要求 `>=0.1.10`（含 HLS 直播支持）。开发目录加载：

```sh
echomusicnext.exe --plugin-dir B:\git-workspace\EchoMusicNext\plugins\tingfm-radio
```

也可在插件管理页通过「安装插件」安装打包产物。

开发注意事项（均踩过的坑）：

- **入口为 ES2016**：宿主以 ES2016 解析 `.mjs`，`async/await`、可选 catch 绑定等语法会在激活时报语法错误；异步一律用 Promise 链 + SDK 的 `awaitOperation`。
- **内部命令 id 不允许冒号**：须匹配 `^[a-zA-Z0-9_.-]{1,128}$`，用 `station.play` 这类点号命名，`station:play` 会让 `registerCommand` 静默返回 null。
- **嵌套 MouseArea 的 z 序**：后声明者在上。卡片级点击层必须先于内容声明，否则红心/播放按钮收不到点击。

## 打包

零依赖 Node 脚本生成 `.echomod`（store-only ZIP，产物字节可复现）：

```sh
node scripts/package.mjs
```

输出 `dist/tingfm-radio-<版本>.echomod`。

## 从插件商店安装

本仓库同时是插件源：仓库根的 `echo-plugins.json` 列出本插件（`repo` 省略即当前源仓库）。在宿主「插件管理 → 添加插件源」填入 `https://github.com/EchoMusic-org/next-tingfm-radio` 即可在线安装。

发布态 `manifest.json` 由 CI 维护：推 tag 后自动打包 `.echomod`、上传到 GitHub Release，并把 `distribution: {artifact, sha256}` 写回 `manifest.json`（提交标题固定为 `Releases: v<版本>`）；打包时该字段会被剥离，不会进入包内。

## 数据与接口

- 电台目录：`https://oss.xt-url.com/EchoMusic/tingfm-radio/data.json`（`{version, update, fmdata}`，目录仅含 `{id, img}`，不含流地址）。
- 流地址：`https://tingfm.net/wp-json/query/wndt_streams?post_id=<id>&in_web=true`（带 `Referer: https://tingfm.net/` 与桌面 Chrome UA）。会话级内存缓存 `{url, exp}`，空结果不缓存。
- 电台曲目通过宿主音源解析接口返回地址；`sourceId` 由宿主限定为 `tingfm-radio/station/<postId>`。
