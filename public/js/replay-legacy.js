// 旧链路（事故复现）：草稿塞裸 KV，无选主无锁；恢复联网后每个标签各自把整箱重推一遍，
// 不附幂等键，且按“创建倒序”模拟晚到旧序号——服务端旧接口照单全收并倒盖最新版本。
import { KEYS } from './env.js';
import { OfflineError } from './net.js';

export function createLegacyReplayer(env, storage, bus, net) {
  const readDrafts = () => storage.get(KEYS.legacy, []);
  const writeDrafts = (rows) => storage.set(KEYS.legacy, rows);
  let replayCount = 0;
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn({ drafts: readDrafts().length, replayCount }));

  function enqueue(entryInput) {
    const rows = readDrafts();
    rows.push({
      id: env.uuid(),
      stationId: entryInput.stationId,
      seq: entryInput.seq, // 旧代码序号只在录入时自算，两页各算各的
      partId: entryInput.partId,
      partVersion: entryInput.partVersion,
      grade: entryInput.grade || 'L3',
      createdAt: env.now(),
      origin: env.tabId,
    });
    writeDrafts(rows);
    emit();
  }

  async function replayAll({ reverseOrder = true } = {}) {
    if (!env.online()) return { sent: 0, reason: 'offline' };
    // 事故点：不清空、不占位、无锁，两页同时进入都会读到同一整箱。
    const rows = readDrafts();
    const ordered = reverseOrder ? [...rows].sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq) : rows;
    let sent = 0;
    for (const row of ordered) {
      try {
        await net.legacySubmit({
          stationId: row.stationId, seq: row.seq,
          partId: row.partId, partVersion: row.partVersion, grade: row.grade,
        });
        sent += 1; replayCount += 1;
      } catch (err) {
        if (err instanceof OfflineError) break;
      }
    }
    // 旧代码各自删自己“以为”发完的箱子，删除本身也是竞态。
    writeDrafts([]);
    emit();
    bus.post('legacy-replayed', { sent, tabId: env.tabId });
    return { sent };
  }

  function start() {
    // 旧链路故意不做在线自动重放：事故演练由监控页/测试显式触发，两页同时点下即复现双倍发包。
    bus.on('legacy-go', () => replayAll());
  }

  return {
    start, enqueue, replayAll,
    getDrafts: readDrafts, getReplayCount: () => replayCount,
    onUpdate(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
