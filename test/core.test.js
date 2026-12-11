import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore, applyInspection, legacyApply, writeOff, getBill, verifyStation, DomainError,
} from '../server/core.js';

const base = (over = {}) => ({
  stationId: 'ST1', seq: 3, partId: 'TEMP', partVersion: 'TEMP-A2', grade: 'L2',
  idempotencyKey: 'k-1', ...over,
});

test('幂等键：同键重放返回同一结果且只落一笔', () => {
  const store = createStore();
  const first = applyInspection(store, base());
  const second = applyInspection(store, base());
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(store.inspections.ST1.rows.length, 3); // 种子 2 条 + 1 条
  assert.equal(store.inspections.ST1.lastSeq, 3);
});

test('序号裁决：重复序号与乱序一律 409', () => {
  const store = createStore();
  applyInspection(store, base({ seq: 3, idempotencyKey: 'a' }));
  assert.throws(() => applyInspection(store, base({ seq: 3, idempotencyKey: 'b' })), DomainError);
  assert.throws(() => applyInspection(store, base({ seq: 9, idempotencyKey: 'c' })), DomainError);
  // 被拒的新键没有产生任何落账
  assert.equal(store.inspections.ST1.rows.length, 3);
});

test('严格按序收敛：终态版本等于末序号对应版本', () => {
  const store = createStore();
  applyInspection(store, base({ seq: 3, partVersion: 'TEMP-A2', idempotencyKey: 'a' }));
  applyInspection(store, base({ seq: 4, partVersion: 'TEMP-A3', idempotencyKey: 'b' }));
  assert.equal(store.inspections.ST1.latestVersion, 'TEMP-A3');
  assert.equal(store.inspections.ST1.lastSeq, 4);
});

test('旧链路事故：无幂等双倍吃单，晚到旧序号倒盖新版本', () => {
  const store = createStore();
  const r1 = legacyApply(store, base({ seq: 3, partVersion: 'TEMP-A3' }));
  const r2 = legacyApply(store, base({ seq: 3, partVersion: 'TEMP-A1' })); // 同内容重推
  assert.equal(r1.duplicate, true);
  assert.equal(r2.duplicate, true);
  assert.equal(store.inspections.ST1.rows.length, 4); // 重复请求照单全收
  assert.equal(store.inspections.ST1.latestVersion, 'TEMP-A1'); // 老型号倒盖
});

test('核销：许可、库存、旧视图停滞三类拦截 + 邻站照常', () => {
  const store = createStore();
  applyInspection(store, base({ seq: 3, partVersion: 'TEMP-A2', idempotencyKey: 'a' }));

  // 1) 旧视图停滞：客户端拿着改版前的 A1 来核销
  assert.throws(
    () => writeOff(store, { stationId: 'ST1', partId: 'TEMP', grade: 'L2', clientViewVersion: 'TEMP-A1' }),
    (e) => e.code === 'STALE_VIEW',
  );

  // 2) 正常核销成功并扣库存
  const before = store.stock.ST1.TEMP;
  const bill = writeOff(store, { stationId: 'ST1', partId: 'TEMP', grade: 'L2', clientViewVersion: 'TEMP-A2' });
  assert.equal(store.stock.ST1.TEMP, before - 1);
  assert.equal(bill.immutable, true);

  // 3) 撤许可当场拦下
  store.permits.ST2 = false;
  assert.throws(
    () => writeOff(store, { stationId: 'ST2', partId: 'HUM', clientViewVersion: null }),
    (e) => e.code === 'PERMIT_REVOKED',
  );

  // 4) 隔壁许可有效又有库存，照常核销
  const okNeighbor = writeOff(store, { stationId: 'ST3', partId: 'HUM', clientViewVersion: null });
  assert.equal(okNeighbor.status, 'SETTLED');

  // 5) 缺备件（ST5 启机即清零）拦下
  assert.throws(
    () => writeOff(store, { stationId: 'ST5', partId: 'TEMP', clientViewVersion: null }),
    (e) => e.code === 'OUT_OF_STOCK',
  );
});

test('同站随巡检升版后，新核销自动对准新版本', () => {
  const store = createStore();
  applyInspection(store, base({ seq: 3, partVersion: 'TEMP-A2', idempotencyKey: 'a' }));
  applyInspection(store, base({ seq: 4, partVersion: 'TEMP-A3', idempotencyKey: 'b' }));
  const v = verifyStation(store, 'ST1');
  assert.equal(v.latestVersion, 'TEMP-A3');
  const bill = writeOff(store, { stationId: 'ST1', partId: 'TEMP', clientViewVersion: v.latestVersion });
  assert.equal(bill.partVersion, 'TEMP-A3');
});

test('老单按号回查：返回快照副本，后续改动不影响老单', () => {
  const store = createStore();
  const seeded = [...store.bills.keys()][0];
  const snap1 = getBill(store, seeded);
  snap1.partVersion = 'HACKED'; // 篡改副本
  const snap2 = getBill(store, seeded);
  assert.notEqual(snap2.partVersion, 'HACKED');
  assert.equal(snap2.immutable, true);
  assert.throws(() => getBill(store, 'XJ-NOPE'), (e) => e.code === 'BILL_NOT_FOUND');
});
