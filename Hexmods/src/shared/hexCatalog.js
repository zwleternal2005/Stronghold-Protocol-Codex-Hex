// 仅记录策划元数据；不表示效果或出现规则已经实装。
// 文案以《第一批海克斯池.xls》Sheet1 原文为准改写为完整可读句；数值与限制不得删改。
import { CEOBE_CARD, LATERANO_TWINS_CARD, LATERANO_TWINS_UNLOCK_AMMO, LATERANO_TWINS_ELITE_AMMO, LATERANO_TWINS_LUCKY_AMMO } from './diy.js';

export const LATERANO_TWINS_BULLETS_PER_LAYER = 2;
export const LATERANO_TWINS_ATK_PER_LAYER = 0.01;
export const LATERANO_TWINS_ASPD_PER_LAYER = 0.5;
export const LATERANO_TWINS_AMMO_PER_LAYER = 0.05;
export const LATERANO_TWINS_PIERCE_PER_BULLET = 0.0025;
export const LATERANO_TWINS_TRUE_PER_BULLET = 0.01;
export const YAN_SEASONS_SPRING_MULTIPLIER = 2;
export const YAN_SEASONS_REWARDS = Object.freeze([[35, '余'], [45, '黍'], [55, '夕']]);
export const CEOBE_DELIVERY_CARD = '订餐服务';
export const LONE_WOLF_CARD = '独行之狼';
export const LONE_WOLF_CHAR = 'char_140_whitew';
export const LONE_WOLF_DAMAGE = 40000;
export const LONE_WOLF_LAYERS = 150;

export const HEX_NATURAL_RULES = {
  bondTag: { offerIndex: 1, excludeDisabledBond: true },
  bondReinforcement: { requiredTags: ['盟约', '增援'], maxPerGame: 1 },
  fallbackOnly: '普通候选池耗尽时兜底',
  manualSelectionBypassesAppearanceRestrictions: true,
};

export const HEX_IMPLEMENTED = Object.freeze(['安慰奖', '低阶调香', '众志合一', '众志合一+', '众志合一++',
  '可露希尔的资金夹', '产能不足喵', '真的产能不足喵', '真的真的产能不足喵', '苟住', '真得苟住',
  '血多不疼', '一阶增援', '维多利亚的低级补给', '随机白银', '随机黄金', '人生切片', '小小运营下', '文火猛炖', '奇迹！', '真正的奇迹！',
  '真知灼见', '华尔街之狼', '不再孤独', '屠宰与手术', '愈合于铿锵战火',
  // v0.1.3 新增 22 条（银 6 / 金 10 / 彩 6）
  '再就业回执', '空装上阵', '备用电容', '热身完毕', '结阵', '坚定风采',
  '花到上头', '超前投资', '重奏之影', '余音护航', '偏科补课', '坚定风采+',
  '引火成书', '重锤回响', '背水一战', '海克斯装备集成',
  '越级调度', '技力传递', '少而精', '第四艺术', '名刀司命！', '花到上头++',
  '魔王冠冕', '深海倾灭', '斑斓炎之四时', LATERANO_TWINS_CARD, CEOBE_CARD,
  // v0.1.6 幸运刷新 4 条 + 风险经济 1 条
  '幸运币', '奇迹中的幸运', '量贩式幸运', '幸运儿！', '老实赚钱很枯燥吧',
  // v0.1.7 新增 19 条
  '身份证明', '身份证明+', '理财产品', '紧急调度', '紧急调度+', '兔兔的理财计划', '可露希尔的理财计划',
  '我打电话叫人了', '内部推荐', '定向寻访', '清仓大促销', '装备返现', '招募返现', '千变万化',
  '永不后退', '收割生命', '动能射击', '驱逐警戒', '下雨了',
  // v0.2.1 新增 6 条（金 2 / 彩 4）
  '夜莺', '不朽赐福', '战争交响曲', '万象', '无我', '多国外交政策', LONE_WOLF_CARD,
  CEOBE_DELIVERY_CARD]);

