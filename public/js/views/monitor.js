// 协同监控：双标签选主/积压/ACK 状态总览，含模式切换与演练断网开关。
import { $, h, mount, badge } from './helper.js';

export async function renderMonitor(ctx) {
  const root = $('#view');
  const services = await ctx.getServices();
  const panel = h('div', { class: 'panel' });
  const controls = h('div', { class: 'panel' });

  const paint = () => {
    const s = services.fixed.status();
    panel.replaceChildren(
      h('h3', {}, '本标签状态'),
      h('div', { class: 'kv' }, [
        h('code', {}, services.tabId),
        s.leader ? badge('主标签（负责单路排空）', 'ok') : badge('备标签（不发包）', 'neutral'),
        s.online ? badge('在线', 'ok') : badge('离线/演练断网', 'warn'),
        s.draining ? badge('排空中', 'warn') : badge('空闲', 'neutral'),
      ]),
      h('h3', {}, '共享积压与回执'),
      h('div', { class: 'kv' }, [
        badge(`待发 ${s.pending} 条`, s.pending ? 'warn' : 'ok'),
        badge(`已回执 ${s.ackCount} 条`, 'neutral'),
        badge(`旧链路累计重放 ${services.legacy.getReplayCount()} 次`, 'bad'),
      ]),
    );
  };

  const switchMode = (mode) => { services.setMode(mode); location.reload(); };
  const setForceOffline = (on) => {
    if (on) ctx.env.storage.setItem('wio:force-offline', '1');
    else ctx.env.storage.removeItem('wio:force-offline');
    services.bus.emitLocal('online', {});
    services.bus.post('online', {});
    paint();
  };
  const drillToggle = async (offline) => {
    if (offline) await ctx.net.testOffline(['ST1']);
    else await ctx.net.testOnline(['ST1']);
    paint();
  };

  mount(root,
    h('div', { class: 'toolbar' }, [
      h('a', { class: 'btn btn-ghost', href: '#/' }, '← 台站摘要'),
      h('h2', {}, '双标签协同监控'),
      h('div', { class: 'spacer' }), services.modeBadge(),
    ]),
    panel,
    (controls.replaceChildren(
      h('h3', {}, '演练控制'),
      h('div', { class: 'form-row' }, [
        h('button', { class: 'btn', onclick: () => setForceOffline(true) }, '本机强制离线（攒稿）'),
        h('button', { class: 'btn btn-primary', onclick: () => setForceOffline(false) }, '解除离线（触发重放）'),
      ]),
      h('div', { class: 'form-row' }, [
        h('button', { class: 'btn', onclick: () => drillToggle(true) }, '服务端演练 ST1 断网(503)'),
        h('button', { class: 'btn', onclick: () => drillToggle(false) }, '恢复 ST1 联网'),
        h('button', { class: 'btn btn-danger', onclick: async () => { await ctx.net.testReset(); location.reload(); } }, '重置演练数据'),
      ]),
      h('div', { class: 'form-row' }, [
        h('button', { class: 'btn', onclick: () => switchMode('fixed') }, '切到改进链路（选主+幂等）'),
        h('button', { class: 'btn btn-danger', onclick: () => switchMode('legacy') }, '切到旧链路（事故复现）'),
        h('button', {
          class: 'btn btn-danger',
          onclick: async () => { const r = await services.legacy.replayAll(); paint(); alert(`旧链路本页重推 ${r.sent} 条（两页各点一次即双倍）`); },
        }, '旧链路：立即重放本页草稿'),
      ]),
    ), controls),
  );
  paint();
  const off1 = services.fixed.onStatus(paint);
  const off2 = services.bus.on('drain-finished', paint);
  const off3 = services.bus.on('legacy-replayed', paint);
  ctx.onLeave = () => { off1(); off2(); off3(); };
}
