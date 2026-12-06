// test/v021Hex.test.js — v0.2.1 六张海克斯：目录/数据层 + 备战侧效果 + 夜莺结算 + 多国外交政策。
// 战斗内效果（不朽赐福的致命拦截、战争交响曲的叠层、万象/无我的盟约归属）由各自的引擎测试覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getData, getVersionData } from '../server/data.js';
import { LOBBY_DEFAULT_VERSION, VERSIONS } from '../shared/versions.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE } from '../shared/constants.js';
import { HEX_CATALOG, HEX_IMPLEMENTED } from '../shared/hexCatalog.js';
import { HEX_LOGOS } from '../public/js/ui/hexLogos.js';
import { applyHexEffect, advanceHexEffects, onHexBondsActivated, settleHexNightingale, V21_ITEMS, V21_WUXIANG_EXCLUDED_BOND, subBondIdsOf, coreBondIdsOf } from '../server/match/hexEffects.js';
import { isShopItem } from '../server/sim/simdata.js';
import { morphBodyId } from '../server/match/player/morphShop.js';
import { readFileSync } from 'node:fs';

const log = { warn() {}, error() {} };
const card = name => HEX_CATALOG.find(c => c.name === name);
const V21_NAMES = ['夜莺', '不朽赐福', '战争交响曲', '万象', '无我', '多国外交政策'];

function fixture({ funds = 10, version = LOBBY_DEFAULT_VERSION, selection } = {}) {
  const data = getVersionData(version, { log });
  const modeId = Object.keys(data.config.modes).find(id => id.startsWith('mode_single'));
  const match = new Match({
    roomCode: 'TEST', mode: 'solo', difficulty: 'NORMAL', modeId, seed: 17,
    seats: [{ seat: 0, playerId: 'p1', name: '测试博士', isBot: false, connected: true }],
    globalSettings: { hexEnabled: true, hexRounds: [3], hexCustomEnabled: true },
    hexSelections: selection ? { p1: { 3: selection } } : undefined,
    scheduler: new VirtualScheduler(), clientCombat: false, botRehearsal: 0,
    data,
    send() {}, broadcast() {}, onEnd() {},
  });
  match.phase = PHASE.PREP;
  match.round = 3;
  const ps = match.players.get('p1');
  ps.funds = funds;
  ps.shop.level = 6;
  // 真实对局里盟约自选已完场（picked 非 null），否则 acquireChess 会按「选盟约前」早退
  match.bondChoice = { groups: [[], []], picked: 0 };
  return { match, ps };
}

test('v0.2.1 六条目录：品质、标签、互斥与图标齐备', () => {
  for (const name of V21_NAMES) {
    assert.ok(HEX_IMPLEMENTED.includes(name), `${name} 必须登记为已实装`);
    const c = card(name);
    assert.ok(c, `${name} 应在目录里`);
    assert.ok(!c.bond, `${name} 不绑定盟约，应走自绘图标`);
    assert.ok(HEX_LOGOS[name], `${name} 应有专属 Logo`);
  }
  assert.equal(card('夜莺').rarity, '金');
  assert.equal(card('不朽赐福').rarity, '金');
  for (const name of ['战争交响曲', '万象', '无我', '多国外交政策']) assert.equal(card(name).rarity, '彩');
  assert.deepEqual(card('万象').incompatibleWith, ['无我']);
  assert.deepEqual(card('无我').incompatibleWith, ['万象']);
  // 用户口径：万象排除调和，且文本必须写明
  assert.match(card('万象').effect, /不包括「调和」/);
});

test('万象 / 无我 两件装备：只能由海克斯获得，不进商店也不可进阶', () => {
  for (const [label, data] of [
    ['规程', getVersionData(LOBBY_DEFAULT_VERSION, { log })],
    ['默认', getData({ log })],
  ]) {
    const assets = (() => {
      try { return JSON.parse(readFileSync(new URL('../data/assets.json', import.meta.url), 'utf8')); }
      catch { return null; }
    })();
    for (const id of [V21_ITEMS.wuxiang, V21_ITEMS.wuwo]) {
      const rec = data.items[id];
      assert.ok(rec, `${label} 缺少 ${id}`);
      assert.equal(rec.itemType, 'EQUIP', label);
      assert.equal(rec.hideInShop, true, `${label} ${id} 应标 hideInShop`);
      assert.equal(rec.shopExcluded, true, `${label} ${id} 应标 shopExcluded`);
      assert.equal(rec.goldenId, null, `${label} ${id} 不可进阶`);
      assert.equal(rec.upgradeChessId, null, `${label} ${id} 不可进阶`);
      assert.equal(rec.mergeable, false, `${label} ${id} 不可合并`);
      assert.ok(!isShopItem(rec), `${label} ${id} 不应被当日商店收录`);
      if (assets) assert.ok(assets.items?.[rec.iconId], `${label} ${id} 的 iconId 应有图`);
    }
    assert.equal(data.items[V21_ITEMS.wuxiang].name, '万象');
    assert.equal(data.items[V21_ITEMS.wuwo].name, '无我');
  }
  // 主/副盟约的判定只认 isCore：调和必须在万象的排除名单之外
  const gdLike = {
    bondIds: ['yanShip', 'maniShip', 'preciShip'],
    bond: id => ({ yanShip: { isCore: true }, maniShip: { isCore: false }, preciShip: { isCore: false } }[id]),
  };
  assert.deepEqual(coreBondIdsOf(gdLike), ['yanShip']);
  // 万象的副盟约表由 bondsMeta 统一实现：排除调和，只留其余副盟约
  assert.deepEqual(subBondIdsOf(gdLike), ['preciShip']);
  assert.equal(V21_WUXIANG_EXCLUDED_BOND, 'maniShip');
});

