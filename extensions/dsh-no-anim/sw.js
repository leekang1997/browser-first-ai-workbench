const CSS = `*,*::before,*::after{animation:none!important;transition:none!important}[class*="turnStatus"]{background-position:0 0!important;background-size:100% 100%!important}[data-shimmer]>span[aria-hidden="true"]{display:none!important}`;
const DSH_TAB_RE = /^http:\/\/127\.0\.0\.5:5[34]\d\d\//;
let discarding = false;

async function hasDraft(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        // 只看 DSH 输入框本身；不要把侧栏/设置里带值的 input 当成草稿。
        const els = document.querySelectorAll('[contenteditable="true"]');
        for (const el of els) {
          const value = (el.textContent || '').replace(/\u200b/g, '').trim();
          if (value) return true;
        }
        return false;
      },
    });
    return !!(result && result.result);
  } catch (e) {
    return true; // 读不到就不丢，优先保草稿
  }
}

async function discardIdle() {
  if (discarding) return 0;
  discarding = true;
  try {
    let n = 0;
    let dshCount = 0;
    let active = 0;
    let alreadyDiscarded = 0;
    let pinned = 0;
    let audible = 0;
    let loading = 0;
    let drafts = 0;
    const errors = [];
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (!t.id || !t.url || !DSH_TAB_RE.test(t.url)) continue;
      dshCount++;
      if (t.active) { active++; continue; }
      if (t.discarded) { alreadyDiscarded++; continue; }
      if (t.pinned) { pinned++; continue; }
      if (t.audible) { audible++; continue; }
      if (t.status === 'loading') { loading++; continue; }
      try {
        if (await hasDraft(t.id)) { drafts++; continue; }
        const current = await chrome.tabs.get(t.id);
        if (current.active || current.discarded) continue;
        await chrome.tabs.discard(t.id);
        n++;
      } catch (e) {
        if (errors.length < 5) errors.push(`${t.id}:${String(e)}`);
        console.warn('[dsh-no-anim] discard skip', t.id, String(e));
      }
    }
    const after = await chrome.tabs.query({});
    const liveInactive = after.filter(
      (t) => t.id && t.url && DSH_TAB_RE.test(t.url) && !t.active && !t.discarded,
    ).length;
    await chrome.storage.local.set({
      dshDiscardDiag: {
        at: Date.now(),
        dshCount,
        discarded: n,
        active,
        alreadyDiscarded,
        pinned,
        audible,
        loading,
        drafts,
        liveInactive,
        errors,
      },
    });
    if (n) console.log('[dsh-no-anim] discarded idle DSH tabs:', n);
    return n;
  } finally {
    discarding = false;
  }
}

async function injectAll() {
  let n = 0;
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (!t.id || !t.url || !DSH_TAB_RE.test(t.url)) continue;
    if (t.discarded) continue;
    try {
      await chrome.scripting.insertCSS({ target: { tabId: t.id, allFrames: true }, css: CSS });
      n++;
    } catch (e) { console.warn('skip', t.id, String(e)); }
  }
  console.log('[dsh-no-anim] injected into', n, 'tabs');
  return n;
}

let idleCheckTimer = 0;
const scheduleIdleCheck = (delay = 10000) => {
  if (idleCheckTimer) clearTimeout(idleCheckTimer);
  idleCheckTimer = setTimeout(() => {
    idleCheckTimer = 0;
    void discardIdle();
  }, delay);
};

chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.clearAll(); // 清掉 v1.5 每分钟扫描的旧 alarm
  void (async () => { await discardIdle(); await injectAll(); })();
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.alarms.clearAll();
  void (async () => { await discardIdle(); await injectAll(); })();
});
chrome.tabs.onActivated.addListener(() => scheduleIdleCheck());
chrome.windows.onFocusChanged.addListener(() => scheduleIdleCheck());
chrome.action.onClicked.addListener(() => {
  void (async () => { await injectAll(); await discardIdle(); })();
});

// v1.5 的 1 分钟扫描 alarm 一律清掉；v1.6 只靠切标签/失焦事件触发。
void chrome.alarms.clearAll();
