// DSH auto-sync: 补齐前端缺失的 visibilitychange / 卡死自救
// 只读 DOM，不改 DSH、不碰代理服务端。
(() => {
  const STALL_RELOAD_MS = 900000;  // 前台盯着、正文 5 分钟不变 -> 重载一次
  const COOLDOWN_MS = 600000;      // 两次重载至少间隔 10 分钟，防死循环

  const RUNNING = '[class*="turnStatus"], [data-chat-running]:not([data-holding])';
  const FLOW = '[class*="flowItem"]';
  const EDITABLE = '[contenteditable="true"]';

  let lastSig = '';
  let lastChangeAt = Date.now();
  let lastReloadAt = 0;
  try { lastReloadAt = Number(sessionStorage.getItem('dsh-autosync-reload') || 0) || 0; } catch (_) {}

  const running = () => !!document.querySelector(RUNNING);

  const hasDraft = () => {
    const el = document.querySelector(EDITABLE);
    return !!(el && (el.textContent || '').trim());
  };

  // 轻量签名：消息条数 + 最后一条长度 + 尾 200 字符
  // 不读 body.innerText（innerText 会强制 reflow，几十个标签一起读会把刚降下来的 CPU 吃回去）
  const sig = () => {
    const items = document.querySelectorAll(FLOW);
    const n = items.length;
    const last = items[n - 1];
    const t = last ? last.textContent || '' : '';
    return `${n}|${t.length}|${t.slice(-200)}`;
  };

  const GLOBAL_RELOAD_KEY = 'dsh-autosync-global';
  // 跨端口(origin)共享：localStorage 按 origin 隔离，必须用扩展级 chrome.storage.local
  const allowGlobalReload = async (now) => {
    try {
      const got = await chrome.storage.local.get(GLOBAL_RELOAD_KEY);
      const last = Number(got[GLOBAL_RELOAD_KEY] || 0) || 0;
      if (now - last < 60000) return false;
      await chrome.storage.local.set({ [GLOBAL_RELOAD_KEY]: now });
      return true;
    } catch (_) {
      return true;
    }
  };
  const reloadOnce = async (why) => {
    const now = Date.now();
    if (now - lastReloadAt < COOLDOWN_MS) return;
    if (!(await allowGlobalReload(now))) {
      console.log('[dsh-autosync] global throttle, skip');
      return;
    }
    lastReloadAt = now;
    try {
      sessionStorage.setItem('dsh-autosync-reload', String(now));
      sessionStorage.setItem('dsh-autosync-y', String(window.scrollY));
    } catch (_) {}
    console.log('[dsh-autosync] reload:', why);
    location.reload();
  };

  // reload 后恢复滚动位置
  try {
    const y = Number(sessionStorage.getItem('dsh-autosync-y') || 0);
    if (y > 0) {
      sessionStorage.removeItem('dsh-autosync-y');
      setTimeout(() => window.scrollTo(0, y), 1500);
    }
  } catch (_) {}

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    lastSig = sig();
    lastChangeAt = Date.now();
  });

  setInterval(() => {
    if (document.hidden) return;
    if (!running()) { lastSig = sig(); lastChangeAt = Date.now(); return; }
    const s = sig();
    if (s !== lastSig) { lastSig = s; lastChangeAt = Date.now(); return; }
    if (Date.now() - lastChangeAt >= STALL_RELOAD_MS && !hasDraft()) {
      void reloadOnce('foreground stalled');
    }
  }, 15000);
})();
