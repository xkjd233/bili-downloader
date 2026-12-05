/* B站视频下载器 · 选项页脚本 */

const PREF_DEFAULT = { maxQn: 0, autoFallback: true, autoOpen: false };

const el = {
  open: document.getElementById('open'),
  tip: document.getElementById('tip'),
  maxQn: document.getElementById('maxQn'),
  autoFallback: document.getElementById('autoFallback'),
  autoOpen: document.getElementById('autoOpen'),
  status: document.getElementById('status')
};

function setStatus(text, warn) {
  el.status.textContent = text || '';
  el.status.style.color = warn ? '#ffb35c' : '#fb7299';
}

chrome.storage.sync.get(PREF_DEFAULT, (v) => {
  const prefs = Object.assign({}, PREF_DEFAULT, v || {});
  el.maxQn.value = String(prefs.maxQn);
  el.autoFallback.checked = prefs.autoFallback !== false;
  el.autoOpen.checked = prefs.autoOpen === true;
});

function save() {
  const prefs = {
    maxQn: parseInt(el.maxQn.value, 10) || 0,
    autoFallback: el.autoFallback.checked,
    autoOpen: el.autoOpen.checked
  };
  chrome.storage.sync.set(prefs, () => setStatus('设置已保存'));
}

el.maxQn.addEventListener('change', save);
el.autoFallback.addEventListener('change', save);
el.autoOpen.addEventListener('change', save);

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs[0] ? tabs[0] : null;
}

async function refreshTip() {
  const tab = await getActiveTab();
  const url = (tab && tab.url) || '';
  const ok = /^https?:\/\/(www\.)?bilibili\.com\/(video|bangumi\/play|list|medialist\/play|cheese\/play)\//.test(url);
  el.open.disabled = !ok;
  if (ok) {
    el.tip.className = 'tip';
    el.tip.textContent = '当前页面可解析。点上面的按钮，或直接用页面右下角的悬浮按钮。';
  } else {
    el.tip.className = 'tip warn';
    el.tip.textContent = '当前标签不是 B 站视频页。先打开 bilibili.com 的某个视频，再点这个扩展。';
  }
}

el.open.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab || !tab.id) return;
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'open-panel' });
    if (!res || !res.ok) {
      setStatus('面板没有响应，刷新页面后再试', true);
      return;
    }
    window.close();
  } catch (e) {
    setStatus('未注入内容脚本，刷新页面后再试', true);
  }
});

refreshTip();
