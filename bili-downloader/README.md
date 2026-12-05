# B站视频下载器 · Edge 扩展

一个 Manifest V3 扩展：在 B 站视频页右下角放一个按钮，点开就能选画质/音轨，把 DASH 流用浏览器下载器落盘；画面和声音是两个 `.m4s`，面板里一键复制 ffmpeg 合并命令，或直接导出 `curl + ffmpeg` 的 `.bat` 脚本。

## 功能

| 能力 | 说明 |
| --- | --- |
| 全清晰度解析 | 走 `playurl` 接口 + WBI 签名，列出账号有权限的全部画质（8K / 4K / 1080P60 / HEVC / AV1…） |
| 独立音轨 | 192K / 杜比全景声 / Hi-Res 无损按可用情况列出 |
| 下载器落盘 | `chrome.downloads` 下载，支持断点续传、进度、文件名去重 |
| Referer 补全 | `declarativeNetRequest` 给 CDN 请求补 `Referer`/`Origin`，绕开 403 |
| 备用通道 | 下载器被拦时自动改走页内 `fetch` → Blob 保存 |
| 自动换线路 | 单个流失败时自动换下一条 CDN 备份地址重试（B 站每个流一般给 2～3 个） |
| 单文件 MP4 | 老稿件/部分番剧可走 `durl` 直出单文件（清晰度一般 ≤720P） |
| 合并命令 | 一键复制 ffmpeg 命令到剪贴板 |
| 导出脚本 | 生成 `.bat`：`curl` 直下两个分片 + 调 ffmpeg 合并 |
| 分P / 番剧 | 多 P 视频按 `?p=` 自动取对应 cid；`bangumi/play/ep*` 走 PGC 接口 |

## 安装（Edge）

1. 打开 `edge://extensions/`
2. 左下角打开「开发人员模式」
3. 点「加载解压缩的扩展」，选择本目录 `bili-downloader`（含 `manifest.json` 的那一层）
4. 打开任意视频页，右下角出现粉色「下载」按钮

> 也可以直接把 `bili-downloader.zip` 解压后按上面步骤加载。商店签名包不在本项目范围内。

## 使用

1. 进入 `https://www.bilibili.com/video/BVxxxx`
2. 点右下角「下载」→ 面板自动解析
3. 选画质、选音轨
   - **下载画面+声音**：提交两个下载任务到浏览器下载器
   - **页内保存**：整段读进内存后落盘（下载器 403 时用）
   - **单文件 MP4**：能直出 mp4 的稿件才有效
4. 两个文件下好后点「复制合并命令」，在下载目录里执行：

```bat
ffmpeg -i "标题_1080P高清-AVC_video.m4s" -i "标题_192K高_audio.m4s" -map 0:v:0 -map 1:a:0 -c copy -movflags +faststart "标题.mp4"
```

没有 ffmpeg：`winget install Gyan.FFmpeg`，或去 gyan.dev 下 release 版解压后把 `bin` 加进 PATH。

## 目录

```
bili-downloader/
├─ manifest.json          MV3 清单
├─ background.js          Service Worker：Referer 规则 + 下载调度
├─ content/
│  ├─ page-hook.js        MAIN world：读 __playinfo__、WBI 签名取流、页内保存
│  └─ content.js          ISOLATED world：悬浮按钮 + 面板 UI
├─ popup/
│  ├─ popup.html/.css/.js 设置：默认画质上限、自动备用、自动弹出
└─ icons/                 16/32/48/128 图标
```

## 常见问题

**解析失败 / code -403 / -352**：登录状态失效或风控。先在网页上正常播放一次视频，再点重新解析。

**下载 403 / 失败**：CDN 校验 Referer。确认扩展的 `declarativeNetRequestWithHostAccess` 权限没被关，然后点「页内保存」。

**Edge 提示「不常见的下载」**：下载栏右侧 `…` → 「保留」。这是浏览器对未知大文件的默认拦截。

**4K/8K/杜比/Hi-Res 看不到**：需要对应大会员权限，接口只返回账号有权的内容。

**番剧 `bangumi/play` 报错**：PGC 接口对地区、会员状态敏感，用能正常播放该集的账号登录。

**多 P 只下了 P1**：切 P 后面板会提示重新解析；也可以直接改地址栏 `?p=2` 后再点一次。

**直播（live）不在此扩展范围**：直播是 FLV/HLS 分片流，取流协议不同。

## 已实现的技术点

- WBI 签名：`nav` 取 `wbi_img` 的 img/sub key，按 64 位 mixin 表重排后取前 32 位，`md5(query + mixinKey)` 得 `w_rid`
- DASH 归一化：`dash.video` / `dash.audio` / `dash.dolby.audio` / `dash.flac.audio` 统一成带 `urls[]` 的结构，主地址 + 备份地址去重
- 文件名安全化：过滤 `\/:*?"<>|` 与控制字符，截断 80 字符
- 备用链路：`chrome.downloads` 失败 → `ISOLATED → MAIN` 消息桥 → 页内 `fetch(referrerPolicy:'unsafe-url')` → Blob → `<a download>`
- 线路轮换：一个流带 `urls[]`（baseUrl + backupUrl），下载中断（interrupted）时按顺序换下一条重下

## 实测记录（本机验证，非推测）

| 项目 | 结果 |
| --- | --- |
| WBI 签名 | `nav` 取 key → `md5(query+mixinKey)` → `x/player/wbi/playurl` 返回 `code=0`，6 条视频流 + 2 条音轨 |
| MD5 实现 | `""` / `"abc"` / 长句 均与标准向量一致 |
| 上游镜像 `upos-*` | 不带 Referer → **403**；带 `Referer: https://www.bilibili.com/` → 206（所以 DNR 规则必需） |
| P2P 镜像 `*.mcdn.bilivideo.cn:8082` `*.edge.mountaintoys.cn:8082` | 不带 Referer 也能取（206），且带 `Access-Control-Allow-Origin: *`（页内保存对它们有效） |
| 取流协议 | 全部 `https`，端口 8082 / 4483 混用 |

> 结论：`chrome.downloads` + DNR 补 Referer 是主通道；页内保存适合 P2P 镜像主机；`导出 .bat`（curl 带 `-e`）是任何情况下都能跑通的兜底。

