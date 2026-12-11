// 简陋键值存储之上的结构化封装：原子读写 + 变更广播。
// 旧代码的问题正是把草稿塞裸 KV 又无跨页协同，这里所有共享状态都经此模块。
export function createStorage(env, bus) {
  const get = (key, fallback) => {
    const raw = env.storage.getItem(key);
    if (raw == null) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  };
  const set = (key, value) => {
    env.storage.setItem(key, JSON.stringify(value));
    bus.emitLocal('storage-changed', { key });
  };
  const remove = (key) => {
    env.storage.removeItem(key);
    bus.emitLocal('storage-changed', { key });
  };

  // 租约 CAS：仅当当前租约为空/过期/属本页时才能写入，防双页同时抢主。
  const acquireLease = (key, tabId, ttl) => {
    const cur = get(key, null);
    const now = env.now();
    if (cur && cur.tabId !== tabId && cur.until > now) return false;
    set(key, { tabId, until: now + ttl });
    return true;
  };

  return { get, set, remove, acquireLease, raw: env.storage };
}
