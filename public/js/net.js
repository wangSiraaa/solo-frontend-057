// 网络层：离线即快速失败（不发包），503 演练断网视同离线；其余错误上抛由重放器决策。
export class OfflineError extends Error {
  constructor() { super('当前离线，请求已转为本地攒稿'); this.code = 'OFFLINE'; }
}

export function createNet(env) {
  async function request(method, path, body) {
    if (!env.online()) throw new OfflineError();
    let res;
    try {
      res = await env.fetch('/api' + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      if (err.name === 'TypeError' || /fetch|network/i.test(err.message)) throw new OfflineError();
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 503 && data.code === 'OFFLINE_DRILL') throw new OfflineError();
    if (!res.ok) {
      const err = new Error(data.message || `HTTP ${res.status}`);
      err.status = res.status; err.code = data.code; err.body = data;
      throw err;
    }
    return data;
  }

  return {
    listStations: () => request('GET', '/stations'),
  getParts: () => request('GET', '/parts'),
    verifyStation: (sid) => request('GET', `/stations/${encodeURIComponent(sid)}/verify`),
    submitInspection: (p) => request('POST', '/inspections', p),
    legacySubmit: (p) => request('POST', '/legacy/inspections', p),
    writeOff: (p) => request('POST', '/writeoffs', p),
    getBill: (no) => request('GET', `/bills/${encodeURIComponent(no)}`),
    testOffline: (stationIds) => request('POST', '/test/offline', { stationIds }),
    testOnline: (stationIds) => request('POST', '/test/online', { stationIds }),
    testRevoke: (stationIds) => request('POST', '/test/revoke-permit', { stationIds }),
    testReset: () => request('POST', '/test/reset', {}),
  };
}
