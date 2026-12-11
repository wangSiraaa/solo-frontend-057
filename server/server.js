// 零依赖 HTTP 服务：静态资源 + API。启机自造演练数据，状态仅驻内存。
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  createStore, applyInspection, legacyApply, writeOff, getBill, verifyStation,
  PART_CATALOG, DomainError,
} from './core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const store = createStore();
const testState = { offlineStations: new Set() }; // 演练断网：命中的台站 API 直接 503

function json(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new DomainError(413, 'BODY_TOO_LARGE', '请求体过大')); req.destroy(); }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch { reject(new DomainError(400, 'BAD_JSON', 'JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  const seg = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const route = seg.slice(1).join('/');

  if (req.method === 'GET' && route === 'stations') {
    return json(res, 200, store.stations.map((s) => ({
      ...s,
      permitActive: store.permits[s.id] === true,
      lastSeq: store.inspections[s.id].lastSeq,
      latestVersion: store.inspections[s.id].latestVersion,
    })));
  }
  if (req.method === 'GET' && route === 'parts') return json(res, 200, PART_CATALOG);

  const stationMatch = route.match(/^stations\/([^/]+)\/verify$/);
  if (req.method === 'GET' && stationMatch) {
    if (testState.offlineStations.has(stationMatch[1])) return json(res, 503, { code: 'OFFLINE_DRILL', message: '演练断网中' });
    return json(res, 200, verifyStation(store, stationMatch[1]));
  }

  if (req.method === 'POST' && route === 'inspections') {
    const body = await readBody(req);
    if (testState.offlineStations.has(body.stationId)) return json(res, 503, { code: 'OFFLINE_DRILL', message: '演练断网中' });
    return json(res, 200, applyInspection(store, body));
  }
  if (req.method === 'POST' && route === 'legacy/inspections') {
    const body = await readBody(req);
    if (testState.offlineStations.has(body.stationId)) return json(res, 503, { code: 'OFFLINE_DRILL', message: '演练断网中' });
    return json(res, 200, legacyApply(store, body));
  }
  if (req.method === 'POST' && route === 'writeoffs') {
    const body = await readBody(req);
    return json(res, 200, writeOff(store, body));
  }

  const billMatch = route.match(/^bills\/([^/]+)$/);
  if (req.method === 'GET' && billMatch) return json(res, 200, getBill(store, billMatch[1]));

  // 演练/测试辅助
  if (req.method === 'POST' && route === 'test/offline') {
    const body = await readBody(req);
    (body.stationIds || []).forEach((id) => testState.offlineStations.add(id));
    return json(res, 200, { offline: [...testState.offlineStations] });
  }
  if (req.method === 'POST' && route === 'test/online') {
    const body = await readBody(req);
    (body.stationIds || []).forEach((id) => testState.offlineStations.delete(id));
    return json(res, 200, { offline: [...testState.offlineStations] });
  }
  if (req.method === 'POST' && route === 'test/revoke-permit') {
    const body = await readBody(req);
    body.stationIds.forEach((id) => { store.permits[id] = false; });
    return json(res, 200, { revoked: body.stationIds });
  }
  if (req.method === 'POST' && route === 'test/reset') {
    store.reset();
    testState.offlineStations.clear();
    return json(res, 200, { reset: true });
  }

  throw new DomainError(404, 'NO_ROUTE', `未知接口 /${route}`);
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(ROOT, 'public', rel));
  if (!filePath.startsWith(path.join(ROOT, 'public'))) {
    return json(res, 403, { code: 'FORBIDDEN', message: '路径越界' });
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(data);
  } catch {
    json(res, 404, { code: 'NOT_FOUND', message: '静态资源不存在' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (err) {
    if (err instanceof DomainError) return json(res, err.status, { code: err.code, message: err.message });
    json(res, 500, { code: 'INTERNAL', message: err.message });
  }
});

const PORT = process.env.PORT || 5173;
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log(`气象巡检台 http://localhost:${PORT}`));
}
// 测试场景：不阻止 Node 进程自然退出。
if (process.env.WIO_TEST_UNREF === '1') server.unref();
export { server, store };
