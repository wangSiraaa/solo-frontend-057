// 选主：带 TTL 的租约 + 心跳；主标签关闭/崩溃时由备页在一个租约周期内接管。
// beforeunload 主动让位，把收敛延迟压到远低于 300ms 预算。
export function createLeader(env, storage, bus, { ttl = 240, heartbeat = 70 } = {}) {
  let isLeader = false;
  let timer = null;
  const listeners = new Set();
  const LEADER_KEY = 'wio:leader';

  const notify = () => listeners.forEach((fn) => fn(isLeader));

  function tryClaim() {
    if (storage.acquireLease(LEADER_KEY, env.tabId, ttl)) {
      if (!isLeader) {
        isLeader = true;
        bus.post('leader-elected', { tabId: env.tabId });
        notify();
      }
    } else if (isLeader) {
      // 理论上不会发生；发生即让位，等待下轮重抢。
      isLeader = false;
      notify();
    }
  }

  const start = () => {
    tryClaim();
    timer = env.setTimeout(function tick() {
      if (isLeader) storage.acquireLease(LEADER_KEY, env.tabId, ttl); // 续租
      else tryClaim();
      timer = env.setTimeout(tick, heartbeat);
    }, heartbeat);

    const onUnload = () => {
      const cur = storage.get(LEADER_KEY, null);
      if (cur?.tabId === env.tabId) storage.remove(LEADER_KEY);
      bus.post('leader-released', { tabId: env.tabId });
    };
    env.addEventListener('beforeunload', onUnload);
    env.addEventListener('pagehide', onUnload);
  };

  const stop = () => {
    if (timer) env.clearTimeout(timer);
    const cur = storage.get(LEADER_KEY, null);
    if (cur?.tabId === env.tabId) storage.remove(LEADER_KEY);
    isLeader = false;
    notify();
  };

  // 模拟标签被系统硬杀：心跳停止但来不及释放租约，备页只能等 TTL 过期接管。
  const kill = () => {
    if (timer) env.clearTimeout(timer);
    timer = null;
    isLeader = false;
    notify();
  };

  bus.on('leader-released', () => { if (!isLeader) tryClaim(); });

  return {
    start, stop, kill,
    get isLeader() { return isLeader; },
    current() { return storage.get(LEADER_KEY, null); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
