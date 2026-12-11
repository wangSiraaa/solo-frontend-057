// 装配入口与哈希路由。重放器/选主只在进入录入或监控页时动态 import，首页冷载图不含它们。
import { getEnv, KEYS } from './env.js';
import { createStorage } from './storage.js';
import { createBus } from './bus.js';
import { createNet } from './net.js';
import { badge } from './views/helper.js';
import { renderHome } from './views/home.js';

const env = getEnv();
const bus = createBus(env);
const storage = createStorage(env, bus);
const net = createNet(env);

let services = null;
const ctx = {
  env, bus, storage, net,
  getServices, mode: getMode(),
  onLeave: null,
  modeBadge: () => getMode() === 'fixed'
    ? badge('改进链路 · 选主+幂等', 'ok')
    : badge('旧链路 · 无协同（事故复现）', 'bad'),
};

function getMode() {
  return env.storage.getItem(KEYS.mode) === 'legacy' ? 'legacy' : 'fixed';
}

async function getServices() {
  if (services) return services;
  const [{ createLeader }, { createReplayer }, { createLegacyReplayer }] = await Promise.all([
    import('./leader.js'),
    import('./replay-fixed.js'),
    import('./replay-legacy.js'),
  ]);
  const leader = createLeader(env, storage, bus);
  const fixed = createReplayer(env, storage, bus, net, leader);
  const legacy = createLegacyReplayer(env, storage, bus, net);
  leader.start();
  fixed.start();
  legacy.start();
  services = {
    tabId: env.tabId, leader, fixed, legacy, bus,
    get mode() { return getMode(); },
    setMode(m) { env.storage.setItem(KEYS.mode, m); },
    modeBadge: ctx.modeBadge,
  };
  return services;
}

// 手动强制离线开关变化时，补发 online 事件让重放器立即反应。
bus.on('storage-changed', ({ key }) => {
  if (key === KEYS.forceOffline && env.online()) bus.emitLocal('online', {});
});

async function router() {
  if (ctx.onLeave) { ctx.onLeave(); ctx.onLeave = null; }
  const hash = location.hash || '#/';
  const [path, query = ''] = hash.slice(2).split('?');
  const params = new URLSearchParams(query);
  const view = document.querySelector('#view');
  try {
    if (path === '' || path === '/') return await renderHome(ctx);
    if (path.startsWith('station/')) {
      const { renderStation } = await import('./views/station.js');
      return await renderStation(ctx, path.split('/')[1]);
    }
    if (path === 'writeoff') {
      const { renderWriteoff } = await import('./views/writeoff.js');
      return await renderWriteoff(ctx, params);
    }
    if (path === 'monitor') {
      const { renderMonitor } = await import('./views/monitor.js');
      return await renderMonitor(ctx);
    }
    view.innerHTML = '<p class="muted">未知页面</p>';
  } catch (err) {
    if (err.code === 'OFFLINE' || err.name === 'OfflineError') {
      view.innerHTML = '<p class="badge badge-warn">当前离线：该操作已转本地攒稿，复连后自动收敛。</p><a class="btn" href="#/">返回首页</a>';
    } else {
      view.innerHTML = `<p class="badge badge-bad">出错：${err.message}</p><a class="btn" href="#/">返回首页</a>`;
      console.error(err);
    }
  }
}

window.addEventListener('hashchange', router);
window.addEventListener('DOMContentLoaded', router);