test('夜莺 / 不朽赐福 选到即 +1 资金，战争交响曲 选到无立即效果', () => {
  const { match, ps } = fixture({ funds: 10 });
  try {
    assert.equal(applyHexEffect(match, ps, card('夜莺')).status, 'applied');
    assert.equal(ps.funds, 11);
    assert.equal(applyHexEffect(match, ps, card('不朽赐福')).status, 'applied');
    assert.equal(ps.funds, 12);
    assert.equal(applyHexEffect(match, ps, card('战争交响曲')).status, 'applied');
    assert.equal(ps.funds, 12);
  } finally { match.dispose(); }
});

test('万象 / 无我 选到即发对应装备，且不会重复发放', () => {
  const { match, ps } = fixture();
  try {
    assert.equal(applyHexEffect(match, ps, card('万象')).status, 'applied');
    const held = [...ps.hand, ...ps.temp].map(p => p?.id);
    assert.ok(held.includes(V21_ITEMS.wuxiang), '万象 应进手牌');
    const again = applyHexEffect(match, ps, card('万象'));
    assert.equal(again.duplicate, true);
    assert.equal([...ps.hand, ...ps.temp].filter(p => p?.id === V21_ITEMS.wuxiang).length, 1);
    assert.equal(applyHexEffect(match, ps, card('无我')).status, 'applied');
    assert.ok([...ps.hand, ...ps.temp].some(p => p?.id === V21_ITEMS.wuwo));
  } finally { match.dispose(); }
});

test('六个官方版本按专属装备可用性发放万象和无我，自选不可用时补足候选卡', () => {
  const supported = new Set(['act2autochess', 'act3autochess@V3_1', 'act3autochess@V3_1_1']);
  for (const { id: version } of VERSIONS) {
    for (const [selection, itemId] of [['万象', V21_ITEMS.wuxiang], ['无我', V21_ITEMS.wuwo]]) {
      const { match, ps } = fixture({ version, selection });
      const available = supported.has(version);
      const label = `${version} ${selection}`;
      try {
        assert.equal(match.hexPickAvailable(ps, card(selection)), available, label);
        assert.equal(match.openHexWindow(), true, label);
        const window = match.offerWin.at(-1);
        const options = window.options.get(ps.playerId);
        assert.equal(options.length, 3, label);
        if (available) {
          assert.equal(options[0].name, selection, label);
          assert.equal(match.applyHex(ps, window, 0), true, label);
          assert.ok([...ps.hand, ...ps.temp].some(piece => piece?.id === itemId), label);
        } else {
          assert.ok(options.every(option => option.name !== '万象' && option.name !== '无我'), label);
        }
      } finally { match.dispose(); }
    }
  }
});

test('多国外交政策：选到即发 2 名主盟约互不相同的干员', () => {
  const { match, ps } = fixture();
  try {
    const result = applyHexEffect(match, ps, card('多国外交政策'));
    assert.equal(result.status, 'applied', JSON.stringify(result));
    assert.equal(result.granted.length, 2);
    const coreOf = id => (ps.gd.chess(id)?.bonds || []).filter(b => ps.gd.bond(b)?.isCore === true);
    const ids = [...ps.hand, ...ps.temp].filter(p => p?.kind === 'chess').map(p => p.id);
    const picked = ps.gd.visibleChess.filter(id => ids.includes(id) || ids.includes(ps.gd.baseIdOf?.(id)))
      .filter(id => coreOf(id).length);
    if (picked.length >= 2) {
      assert.ok(coreOf(picked[0]).every(b => !coreOf(picked[1]).includes(b)), '两名干员的主盟约必须互不相同');
    }
  } finally { match.dispose(); }
});

