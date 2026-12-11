// 备件核销台：读故障件与等级，另核许可与库存；支持老单按号回查（快照不可变）。
import { $, h, mount, badge } from './helper.js';

export async function renderWriteoff(ctx, params) {
  const root = $('#view');
  const stationSel = h('select', {});
  const partSel = h('select', {});
  const gradeSel = h('select', {}, ['L1', 'L2', 'L3'].map((g) => h('option', { value: g }, g)));
  const viewHint = h('div', { class: 'muted small' });
  const result = h('div', { class: 'msg' });
  const billInput = h('input', { placeholder: '老核销单号，如 XJ-1001' });
  const billOut = h('div', { class: 'msg' });

  const stations = await ctx.net.listStations();
  stationSel.replaceChildren(...stations.map((s) => h('option', { value: s.id }, `${s.id} ${s.name}`)));
  if (params.get('station')) stationSel.value = params.get('station');
  async function loadParts() {
    const catalog = await ctx.net.getParts();
    partSel.replaceChildren(...Object.values(catalog).map((p) => h('option', { value: p.id }, `${p.name}（${p.id}）`)));
    await refreshVerify();
  }

  async function refreshVerify() {
    result.replaceChildren();
    try {
      const v = await ctx.net.verifyStation(stationSel.value);
      viewHint.replaceChildren(
        v.permitActive ? badge('许可有效', 'ok') : badge('许可已撤', 'bad'),
        badge(`最新版本 ${v.latestVersion || '无'}`, 'neutral'),
        badge(`末序号 ${v.lastSeq}`, 'neutral'),
        h('span', {}, '存量：' + Object.entries(v.stock).map(([k, q]) => `${k}=${q}`).join('，')),
      );
      return v;
    } catch (err) {
      if (err.code === 'OFFLINE') viewHint.replaceChildren(badge('离线：核销需联网，请等待复连', 'warn'));
      else viewHint.replaceChildren(badge(err.message, 'bad'));
      return null;
    }
  }

  stationSel.addEventListener('change', refreshVerify);

  async function doWriteOff() {
    const v = await refreshVerify();
    if (!v) return;
    try {
      const bill = await ctx.net.writeOff({
        stationId: stationSel.value, partId: partSel.value,
        grade: gradeSel.value, clientViewVersion: v.latestVersion,
      });
      result.replaceChildren(h('div', { class: 'bill-ok' }, [
        badge('核销成功', 'ok'),
        h('code', {}, bill.billNo),
        h('span', { class: 'muted small' }, `版本 ${bill.partVersion} · 等级 ${bill.grade} · 已扣库存`),
      ]));
      refreshVerify();
    } catch (err) {
      const tone = err.status === 403 || err.status === 409 ? 'bad' : 'warn';
      result.replaceChildren(badge(`拦下：${err.message}（${err.code}）`, tone));
    }
  }

  async function lookupBill() {
    if (!billInput.value.trim()) return;
    try {
      const bill = await ctx.net.getBill(billInput.value.trim());
      billOut.replaceChildren(h('pre', { class: 'bill-snapshot' }, JSON.stringify(bill, null, 2)));
    } catch (err) {
      billOut.replaceChildren(badge(`回查失败：${err.message}`, 'bad'));
    }
  }

  mount(root,
    h('div', { class: 'toolbar' }, [
      h('a', { class: 'btn btn-ghost', href: '#/' }, '← 台站摘要'),
      h('h2', {}, '气象维修备件核销台'),
    ]),
    h('div', { class: 'panel' }, [
      h('h3', {}, '新核销（实时核验许可/库存/版本）'),
      h('div', { class: 'form-row' }, [
        h('label', {}, '台站'), stationSel,
        h('label', {}, '故障件'), partSel,
        h('label', {}, '等级'), gradeSel,
        h('button', { class: 'btn btn-primary', onclick: doWriteOff }, '核销并扣库存'),
      ]),
      h('div', { class: 'kv' }, [viewHint]),
      result,
    ]),
    h('div', { class: 'panel' }, [
      h('h3', {}, '老单按号回查（不可变快照）'),
      h('div', { class: 'form-row' }, [billInput, h('button', { class: 'btn', onclick: lookupBill }, '回查')]),
      billOut,
    ]),
  );
  await loadParts();
}
