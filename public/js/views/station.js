// 台站录入页：进入时才获取重放器（动态 import，首页冷载不含重放模块）。
import { $, h, mount, badge, fmtTime } from './helper.js';
import { PART_OPTIONS } from './parts-meta.js';

export async function renderStation(ctx, stationId) {
  const root = $('#view');
  const services = await ctx.getServices();
  let verify;
  try {
    verify = await ctx.net.verifyStation(stationId);
  } catch (err) {
    if (err.code === 'OFFLINE') verify = { offline: true, latestVersion: null, lastSeq: null, stock: {}, permitActive: null };
    else throw err;
  }

  const parts = PART_OPTIONS;
  const partSel = h('select', {}, parts.map((p) => h('option', { value: p.id }, `${p.name}（${p.id}）`)));
  const verSel = h('select', {});
  const fillVersions = () => {
    const p = parts.find((x) => x.id === partSel.value);
    verSel.replaceChildren(...p.versions.map((v) => h('option', { value: v }, v)));
    if (verify.latestVersion && p.versions.includes(verify.latestVersion)) verSel.value = verify.latestVersion;
  };
  partSel.addEventListener('change', fillVersions);
  fillVersions();
  const gradeSel = h('select', {}, ['L1', 'L2', 'L3'].map((g) => h('option', { value: g }, g)));

  const outboxBox = h('div', { class: 'outbox' });
  const paintOutbox = () => {
    const rows = services.mode === 'fixed' ? services.fixed.getOutbox() : services.legacy.getDrafts();
    if (!rows.length) {
      outboxBox.replaceChildren(h('p', { class: 'muted small' }, '本地无积压草稿'));
      return;
    }
    outboxBox.replaceChildren(h('table', { class: 'table' }, [
      h('thead', {}, h('tr', {}, ['#', '部件', '版本', '等级', '状态/来源'].map((t) => h('th', {}, t)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, [
        h('td', {}, String(r.seq)),
        h('td', {}, r.partId),
        h('td', {}, r.partVersion),
        h('td', {}, r.grade),
        h('td', {}, r.state ? badge(r.state, r.state === 'queued' ? 'warn' : 'ok') : badge(`旧链路·${r.origin}`, 'bad')),
      ]))),
    ]));
  };

  const msg = h('div', { class: 'msg' });
  const say = (text, tone = 'ok') => { msg.replaceChildren(badge(text, tone)); };

  const submitOne = () => {
    const entry = { stationId, partId: partSel.value, partVersion: verSel.value, grade: gradeSel.value };
    if (services.mode === 'fixed') services.fixed.enqueue(entry);
    else services.legacy.enqueue(entry);
    say('已暂存本地，恢复联网后按协同策略重放', 'warn');
    paintOutbox();
  };
  const submitSix = () => { for (let i = 0; i < 6; i += 1) submitOne(); };

  const verifyPanel = h('div', { class: 'panel' }, [
    h('h3', {}, '台站准入与存量（服务端实时核验）'),
    verify.offline
      ? badge('当前离线：沿用本地录入，核验待复连', 'warn')
      : h('div', { class: 'kv' }, [
        verify.permitActive ? badge('准入许可有效', 'ok') : badge('准入许可已撤销', 'bad'),
        badge(`末序号 ${verify.lastSeq}`, 'neutral'),
        badge(`最新部件版本 ${verify.latestVersion || '无'}`, 'neutral'),
        h('span', { class: 'muted small' }, '存量：' + Object.entries(verify.stock).map(([k, v]) => `${k}=${v}`).join('，')),
      ]),
  ]);

  mount(root,
    h('div', { class: 'toolbar' }, [
      h('a', { class: 'btn btn-ghost', href: '#/' }, '← 台站摘要'),
      h('h2', {}, `巡检录入 · ${stationId}`),
      h('div', { class: 'spacer' }), services.modeBadge(),
    ]),
    verifyPanel,
    h('div', { class: 'panel' }, [
      h('h3', {}, '故障件登记（断网自动攒稿）'),
      h('div', { class: 'form-row' }, [h('label', {}, '故障件'), partSel, h('label', {}, '型号版本'), verSel, h('label', {}, '等级'), gradeSel]),
      h('div', { class: 'form-row' }, [
        h('button', { class: 'btn', onclick: submitOne }, '暂存 1 条'),
        h('button', { class: 'btn', onclick: submitSix }, '暂存 6 条（演练）'),
      ]),
      msg,
    ]),
    h('div', { class: 'panel' }, [
      h('h3', {}, '本地积压'),
      outboxBox,
      h('a', { class: 'btn btn-ghost', href: `#/writeoff?station=${stationId}` }, '前往备件核销台 →'),
    ]),
  );
  paintOutbox();

  const off1 = services.bus.on('entry-acked', paintOutbox);
  const off2 = services.bus.on('storage-changed', ({ key }) => {
    if (key.includes('outbox') || key.includes('legacy')) paintOutbox();
  });
  const off3 = services.bus.on('legacy-replayed', paintOutbox);
  ctx.onLeave = () => { off1(); off2(); off3(); };
}
