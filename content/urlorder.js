/* 线路分类与排序（纯函数，无 DOM 依赖，可直接被 node 测试）
 *
 * 为什么需要两套顺序：
 *   - 交给下载器（chrome.downloads）时，有 DNR 补 Referer，upos 源站最稳；
 *   - 页内 fetch 时，P2P 边缘节点带 Access-Control-Allow-Origin: *，最容易成功，
 *     而 upos 对「刚探测过又马上要」的连击常常回 403 / 567。
 */
(function (root) {
  'use strict';

  function hostOf(url) {
    try {
      return new URL(url, 'https://www.bilibili.com').host || '';
    } catch (e) {
      return '';
    }
  }

  function kindOf(url) {
    var host = hostOf(url).toLowerCase();
    if (!host) return 'other';
    /* akamaized / bilicdn 这类 CDN 常被命名成 upos-hz-*，必须先判，否则会被误当成源站 */
    if (/akamaized\.net$|bilicdn\.com$|szbdyd\.com$/.test(host)) return 'edge';
    if (/^upos-/.test(host)) return 'upos';
    if (/(^|\.)mcdn\.bilivideo\.|mountaintoys\.cn/.test(host)) return 'p2p';
    if (/\.bilivideo\.(com|cn|net)(:\d+)?$/.test(host)) return 'mirror';
    return 'other';
  }

  var DOWNLOAD_RANK = { upos: 4, mirror: 3, edge: 2, p2p: 1, other: 0 };
  var PAGESAVE_RANK = { p2p: 4, edge: 3, mirror: 2, other: 1, upos: 0 };

  function orderUrls(urls, rank) {
    var list = (urls || []).slice();
    return list
      .map(function (u, i) { return { u: u, i: i, r: rank[kindOf(u)] || 0 }; })
      .sort(function (a, b) { return b.r - a.r || a.i - b.i; })
      .map(function (x) { return x.u; });
  }

  root.BILI_URLORDER = {
    hostOf: hostOf,
    kindOf: kindOf,
    forDownload: function (urls) { return orderUrls(urls, DOWNLOAD_RANK); },
    forPageSave: function (urls) { return orderUrls(urls, PAGESAVE_RANK); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
