// 海克斯图标：盟约类用游戏原始盟约图标，其余用内联 SVG 专属图标。
// 规范例外：绑定了盟约但声明 logo: true 的卡，仍使用专属图标（视觉例外，不影响发放规则）。
// 以 data URI 形式交给 <img>，避免向 DOM 注入原始 HTML。
import { html } from './components.js';
import { HEX_BY_NAME, HEX_BOND_ICON, HEX_BALANCE } from '../../../shared/hexCatalog.js';
import { hexLogo } from './hexLogos.js';

export const HEX_TINT = Object.freeze({ 银: '#9ec3b6', 金: '#e0b354', 彩: '#c47ae0' });

const cache = new Map();

/** 神话只取目录的表现标记，不参与底层品质判断。 */
export const hexIsMythic = name => HEX_BY_NAME.get(name)?.presentation === 'mythic';

/** 幸运刷新同属表现层：图标带四叶草，选择框绿色发光。 */
export const hexIsLucky = name => HEX_BY_NAME.get(name)?.presentation === 'lucky';

/**
 * 彩蛋文字（v0.2.1 表现层）：万象、无我两张卡的卡面与装备面板写同一句原文，不接受改写。
 * 装备侧按 effectId 取；客户端物品对象若没带 effectId，退回图标键 iconId（两处值都在 items.json 里）。
 */
const HEX_EGG = Object.freeze({
  万象: Object.freeze({ text: '万象归一 吾即万象', variant: 'wuxiang' }),
  无我: Object.freeze({ text: '世间无我皆是我', variant: 'wuwo' }),
});
const HEX_EGG_BY_ITEM = Object.freeze({
  eff_hexmod_wuxiang: HEX_EGG.万象, hexmod_wuxiang: HEX_EGG.万象,
  eff_hexmod_wuwo: HEX_EGG.无我, hexmod_wuwo: HEX_EGG.无我,
});
const eggOf = key => (typeof key === 'string' && Object.hasOwn(HEX_EGG_BY_ITEM, key) ? HEX_EGG_BY_ITEM[key] : null);

/** 海克斯卡的彩蛋行；没有彩蛋的卡返回 null。 */
export const hexEggOf = name => (typeof name === 'string' && Object.hasOwn(HEX_EGG, name) ? HEX_EGG[name] : null);

/** 装备面板的彩蛋行；判定与图标同源，不靠名字匹配。 */
export const itemEggOf = item => eggOf(item?.effectId) || eggOf(item?.iconId);

/** 选择框 / 图鉴卡的额外表现类（神话、幸运刷新或空）。 */
export function hexPresentationClass(name) {
  const p = HEX_BY_NAME.get(name)?.presentation;
  return p === 'mythic' ? ' hex-mythic' : p === 'lucky' ? ' hex-lucky' : '';
}

/** 「幸运刷新」词条：悬浮提示概念，但不公开具体结果与概率（用户 2026-11-21 口径）。 */
export const LUCKY_TERM_TIP = '幸运刷新：一种特殊的刷新，由海克斯或某些干员效果给予。';

/**
 * 强度调整标注（2026-11-25 v0.1.7 热更新）：强化用红字、削弱用绿字，
 * 悬浮时显示调整前文案并划掉。数据见 shared/hexCatalog.js 的 HEX_BALANCE。
 */
export function HexBalanceWrap({ name, children }) {
  const bal = HEX_BALANCE[name];
  if (!bal) return children ?? null;
  return html`<span class=${`hex-balance hex-balance--${bal.kind}`} data-balance=${bal.kind}>
    ${children}
    <span class="hex-balance__old" role="tooltip"><s>${bal.before}</s></span>
  </span>`;
}

/** 把文本里的「幸运刷新」包成可悬浮的词条；不含该词时原样返回字符串。 */
export function hexEffectText(text) {
  const src = String(text ?? '');
  if (!src.includes('幸运刷新')) return src;
  const out = [];
  let i = 0;
  while (i < src.length) {
    const at = src.indexOf('幸运刷新', i);
    if (at < 0) { out.push(src.slice(i)); break; }
    if (at > i) out.push(src.slice(i, at));
    out.push(html`<span class="rt-term hex-lucky-term" title=${LUCKY_TERM_TIP}>幸运刷新</span>`);
    i = at + '幸运刷新'.length;
  }
  return out;
}

export function HexPresentationBadge({ name }) {
  return hexIsMythic(name) ? html`<span class="hex-mythic-badge">神话</span>` : null;
}

export function hexBondOf(name) {
  return HEX_BY_NAME.get(name)?.bond || null;
}

/** 该卡是否使用专属 Logo：未绑定盟约，或显式声明 logo: true。 */
export function hexUsesLogo(name) {
  const card = HEX_BY_NAME.get(name);
  if (!card) return false;
  return !!card.logo || !card.bond;
}

/** 该海克斯使用的图片地址：专属 Logo（未绑定盟约或声明 logo）优先，其次盟约图标，都没有则 null。 */
export function hexIconSrc(name, rarity = '金') {
  const mythic = hexIsMythic(name);
  const key = `${name}|${rarity}|${mythic}`;
  if (cache.has(key)) return cache.get(key);
  let src = null;
  const body = hexUsesLogo(name) ? hexLogo(name) : null;
  if (body) {
    const tint = mythic ? '#f0dfb7' : HEX_TINT[rarity] || HEX_TINT.金;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">`
      + body.split('currentColor').join(tint)
      + '</svg>';
    src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/\s{2,}/g, ' '))}`;
  } else {
    const file = HEX_BOND_ICON[hexBondOf(name)];
    if (file) src = `/assets/bond/${file}.png`;
  }
  cache.set(key, src);
  return src;
}

/** 统一尺寸的图标元素；无图时退回品质首字。 */
export function HexIcon({ name, rarity = '金', className = '', alt = '' }) {
  const src = hexIconSrc(name, rarity);
  const tone = `${hexUsesLogo(name) ? 'hexicon--logo' : 'hexicon--bond'}${hexIsMythic(name) ? ' hexicon--mythic' : ''}${hexIsLucky(name) ? ' hexicon--lucky' : ''}`;
  if (src) {
    return html`<img class=${`hexicon ${tone} ${className}`} src=${src} alt=${alt || name} loading="lazy" decoding="async" />`;
  }
  return html`<span class=${`hexicon hexicon--letter ${hexIsMythic(name) ? 'hexicon--mythic' : ''}${hexIsLucky(name) ? ' hexicon--lucky' : ''} ${className}`} aria-hidden="true">${(name || rarity).slice(0, 1)}</span>`;
}
