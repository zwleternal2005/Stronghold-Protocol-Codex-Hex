// 海克斯图标：盟约类用游戏原始盟约图标，其余用内联 SVG 专属图标。
// 规范例外：绑定了盟约但声明 logo: true 的卡，仍使用专属图标（视觉例外，不影响发放规则）。
// 以 data URI 形式交给 <img>，避免向 DOM 注入原始 HTML。
import { html } from './components.js';
import { HEX_BY_NAME, HEX_BOND_ICON } from '../../../shared/hexCatalog.js';
import { hexLogo } from './hexLogos.js';
import { CEOBE_CARD } from '../../../shared/diy.js';

export const HEX_TINT = Object.freeze({ 银: '#9ec3b6', 金: '#e0b354', 彩: '#c47ae0' });

const cache = new Map();
const seasonsIcons = new Map();
const seasonArcs = [
  'M46 9A41 41 0 0 0 9 46H24A26 26 0 0 1 46 24Z',
  'M54 9A41 41 0 0 1 91 46H76A26 26 0 0 0 54 24Z',
  'M9 54A41 41 0 0 0 46 91V76A26 26 0 0 1 24 54Z',
  'M91 54A41 41 0 0 1 54 91V76A26 26 0 0 0 76 54Z',
];
const seasonColors = [['#356d4a', '#88eca6'], ['#a34134', '#ff7459'], ['#8f5a3e', '#dfa16f'], ['#6595aa', '#d2efff']];

export function yanSeasonsIcon(rank = 0) {
  const lit = Math.max(0, Math.min(4, Math.trunc(rank) || 0));
  if (!seasonsIcons.has(lit)) {
    const arcs = seasonArcs.map((arc, index) => {
      const [fill, stroke] = index < lit ? seasonColors[index] : ['#353b3a', '#7e8280'];
      return `<path d="${arc}" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="47" fill="#141918" stroke="#727d78" stroke-width="2"/>${arcs}<circle cx="50" cy="50" r="22" fill="#121917" stroke="#bac4bf" stroke-width="2"/><path fill="#eaece7" fill-rule="evenodd" transform="translate(20 18) scale(.6)" d="M45 69 36 61 24 59 32 53 21 47 29 44 25 34 38 42 40 33 46 43 50 31 54 43 60 33 62 42 75 34 71 44 79 47 68 53 76 59 64 61 55 69 50 74Z M44 55 50 62 56 55 50 58Z"/></svg>`;
    seasonsIcons.set(lit, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  }
  return seasonsIcons.get(lit);
}

// lateranoShip.png 的 102×101 原始透明通道。内嵌遮罩以便 SVG 作为 <img> 加载。
const lateranoEmblemAlpha = 'data:image/png;base64,'
  + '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';
const lateranoTwinsIcons = new Map();
const lateranoPink = '#f4abad'; // 蕾缪安头像发色
const lateranoRed = '#e31c1c'; // 新约能天使头像发色
const lateranoGray = '#77767b';

/** 拉特兰双星：第 1 位点亮左翼，第 2 位点亮右翼，原徽记光环始终为中性色。 */
export function lateranoTwinsIcon(mask = 0) {
  const lit = mask & 3;
  if (!lateranoTwinsIcons.has(lit)) {
    const left = lit & 1 ? lateranoPink : lateranoGray;
    const right = lit & 2 ? lateranoRed : lateranoGray;
    const halo = lit ? '#ede5e7' : lateranoGray;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 102 101">
      <mask id="emblem" mask-type="alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="102" height="101">
        <image href="${lateranoEmblemAlpha}" width="102" height="101"/>
      </mask>
      <g mask="url(#emblem)">
        <rect width="51" height="101" fill="${left}"/>
        <rect x="51" width="51" height="101" fill="${right}"/>
        <path d="M33 11H69V24H65V25H37V24H33Z" fill="${halo}"/>
      </g>
    </svg>`;
    lateranoTwinsIcons.set(lit, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  }
  return lateranoTwinsIcons.get(lit);
}

function logoSrc(body, tint) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">`
    + body.split('currentColor').join(tint) + '</svg>';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/\s{2,}/g, ' '))}`;
}

/** 与蜜饼海克斯同一犬形轮廓；盟约盘用深色标记衬托立绘紫金渐变，详情徽记用紫金色。 */
export function ceobeBondIcon(active = false, onDisc = false) {
  const key = `bond:${CEOBE_CARD}:${!!active}:${!!onDisc}`;
  if (!cache.has(key)) {
    const body = hexLogo(CEOBE_CARD);
    if (!active || onDisc) cache.set(key, logoSrc(body, active ? '#231731' : '#888580'));
    else {
      const gradient = `<defs><linearGradient id="ceobe" gradientUnits="userSpaceOnUse" x1="7" y1="9" x2="41" y2="39"><stop stop-color="#ab7be6"/><stop offset="1" stop-color="#ffd76a"/></linearGradient></defs>`;
      cache.set(key, logoSrc(gradient + body, 'url(#ceobe)'));
    }
  }
  return cache.get(key);
}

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
  if (name === '斑斓炎之四时') return ' hex-mythic hex-yan-seasons';
  if (name === '深海倾灭') return ' hex-mythic hex-deep-sea';
  if (name === '拉特兰双星') return ' hex-mythic hex-laterano-twins';
  return p === 'mythic' ? ' hex-mythic' : p === 'lucky' ? ' hex-lucky' : '';
}

/** 「幸运刷新」词条：悬浮提示概念，但不公开具体结果与概率（用户 2026-11-21 口径）。 */
export const LUCKY_TERM_TIP = '幸运刷新：一种特殊的刷新，由海克斯或某些干员效果给予。';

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
  if (name === '斑斓炎之四时') return yanSeasonsIcon(4);
  if (name === '拉特兰双星') return lateranoTwinsIcon(3);
  const mythic = hexIsMythic(name);
  const key = `${name}|${rarity}|${mythic}`;
  if (cache.has(key)) return cache.get(key);
  let src = null;
  const body = hexUsesLogo(name) ? hexLogo(name) : null;
  if (body) {
    const tint = mythic ? '#f0dfb7' : HEX_TINT[rarity] || HEX_TINT.金;
    src = logoSrc(body, tint);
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
