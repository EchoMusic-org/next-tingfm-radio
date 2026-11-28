# 听FM网络电台（tingfm-radio）

EchoMusicNext 插件：接入听FM海量网络电台直播源，支持分区浏览、搜索收藏，直播流由宿主引擎直接播放。

## 功能

- **分区浏览**：按「大区 → 地域 → 电台」浏览全国各地电台，地域内支持按名称筛选（180ms 防抖）。
- **全目录搜索**：按台名子串匹配；点击结果先加入收藏再播放（沿用旧版行为）。
- **我的电台**：收藏列表按保存顺序展示；删除正在播放的电台会停止播放。
- **播放**：点台即播放，再点停止。播放时按电台 id 实时向 tingfm.net 取流地址（优先 HLS `.m3u8`，否则直链），交给宿主直接播放；播放栏、音量、系统媒体键均由宿主原生驱动，直播自动禁用进度条并显示「直播」标识。
- **目录缓存**：云端 `data.json` 为权威目录；插件私有存储缓存原文，每个 UTC 自然日首次激活时检查一次远端版本，仅当远端版本更高时回写。头部按钮可手动刷新。

## 从插件商店安装

[前往安装](https://hoowhoami.github.io/EchoMusicNext/share/?target=echomusicnext%3A%2F%2Fplugin%2Ftingfm-radio%3Fsource%3Dhttps%253A%252F%252Fgithub.com%252FEchoMusic-org%252Fnext-Plugin-Store%26version%3D1.0.0)