export const HEX_CATALOG = [
  { name: '一阶增援', rarity: '银', effect: '获得四张一阶干员。', tags: ['增援', '经济'] },
  { name: '维多利亚的低级补给', rarity: '银', effect: '获得全部一阶装备各一张。', tags: ['装备', '经济'] },
  { name: '可露希尔的资金夹', rarity: '银', effect: '获得 8 资金，以及 1 次免费刷新。', tags: ['经济'] },
  // 0.2.0：小队增援改为「按盟约取 1 / 2 / 3 阶干员各一张」，不再钉死三名具体干员（用户 2026-12-05 口径）。
  // squad.tiers 是这次的取人阶位；某阶在本局没有可用的该盟约干员时，改为补一张重复的（见 hexEffects.applySquad）。
  { name: '炎小队增援', rarity: '银', effect: '获得炎盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '炎', squad: { tiers: [1, 2, 3] } },
  { name: '阿戈尔小队增援', rarity: '银', effect: '获得阿戈尔盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '阿戈尔', squad: { tiers: [1, 2, 3] } },
  { name: '卡西米尔小队增援', rarity: '银', effect: '获得卡西米尔盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '卡西米尔', squad: { tiers: [1, 2, 3] } },
  { name: '莱塔尼亚小队增援', rarity: '银', effect: '获得莱塔尼亚盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '莱塔尼亚', squad: { tiers: [1, 2, 3] } },
  { name: '萨尔贡小队增援', rarity: '银', effect: '获得萨尔贡盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '萨尔贡', squad: { tiers: [1, 2, 3] } },
  { name: '维多利亚小队增援', rarity: '银', effect: '获得维多利亚盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '维多利亚', squad: { tiers: [1, 2, 3] } },
  { name: '乌萨斯小队增援', rarity: '银', effect: '获得乌萨斯盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '乌萨斯', squad: { tiers: [1, 2, 3] } },
  { name: '谢拉格小队增援', rarity: '银', effect: '获得谢拉格盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '谢拉格', squad: { tiers: [1, 2, 3] } },
  { name: '叙拉古小队增援', rarity: '银', effect: '获得叙拉古盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '叙拉古', squad: { tiers: [1, 2, 3] } },
  { name: '伊比利亚小队增援', rarity: '银', effect: '获得伊比利亚盟约 1、2、3 阶干员各一张；某阶无可用干员时以重复补足。', tags: ['盟约', '增援', '经济'], bond: '伊比利亚', squad: { tiers: [1, 2, 3] } },
  { name: '人生切片', rarity: '银', effect: '立即获得一张当前回合数 ÷ 2（向上取整）阶的干员；此后每个休整期开始时再获得一张，直到获得 6 阶干员后停止。', tags: ['增援', '经济'], natural: { maxRound: 3 } },
  { name: '小小运营下', rarity: '银', effect: '本回合未购买任何干员或装备时，下回合获得 1 资金与 1 次免费刷新。', tags: ['经济'], note: '每回合重新计算' },
  { name: '安慰奖', rarity: '银', effect: '获得 8 资金，全体干员攻击力 +1%。', tags: ['经济', '战斗'] },
  { name: '随机白银', rarity: '银', effect: '获得一个随机银色海克斯，并获得 3 资金。', tags: ['随机', '经济'] },
  { name: '低阶调香', rarity: '银', effect: '所有干员每秒恢复 0.2% 生命值。', tags: ['战斗', '治疗'] },
  { name: '众志合一', rarity: '银', effect: '场上每有一种已激活的盟约，全体干员获得 3% 攻击与生命加成，以及 0.5% 全能穿透。', tags: ['战斗'] },
  { name: '苟住', rarity: '银', effect: '获得 6 点玩家生命值。', tags: ['生存'] },
  { name: '产能不足喵', rarity: '银', effect: '获得 10 资金与 1 次免费刷新。欢迎进群赞助给作者充电喵。', tags: ['经济'], natural: { fallbackOnly: true } },
  { name: '再就业回执', rarity: '银', effect: '立即获得 1 资金。每个休整期首次出售干员时，获得 1 次免费刷新。', tags: ['经济'] },
  { name: '空装上阵', rarity: '银', effect: '每场战斗开始时，未携带任何装备的干员获得 10% 攻击力与 10% 最大生命加成，持续至本场战斗结束。', tags: ['战斗'] },
  { name: '备用电容', rarity: '银', effect: '每场战斗开始时，干员额外获得 6 点初始技力，不超过该技能的技力上限。', tags: ['战斗', '技力'] },
  { name: '热身完毕', rarity: '银', effect: '开战 12 秒后，仍存活的干员获得 15 点攻击速度，持续至本场战斗结束。', tags: ['战斗'] },
  { name: '结阵', rarity: '银', effect: '每场战斗开始时，所有相邻的干员获得 500 最大生命值、10% 防御加成。', tags: ['战斗'] },
  { name: '坚定风采', rarity: '银', effect: '每场战斗每名干员仅触发一次，干员生命首次低于 30% 时回复 50% 最大生命值血量。', tags: ['战斗', '治疗'] },
  { name: '奇迹！', rarity: '金', effect: '你始终视为激活奇迹盟约；每个休整期开始时获得 5 层奇迹层数。', tags: ['盟约', '经济'], bond: '奇迹', incompatibleWith: ['真正的奇迹！'], bondChanges: { bondId: 'miraShip', effects: [{ effect: '始终视为激活奇迹盟约；每个休整期开始时获得 5 层奇迹层数。' }] } },
  { name: '真知灼见', rarity: '金', effect: '获得渡桥、空弦各一张。你的远见每累计 10 层时，保留原有的 2 资金奖励，并额外使全体干员攻击力 +2%。', tags: ['盟约', '战力'], bond: '远见' },
  { name: '不再孤独', rarity: '金', effect: '获得一张独行干员（不超过当前调度中心等级）；你的独行对全体友方干员生效。', tags: ['盟约', '战力'], bond: '独行', bondChanges: { bondId: 'soloShip', effects: [{ effect: '独行效果对全体友方干员生效。' }] } },
  { name: LONE_WOLF_CARD, rarity: '金', bond: '叙拉古', logo: true, tags: ['盟约', '战斗'],
    effect: `获得 1 张精锐拉普兰德。当你的拉普兰德累计造成 ${LONE_WOLF_DAMAGE.toLocaleString('en-US')} 点伤害，且已激活的叙拉古达到 ${LONE_WOLF_LAYERS} 层时，拉普兰德转化为精锐荒芜拉普兰德。转化不触发精锐化奖励。` },
  { name: '屠宰与手术', rarity: '金', effect: '获得两张精准干员（不超过当前盟约等级）。你的精准干员造成的伤害视为弱点伤害；若已能造成弱点伤害，则额外造成该次结算伤害 10% 的真实伤害。', tags: ['盟约', '战力'], bond: '精准', bondChanges: { bondId: 'preciShip', effects: [{ effect: '精准干员造成的伤害视为弱点伤害；已有弱点伤害时，额外造成该次结算伤害 10% 的真实伤害。' }] } },
  { name: '愈合于铿锵战火', rarity: '金', effect: '始终视为激活聚合的 2 人效果。聚合新增 6 人效果：实际达到 6 人时，全体友军阻挡数 +2、攻击力 +20%；全体敌人攻速 -10%，并获得 10% 脆弱。', tags: ['盟约', '战斗'], bond: '聚合', largeBond: true,
    bondChanges: { bondId: 'docShip', thresholds: [6], effects: [{ effect: '始终视为激活聚合的 2 人效果。' }, { threshold: 6, effect: '实际达到 6 人时，全体友军阻挡数 +2、攻击力 +20%；全体敌人攻速 -10%，承受伤害 +10%。' }] } }, 
  { name: '随机黄金', rarity: '金', effect: '获得一个随机金色海克斯，并获得 6 资金。', tags: ['随机', '经济'] },
  { name: '众志合一+', rarity: '金', effect: '场上每有一种已激活的盟约，全体干员获得 5% 攻击与生命加成，以及 1% 全能穿透。', tags: ['战斗'] },
  { name: '真得苟住', rarity: '金', effect: '获得 11 点玩家生命值。', tags: ['生存'] },
  { name: '真的产能不足喵', rarity: '金', effect: '获得 15 资金与 2 次免费刷新。欢迎进群赞助给作者充电喵。', tags: ['经济'], natural: { fallbackOnly: true } },
  { name: '花到上头', rarity: '金', effect: '出售干员时不再获得资金。每个休整期开始时获得 3 资金和 1 次免费刷新。', tags: ['经济'], incompatibleWith: ['花到上头++'] },
  { name: '超前投资', rarity: '金', effect: '立即获得 3 资金。失去当前所有资金，两回合后获得失去资金的 3 倍。', tags: ['经济'] },
  { name: '重奏之影', rarity: '金', effect: '你下 2 次精锐化时额外选择一次精锐化奖励。', tags: ['经济', '战力'] },
  { name: '余音护航', rarity: '金', effect: '干员释放技能时获得技力条 × 100 的护盾值，可叠加，持续到战斗结束。', tags: ['战斗'] },
  { name: '偏科补课', rarity: '金', effect: '每个休整期结束时，层数最低的一个已激活且可叠层的盟约获得 8 层。若并列，按固定顺序仅选择一个。', tags: ['盟约', '叠层'] },
  { name: '坚定风采+', rarity: '金', effect: '每场战斗每名干员仅触发一次，生命首次低于 30% 时回复 80% 最大生命值，并减伤 20% 持续 3 秒。', tags: ['战斗', '治疗'] },
  { name: '引火成书', rarity: '金', effect: '战斗开始时若炎盟约已激活，每名炎干员本场首次开启主动技能时，为炎增加 5 层。获得至多两个不同的炎干员（不超过当前调度中心等级，候选不足时按实际数量发放）。', tags: ['盟约', '战力'], bond: '炎', logo: true },
  { name: '重锤回响', rarity: '金', effect: '你的维多利亚盟约每通过新的 25 层里程碑实际发放一件维多利亚装备时，额外获得 5 资金；每回合最多 3 次。获得两个不同的维多利亚干员（不超过当前调度中心等级）。', tags: ['盟约', '经济'], bond: '维多利亚', logo: true },
  { name: '背水一战', rarity: '金', effect: '每场战斗开始时，若你的玩家生命不高于本局初始生命的 50%，干员获得 25% 攻击力与 25% 最大生命加成，持续至本场战斗结束。', tags: ['战斗', '生存'] },
  { name: '海克斯装备集成', rarity: '金', effect: '每场战斗开始时，携带至少 2 件装备的干员获得 20% 攻击力与 15% 最大生命加成，持续至本场战斗结束。', tags: ['战斗', '装备'] },
  { name: '华尔街之狼', rarity: '彩', effect: '你始终视为激活投资人盟约并已到达 100 层（二阶段），但每回合获得的资金固定减少 2。', tags: ['盟约', '经济'], bond: '投资人', bondChanges: { bondId: 'investShip', effects: [{ effect: '始终视为激活投资人盟约的 100 层（二阶段）效果；每回合获得的资金固定减少 2。' }] } },
  { name: '文火猛炖', rarity: '彩', effect: '每回合获得 6 资金；3 回合后，将当前回合数 ×15 的总层数分配到所有已激活的盟约上。', tags: ['经济', '叠层'] },
  { name: '真正的奇迹！', rarity: '彩', effect: '你始终视为激活奇迹盟约；每个休整期开始时获得 5 × 当前回合数的奇迹层数。', tags: ['盟约', '经济'], bond: '奇迹', incompatibleWith: ['奇迹！'], bondChanges: { bondId: 'miraShip', effects: [{ effect: '始终视为激活奇迹盟约；每个休整期开始时获得 5 × 当前回合数的奇迹层数。' }] } },
  { name: '众志合一++', rarity: '彩', effect: '立即获得 2 名盟约各不相同的干员（不超过当前调度中心等级）；场上每有一种已激活的盟约，全体干员获得 7% 攻击与生命加成，以及 1.5% 全能穿透。', tags: ['战斗'] },
  { name: '血多不疼', rarity: '彩', effect: '获得 30 点玩家生命值。', tags: ['生存'] },
  { name: '真的真的产能不足喵', rarity: '彩', effect: '获得 20 资金与 4 次免费刷新。欢迎进群赞助给作者充电喵。', tags: ['经济'], natural: { fallbackOnly: true } },
  { name: '越级调度', rarity: '彩', effect: '立即将调度中心提升 1 级，并获得 3 次免费幸运刷新。若已达到 6 级，则改为获得 15 资金与 5 次免费幸运刷新。', tags: ['经济'] },
  { name: '技力传递', rarity: '彩', effect: '干员开启主动技能时，使一名未开启技能的干员获得 5 点技力，优先选择技力充满比例最低者。', tags: ['战斗', '技力'] },
  { name: '少而精', rarity: '彩', effect: '每场战斗开始时，若干员不超过 5 名（不含召唤物、装置），这些干员获得 160% 攻击力、160% 最大生命、40 点攻击速度与 4 点阻挡数，持续至本场战斗结束。', tags: ['战斗'] },
  { name: '第四艺术', rarity: '金', effect: '立即获得 4 名 4 阶干员；干员每完成第 4 次对敌普攻，额外对主目标及其相邻格内最近的另一个敌人各造成相当于自身攻击力 44% 的法术伤害。', tags: ['战斗'] },
  { name: '名刀司命！', rarity: '彩', effect: '本局首次普通战斗结算扣血将淘汰时，改为保留 1 点玩家生命，并在下个休整期获得 12 资金与 2 次免费幸运刷新。全体干员获得 80% 全属性加成。', tags: ['生存', '战斗'] },
  { name: '花到上头++', rarity: '彩', effect: '出售干员时不再获得资金。每个休整期开始时获得 8 资金和 2 次免费刷新。与「花到上头」互斥。', tags: ['经济'], incompatibleWith: ['花到上头'] },
  { name: '魔王冠冕', rarity: '彩', effect: '干员获得 1 点阻挡数，并获得 50% 全属性提升。每次完美作战使该提升额外 +3%，非完美作战则 -2%；加成无上限，最低 15%。', tags: ['战斗'],
    note: '全属性指攻击力、防御力、最大生命与法术抗性；仅自己的普通战斗计入增减，Boss 战与联合/联防不计。' },
  { name: '深海倾灭', rarity: '彩', presentation: 'mythic', largeBond: true, logo: true, bond: '阿戈尔', tags: ['盟约', '战斗', '经济', '装备'],
    effect: '每个休整阶段开始时获得 1 名原生阿戈尔干员，不超过当前调度中心等级，不含转化干员；调度中心达到 6 级时，一次性获得阿戈尔重刃与变形同构体。阿戈尔盟约新增 9/12 人效果。9 人：阿戈尔盟约提供的生命加成同时提供相同百分比的攻击力加成；阿戈尔干员击倒非阿戈尔干员时，使其永久追加阿戈尔盟约。12 人：阿戈尔干员每次击倒目标，永久获得目标击倒前 1% 全属性，不分敌我。',
    note: '神话属于彩色品质。干员奖励从获得后的下一个休整阶段开始，按获得时的调度中心等级封顶；已达 6 级时选取立即获得装备。转化保留原盟约与所属阵营。全属性指攻击力、防御力、最大生命与法术抗性；成长立即生效，精锐合并累计继承。仅在干员所属的普通战斗生效，联合、联防与首领战不生效。',
    bondChanges: { bondId: 'egirShip', thresholds: [9, 12], effects: [
      { effect: '每个休整阶段开始时获得 1 名原生阿戈尔干员，不超过当前调度中心等级；调度中心达到 6 级时，一次性获得阿戈尔重刃与变形同构体。' },
      { threshold: 9, effect: '阿戈尔盟约的生命加成同时提供相同百分比攻击力加成。阿戈尔干员击倒非阿戈尔干员时，使其永久追加阿戈尔盟约，保留原盟约与所属阵营。' },
      { threshold: 12, effect: '阿戈尔干员每次击倒目标，立即且永久获得目标击倒前攻击力、防御力、最大生命与法术抗性的 1%，不分敌我。' },
    ] } },
  { name: '斑斓炎之四时', rarity: '彩', presentation: 'mythic', largeBond: true, logo: true, bond: '炎', tags: ['盟约', '战斗', '经济'],
    effect: `解锁四时盟约，立即获得 1 张精英化重岳。每个休整期开始时，获得 1 张品阶不超过调度中心等级的原生炎干员。部署不同的四时干员，依次开启四档效果。\n1 人 · 初春：休整期结束时，获得场上炎干员数量 × 已激活的四时档数 × ${YAN_SEASONS_SPRING_MULTIPLIER} 层炎。\n2 人 · 仲夏：炎干员直接攻击或技能造成伤害时，追加相当于攻击力 10% 的真实伤害，四时干员的倍率为 25%。\n3 人 · 季秋：炎干员的物理和法术伤害转为弱点伤害，获得 5% 全能穿透。\n4 人 · 暮冬：场上同时达到 9 炎时，敌人的不同元素伤害条可独立积累、爆发和冷却。`,
    note: `重岳为专属 3 阶干员，固定三技能「我无」，同时拥有炎与四时。每有 4 层炎，重岳获得 2 点攻击速度和 1% 攻击力。重岳在本局累计击倒 ${YAN_SEASONS_REWARDS.map(([kills]) => kills).join('、')} 名敌人时，依次获得余、黍、夕；${YAN_SEASONS_REWARDS.at(-1)[0]} 击杀任务结算时，重岳升为 7 阶。重岳不会进入牌库，出售后本局最多激活季秋。四时只计场上不同名的余、黍、夕、重岳。与策略「望」互斥。` },
  { name: LATERANO_TWINS_CARD, rarity: '彩', presentation: 'mythic', largeBond: true, bond: LATERANO_TWINS_CARD, tags: ['盟约', '战斗', '幸运刷新'],
    effect: `获得 1 张蕾缪安。你的蕾缪安加入拉特兰双星，她在本局实耗 ${LATERANO_TWINS_UNLOCK_AMMO} 发弹药后，获得 1 张专属 7 阶新约能天使，每局一次。\n每层拉特兰双星为两名成员提供 ${LATERANO_TWINS_ATK_PER_LAYER * 100}% 攻击力、${LATERANO_TWINS_ASPD_PER_LAYER} 点攻速和 ${LATERANO_TWINS_AMMO_PER_LAYER * 100}% 开技弹量。\n1 人：你的干员每实耗 ${LATERANO_TWINS_BULLETS_PER_LAYER} 发弹药，获得 1 层拉特兰双星。\n2 人：蕾缪安每实耗 1 发，使新约能天使本场获得 ${LATERANO_TWINS_PIERCE_PER_BULLET * 100}% 全能穿透；新约能天使每实耗 1 发，使蕾缪安本场追加相当于该次伤害 ${LATERANO_TWINS_TRUE_PER_BULLET * 100}% 的真实伤害。`,
    note: `新约能天使拥有拉特兰双星、精准和灵巧，固定三技能。她在本局实耗 ${LATERANO_TWINS_ELITE_AMMO} 发后原位精锐化，每实耗 ${LATERANO_TWINS_LUCKY_AMMO} 发在下个休整期开始时获得 1 次幸运刷新。双星战斗效果和弹药累计均在本方普通战斗生效。` },
  // ── v0.1.6 幸运刷新（表现层 presentation: 'lucky'，图标带四叶草、选择框绿色发光）──
  // 幸运刷新的具体结果不在任何文案中公示（用户 2026-11-21 口径），这里只写「幸运刷新」四个字。
  { name: '幸运币', rarity: '银', effect: '获得一次幸运刷新；2 回合后再次获得一次。', tags: ['幸运刷新', '经济'], presentation: 'lucky' },
  { name: '奇迹中的幸运', rarity: '金', effect: '你的免费刷新有 16.6% 的概率变成幸运刷新。获得一次幸运刷新与 5 次免费刷新。', tags: ['幸运刷新', '经济'], presentation: 'lucky', logo: true },
  { name: '量贩式幸运', rarity: '金', effect: '你的刷新费用 +1。每次刷新有 15% 的概率变成幸运刷新；若本次刷新没有触发，概率提高 10%，触发后重置。', tags: ['幸运刷新', '经济'], presentation: 'lucky' },
  { name: '幸运儿！', rarity: '彩', effect: '立即获得 4 资金；每个休整阶段，你的前三次刷新都是幸运刷新。', tags: ['幸运刷新', '经济'], presentation: 'lucky' },
  // v0.1.6 风险经济
  { name: '老实赚钱很枯燥吧', rarity: '金', tags: ['经济', '风险'],
    effect: '每个休整期开始时获得一个驮兽储蓄罐；你的驮兽储蓄罐获得的资金变为 -10~20（精锐化为 -30~50）。每个休整期首次刷新时，你的商店里必定刷新出 5 个售价为 0 的驮兽储蓄罐。你的资金现在可以是负数（最多 -30，超过则扣除等量目标生命值）；负数的资金不可用于提升调度中心等级。' },
  // ── v0.1.7 新增 19 条（银 3 / 金 11 / 彩 6）───────────────────────────────
  { name: '身份证明', rarity: '银', tags: ['叠层'], effect: '每个休整期开始时获得 1 个随身身份牌。', incompatibleWith: ['身份证明+'] },
  { name: '身份证明+', rarity: '金', tags: ['叠层'], effect: '每个休整期开始时获得 1 个进阶随身身份牌。', incompatibleWith: ['身份证明'] },
  { name: '理财产品', rarity: '银', tags: ['经济'], effect: '休整期开始时，若你还有上回合没用完的资金，获得 1 个盟约之币。', natural: { maxRound: 3 } },
  { name: '紧急调度', rarity: '银', tags: ['经济'], effect: '立即获得 1 个紧急调度券；之后每 2 个回合，在休整期开始时获得 1 个紧急调度券。', incompatibleWith: ['紧急调度+'] },
  { name: '紧急调度+', rarity: '金', tags: ['经济'], effect: '立即获得 1 个进阶紧急调度券；之后每 2 个回合，在休整期开始时获得 1 个进阶紧急调度券。', incompatibleWith: ['紧急调度'] },
  { name: '兔兔的理财计划', rarity: '金', tags: ['经济'], effect: '立即获得 1 个进阶精打细算玩偶；当你拥有 50 资金时，再次获得 1 个进阶精打细算玩偶（每局一次）。' },
  { name: '可露希尔的理财计划', rarity: '金', tags: ['经济'], effect: '立即获得 1 个进阶见钱眼开玩偶；你的休整期结束时若刚好剩余 1 资金，再次获得 1 个进阶见钱眼开玩偶。' },
  { name: '我打电话叫人了', rarity: '金', tags: ['经济'], effect: '立即获得 1 个进阶简易通讯机；每当一名干员进阶时，再次获得 1 个进阶简易通讯机。' },
  { name: '内部推荐', rarity: '金', tags: ['叠层'], effect: '立即获得 4 资金；你没有装备的干员视为装备 2 个进阶卫戍推荐信。' },
  { name: '定向寻访', rarity: '彩', tags: ['经济'], effect: '立即获得 4 资金和 1 个寻呼模块；每个休整阶段开始时获得 1 个寻呼模块。' },
  { name: '清仓大促销', rarity: '彩', tags: ['经济'], effect: '立即获得 4 资金与 1 个进阶一次性促销券；商店和转职商店中的装备价格 -1。' },
  { name: '装备返现', rarity: '金', tags: ['经济'], effect: '每回合首次购买装备时免费；装备进阶时获得 2 资金。' },
  { name: '招募返现', rarity: '金', tags: ['经济'], effect: '每回合首次购买干员时免费；干员进阶时获得 2 资金。' },
  { name: '千变万化', rarity: '金', tags: ['特殊'], effect: '每当你升级调度中心等级时，获得 1 个投机骰子。' },
  { name: '永不后退', rarity: '金', tags: ['装备'], effect: '获得 1 个不退者力场和 1 个不退者之盾。' },
  { name: '收割生命', rarity: '金', tags: ['装备'], effect: '获得 1 个汲取者之喙和 1 个汲取者之心。' },
  { name: '动能射击', rarity: '金', tags: ['装备'], effect: '获得 1 个动能加速器和 1 个动能单手弩。' },
  { name: '驱逐警戒', rarity: '金', tags: ['装备'], effect: '获得 1 个驱逐者瓦斯和 1 个驱逐者防暴装备。' },
  { name: '下雨了', rarity: '彩', tags: ['装备', '盟约'], bond: '卡西米尔', effect: '获得 1 张进阶玛恩纳、1 个天马之盔和 1 把天马之枪。' },
  // ── v0.2.1 新增 6 条（金 2 / 彩 4）──────────────────────────────────────
  { name: '夜莺', rarity: '金', tags: ['叠层'],
    effect: '立即获得 1 资金。战斗结束时，每有一个存活的友方单位，使当前层数最多的盟约与层数最少的盟约各增加 2 层（只计已激活的盟约；并列时取标识序号靠前者）。' },
  { name: '不朽赐福', rarity: '金', tags: ['战力'],
    effect: '立即获得 1 资金。友方干员受到致命伤害时不会死亡，保留 1 点生命值持续 3.5 秒，持续时间内获得隐匿。每场战斗中每名干员限触发一次。' },
  { name: '战争交响曲', rarity: '彩', tags: ['战力'],
    effect: '友方干员每次攻击时获得 1% 攻击力加成与 0.25% 全能穿透，可无限叠加直到本场战斗结束。' },
  { name: '万象', rarity: '彩', tags: ['特殊'],
    effect: '获得 1 件「万象」：携带者视为拥有全部副盟约（包括本局被禁用的盟约，不包括「调和」）。与「无我」互斥（自选亦不可同时出现）。此装备只能由本海克斯获得。',
    incompatibleWith: ['无我'] },
  { name: '无我', rarity: '彩', tags: ['特殊'],
    effect: '获得 1 件「无我」：携带者不再视为拥有任何盟约。与「万象」互斥（自选亦不可同时出现）。此装备只能由本海克斯获得。',
    incompatibleWith: ['万象'] },
  { name: '多国外交政策', rarity: '彩', tags: ['特殊'],
    effect: '获得 2 名主盟约互不相同的干员（品阶不超过调度中心等级）；你每首次激活一个主盟约时，获得 1 个变形同构体和 1 件对应盟约的转职装备。休整期开始时若你已激活至少 5 个主盟约，将场上所有干员与装备进阶。' },
  { name: CEOBE_CARD, rarity: '彩', logo: true, tags: ['特殊'], effect: '获得一张刻俄伯。' },
  { name: CEOBE_DELIVERY_CARD, rarity: '金', tags: ['经济'],
    effect: '立即获得 1 份随机食物，之后每个休整期开始时再获得 1 份。食物阶数为当前回合数的一半（向上取整，最低 1 阶，最高 6 阶）。' },
];

/** 名称 → 盟约图标文件名（public/assets/bond/<file>.png）。
 *  聚合在数据层使用内部键 docShip，此处按美术资源对应。 */
export const HEX_BOND_ICON = {
  炎: 'yanShip', 阿戈尔: 'egirShip', 卡西米尔: 'kazimierzShip', 莱塔尼亚: 'lethaniaShip',
  萨尔贡: 'sargonShip', 维多利亚: 'victoriaShip', 乌萨斯: 'ursusShip', 谢拉格: 'kjeragShip',
  叙拉古: 'siracusaShip', 伊比利亚: 'iberiaShip',
  奇迹: 'miraShip', 远见: 'visiShip', 独行: 'soloShip', 精准: 'preciShip',
  聚合: 'docShip', 投资人: 'investShip', [LATERANO_TWINS_CARD]: 'lateranoShip',
};

/** v0.2.5 本轮平衡调整配色：强化为红色，削弱为绿色。 */
export const HEX_BALANCE = Object.freeze({
  '少而精': { kind: 'buff' },
  '幸运儿！': { kind: 'buff' },
  '内部推荐': { kind: 'nerf' },
  '定向寻访': { kind: 'buff' },
  '清仓大促销': { kind: 'buff' },
  '第四艺术': { kind: 'nerf' },
  '魔王冠冕': { kind: 'buff' },
  '名刀司命！': { kind: 'buff' },
});

export const HEX_BY_NAME = new Map(HEX_CATALOG.map(entry => [entry.name, entry]));

/** 盟约卡是否被发放规则锁死：只在第 1 次发放出现。
 *  0.1.7：不再因「本局禁用盟约」锁卡——被禁用的盟约也要能被海克斯正常点亮（用户口径）。
 *  发放（drawHex）与赠予（eligibleGift）共用此判据，不要各自复制条件。 */
export function hexBondCardBlocked(entry, offerIndex) {
  if (!entry.tags?.includes('盟约')) return false;
  return offerIndex !== 1;
}
