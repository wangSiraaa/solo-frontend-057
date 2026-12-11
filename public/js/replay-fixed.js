// 改进链路重放器：仅主标签运行，单路排空，从机制上掐断双标签重复发包。
// 草稿带幂等键 + 站级严格递增序号；服务端再做幂等/序号裁决作为脑裂兜底。
import { KEYS } from './env.js';
import { OfflineError } from './net.js';

const OUTBOX = KEYS.outbox;
const ACKS = KEYS.acks;
const RETRY_BASE = 120;

export function createReplayer(env, storage, bus, net, leader) {
  let draining = false;
  let drainPromise = null;
  const statusListeners = new Set();
  const netWatchers = [];

  const readOutbox = () => storage.get(OUTBOX, []);
  const writeOutbox = (rows) => storage.set(OUTBOX, rows);
  const readAcks = () => storage.get(ACKS, {});
  const writeAcks = (acks) => storage.set(ACKS, acks);

  const status = () => ({
    draining,
    pending: readOutbox().length,
    leader: leader.isLeader,
    online: env.online(),
    ackCount: Object.keys(readAcks()).length,
  });
  const emitStatus = () => statusListeners.forEach((fn) => fn(status()));

  // 本地序号：同台站严格接续；两页共享同一 KV，序号天然全局一致。
  function nextSeq(stationId) {
    const key = KEYS.seq(stationId);
    const cur = storage.get(key, 0) + 1;
    storage.set(key, cur);
    return cur;
  }

  function enqueue(entryInput) {
    const entry = {
      id: env.uuid(),
      idempotencyKey: env.uuid(),
      stationId: entryInput.stationId,
      seq: entryInput.seq ?? nextSeq(entryInput.stationId),
      partId: entryInput.partId,
      partVersion: entryInput.partVersion,
      grade: entryInput.grade || 'L3',
      createdAt: env.now(),
      attempts: 0,
      state: 'queued',
    };
    const rows = readOutbox();
    rows.push(entry);
    writeOutbox(rows);
    emitStatus();
    scheduleDrain();
    return entry;
  }

  function scheduleDrain(delay = 0) {
    if (drainPromise || !leader.isLeader) return Promise.resolve();
    drainPromise = new Promise((resolve) => {
      env.setTimeout(() => { drain().finally(() => { drainPromise = null; resolve(); }); }, delay);
    });
    return drainPromise;
  }

  async function drain() {
    if (draining || !leader.isLeader) return;
    draining = true; emitStatus();
    try {
      while (leader.isLeader && env.online()) {
        const rows = readOutbox();
        if (!rows.length) break;

        // 按 (台站, 序号) 严格排序：同站保序，跨站可按创建时间排。
        const next = [...rows].sort((a, b) =>
          a.stationId === b.stationId
            ? a.seq - b.seq || a.createdAt - b.createdAt
            : a.createdAt - b.createdAt)[0];

        next.attempts += 1;
        try {
          const result = await net.submitInspection({
            stationId: next.stationId, seq: next.seq,
            partId: next.partId, partVersion: next.partVersion,
            grade: next.grade, idempotencyKey: next.idempotencyKey,
          });
          // 成功（含幂等重放 replayed:true）：落 ACK 后出箱，二次复连零重发。
          const acks = readAcks();
          acks[next.idempotencyKey] = { ...result, ackedAt: env.now() };
          writeAcks(acks);
          writeOutbox(readOutbox().filter((r) => r.id !== next.id));
          bus.post('entry-acked', { id: next.id, stationId: next.stationId });
        } catch (err) {
          if (err instanceof OfflineError) break; // 又断了，等 online 事件
          if (err.status === 409 && (err.code === 'DUPLICATE_SEQ' || err.code === 'SEQ_GAP')) {
            // 脑裂兜底命中：服务端已按幂等键/序号裁决，本地认账出箱，绝不重发。
            const acks = readAcks();
            acks[next.idempotencyKey] = { conflict: err.code, ackedAt: env.now() };
            writeAcks(acks);
            writeOutbox(readOutbox().filter((r) => r.id !== next.id));
            bus.post('entry-acked', { id: next.id, conflict: err.code });
            continue;
          }
          // 其余错误退避重试，草稿不丢。
          const backoff = RETRY_BASE * Math.min(next.attempts, 4);
          await new Promise((r) => env.setTimeout(r, backoff));
        }
      }
    } finally {
      draining = false;
      emitStatus();
      bus.post('drain-finished', status());
    }
  }

  function start() {
    const goOnline = () => scheduleDrain();
    netWatchers.push(env.addEventListener('online', goOnline));
    bus.on('leader-elected', () => scheduleDrain());
    bus.on('storage-changed', ({ key }) => {
      if (key === OUTBOX && leader.isLeader) scheduleDrain();
    });
    leader.onChange((leading) => { if (leading) scheduleDrain(); });
    if (leader.isLeader) scheduleDrain();
    emitStatus();
  }

  return {
    start, enqueue, drain: scheduleDrain,
    status, onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
    getOutbox: readOutbox, getAcks: readAcks,
    lookupAck(idempotencyKey) { return readAcks()[idempotencyKey] || null; },
  };
}