test('多国外交政策：首次激活主盟约 → 变形同构体 + 该盟约的转职装备，每盟约只发一次', () => {
  const { match, ps } = fixture();
  try {
    ps.hexPicks = [{ name: '多国外交政策' }];
    const got = [];
    const real = ps.acquireItem.bind(ps);
    ps.acquireItem = (id, opts) => { got.push(id); return real(id, opts); };
    // 副盟约不触发
    assert.equal(onHexBondsActivated(match, ps, ['preciShip']), null);
    assert.deepEqual(got, []);
    assert.ok(onHexBondsActivated(match, ps, ['yanShip']), '主盟约应发奖');
    const body = morphBodyId(ps.gd);
    assert.ok(got.includes(body), '应包含变形同构体');
    const bondItem = Object.keys(ps.gd.raw.items).find((id) => {
      const rec = ps.gd.raw.items[id];
      return rec?.itemType === 'EQUIP' && !rec.isGolden && rec.giveBondId === 'yanShip' && !rec.canGiveBond;
    });
    if (bondItem) assert.ok(got.includes(bondItem), `应包含炎国转职装备 ${bondItem}`);
    const count = got.length;
    assert.equal(onHexBondsActivated(match, ps, ['yanShip']), null, '同一盟约不重复发');
    assert.equal(got.length, count);
  } finally { match.dispose(); }
});

test('多国外交政策：休整期 ≥5 主盟约时，场上干员与装备自动进阶且同一休整期只做一次', () => {
  const { match, ps } = fixture();
  try {
    ps.hexPicks = [{ name: '多国外交政策' }];
    const coreIds = ps.gd.bondIds.filter(id => ps.gd.bond(id)?.isCore === true).slice(0, 5);
    assert.equal(coreIds.length, 5, '数据里至少要有 5 个主盟约');
    ps.bonds = Object.fromEntries(coreIds.map(id => [id, { active: true }]));
    ps.recompute = () => {}; // 保住手工摆上的盟约状态
    const base = ps.gd.visibleChess.find(id => ps.gd.chess(id) && !ps.gd.chess(id).isGolden && ps.gd.goldenIdOf(id));
    assert.ok(base, '应能找到一个可精锐化的普通干员');
    const piece = ps.newPiece('chess', base, {});
    ps.board.set('9,5', piece);
    const upgradeable = Object.keys(ps.gd.raw.items).find(id => {
      const rec = ps.gd.raw.items[id];
      return rec?.itemType === 'EQUIP' && !rec.isGolden && rec.upgradeChessId && ps.gd.item(rec.upgradeChessId) && ps.m.itemPool.left(id) >= 1;
    });
    let item = null;
    if (upgradeable) { item = ps.newPiece('item', upgradeable, {}); piece.items = [item]; }
    const first = advanceHexEffects(match, ps, 'prepStart');
    const mine = first.find(r => r.name === '多国外交政策');
    assert.ok(mine, '应返回多国外交政策的结算结果');
    assert.equal(mine.upgradedChess, 1);
    assert.equal(ps.gd.isGolden(piece.id), true, '场上干员应进阶为精锐');
    if (item) assert.equal(mine.upgradedItems, 1);
    const second = advanceHexEffects(match, ps, 'prepStart');
    assert.ok(!second.some(r => r.name === '多国外交政策'), '同一休整期不重复进阶');
  } finally { match.dispose(); }
});

test('夜莺结算：每个存活单位 +2 层，只算已激活可叠层盟约，取最高与最低', () => {
  const calls = [];
  const gd = {
    bondIds: ['yanShip', 'victoriaShip', 'maniShip'],
    bond: id => ({
      yanShip: { isCore: true },
      victoriaShip: { isCore: true },
      maniShip: { isCore: false, noStack: true },
    }[id]),
  };
  const ps = {
    gd,
    hexPicks: [{ name: '夜莺' }],
    bonds: { yanShip: { active: true }, victoriaShip: { active: true }, maniShip: { active: true } },
    layers: { yanShip: 5, victoriaShip: 20, maniShip: 1 },
    addLayers(id, n) { calls.push([id, n]); return n; },
    dirty() {},
  };
  const result = settleHexNightingale(ps, { unitsEnd: [{ alive: true }, { alive: true }, { alive: false }] });
  assert.equal(result.alive, 2);
  assert.deepEqual(calls, [['victoriaShip', 4], ['yanShip', 4]]);
  // 战斗内累积的层数要参与「谁最高」
  const calls2 = [];
  const ps2 = {
    ...ps,
    addLayers(id, n) { calls2.push([id, n]); return n; },
  };
  settleHexNightingale(ps2, { unitsEnd: [{ alive: true }], layerGains: { yanShip: 40 } });
  assert.deepEqual(calls2, [['yanShip', 2], ['victoriaShip', 2]]);
  // 没有夜莺 / 没有存活单位 → 不结算
  assert.equal(settleHexNightingale({ ...ps, hexPicks: [] }, { unitsEnd: [{ alive: true }] }), null);
  assert.equal(settleHexNightingale(ps, { unitsEnd: [{ alive: false }] }), null);
});
