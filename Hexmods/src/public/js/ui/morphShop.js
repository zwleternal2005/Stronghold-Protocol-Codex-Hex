// 转职商店：按盟约列出能借给「变形同构体」的装备（炎国短刀等），售价为货架价的两倍；另可花 10 资金直接买本体。
// 布局全部用 rem，跟随根字号等比缩放；不按宽度切列数或重排。样式表在 css/screens/morph-shop.css。
import { useState, useMemo } from '../../vendor/hooks.module.js';
import { html, Modal, Button } from './components.js';
import { t } from '../../../shared/i18n.js';

/**
 * @param {object} props
 * @param {object} props.shop          m.private 的 shop 块（取 shop.morph）
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {(itemId: string) => void} props.onBuy
 * @param {() => void} props.onBuyBody
 * @param {number} props.funds
 */
export function MorphShopModal({ shop, open, onClose, onBuy, onBuyBody, funds = 0 }) {
  const morph = shop?.morph || { bodyId: null, bodyPrice: 10, groups: [] };
  const groups = morph.groups || [];
  const [picked, setPicked] = useState(null);
  const activeBond = useMemo(() => (picked && groups.some((g) => g.bondId === picked) ? picked : (groups[0]?.bondId ?? null)), [picked, groups]);
  const active = groups.find((g) => g.bondId === activeBond) || null;
  const bodyPrice = Number(morph.bodyPrice) || 10;
  const poor = funds < bodyPrice;
  return html`<${Modal} open=${open} onClose=${onClose} title=${t('转职商店')} micro=${t('变形同构体 · 盟友装备')} tone="violet" width="min(92vw, 10.4rem)">
    <div class="morphshop">
      <p class="morphshop__lead">${t('变形同构体会借用同一位干员身上另一件装备的盟约。下列装备按盟约分组，售价为货架价的两倍。')}</p>
      <div class="morphshop__tabs" role="tablist">
        ${groups.map((g) => html`<button key=${g.bondId} type="button" role="tab" aria-selected=${g.bondId === activeBond}
          class=${`morphshop__tab${g.bondId === activeBond ? ' is-active' : ''}`} onClick=${() => setPicked(g.bondId)}>
          ${g.bondName}<small>${g.items.length}</small>
        </button>`)}
      </div>
      <div class="morphshop__list">
        ${active ? active.items.map((it) => {
          const poorItem = funds < it.price;
          return html`<button key=${it.id} type="button" class=${`morphshop__card${poorItem ? ' is-poor' : ''}`}
            disabled=${poorItem} title=${poorItem ? t('资金不足：需要 {price} 资金', { price: it.price }) : t('花 {price} 资金购买', { price: it.price })}
            onClick=${() => onBuy?.(it.id)}>
            <span class="morphshop__name">${it.name}</span>
            <span class="morphshop__tier">T${it.tier}</span>
            <b class="morphshop__price">${it.price}</b>
          </button>`;
        }) : html`<div class="morphshop__empty">${t('本版本没有可借盟约的装备')}</div>`}
      </div>
      <footer class="morphshop__foot">
        <div class="morphshop__body">
          <span>${t('变形同构体')}</span>
          <small>${t('本体 · 直接购买')}</small>
        </div>
        <${Button} variant=${poor ? 'ghost' : 'primary'} icon="plus" disabled=${poor} onClick=${() => onBuyBody?.()}>
          ${t('{price} 资金', { price: bodyPrice })}
        <//>
      </footer>
    </div>
  <//>`;
}
