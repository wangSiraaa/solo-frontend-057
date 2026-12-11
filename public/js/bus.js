// 跨页消息总线：BroadcastChannel 为主，storage 事件兜底（同对象事件天然跨页）。
// 同页内部订阅走 emitLocal，避免 BroadcastChannel 不回环自身带来的分叉。
export function createBus(env) {
  const localListeners = new Map();
  const channel = env.createChannel('wio-bus');
  const onMessage = (evt) => {
    const { type, payload } = evt.data || {};
    (localListeners.get(type) || []).forEach((fn) => fn(payload, { remote: true }));
  };
  channel.addEventListener?.('message', onMessage);
  channel.onmessage = onMessage; // shim/老接口兼容

  // storage 兜底：另一页若在不支持 BC 的环境，也能收到键变更。
  env.addEventListener('storage', (e) => {
    if (e.key && e.key.startsWith('wio:')) {
      (localListeners.get('storage-changed') || []).forEach((fn) => fn({ key: e.key }, { remote: true }));
    }
  });

  return {
    post(type, payload) { channel.postMessage({ type, payload, from: env.tabId }); },
    on(type, fn) {
      if (!localListeners.has(type)) localListeners.set(type, new Set());
      localListeners.get(type).add(fn);
      return () => localListeners.get(type)?.delete(fn);
    },
    emitLocal(type, payload) {
      (localListeners.get(type) || []).forEach((fn) => fn(payload, { remote: false }));
    },
  };
}
