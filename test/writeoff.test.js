import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTwoTabs, postApi, store } from './harness.js';

let baseUrl;
before(async () => {
  ({ baseUrl } = await createTwoTabs());
  await postApi(baseUrl, '/test/reset', {});
});

const post = async (path, body) => {
  const res = await postApi(baseUrl, path, body);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};
const get = (path) => fetch(baseUrl + '/api' + path, { keepalive: false }).then((r) => r.json().then((d) => ({ status: r.status, data: d })));

test('数据改版：同站随巡检升版，核销对准新部件；旧视图停滞被拦', async () => {
  // ST4 无种子，连升两版。
  await post('/inspections', { stationId: 'ST4', seq: 1, partId: 'TEMP', partVersion: 'TEMP-A1', grade: 'L2', idempotencyKey: 'w1' });
  await post('/inspections', { stationId: 'ST4', seq: 2, partId: 'TEMP', partVersion: 'TEMP-A2', grade: 'L2', idempotencyKey: 'w2' });
  const verify = (await get('/stations/ST4/verify')).data;
  assert.equal(verify.latestVersion, 'TEMP-A2');

  // 旧视图（A1）核销 → 409 STALE_VIEW
  const stale = await post('/writeoffs', { stationId: 'ST4', partId: 'TEMP', grade: 'L2', clientViewVersion: 'TEMP-A1' });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'STALE_VIEW');

  // 当前视图核销成功，落账版本即最新版 A2
  const ok = await post('/writeoffs', { stationId: 'ST4', partId: 'TEMP', grade: 'L2', clientViewVersion: 'TEMP-A2' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.partVersion, 'TEMP-A2');
});

test('撤许可当场拦下；隔壁许可有效且有库存照常核销', async () => {
  await post('/test/revoke-permit', { stationIds: ['ST2'] });
  const blocked = await post('/writeoffs', { stationId: 'ST2', partId: 'HUM', clientViewVersion: null });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'PERMIT_REVOKED');

  const neighbor = await post('/writeoffs', { stationId: 'ST3', partId: 'HUM', clientViewVersion: null });
  assert.equal(neighbor.status, 200);
  assert.equal(neighbor.data.status, 'SETTLED');
});

test('备件清零当场拦下（ST5 启机即零库存），库存随核销递减', async () => {
  const empty = await post('/writeoffs', { stationId: 'ST5', partId: 'TEMP', clientViewVersion: null });
  assert.equal(empty.status, 409);
  assert.equal(empty.data.code, 'OUT_OF_STOCK');

  const before = store.stock.ST6.TEMP;
  const bill = await post('/writeoffs', { stationId: 'ST6', partId: 'TEMP', clientViewVersion: null });
  assert.equal(bill.status, 200);
  assert.equal(store.stock.ST6.TEMP, before - 1);
});

test('老核销单按号回查永不走样；服务端无更新/删除接口可改单', async () => {
  const bill = await post('/writeoffs', { stationId: 'ST6', partId: 'WIND', clientViewVersion: null });
  const no = bill.data.billNo;
  const first = (await get(`/bills/${no}`)).data;
  // 再发生新巡检与核销，老单内容保持不变。
  await post('/inspections', { stationId: 'ST6', seq: 1, partId: 'WIND', partVersion: 'WIND-C2', grade: 'L1', idempotencyKey: 'w6' });
  await post('/writeoffs', { stationId: 'ST6', partId: 'WIND', clientViewVersion: 'WIND-C2' });
  const again = (await get(`/bills/${no}`)).data;
  assert.deepEqual(again, first);
  assert.equal(again.immutable, true);

  const missing = await get('/bills/XJ-999999');
  assert.equal(missing.status, 404);
});

test('断网演练：503 与离线等效，恢复后接口照常', async () => {
  await post('/test/offline', { stationIds: ['ST1'] });
  const blocked = await get('/stations/ST1/verify');
  assert.equal(blocked.status, 503);
  assert.equal(blocked.data.code, 'OFFLINE_DRILL');
  await post('/test/online', { stationIds: ['ST1'] });
  const restored = await get('/stations/ST1/verify');
  assert.equal(restored.status, 200);
});
