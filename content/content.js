/* ============================================================
 * B站视频下载器 · 内容脚本（UI 层）
 * 在视频页右下角放一个下载按钮，点开弹出面板：
 *   选画质 / 选音轨 → 交给后台用下载器落盘
 *   或走页内 blob 保存、单文件 MP4、复制 ffmpeg 合并命令、导出 .bat
 * ============================================================ */
(function () {
  'use strict';
  if (window.__BILI_DL_UI_READY__) return;
  window.__BILI_DL_UI_READY__ = true;

  const REQ = 'BILI_DL_REQ';
  const RES = 'BILI_DL_RES';

  const QN_NAME = {
    127: '8K 超高清',
    126: '杜比视界',
    125: 'HDR 真彩',
    120: '4K 超清',
    116: '1080P60',
    112: '1080P+',
    80: '1080P 高清',
    74: '720P60',
    64: '720P 高清',
    32: '480P 清晰',
    16: '360P 流畅',
    6: '240P 极速'
  };

  const AUDIO_NAME = {
    30216: '64K 普通',
    30232: '132K 较高',
    30280: '192K 高',
    30250: '杜比全景声',
    30251: 'Hi-Res 无损'
  };

  const CODEC_NAME = { 7: 'AVC', 12: 'HEVC', 13: 'AV1' };

  const PREF_DEFAULT = { maxQn: 0, autoFallback: true, autoOpen: false };

  let ui = null;
  let data = null;
  let ctx = null;
  let lastFiles = { video: '', audio: '' };
  let seq = 0;
  const waiters = new Map();
  let lastHref = location.href;
  let prefs = Object.assign({}, PREF_DEFAULT);
  let submitting = false;

  /* ---------------- 与页面脚本通信 ---------------- */
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || m.source !== RES) return;

    if (m.type === 'reply') {
      const w = waiters.get(m.id);
      if (!w) return;
      waiters.delete(m.id);
      clearTimeout(w.timer);
      m.ok ? w.resolve(m.payload) : w.reject(new Error(m.error || '页面脚本出错'));
    } else if (m.type === 'log') {
      log((m.payload && m.payload.text) || '');
    }
  });

  function callPage(type, payload, timeout) {
    const ms = timeout || 25000;
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (waiters.has(id)) {
          waiters.delete(id);
          reject(new Error('页面脚本无响应，刷新页面试试'));
        }
      }, ms);
      waiters.set(id, { resolve, reject, timer });
      window.postMessage({ source: REQ, id: id, type: type, payload: payload || {} }, '*');
    });
  }

  /* ---------------- 工具 ---------------- */
  function safeName(s) {
    return String(s || 'bilibili')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'bilibili';
  }

  function codecLabel(codecid) {
    return CODEC_NAME[codecid] || ('codec' + codecid);
  }

  function mbText(mb) {
    if (!mb) return '';
    return mb >= 1024 ? (mb / 1024).toFixed(2) + 'GB' : mb + 'MB';
  }

  function qnLabel(id) {
    return QN_NAME[id] || ('清晰度 ' + id);
  }

  function audioLabel(s) {
    const base = AUDIO_NAME[s.id] || (Math.round((s.bandwidth || 0) / 1000) + 'K');
    return base + (s.estMB ? ' · ~' + mbText(s.estMB) : '');
  }

  function ensureUI() {
    if (ui) return ui;

    const host = document.createElement('div');
    host.id = 'bili-dl-root';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;right:0;bottom:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; }
        .wrap { position: fixed; right: 20px; bottom: 110px; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 13px; color: #e8e8ec; }
        .fab {
          width: 52px; height: 52px; border-radius: 50%; border: none; cursor: pointer;
          background: linear-gradient(135deg, #fb7299, #ff9ab7); color: #fff;
          font-size: 12px; font-weight: 700; letter-spacing: .5px;
          box-shadow: 0 8px 24px rgba(251, 114, 153, .45);
          display: flex; align-items: center; justify-content: center; line-height: 1.15;
          transition: transform .15s ease;
        }
        .fab:hover { transform: scale(1.06); }
        .panel {
          position: absolute; right: 0; bottom: 64px; width: 400px;
          background: #17181c; border: 1px solid #2b2d36; border-radius: 14px;
          box-shadow: 0 18px 50px rgba(0, 0, 0, .55); overflow: hidden;
        }
        .panel.hidden { display: none; }
        header {
          display: flex; align-items: center; gap: 8px; padding: 10px 12px;
          background: linear-gradient(135deg, #23252d, #1c1e24); border-bottom: 1px solid #2b2d36;
        }
        .logo { font-weight: 700; color: #fb7299; white-space: nowrap; }
        .ttl { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #cfd2da; font-size: 12px; }
        .x { background: none; border: none; color: #8a8f9c; font-size: 18px; cursor: pointer; line-height: 1; padding: 0 2px; }
        .x:hover { color: #fff; }
        .body { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
        .row { display: flex; align-items: center; gap: 8px; }
        .row > label { width: 40px; color: #9aa0ad; flex: none; }
        select {
          flex: 1; min-width: 0; background: #21232b; color: #e8e8ec; border: 1px solid #333644;
          border-radius: 8px; padding: 7px 8px; font-size: 12px; outline: none;
        }
        select:focus { border-color: #fb7299; }
        .btns { display: flex; gap: 8px; flex-wrap: wrap; }
        button.b {
          flex: 1 1 0; min-width: 96px; padding: 8px 10px; border-radius: 8px; cursor: pointer;
          border: 1px solid #3a3e4d; background: #23252d; color: #dfe2ea; font-size: 12px;
          transition: .15s;
        }
        button.b:hover { border-color: #fb7299; color: #fff; }
        button.b:disabled { opacity: .45; cursor: not-allowed; }
        button.p { background: linear-gradient(135deg, #fb7299, #ff9ab7); border-color: #fb7299; color: #fff; font-weight: 600; }
        button.p:hover { filter: brightness(1.06); }
        .hint { color: #7d8391; font-size: 11px; line-height: 1.6; }
        .log {
          margin: 0; max-height: 132px; overflow: auto; background: #101116; border: 1px solid #262832;
          border-radius: 8px; padding: 8px; font-family: Consolas, "Cascadia Mono", monospace;
          font-size: 11px; line-height: 1.55; color: #9ea5b4; white-space: pre-wrap; word-break: break-all;
        }
        .log .ok { color: #4ec9a5; }
        .log .bad { color: #ff6b81; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { background: #333645; border-radius: 4px; }
      </style>
      <div class="wrap">
        <div class="panel hidden">
          <header>
            <span class="logo">B站下载</span>
            <span class="ttl"></span>
            <button class="x" title="收起">×</button>
          </header>
          <div class="body">
            <div class="row">
              <label>画质</label>
              <select class="vsel"></select>
            </div>
            <div class="row">
              <label>音轨</label>
              <select class="asel"></select>
            </div>
            <div class="btns">
              <button class="b p dl">下载画面+声音</button>
              <button class="b ps">页内保存</button>
            </div>
            <div class="btns">
              <button class="b single">单文件 MP4</button>
              <button class="b cmd">复制合并命令</button>
            </div>
            <div class="btns">
              <button class="b bat">导出 .bat 脚本</button>
              <button class="b re">重新解析</button>
            </div>
            <div class="hint"></div>
            <pre class="log"></pre>
          </div>
        </div>
        <button class="fab" title="B站视频下载器">下载</button>
      </div>
    `;

    const q = (sel) => root.querySelector(sel);
    ui = {
      host: host,
      root: root,
      panel: q('.panel'),
      ttl: q('.ttl'),
      vsel: q('.vsel'),
      asel: q('.asel'),
      hint: q('.hint'),
      log: q('.log'),
      btnDl: q('.dl'),
      btnPs: q('.ps'),
      btnSingle: q('.single'),
      btnCmd: q('.cmd'),
      btnBat: q('.bat'),
      btnRe: q('.re'),
      fab: q('.fab')
    };

    ui.fab.addEventListener('click', toggle);
    root.querySelector('.x').addEventListener('click', () => ui.panel.classList.add('hidden'));
    ui.btnDl.addEventListener('click', doDownload);
    ui.btnPs.addEventListener('click', () => pageSave('both'));
    ui.btnSingle.addEventListener('click', doSingleFile);
    ui.btnCmd.addEventListener('click', copyCommand);
    ui.btnBat.addEventListener('click', exportBat);
    ui.btnRe.addEventListener('click', () => load(true));

    document.documentElement.appendChild(host);
    return ui;
  }

  /* ---------------- 日志 ---------------- */
  function log(text, cls) {
    if (!ui || !text) return;
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = '· ' + text;
    ui.log.appendChild(line);
    while (ui.log.childElementCount > 60) ui.log.removeChild(ui.log.firstElementChild);
    ui.log.scrollTop = ui.log.scrollHeight;
  }

  /* ---------------- 面板开关 ---------------- */
  function toggle() {
    ensureUI();
    if (ui.panel.classList.contains('hidden')) {
      ui.panel.classList.remove('hidden');
      load(false);
    } else {
      ui.panel.classList.add('hidden');
    }
  }

  function setBusy(busy) {
    if (!ui) return;
    [ui.btnDl, ui.btnPs, ui.btnSingle, ui.btnCmd, ui.btnBat, ui.btnRe].forEach((b) => {
      b.disabled = !!busy;
    });
  }

  /* ---------------- 取流 ---------------- */
  async function load(force) {
    ensureUI();
    setBusy(true);
    log('正在解析播放地址…');
    try {
      prefs = await loadPrefs();
      const qn = prefs.maxQn > 0 ? prefs.maxQn : 120;
      const r = await callPage('playurl', { qn: qn, fnval: 4048 });
      ctx = r.ctx;
      data = r.data;
      lastFiles = { video: '', audio: '' };
      render();
      const d = data.duration ? ' · ' + fmtDuration(data.duration) : '';
      log('解析成功：' + ctx.title + d, 'ok');
      if (!data.videos.length && !data.durl.length) log('没有取到 DASH 流，试试重新解析或登录账号', 'bad');
    } catch (e) {
      log('解析失败：' + e.message, 'bad');
      log('常见原因：未登录 / 大会员内容 / 页面还没加载完（刷新再点）');
    } finally {
      setBusy(false);
    }
  }

  function fmtDuration(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ' 分 ' + String(s).padStart(2, '0') + ' 秒';
  }

  function loadPrefs() {
    return new Promise((resolve) => {
      try {
        chrome.storage.sync.get(PREF_DEFAULT, (v) => resolve(Object.assign({}, PREF_DEFAULT, v || {})));
      } catch (e) {
        resolve(Object.assign({}, PREF_DEFAULT));
      }
    });
  }

  /* ---------------- 渲染下拉框 ---------------- */
  function sortVideos() {
    return (data.videos || []).filter((v) => v.urls && v.urls.length).sort((a, b) => {
      if (b.id !== a.id) return b.id - a.id;
      return (a.codecid || 0) - (b.codecid || 0);
    });
  }

  function sortAudios() {
    return (data.audios || []).filter((a) => a.urls && a.urls.length).sort((a, b) => {
      const rank = { 30251: 3, 30250: 2, 30280: 1, 30232: 0, 30216: -1 };
      return (rank[b.id] || 0) - (rank[a.id] || 0);
    });
  }

  function render() {
    if (!ui) return;
    ui.ttl.textContent = ctx ? ctx.title : '';
    ui.ttl.title = ctx ? ctx.title : '';

    ui.vsel.innerHTML = '';
    const vids = sortVideos();
    if (!vids.length) {
      const o = document.createElement('option');
      o.textContent = '（无可选画面流）';
      o.value = '-1';
      ui.vsel.appendChild(o);
    } else {
      vids.forEach((v) => {
        const o = document.createElement('option');
        const res = v.width && v.height ? v.width + '×' + v.height : '';
        const parts = [qnLabel(v.id), res, codecLabel(v.codecid), v.frameRate ? v.frameRate + 'fps' : '', v.estMB ? '~' + mbText(v.estMB) : ''];
        o.textContent = parts.filter(Boolean).join(' · ');
        o.value = String(vids.indexOf(v));
        ui.vsel.appendChild(o);
      });
      ui.vsel.value = String(pickDefaultVideoIndex(vids));
    }

    ui.asel.innerHTML = '';
    const auds = sortAudios();
    if (!auds.length) {
      const o = document.createElement('option');
      o.textContent = '（无可选音轨）';
      o.value = '-1';
      ui.asel.appendChild(o);
    } else {
      auds.forEach((a, i) => {
        const o = document.createElement('option');
        o.textContent = audioLabel(a);
        o.value = String(i);
        ui.asel.appendChild(o);
      });
      ui.asel.value = String(pickDefaultAudioIndex(auds));
    }

    ui.hint.textContent = hintText();
  }

  function pickDefaultVideoIndex(vids) {
    const cap = prefs.maxQn > 0 ? prefs.maxQn : 0;
    if (cap > 0) {
      for (let i = 0; i < vids.length; i++) if (vids[i].id <= cap) return i;
    }
    for (let i = 0; i < vids.length; i++) if (vids[i].id <= 80) return i;
    return 0;
  }

  function pickDefaultAudioIndex(auds) {
    for (let i = 0; i < auds.length; i++) if (auds[i].id === 30280) return i;
    return 0;
  }

  function hintText() {
    if (!ctx) return '';
    const bits = [];
    if (ctx.pages > 1) bits.push('本视频共 ' + ctx.pages + ' P，当前是 P' + ctx.page + '（切 P 后重新解析）');
    bits.push('画面和声音是两个文件，下载后用 ffmpeg 合并成一个 MP4');
    return bits.join('；');
  }

  function pickVideo() {
    const vids = sortVideos();
    const i = parseInt(ui.vsel.value, 10);
    return Number.isInteger(i) && i >= 0 && vids[i] ? vids[i] : null;
  }

  function pickAudio() {
    const auds = sortAudios();
    const i = parseInt(ui.asel.value, 10);
    return Number.isInteger(i) && i >= 0 && auds[i] ? auds[i] : null;
  }

  function streamFilename(s) {
    const base = safeName(ctx ? ctx.title : 'bilibili');
    const tag = s.kind === 'video'
      ? (qnLabel(s.id) + (s.codecid ? '-' + codecLabel(s.codecid) : '')).replace(/\s+/g, '')
      : (AUDIO_NAME[s.id] || 'audio').replace(/\s+/g, '');
    return base + '_' + tag + (s.kind === 'video' ? '_video.m4s' : '_audio.m4s');
  }

  /* ---------------- 下载（走扩展下载器） ---------------- */
  async function doDownload() {
    if (!data) return log('还没解析到地址，点“重新解析”', 'bad');
    if (submitting) return;
    const v = pickVideo();
    const a = pickAudio();
    if (!v && !a) return log('请选择画面或音轨', 'bad');

    const items = [];
    if (v) items.push({ url: v.urls[0], filename: streamFilename(v), kind: 'video', stream: v });
    if (a) items.push({ url: a.urls[0], filename: streamFilename(a), kind: 'audio', stream: a });

    submitting = true;
    setBusy(true);
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'dl',
        pageUrl: location.href,
        items: items.map((it) => ({
          url: it.url,
          urls: (it.stream && it.stream.urls) || [it.url],
          filename: it.filename,
          kind: it.kind
        }))
      });
      if (!res || !res.ok) throw new Error((res && res.error) || '下载未启动');
      items.forEach((it) => {
        if (it.kind === 'video') lastFiles.video = it.filename;
        if (it.kind === 'audio') lastFiles.audio = it.filename;
      });
      log('已提交 ' + items.length + ' 个下载任务：' + items.map((i) => i.filename).join(' ｜ '), 'ok');
      log('若浏览器提示“不常见的下载”，选“保留”即可');
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/context invalidated/i.test(msg)) log('扩展被更新/重载了，请刷新这个页面', 'bad');
      else log('提交失败：' + msg, 'bad');
    } finally {
      submitting = false;
      setBusy(false);
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'dl-event') return;
    if (msg.status === 'complete') {
      if (msg.kind === 'video') lastFiles.video = msg.filename;
      if (msg.kind === 'audio') lastFiles.audio = msg.filename;
      log('✔ 已保存：' + msg.filename, 'ok');
      checkBothDone();
    } else if (msg.status === 'retry') {
      log('线路中断（' + msg.error + '），换备份地址重试 ' + msg.attempt + '/' + msg.total + '：' + msg.filename);
    } else if (msg.status === 'error') {
      log('✘ 失败：' + msg.filename + '（' + reasonText(msg.error) + '）', 'bad');
      if (prefs.autoFallback) {
        log('改走页内保存通道重试…');
        autoFallbackSave(msg.requested || msg.filename);
      } else {
        log('可点“页内保存”重试，或“导出 .bat 脚本”用 curl 下');
      }
    }
  });

  function reasonText(reason) {
    const r = String(reason || '');
    if (r.indexOf('FORBIDDEN') >= 0 || r.indexOf('403') >= 0) return 'CDN 拒绝访问(403)，试着点“导出 .bat 脚本”';
    if (r.indexOf('NETWORK') >= 0) return '网络中断';
    if (r.indexOf('SERVER') >= 0) return '服务器异常 ' + r;
    if (r.indexOf('USER_CANCELED') >= 0) return '被取消';
    if (r.indexOf('FILE') >= 0) return '写文件失败 ' + r;
    return r || '未知原因';
  }

  function checkBothDone() {
    if (lastFiles.video && lastFiles.audio) {
      log('两个流都下好了，合并：' + mergeCmd(), 'ok');
    }
  }

  async function autoFallbackSave(filename) {
    if (!data) return;
    const v = pickVideo();
    const a = pickAudio();
    const target = [v, a].filter(Boolean).find((s) => {
      const name = streamFilename(s);
      return name === filename || filename.indexOf(name) === 0;
    });
    if (!target) return;
    try {
      await saveStreamInPage(target, filename);
    } catch (e) {
      log('页内保存也失败：' + e.message, 'bad');
    }
  }

  /* ---------------- 页内保存 ---------------- */
  async function pageSave(which) {
    if (!data) return log('还没解析到地址', 'bad');
    const v = pickVideo();
    const a = pickAudio();
    const list = [];
    if (v) list.push(v);
    if (a) list.push(a);
    if (!list.length) return log('请选择画面或音轨', 'bad');

    setBusy(true);
    for (const s of list) {
      try {
        await saveStreamInPage(s, streamFilename(s));
      } catch (e) {
        log(e.message, 'bad');
      }
    }
    setBusy(false);
  }

  async function saveStreamInPage(s, filename) {
    log('页内保存：' + filename + '（整段读进内存后落盘）');
    const r = await callPage('blobsave', { urls: s.urls, filename: filename }, 30 * 60 * 1000);
    log('✔ 页内保存完成：' + r.filename + '（' + (r.bytes / 1048576).toFixed(1) + ' MB）', 'ok');
    if (s.kind === 'video') lastFiles.video = r.filename;
    if (s.kind === 'audio') lastFiles.audio = r.filename;
    return r;
  }

  /* ---------------- 单文件 MP4（durl） ---------------- */
  async function doSingleFile() {
    if (!ctx) return log('还没解析到地址', 'bad');
    setBusy(true);
    log('尝试取单文件 MP4（无声音分离，清晰度通常≤720P）…');
    try {
      const r = await callPage('playurl', { qn: 64, fnval: 0, platform: 'html5' });
      const durls = (r.data && r.data.durl) || [];
      if (!durls.length) {
        log('这条视频没有单文件流（新版稿件基本都是 DASH），用“下载画面+声音”', 'bad');
        return;
      }
      const items = durls.map((d, i) => ({
        url: d.urls[0],
        urls: d.urls,
        filename: safeName(r.ctx.title) + (durls.length > 1 ? '_part' + (i + 1) : '') + '.mp4',
        kind: 'video'
      }));
      const res = await chrome.runtime.sendMessage({ type: 'dl', pageUrl: location.href, items: items });
      if (!res || !res.ok) throw new Error((res && res.error) || '下载未启动');
      log('已提交单文件下载：' + items.map((i) => i.filename).join(' ｜ '), 'ok');
    } catch (e) {
      log('单文件失败：' + e.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- ffmpeg / 脚本 ---------------- */
  function mergeCmd() {
    const v = lastFiles.video;
    const a = lastFiles.audio;
    const outName = (v || a || 'bilibili').replace(/_video\.m4s$|_audio\.m4s$/, '') + '.mp4';
    if (v && a) {
      return 'ffmpeg -i "' + v + '" -i "' + a + '" -map 0:v:0 -map 1:a:0 -c copy -movflags +faststart "' + outName + '"';
    }
    if (v) return 'ffmpeg -i "' + v + '" -c copy "' + outName + '"';
    if (a) return 'ffmpeg -i "' + a + '" -c copy "' + outName + '"';
    return '';
  }

  async function copyCommand() {
    const cmd = mergeCmd();
    if (!cmd) return log('先下载画面和声音，才能生成合并命令', 'bad');
    try {
      await navigator.clipboard.writeText(cmd);
      log('合并命令已复制到剪贴板（先 cd 到下载目录再粘贴执行）', 'ok');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = cmd;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); log('合并命令已复制', 'ok'); }
      catch (e2) { log('复制失败，手动抄：' + cmd, 'bad'); }
      ta.remove();
    }
  }

  function buildBat() {
    const v = pickVideo();
    const a = pickAudio();
    if (!v && !a) return '';
    const vf = v ? streamFilename(v) : '';
    const af = a ? streamFilename(a) : '';
    const outName = safeName(ctx ? ctx.title : 'bilibili') + '.mp4';
    const L = [];
    L.push('@echo off');
    L.push('chcp 65001 >nul');
    L.push('setlocal');
    L.push('set "REF=https://www.bilibili.com/"');
    L.push('set "UA=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0"');
    L.push('');
    L.push('echo 需要系统里有 curl；合并需要 ffmpeg（没有也能下到两个分片文件）');
    L.push('');
    if (v) L.push('curl -L --retry 3 -C - -e "%REF%" -A "%UA%" -o "' + vf + '" "' + v.urls[0] + '"');
    if (a) L.push('curl -L --retry 3 -C - -e "%REF%" -A "%UA%" -o "' + af + '" "' + a.urls[0] + '"');
    L.push('');
    if (v && a) {
      L.push('where ffmpeg >nul 2>nul');
      L.push('if errorlevel 1 (');
      L.push('  echo 没找到 ffmpeg，两个分片已下好，自行合并');
      L.push(') else (');
      L.push('  ffmpeg -y -i "' + vf + '" -i "' + af + '" -map 0:v:0 -map 1:a:0 -c copy -movflags +faststart "' + outName + '"');
      L.push('  echo 合并完成：' + outName);
      L.push(')');
    }
    L.push('');
    L.push('pause');
    return L.join('\r\n');
  }

  function exportBat() {
    const text = buildBat();
    if (!text) return log('请先选好画面/音轨', 'bad');
    const name = safeName(ctx ? ctx.title : 'bilibili') + '.bat';
    const blob = new Blob([text], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 30000);
    log('已导出脚本：' + name + '（放下载目录双击运行）', 'ok');
  }

  /* ---------------- 命中 SPA 切 P 时自动失效 ---------------- */
  function watchHref() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (!ui || ui.panel.classList.contains('hidden')) return;
    log('检测到页面切换，自动重新解析…');
    data = null;
    setTimeout(() => load(true), 900);
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    ensureUI();
    loadPrefs().then((v) => {
      prefs = v;
      if (prefs.autoOpen) toggle();
    });
    setInterval(watchHref, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'open-panel') {
      ensureUI();
      if (ui.panel.classList.contains('hidden')) toggle();
      else load(false);
      sendResponse({ ok: true });
    }
    return;
  });
})();
