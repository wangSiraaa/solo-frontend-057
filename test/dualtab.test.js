import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTwoTabs, loadModules, waitFor, wait, store, postApi, closeTabs } from './harness.js';

let two;
before(async () => {
  two = await createTwoTabs();
  await postApi(two.baseUrl, '/test/reset', {});
});

test('旧链路：双页无协同重放产生双倍发包，且晚到旧序号倒盖最新版本', async () => {
  const { tabA, tabB } = two;
  const modA = await loadModules(tabA);
  const modB = await loadModules(tabB);

  // 两页同时离线，各自向共享裸 KV 录入三条，共六条（两页序号各算各的，出现重复）。
  tabA.env.setOnline(false); tabB.env.setOnline(false);
  for (let i = 0; i < 3; i += 1) {
    modA.legacy.enqueue({ stationId: 'ST2', seq: i + 1, partId: 'TEMP', partVersion: i === 2 ? 'TEMP-A3' : 'TEMP-A2', grade: 'L2' });
    modB.legacy.enqueue({ stationId: 'ST2', seq: i + 1, partId: 'TEMP', partVersion: i === 2 ? 'TEMP-A3' : 'TEMP-A2', grade: 'L2' });
  }
  assert.equal(modA.legacy.getDrafts().length, 6);

  // 同时复连，两页各自全量重推（reverseOrder 让 A3 先到、A2 晚到）。
  const before = store.counters.legacyRequests;
  tabA.env.setOnline(true); tabB.env.setOnline(true);
  const [r1, r2] = await Promise.all([modA.legacy.replayAll(), modB.legacy.replayAll()]);
  assert.equal(r1.sent + r2.sent, 12); // 6 条 × 2 页 = 12 个请求
  assert.equal(store.counters.legacyRequests - before, 12);
  assert.equal(store.inspections.ST2.rows.length, 12); // 后台吃进 12 笔
  assert.equal(store.inspections.ST2.latestVersion, 'TEMP-A2'); // 晚到旧件倒盖新件

  closeTabs(two, [modA, modB]);
  await postApi(two.baseUrl, '/test/reset', {});
});

test('改进链路：双页合计仅落单笔、零重复入账、严格有序、二次复连零重发', async () => {
  const { tabA, tabB, baseUrl } = two;
  const modA = await loadModules(tabA);
  const modB = await loadModules(tabB);
  await waitFor(() => modA.leader.isLeader || modB.leader.isLeader);
  assert.notEqual(modA.leader.isLeader, modB.leader.isLeader); // 同一时刻只有一个主

  // 断网，两页交错录入六条同站巡检，版本逐步升级。ST4 无种子数据，序号从 1 起。
  tabA.env.setOnline(false); tabB.env.setOnline(false);
  const versions = ['TEMP-A1', 'TEMP-A2', 'TEMP-A3'];
  for (let i = 0; i < 3; i += 1) {
    modA.fixed.enqueue({ stationId: 'ST4', partId: 'TEMP', partVersion: versions[i], grade: 'L2' });
    modB.fixed.enqueue({ stationId: 'ST4', partId: 'TEMP', partVersion: versions[i], grade: 'L2' });
  }
  const outbox = JSON.parse(tabA.storage.getItem('wio:outbox'));
  assert.equal(outbox.length, 6);
  const seqs = outbox.map((r) => r.seq);
  assert.deepEqual([...seqs].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]); // 双页共享计数器，全局唯一接续
  assert.equal(new Set(seqs).size, 6);

  // 复连：主标签单路排空。
  const reqBefore = store.counters.fixedRequests;
  tabA.env.setOnline(true); tabB.env.setOnline(true);
  tabA.emit('online', {}); tabB.emit('online', {});
  await waitFor(() => modA.fixed.getOutbox().length === 0 && modB.fixed.getOutbox().length === 0, { timeout: 3000 });

  const rows = store.inspections.ST4.rows;
  assert.equal(rows.length, 6); // 无重复入账
  assert.equal(store.inspections.ST4.lastSeq, 6);
  assert.equal(store.inspections.ST4.latestVersion, 'TEMP-A3'); // 终态部件版本对上末序号
  assert.deepEqual(rows.map((r) => r.seq), [1, 2, 3, 4, 5, 6]); // 严格按序
  assert.equal(store.counters.fixedRequests - reqBefore, 6); // 每键恰好一个请求，无双倍发包
  assert.equal(new Set(rows.map((r) => r.idempotencyKey)).size, 6);

  // 二次复连零重发：箱子已空，ACK 留痕。
  const reqAgain = store.counters.fixedRequests;
  tabA.env.setOnline(false); tabB.env.setOnline(false);
  tabA.env.setOnline(true); tabB.env.setOnline(true);
  tabA.emit('online', {}); tabB.emit('online', {});
  await wait(300);
  assert.equal(store.counters.fixedRequests, reqAgain);
  assert.equal(Object.keys(modA.fixed.getAcks()).length, 6);

  // 服务端兜底：拿已落账序号直接重打必被 409。
  const res = await postApi(baseUrl, '/inspections',
    { stationId: 'ST4', seq: 5, partId: 'TEMP', partVersion: 'TEMP-A1', grade: 'L2', idempotencyKey: 'fresh-key' });
  assert.equal(res.status, 409);

  closeTabs(two, [modA, modB]);
});

test('改进链路：主标签硬杀后租约交接，备页接管继续收敛', async () => {
  const { tabA, tabB } = two;
  const modA = await loadModules(tabA);
  const modB = await loadModules(tabB);
  await waitFor(() => modA.leader.isLeader || modB.leader.isLeader);
  const leaderName = modA.leader.isLeader ? 'A' : 'B';
  const main = leaderName === 'A' ? modA : modB;
  const backup = leaderName === 'A' ? modB : modA;

  tabA.env.setOnline(false); tabB.env.setOnline(false);
  for (let i = 0; i < 3; i += 1) backup.fixed.enqueue({ stationId: 'ST3', partId: 'HUM', partVersion: 'HUM-B2', grade: 'L1' });

  // 主标签在断网期间被硬杀（来不及 beforeunload 让位），租约靠 TTL 过期。
  main.leader.kill();

  const t0 = Date.now();
  tabA.env.setOnline(true); tabB.env.setOnline(true);
  tabA.emit('online', {}); tabB.emit('online', {});
  await waitFor(() => backup.fixed.getOutbox().length === 0, { timeout: 3000 });
  const elapsed = Date.now() - t0;
  assert.ok(backup.leader.isLeader, '备页应接管为主');
  assert.equal(store.inspections.ST3.rows.length, 3);
  assert.ok(elapsed < 1500, `租约交接应收敛在 1.5s 内，实测 ${elapsed}ms`);

  closeTabs(two, [modA, modB]);
});
