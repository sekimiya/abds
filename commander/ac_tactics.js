/*
 * アーセナルコマンダー(AC)版 戦術マップの計算部分(画面に依存しない)。
 * カードデータ(commander/data/card_details.json)からユニットとコマンダーを作り、
 * デッキコードの読み取り、プリセットデッキ、ダメージの推定を行う。
 * ブラウザでは window.AcTactics、Node では require で使える(テスト用)。
 *
 * 数値はほぼ推定。公式に出ているのは ATK / HP、コスト上限25、勝利ポイント(戦艦へのダメージx1、
 * コマンダー撃破500、拠点防衛300、ユニット撃破200)、タイプの有利不利(殲滅>防衛>制圧、制圧は拠点/戦艦に強い、コマンダーは無し)だけ。
 * 色一致ボーナスは「倍率」とだけ公式に出ていて値は非公開。動画のHP表示から「一致1枚ごとに+4%」と推定(画面で変えられる)。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AcTactics = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const P = {
    COST_MAX: 25,
    TIME_LIMIT: 180,          // 推定(公式の画面写真で170の時点がある)
    WIN_POINT: 5000,
    POINT: { shipDamage: 1, commander: 500, unit: 200, baseDefend: 300, baseCapture: 300, baseBombard: 300 },
    DAMAGE_PER_ATK: 0.18,     // 通常攻撃1発 = ATK x これ(ABの戦術マップと同じ仮の値)
    ATTACK_INTERVAL: 1.6,     // 秒(仮)
    SP_DAMAGE_PER_POWER: 0.06, // 戦術技 = 威力 x これ(仮)
    ABILITY_MULT: 1.5,        // 攻撃するMSアビリティ = 通常攻撃1発 x これ(仮)
    TYPE_ADV: 1.5, TYPE_DISADV: 0.75,
    STRUCT_DAMAGE: 0.25,      // ユニット→拠点/戦艦(仮)
    SUPPRESS_STRUCT: 1.5,     // 制圧の拠点/戦艦へのダメージ(仮)
    DEFENDED_STRUCT: 0.3,     // 防衛ユニットが守っている拠点/戦艦(仮)
    // 射程(戦場の幅=1 に対する距離。カードに射程の数値が無いので種類ごとの推定)
    REACH: { '遠距離': 0.16, '近距離': 0.07 },
    SHAPE_REACH: { '単体遠距離': 0.18, '単体近距離': 0.08, '直線': 0.24, '円間接': 0.2, '半円': 0.1, '円自身中心': 0.12, '扇': 0.12 },
    AREA_RADIUS: 0.07,        // 円間接の範囲の半径(仮)
    LINE_WIDTH: 0.04,         // 直線の幅(仮)
    UNIT_HP_MULT: 1,
  };

  const TYPE_ADV_OF = { '殲滅': '防衛', '防衛': '制圧' }; // 制圧はユニットではなく拠点/戦艦に強い(ABと同じ)
  const COLOR_HEX = { '赤': '#ff5470', '緑': '#3ddc84', '青': '#4aa3ff' };

  // オープンβのプリセット(公式「遊び方」のコマンダーごとのMS一覧。PLは同じ作品のものを組み合わせた)
  const PRESETS = [
    { id: 'gq', label: 'GQuuuuuuX(赤)', cmd: 'TEST-001',
      cards: ['TEST-006', 'TEST-007', 'TEST-008', 'TEST-009', 'TEST-010', 'TEST-021', 'TEST-022', 'TEST-023', 'TEST-024', 'TEST-025'] },
    { id: 'sf', label: 'ストライクフリーダム(赤緑)', cmd: 'TEST-002',
      cards: ['TEST-004', 'TEST-005', 'TEST-011', 'TEST-012', 'TEST-013', 'TEST-019', 'TEST-020', 'TEST-026', 'TEST-027', 'TEST-028'] },
    { id: 'nu', label: 'νガンダム(青)', cmd: 'TEST-003',
      cards: ['TEST-014', 'TEST-015', 'TEST-016', 'TEST-017', 'TEST-018', 'TEST-029', 'TEST-030', 'TEST-031', 'TEST-032', 'TEST-033'] },
  ];

  const toInt = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };

  // デッキコード(デッキシミュと同じ): base64(カンマ区切り)。0-4=MS、5-9=PL、10/11=空、12=コマンダー
  function parseDeckCode(code) {
    if (!code) return null;
    let s = String(code).trim();
    const hash = s.indexOf('#');
    if (hash >= 0) s = s.slice(hash + 1);
    s = s.split('&')[0];
    let parts;
    try {
      const raw = typeof atob === 'function' ? atob(decodeURIComponent(s)) : Buffer.from(decodeURIComponent(s), 'base64').toString('binary');
      const txt = decodeURIComponent(escape(raw));
      parts = txt.split(',');
    } catch (e) { return null; }
    if (parts.length < 10) return null;
    return { cards: parts.slice(0, 10).map((x) => x.trim()), cmd: (parts[12] || '').trim() || null };
  }
  function encodeDeckCode(cards, cmd) {
    const arr = cards.slice(0, 10).concat(['', '', cmd || '']);
    const txt = unescape(encodeURIComponent(arr.join(',')));
    return typeof btoa === 'function' ? btoa(txt) : Buffer.from(txt, 'binary').toString('base64');
  }

  function shapeReach(shape, msCategory) {
    if (shape && P.SHAPE_REACH[shape] != null) return P.SHAPE_REACH[shape];
    return P.REACH[msCategory] || P.REACH['遠距離'];
  }

  function parseAbility(ab, msCategory) {
    if (!ab || !ab.name) return null;
    const desc = ab.description || '';
    const sec = desc.match(/(\d+)秒/);
    return {
      name: ab.name, cost: ab.cost == null ? null : toInt(ab.cost), activation: ab.activation || '', target: ab.target || '', shape: ab.shape || '',
      description: desc, auto: /出撃時/.test(ab.activation || ''),
      damage: /攻撃を行|ダメージを与え/.test(desc),
      reach: shapeReach(ab.shape, msCategory),
      duration: sec ? +sec[1] : 15,
      buffs: parseBuffs(desc, ab.target || ''),
    };
  }

  function parseSP(sp, msCategory) {
    if (!sp || !sp.name) return null;
    return {
      name: sp.name, cost: toInt(sp.sp_cost) || 2, power: toInt(sp.power), target: sp.target || '', shape: sp.shape || '', description: sp.description || '',
      reach: shapeReach(sp.shape, msCategory),
      kind: /貫通|直線/.test((sp.target || '') + (sp.shape || '')) ? 'line' : /範囲|円/.test((sp.target || '') + (sp.shape || '')) ? 'area' : 'single',
      buffs: parseBuffs(sp.description || '', sp.target || ''),
    };
  }

  // 効果文から強化/弱体を読む(読めないものは無し)。[攻撃力][移動速度]のような角括弧の書き方
  const STAT_WORD = { '攻撃力': 'atk', 'ATK': 'atk', '移動速度': 'speed', '被ダメージ': 'guard', 'SP威力': 'sp' };
  function parseBuffs(desc, target) {
    const out = [];
    const t = String(desc || '');
    const enemy = /敵/.test(target) || /敵ユニット|範囲内の敵/.test(t);
    const scope = /味方コマンダー/.test(t) ? 'commander' : /範囲内の味方|周囲の味方|全味方|味方ユニット/.test(t) ? 'allies' : /自身/.test(t) ? 'self' : enemy ? 'hit' : 'self';
    for (const m of t.matchAll(/((?:\[[^\]]+\])+)を?(小|中|大)?(アップ|ダウン)/g)) {
      const size = { '小': 1.1, '中': 1.2, '大': 1.3, '': 1.15 }[m[2] || ''];
      for (const w of m[1].matchAll(/\[([^\]]+)\]/g)) {
        const stat = STAT_WORD[w[1]];
        if (!stat) continue;
        const down = m[3] === 'ダウン';
        out.push({ stat, mult: down ? 1 / size : size, scope: down && scope === 'self' ? 'hit' : scope });
      }
    }
    if (/被ダメージを?(少し|大きく)?軽減/.test(t)) out.push({ stat: 'guard', mult: 0.75, scope: /味方コマンダー/.test(t) ? 'commander' : /範囲内の味方|周囲の味方/.test(t) ? 'allies' : 'self' });
    if (/被ダメージアップ/.test(t)) out.push({ stat: 'guard', mult: 1.2, scope: 'hit' });
    return out;
  }

  /**
   * デッキ(10枚+コマンダー)からユニット5体とコマンダーを作る。
   * details: 番号 → card_details のエントリ(ocr_data を持つ)
   * perCard: 色一致ボーナス。コマンダーと色が一致したカード1枚ごとに ATK/HP を +perCard(デッキ全体に掛かる)。
   *   動画のHP表示(白いガンダム+シャア: カード合計510 → 714 = x1.40、全10枚一致のGQプリセット)から 0.04 と推定。
   *   値は非公開なので推定。ATK にも掛かるかは未確認
   */
  function buildDeck(cards, cmdNumber, details, perCard) {
    const get = (n) => (n && details[n] && details[n].ocr_data) || null;
    const cmdO = get(cmdNumber);
    const cmdColors = (cmdO && (cmdO.colors || cmdO.color)) || [];
    const matched = cards.slice(0, 10).filter((n) => { const o = get(n); return o && ((o.colors || o.color) || []).some((c) => cmdColors.includes(c)); }).length;
    const mult = 1 + (perCard == null ? 0.04 : perCard) * matched;
    const units = [];
    for (let i = 0; i < 5; i++) {
      const ms = get(cards[i]), pl = get(cards[i + 5]);
      if (!ms && !pl) continue;
      const msColors = (ms && (ms.colors || ms.color)) || [], plColors = (pl && (pl.colors || pl.color)) || [];
      const msHit = msColors.some((c) => cmdColors.includes(c)), plHit = plColors.some((c) => cmdColors.includes(c));
      const stat = (k) => Math.round((toInt(ms && ms.stats && ms.stats[k]) + toInt(pl && pl.stats && pl.stats[k])) * mult);
      const msCategory = (ms && ms.category) || '遠距離';
      units.push({
        slot: i,
        msNumber: cards[i] || null, plNumber: cards[i + 5] || null,
        msName: (ms && ms.name) || '', plName: (pl && pl.name) || '',
        ptype: pl && ['殲滅', '制圧', '防衛'].includes(pl.category) ? pl.category : '殲滅',
        msCategory,
        cost: toInt(ms && ms.cost) + toInt(pl && pl.cost),
        colors: Array.from(new Set(msColors.concat(plColors))),
        colorMatch: { ms: msHit, pl: plHit },
        stats: { atk: stat('atk'), hp: Math.max(1, stat('hp')) },
        base: { atk: toInt(ms && ms.stats && ms.stats.atk) + toInt(pl && pl.stats && pl.stats.atk), hp: toInt(ms && ms.stats && ms.stats.hp) + toInt(pl && pl.stats && pl.stats.hp) },
        reach: P.REACH[msCategory] || P.REACH['遠距離'],
        ability: parseAbility(ms && ms.ms_ability, msCategory),
        sp: parseSP(ms && ms.special_attack, msCategory),
        skill: pl && pl.pilot_skill ? { name: pl.pilot_skill.name, trigger: pl.pilot_skill.trigger || '', effect: pl.pilot_skill.effect || pl.pilot_skill.description || '',
          buffs: parseBuffs(pl.pilot_skill.effect || pl.pilot_skill.description || '', '') } : null,
        traits: Array.from(new Set(((ms && ms.traits) || []).concat((pl && pl.traits) || []))),
      });
    }
    const commander = cmdO ? {
      cmd: true, slot: 'cmd', number: cmdNumber, msName: cmdO.name || '', plName: 'コマンダー', ptype: null, msCategory: cmdO.category || '遠距離',
      colors: cmdColors, reach: P.REACH[cmdO.category] || P.REACH['遠距離'],
      ability: parseAbility(cmdO.ms_ability, cmdO.category),
      skillText: (cmdO.commander_skill && cmdO.commander_skill.description) || '',
      system: cmdO.commander_system ? { name: cmdO.commander_system.name, description: cmdO.commander_system.description || '' } : null,
      traits: cmdO.traits || [],
    } : null;
    return { units, commander, cost: units.reduce((a, u) => a + u.cost, 0), matched, mult };
  }

  function typeMult(att, tgt) {
    if (!att || !tgt) return 1; // コマンダーはどのタイプにも有利不利なし
    if (TYPE_ADV_OF[att] === tgt) return P.TYPE_ADV;
    if (TYPE_ADV_OF[tgt] === att) return P.TYPE_DISADV;
    return 1;
  }
  const structMult = (attType, defended) => P.STRUCT_DAMAGE * (attType === '制圧' ? P.SUPPRESS_STRUCT : 1) * (defended ? P.DEFENDED_STRUCT : 1);

  return { P, TYPE_ADV_OF, COLOR_HEX, PRESETS, parseDeckCode, encodeDeckCode, buildDeck, parseBuffs, typeMult, structMult };
});
