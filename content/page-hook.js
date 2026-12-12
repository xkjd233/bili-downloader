/* ============================================================
 * B站视频下载器 · MAIN world 桥接脚本
 * 运行在页面主世界，负责：
 *   1. 读取 window.__playinfo__ / __INITIAL_STATE__ 拿到 cid、标题
 *   2. 带 cookie 调 playurl（含 WBI 签名），拿全部可用清晰度
 *   3. 页内 fetch + Blob 保存（下载器被 Referer 拦截时的备用通道）
 * 通信：content script 发 BILI_DL_REQ，本脚本回 BILI_DL_RES
 * ============================================================ */
(function () {
  'use strict';
  if (window.__BILI_DL_HOOK_READY__) return;
  window.__BILI_DL_HOOK_READY__ = true;

  var REQ = 'BILI_DL_REQ';
  var RES = 'BILI_DL_RES';

  /* ---------- 与 content script 通信 ---------- */
  function reply(id, payload) {
    window.postMessage({ source: RES, type: 'reply', id: id, ok: true, payload: payload }, '*');
  }
  function fail(id, error) {
    window.postMessage({ source: RES, type: 'reply', id: id, ok: false, error: String((error && error.message) || error) }, '*');
  }
  function log(text) {
    window.postMessage({ source: RES, type: 'log', payload: { text: text } }, '*');
  }

  /* ---------- md5（WBI 签名用） ---------- */
  var S_SHIFT = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  var K_TABLE = (function () {
    var k = new Int32Array(64);
    for (var i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    return k;
  })();

  function md5(input) {
    var bytes = new TextEncoder().encode(String(input));
    var len = bytes.length;
    var bitLen = len * 8;
    var total = (((len + 8) >> 6) + 1) << 6;
    var buf = new Uint8Array(total);
    buf.set(bytes);
    buf[len] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, bitLen >>> 0, true);
    dv.setUint32(total - 4, Math.floor(bitLen / 4294967296), true);

    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    var M = new Int32Array(16);

    for (var off = 0; off < total; off += 64) {
      for (var i = 0; i < 16; i++) M[i] = dv.getInt32(off + i * 4, true);
      var A = a0, B = b0, C = c0, D = d0;
      for (var j = 0; j < 64; j++) {
        var F, g;
        if (j < 16) { F = (B & C) | (~B & D); g = j; }
        else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16; }
        else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * j) % 16; }
        F = (F + A + K_TABLE[j] + M[g]) | 0;
        A = D; D = C; C = B;
        var s = S_SHIFT[j];
        B = (B + ((F << s) | (F >>> (32 - s)))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }

    var out = new Uint8Array(16);
    var odv = new DataView(out.buffer);
    odv.setInt32(0, a0, true);
    odv.setInt32(4, b0, true);
    odv.setInt32(8, c0, true);
    odv.setInt32(12, d0, true);
    var hex = '';
    for (var n = 0; n < 16; n++) hex += ('0' + out[n].toString(16)).slice(-2);
    return hex;
  }

  /* ---------- WBI 签名 ---------- */
  var MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
  ];
  var wbiCache = { key: '', ts: 0 };

  async function getMixinKey() {
    if (wbiCache.key && Date.now() - wbiCache.ts < 3600 * 1000) return wbiCache.key;
    try {
      var res = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
      var json = await res.json();
      var wbi = ((json || {}).data || {}).wbi_img || {};
      var a = String(wbi.img_url || '').split('/').pop().split('.')[0];
      var b = String(wbi.sub_url || '').split('/').pop().split('.')[0];
      if (!a || !b) return '';
      var raw = a + b;
      var key = MIXIN_TAB.map(function (i) { return raw[i] || ''; }).join('').slice(0, 32);
      wbiCache = { key: key, ts: Date.now() };
      return key;
    } catch (e) {
      return '';
    }
  }

  function encodeWbi(v) {
    return encodeURIComponent(String(v)).replace(/[!'()*]/g, '');
  }

  async function wbiSign(params) {
    var mixin = await getMixinKey();
    var wts = Math.round(Date.now() / 1000);
    var p = Object.assign({}, params, { wts: wts });
    var query = Object.keys(p).sort().map(function (k) {
      return encodeWbi(k) + '=' + encodeWbi(p[k]);
    }).join('&');
    if (!mixin) return query;
    return query + '&w_rid=' + md5(query + mixin);
  }

  /* ---------- 页面上下文 ---------- */
  function getContext() {
    var u = new URL(location.href);
    var st = window.__INITIAL_STATE__ || {};
    var out = {
      url: location.href,
      title: (document.title || 'bilibili').replace(/\s*[-_]?\s*哔哩哔哩.*$/, '').trim() || 'bilibili',
      bvid: '', avid: '', cid: '', epId: '', seasonId: '',
      page: 1, pages: 0, pageList: [], cover: '', upName: ''
    };

    var m = u.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
    if (m) out.bvid = m[1];
    m = u.pathname.match(/\/video\/av(\d+)/i);
    if (m) out.avid = m[1];
    m = u.pathname.match(/\/bangumi\/play\/ep(\d+)/i);
    if (m) out.epId = m[1];
    m = u.pathname.match(/\/bangumi\/play\/ss(\d+)/i);
    if (m) out.seasonId = m[1];
    out.page = Math.max(1, parseInt(u.searchParams.get('p') || '1', 10) || 1);

    try {
      var vd = st.videoData;
      if (vd) {
        if (!out.bvid && vd.bvid) out.bvid = vd.bvid;
        if (vd.aid) out.avid = String(vd.aid);
        if (vd.pic) out.cover = vd.pic;
        if (vd.owner && vd.owner.name) out.upName = vd.owner.name;
        if (Array.isArray(vd.pages) && vd.pages.length) {
          out.pages = vd.pages.length;
          out.pageList = vd.pages.map(function (p) {
            return { page: p.page, cid: String(p.cid), part: p.part || '' };
          });
          var idx = Math.min(out.page, vd.pages.length) - 1;
          var cur = vd.pages[idx];
          if (cur) {
            out.cid = String(cur.cid);
            out.title = vd.title + (vd.pages.length > 1 ? (' P' + out.page + (cur.part ? ' ' + cur.part : '')) : '');
          }
        }
      }
      if (!out.cid && st.videoInfo && st.videoInfo.cid) out.cid = String(st.videoInfo.cid);
      if (!out.bvid && st.videoInfo && st.videoInfo.bvid) out.bvid = st.videoInfo.bvid;
      if (st.epInfo) {
        if (st.epInfo.cid) out.cid = String(st.epInfo.cid);
        if (st.epInfo.ep_id && !out.epId) out.epId = String(st.epInfo.ep_id);
        if (st.epInfo.bvid && !out.bvid) out.bvid = st.epInfo.bvid;
      }
      if (st.mediaInfo && st.mediaInfo.title) out.title = st.mediaInfo.title;
      if (st.mediaInfo && st.mediaInfo.season_id) out.seasonId = out.seasonId || String(st.mediaInfo.season_id);
      if (st.mediaInfo && st.mediaInfo.cover) out.cover = st.mediaInfo.cover;
    } catch (e) { /* 忽略 */ }

    return out;
  }

  /* ---------- playurl ---------- */
  async function fetchPlayUrl(opts) {
    var ctx = getContext();
    var qn = opts.qn || 120;
    var fnval = (opts.fnval === undefined || opts.fnval === null) ? 4048 : opts.fnval;

    if (ctx.epId || ctx.seasonId) {
      var q = new URLSearchParams();
      q.set('qn', String(qn));
      q.set('fnval', String(fnval));
      q.set('fnver', '0');
      q.set('fourk', '1');
      if (ctx.epId) q.set('ep_id', ctx.epId); else q.set('season_id', ctx.seasonId);
      if (ctx.cid) q.set('cid', ctx.cid);
      var pres = await fetch('https://api.bilibili.com/pgc/player/web/playurl?' + q.toString(), { credentials: 'include' });
      var pjson = await pres.json();
      if (pjson.code !== 0 || !pjson.result) {
        throw new Error('番剧取流失败：' + (pjson.message || ('code ' + pjson.code)) + '（大会员内容需登录对应账号）');
      }
      return pjson.result;
    }

    if (!ctx.cid) throw new Error('拿不到 cid，请刷新页面后重试');

    var base = { cid: ctx.cid, qn: qn, fnval: fnval, fnver: 0, fourk: 1 };
    if (ctx.bvid) base.bvid = ctx.bvid; else base.avid = ctx.avid;
    if (opts.platform) base.platform = opts.platform;

    var url = 'https://api.bilibili.com/x/player/wbi/playurl?' + (await wbiSign(base));
    var res = await fetch(url, { credentials: 'include' });
    var json = await res.json();
    if (json.code === 0 && json.data) return json.data;

    // WBI 签名失败时退回老接口
    var plain = new URLSearchParams();
    Object.keys(base).forEach(function (k) { plain.set(k, String(base[k])); });
    var res2 = await fetch('https://api.bilibili.com/x/player/playurl?' + plain.toString(), { credentials: 'include' });
    var json2 = await res2.json();
    if (json2.code === 0 && json2.data) return json2.data;

    throw new Error('playurl 失败：' + (json2.message || json.message || ('code ' + json.code)));
  }

  /* ---------- 归一化 ---------- */
  function uniqUrls(list) {
    var seen = {};
    var out = [];
    list.forEach(function (u) {
      if (!u) return;
      var key = String(u).split('?')[0] + '|' + (String(u).match(/[?&]deadline=(\d+)/) || ['', '0'])[1];
      if (seen[key]) return;
      seen[key] = 1;
      out.push(u);
    });
    return out;
  }

  function normalize(raw, ctx) {
    var dur = raw.timelength ? Math.round(raw.timelength / 1000) : 0;
    function est(bw) { return (bw && dur) ? Math.round(bw / 8 * dur / 1048576) : 0; }

    var out = {
      quality: raw.quality || 0,
      acceptQuality: raw.accept_quality || [],
      duration: dur,
      videos: [],
      audios: [],
      durl: [],
      formats: (raw.support_formats || []).map(function (f) {
        return { quality: f.quality, desc: f.new_description || f.display_desc || '' };
      })
    };

    var dash = raw.dash;
    if (dash) {
      (dash.video || []).forEach(function (v) {
        var urls = uniqUrls([v.baseUrl || v.base_url].concat(v.backupUrl || v.backup_url || []));
        if (!urls.length) return;
        out.videos.push({
          kind: 'video',
          id: v.id,
          codecid: v.codecid || 0,
          width: v.width || 0,
          height: v.height || 0,
          bandwidth: v.bandwidth || 0,
          frameRate: v.frameRate || '',
          estMB: est(v.bandwidth),
          urls: urls
        });
      });
      (dash.audio || []).forEach(function (a) {
        var urls = uniqUrls([a.baseUrl || a.base_url].concat(a.backupUrl || a.backup_url || []));
        if (!urls.length) return;
        out.audios.push({
          kind: 'audio',
          id: a.id,
          codecid: a.codecid || 0,
          bandwidth: a.bandwidth || 0,
          estMB: est(a.bandwidth),
          urls: urls
        });
      });
      if (dash.dolby && Array.isArray(dash.dolby.audio)) {
        dash.dolby.audio.forEach(function (a) {
          var urls = uniqUrls([a.baseUrl || a.base_url].concat(a.backupUrl || a.backup_url || []));
          if (!urls.length) return;
          out.audios.push({
            kind: 'audio',
            id: a.id || 30250,
            codecid: a.codecid || 0,
            bandwidth: a.bandwidth || 0,
            estMB: est(a.bandwidth),
            dolby: true,
            urls: urls
          });
        });
      }
      if (dash.flac && dash.flac.audio) {
        var fa = dash.flac.audio;
        var furls = uniqUrls([fa.baseUrl || fa.base_url].concat(fa.backupUrl || fa.backup_url || []));
        if (furls.length) {
          out.audios.push({
            kind: 'audio',
            id: 30251,
            codecid: fa.codecid || 0,
            bandwidth: fa.bandwidth || 0,
            estMB: est(fa.bandwidth),
            flac: true,
            urls: furls
          });
        }
      }
    }

    (raw.durl || []).forEach(function (d) {
      var urls = uniqUrls([d.url].concat(d.backup_url || []));
      if (!urls.length) return;
      out.durl.push({
        order: d.order || 1,
        size: d.size || 0,
        length: d.length || 0,
        urls: urls
      });
    });

    return out;
  }

  /* ---------- 取流：优先接口，回退页面缓存 ---------- */
  async function resolvePlayInfo(opts) {
    var cached = window.__playinfo__ && window.__playinfo__.data;
    try {
      return await fetchPlayUrl(opts);
    } catch (e) {
      if (cached) {
        log('接口取流失败（' + ((e && e.message) || e) + '），改用页面缓存 __playinfo__');
        return cached;
      }
      throw e;
    }
  }

  /* ---------- 探测：这条地址到底是不是音视频 ---------- */
  function looksLikeMedia(type, head) {
    if (type && /^(audio|video|application\/octet-stream|application\/mp4|application\/x-flv)/i.test(type)) return true;
    var sig = '';
    for (var i = 0; i < Math.min(head.length, 16); i++) sig += String.fromCharCode(head[i]);
    if (sig.indexOf('ftyp') === 4 || sig.indexOf('ftyp') === 0) return true;
    if (sig.indexOf('ID3') === 0) return true;
    if (sig.indexOf('RIFF') === 0) return true;
    if (sig.indexOf('OggS') === 0) return true;
    if (sig.indexOf('FLV') === 0) return true;
    if (sig.indexOf('fLaC') === 0) return true;
    return false;
  }

  async function probeStream(urls) {
    var out = [];
    for (var i = 0; i < urls.length; i++) {
      var u = urls[i];
      var item = { url: u, index: i, ok: false, status: 0, type: '', media: false, html: false, error: '' };
      try {
        var res = await fetch(u, {
          credentials: 'omit',
          referrer: location.href,
          referrerPolicy: 'unsafe-url',
          cache: 'no-store',
          headers: { Range: 'bytes=0-2047' }
        });
        item.status = res.status;
        item.type = (res.headers.get('content-type') || '').split(';')[0].trim();
        var buf = new Uint8Array(await res.arrayBuffer());
        var head = buf.subarray(0, 64);
        item.media = res.ok && looksLikeMedia(item.type, head);
        item.html = /text\/html/i.test(item.type) || (buf.length > 20 && String.fromCharCode(head[0], head[1]).toLowerCase() === '<!');
        item.ok = res.ok;
      } catch (e) {
        item.error = (e && e.message) || String(e);
      }
      out.push(item);
    }
    return out;
  }

  /* ---------- 页内 Blob 保存 ---------- */
  function hostOfUrl(u) {
    try {
      return new URL(u, location.href).host || '';
    } catch (e) {
      return '';
    }
  }

  function statusText(status) {
    if (status === 403) return 'HTTP 403（防盗链拒绝）';
    if (status === 567) return 'HTTP 567（该 CDN 限流拒收）';
    if (status === 412) return 'HTTP 412（风控拦截）';
    if (status === 404) return 'HTTP 404（地址已过期）';
    return 'HTTP ' + status;
  }

  /* 在字节流里找四字节标记（moov / moof / ftyp…） */
  function findTag(u8, tag, limit) {
    var t0 = tag.charCodeAt(0), t1 = tag.charCodeAt(1), t2 = tag.charCodeAt(2), t3 = tag.charCodeAt(3);
    var end = Math.min(u8.length - 4, limit || u8.length);
    for (var i = 0; i <= end; i++) {
      if (u8[i] === t0 && u8[i + 1] === t1 && u8[i + 2] === t2 && u8[i + 3] === t3) return i;
    }
    return -1;
  }

  /* 认容器：原生 FLAC / 普通 MP4 / 分片 MP4（B 站 DASH 的老毛病）。
     文件名跟着真实容器走，避免「.flac 里装的是 ftyp」这种让设备直接拒收的情况。 */
  function sniffContainer(chunks, filename) {
    var name = filename || 'bilibili.bin';
    var container = '未知';
    var html = false;
    if (!chunks || !chunks.length) return { name: name, container: container, html: html };

    var firstRaw = chunks[0] instanceof Uint8Array ? chunks[0] : new Uint8Array(chunks[0]);
    var head = firstRaw.subarray(0, 16);
    var magic = '';
    for (var k = 0; k < head.length; k++) magic += String.fromCharCode(head[k]);
    if (/^\s*<(!doctype|html|head|body)/i.test(magic)) html = true;

    if (magic.indexOf('fLaC') === 0) {
      container = 'flac';
      name = name.replace(/\.(m4a|m4s|mp4|flac)$/i, '') + '.flac';
    } else if (magic.substr(4, 4) === 'ftyp') {
      name = name.replace(/\.flac$/i, '.m4a');
      var frag = false;
      var budget = 3 * 1048576;
      for (var c = 0; c < chunks.length && budget > 0; c++) {
        var u8 = chunks[c] instanceof Uint8Array ? chunks[c] : new Uint8Array(chunks[c]);
        if (findTag(u8, 'moof') >= 0) { frag = true; break; }
        budget -= u8.length;
      }
      container = frag ? 'fmp4' : 'mp4';
    }
    return { name: name, container: container, html: html };
  }

  async function blobSave(urls, filename) {
    var errs = [];
    for (var i = 0; i < urls.length; i++) {
      var host = hostOfUrl(urls[i]) || ('线路' + (i + 1));
      try {
        var res = await fetch(urls[i], {
          credentials: 'omit',
          referrer: location.href,
          referrerPolicy: 'unsafe-url',
          cache: 'no-store'
        });
        if (!res.ok) throw new Error(statusText(res.status));
        var ctype = (res.headers.get('content-type') || '').split(';')[0].trim();
        if (/text\/html/i.test(ctype)) throw new Error('返回的是网页（' + ctype + '）');
        var total = Number(res.headers.get('content-length') || 0);
        var reader = res.body.getReader();
        var chunks = [];
        var got = 0;
        var lastTick = 0;
        for (;;) {
          var step = await reader.read();
          if (step.done) break;
          chunks.push(step.value);
          got += step.value.length;
          var now = Date.now();
          if (now - lastTick > 600) {
            lastTick = now;
            log('页内保存 ' + (got / 1048576).toFixed(1) + 'MB' +
              (total ? (' / ' + (total / 1048576).toFixed(1) + 'MB') : ''));
          }
        }
        var totalBytes = 0;
        for (var ci = 0; ci < chunks.length; ci++) totalBytes += chunks[ci].length;
        var merged = new Uint8Array(totalBytes);
        var at = 0;
        for (var cj = 0; cj < chunks.length; cj++) {
          merged.set(chunks[cj], at);
          at += chunks[cj].length;
        }

        var info = sniffContainer([merged], filename);
        if (info.html) throw new Error('返回的是网页（错误页）');

        /* 分片 MP4 / FLAC-in-MP4 → 就地重排成标准容器：音箱、车机、U 盘播放器才认 */
        var fixer = typeof window !== 'undefined' ? window.BILI_MP4FIX : null;
        var flacInMp4 = info.container !== 'flac' &&
          findTag(merged.subarray(0, Math.min(merged.length, 262144)), 'fLaC') >= 0;
        var fixNote = '';
        if (fixer && (info.container === 'fmp4' || flacInMp4)) {
          try {
            var fixed = fixer.remux(merged);
            if (fixed && fixed.data && fixed.data.length) {
              merged = fixed.data;
              fixNote = fixed.note || '';
              if (fixed.kind === 'flac') {
                info.name = info.name.replace(/\.(m4a|mp4|m4s)$/i, '') + '.flac';
                info.container = 'flac';
              } else {
                info.container = 'mp4';
              }
              log('已就地转成标准容器：' + fixed.note);
            }
          } catch (e2) {
            log('容器重排失败，保留原始分片：' + ((e2 && e2.message) || e2));
          }
        }

        var mime = info.container === 'flac' ? 'audio/flac'
          : (/\.mp4$/i.test(info.name) ? 'video/mp4' : 'audio/mp4');
        var blob = new Blob([merged], { type: mime });
        var a = document.createElement('a');
        var objUrl = URL.createObjectURL(blob);
        a.href = objUrl;
        a.download = info.name;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { a.remove(); URL.revokeObjectURL(objUrl); }, 60000);
        return { filename: info.name, bytes: blob.size, via: 'blob', host: host, container: info.container, note: fixNote };
      } catch (e) {
        var msg = (e && e.message) || String(e);
        errs.push(host + '→' + msg);
        log('线路 ' + (i + 1) + '/' + urls.length + '「' + host + '」不可用：' + msg);
      }
    }
    throw new Error((errs.length ? errs.join('；') : '没有可用地址') +
      '。这通常是 CDN 限流或防盗链，等一分钟再点一次，或刷新页面换一批新地址');
  }

  /* ---------- 消息分发 ---------- */
  window.addEventListener('message', function (ev) {
    var m = ev.data;
    if (!m || m.source !== REQ) return;
    var id = m.id;
    var type = m.type;
    var payload = m.payload || {};

    (async function () {
      if (type === 'ping') return reply(id, { ok: true, href: location.href });
      if (type === 'context') return reply(id, getContext());
      if (type === 'playurl') {
        var ctx = getContext();
        var raw = await resolvePlayInfo(payload);
        return reply(id, { ctx: ctx, data: normalize(raw, ctx) });
      }
      if (type === 'probe') {
        var pr = await probeStream(payload.urls || []);
        return reply(id, { items: pr });
      }
      if (type === 'blobsave') {
        var r = await blobSave(payload.urls || [], payload.filename || 'bilibili.m4s');
        return reply(id, r);
      }
      throw new Error('未知指令：' + type);
    })().catch(function (e) { fail(id, e); });
  });

  /* 本地自测出口（不影响线上逻辑） */
  window.__BILI_DL_HOOK_API__ = { md5: md5, getContext: getContext, normalize: normalize, wbiSign: wbiSign, getMixinKey: getMixinKey, sniff: sniffContainer };
})();
