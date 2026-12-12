/* mp4fix.js —— 把 B 站的 DASH 分片 MP4 就地改成「标准 MP4 / 原生 FLAC」
 *
 * 为什么需要：
 *   B 站音轨是 ftyp + 一串 moof/mdat，moov 里 mvhd.duration = 0。
 *   电脑播放器会自己扫分片算时长，但音箱、车机、U 盘播放器只认
 *   「一整段、带 stbl 索引、有时长」的普通 MP4，于是报「格式不支持」。
 *   「Hi-Res 无损」更麻烦：FLAC 封在 MP4 里（stsd 里是 fLaC 采样条目），
 *   改名 .flac 也不算原生 FLAC —— 原生 FLAC 必须以 fLaC 魔数开头。
 *
 * 纯 JS，零依赖，不重编码：
 *   - AAC/AVC 分片 → 标准 MP4：把 moof/trun 里的样本表重建成 stbl
 *     （stts / stsc / stsz / stco / stss），mvhd 写回真实时长；
 *   - FLAC-in-MP4 → 原生 FLAC：取 dfLa 里的 STREAMINFO 等元数据块，
 *     拼上 mdat 里的 FLAC 帧，输出 fLaC 魔数 + 元数据 + 帧（bit-exact）。
 *
 * 用法（页面主世界）：window.BILI_MP4FIX.remux(bytes) → { data, kind, note }
 * 用法（Node 自检）：  require('./mp4fix.js').remux(buffer)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.BILI_MP4FIX = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const TWO32 = 4294967296;
  const IDENTITY = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

  /* ---------------- 读 ---------------- */
  function rd32(b, o) {
    return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  }
  function rd16(b, o) {
    return (b[o] << 8) + b[o + 1];
  }
  function rd64(b, o) {
    return rd32(b, o) * TWO32 + rd32(b, o + 4);
  }
  function typeOf(b, o) {
    return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  }

  /* 只遍历直接子盒：cb(type, start, bodyStart, end) */
  function iterBoxes(b, start, end, cb) {
    let o = start;
    while (o + 8 <= end) {
      let size = rd32(b, o);
      const type = typeOf(b, o + 4);
      let hdr = 8;
      if (size === 1) {
        if (o + 16 > end) break;
        size = rd64(b, o + 8);
        hdr = 16;
      } else if (size === 0) {
        size = end - o;
      }
      if (size < hdr || o + size > end) break;
      if (cb(type, o, o + hdr, o + size) === false) return;
      o += size;
    }
  }

  function findBox(b, start, end, wanted) {
    let hit = null;
    iterBoxes(b, start, end, (type, s, body, e) => {
      if (type === wanted) {
        hit = { start: s, body: body, end: e };
        return false;
      }
    });
    return hit;
  }

  /* ---------------- 写 ---------------- */
  function Writer(cap) {
    this.b = new Uint8Array(cap || 8192);
    this.n = 0;
  }
  Writer.prototype.need = function (k) {
    if (this.n + k <= this.b.length) return true;
    let cap = this.b.length * 2;
    while (cap < this.n + k) cap *= 2;
    const nb = new Uint8Array(cap);
    nb.set(this.b.subarray(0, this.n));
    this.b = nb;
    return true;
  };
  Writer.prototype.u8 = function (v) {
    this.need(1);
    this.b[this.n++] = v & 0xff;
  };
  Writer.prototype.u16 = function (v) {
    this.need(2);
    this.b[this.n++] = (v >>> 8) & 0xff;
    this.b[this.n++] = v & 0xff;
  };
  Writer.prototype.u32 = function (v) {
    this.need(4);
    const b = this.b;
    const n = this.n;
    b[n] = (v >>> 24) & 0xff;
    b[n + 1] = (v >>> 16) & 0xff;
    b[n + 2] = (v >>> 8) & 0xff;
    b[n + 3] = v & 0xff;
    this.n += 4;
  };
  Writer.prototype.u64 = function (v) {
    this.u32(Math.floor(v / TWO32));
    this.u32(v % TWO32);
  };
  Writer.prototype.patch32 = function (at, v) {
    const b = this.b;
    b[at] = (v >>> 24) & 0xff;
    b[at + 1] = (v >>> 16) & 0xff;
    b[at + 2] = (v >>> 8) & 0xff;
    b[at + 3] = v & 0xff;
  };
  Writer.prototype.bytes = function (arr) {
    this.need(arr.length);
    this.b.set(arr, this.n);
    this.n += arr.length;
  };
  Writer.prototype.zeros = function (k) {
    this.need(k);
    this.b.fill(0, this.n, this.n + k);
    this.n += k;
  };
  Writer.prototype.ascii = function (s) {
    this.need(s.length);
    for (let i = 0; i < s.length; i++) this.b[this.n++] = s.charCodeAt(i);
  };
  Writer.prototype.box = function (type, fn) {
    const start = this.n;
    this.u32(0);
    this.ascii(type);
    if (fn) fn(this);
    this.patch32(start, this.n - start);
  };
  Writer.prototype.done = function () {
    return this.b.slice(0, this.n);
  };

  /* ---------------- 解析 moov 里的轨道信息 ---------------- */
  function parseTrak(buf, trakStart, trakEnd) {
    const info = { trackId: 1, timescale: 0, handler: '', codec: '', entry: null, width: 0, height: 0, edts: null };
    iterBoxes(buf, trakStart, trakEnd, (t, s, body, end) => {
      if (t === 'tkhd') {
        const ver = buf[body];
        info.trackId = ver === 1 ? rd32(buf, body + 20) : rd32(buf, body + 12);
        const wOff = ver === 1 ? body + 88 : body + 76;
        info.width = rd32(buf, wOff) / 65536;
        info.height = rd32(buf, wOff + 4) / 65536;
      } else if (t === 'edts') {
        /* AAC 的编码器预热（priming）靠 elst 剪掉，丢了会让开头多出 1024 个样本 */
        info.edts = buf.slice(s, end);
      } else if (t === 'mdia') {
        iterBoxes(buf, body, end, (t2, s2, b2, e2) => {
          if (t2 === 'mdhd') {
            const ver = buf[b2];
            info.timescale = ver === 1 ? rd32(buf, b2 + 20) : rd32(buf, b2 + 12);
          } else if (t2 === 'hdlr') {
            info.handler = typeOf(buf, b2 + 8);
          } else if (t2 === 'minf') {
            iterBoxes(buf, b2, e2, (t3, s3, b3, e3) => {
              if (t3 !== 'stbl') return;
              iterBoxes(buf, b3, e3, (t4, s4, b4, e4) => {
                if (t4 === 'stsd') {
                  const count = rd32(buf, b4 + 4);
                  if (!count) return;
                  const entStart = b4 + 8;
                  const entSize = rd32(buf, entStart);
                  if (entSize < 8 || entStart + entSize > e4) return;
                  info.entry = buf.slice(entStart, entStart + entSize);
                  info.codec = typeOf(buf, entStart + 4);
                } else if (t4 === 'stsz') {
                  const fixed = rd32(buf, b4 + 4);
                  const n = rd32(buf, b4 + 8);
                  info.sizes = [];
                  for (let i = 0; i < n; i++) info.sizes.push(fixed || rd32(buf, b4 + 12 + i * 4));
                } else if (t4 === 'stco' || t4 === 'co64') {
                  const n = rd32(buf, b4 + 4);
                  info.chunks = [];
                  for (let i = 0; i < n; i++) {
                    info.chunks.push(t4 === 'co64' ? rd64(buf, b4 + 8 + i * 8) : rd32(buf, b4 + 8 + i * 4));
                  }
                } else if (t4 === 'stsc') {
                  const n = rd32(buf, b4 + 4);
                  info.stsc = [];
                  for (let i = 0; i < n; i++) {
                    const o = b4 + 8 + i * 12;
                    info.stsc.push({ first: rd32(buf, o), perChunk: rd32(buf, o + 4), desc: rd32(buf, o + 8) });
                  }
                }
              });
            });
          }
        });
      }
    });
    return info;
  }

  function parseMoov(buf) {
    const moov = findBox(buf, 0, buf.length, 'moov');
    if (!moov) return null;
    const traks = [];
    iterBoxes(buf, moov.body, moov.end, (t, s, body, end) => {
      if (t === 'trak') traks.push(parseTrak(buf, body, end));
    });
    return traks.filter((t) => t.entry);
  }

  /* ---------------- 从 moof 收集样本 ---------------- */
  /* 按轨道分桶：{ samples: [], segs: [] }，segs 用来补「trun 里没写时长」的分片 */
  function parseTrafSamples(buf, trafBody, trafEnd, moofStart, buckets) {
    let trackId = 0;
    let base = moofStart;
    let defDur = 0;
    let defSize = 0;
    let defFlags = 0;
    let tfdt = -1;

    /* 第一遍：tfhd 决定基准偏移与默认值，tfdt 给出这条分片在时间轴上的起点 */
    iterBoxes(buf, trafBody, trafEnd, (t, s, body, end) => {
      if (t === 'tfhd') {
        const flags = rd32(buf, body) & 0xffffff;
        trackId = rd32(buf, body + 4);
        let o = body + 8;
        if (flags & 0x01) {
          base = rd64(buf, o);
          o += 8;
        } else if (!(flags & 0x20000)) {
          base = moofStart; /* 没声明 base 时按惯例取 moof 起点 */
        }
        if (flags & 0x02) o += 4;
        if (flags & 0x08) {
          defDur = rd32(buf, o);
          o += 4;
        }
        if (flags & 0x10) {
          defSize = rd32(buf, o);
          o += 4;
        }
        if (flags & 0x20) defFlags = rd32(buf, o);
      } else if (t === 'tfdt') {
        tfdt = buf[body] === 1 ? rd64(buf, body + 4) : rd32(buf, body + 4);
      }
    });
    if (!trackId) return;

    const bucket = buckets[trackId] || (buckets[trackId] = { samples: [], segs: [] });
    let cursor = null;

    /* 第二遍：trun 逐样本展开 */
    iterBoxes(buf, trafBody, trafEnd, (t, s, body, end) => {
      if (t !== 'trun') return;
      const flags = rd32(buf, body) & 0xffffff;
      const count = rd32(buf, body + 4);
      let o = body + 8;
      let pos = cursor === null ? base : cursor;
      if (flags & 0x01) {
        pos = base + rd32(buf, o);
        o += 4;
      }
      let firstFlags = null;
      if (flags & 0x04) {
        firstFlags = rd32(buf, o);
        o += 4;
      }

      const seg = { tfdt: tfdt, count: 0, start: bucket.samples.length, hasDur: !!(flags & 0x100) };
      for (let i = 0; i < count; i++) {
        let dur = defDur;
        let size = defSize;
        let sflags = i === 0 && firstFlags !== null ? firstFlags : defFlags;
        if (flags & 0x100) {
          if (o + 4 > end) break;
          dur = rd32(buf, o);
          o += 4;
        }
        if (flags & 0x200) {
          if (o + 4 > end) break;
          size = rd32(buf, o);
          o += 4;
        }
        if (flags & 0x400) {
          if (o + 4 > end) break;
          sflags = rd32(buf, o);
          o += 4;
        }
        if (flags & 0x800) {
          if (o + 4 > end) break;
          o += 4;
        }
        if (size <= 0 || pos < 0 || pos + size > buf.length) break;
        bucket.samples.push({ off: pos, size: size, dur: dur, flags: sflags });
        seg.count++;
        pos += size;
      }
      if (seg.count) bucket.segs.push(seg);
      cursor = pos;
    });
  }

  /* trun 不写时长（flags 只有 0x201）时，用相邻 tfdt 的差值把时长摊到每个样本上 */
  function repairDurations(bucket) {
    const list = bucket.samples;
    const segs = bucket.segs;

    const hist = {};
    for (const s of list) if (s.dur > 0) hist[s.dur] = (hist[s.dur] || 0) + 1;
    let fallback = 0;
    let bestN = -1;
    Object.keys(hist).forEach((k) => {
      if (hist[k] > bestN) {
        bestN = hist[k];
        fallback = Number(k);
      }
    });
    if (!fallback) fallback = 1024;

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (seg.hasDur) continue;
      const next = segs[i + 1];
      const delta = next && next.tfdt > 0 && seg.tfdt >= 0 ? next.tfdt - seg.tfdt : 0;
      let base = 0;
      let extra = 0;
      if (delta > 0 && seg.count) {
        base = Math.floor(delta / seg.count);
        extra = delta - base * seg.count;
      }
      if (!base) base = fallback;
      for (let k = 0; k < seg.count; k++) {
        list[seg.start + k].dur = base + (k < extra ? 1 : 0);
      }
    }

    for (const s of list) if (!s.dur || s.dur < 0) s.dur = fallback;
    return list;
  }

  function collectSamples(buf) {
    const buckets = {};
    iterBoxes(buf, 0, buf.length, (t, s, body, end) => {
      if (t !== 'moof') return;
      iterBoxes(buf, body, end, (t2, s2, b2, e2) => {
        if (t2 === 'traf') parseTrafSamples(buf, b2, e2, s, buckets);
      });
    });
    /* B 站的 DASH 文件本来就是单轨，取样本最多的那条 */
    let best = null;
    Object.keys(buckets).forEach((k) => {
      if (!best || buckets[k].samples.length > best.samples.length) best = buckets[k];
    });
    if (!best) return [];
    return repairDurations(best);
  }

  /* 普通（非分片）MP4 的样本位置：由 stsz + stsc + stco 推出来 */
  function stblSamples(track) {
    const sizes = track.sizes || [];
    const chunks = track.chunks || [];
    const stsc = track.stsc || [];
    if (!sizes.length || !chunks.length) return [];
    const out = [];
    let si = 0;
    let run = 0;
    for (let c = 1; c <= chunks.length && si < sizes.length; c++) {
      while (run + 1 < stsc.length && stsc[run + 1].first <= c) run++;
      const per = stsc.length ? stsc[run].perChunk : sizes.length;
      let off = chunks[c - 1];
      for (let k = 0; k < per && si < sizes.length; k++) {
        out.push({ off: off, size: sizes[si], dur: 0, flags: 0 });
        off += sizes[si];
        si++;
      }
    }
    return out;
  }

  /* ---------------- stbl 索引表 ---------------- */
  function writeStts(w, samples) {
    const runs = [];
    for (const s of samples) {
      const last = runs[runs.length - 1];
      if (last && last.dur === s.dur) last.count++;
      else runs.push({ count: 1, dur: s.dur });
    }
    w.box('stts', (x) => {
      x.u32(0);
      x.u32(runs.length);
      for (const r of runs) {
        x.u32(r.count);
        x.u32(r.dur);
      }
    });
  }

  function writeStsz(w, samples) {
    w.box('stsz', (x) => {
      x.u32(0);
      x.u32(0);
      x.u32(samples.length);
      for (const s of samples) x.u32(s.size);
    });
  }

  function writeStsc(w, samples, chunkOffset) {
    w.box('stsc', (x) => {
      x.u32(0);
      x.u32(1);
      x.u32(1);
      x.u32(samples.length);
      x.u32(1);
    });
    w.box('stco', (x) => {
      x.u32(0);
      x.u32(1);
      x.u32(chunkOffset >>> 0);
    });
  }

  function writeStss(w, samples) {
    const sync = [];
    samples.forEach((s, i) => {
      if (!(s.flags & 0x00010000)) sync.push(i + 1);
    });
    if (!sync.length || sync.length === samples.length) return; /* 全同步就不写 */
    w.box('stss', (x) => {
      x.u32(0);
      x.u32(sync.length);
      for (const i of sync) x.u32(i);
    });
  }

  function writeMoov(track, samples, mediaDuration, chunkOffset) {
    const w = new Writer(1 << 16);
    const isAudio = track.handler === 'soun';
    const movieDur = track.timescale ? Math.round((mediaDuration / track.timescale) * 1000) : 0;

    w.box('moov', (moov) => {
      moov.box('mvhd', (x) => {      x.u32(0);            /* version 0 + flags */
      x.u32(0);            /* creation */
      x.u32(0);            /* modification */
      x.u32(1000);         /* timescale */
      x.u32(movieDur);
      x.u32(0x00010000);   /* rate 1.0 */
      x.u16(0x0100);       /* volume */
      x.u16(0);
      x.u32(0);
      x.u32(0);
      for (const m of IDENTITY) x.u32(m);
      x.u32(0);
      x.u32(0);
      x.u32(0);
      x.u32(0);
      x.u32(0);
      x.u32(0);
      x.u32(2);            /* next_track_ID */
    });

    moov.box('trak', (x) => {
      x.box('tkhd', (y) => {
        y.u32(0x00000007);  /* v0 + enabled|in movie|in preview */
        y.u32(0);
        y.u32(0);
        y.u32(track.trackId || 1);
        y.u32(0);
        y.u32(movieDur);
        y.u32(0);
        y.u32(0);
        y.u16(0);           /* layer */
        y.u16(0);           /* alternate group */
        y.u16(isAudio ? 0x0100 : 0);
        y.u16(0);
        for (const m of IDENTITY) y.u32(m);
        y.u32(Math.round((track.width || 0) * 65536));
        y.u32(Math.round((track.height || 0) * 65536));
      });
      /* 原文件的 elst 是 segDur=0 的空表，照搬会让播放器把这轨当成空音轨，所以不写 */
      x.box('mdia', (y) => {
        y.box('mdhd', (z) => {
          z.u32(0);
          z.u32(0);
          z.u32(0);
          z.u32(track.timescale || 44100);
          z.u32(mediaDuration >>> 0);
          z.u16(0x55c4);    /* 'und' */
          z.u16(0);
        });
        y.box('hdlr', (z) => {
          z.u32(0);
          z.u32(0);
          z.ascii(isAudio ? 'soun' : 'vide');
          z.u32(0);
          z.u32(0);
          z.u32(0);
          z.ascii(isAudio ? 'SoundHandler' : 'VideoHandler');
          z.u8(0);
        });
        y.box('minf', (z) => {
          if (isAudio) {
            z.box('smhd', (q) => {
              q.u32(0);
              q.u16(0);
              q.u16(0);
            });
          } else {
            z.box('vmhd', (q) => {
              q.u32(1);
              q.u16(0);
              q.u16(0);
              q.u16(0);
              q.u16(0);
            });
          }
          z.box('dinf', (q) => {
            q.box('dref', (r) => {
              r.u32(0);
              r.u32(1);
              r.box('url ', (t) => t.u32(1));
            });
          });
          z.box('stbl', (q) => {
            /* stsd：原样搬过来，AAC 的 esds / FLAC 的 dfLa 都在里面 */
            q.box('stsd', (r) => {
              r.u32(0);
              r.u32(1);
              r.bytes(track.entry);
            });
            writeStts(q, samples);
            writeStsc(q, samples, chunkOffset);
            writeStsz(q, samples);
            if (!isAudio) writeStss(q, samples);
          });
        });
      });
    });
    });
    return w.done();
  }

  /* ---------------- 对外：分片 MP4 → 标准 MP4 ---------------- */
  function toStandardMp4(buf, track, samples) {
    if (!track || !samples || !samples.length) return null;
    const mediaDuration = samples.reduce((a, s) => a + (s.dur || 0), 0);

    const ftyp = new Writer(64);
    ftyp.box('ftyp', (x) => {
      x.ascii('isom');
      x.u32(0x200);
      x.ascii('isom');
      x.ascii('iso2');
      x.ascii('mp41');
      x.ascii('M4A ');
    });
    const ftypBytes = ftyp.done();

    /* 先算 moov 长度：stco 里的偏移长度固定，占位算一次即可 */
    const draft = writeMoov(track, samples, mediaDuration, 0);
    const mdatPayload = samples.reduce((a, s) => a + s.size, 0);
    const chunkOffset = ftypBytes.length + draft.length + 8;
    const moovBytes = writeMoov(track, samples, mediaDuration, chunkOffset);
    if (moovBytes.length !== draft.length) return null;

    const out = new Uint8Array(chunkOffset + mdatPayload);
    out.set(ftypBytes, 0);
    out.set(moovBytes, ftypBytes.length);
    let p = ftypBytes.length + moovBytes.length;
    const mdatSize = mdatPayload + 8;
    out[p] = (mdatSize >>> 24) & 0xff;
    out[p + 1] = (mdatSize >>> 16) & 0xff;
    out[p + 2] = (mdatSize >>> 8) & 0xff;
    out[p + 3] = mdatSize & 0xff;
    out[p + 4] = 0x6d; /* m */
    out[p + 5] = 0x64; /* d */
    out[p + 6] = 0x61; /* a */
    out[p + 7] = 0x74; /* t */
    p += 8;
    for (const s of samples) {
      out.set(buf.subarray(s.off, s.off + s.size), p);
      p += s.size;
    }

    return {
      data: out,
      kind: 'mp4',
      codec: track.codec,
      handler: track.handler,
      samples: samples.length,
      duration: track.timescale ? mediaDuration / track.timescale : 0,
      note: track.codec + ' 保留原码流，重建索引，时长 ' + (track.timescale ? (mediaDuration / track.timescale).toFixed(1) : '?') + ' 秒'
    };
  }

  /* ---------------- 对外：FLAC-in-MP4 → 原生 FLAC ---------------- */
  /* 样本条目里找 dfLa：不同封装器前面的字段长度不一致，按签名扫最稳 */
  function findFlacMeta(entry) {
    for (let i = 8; i + 8 <= entry.length; i++) {
      const t = String.fromCharCode(entry[i], entry[i + 1], entry[i + 2], entry[i + 3]);
      if (t !== 'dfLa' && t !== 'fLaC') continue;
      const boxStart = i - 4;
      const size = rd32(entry, boxStart);
      if (size < 12 || boxStart + size > entry.length) continue;
      const start = t === 'dfLa' ? i + 8 : i + 4; /* dfLa 多 4 字节 version/flags */
      const end = boxStart + size;
      if (end > start) return entry.subarray(start, end);
    }
    return null;
  }

  function readStreamInfo(meta) {
    const r = { rate: 0, channels: 0, bits: 0, total: 0 };
    if (meta.length < 4 + 34) return r;
    if ((meta[0] & 0x7f) !== 0) return r; /* 第一块必须是 STREAMINFO(type 0) */
    const d = 4 + 10;                    /* 块头 4 字节 + min/max block、min/max frame 共 10 字节 */
    if (d + 8 > meta.length) return r;
    r.rate = (meta[d] << 12) | (meta[d + 1] << 4) | (meta[d + 2] >> 4);
    r.channels = ((meta[d + 2] >> 1) & 0x07) + 1;
    r.bits = (((meta[d + 2] & 0x01) << 4) | (meta[d + 3] >> 4)) + 1;
    r.total = (meta[d + 3] & 0x0f) * 4294967296 + meta[d + 4] * 16777216 + (meta[d + 5] << 16) + (meta[d + 6] << 8) + meta[d + 7];
    return r;
  }

  function extractFlac(buf, track, samples) {
    const meta = findFlacMeta(track.entry);
    if (!meta || !meta.length || !samples.length) return null;
    const si = readStreamInfo(meta);

    const frames = samples.reduce((a, s) => a + s.size, 0);
    const out = new Uint8Array(4 + meta.length + frames);
    out[0] = 0x66; /* fLaC */
    out[1] = 0x4c;
    out[2] = 0x61;
    out[3] = 0x43;
    out.set(meta, 4);
    let p = 4 + meta.length;
    for (const s of samples) {
      out.set(buf.subarray(s.off, s.off + s.size), p);
      p += s.size;
    }

    return {
      data: out,
      kind: 'flac',
      codec: 'flac',
      handler: 'soun',
      samples: samples.length,
      duration: si.rate && si.total ? si.total / si.rate : 0,
      sampleRate: si.rate,
      bits: si.bits,
      channels: si.channels,
      note: '原生 FLAC（' + (si.rate ? si.rate / 1000 : '?') + 'kHz/' + (si.bits || '?') + 'bit/' + (si.channels || '?') + '声道，未重编码）'
    };
  }

  /* ---------------- 入口 ---------------- */
  function remux(buf) {
    if (!buf || buf.length < 32) return null;
    const tracks = parseMoov(buf);
    if (!tracks || !tracks.length) return null;

    const track = tracks[0];
    let samples = collectSamples(buf);
    if (!samples.length) samples = stblSamples(track);

    /* FLAC 采样条目 → 原生 FLAC（B 站的「Hi-Res 无损」就走这条） */
    const flacTrack = tracks.find((t) => t.codec === 'fLaC');
    if (flacTrack) {
      const list = flacTrack === track ? samples : stblSamples(flacTrack);
      const r = extractFlac(buf, flacTrack, list);
      if (r) return r;
    }

    if (!samples.length) return null;
    if (!samples.some((s) => s.dur > 0)) return null; /* 已经是标准 MP4，不用动 */
    return toStandardMp4(buf, track, samples);
  }

  /* 只判断是不是分片 MP4（供落盘前决策） */
  function isFragmented(buf) {
    let frag = false;
    iterBoxes(buf, 0, buf.length, (t) => {
      if (t === 'moof') {
        frag = true;
        return false;
      }
    });
    return frag;
  }

  return { remux, isFragmented, parseMoov, collectSamples, toStandardMp4, extractFlac };
});
