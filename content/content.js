/* ============================================================
 * B站视频下载器 · 内容脚本（UI 层）
 * 在视频页右下角放一个下载按钮，点开弹出面板：
 *   选画质 / 选音轨 → 下载 MP4，或只下载音频
 *   失败时自动走页内 blob 保存兜底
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

  /* 用户手动选过的档位：重新取流（换 token）后要按它恢复，不能被默认值顶掉 */
  let chosenVideoSig = '';
  let chosenAudioSig = '';

  const PK = (typeof window !== 'undefined' && window.BILI_PICK) || null;
  const sigOf = (s) => (PK ? PK.sig(s) : s ? s.kind + ':' + s.id : '');
  const resolveStream = (list, want) => (PK ? PK.resolve(list, want) : null);
  const audioName = (s) => (PK ? PK.audioName(s) : AUDIO_NAME[s.id] || '音频');
  const audioExt = (s) => (PK ? PK.audioExt(s) : '.m4a');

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
              <button class="b p single">下载 MP4</button>
              <button class="b audio">只下载音频</button>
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
      btnMp4: q('.single'),
      btnAudio: q('.audio'),
      fab: q('.fab')
    };

    ui.fab.addEventListener('click', toggle);
    root.querySelector('.x').addEventListener('click', () => ui.panel.classList.add('hidden'));
    ui.btnMp4.addEventListener('click', doSingleFile);
    ui.btnAudio.addEventListener('click', doAudioOnly);
    ui.vsel.addEventListener('change', () => {
      const s = pickVideo();
      if (s) chosenVideoSig = sigOf(s);
    });
    ui.asel.addEventListener('change', () => {
      const s = pickAudio();
      if (s) chosenAudioSig = sigOf(s);
    });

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
    [ui.btnMp4, ui.btnAudio].forEach((b) => {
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
      if (!data.videos.length && !data.durl.length) log('没有取到可用流，登录账号后刷新页面再试', 'bad');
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
      const keepV = vids.findIndex((v) => sigOf(v) === chosenVideoSig);
      const vIdx = keepV >= 0 ? keepV : pickDefaultVideoIndex(vids);
      ui.vsel.value = String(vIdx);
      chosenVideoSig = sigOf(vids[vIdx]);
    }

    ui.asel.innerHTML = '';
    const auds = sortAudios();
    if (!auds.length) {
      const o = document.createElement('option');
      o.textContent = '（无可选音轨）';
      o.value = '-1';
      ui.asel.appendChild(o);
      chosenAudioSig = '';
    } else {
      auds.forEach((a, i) => {
        const o = document.createElement('option');
        o.textContent = audioLabel(a);
        o.value = String(i);
        ui.asel.appendChild(o);
      });
      const keepA = auds.findIndex((a) => sigOf(a) === chosenAudioSig);
      const aIdx = keepA >= 0 ? keepA : pickDefaultAudioIndex(auds);
      ui.asel.value = String(aIdx);
      chosenAudioSig = sigOf(auds[aIdx]);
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
    if (ctx.pages > 1) bits.push('本视频共 ' + ctx.pages + ' P，当前是 P' + ctx.page);
    bits.push('下载 MP4 得到整段视频；只下载音频得到 .m4a，双击就能听');
    return bits.join('；');
  }

  function pickVideo() {
    const vids = sortVideos();
    const i = parseInt(ui.vsel.value, 10);
    const v = Number.isInteger(i) && i >= 0 && vids[i] ? vids[i] : null;
    if (v) chosenVideoSig = sigOf(v);
    return v;
  }

  function pickAudio() {
    const auds = sortAudios();
    const i = parseInt(ui.asel.value, 10);
    const a = Number.isInteger(i) && i >= 0 && auds[i] ? auds[i] : null;
    if (a) chosenAudioSig = sigOf(a);
    return a;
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
    if (!data) return log('还没解析到地址，刷新页面再试', 'bad');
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
      if (/\.(htm|html)$/i.test(msg.filename || '')) {
        log('✘ 下到的是网页不是音视频（' + msg.filename + '），CDN 把请求拦了，改用备用通道…', 'bad');
        if (prefs.autoFallback) autoFallbackSave(msg.requested || msg.filename);
        return;
      }
      if (msg.kind === 'video') lastFiles.video = msg.filename;
      if (msg.kind === 'audio') lastFiles.audio = msg.filename;
      log('✔ 已保存：' + msg.filename, 'ok');
      checkBothDone();
    } else if (msg.status === 'retry') {
      log('线路中断（' + msg.error + '），换备份地址重试 ' + msg.attempt + '/' + msg.total + '：' + msg.filename);
    } else if (msg.status === 'error') {
      log('✘ 失败：' + msg.filename + '（' + reasonText(msg.error) + '）', 'bad');
      if (prefs.autoFallback) {
        log('自动改用备用通道保存…');
        autoFallbackSave(msg.requested || msg.filename);
      }
    }
  });

  function reasonText(reason) {
    const r = String(reason || '');
    if (r.indexOf('FORBIDDEN') >= 0 || r.indexOf('403') >= 0) return 'CDN 拒绝访问(403)，等一分钟或刷新页面换个新地址';
    if (r.indexOf('567') >= 0) return 'CDN 限流(567)，等一分钟再试';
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
    let target = [v, a].filter(Boolean).find((s) => {
      const name = streamFilename(s);
      return name === filename || filename.indexOf(name) === 0;
    });
    if (!target) {
      if (/\.mp4$/i.test(filename || '')) target = v || a;
      else if (/音频|_audio|\.m4a$/i.test(filename || '')) target = a || v;
      else target = v || a;
    }
    if (!target) return;
    try {
      const name = target.kind === 'audio'
        ? safeName(ctx ? ctx.title : 'bilibili') + '_音频_' + safeName(audioName(target)) + audioExt(target)
        : streamFilename(target);
      await saveStreamInPage(target, name);
    } catch (e) {
      log('备用通道也失败：' + e.message, 'bad');
    }
  }

  /* ---------------- 备用通道：页内 fetch 落盘 ---------------- */
  async function saveStreamInPage(s, filename) {
    log('备用通道保存：' + filename + '（整段读进内存后落盘）');
    const r = await callPage('blobsave', { urls: s.urls, filename: filename }, 30 * 60 * 1000);
    log('✔ 备用通道保存完成：' + r.filename + '（' + (r.bytes / 1048576).toFixed(1) + ' MB）', 'ok');
    if (r.note) log('容器已就地转成设备能直接认的格式：' + r.note, 'ok');
    if (s.kind === 'audio' && r.container === 'fmp4') audioDeviceHint();
    if (s.kind === 'video') lastFiles.video = r.filename;
    if (s.kind === 'audio') lastFiles.audio = r.filename;
    return r;
  }

  /* 兜底提示：只有重排没生效（比如页面里拿不到 mp4fix）时才会走到这里 */
  let audioHinted = false;
  function audioDeviceHint() {
    if (audioHinted) return;
    audioHinted = true;
    log('提示：B 站音轨是分片 MP4（moov 里的时长是 0），有些播放器/音箱会报「格式不支持」。', 'bad');
    log('这次没能自动重排，可用 tools\\fix-for-device.bat 把文件拖上去转成标准 m4a（或原生 flac）。', 'bad');
  }

  /* ---------------- 挑一条真能下出音视频的地址 ---------------- */
  const UO = (typeof window !== 'undefined' && window.BILI_URLORDER) || null;

  /* 交给下载器：upos 优先（有 DNR 补 Referer） */
  function orderForDownload(urls) {
    return UO ? UO.forDownload(urls) : (urls || []).slice();
  }

  /* 页内 fetch：P2P 边缘节点优先（带 ACAO，最容易被浏览器放行） */
  function orderForPageSave(urls) {
    return UO ? UO.forPageSave(urls) : (urls || []).slice();
  }

  function hostList(urls) {
    return (urls || []).map((u) => (UO ? UO.hostOf(u) : u)).join('、');
  }

  async function resolveDownloadUrl(stream) {
    const urls = orderForPageSave(stream.urls);
    let items = [];
    try {
      const r = await callPage('probe', { urls: urls }, 20000);
      items = (r && r.items) || [];
    } catch (e) {
      items = [];
    }
    const hit = items.find((i) => i.media);
    if (hit) return { url: hit.url, urls: urls, ok: true, probed: items };
    return { url: urls[0], urls: urls, ok: false, probed: items };
  }

  function probeSummary(probed) {
    if (!probed || !probed.length) return '';
    return probed.map((p) => {
      const host = (p.url.match(/^https?:\/\/([^/:]+)/) || [])[1] || '?';
      const t = p.type || (p.status ? 'HTTP ' + p.status : '无响应');
      return host + '→' + (p.media ? '可下' : t);
    }).join('；');
  }

  /* ---------------- 下载 MP4 ---------------- */
  async function doSingleFile() {
    if (!ctx && !data) return log('还没解析到地址，刷新页面再试', 'bad');
    if (submitting) return;
    submitting = true;
    setBusy(true);
    log('正在取 MP4 直链…');
    try {
      const qn = prefs.maxQn > 0 ? prefs.maxQn : 120;
      const r = await callPage('playurl', { qn: qn, fnval: 0, platform: 'html5' });
      const durls = (r.data && r.data.durl) || [];
      if (durls.length) {
        const title = safeName((r.ctx && r.ctx.title) || (ctx && ctx.title));
        log('正在探测 MP4 直链…');
        const probe = await resolveDownloadUrl({ urls: durls[0].urls });
        if (!probe.ok) {
          log('直链不是视频（' + (probeSummary(probe.probed) || '无响应') + '），改用备用通道…', 'bad');
          await saveStreamInPage({ kind: 'video', urls: probe.urls }, title + '.mp4');
          return;
        }
        const items = durls.map((d, i) => ({
          url: i === 0 ? probe.url : d.urls[0],
          urls: i === 0 ? probe.urls : orderForDownload(d.urls),
          filename: title + (durls.length > 1 ? '_part' + (i + 1) : '') + '.mp4',
          kind: 'video'
        }));
        const res = await chrome.runtime.sendMessage({ type: 'dl', pageUrl: location.href, items: items });
        if (!res || !res.ok) throw new Error((res && res.error) || '下载未启动');
        lastFiles.video = items[0].filename;
        const q = r.data && r.data.quality ? '（' + qnLabel(r.data.quality) + '）' : '';
        log('✔ 已提交 MP4 下载' + q + '：' + items.map((i) => i.filename).join(' ｜ '), 'ok');
        return;
      }
      log('这条视频没有合并直链，改为下载画面 + 声音');
      await doDownload();
      await copyCommand();
    } catch (e) {
      log('下载 MP4 失败：' + e.message, 'bad');
    } finally {
      submitting = false;
      setBusy(false);
    }
  }

  /* ---------------- 只下载音频 ---------------- */
  async function doAudioOnly() {
    if (submitting) return;
    submitting = true;
    setBusy(true);
    try {
      /* 先把用户当前选的那一档记下来：id + 编码，跟 URL 无关 */
      const before = pickAudio();
      const wantSig = before ? sigOf(before) : chosenAudioSig;
      const wantName = before ? audioLabel(before) : '';

      /* 每次重新取一次 playurl：URL 里的 deadline/签名只在短时间内有效，
         复用页面加载时那批地址，正是 403 / 567 最常见的成因 */
      log('正在重新取音轨地址（换一批新 token）…');
      let r = null;
      try {
        r = await callPage('playurl', { qn: prefs.maxQn > 0 ? prefs.maxQn : 120, fnval: 4048 });
      } catch (e) {
        log('取流失败：' + e.message, 'bad');
      }
      if (r && r.data) {
        ctx = r.ctx || ctx;
        data = r.data;
        chosenAudioSig = wantSig;
        render();
      }

      /* 按记住的身份把它从新列表里找回来；只有真的没了才回落到默认档（并说清楚） */
      const auds = sortAudios();
      const hit = wantSig ? resolveStream(auds, wantSig) : null;
      const a = hit || pickAudio() || auds[0] || null;
      if (!a) {
        log('这条视频没有分离音轨，改为下载整段再提取…');
        submitting = false;
        setBusy(false);
        const title = safeName(ctx ? ctx.title : 'bilibili');
        await doSingleFile();
        log('提取音频：ffmpeg -i "' + title + '.mp4" -vn -c:a copy "' + title + '.m4a"');
        return;
      }
      if (!hit && wantSig) {
        log('你选的「' + (wantName || '音轨') + '」这次没返回（多为账号权限或该轨不可用），改用「' + audioLabel(a) + '」', 'bad');
      }
      chosenAudioSig = sigOf(a);

      const title = safeName((r && r.ctx && r.ctx.title) || (ctx && ctx.title) || 'bilibili');
      const name = title + '_音频_' + safeName(audioName(a)) + audioExt(a);
      const saveUrls = orderForPageSave(a.urls);
      log('音轨（' + audioLabel(a) + '）共 ' + saveUrls.length + ' 条线路：' + hostList(saveUrls));

      /* 1) 页内保存：不需要 Referer，且能自己校验内容，优先走这条 */
      try {
        await saveStreamInPage({ kind: 'audio', urls: saveUrls }, name);
        return;
      } catch (e) {
        log('页内保存没成功：' + e.message, 'bad');
      }

      /* 2) 下载器通道：由 DNR 补 Referer，upos 源站通常放行 */
      log('改用下载器通道重试…');
      const dlUrls = orderForDownload(a.urls);
      const res = await chrome.runtime.sendMessage({
        type: 'dl',
        pageUrl: location.href,
        items: [{ url: dlUrls[0], urls: dlUrls, filename: name, kind: 'audio' }]
      });
      if (!res || !res.ok) throw new Error((res && res.error) || '下载未启动');
      lastFiles.audio = name;
      log('已交给下载器：' + name, 'ok');
    } catch (e) {
      log('下载音频失败：' + e.message + '。可以等一分钟再点一次（CDN 会限流），或先刷新页面换个新地址', 'bad');
    } finally {
      submitting = false;
      setBusy(false);
    }
  }

  /* ---------------- ffmpeg 合并命令（自动复制） ---------------- */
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
