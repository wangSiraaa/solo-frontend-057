// 环境接缝：浏览器走真实 localStorage/BroadcastChannel/fetch；
// 双标签测试注入 shim（见 test/harness）。模块全部以工厂方式创建，便于一页一实例。
const PREFIX = 'wio:';

export function getEnv(override) {
  const t = globalThis.__WIO_TEST__ || {};
  const g = globalThis;
  const storage = override?.storage || t.storage || g.localStorage;
  return {
    storage,
    tabId: override?.tabId || t.tabId || `tab-${Math.random().toString(36).slice(2, 8)}`,
    now: () => Date.now(),
    setTimeout: (fn, ms) => {
      const handle = g.setTimeout(fn, ms);
      handle?.unref?.(); // Node 测试环境不阻塞进程退出；浏览器无 unref 则忽略
      return handle;
    },
    clearTimeout: (...a) => g.clearTimeout(...a),
    addEventListener: (type, fn) => (t.addEventListener ? t.addEventListener(type, fn) : g.addEventListener(type, fn)),
    removeEventListener: (type, fn) => (t.removeEventListener ? t.removeEventListener(type, fn) : g.removeEventListener(type, fn)),
    createChannel: (name) => (t.createChannel ? t.createChannel(name) : new g.BroadcastChannel(name)),
    uuid: () => (g.crypto?.randomUUID ? g.crypto.randomUUID() : `k-${Math.random().toString(36).slice(2)}-${Date.now()}`),
    fetch: (url, opts) => (t.fetch || g.fetch.bind(g))(url, opts),
    // 离线判定：浏览器 online 事件 + 手动强制离线开关（跨页共享，演练用）
    online: () => {
      if (storage.getItem(PREFIX + 'force-offline') === '1') return false;
      if (t.online) return t.online();
      return g.navigator ? g.navigator.onLine !== false : true;
    },
  };
}

export const KEYS = {
  mode: PREFIX + 'mode',
  outbox: PREFIX + 'outbox',
  acks: PREFIX + 'acks',
  leader: PREFIX + 'leader',
  seq: (sid) => PREFIX + 'seq:' + sid,
  state: (sid) => PREFIX + 'state:' + sid,
  legacy: PREFIX + 'legacy:drafts',
  forceOffline: PREFIX + 'force-offline',
};
