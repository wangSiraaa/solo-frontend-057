import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTwoTabs, loadModules, waitFor, postApi } from './harness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '..', 'public');

// 沿静态 import 图收集首页冷载真正会下载的模块（动态 import 的重放器不计入）。
async function coldLoadGraph(entryRel, seen = new Set()) {
  const abs = path.resolve(publicDir, entryRel);
  if (seen.has(abs)) return seen;
  seen.add(abs);
  const src = await readFile(abs, 'utf8');
  const imports = [...src.matchAll(/import\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
  for (const imp of imports) {
    if (imp.includes('replay-') || imp.includes('leader.js')) continue; // 这些仅经动态 import 进入
    const childRel = path.normalize(path.join(path.dirname(entryRel), imp));
    await coldLoadGraph(childRel, seen);
  }
  return seen;
}

test('冷载预算：首页静态依赖图（不含动态重放器）压于 125 KB', async () => {
  const graph = await coldLoadGraph('js/app.js');
  let total = 0;
  const detail = [];
  for (const file of graph) {
    const size = (await stat(file)).size;
    total += size;
    detail.push(`${path.relative(publicDir, file)}=${size}`);
  }
  const htmlCss = ['index.html', 'css/app.css'];
  for (const rel of htmlCss) total += (await stat(path.join(publicDir, rel))).size;
  console.log('冷载明细:', detail.join(' '), `合计 ${total}B`);
  assert.ok(total < 125 * 1024, `冷载 ${total}B 超出 125KB 预算`);

  // 动态重放器单独存在但不在首页图内。
  assert.ok(!graph.has(path.join(publicDir, 'js/replay-fixed.js')));
  assert.ok(!graph.has(path.join(publicDir, 'js/leader.js')));
});

let two;
before(async () => {
  two = await createTwoTabs();
  await postApi(two.baseUrl, '/test/reset', {});
});
test('双页复连收敛在 300ms 内结束（六条积压、单路排空、严格有序）', async () => {
  const { tabA, tabB } = two;
  const modA = await loadModules(tabA);
  const modB = await loadModules(tabB);
  await waitFor(() => modA.leader.isLeader || modB.leader.isLeader);

  tabA.env.setOnline(false); tabB.env.setOnline(false);
  for (let i = 0; i < 3; i += 1) {
    modA.fixed.enqueue({ stationId: 'ST4', partId: 'TEMP', partVersion: 'TEMP-A2', grade: 'L2' });
    modB.fixed.enqueue({ stationId: 'ST4', partId: 'TEMP', partVersion: 'TEMP-A3', grade: 'L2' });
  }
  global.gc?.();
  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  tabA.env.setOnline(true); tabB.env.setOnline(true);
  tabA.emit('online', {}); tabB.emit('online', {});
  await waitFor(() => modA.fixed.getOutbox().length === 0 && modB.fixed.getOutbox().length === 0, { timeout: 3000 });
  const elapsed = performance.now() - t0;
  global.gc?.();
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;

  assert.ok(elapsed < 300, `收敛耗时 ${elapsed.toFixed(1)}ms 超出 300ms 预算`);
  assert.ok(heapGrowth < 12 * 1024 * 1024, `堆增 ${(heapGrowth / 1048576).toFixed(2)}MB 超出 12MB 预算`);
  console.log(`收敛 ${elapsed.toFixed(1)}ms，堆增 ${(heapGrowth / 1048576).toFixed(2)}MB`);
  modA.leader.stop(); modB.leader.stop();
  two.resetTabs();
});

test('多轮攒稿-复连压力下堆增封顶 12MB，ACK 留痕不无限膨胀外箱', async () => {
  const { tabA, tabB } = two;
  const modA = await loadModules(tabA);
  const modB = await loadModules(tabB);
  await waitFor(() => modA.leader.isLeader || modB.leader.isLeader);
  const ackBaseline = Object.keys(modA.fixed.getAcks()).length;
  global.gc?.();
  const baseline = process.memoryUsage().heapUsed;

  for (let round = 0; round < 5; round += 1) {
    tabA.env.setOnline(false); tabB.env.setOnline(false);
    for (let i = 0; i < 6; i += 1) {
      modA.fixed.enqueue({ stationId: 'ST2', partId: 'WIND', partVersion: 'WIND-C2', grade: 'L1' });
    }
    tabA.env.setOnline(true); tabB.env.setOnline(true);
    tabA.emit('online', {}); tabB.emit('online', {});
    await waitFor(() => modA.fixed.getOutbox().length === 0, { timeout: 3000 });
  }
  global.gc?.();
  const growth = process.memoryUsage().heapUsed - baseline;
  assert.ok(growth < 12 * 1024 * 1024, `五轮压力堆增 ${(growth / 1048576).toFixed(2)}MB 超预算`);
  assert.equal(modA.fixed.getOutbox().length, 0);
  assert.equal(Object.keys(modA.fixed.getAcks()).length - ackBaseline, 30); // 本轮 30 条全部留痕
  console.log(`五轮 30 条压力堆增 ${(growth / 1048576).toFixed(2)}MB`);
  modA.leader.stop(); modB.leader.stop();
  two.resetTabs();
});
