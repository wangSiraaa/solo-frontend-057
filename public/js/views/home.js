// 首页：只列台站摘要，不加载重放器（冷载预算）。
import { $, h, mount, badge } from './helper.js';

export async function renderHome(ctx) {
  const root = $('#view');
  mount(root, h('p', { class: 'muted' }, '加载台站摘要…'));
  const stations = await ctx.net.listStations();
  const cards = stations.map((s) => h('a', {
    class: 'card station-card',
    href: `#/station/${s.id}`,
  }, [
    h('div', { class: 'card-head' }, [
      h('strong', {}, `${s.id} · ${s.name}`),
      s.permitActive ? badge('许可有效', 'ok') : badge('许可已撤', 'bad'),
    ]),
    h('div', { class: 'kv' }, [
      h('span', {}, `海拔 ${s.altitude} m`),
      h('span', {}, `末序号 ${s.lastSeq}`),
      h('span', {}, s.latestVersion ? `当前部件 ${s.latestVersion}` : '暂无故障件'),
    ]),
    h('div', { class: 'muted small' }, `区域：${s.region} ｜ 录入与重放器进入后加载`),
  ]));

  mount(root,
    h('div', { class: 'toolbar' }, [
      h('h2', {}, '台站摘要'),
      h('div', { class: 'spacer' }),
      h('a', { class: 'btn', href: '#/writeoff' }, '备件核销台'),
      h('a', { class: 'btn', href: '#/monitor' }, '协同监控'),
    ]),
    h('div', { class: 'grid' }, cards),
  );
}
