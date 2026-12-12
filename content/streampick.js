/* ============================================================
 * 流标识与重定位（纯函数，无 DOM，可在 Node 里直接跑测试）
 * 用途：重新取流后地址会变（token 换新），但「哪个音轨/画质」不该跟着丢。
 *   sig(s)         → 稳定的身份串（id + 编码 + 分辨率，不含 URL 与带宽）
 *   sameTrack(a,b) → 是否同一个音轨/同一档画质
 *   resolve(list, sig) → 按身份在新列表里找回同一条流，找不到返回 null
 * ============================================================ */
(function (root, factory) {
  'use strict';
  const api = factory();
  root.BILI_PICK = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function sig(s) {
    if (!s) return '';
    const kind = s.kind === 'audio' ? 'audio' : 'video';
    const parts = [kind, num(s.id), num(s.codecid)];
    if (kind === 'video') parts.push(num(s.width), num(s.height));
    return parts.join(':');
  }

  function sameTrack(a, b) {
    if (!a || !b) return false;
    if (sig(a) === sig(b)) return true;
    const ka = a.kind === 'audio' ? 'audio' : 'video';
    const kb = b.kind === 'audio' ? 'audio' : 'video';
    if (ka !== kb || num(a.id) !== num(b.id)) return false;
    /* codecid 有一边是 0（接口没给）时，视为未指定，不算冲突 */
    const ca = num(a.codecid);
    const cb = num(b.codecid);
    if (ca && cb && ca !== cb) return false;
    if (ka === 'video' && num(a.width) && num(b.width) && num(a.height) && num(b.height)) {
      return num(a.width) === num(b.width) && num(a.height) === num(b.height);
    }
    return true;
  }

  function resolve(list, want) {
    if (!Array.isArray(list) || !list.length || !want) return null;
    const target = typeof want === 'string' ? null : want;
    const name = typeof want === 'string' ? want : sig(want);
    for (let i = 0; i < list.length; i++) if (sig(list[i]) === name) return list[i];
    if (target) for (let i = 0; i < list.length; i++) if (sameTrack(list[i], target)) return list[i];
    return null;
  }

  /* 音质档位名（与 content.js 的 AUDIO_NAME 保持一致，避免两处漂移） */
  const AUDIO_NAME = {
    30216: '64K 普通',
    30232: '132K 较高',
    30280: '192K 高',
    30250: '杜比全景声',
    30251: 'Hi-Res 无损'
  };

  function audioName(s) {
    if (!s) return '音频';
    return AUDIO_NAME[num(s.id)] || (Math.round(num(s.bandwidth) / 1000) + 'K');
  }

  /* 扩展名必须等于真实容器：B 站「无损」是 FLAC 封在 MP4 里（头是 ftyp），
     叫 .flac 会被只认原生 FLAC 的设备判成「格式不支持」。
     只有页内嗅到 fLaC 魔数（nativeFlac）时才用 .flac。 */
  function audioExt(s) {
    return s && s.nativeFlac ? '.flac' : '.m4a';
  }

  return { sig, sameTrack, resolve, audioName, audioExt, AUDIO_NAME };
});
