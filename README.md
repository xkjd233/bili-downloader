![banner](docs/banner.svg)

# B站视频下载器 · Edge / Chrome 扩展

> 在 B 站视频页右下角点一下：**下载 MP4**，或者**只下载音频**。取流前会先探测 CDN 线路，403 错误页不会再被你当成音频文件。
> 纯前端、零依赖、无需服务器、不经过任何第三方接口。

![release](https://img.shields.io/github/v/release/fcy20/bili-downloader?color=fb7299)
![manifest](https://img.shields.io/badge/manifest-v3-fb7299)
![browser](https://img.shields.io/badge/Edge%20%2F%20Chrome-111%2B-4c8bf5)
![license](https://img.shields.io/badge/license-MIT-2ea44f)

## 它能做什么

| 能力 | 说明 |
| --- | --- |
| 画质选择 | 从接口取回当前账号能拿到的**全部**清晰度（8K / 4K / 1080P60 / 1080P / 720P …），按画质与编码（AVC/HEVC/AV1）列出 |
| 音质选择 | 192K / 132K / 64K，自动识别杜比全景声与 Hi-Res 无损 FLAC 音轨 |
| **下载 MP4** | 视频本身带音轨（MP4/FLV 直链）时直接下整段 `<标题>.mp4`；只给分流时自动下画面+声音，并把 `ffmpeg` 合并命令放进剪贴板 |
| **只下载音频** | 按选定音轨下成 `<标题>_音频.m4a`，双击就能播放；没有分离音轨时下整段并给出提取命令 |
| 自动换线路 | CDN 线路 403/中断时自动换备用地址重试，全失败再退回页内 `fetch` + `Blob` 保存 |
| 支持页面 | 普通稿件（含分 P）、番剧/影视、课程、收藏夹与稍后再看里的视频页 |

## 快速开始

### 方式一：下载 Release（推荐）

1. 到本仓库 **Releases** 页面下载最新 `bili-downloader-x.y.z.zip`；
2. 解压到一个固定目录（别放临时目录，扩展加载后会一直读这个路径）；
3. 打开 `edge://extensions`（Chrome 用 `chrome://extensions`），右上角打开「开发人员模式」；
4. 点「加载解压缩的扩展」，选解压出来的那个文件夹（里面直接能看到 `manifest.json`）。

### 方式二：从源码加载

```bash
git clone https://github.com/fcy20/bili-downloader.git
cd bili-downloader
node scripts/build-zip.js   # 可选：先打个包看看
```

然后同样在 `edge://extensions` 里「加载解压缩的扩展」，选仓库根目录。

## 使用

1. 打开任意 B 站视频页，右下角出现粉色「下载」按钮，点开面板；
2. 面板会自动解析当前分 P，列出全部画质与音轨；
3. 点 **下载 MP4** → 下载栏出现 `<标题>.mp4`，完成即可播放；
4. 只想听声音就点 **只下载音频** → 得到 `<标题>_音频_<档位>.m4a`（无损轨是 `.flac`）。

**音轨按你选的那一档下**：面板里选了 Hi-Res 无损 / 杜比 / 64K / 132K / 192K，点「只下载音频」就下这一档；重新取流换 token 时也会把同一档找回来，不会悄悄换成默认档。真没返回时会明确说一句「你选的 X 这次没返回，改用 Y」。

遇到 B 站只提供 DASH 分流（没有合并直链）的稿件，第 3 步会变成下画面 + 声音两个文件，同时**合并命令已经自动复制**，下完直接粘到终端即可：

```bash
ffmpeg -i "标题_1080P-AVC_video.m4s" -i "标题_192K高_audio.m4s" \
  -map 0:v:0 -map 1:a:0 -c copy -movflags +faststart "标题.mp4"
```

> 只要保留原画质、不做重编码，`-c copy` 就是秒合；`.m4s` 本质是 fMP4 分片，直接用 mpv / VLC 也能播放。

## 更新到新版本

1. 用新包覆盖原来那个文件夹（保留目录路径不变）；
2. `edge://extensions` 里点本扩展卡片上的**刷新**图标；
3. **回到 B 站页面按 F5** —— content script 不会热更新，不刷页面还是旧代码。

## 遇到 403 或被 Edge 拦下

- **下载栏提示「已阻止不安全的下载 / 不常见的下载」**：点右侧 `…` → `保留`。这是 Edge 对扩展触发的下载的默认审查，不是文件有问题。
- **文件名出现 `(1)` 后缀**：说明同名文件已存在，扩展会自动按新文件名生成命令，以面板日志里显示的实际文件名为准。
- **CDN 返回 403**：扩展已经用 `declarativeNetRequest` 给媒体请求补上 `Referer`；仍失败会自动换线路，最后自动改用页内 `fetch` + `Blob` 保存（设置里可关掉）。
- **下到的是 `.htm` / 打不开**：那是 CDN 的 403 错误页。v1.1.0 起会先探测每条线路，只认状态 2xx 且魔数是音视频的地址，这类假文件不会再落地；面板日志里能看到 `host→可下 / host→text/html / host→HTTP 403` 的判定结果。
- **大会员清晰度拿不到**：取流跟随当前登录态，1080P+/4K 需要对应权限，换有权限的账号登录后刷新页面再点。
- **番剧 / 影视**：走的是 PGC 取流接口，同样受账号权限限制（预告、部分正片可下）。

## 技术实现

```
页面主世界 (page-hook.js)          内容脚本 (content.js)              服务工作线程 (background.js)
─────────────────────────         ─────────────────────              ───────────────────────────
读 __INITIAL_STATE__ 拿 cid  ◄──── postMessage 桥 ────►  面板 UI  ────►  DNR 规则：补 Referer
WBI 签名调 playurl 取流          Range 探测每条线路                   downloads 调度 + 断线换线路
归一化 DASH 流列表               选画质/音轨、拼文件名
页内 fetch + Blob 保存（兜底）   下载 MP4 / 只下载音频
```

两个绕不过去的坎，也是这个项目的主要工作量：

1. **`playurl` 需要 WBI 签名**。`w_rid = md5(按 key 排序的 query + mixinKey)`；`mixinKey` 由 `nav` 接口返回的 `wbi_img.img_url` / `sub_url` 两个文件名拼接后，按 64 项重排表取前 32 位。签名失败会自动退回明文 `/x/player/playurl`。
2. **`chrome.downloads` 不能自己塞 `Referer`**。`DownloadOptions.headers` 只接受 XHR 允许的头，`Referer` 属于禁止修改的 forbidden header，`DownloadItem.referrer` 又是只读的。所以用 `declarativeNetRequest` 的 `modifyHeaders` 装一条 session 规则（id 9001），把本次要下的 CDN 主机动态并进 `requestDomains`。

## 实测记录（本机真实请求，非推测）

| 项目 | 结果 |
| --- | --- |
| WBI 签名 `x/player/wbi/playurl` | `code=0`，返回 6 条视频流 + 2 条音轨 |
| MD5 实现 | 与 `d41d8cd98f00b204e9800998ecf8427e` / `900150983cd24fb0d6963f7d28e17f72` 等标准向量一致 |
| 上游镜像 `upos-*.bilivideo.com` | 无 `Referer` → **403**；带 `Referer: https://www.bilibili.com/` → **206** |
| P2P 镜像 `*.mcdn.bilivideo.cn:8082`、`*.edge.mountaintoys.cn:8082` | 无 `Referer` 也 **206**，且响应带 `Access-Control-Allow-Origin: *` |
| 取流地址协议/端口 | 全部 `https`，端口 443 / 8082 / 4483 混用 |
| 403 假文件 | `backupUrl` 无 `Referer` 时返回 **403**，但 `Content-Type` 仍写着 `video/mp4`，响应体其实是 `<html>` 错误页 —— 只嗅类型会把它当成音频存成 `.htm`，必须看状态码或首字节 |

结论：`chrome.downloads` + DNR 补 Referer 是主通道；页内 `fetch` + `Blob` 恰好适配 P2P 镜像，而且文件名和内容都能自己把关；所以 v1.1.0 起每次取流前先探测线路，只认 2xx 且魔数是音视频的那一条。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `downloads` | 把解析出的流交给浏览器下载管理器 |
| `declarativeNetRequestWithHostAccess` | 给媒体请求补 `Referer`，绕过 CDN 的 403 |
| `storage` | 记住默认画质上限、自动回退、自动打开面板 |
| `tabs` | 从设置页唤起当前标签页的下载面板 |
| `host_permissions` | 只覆盖 B 站与它的媒体 CDN 域名 |

不收集任何数据、没有遥测，详见 [PRIVACY.md](PRIVACY.md)。

## 目录结构

```
bili-downloader/
├── manifest.json          MV3 清单
├── background.js          DNR 规则 + 下载调度 + 换线路重试
├── content/
│   ├── page-hook.js       主世界桥接：WBI、playurl、流归一化、线路探测、页内保存
│   ├── urlorder.js        线路分类与排序（按通道区分优先级）
│   ├── streampick.js      流身份串与重定位（换 token 后仍找回同一档）
│   └── content.js         右下角面板（Shadow DOM）
├── popup/                 工具栏设置页
├── icons/                 16 / 32 / 48 / 128
├── docs/banner.svg        README 头图
├── scripts/               check.js（静态检查）、build-zip.js（零依赖打包）
├── test/                  selfcheck.js（离线）、live-probe.js（线上探针）
├── .github/workflows/     ci.yml、release.yml（打 tag 自动发版）
├── CHANGELOG.md           版本记录
├── CONTRIBUTING.md        开发与提交约定
├── PRIVACY.md             权限与数据说明
└── LICENSE                MIT
```

## 开发

```bash
node scripts/check.js      # 语法 + manifest 引用完整性
node test/selfcheck.js     # MD5 向量、分 P 解析、流归一化、线路排序、音轨选择保活
node test/live-probe.js    # 线上探针：签名是否被接受、CDN 是否要 Referer
node scripts/build-zip.js  # 产出 dist/bili-downloader-<version>.zip
node scripts/bump-version.js 1.1.2   # 同步 manifest.json 与 package.json 的版本号
```

打一个版本（一键脚本，Windows 双击或命令行）：

```bat
release.bat 1.1.2 "fix: 音频线路重试"
```

它依次做：同步 `manifest.json` / `package.json` 版本号 → `check.js` → `selfcheck.js` → 打包到 `dist/` → 提交 → 打 tag → 推 `main` 与 tag。推上去后 `.github/workflows/release.yml` 会自动创建 Release 并挂上 zip。

手动等价操作：

```bash
node scripts/bump-version.js 1.1.2   # 只改版本号
git add -A && git commit -m "release v1.1.2"
git tag v1.1.2
git push origin main v1.1.2          # tag 必须单独推，否则不会触发发版
```

> CI 发版需要在仓库 `Settings → Actions → General → Workflow permissions` 里选中 **Read and write permissions**，否则 `release.yml` 建不了 Release。

细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 更新日志

### v1.1.2
- 「只下载音频」按你选的音轨档位下载，换 token 重新取流后也不会回落到默认档（选 Hi-Res 就是 Hi-Res，选 64K 就是 64K）
- 面板刷新保留上次选择；选的那档确实没返回时，日志明说改用了哪一档
- 文件名带档位（`_音频_Hi-Res无损.flac` / `_音频_192K 高.m4a`），无损轨存成 `.flac`

### v1.1.1

- 点「只下载音频」时重新取一次 `playurl` 换新 token，避免旧签名过期导致 `567`
- 页内保存优先 P2P 边缘节点（带 `Access-Control-Allow-Origin: *`），下载器通道优先 `upos` 源站
- 页内保存遍历全部候选线路并逐条报原因（如 `主机→HTTP 567（该 CDN 限流拒收）`），全失败时自动改走下载器

### v1.1.0

- 取流前逐条探测 CDN 线路，只认状态 2xx 且类型/魔数确实是音视频的地址，`text/html` 与 `<html>` 错误页直接淘汰
- 音轨优先走页内 `fetch` + `Blob` 保存，文件名与内容都由扩展把关
- 下载完成后若文件名是 `.htm` / `.html`，判定为错误页并自动改用备用通道
- 线路排序改为上游镜像 `upos-*` 优先，P2P 边缘节点靠后（v1.1.1 起改为按通道区分：页内保存优先 P2P，下载器优先 `upos`）

### v1.0.0

首个公开版本：WBI 签名取流、全画质/编码与音轨列表、下载 MP4、只下载音频、DNR 补 `Referer`、断线换线路、页内 Blob 兜底。

完整记录见 [CHANGELOG.md](CHANGELOG.md)。

## FAQ

**音频为什么是 `.m4a`，不是 `.mp3` / `.wav`？**
`.m4a` 是 B 站音轨的原生容器（AAC），转成 mp3/wav 必须重新编码，只会更小或更差，所以扩展直接存原始音轨。要 mp3 就再转一次：

```bash
ffmpeg -i "标题_音频.m4a" -vn -c:a libmp3lame -q:a 2 "标题.mp3"
```

**之前下到的音频是 `.htm` / 打不开？**
那是 CDN 的 403 错误页被存成了文件：B 站的 `backupUrl` 在缺 `Referer` 时会返回 403，响应头却仍写着 `video/mp4`，主体是 `<html>`。v1.1.0 起会先探测线路，只认 2xx 且魔数是音视频的地址，音轨优先走页内 `Blob` 保存，不会再落成 `.htm`。

**为什么下下来是两个 `.m4s`？**
B 站 DASH 把画面和声音分开存，这是原始格式，合并交给 ffmpeg，避免二次压缩掉画质。

**一定要装 ffmpeg 吗？**
只有「分开下 + 合并」需要。能拿到带音轨直链的视频，用「下载 MP4」就够了。

**能下直播吗？**
当前版本面向点播；直播流是 FLV/HLS 长连接，不在这一版范围内。

**会不会被平台风控？**
扩展只是把浏览器本来就在发的取流请求换个地方发出，不改账号状态；短时间内批量下载仍可能触发限流，慢一点更稳。

## English

A Manifest V3 extension for Edge/Chrome that downloads Bilibili videos from the watch page: it signs `playurl` with WBI, lists every quality/codec your account can access, downloads a merged MP4 when a muxed stream exists, or saves the audio track as `<title>_audio.m4a` — probing each CDN candidate first so a 403 HTML error page can never be saved as a media file. DASH video/audio are split into `.m4s` files with a ready-made `ffmpeg -c copy` command, and there is an in-page Blob fallback when a CDN rejects `chrome.downloads`. No build step, no dependencies, no telemetry. Load it unpacked from `edge://extensions` with Developer mode on.

## License

[MIT](LICENSE)
