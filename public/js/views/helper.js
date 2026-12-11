// 极简 DOM 辅助，无框架依赖，配合冷载 125KB 预算。
export const $ = (sel, root = document) => root.querySelector(sel);
export const h = (tag, attrs = {}, children = []) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  (Array.isArray(children) ? children : [children]).forEach((c) => {
    if (c == null || c === false) return;
    el.append(c.nodeType ? c : document.createTextNode(c));
  });
  return el;
};
export const badge = (text, tone = 'neutral') => h('span', { class: `badge badge-${tone}` }, text);
export const mount = (root, ...nodes) => { root.replaceChildren(...nodes); };
export const fmtTime = (iso) => new Date(iso).toLocaleString('zh-CN', { hour12: false });
