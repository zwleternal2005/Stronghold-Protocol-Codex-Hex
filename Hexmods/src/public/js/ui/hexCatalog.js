import { useState } from '../../vendor/hooks.module.js';
import { html, Modal, Button } from './components.js';
import { HEX_BALANCE, HEX_CATALOG } from '../../../shared/hexCatalog.js';
import { t } from '../../../shared/i18n.js';
import { HexIcon, HexPresentationBadge, hexPresentationClass, hexEffectText } from './hexIcon.js';

const GROUPS = [
  ['银', 'SILVER'],
  ['金', 'GOLD'],
  ['彩', 'PRISMATIC'],
  ['神话', 'MYTHIC'],
];
const catalogEntries = HEX_CATALOG.filter(entry => !entry.natural?.fallbackOnly);
const displayRarity = entry => entry.presentation === 'mythic' ? '神话' : entry.rarity;

/** 图鉴和个人自选共用筛选与分页，条目和交互由调用方决定。 */
export function HexCardBrowser({ entries, pageSize, className, renderCard }) {
  const [rarity, setRarity] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const query = search.trim().toLowerCase();
  const matches = entries.filter(entry => entry.name.toLowerCase().includes(query) || entry.bond?.toLowerCase().includes(query));
  const pages = [];
  for (const [kind, label] of GROUPS) {
    if (rarity && rarity !== kind) continue;
    const rows = matches.filter(entry => displayRarity(entry) === kind);
    for (let start = 0; start < rows.length; start += pageSize) {
      pages.push({ kind, label, total: rows.length, rows: rows.slice(start, start + pageSize) });
    }
  }
  const current = pages[page];

  return html`<div class="hex-browser">
    <div class="hex-browser__filters">
      <div class="hex-browser__rarities" role="group" aria-label=${t('品质筛选')}>
        ${[['', '全部'], ...GROUPS.map(([kind]) => [kind, kind])].map(([kind, label]) => html`<button type="button" key=${kind}
          aria-pressed=${rarity === kind} class=${kind ? `hex-r-${kind}` : ''}
          onClick=${() => { setRarity(kind); setPage(0); }}>${t(label)}</button>`)}
      </div>
      <input type="search" aria-label=${t('搜索海克斯')} placeholder=${t('搜索名称或盟约')} value=${search}
        onInput=${event => { setSearch(event.currentTarget.value); setPage(0); }} />
    </div>
    <nav class="hex-browser__pages" aria-label=${t('海克斯分页')}>
      <button type="button" disabled=${page === 0} onClick=${() => setPage(page - 1)}>${t('上一页')}</button>
      <output aria-live="polite">${current ? page + 1 : 0} / ${pages.length}</output>
      <button type="button" disabled=${page + 1 >= pages.length} onClick=${() => setPage(page + 1)}>${t('下一页')}</button>
    </nav>
    ${current ? html`<section class=${`${className}__group`}>
      <h3 class=${`${className}__title hex-r-${current.kind}`}>${t(current.kind)}<small>${current.label}</small><span>${current.total}</span></h3>
      <div class=${`${className}__grid`}>${current.rows.map(renderCard)}</div>
    </section>` : html`<p class="hex-browser__empty" role="status">${t('没有符合条件的海克斯')}</p>`}
  </div>`;
}

function renderCatalogCard(entry) {
  const balance = HEX_BALANCE[entry.name];
  return html`<article class=${`hex-catalog__card hex-r-${displayRarity(entry)}${hexPresentationClass(entry.name)}`} key=${entry.name}>
    <div class="hex-catalog__icon"><${HexIcon} name=${entry.name} rarity=${entry.rarity} /></div>
    <div class="hex-catalog__body">
      <b class="hex-catalog__name">${entry.name}</b>
      <${HexPresentationBadge} name=${entry.name} />
      <p class=${`hex-catalog__text${balance ? ` hex-browser__effect--${balance.kind}` : ''}`}>${hexEffectText(entry.effect)}</p>
      ${entry.bond ? html`<small class="hex-catalog__bond">${entry.bond}</small>` : null}
    </div>
  </article>`;
}

/** 图鉴：按表现品质分页，保留当前平衡文案的红绿标注。 */
export function HexCatalog({ onClose }) {
  return html`<${Modal} open=${true} onClose=${onClose} class="hex-catalog">
    <header class="hex-catalog__head">
      <h2>海克斯图鉴</h2>
      <${Button} size="sm" onClick=${onClose}>关闭<//>
    </header>
    <p class="hex-catalog__legend"><span class="hex-balance--buff">红色字体代表增强</span><span class="hex-balance--nerf">绿色字体代表削弱</span></p>
    <${HexCardBrowser} entries=${catalogEntries} pageSize=${6} className="hex-catalog" renderCard=${renderCatalogCard} />
  <//>`;
}
