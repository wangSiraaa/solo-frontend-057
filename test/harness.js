// 双标签测试台：在 Node 里造出两个同源页面的环境接缝，接到真实 HTTP 服务上。
// 每个 tab 有独立事件监听注册表与模块实例，共享同一个 localStorage 与 BroadcastChannel 总线。
// reset() 对应“关闭旧标签、开新标签”：旧实例的监听与信道全部失效。
import { server, store } from '../server/server.js';

let listening;
export async function startServer() {
  if (!listening) {
    await new Promise((resolve) => { server.listen(0, resolve); });
    listening = `http://127.0.0.1:${server.address().port}`;
  }
  return listening;
}
export { store };

class FakeStorage {
  constructor(kv) { this.kv = kv; }
  getItem(k) { return Object.prototype.hasOwnProperty.call(this.kv, k) ? this.kv[k] : null; }
  setItem(k, v) { this.kv[k] = String(v); }
  removeItem(k) { delete this.kv[k]; }
  clear() { for (const k of Object.keys(this.kv)) delete this.kv[k]; }
}

class FakeChannel {
  constructor(registry, name) { this.registry = registry; this.name = name; this._msg = []; this._onmessage = null; }
  set onmessage(fn) { this._onmessage = fn; }
  get onmessage() { return this._onmessage; }
  addEventListener(type, fn) { if (type === 'message') this._msg.push(fn); }
  postMessage(data) {
    for (const ch of this.registry[this.name] || []) {
      if (ch === this) continue; // BroadcastChannel 不回环自身
      ch._msg.forEach((fn) => fn({ data }));
      if (ch._onmessage) ch._onmessage({ data });
    }
  }
}

export function createTabHarness(baseUrl, shared, tabId) {
  const ownListeners = {}; // 本标签私有：旧标签 reset 后其监听立即失效
  const storage = new FakeStorage(shared.kv);
  const onlineState = { value: true };

  const env = {
    tabId,
    storage,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    now: () => Date.now(),
    online: () => onlineState.value,
    setOnline(v) { onlineState.value = v; },
    addEventListener(type, fn) { (ownListeners[type] ||= new Set()).add(fn); },
    removeEventListener(type, fn) { ownListeners[type]?.delete(fn); },
    createChannel(name) {
      (shared.channels[name] ||= new Set());
      const ch = new FakeChannel(shared.channels, name);
      shared.channels[name].add(ch);
      return ch;
    },
    async fetch(url, opts) {
      const full = url.startsWith('http') ? url : baseUrl + url;
      return fetch(full, { keepalive: false, ...opts });
    },
    uuid: () => `k-${shared.uuidSeq++}`,
  };

  return {
    env, storage, ownListeners,
    emit(type, payload) { (ownListeners[type] || new Set()).forEach((fn) => fn(payload)); },
    // storage 事件天然跨页：写共享 KV 后通知“其他”页的本类监听
    notifyStorage(remoteTab, key) {
      (remoteTab.ownListeners.storage || new Set()).forEach((fn) => fn({ key }));
    },
  };
}

// 组装两个标签 + 让 storage 写操作自动跨页派发。
export async function createTwoTabs() {
  const baseUrl = await startServer();
  const shared = { kv: {}, channels: {}, uuidSeq: 1 };
  const tabA = createTabHarness(baseUrl, shared, 'tab-A');
  const tabB = createTabHarness(baseUrl, shared, 'tab-B');

  const wrap = (tab, remote, method) => (k, ...rest) => {
    FakeStorage.prototype[method].call(tab.storage, k, ...rest);
    remote.notifyStorage(remote, k);
  };
  tabA.storage.setItem = wrap(tabA, tabB, 'setItem');
  tabB.storage.setItem = wrap(tabB, tabA, 'setItem');
  tabA.storage.removeItem = wrap(tabA, tabB, 'removeItem');
  tabB.storage.removeItem = wrap(tabB, tabA, 'removeItem');

  return {
    baseUrl, shared, tabA, tabB,
    // 关闭并重开两个标签：清 KV、清信道、清各页监听。
    resetTabs() {
      shared.kv = {};
      for (const name of Object.keys(shared.channels)) shared.channels[name].clear();
      for (const tab of [tabA, tabB]) {
        for (const t of Object.keys(tab.ownListeners)) tab.ownListeners[t].clear();
        tab.env.setOnline(true);
      }
    },
  };
}

// 客户端模块均为无状态工厂，状态全在工厂返回的对象中；
// 顺序切换全局测试接缝即可为两个标签各建一套独立实例（等同真实多页）。
export async function loadModules(tab) {
  globalThis.__WIO_TEST__ = tab.env;
  const [envMod, storageMod, busMod, netMod, leaderMod, fixedMod, legacyMod] = await Promise.all([
    import('../public/js/env.js'),
    import('../public/js/storage.js'),
    import('../public/js/bus.js'),
    import('../public/js/net.js'),
    import('../public/js/leader.js'),
    import('../public/js/replay-fixed.js'),
    import('../public/js/replay-legacy.js'),
  ]);
  const env = envMod.getEnv();
  const bus = busMod.createBus(env);
  const storage = storageMod.createStorage(env, bus);
  const net = netMod.createNet(env);
  const leader = leaderMod.createLeader(env, storage, bus);
  const fixed = fixedMod.createReplayer(env, storage, bus, net, leader);
  const legacy = legacyMod.createLegacyReplayer(env, storage, bus, net);
  leader.start(); fixed.start(); legacy.start();
  return { env, bus, storage, net, leader, fixed, legacy };
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 关闭一组标签实例：停掉选主心跳定时器，再重置环境（等同真实关页；重放器均为一次性定时器，无需处理）。
export function closeTabs(two, mods) {
  for (const m of mods) m.leader.stop();
  two.resetTabs();
}

// 测试专用请求：关闭 keep-alive，避免 undici 长连接挂住进程。
export const api = (baseUrl, path, opts = {}) =>
  fetch(baseUrl + '/api' + path, { keepalive: false, ...opts });
export const postApi = (baseUrl, path, body) =>
  api(baseUrl, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
export const waitFor = async (predicate, { timeout = 2000, interval = 10 } = {}) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(interval);
  }
  throw new Error(`waitFor 超时（${timeout}ms）`);
};
