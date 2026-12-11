// 领域核心：台站/备件/许可/巡检核销的纯逻辑，零依赖，可同时被 HTTP 服务与单测复用。
// 启机自造演练数据，不落任何离线库；全部状态驻留内存。

export const PART_CATALOG = {
  TEMP: { id: 'TEMP', name: '温度传感器', versions: ['TEMP-A1', 'TEMP-A2', 'TEMP-A3'] },
  HUM: { id: 'HUM', name: '湿度传感器', versions: ['HUM-B1', 'HUM-B2'] },
  WIND: { id: 'WIND', name: '风速传感器', versions: ['WIND-C1', 'WIND-C2'] },
  PRESS: { id: 'PRESS', name: '气压传感器', versions: ['PRESS-D1', 'PRESS-D2'] },
};

// 确定性伪随机，保证演练数据每次启机一致、测试可复现。
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createStore() {
  const rnd = mulberry32(20261210);
  const stations = [];
  const stock = {};       // stationId -> partId -> qty
  const permits = {};     // stationId -> bool
  const inspections = {}; // stationId -> { lastSeq, latestVersion, rows: [] }
  const bills = new Map();       // billNo -> 核销单
  const idemIndex = new Map();   // idempotencyKey -> 受理结果
  const seqIndex = new Map();    // stationId|seq -> idempotencyKey（重复序号拦截）
  const counters = { fixedRequests: 0, legacyRequests: 0, writeOffs: 0 };
  let billCounter = 1000;

  const names = ['峡谷一号站', '峡谷二号站', '垭口三号站', '冰舌四号站', '河源五号站', '雪线六号站'];
  names.forEach((name, i) => {
    const id = `ST${i + 1}`;
    const parts = Object.keys(PART_CATALOG);
    stock[id] = {};
    parts.forEach((p) => { stock[id][p] = 2 + Math.floor(rnd() * 7); });
    permits[id] = true;
    stations.push({ id, name, altitude: 3200 + i * 180 + Math.floor(rnd() * 60), region: '横断峡谷' });
    inspections[id] = { lastSeq: 0, latestVersion: null, rows: [] };
  });

  // 演练特例：ST5 备件清零（缺备件当场拦下），ST6 许可待撤测试用（初始仍有效）。
  Object.keys(stock.ST5).forEach((p) => { stock.ST5[p] = 0; });

  // 预置两笔历史巡检与核销单，验证“老单按号回查永不走样”。
  seedHistory(inspections, bills, stock, () => `XJ-${++billCounter}`);

  return {
    stations, stock, permits, inspections, bills, idemIndex, seqIndex, counters,
    nextBillNo: () => `XJ-${++billCounter}`,
    reset() {
      const fresh = createStore();
      for (const k of Object.keys(this)) {
        if (k === 'reset' || k === 'nextBillNo') continue;
        delete this[k];
      }
      Object.assign(this, fresh);
    },
  };
}

function seedHistory(inspections, bills, stock, billNo) {
  const push = (stationId, seq, partId, version, grade) => {
    const row = { stationId, seq, partId, partVersion: version, grade, at: new Date(2026, 11, 9, 8, seq).toISOString() };
    inspections[stationId].lastSeq = seq;
    inspections[stationId].latestVersion = version;
    inspections[stationId].rows.push(row);
    const no = billNo();
    bills.set(no, {
      billNo: no, stationId, seq, partId, partVersion: version, grade,
      qty: 1, status: 'SETTLED', at: row.at, immutable: true,
    });
  };
  push('ST1', 1, 'TEMP', 'TEMP-A1', 'L2');
  push('ST1', 2, 'WIND', 'WIND-C1', 'L1');
}

export class DomainError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status; this.code = code;
  }
}

function assertStation(store, stationId) {
  if (!store.stations.some((s) => s.id === stationId)) {
    throw new DomainError(404, 'STATION_NOT_FOUND', `台站 ${stationId} 不存在`);
  }
}

/**
 * 改进链路：幂等键 + 版本序号服务端裁决。
 * 同一幂等键永远返回同一结果（含首次失败）；重复序号拒绝；序号必须严格接续。
 */
