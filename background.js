/* ============================================================
 * B站视频下载器 · Service Worker
 * 负责：
 *   1. 用 declarativeNetRequest 给 CDN 请求补 Referer / Origin
 *      （B 站视频 CDN 会校验 Referer，缺了直接 403）
 *   2. 调 chrome.downloads 落盘，跟踪进度与错误
 *   3. 下载失败时把任务回报给页面，由页面走备用通道
 * ============================================================ */

const RULE_ID = 9001;

const CDN_DOMAINS = [
  'bilivideo.com',
  'bilivideo.cn',
  'bilivideo.net',
  'akamaized.net',
  'hdslb.com',
  'szbdyd.com',
  'biliapi.net',
  'mountaintoys.cn',
  'bilicdn.com'
];

const RESOURCE_TYPES = ['media', 'xmlhttprequest', 'other', 'object', 'main_frame', 'sub_frame'];

function originOf(url) {
  try { return new URL(url).origin; } catch (e) { return 'https://www.bilibili.com'; }
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return ''; }
}

async function installRefererRule(pageUrl, extraHosts) {
  const origin = originOf(pageUrl || 'https://www.bilibili.com/');
  const domains = CDN_DOMAINS.slice();
  (extraHosts || []).forEach((h) => {
    if (h && domains.indexOf(h) === -1) domains.push(h);
  });
  const rule = {
    id: RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'Referer', operation: 'set', value: origin + '/' },
        { header: 'Origin', operation: 'set', value: origin }
      ]
    },
    condition: {
      requestDomains: domains,
      resourceTypes: RESOURCE_TYPES
    }
  };
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [RULE_ID],
      addRules: [rule]
    });
    return true;
  } catch (e) {
    console.warn('[bili-dl] 安装 Referer 规则失败：', e);
    return false;
  }
}

chrome.runtime.onInstalled.addListener(() => { installRefererRule('https://www.bilibili.com/'); });
chrome.runtime.onStartup.addListener(() => { installRefererRule('https://www.bilibili.com/'); });
installRefererRule('https://www.bilibili.com/');

/* ---------- 下载任务跟踪 ---------- */
const jobs = new Map(); // downloadId -> { tabId, filename, kind }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sendToTab(tabId, payload) {
  if (!tabId) return;
  try {
    chrome.tabs.sendMessage(tabId, payload).catch(() => {});
  } catch (e) { /* tab 已关闭 */ }
}

function startOne(item, tabId) {
  return new Promise((resolve, reject) => {
    const urls = (item.urls && item.urls.length) ? item.urls.slice() : [item.url];
    chrome.downloads.download(
      {
        url: urls[0],
        filename: item.filename,
        conflictAction: 'uniquify',
        saveAs: false
      },
      (id) => {
        const err = chrome.runtime.lastError;
        if (err || id === undefined) {
          reject(new Error(err ? err.message : '下载未启动（可能被扩展策略拦截）'));
          return;
        }
        jobs.set(id, { tabId: tabId, filename: item.filename, kind: item.kind || '', urls: urls, idx: 0 });
        resolve(id);
      }
    );
  });
}

async function handleDownload(msg, sender) {
  const tabId = msg.tabId || (sender.tab && sender.tab.id) || null;
  const pageUrl = msg.pageUrl || (sender.tab && sender.tab.url) || 'https://www.bilibili.com/';
  const items = msg.items || [];

  // 把本次要下的 URL 主机也加进规则，避免新 CDN 域名漏网
  const extraHosts = items.map((it) => hostOf(it.url)).filter(Boolean);
  await installRefererRule(pageUrl, extraHosts);

  const ids = [];
  for (let i = 0; i < items.length; i++) {
    try {
      ids.push(await startOne(items[i], tabId));
    } catch (e) {
      sendToTab(tabId, {
        type: 'dl-event',
        status: 'error',
        filename: items[i].filename,
        kind: items[i].kind,
        error: String(e.message || e)
      });
    }
    if (i < items.length - 1) await sleep(300);
  }
  return { ok: true, ids };
}

chrome.downloads.onChanged.addListener((delta) => {
  const job = jobs.get(delta.id);
  if (!job) return;

  if (delta.state) {
    const cur = delta.state.current;
    if (cur === 'complete') {
      jobs.delete(delta.id);
      const saved = delta.filename && delta.filename.current
        ? String(delta.filename.current).split(/[\\/]/).pop()
        : job.filename;
      sendToTab(job.tabId, {
        type: 'dl-event',
        status: 'complete',
        id: delta.id,
        filename: saved,
        requested: job.filename,
        kind: job.kind
      });
    } else if (cur === 'interrupted') {
      const reason = (delta.error && delta.error.current) || 'INTERRUPTED';

      // 换下一条备用线路重试（B 站每个流通常有 2~3 个 CDN 备份地址）
      const nextIdx = (job.idx || 0) + 1;
      if (job.urls && nextIdx < job.urls.length) {
        chrome.downloads.download(
          {
            url: job.urls[nextIdx],
            filename: job.filename,
            conflictAction: 'uniquify',
            saveAs: false
          },
          (newId) => {
            const err = chrome.runtime.lastError;
            if (err || newId === undefined) {
              jobs.delete(delta.id);
              sendToTab(job.tabId, {
                type: 'dl-event',
                status: 'error',
                id: delta.id,
                filename: job.filename,
                kind: job.kind,
                error: reason
              });
              return;
            }
            jobs.set(newId, { tabId: job.tabId, filename: job.filename, kind: job.kind, urls: job.urls, idx: nextIdx });
            sendToTab(job.tabId, {
              type: 'dl-event',
              status: 'retry',
              id: newId,
              filename: job.filename,
              kind: job.kind,
              error: reason,
              attempt: nextIdx + 1,
              total: job.urls.length
            });
          }
        );
        jobs.delete(delta.id);
        return;
      }

      jobs.delete(delta.id);
      sendToTab(job.tabId, {
        type: 'dl-event',
        status: 'error',
        id: delta.id,
        filename: job.filename,
        kind: job.kind,
        error: reason
      });
    }
  }
});

chrome.downloads.onErased.addListener((id) => { jobs.delete(id); });

/* ---------- 消息入口 ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'dl') {
    handleDownload(msg, sender)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === 'set-referer') {
    installRefererRule(msg.pageUrl).then((ok) => sendResponse({ ok: ok === true }));
    return true;
  }

  if (msg.type === 'rule-status') {
    chrome.declarativeNetRequest.getSessionRules()
      .then((rules) => sendResponse({ ok: true, rules: rules }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  return;
});