export function applyInspection(store, payload) {
  const { stationId, seq, partId, partVersion, grade, idempotencyKey } = payload;
  if (!idempotencyKey) throw new DomainError(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少幂等键');
  store.counters.fixedRequests += 1;
  assertStation(store, stationId);
  if (!PART_CATALOG[partId]) throw new DomainError(400, 'UNKNOWN_PART', `未知部件 ${partId}`);
  if (!PART_CATALOG[partId].versions.includes(partVersion)) {
    throw new DomainError(400, 'UNKNOWN_VERSION', `未知部件版本 ${partVersion}`);
  }

  const cached = store.idemIndex.get(idempotencyKey);
  if (cached) return { ...cached, replayed: true };

  const st = store.inspections[stationId];
  const seqKey = `${stationId}|${seq}`;
  if (store.seqIndex.has(seqKey)) {
    throw new DomainError(409, 'DUPLICATE_SEQ', `台站 ${stationId} 序号 ${seq} 已落账，拒绝重复`);
  }
  if (seq !== st.lastSeq + 1) {
    throw new DomainError(409, 'SEQ_GAP', `序号乱序：期望 ${st.lastSeq + 1}，收到 ${seq}`);
  }

  const row = {
    stationId, seq, partId, partVersion, grade: grade || 'L3',
    at: new Date().toISOString(), idempotencyKey,
  };
  st.lastSeq = seq;
  st.latestVersion = partVersion; // 严格按序收敛，末序号决定终态版本
  st.rows.push(row);
  store.seqIndex.set(seqKey, idempotencyKey);

  const result = { accepted: true, stationId, seq, partVersion: row.partVersion, lastSeq: seq, at: row.at };
  store.idemIndex.set(idempotencyKey, result);
  return { ...result, replayed: false };
}

/**
 * 旧链路：无幂等、无序号裁决，来一笔吃一笔，旧序号可倒盖最新版本。
 * 仅用于复现双标签无协同重放的事故现场。
 */
export function legacyApply(store, payload) {
  const { stationId, seq, partId, partVersion, grade } = payload;
  store.counters.legacyRequests += 1;
  assertStation(store, stationId);
  const st = store.inspections[stationId];
  const row = { stationId, seq, partId, partVersion, grade: grade || 'L3', at: new Date().toISOString(), legacy: true };
  st.rows.push(row);
  st.lastSeq = Math.max(st.lastSeq, seq);
  st.latestVersion = row.partVersion; // 事故点：晚到旧序号把新版本倒盖回老型号
  return { accepted: true, legacy: true, duplicate: true, stationId, seq, partVersion, lastSeq: st.lastSeq };
}

/**
 * 备件核销：另核台站准入许可与备件库存。
 * 许可撤销 / 库存清零当场拦下；邻站有效且有库存照常核销。
 */
export function writeOff(store, payload) {
  const { stationId, partId, grade, clientViewVersion } = payload;
  assertStation(store, stationId);
  if (!PART_CATALOG[partId]) throw new DomainError(400, 'UNKNOWN_PART', `未知部件 ${partId}`);

  // 旧视图停滞防护：客户端带着录入时看到的版本来，服务端比对当前最新版。
  const st = store.inspections[stationId];
  if (clientViewVersion && st.latestVersion && clientViewVersion !== st.latestVersion) {
    throw new DomainError(409, 'STALE_VIEW',
      `视图已过期：本地 ${clientViewVersion}，当前 ${st.latestVersion}，请按改版后的新部件核销`);
  }
  if (store.permits[stationId] !== true) {
    throw new DomainError(403, 'PERMIT_REVOKED', `台站 ${stationId} 准入许可已撤销，核销拦下`);
  }
  const qty = store.stock[stationId][partId] ?? 0;
  if (qty <= 0) {
    throw new DomainError(409, 'OUT_OF_STOCK', `台站 ${stationId} 备件 ${partId} 库存清零，核销拦下`);
  }

  store.stock[stationId][partId] = qty - 1;
  store.counters.writeOffs += 1;
  const billNo = store.nextBillNo();
  const bill = {
    billNo, stationId, partId,
    partVersion: st.latestVersion,
    grade: grade || 'L3', qty: 1, status: 'SETTLED',
    at: new Date().toISOString(), immutable: true,
  };
  store.bills.set(billNo, bill);
  return { ...bill };
}

export function getBill(store, billNo) {
  const bill = store.bills.get(billNo);
  if (!bill) throw new DomainError(404, 'BILL_NOT_FOUND', `核销单 ${billNo} 不存在`);
  return { ...bill }; // 回副本，老单内容永不走样
}

export function verifyStation(store, stationId) {
  assertStation(store, stationId);
  const st = store.inspections[stationId];
  return {
    stationId,
    permitActive: store.permits[stationId] === true,
    latestVersion: st.latestVersion,
    lastSeq: st.lastSeq,
    stock: { ...store.stock[stationId] },
  };
}
