/*
 * ABDS バトルシミュ エンジン
 *
 * 公式は戦闘の計算式を公開していないため、数値はすべて推定値。
 * 根拠は docs/BATTLE_SIM_ESTIMATES.md。確度の低い値は P の中に「仮」と書いてある。
 * 描画とは切り離してあり、Node からも require して回せる。
 *
 * 座標: x は 0(左)〜1(右)、y は 0(CPU側の戦艦)〜FIELD_LEN(プレイヤー側の戦艦)。
 * side 0 = プレイヤー(下)、side 1 = CPU(上)。lane 0 = 左、lane 1 = 右。
 *
 * カードの効果文(PLスキル・戦術技・作戦カード)は parseEffects で
 * 「どのステータスを、誰に、どれだけ、何秒」の行動リストに変換して適用する。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BattleEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const P = {
    TIME_LIMIT: 180,          // 画面のTIME表示
    FIELD_LEN: 1.3,           // 幅1に対する全長(仮)
    LANE_X: [0.25, 0.75],
    BASE_Y_RATIO: 0.30,       // 戦艦から拠点までの距離 / 全長
    CENTER_BLOCK: { x0: 0.35, x1: 0.65, y0: 0.40, y1: 0.60 }, // 全長比。役割は不明なので描画のみ
    SHIP_HP_BASE: 980,        // Lv40で1020、Lv53で1035
    BASE_HP_BASE: 680,        // Lv40で720、Lv53で735
    STRUCT_RADIUS: { ship: 0.07, base: 0.045 },

    START_COST: 15,
    COST_REGEN: 0.45,         // コスト/秒(対戦動画から 0.42〜0.5)
    COST_MAX: 25,             // 通常上限25(SQUAD RUSH中は35)
    COST_MAX_RUSH: 35,        // SQUAD RUSH中のコスト上限(実測)
    EARLY_SORTIE_COUNT: 175,  // 残りこのカウントまでに出撃すると+2
    EARLY_SORTIE_BONUS: 2,

    // 実機では演出(カットイン)中にTIMEとSPが同時に止まる。シミュのtime/countは試合カウント基準のため、1カウント=0.05メモリで一致する
    SP_REGEN: 0.05,           // SPゲージ/秒(実測: 20秒で1メモリ)
    SP_MAX: 5,                // 実測: 5メモリ
    PL_SP_REGEN_BOOST: 1.6,   // PLスキルのSP回復速度アップ(実測: キラP等で20秒→12秒、重複しない)
    TAC_SP_REGEN_BOOST: 2.3,  // 作戦カードのSP回復速度アップ(実測: エネルギー送電システム等 約2.2〜2.5倍、約30秒)

    SPEED_PER_MOBILITY: 0.000115, // 機動力500前後で出撃から中央まで約9秒(仮)
    RANGE_UNIT: 0.045,        // 射程1あたりの距離(仮)
    RANGE_BASE: 0.03,         // 射程0でも届く接触距離(仮)
    ATTACK_INTERVAL: 1.6,     // 秒(仮)
    // ダメージの倍率は対戦動画の実測(2026-12-01)。実測値にしたあと、CPU同士100戦の最初の拠点撃破は平均45秒(公式動画では約35秒)。
    // ずれはCPUの動き(戦術技の頻度・移動・攻撃間隔)によるもので、ダメージの値では合わせない
    DAMAGE_PER_ATK: 0.12,     // 通常攻撃1発 = 攻撃力 x 0.12。対戦動画で実測(出撃画面の合計攻撃力と拠点への数字。2026-12-01)
    CRIT_RATE: 0.1,           // 仮
    CRIT_MULT: 1.5,           // 対戦動画で実測(戦術技 203 → CRITICAL 304 = 1.5倍、2026-12-01)。戦術技にも出る
    SP_DAMAGE_PER_POWER: 0.06, // 対戦動画で実測(威力3700 x0.06 xBOOST1.3 xGUARD0.7 = 202 → 表示203)
    SP_AREA_RADIUS: 0.12,     // 仮

    // 下の4つはプレイヤーのまとめ(おもちゃズ 2022、出どころは個人の検証ツイート)。2026-12-01 に反映
    TYPE_ADV: 2.0,            // 有利(殲滅→防衛、防衛→制圧)
    TYPE_DISADV: 0.7,         // 不利(防衛→殲滅。制圧→防衛も同じとみなす)
    STRUCT_DAMAGE: 0.25,      // 通常攻撃→拠点/戦艦。実測で 攻撃力x0.12x0.25 が合う(サバーニャ遠攻1082→34、デスティニー遠攻185→5)
    SP_STRUCT_DAMAGE: 0.7,    // 戦術技→拠点/戦艦(対戦動画で実測 0.67〜0.70。2026-12-01)。制圧の有利(SUPPRESS_STRUCT)は掛けない
    SUPPRESS_STRUCT: 1.5,     // 制圧→拠点/戦艦(通常攻撃)。対戦動画で実測 1.43〜1.47(インフィニットジャスティス 遠攻152→拠点7、近攻1288→戦艦98/68)
    DEFENDED_STRUCT: 0.25,    // 防衛中の拠点/戦艦への被ダメージ。実測 0.23〜0.27(ヘイズル改 遠攻815→9、戦術技 33)
    DEFEND_RADIUS: 0.15,      // この距離に防衛ユニットがいれば「防衛中」

    AGGRO_RADIUS: 0.35,       // 殲滅が敵ユニットに反応する距離(仮)
    DEFENSE_LEASH: 0.32,      // 防衛が拠点から追いかける距離(仮)
    DEFENSE_SWITCH_COST: 3,   // wiki
    REPAIR_TIME: 30,          // 撃破から再出撃可能までの秒数(wiki)
    ABILITY_COOLDOWN: 30,     // wiki(MSアビリティの標準)
    ABILITY_DEFAULT_COST: 3,
    BUFF_DURATION: 15,        // 効果時間が読めないアビリティの既定(仮)
    PERIODIC_ABILITY: 10,     // 「一定時間経過毎に」の間隔(仮)

    TERRAIN_MULT: { S: 1.1, A: 1.05, B: 1.0, C: 0.95, D: 0.8 }, // プレイヤーのまとめ(note 2024)。D は不明のまま

    // 効果文の「小/中/大」などの強さ。小1.1/中1.2/大1.45、大きさの書いていない「アップする」は中と同じ(note 2024・知恵袋 2024。カードによって違うものがあるとも)
    BUFF_SIZE: { '小': 1.1, '中': 1.2, '大': 1.45, '': 1.2 },
    GUARD_SIZE: { '少し': 0.85, '': 0.75, '大きく': 0.55, 'かなり': 0.5 },
    HEAL_FRAC: { '小': 0.1, '中': 0.2, '大': 0.35, '': 0.2 },
    DEFAULT_EFFECT_TIME: 15,  // 「一定時間」(仮)
    STUN_TIME: 4.0,           // スタン持続秒数(実機目安: 約4秒。スタン中は移動・攻撃・SP・アビリティ・拠点変更不可)
    REGEN_BOOST: 1.5,         // コスト/SPゲージ回復速度アップ(仮)
    REGEN_BOOST_TIME: 30,     // 仮
    SELF_REPAIR_CUT: 10,      // 「自身の修理時間を短縮」(仮)
    SKILL_EVENT_CD: 5,        // ロックオン時などのPLスキルが連続で発動しない間隔(仮)
    PL_PERIOD_DEFAULT: 20,    // 「出撃後一定時間経過毎」で秒数が書かれていない場合(仮)

    EB_MAX: 3,                // カードのEBレベルは1〜3、「EBLv.が3から0に下降時」の記述がある
    SQ_MAX: 100,
    SQ_GAIN: { '小': 3.6, '中': 7.1, '大': 10.7, '': 4.0 }, // SQゲージのスキル加算(実測・中〜高確度)
    SQ_RUSH_TIME: 30,         // SQUAD RUSHの効果時間(実測: 30カウント、1試合1回)
    SQ_PASSIVE: 100 / 140,    // SQゲージが時間で溜まる量/秒(実測: 何もしないと140秒で満タン ≈ 0.714/秒)
    SQ_RUSH_COST_BONUS: 15,   // SQUAD RUSH発動時の即時コスト加算(実測)
    SQ_RUSH_SP_MULT: 2.0,     // SQUAD RUSH中のSP回復速度倍率(実測: 約2倍)
    UNITED_RANGE: 0.4,        // ユニテッドSPのパートナーがこの距離にいれば置き換わる(仮)
    SUMMON_STAT: 0.4,         // 呼び出したユニットの能力 = 呼び出し元の4割(仮)
    SUMMON_LIFE: 30,          // 呼び出したユニットが戦場に残る秒数(仮)
    DECOY_HP: 0.2,            // デコイの耐久 = 呼び出し元HPの2割(仮)
    DECOY_LIFE: 20,           // 仮
    AB_DURATION_EXT: 10,      // PLスキル「MSアビリティの効果時間を延長」(仮)
  };

  const TYPE_ADVANTAGE = { '殲滅': '防衛', '防衛': '制圧' };

  // ---------- 作戦カード ----------
  // 効果文は公式サイトの作戦カード一覧(guide/tactics_card.php)の各カードの説明ページから。
  // links がある作戦カードは、そのリンクアビリティが発動しているときだけ使える(ABの専用作戦カード)。
  const TACTICS = {
    'TM-001': { name: '心強い整備アシスト', text: '修理中の全味方ユニットの修理時間を25秒短縮する。' },
    'TM-002': { name: '逆転の一撃', text: '出撃中の全ての敵の強化状態を無効化し、自身のSPゲージを1メモリ分回復する。' },
    'TM-003': { name: '襲来する赤い彗星', text: '出撃中の全ての敵の強化状態を無効化し、自身のSPゲージを1メモリ分回復する。' },
    'TM-004': { name: '戦士の休息', text: '出撃中の全味方ユニットのHPを大回復する。' },
    'TM-005': { name: '託された力', text: '出撃中の全味方ユニットのHPを大回復する。' },
    'TM-006': { name: '緊急の出撃準備', text: '地形適性Sの未出撃味方ユニットがいる時、対象の出撃コストを2ダウン。一度出撃するまで効果は持続。' },
    'TM-007': { name: '忍び寄る襲撃者たち', text: '地形適性Sの未出撃味方ユニットがいる時、対象の出撃コストを2ダウン。一度出撃するまで効果は持続。' },
    'TM-008': { name: '新規事業プランの提案', text: '一定時間、自身のコストゲージ回復速度がアップする。' },
    'TM-009': { name: 'エネルギー送電システム', text: '一定時間、自身のSPゲージ回復速度がアップする。' },
    'TM-010': { name: '強引な再出撃', text: '修理中の全味方ユニットの修理時間を25秒短縮する。' },
    'TM-011': { name: '宇宙って、自由ですか？', text: '自身のコストゲージを+10回復し、自身のSPゲージを2メモリ分回復する。上限を超えて回復はしない。', links: ['不思議な音'] },
    'TM-012': { name: '心を満たす光', text: '一定時間、自身のSPゲージ回復速度がアップする。' },
    'TM-013': { name: '走りだせ！限界も時代もこえて', text: '自身のコストゲージを+6回復し、自身のSPゲージを2メモリ分回復する。上限を超えて回復はしない。40秒間、出撃中の元の出撃コストが9以上の全味方ユニットの[遠／近攻撃力][SP威力]を中アップし、被ダメージを軽減する。', links: ['俺たちのトライエイジ'] },
    'TM-014': { name: 'マフティーの暗躍', text: '自身のコストゲージを+7回復し、自身のSPゲージを2メモリ分回復する。上限を超えて回復はしない。次に出撃する味方ユニットの[遠／近攻撃力]を中アップする。', links: ['閃光'] },
    'TM-015': { name: 'カードが君を指揮官にする', text: '自身のSPゲージを2メモリ分回復する。上限を超えて回復はしない。次に出撃する味方ユニットの出撃コストを0にし、30秒間、[遠/近攻撃力][SP威力]を大アップする。', links: ['僕たちのGAB'] },
    'TM-016': { name: '指揮官、出撃。', text: '自身のコストゲージを+7回復し、自身のSPゲージを2メモリ分回復する。上限を超えて回復はしない。次に出撃する味方ユニットの受けるダメージを軽減する。', links: ['私たちのGAC'] },
    'TS-001': { name: '姫としての威厳', text: '15秒間、出撃中の全味方ユニットの[遠／近攻撃力][SP威力]を大アップする。' },
    'TS-002': { name: '軍人としての威厳', text: '15秒間、出撃中の全味方ユニットの[遠／近攻撃力][SP威力]を大アップする。' },
    'TS-003': { name: '中立の支援者', text: '自身のコストゲージを+5回復する。上限を超えて回復はしない。' },
    'TS-004': { name: '変形戦術', text: '自身のコストゲージを+8回復する。上限を超えて回復はしない。', links: ['可変機ファイター'] },
    'TS-005': { name: '秘められた力', text: 'MSアビリティ[トランザム]を発動中のユニットのHPを大回復し、[トランザム]の効果時間を20秒間延長する。', links: ['トランザムシステム', 'トランザムの真価'] },
    'TS-006': { name: '緊急事態', text: '出撃中の残りHPの割合が最も低い味方ユニットを回収し、コストゲージを+2回復する。回収したユニットの修理時間は発生しない。' },
    'TS-007': { name: '感応する命の鼓動', text: '出撃中の残りHPの割合が最も低い味方ユニットを回収し、コストゲージを+2回復する。回収したユニットの修理時間は発生しない。' },
    'TS-008': { name: '託された思い', text: '12秒間、味方の拠点及び戦艦の被ダメージをかなり軽減する。' },
    'TS-009': { name: '小さな協力者', text: '出撃中の全ての味方の弱体化状態を無効化し、自身のSPゲージを0.5メモリ分回復する。' },
    'TS-010': { name: '衝突する信念', text: '出撃中の全ての味方の弱体化状態を無効化し、自身のSPゲージを0.5メモリ分回復する。' },
    'TS-011': { name: '暴走する悪意', text: '15秒間、出撃中の全敵ユニットの[遠／近攻撃力][SP威力]を大ダウンする。' },
    'TS-012': { name: 'サイコ・フィールドの重圧', text: '15秒間、出撃中の全敵ユニットの[遠／近攻撃力][SP威力]を大ダウンする。' },
    'TS-013': { name: 'ジオンの精神を継ぐ者', text: '12秒間、味方の拠点及び戦艦の被ダメージをかなり軽減する。' },
    'TS-014': { name: '紡がれる想い', text: '自身のコストゲージを+5回復する。上限を超えて回復はしない。' },
    'TS-015': { name: '次世代の指揮官', text: '自身のコストゲージを+5回復する。上限を超えて回復はしない。30秒間、出撃中の全味方ユニットの[機動力][遠/近攻撃力][SP威力]を中アップする。', links: ['僕たちのGAB'] },
  };

  // ---------- 乱数(再現性のため seed 付き) ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const toInt = (v) => parseInt(v, 10) || 0;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  // ---------- 効果文の解析 ----------

  const STAT_WORDS = {
    '機動力': ['mobility'], '遠距離攻撃力': ['ranged'], '近距離攻撃力': ['melee'],
    '遠/近攻撃力': ['ranged', 'melee'], 'SP威力': ['sp'],
    // 効果文の表記ゆれ
    '遠攻撃力': ['ranged'], '近攻撃力': ['melee'], '遠/近': ['ranged', 'melee'], '戦術技威力': ['sp'], '攻撃力': ['ranged', 'melee'],
  };
  // 効果の直前の「自身の」「出撃中の全敵ユニットの」などから効果の相手を決める(無ければ文全体の相手)
  function scopeBefore(pre, scope) {
    if (/自身の?$/.test(pre)) return 'self';
    if (/全(ての)?敵(ユニット)?の$/.test(pre)) return 'enemies';
    if (/全(ての)?味方(ユニット)?の$/.test(pre)) return 'allies';
    if (/敵(ユニット)?の$/.test(pre)) return scope === 'enemies' ? 'enemies' : 'hit';
    return scope;
  }
  // 被ダメージを上げる弱体(「被ダメージを少しアップ」など)。GUARD_SIZE と同じ大きさで逆向き
  const VULN_SIZE = { '少し': 1.15, '': 1.25, '大きく': 1.45, 'かなり': 1.5 };

  function scopeOf(s) {
    let m;
    if ((m = s.match(/元の出撃コストが(\d+)以上の全味方/))) return 'alliesCost:' + m[1];
    if ((m = s.match(/全味方(殲滅|制圧|防衛)タイプ/))) return 'allies:' + m[1];
    if (/次に出撃する味方/.test(s)) return 'next';
    if (/全味方|全ての味方/.test(s)) return 'allies';
    if (/全敵|全ての敵/.test(s)) return 'enemies';
    if (/ロックオン中の敵|対象の/.test(s)) return 'target';
    if (/範囲内の味方|周囲の味方/.test(s)) return 'nearAllies';
    if (/周囲の敵|範囲内の敵/.test(s)) return 'hit';
    return 'self';
  }

  /**
   * 効果文を行動リストに変換する。読めない文は無視する(効果なし扱い)。
   * 戻り値: { actions, maxTimes, period }
   */
  function parseEffects(text) {
    const t = String(text || '').replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/\s+/g, '').replace(/／/g, '/').replace(/[【［]/g, '[').replace(/[】］]/g, ']')
      .replace(/「遠」「近攻撃力」/g, '[遠/近攻撃力]').replace(/(^|[^[「/])(遠\/近攻撃力|遠距離攻撃力|近距離攻撃力)(?=を|が|アップ|ダウン)/g, '$1[$2]').replace(/「((?:遠距離|近距離|遠\/近)?攻撃力|機動力|SP威力|戦術技威力)」/g, '[$1]'); // 「遠距離攻撃力」のようにかぎ括弧で書いたもの
    const res = { actions: [], maxTimes: null, period: null };
    let m;
    if ((m = t.match(/最大(\d+)回/))) res.maxTimes = +m[1];
    if ((m = t.match(/(\d+)秒経過毎/))) res.period = +m[1];
    for (const s of t.split('。')) {
      if (!s) continue;
      const dm = s.match(/(\d+)秒間/);
      const dur = dm ? +dm[1] : /一定時間/.test(s) ? P.DEFAULT_EFFECT_TIME : null;
      const scope = scopeOf(s);
      // [能力]を(小/中/大)アップ/ダウン。「[遠/近攻撃力]、攻撃頻度を大ダウン」「[遠/近攻撃力][SP威力]がアップ」も読む
      for (const c of s.matchAll(/((?:\[[^\]]+\])+)(?:、[^、。\[を]{1,8})?[をが]?(小|中|大)?(アップ|ダウン)/g)) {
        let mult = P.BUFF_SIZE[c[2] || ''];
        // 直前に「自身の」「敵ユニットの」などがあれば、文全体より優先して効果の相手にする
        const pre = s.slice(Math.max(0, c.index - 10), c.index);
        let sc = scopeBefore(pre, scope);
        if (c[3] === 'ダウン') { mult = 1 / mult; if (sc === 'self' && !/自身の?$/.test(pre)) sc = 'hit'; }
        // 相手の能力を上げる効果は無いので、敵が相手になった「アップ」は自分の効果として読む(「対象の敵を中心に…自身の…を中アップ」など)
        else if (sc === 'hit' || sc === 'target' || sc === 'enemies') sc = 'self';
        for (const b of c[1].matchAll(/\[([^\]]+)\]/g)) {
          for (const stat of STAT_WORDS[b[1]] || []) res.actions.push({ type: 'buff', scope: sc, stat, mult, dur });
        }
      }
      if ((m = s.match(/被ダメージを?(少し|大きく|かなり)?(?:上昇|アップ)/))) {
        const sc = scopeBefore(s.slice(Math.max(0, m.index - 10), m.index), scope);
        res.actions.push({ type: 'buff', scope: sc === 'self' ? 'hit' : sc, stat: 'guard', mult: VULN_SIZE[m[1] || ''], dur });
      }
      for (const m of s.matchAll(/(?:受ける|被)?ダメージを?(少し|大きく|かなり)?軽減/g)) {
        const pre = s.slice(Math.max(0, m.index - 14), m.index);
        const spOnly = /戦術技(?:で|による|の)$/.test(pre);
        const structs = !spOnly && /拠点及び戦艦|拠点\/戦艦の被/.test(s);
        let sc = scopeBefore(s.slice(Math.max(0, m.index - 10), m.index), scope);
        // 相手の被ダメージを軽減する効果は無いので、敵が相手になった「軽減」は味方/自分の効果として読む
        if (sc === 'hit' || sc === 'target' || sc === 'enemies') sc = /全味方|全ての味方/.test(s) ? 'allies' : 'self';
        res.actions.push({ type: 'buff', scope: structs ? 'structs' : sc, stat: spOnly ? 'spGuard' : 'guard', mult: P.GUARD_SIZE[m[1] || ''], dur });
      }
      if ((m = s.match(/敵戦艦\/拠点へのダメージを(小|中|大)?アップ/))) res.actions.push({ type: 'buff', scope: 'self', stat: 'struct', mult: P.BUFF_SIZE[m[1] || ''], dur });
      if ((m = s.match(/HPを(小|中|大)?回復/))) res.actions.push({ type: 'heal', scope: scope === 'hit' ? 'self' : scope, frac: P.HEAL_FRAC[m[1] || ''] });
      else if (/HPが最大値を超えて回復/.test(s)) res.actions.push({ type: 'heal', scope: 'self', frac: 0.3 });
      if ((m = s.match(/SQゲージ(小|中|大)?アップ/))) res.actions.push({ type: 'sq', amount: P.SQ_GAIN[m[1] || ''] });
      if (/SPゲージ回復速度がアップ/.test(s)) res.actions.push({ type: 'spRegen', mult: P.TAC_SP_REGEN_BOOST, dur: dm ? +dm[1] : P.REGEN_BOOST_TIME, noStack: /重複しない/.test(t) });
      if (/コストゲージ回復速度がアップ/.test(s)) res.actions.push({ type: 'costRegen', mult: P.REGEN_BOOST, dur: dm ? +dm[1] : P.REGEN_BOOST_TIME });
      if ((m = s.match(/コストゲージを\+?(\d+)回復/))) res.actions.push({ type: 'cost', n: +m[1] });
      if ((m = s.match(/SPゲージを([\d.]+)メモリ/))) res.actions.push({ type: 'sp', n: +m[1] });
      if ((m = s.match(/修理時間を(\d+)秒短縮/))) res.actions.push({ type: 'repair', scope: 'allies', sec: +m[1] });
      else if (/自身の修理時間を短縮/.test(s)) res.actions.push({ type: 'repair', scope: 'self', sec: P.SELF_REPAIR_CUT });
      if (/スタン(さ|を与)/.test(s)) res.actions.push({ type: 'stun', dur: P.STUN_TIME });
      if (/強化状態を無効化/.test(s)) res.actions.push({ type: 'dispel', scope: /味方/.test(s) && !/敵/.test(s) ? 'allies' : scope === 'enemies' ? 'enemies' : 'hit' });
      if (/弱体化状態を無効化/.test(s)) res.actions.push({ type: 'cleanse', scope: /敵/.test(s) && !/味方/.test(s) ? 'enemies' : 'allies' });
      if (/対象がユニットの場合は撃破/.test(s)) res.actions.push({ type: 'execute' });
      if ((m = s.match(/EBLv\.?が(\d)に上昇/))) res.actions.push({ type: 'ebSet', n: +m[1] });
      if (/次に出撃する味方ユニットの出撃コストを0/.test(s)) res.actions.push({ type: 'nextCostZero' });
      if (/地形適性Sの未出撃味方ユニット.*出撃コストを(\d+)ダウン/.test(s)) res.actions.push({ type: 'costDownS', n: +s.match(/コストを(\d+)ダウン/)[1] });
      if (/残りHPの割合が最も低い味方ユニットを回収/.test(s)) res.actions.push({ type: 'recall' });
      if ((m = s.match(/\[防衛拠点変更\]の使用コストを(\d+)ダウン/))) res.actions.push({ type: 'defSwitchDown', n: +m[1] });
      else if ((m = s.match(/\[([^\]]+)\](?:と名のついたMSアビリティ)?の(初回)?使用コストを(\d+)ダウン/))) res.actions.push({ type: 'abMod', name: m[1].replace(/^★/, ''), cost: -m[3], first: !!m[2] });
      if ((m = s.match(/MSアビリティ\[([^\]]+)\]の効果時間を延長/))) res.actions.push({ type: 'abMod', name: m[1], dur: P.AB_DURATION_EXT });
      if ((m = s.match(/MSアビリティ\[([^\]]+)\]の(?:強化効果|回復量|ダメージ軽減効果)を(小|中|大)?(?:アップ|上昇)/))) res.actions.push({ type: 'abMod', name: m[1], power: P.BUFF_SIZE[m[2] || ''] });
      if ((m = s.match(/SPコストが(\d+)の場合、初回使用SPコストを(\d+)ダウン/))) res.actions.push({ type: 'spCostDown', when: +m[1], down: +m[2] });
      if (/\[トランザム\]を発動中のユニット/.test(s)) res.actions.push({ type: 'transam', ext: toInt((s.match(/(\d+)秒間延長/) || [])[1]) || 20 });
    }
    return res;
  }

  // PLスキルの発動条件
  function parseTrigger(text) {
    const t = String(text || '').replace(/\s+/g, '');
    let m;
    if (!t) return { kind: 'none' };
    if (t === '出撃時') return { kind: 'deploy' };
    if ((m = t.match(/HP(\d+)%以下/))) return { kind: 'state', cond: 'hp', n: +m[1] };
    if ((m = t.match(/^MSアビリティ\[(.+)\]発動時/))) return { kind: 'ability', name: m[1] };
    if (/MSアビリティ発動時/.test(t)) return { kind: 'ability' };
    if ((m = t.match(/EBLv\.?(\d)以上で自身が撤退時/))) return { kind: 'retreatSelf', ebGe: +m[1] };
    if ((m = t.match(/EBLv\.?(\d)以上で味方ユニットが撤退時/))) return { kind: 'allyRetreat', ebGe: +m[1] };
    if ((m = t.match(/EBLv\.?(\d)に上昇時/))) return { kind: 'ebUp', n: +m[1] };
    if (/EBLv\.?が上昇時/.test(t)) return { kind: 'ebUp', n: null };
    if ((m = t.match(/EBLv\.?が(\d)から(\d)に下降時/))) return { kind: 'ebDown', from: +m[1], to: +m[2] };
    if ((m = t.match(/EBLv\.?(\d)以上/))) return { kind: 'state', cond: 'ebGe', n: +m[1] };
    if ((m = t.match(/EBLv\.?(\d)時/))) return { kind: 'state', cond: 'ebEq', n: +m[1] };
    if (/一方的に敵をロックオン時/.test(t)) return { kind: 'lockOneSided' };
    if (/味方ユニットと同じ敵をロックオン時/.test(t)) return { kind: 'lockShared' };
    if (/敵戦艦\/拠点をロックオン時/.test(t)) return { kind: 'lockStruct' };
    if (/敵ユニットをロックオン時/.test(t)) return { kind: 'lockUnit' };
    if (/出撃後一定時間経過毎/.test(t)) return { kind: 'periodic' };
    if (/敵ユニットを撃破時/.test(t)) return { kind: 'kill' };
    if (/戦術技発動時/.test(t)) return { kind: 'sp' };
    if (/自身が撤退時/.test(t)) return { kind: 'retreatSelf' };
    if (/味方ユニットが撤退時/.test(t)) return { kind: 'allyRetreat' };
    if (/SQゲージが最大時/.test(t)) return { kind: 'state', cond: 'sqMax' };
    if (/防衛拠点変更(完了|開始)時/.test(t)) return { kind: 'defSwitch' };
    if (/複数の敵ユニットにロックオンされている時/.test(t)) return { kind: 'state', cond: 'lockedByMany' };
    return { kind: 'unknown' };
  }

  function buildSkill(pl) {
    const ps = pl && pl.pilot_skill;
    if (!ps || !ps.name) return null;
    const sqd = ps.sq_skill_details || {};
    const eff = parseEffects(ps.effect || sqd.sq_gauge_effect || '');
    const trigger = parseTrigger(ps.trigger || sqd.trigger || '');
    return {
      name: ps.name, trigger, triggerText: ps.trigger || '', effectText: ps.effect || '',
      actions: eff.actions, maxTimes: eff.maxTimes, period: eff.period,
      isEB: !!ps.is_eb_skill || /EBLv/.test(ps.trigger || ''),
      isSQ: !!ps.has_sq_skill,
      rush: parseEffects(sqd.sq_rush_effect || ps.sq_rush_effect || '').actions,
      rushText: sqd.sq_rush_effect || ps.sq_rush_effect || '',
      atMax: parseEffects(sqd.sq_max_effect || '').actions,
    };
  }

  // ---------- カードデータ → ユニット ----------

  // index.html の _parseLinkCondition / _countLinkInDeck / getLinkBuffs と同じ判定
  const LINK_CATEGORIES = ['殲滅', '制圧', '防衛', '近距離', '遠距離', '機動'];
  function parseLinkCondition(condition) {
    const m = (condition || '').match(/(\d+)枚以上/);
    const required = m ? parseInt(m[1], 10) : 2;
    const category = LINK_CATEGORIES.find((c) => (condition || '').includes(c)) || null;
    return { required, category };
  }
  function countLinkInDeck(deckOcr, linkName, category) {
    if (category) return deckOcr.filter((o) => o && o.category === category).length;
    return deckOcr.filter((o) => o && (o.link_ability || []).some((l) => l.name === linkName)).length;
  }
  function linkActive(link, deckOcr) {
    const { required, category } = parseLinkCondition(link.condition);
    return countLinkInDeck(deckOcr, link.name, category) >= required;
  }
  function linkMultipliers(ocr, deckOcr) {
    const mult = { mobility: 1, ranged: 1, melee: 1, hp: 1 };
    const pats = { mobility: '機動力', ranged: '遠距離攻撃力', melee: '近距離攻撃力', hp: 'HP' };
    for (const link of (Array.isArray(ocr && ocr.link_ability) ? ocr.link_ability : [])) {
      if (!linkActive(link, deckOcr)) continue;
      const eff = link.effect || '';
      for (const [k, word] of Object.entries(pats)) {
        if (new RegExp(word + '.*小アップ').test(eff)) mult[k] *= 1.1;
        if (new RegExp(word + '.*中アップ').test(eff)) mult[k] *= 1.2;
        if (new RegExp(word + '.*大アップ').test(eff)) mult[k] *= 1.3;
      }
    }
    return mult;
  }

  function parseWeapon(w) {
    if (!w || (!w.name && !w.range)) return null;
    const range = toInt(w.range);
    const kind = (w.type || '').includes('遠') ? 'ranged' : 'melee';
    return { name: w.name || '', range, kind, reach: P.RANGE_BASE + range * P.RANGE_UNIT };
  }

  // 効果文から呼び出すユニットを読む(戦術マップと同じ読み方)。
  //   デコイをN体配置 / 分身N体 / 「◯タイプ(と◯タイプ)の味方ユニット(増援)をN機 呼び出す」。
  //   「呼び出す/呼び出し」の前だけを見る(「呼び出した味方ユニットの〜」は数えない)。
  //   分身のタイプは呼び出し元と同じ(ptype: null)。上限は「上限N体」、書いてなければ null
  function summonSpec(desc, abilityName) {
    desc = desc || '';
    const list = [];
    let m;
    if ((m = desc.match(/デコイを(\d+)[体基機]配置/))) list.push({ kind: 'decoy', ptype: '防衛', n: +m[1] });
    if ((m = desc.match(/分身(\d+)[体機]/))) list.push({ kind: 'clone', ptype: null, n: +m[1] });
    for (const sent of desc.split('。')) {
      const v = sent.search(/呼び出(?:す|し(?!た))/);
      if (v < 0) continue;
      const re = /(殲滅|制圧|防衛)タイプ(?:と(殲滅|制圧|防衛)タイプ)?の(?:味方ユニット|増援)を?(?:(\d+)機)?/g;
      const head = sent.slice(0, v);
      while ((m = re.exec(head))) {
        list.push({ kind: 'summon', ptype: m[1], n: m[3] ? +m[3] : 1 });
        if (m[2]) list.push({ kind: 'summon', ptype: m[2], n: 1 });
      }
    }
    // 説明文が読めなくても、MSアビリティの名前が「増援[殲滅]」なら1体
    if (!list.length && abilityName && (m = String(abilityName).match(/増援\[(殲滅|制圧|防衛)/))) list.push({ kind: 'summon', ptype: m[1], n: 1 });
    if (!list.length) return null;
    return { list, cap: (m = desc.match(/上限(\d+)(?:ユニット|体|基|機)/)) ? +m[1] : null };
  }

  // MSアビリティの説明文から、シミュで扱える効果に分類する(当てはまらなければ none)
  function classifyAbility(ab) {
    if (!ab || !ab.name) return null;
    const desc = ab.description || '';
    const target = ab.target || '';
    const area = /範囲|全体|全味方|味方ユニット/.test(target + desc) && !/自身のみ/.test(desc);
    let kind = 'none';
    const summons = summonSpec(desc, ab.name);
    if (summons) kind = summons.list.every((x) => x.kind === 'decoy') ? 'decoy' : 'summon';
    else if (/ターゲットを自身に集め/.test(desc)) kind = 'taunt';
    else if (/ロックオンされなくなる/.test(desc) && !/デコイ/.test(desc)) kind = 'stealth';
    else if (/クールタイムを[^。]*短縮/.test(desc)) kind = 'cdcut';
    else if (/スタン/.test(desc)) kind = 'stun';
    else if (/ダメージを与え|攻撃を行/.test(desc)) kind = 'damage';
    else if (/敵[^。]*機動力[^。]*(ダウン|低下)/.test(desc)) kind = 'slow';
    else if (/敵[^。]*攻撃力[^。]*(ダウン|低下)/.test(desc)) kind = 'weaken';
    else if (/回復/.test(desc)) kind = 'heal';
    else if (/ダメージを[^。]*軽減|バリア|回避/.test(desc)) kind = 'guard';
    else if (/攻撃力.*アップ|攻撃力を.*上昇/.test(desc)) kind = 'atkup';
    else if (/機動力.*アップ|移動速度/.test(desc)) kind = 'speedup';
    const sec = desc.match(/(\d+)秒/);
    const taunt = /ターゲットを自身に集め/.test(desc);
    const stealth = /ロックオンされなくなる/.test(desc) && !/デコイ/.test(desc);
    const cdcut = /クールタイムを[^。]*短縮/.test(desc);
    const undispellable = /効果は解除できず|解除できない/.test(desc);
    const duration = sec ? parseInt(sec[1], 10) : /撤退するまで/.test(desc) ? Infinity : P.BUFF_DURATION;
    return {
      name: ab.name, kind, area, taunt, stealth, cdcut, undispellable,
      enemyTarget: /敵/.test(target),
      cost: ab.cost != null && ab.cost !== '' ? toInt(ab.cost) : P.ABILITY_DEFAULT_COST,
      auto: (ab.activation || '') === '出撃時発動',
      periodic: /一定時間経過毎/.test(desc),
      duration,
      reach: P.RANGE_BASE + toInt(ab.range) * P.RANGE_UNIT + (ab.range ? 0 : 0.2),
      description: desc,
      damage: /ダメージを与え|攻撃を行/.test(desc),
      actions: parseEffects(desc).actions,
      // 効果をシミュで再現できないもの(使用はできる)
      simulated: kind !== 'none' || taunt || stealth || cdcut || parseEffects(desc).actions.length > 0,
      summons,
    };
  }

  // ユニテッドSPのパートナー名とMS名の照合用(全角/半角、空白、括弧の揺れを吸収)
  function normName(n) {
    return String(n || '').normalize('NFKC').replace(/\s+/g, '').replace(/[（(]/g, '(').replace(/[）)]/g, ')');
  }

  function spShape(target) {
    return /範囲|全体/.test(target || '') ? 'area' : /貫通/.test(target || '') ? 'pierce' : 'single';
  }

  function parseSP(sp) {
    if (!sp || !sp.name) return null;
    // OCRデータでは通常SPの説明文の後ろに「。/」でSQUAD SPやUNITED SPの説明が続く場合があるため、通常SPは前段のみ読む
    const rawDesc = sp.description || '';
    const baseDesc = rawDesc.includes('。/') ? rawDesc.split('。/')[0] + '。' : rawDesc;
    const out = {
      name: sp.name,
      cost: Math.max(1, toInt(sp.sp_cost) || 2),
      power: toInt(sp.power),
      shape: spShape(sp.target),
      reach: P.RANGE_BASE + Math.max(1, toInt(sp.range)) * P.RANGE_UNIT,
      description: baseDesc,
      actions: parseEffects(baseDesc).actions,
      summons: summonSpec(baseDesc),
      spType: sp.sp_type || '',
      eb: null, squad: null, united: null,
    };
    const ut = sp.united_sp;
    if (ut && Array.isArray(ut.partners) && ut.partners.length && toInt(ut.power)) {
      out.united = {
        name: ut.name || sp.name + '(ユニテッド)', partners: ut.partners.map(normName),
        partnerLabel: ut.partners.join('・'), power: toInt(ut.power),
        shape: spShape(ut.target || sp.target),
        reach: P.RANGE_BASE + Math.max(1, toInt(ut.range || sp.range)) * P.RANGE_UNIT,
        description: ut.description || '',
        actions: parseEffects(ut.description).actions,
        summons: summonSpec(ut.description),
      };
    }
    const eb = sp.echoes_beat;
    if (eb && eb.level) {
      out.eb = {
        name: eb.name || sp.name, level: toInt(eb.level),
        power: toInt(eb.power) || out.power,
        shape: spShape(eb.target || sp.target),
        reach: P.RANGE_BASE + Math.max(1, toInt(eb.range || sp.range)) * P.RANGE_UNIT,
        description: eb.description || '',
        actions: parseEffects(eb.description).actions.filter((a) => a.type !== 'ebSet'),
        summons: summonSpec(eb.description),
        // 「EBLv.をN下げる」の後に「EBLv.がMに上昇する」なら、撃ったあとにMになる
        setAfter: ((eb.description || '').match(/EBLv\.?が(\d)に上昇/) || [])[1] ? +eb.description.match(/EBLv\.?が(\d)に上昇/)[1] : null,
      };
    }
    const sq = sp.squad_sp;
    if (sq && sq.name) {
      out.squad = {
        name: sq.name, power: toInt(sq.power) || out.power,
        shape: spShape(sq.target || sp.target),
        reach: P.RANGE_BASE + Math.max(1, toInt(sq.range || sp.range)) * P.RANGE_UNIT,
        description: sq.description || '',
        actions: parseEffects(sq.description).actions,
        summons: summonSpec(sq.description),
      };
    }
    return out;
  }

  /**
   * デッキ(カード番号10枚: 0-4 MS, 5-9 PL)から、ユニット5組とデッキ全体の情報を作る。
   * getOcr(number) は card_details の ocr_data を返す関数。
   * tactics = { main: 'TM-xxx' | null, sub: 'TS-xxx' | null }
   */
  function buildDeck(deckNumbers, getOcr, terrain, tactics) {
    const deckOcr = deckNumbers.slice(0, 10).map((n) => (n ? getOcr(n) : null));
    const units = buildUnitsFromOcr(deckNumbers, deckOcr, terrain);
    const activeLinks = new Set();
    let eb = false, sq = false;
    for (const o of deckOcr) {
      for (const link of (o && Array.isArray(o.link_ability) ? o.link_ability : [])) {
        if (!linkActive(link, deckOcr)) continue;
        activeLinks.add(link.name);
        const eff = link.effect || '';
        if (link.is_eb_link || /ECHOES BEAT Lv\.?が表示/.test(eff)) eb = true;
        if (link.is_sq_link || /SQゲージが表示/.test(eff)) sq = true;
      }
    }
    return { units, activeLinks: [...activeLinks], eb, sq, tactics: { main: (tactics && tactics.main) || null, sub: (tactics && tactics.sub) || null } };
  }

  function buildUnits(deckNumbers, getOcr, terrain) {
    return buildDeck(deckNumbers, getOcr, terrain).units;
  }

  function buildUnitsFromOcr(deckNumbers, deckOcr, terrain) {
    const units = [];
    for (let i = 0; i < 5; i++) {
      const ms = deckOcr[i], pl = deckOcr[i + 5];
      if (!ms || !pl) continue;
      const rank = (ms.terrain_compatibility || {})[terrain];
      const tMult = P.TERRAIN_MULT[rank] || 1.0;
      const msL = linkMultipliers(ms, deckOcr), plL = linkMultipliers(pl, deckOcr);
      const stat = (k, key) => {
        const msv = toInt((ms.stats || {})[k]), plv = toInt((pl.stats || {})[k]);
        const msPart = key === 'hp' ? msv : msv * tMult;
        return Math.floor((msPart + plv) * msL[key] * plL[key]);
      };
      // slot: 'main' = メイン武装、'sub' = サブ武装(戦術マップで色分けに使う)
      const weapons = [['main', (ms.weapon || {}).main], ['sub', (ms.weapon || {}).sub]]
        .map(([slot, w]) => { const pw = parseWeapon(w); return pw && Object.assign(pw, { slot }); }).filter(Boolean);
      if (!weapons.length) weapons.push({ name: '攻撃', range: 1, kind: 'melee', reach: P.RANGE_BASE + P.RANGE_UNIT, slot: 'main' });
      units.push({
        slot: i,
        msNumber: deckNumbers[i], plNumber: deckNumbers[i + 5],
        msName: ms.name || '', plName: pl.name || '',
        ptype: ['殲滅', '制圧', '防衛'].includes(pl.category) ? pl.category : '殲滅',
        msCategory: ms.category || '',
        cost: toInt(ms.cost) + toInt(pl.cost),
        stats: {
          mobility: stat('mobility', 'mobility'),
          ranged: stat('ranged_attack', 'ranged'),
          melee: stat('melee_attack', 'melee'),
          hp: Math.max(1, stat('hp', 'hp')),
        },
        terrainRank: rank || '-',
        weapons,
        ability: classifyAbility(ms.ms_ability),
        sp: parseSP(ms.special_attack),
        skill: buildSkill(pl),
      });
    }
    return units;
  }

  // ---------- バトル状態 ----------

  function structPos(side, kind, lane) {
    const L = P.FIELD_LEN;
    // 戦艦は盤面の端から少し内側に置く(描画で切れないように)
    if (kind === 'ship') return { x: 0.5, y: side === 0 ? L - 0.06 : 0.06 };
    const y = side === 0 ? L * (1 - P.BASE_Y_RATIO) : L * P.BASE_Y_RATIO;
    return { x: P.LANE_X[lane], y };
  }

  /**
   * opts.decks = [buildDeckの戻り値(自分), 同(CPU)]
   * opts.ai = { 1: { level } } のように、CPUが操作する側を指定する
   */
  function createBattle(opts) {
    const level = opts.commanderLevel || 40;
    const hpBonus = 5 * Math.floor(level / 5);
    const decks = opts.decks || (opts.units || []).map((units) => ({ units, activeLinks: [], eb: false, sq: false, tactics: {} }));
    const state = {
      P, time: 0, count: P.TIME_LIMIT, over: false, winner: null, reason: '',
      rng: mulberry32(opts.seed != null ? opts.seed : (Date.now() & 0xffffffff)),
      nextId: 1, effects: [], log: [], banner: null, cutin: null,
      sides: [0, 1].map((side) => {
        const deck = decks[side] || { units: [] };
        const tac = (which) => {
          const id = deck.tactics && deck.tactics[which];
          const def = id && TACTICS[id];
          if (!def) return null;
          const ok = !def.links || def.links.some((l) => (deck.activeLinks || []).includes(l));
          return { id, def, used: false, locked: !ok };
        };
        return {
          side,
          name: (opts.names || [])[side] || (side === 0 ? 'プレイヤー' : 'CPU'),
          cost: P.START_COST, sp: 0, earlyBonusUsed: false,
          activeLinks: deck.activeLinks || [],
          eb: { enabled: !!deck.eb, level: 0 },
          sq: { enabled: !!deck.sq, gauge: 0, rushLeft: 0, rushUsed: false, squadSpUsed: false },
          tactics: { main: tac('main'), sub: tac('sub') },
          spRegen: [], costRegen: [], structGuard: [], nextDeploy: [], nextCostZero: false, costDown: {}, summons: [],
          units: (deck.units || []).map((def) => ({
            def, side, state: 'hand', hp: def.stats.hp, x: 0, y: 0, lane: 0, defendLane: 0,
            repairLeft: 0, atkTimer: 0, abilityCd: 0, periodicT: 0, buffs: [], targetRef: null, id: 0,
            everDeployed: false, ebUsed: false, squadUsed: false, skillCount: 0, skillCd: 0, plPeriodT: 0,
            condOn: false, maxOn: false, spRegenOn: false, lastTarget: null, abilityUntil: 0, plFiredAt: -99,
          })),
        };
      }),
      structs: [],
      ai: opts.ai || {},
    };
    for (const side of [0, 1]) {
      state.structs.push(mkStruct(state, side, 'ship', -1, P.SHIP_HP_BASE + hpBonus));
      for (const lane of [0, 1]) state.structs.push(mkStruct(state, side, 'base', lane, P.BASE_HP_BASE + hpBonus));
    }
    return state;
  }

  function mkStruct(state, side, kind, lane, hp) {
    const pos = structPos(side, kind, lane);
    return { id: state.nextId++, isStruct: true, side, kind, lane, x: pos.x, y: pos.y, hp, maxHp: hp, radius: P.STRUCT_RADIUS[kind] };
  }

  function log(state, side, text) {
    state.log.push({ count: Math.ceil(state.count), side, text });
    if (state.log.length > 300) state.log.shift();
  }

  // 敵側でそのレーンの攻撃目標(拠点が残っていれば拠点、なければ戦艦)
  function laneTarget(state, enemySide, lane) {
    const base = state.structs.find((s) => s.side === enemySide && s.kind === 'base' && s.lane === lane);
    if (base && base.hp > 0) return base;
    return state.structs.find((s) => s.side === enemySide && s.kind === 'ship');
  }

  function defendPoint(state, u) {
    const s = laneTarget(state, u.side, u.defendLane);
    const dir = u.side === 0 ? -1 : 1;
    return { x: s.x, y: s.y + dir * 0.05, struct: s };
  }

  function fieldUnits(state, side) {
    const S = state.sides[side];
    return S.units.filter((u) => u.state === 'field').concat(S.summons.filter((u) => u.state === 'field'));
  }

  // ---------- 強化/弱体化 ----------

  function addBuff(u, stat, mult, dur, src, undispellable) {
    if (src) {
      const i = u.buffs.findIndex((b) => b.src === src && b.stat === stat);
      if (i >= 0) u.buffs.splice(i, 1);
    }
    u.buffs.push({ stat, mult, left: dur == null ? Infinity : dur, src: src || null, undispellable: !!undispellable });
  }

  function isPositive(b) {
    if (b.stat === 'taunt' || b.stat === 'stealth') return true;
    if (b.stat === 'stun') return false;
    if (b.stat === 'guard' || b.stat === 'spGuard') return b.mult < 1;
    return b.mult > 1;
  }

  // 隠密中はロックオンされない
  function isHidden(u) {
    return u.buffs.some((b) => b.stat === 'stealth');
  }

  // スタン中は移動・攻撃・SP・MSアビリティ・防衛拠点変更不可
  function isStunned(u) {
    return !!u && u.buffs.some((b) => b.stat === 'stun');
  }

  function statMult(u, stat) {
    let m = 1;
    for (const b of u.buffs) if (b.stat === stat) m *= b.mult;
    return m;
  }

  function timedMult(list) {
    let m = 1;
    for (const x of list) m *= x.mult;
    return m;
  }

  function resolveScope(state, side, scope, ctx) {
    const allies = fieldUnits(state, side);
    const enemies = fieldUnits(state, 1 - side);
    const unitTarget = (t) => (t && !t.isStruct && t.state === 'field' ? [t] : []);
    if (scope === 'self') return ctx.unit && ctx.unit.state === 'field' ? [ctx.unit] : [];
    if (scope === 'allies') return allies;
    if (scope === 'enemies') return enemies;
    if (scope === 'nearAllies') return ctx.unit ? allies.filter((a) => dist(a, ctx.unit) <= 0.2) : allies;
    if (scope === 'target') return unitTarget(ctx.target || (ctx.unit && ctx.unit.targetRef));
    if (scope === 'hit') return ctx.hits ? ctx.hits.filter((h) => !h.isStruct && h.state === 'field') : unitTarget(ctx.unit && ctx.unit.targetRef);
    if (scope.startsWith('allies:')) return allies.filter((a) => a.def.ptype === scope.slice(7));
    if (scope.startsWith('alliesCost:')) return allies.filter((a) => a.def.cost >= +scope.slice(11));
    return [];
  }

  /** 行動リストを適用する。ctx = { unit, target, hits, src, durDefault } */
  function applyActions(state, side, actions, ctx) {
    const S = state.sides[side];
    for (const a of actions) {
      const dur = a.dur != null ? a.dur : ctx.durDefault;
      switch (a.type) {
        case 'buff':
          if (a.scope === 'structs') { S.structGuard.push({ mult: a.mult, left: dur || 12 }); break; }
          if (a.scope === 'next') { S.nextDeploy.push({ stat: a.stat, mult: a.mult, dur: dur != null ? dur : Infinity }); break; }
          for (const x of resolveScope(state, side, a.scope, ctx)) addBuff(x, a.stat, a.mult, dur, ctx.src, ctx.undispellable);
          break;
        case 'heal':
          for (const x of resolveScope(state, side, a.scope, ctx)) x.hp = Math.min(x.def.stats.hp, x.hp + x.def.stats.hp * a.frac);
          break;
        case 'sq': addSq(state, side, a.amount); break;
        case 'spRegen':
          if (a.noStack && ctx.unit) ctx.unit.spRegenOn = true;
          else S.spRegen.push({ mult: a.mult, left: a.dur });
          break;
        case 'costRegen': S.costRegen.push({ mult: a.mult, left: a.dur }); break;
        case 'cost': S.cost = Math.min(costMax(S), S.cost + a.n); break;
        case 'sp': S.sp = Math.min(P.SP_MAX, S.sp + a.n); break;
        case 'repair':
          for (const x of (a.scope === 'self' && ctx.unit ? [ctx.unit] : S.units)) {
            if (x.state === 'repair') x.repairLeft = Math.max(0, x.repairLeft - a.sec);
          }
          break;
        case 'stun':
          for (const x of resolveScope(state, side, 'hit', ctx)) addBuff(x, 'stun', 1, a.dur, 'stun');
          break;
        case 'dispel':
          for (const x of resolveScope(state, side, a.scope, ctx)) x.buffs = x.buffs.filter((b) => !isPositive(b) || b.undispellable);
          break;
        case 'cleanse':
          for (const x of resolveScope(state, side, a.scope, ctx)) x.buffs = x.buffs.filter((b) => isPositive(b));
          break;
        case 'ebSet': setEb(state, side, a.n); break;
        case 'nextCostZero': S.nextCostZero = true; break;
        case 'costDownS':
          for (const u of S.units) if (!u.everDeployed && u.def.terrainRank === 'S') S.costDown[u.def.slot] = a.n;
          break;
        case 'recall': {
          const f = fieldUnits(state, side).filter((x) => !x.summon);
          if (!f.length) break;
          f.sort((p, q) => p.hp / p.def.stats.hp - q.hp / q.def.stats.hp);
          const r = f[0];
          r.state = 'hand'; r.hp = r.def.stats.hp; r.buffs = [];
          r.condOn = false; r.maxOn = false; r.spRegenOn = false;
          for (const x of S.units) x.buffs = x.buffs.filter((b) => b.src !== 'cond' + r.id && b.src !== 'sqmax' + r.id);
          log(state, side, `${r.def.msName}を回収`);
          break;
        }
        case 'transam':
          for (const u of fieldUnits(state, side)) {
            if (!u.def.ability || !/トランザム/.test(u.def.ability.name) || state.time > u.abilityUntil) continue;
            u.hp = Math.min(u.def.stats.hp, u.hp + u.def.stats.hp * P.HEAL_FRAC['大']);
            for (const b of u.buffs) if (b.src === 'ab' + u.id) b.left += a.ext;
            u.abilityUntil += a.ext;
          }
          break;
        case 'abMod':
          if (ctx.unit && ctx.unit.abMods && !ctx.unit.abMods.includes(a)) ctx.unit.abMods.push(a);
          break;
        case 'spCostDown':
          if (ctx.unit) ctx.unit.spCostDown = a;
          break;
        case 'defSwitchDown':
          if (ctx.unit) ctx.unit.defSwitchDown = a.n;
          break;
        default:
          break; // execute は戦術技の処理側で扱う
      }
    }
  }

  // ---------- EB / SQ ----------

  function setEb(state, side, level) {
    const eb = state.sides[side].eb;
    if (!eb.enabled) return;
    const prev = eb.level;
    eb.level = Math.max(0, Math.min(P.EB_MAX, level));
    if (eb.level === prev) return;
    if (eb.level > prev) {
      log(state, side, `ECHOES BEAT Lv.${eb.level}`);
      emit(state, side, 'ebUp', { level: eb.level });
    } else {
      emit(state, side, 'ebDown', { from: prev, to: eb.level });
    }
  }

  function costMax(sideObj) {
    return sideObj.sq.rushLeft > 0 ? P.COST_MAX_RUSH : P.COST_MAX;
  }

  function addSq(state, side, amount) {
    const sq = state.sides[side].sq;
    if (!sq.enabled || sq.rushUsed || sq.rushLeft > 0) return;
    sq.gauge = Math.min(P.SQ_MAX, sq.gauge + amount);
  }

  function canRush(state, side) {
    const sq = state.sides[side].sq;
    return sq.enabled && !state.over && !sq.rushUsed && sq.rushLeft <= 0 && sq.gauge >= P.SQ_MAX;
  }

  function startRush(state, side) {
    if (!canRush(state, side)) return false;
    const S = state.sides[side];
    S.sq.rushUsed = true;
    S.sq.rushLeft = P.SQ_RUSH_TIME;
    S.sq.gauge = 0;
    S.cost = Math.min(costMax(S), S.cost + P.SQ_RUSH_COST_BONUS);
    for (const u of fieldUnits(state, side)) applyRush(state, u, P.SQ_RUSH_TIME);
    log(state, side, `SQUAD RUSH 発動(コスト+${P.SQ_RUSH_COST_BONUS}・上限${P.COST_MAX_RUSH})`);
    state.banner = { text: 'SQUAD RUSH', side, t: 0, life: 1.6 };
    return true;
  }

  function applyRush(state, u, left) {
    const sk = u.def.skill;
    if (!sk || !sk.rush.length) return;
    applyActions(state, u.side, sk.rush, { unit: u, src: 'rush' + u.id, durDefault: left });
  }

  // ---------- PLスキル ----------

  // 状態で決まる条件(HP◯%以下の時、EBLv.◯以上など)
  function stateCond(state, u, trig) {
    const S = state.sides[u.side];
    switch (trig.cond) {
      case 'hp': return u.hp <= u.def.stats.hp * trig.n / 100;
      case 'ebGe': return S.eb.enabled && S.eb.level >= trig.n;
      case 'ebEq': return S.eb.enabled && S.eb.level === trig.n;
      case 'sqMax': return S.sq.enabled && S.sq.gauge >= P.SQ_MAX;
      case 'lockedByMany': return fieldUnits(state, 1 - u.side).filter((e) => e.targetRef === u).length >= 2;
      default: return false;
    }
  }

  // PLスキル発動の記録と表示(実機の「PL SKILL」カットイン相当)。SQゲージが増えるだけのものは控えめにする
  function plSkillShown(state, u, sk, loud) {
    u.plFiredAt = state.time;
    if (!loud) return;
    log(state, u.side, `${u.def.plName}のPLスキル「${sk.name}」`);
    state.cutin = { side: u.side, pl: u.def.plName, skill: sk.name, number: u.def.plNumber, t: 0, life: 1.6 };
    if (u.state === 'field') state.effects.push({ type: 'ring', x: u.x, y: u.y, r: 0.05, color: 'pl', t: 0, life: 0.6 });
  }

  function fireSkill(state, u, durDefault) {
    const sk = u.def.skill;
    if (!sk || !sk.actions.length) return;
    if (sk.isEB && !state.sides[u.side].eb.enabled) return;
    if (sk.maxTimes && u.skillCount >= sk.maxTimes) return;
    u.skillCount++;
    // 「N秒経過毎に…最大3回」は重ねがけ、それ以外は上書き
    const src = 'pl' + u.id + (sk.period ? '#' + u.skillCount : '');
    applyActions(state, u.side, sk.actions, { unit: u, src, durDefault });
    plSkillShown(state, u, sk, !sk.actions.every((a) => a.type === 'sq'));
  }

  // イベント型の条件を、該当するユニットに配る
  function emit(state, side, kind, data) {
    data = data || {};
    const S = state.sides[side];
    const ebOk = (trig) => trig.ebGe == null || (S.eb.enabled && S.eb.level >= trig.ebGe);
    // unit を渡されたイベントはそのユニットだけ(null なら誰にも配らない)
    const candidates = Object.prototype.hasOwnProperty.call(data, 'unit') ? (data.unit ? [data.unit] : []) : fieldUnits(state, side);
    for (const u of candidates) {
      const sk = u.def.skill;
      if (!sk) continue;
      const trig = sk.trigger;
      if (trig.kind !== kind || !ebOk(trig)) continue;
      if (kind === 'ability' && trig.name && !(data.name || '').includes(trig.name)) continue;
      if (kind === 'ebUp' && trig.n != null && trig.n !== data.level) continue;
      if (kind === 'ebDown' && !(trig.from === data.from && trig.to === data.to)) continue;
      if (kind === 'allyRetreat' && data.exclude === u) continue;
      // 連続発動を抑える(ロックオン、撃破、撤退)
      if (/^lock|kill|allyRetreat/.test(kind)) {
        if (u.skillCd > 0) continue;
        u.skillCd = P.SKILL_EVENT_CD;
      }
      fireSkill(state, u, kind === 'deploy' ? undefined : P.DEFAULT_EFFECT_TIME);
    }
  }

  function updateSkillState(state, u, dt) {
    const sk = u.def.skill;
    if (u.skillCd > 0) u.skillCd -= dt;
    if (!sk) return;
    if (sk.trigger.kind === 'periodic') {
      u.plPeriodT += dt;
      if (u.plPeriodT >= (sk.period || P.PL_PERIOD_DEFAULT)) { u.plPeriodT = 0; fireSkill(state, u, undefined); }
    }
    if (sk.trigger.kind === 'state' && !(sk.isEB && !state.sides[u.side].eb.enabled)) {
      const on = stateCond(state, u, sk.trigger);
      const src = 'cond' + u.id;
      if (on && !u.condOn) {
        u.condOn = true;
        applyActions(state, u.side, sk.actions, { unit: u, src, durDefault: undefined });
        plSkillShown(state, u, sk, true);
      } else if (!on && u.condOn) {
        u.condOn = false;
        u.spRegenOn = false;
        for (const x of state.sides[u.side].units) x.buffs = x.buffs.filter((b) => b.src !== src);
      }
    }
    if (sk.atMax.length) {
      const on = state.sides[u.side].sq.enabled && state.sides[u.side].sq.gauge >= P.SQ_MAX;
      const src = 'sqmax' + u.id;
      if (on && !u.maxOn) { u.maxOn = true; applyActions(state, u.side, sk.atMax, { unit: u, src, durDefault: undefined }); }
      else if (!on && u.maxOn) { u.maxOn = false; for (const x of state.sides[u.side].units) x.buffs = x.buffs.filter((b) => b.src !== src); }
    }
  }

  // ---------- コマンド(プレイヤーとCPUで共通) ----------

  function deployCost(state, side, slot) {
    const S = state.sides[side];
    const u = S.units[slot];
    if (S.nextCostZero) return 0;
    return Math.max(0, u.def.cost - (S.costDown[slot] || 0));
  }

  function canDeploy(state, side, slot) {
    const u = state.sides[side].units[slot];
    return !!u && !state.over && u.state === 'hand' && state.sides[side].cost >= deployCost(state, side, slot);
  }

  // 出撃できる範囲: 自陣の戦艦の前から自拠点の高さまで、レーンの半面
  function deployZone(side, lane) {
    const L = P.FIELD_LEN;
    const y0 = side === 0 ? L * (1 - P.BASE_Y_RATIO) : 0.15;
    const y1 = side === 0 ? L - 0.15 : L * P.BASE_Y_RATIO;
    return { x0: lane === 0 ? 0.05 : 0.55, x1: lane === 0 ? 0.45 : 0.95, y0, y1 };
  }

  /** pos を渡すとその地点(出撃範囲内に収める)から出撃する。省略時はレーン中央の戦艦前 */
  function deploy(state, side, slot, lane, pos) {
    if (!canDeploy(state, side, slot)) return false;
    const S = state.sides[side];
    const u = S.units[slot];
    S.cost -= deployCost(state, side, slot);
    if (S.nextCostZero) S.nextCostZero = false;
    else delete S.costDown[slot];
    const ship = state.structs.find((t) => t.side === side && t.kind === 'ship');
    const dir = side === 0 ? -1 : 1;
    const z = deployZone(side, lane);
    const at = pos
      ? { x: Math.min(z.x1, Math.max(z.x0, pos.x)), y: Math.min(z.y1, Math.max(z.y0, pos.y)) }
      : { x: P.LANE_X[lane], y: ship.y + dir * 0.09 };
    Object.assign(u, {
      state: 'field', id: state.nextId++, hp: u.def.stats.hp, lane, defendLane: lane,
      x: at.x, y: at.y, atkTimer: P.ATTACK_INTERVAL * 0.5,
      abilityCd: 0, periodicT: 0, buffs: [], targetRef: null, lastTarget: null,
      everDeployed: true, ebUsed: false, unitedUsed: false, skillCount: 0, skillCd: 0, plPeriodT: 0, condOn: false, maxOn: false, spRegenOn: false, abilityUntil: 0,
      abMods: [], abUses: 0, spUses: 0, spCostDown: null, defSwitchDown: 0,
    });
    log(state, side, `${u.def.msName}(${u.def.ptype})が${lane === 0 ? '左' : '右'}レーンに出撃`);
    if (!S.earlyBonusUsed && state.count >= P.EARLY_SORTIE_COUNT) {
      S.earlyBonusUsed = true;
      S.cost = Math.min(costMax(S), S.cost + P.EARLY_SORTIE_BONUS);
      log(state, side, `早期出撃ボーナス +${P.EARLY_SORTIE_BONUS}コスト`);
    }
    if (S.nextDeploy.length) {
      for (const b of S.nextDeploy) addBuff(u, b.stat, b.mult, b.dur != null ? b.dur : Infinity, 'next');
      S.nextDeploy = [];
    }
    if (S.sq.rushLeft > 0) applyRush(state, u, S.sq.rushLeft);
    if (u.def.ability && u.def.ability.auto && !u.def.ability.periodic) applyAbility(state, u);
    emit(state, side, 'deploy', { unit: u });
    return true;
  }

  function defenseSwitchCost(state, side, slot) {
    const u = state.sides[side].units[slot];
    return Math.max(0, P.DEFENSE_SWITCH_COST - ((u && u.defSwitchDown) || 0));
  }

  function canSwitchDefense(state, side, slot) {
    const u = state.sides[side].units[slot];
    return !!u && u.state === 'field' && !isStunned(u) && u.def.ptype === '防衛' && state.sides[side].cost >= defenseSwitchCost(state, side, slot);
  }

  function switchDefense(state, side, slot) {
    if (!canSwitchDefense(state, side, slot)) return false;
    const u = state.sides[side].units[slot];
    state.sides[side].cost -= defenseSwitchCost(state, side, slot);
    u.defendLane = 1 - u.defendLane;
    u.lane = u.defendLane;
    log(state, side, `${u.def.msName}が防衛拠点を${u.defendLane === 0 ? '左' : '右'}に変更`);
    emit(state, side, 'defSwitch', { unit: u });
    return true;
  }

  // PLスキルによるMSアビリティの書き換え(名前に[◯◯]を含むアビリティだけが対象)
  function abMods(u) {
    const ab = u && u.def.ability;
    return ab ? (u.abMods || []).filter((m) => ab.name.includes(m.name)) : [];
  }

  function abilityCost(state, side, slot) {
    const u = state.sides[side].units[slot];
    const ab = u && u.def.ability;
    if (!ab) return 0;
    let c = ab.cost;
    for (const m of abMods(u)) if (m.cost && (!m.first || !u.abUses)) c += m.cost;
    return Math.max(0, c);
  }

  function abilityDuration(u) {
    return u.def.ability.duration + abMods(u).reduce((a, m) => a + (m.dur || 0), 0);
  }

  function abilityPower(u) {
    return abMods(u).reduce((a, m) => a * (m.power || 1), 1);
  }

  // 強化/回復の効き目を倍率で強める(弱体化はそのまま)
  function scaleActions(actions, p) {
    if (p === 1) return actions;
    return actions.map((a) => {
      if (a.type === 'heal') return Object.assign({}, a, { frac: a.frac * p });
      if (a.type !== 'buff') return a;
      if (a.stat === 'guard' || a.stat === 'spGuard') return Object.assign({}, a, { mult: 1 - (1 - a.mult) * p });
      return a.mult > 1 ? Object.assign({}, a, { mult: 1 + (a.mult - 1) * p }) : a;
    });
  }

  function canUseAbility(state, side, slot) {
    const u = state.sides[side].units[slot];
    const ab = u && u.def.ability;
    return !!ab && !ab.auto && u.state === 'field' && !isStunned(u) && u.abilityCd <= 0 && state.sides[side].cost >= abilityCost(state, side, slot);
  }

  function useAbility(state, side, slot) {
    if (!canUseAbility(state, side, slot)) return false;
    const u = state.sides[side].units[slot];
    state.sides[side].cost -= abilityCost(state, side, slot);
    u.abUses++;
    u.abilityCd = P.ABILITY_COOLDOWN;
    applyAbility(state, u);
    return true;
  }

  // 呼び出し(分身/増援/デコイ)。手札のユニットとは別に side.summons に入る。
  // MSアビリティは使うたびに足す(上限まで、書いてなければ3体)。戦術技系は撃つたびに前の分を消して出し直す
  const SUMMON_JA = { clone: '分身', summon: '増援', decoy: 'デコイ' };
  function spawnSummons(state, owner, spec, src) {
    const S = state.sides[owner.side];
    const perUse = src === 'AB';
    if (!perUse) for (const x of S.summons) if (x.ownerId === owner.id && x.summonSrc === src) x.state = 'gone';
    const mine = () => S.summons.filter((x) => x.ownerId === owner.id && x.summonSrc === src && x.state === 'field').length;
    const want = spec.list.flatMap((x) => Array.from({ length: x.n }, () => x));
    const cap = spec.cap != null ? spec.cap : perUse ? 3 : Infinity;
    const add = want.slice(0, Math.max(0, cap - mine()));
    const st = owner.def.stats;
    const all = S.summons.filter((x) => x.ownerId === owner.id && x.state === 'field').length;
    const fwd = owner.side === 0 ? -Math.PI / 2 : Math.PI / 2;
    add.forEach((x, i) => {
      const decoy = x.kind === 'decoy';
      const k = P.SUMMON_STAT;
      const stats = decoy
        ? { mobility: 0, ranged: 0, melee: 0, hp: Math.max(1, Math.round(st.hp * P.DECOY_HP)) }
        : { mobility: st.mobility, ranged: Math.round(st.ranged * k), melee: Math.round(st.melee * k), hp: Math.max(1, Math.round(st.hp * k)) };
      // 呼び出し元の周りに、相手の方向から順に並べる
      const j = all + i, ring = Math.floor(j / 8), q = j % 8;
      const r = 0.08 * (1 + ring * 0.7);
      const ang = fwd + (q % 2 ? 1 : -1) * Math.ceil(q / 2) * (Math.PI / 4) + ring * (Math.PI / 8);
      const ptype = x.ptype || owner.def.ptype;
      S.summons.push({
        def: {
          slot: -1, msNumber: owner.def.msNumber, msName: `${owner.def.msName}(${SUMMON_JA[x.kind]})`, plName: '', plNumber: '',
          ptype, cost: 0, stats, terrainRank: owner.def.terrainRank, summonKind: x.kind,
          weapons: decoy ? [] : owner.def.weapons, ability: null, sp: null, skill: null,
        },
        side: owner.side, state: 'field', summon: true, decoy, ownerId: owner.id, summonSrc: src, life: decoy ? P.DECOY_LIFE : P.SUMMON_LIFE,
        hp: stats.hp, x: Math.min(0.97, Math.max(0.03, owner.x + Math.cos(ang) * r)), y: Math.min(P.FIELD_LEN - 0.02, Math.max(0.02, owner.y + Math.sin(ang) * r)),
        lane: owner.lane, defendLane: owner.lane,
        atkTimer: P.ATTACK_INTERVAL, abilityCd: 0, periodicT: 0, buffs: [], targetRef: null, lastTarget: null, id: state.nextId++,
        skillCount: 0, skillCd: 0, plPeriodT: 0, condOn: false, maxOn: false, abMods: [],
      });
    });
    if (add.length) {
      const what = [...new Set(add.map((x) => SUMMON_JA[x.kind] + (x.kind === 'summon' ? `[${x.ptype}]` : '')))].join('・');
      log(state, owner.side, `${owner.def.msName}が${what}を${add.length}体出した`);
    }
    return add.length;
  }

  function applyAbility(state, u) {
    const ab = u.def.ability;
    log(state, u.side, `${u.def.msName}がMSアビリティ「${ab.name}」を発動${ab.simulated ? '' : '(効果はシミュ未対応)'}`);
    state.effects.push({ type: 'ring', x: u.x, y: u.y, r: ab.area ? P.SP_AREA_RADIUS * 1.5 : 0.05, color: 'ability', t: 0, life: 0.6 });
    const dur = abilityDuration(u);
    const pw = abilityPower(u);
    u.abilityUntil = state.time + dur;
    const src = 'ab' + u.id;
    const reach = Math.max(ab.reach, P.SP_AREA_RADIUS * 1.5);
    let hits = fieldUnits(state, 1 - u.side).filter((e) => dist(e, u) <= reach && !isHidden(e));
    hits.sort((a, b) => dist(a, u) - dist(b, u));
    if (!ab.area) {
      const taunter = hits.find((e) => e.buffs.some((b) => b.stat === 'taunt'));
      hits = taunter ? [taunter] : hits.slice(0, 1);
    }
    const allies = ab.area ? fieldUnits(state, u.side).filter((a) => dist(a, u) <= P.SP_AREA_RADIUS * 1.5) : [u];
    if (ab.damage) {
      const atk = Math.max(u.def.stats.melee * statMult(u, 'melee'), u.def.stats.ranged * statMult(u, 'ranged'));
      for (const e of hits) dealDamage(state, u, e, atk * P.DAMAGE_PER_ATK * 1.5, {});
    }
    if (ab.summons) spawnSummons(state, u, ab.summons, 'AB');
    // 誘導・隠密・再縮は複合アビリティ(誘導[防御]等)でも必ず発動させる
    if (ab.taunt) addBuff(u, 'taunt', 1, dur, src, ab.undispellable);
    if (ab.stealth) addBuff(u, 'stealth', 1, dur, src, ab.undispellable);
    if (ab.cdcut) {
      for (const a of fieldUnits(state, u.side)) if (a !== u && dist(a, u) <= 0.3) a.abilityCd = Math.max(0, a.abilityCd - 10);
    }
    // 効果文から読めた効果を優先し、読めなければ種類ごとの既定の効果を使う
    if (ab.actions.length) {
      applyActions(state, u.side, scaleActions(ab.actions, pw), { unit: u, hits, src, durDefault: dur, undispellable: ab.undispellable });
    } else {
      switch (ab.kind) {
        case 'heal':
          for (const a of allies) a.hp = Math.min(a.def.stats.hp, a.hp + a.def.stats.hp * 0.25 * pw);
          break;
        case 'guard':
          for (const a of allies) addBuff(a, 'guard', 1 - 0.3 * pw, dur, src, ab.undispellable);
          break;
        case 'atkup':
          for (const a of allies) { addBuff(a, 'ranged', 1 + 0.2 * pw, dur, src, ab.undispellable); addBuff(a, 'melee', 1 + 0.2 * pw, dur, src, ab.undispellable); }
          break;
        case 'speedup':
          for (const a of allies) addBuff(a, 'mobility', 1 + 0.3 * pw, dur, src, ab.undispellable);
          break;
        case 'stun':
          for (const e of hits) addBuff(e, 'stun', 1, P.STUN_TIME, 'stun');
          break;
        case 'slow':
          for (const e of hits) addBuff(e, 'mobility', 0.6, dur, src);
          break;
        case 'weaken':
          for (const e of hits) { addBuff(e, 'ranged', 0.8, dur, src); addBuff(e, 'melee', 0.8, dur, src); }
          break;
        default:
          break;
      }
    }
    emit(state, u.side, 'ability', { unit: u, name: ab.name });
  }

  /**
   * いま戦術技を撃つと、どの版(通常 / EB / SQUAD SP)になるか。
   * EBは条件を満たすと戦術技が置き換わる(画面の「Lv.戦術技」表示)。SQUAD SPはRUSH中に1度だけ。
   */
  function spMode(state, side, slot) {
    const S = state.sides[side];
    const u = S.units[slot];
    const sp = u && u.def.sp;
    if (!sp) return null;
    const cost = spCost(u);
    if (S.sq.rushLeft > 0 && sp.squad && !S.sq.squadSpUsed) return { mode: 'SQ', name: sp.squad.name, cost, power: sp.squad.power, shape: sp.squad.shape, reach: sp.squad.reach, actions: sp.squad.actions, description: sp.squad.description, summons: sp.squad.summons };
    const partner = sp.united && !u.unitedUsed && u.state === 'field' && unitedPartner(state, u);
    if (partner) return { mode: 'UT', name: sp.united.name, cost, power: sp.united.power, shape: sp.united.shape, reach: sp.united.reach, actions: sp.united.actions, description: sp.united.description, summons: sp.united.summons, partner };
    if (S.eb.enabled && sp.eb && !u.ebUsed && S.eb.level >= sp.eb.level) return { mode: 'EB', name: sp.eb.name, cost, power: sp.eb.power, shape: sp.eb.shape, reach: sp.eb.reach, actions: sp.eb.actions, description: sp.eb.description, summons: sp.eb.summons, ebLevel: sp.eb.level, setAfter: sp.eb.setAfter };
    return { mode: 'SP', name: sp.name, cost, power: sp.power, shape: sp.shape, reach: sp.reach, actions: sp.actions, description: sp.description, summons: sp.summons };
  }

  // PLスキル「SPコストがNの場合、初回使用SPコストをMダウン」
  function spCost(u) {
    const base = u.def.sp.cost;
    const d = u.spCostDown;
    return d && !u.spUses && base === d.when ? Math.max(0, base - d.down) : base;
  }

  // ユニテッドSPのパートナー: 出撃中で、近くにいる味方(パートナー名にMS名が一致)
  function unitedPartner(state, u) {
    const names = u.def.sp.united.partners;
    return fieldUnits(state, u.side).find((a) => a !== u && !a.summon && names.includes(normName(a.def.msName)) && dist(a, u) <= P.UNITED_RANGE) || null;
  }

  function canUseSP(state, side, slot) {
    const u = state.sides[side].units[slot];
    if (!u || !u.def.sp || u.state !== 'field' || isStunned(u) || state.over) return false;
    return state.sides[side].sp >= spCost(u);
  }

  function spTargets(state, u, mode) {
    const m = mode || spMode(state, u.side, u.def.slot);
    const enemies = fieldUnits(state, 1 - u.side).filter((e) => !isHidden(e));
    const structs = state.structs.filter((s) => s.side !== u.side && s.hp > 0);
    const near = (t) => dist(t, u) - (t.radius || 0) <= m.reach;
    // 制圧は拠点/戦艦のみを攻撃する
    const pool = (u.def.ptype === '制圧' ? structs : enemies.concat(u.def.ptype === '殲滅' ? structs : [])).filter(near);
    if (!pool.length) return [];
    pool.sort((a, b) => dist(a, u) - dist(b, u));
    // 誘導中の敵ユニットが射程内にいれば主目標として吸われる(制圧は除く)
    const taunter = u.def.ptype !== '制圧' ? pool.find((t) => !t.isStruct && t.buffs.some((b) => b.stat === 'taunt')) : null;
    const main = taunter || pool[0];
    if (m.shape === 'single') return [main];
    if (m.shape === 'area') return pool.filter((t) => dist(t, main) <= P.SP_AREA_RADIUS);
    // 貫通: 自分→主目標の直線付近
    const dx = main.x - u.x, dy = main.y - u.y, len = Math.hypot(dx, dy) || 1;
    return pool.filter((t) => {
      const px = t.x - u.x, py = t.y - u.y;
      const along = (px * dx + py * dy) / len;
      const off = Math.abs(px * dy - py * dx) / len;
      return along >= 0 && along <= m.reach && off <= 0.05;
    });
  }

  function useSP(state, side, slot) {
    if (!canUseSP(state, side, slot)) return false;
    const S = state.sides[side];
    const u = S.units[slot];
    const m = spMode(state, side, slot);
    const targets = spTargets(state, u, m);
    if (!targets.length) return false;
    S.sp -= m.cost;
    u.spUses++;
    const label = { EB: 'EB戦術技', SQ: 'SQUAD SP', UT: 'UNITED SP' }[m.mode] || '戦術技';
    log(state, side, `${u.def.msName}が${label}「${m.name}」を発動${m.partner ? `(${m.partner.def.msName}と連携)` : ''}`);
    const dmg = m.power * P.SP_DAMAGE_PER_POWER * statMult(u, 'sp');
    const execute = m.actions.some((a) => a.type === 'execute');
    for (const t of targets) {
      dealDamage(state, u, t, dmg, { sp: true });
      if (execute && !t.isStruct && t.state === 'field') dealDamage(state, u, t, t.hp, { sp: true, raw: true });
      state.effects.push({ type: 'beam', x: u.x, y: u.y, tx: t.x, ty: t.y, color: m.mode, t: 0, life: 0.5 });
      if (m.partner) state.effects.push({ type: 'beam', x: m.partner.x, y: m.partner.y, tx: t.x, ty: t.y, color: m.mode, t: 0, life: 0.5 });
    }
    applyActions(state, side, m.actions, { unit: u, hits: targets, src: 'sp' + u.id, durDefault: P.DEFAULT_EFFECT_TIME });
    if (m.summons) spawnSummons(state, u, m.summons, m.mode);
    if (m.mode === 'EB') {
      u.ebUsed = true;
      setEb(state, side, S.eb.level - m.ebLevel);
      if (m.setAfter != null) setEb(state, side, m.setAfter);
      else setEb(state, side, S.eb.level + 1); // 実測: EB戦術技もLv.を下げた後に戦術技発動分として+1される(例: 3→0→1)
      state.banner = { text: 'ECHOES BEAT', side, t: 0, life: 1.2 };
    } else {
      if (m.mode === 'SQ') { S.sq.squadSpUsed = true; u.squadUsed = true; }
      if (m.mode === 'UT') { u.unitedUsed = true; state.banner = { text: 'UNITED SP', side, t: 0, life: 1.2 }; }
      // 「味方ユニットが戦術技を発動するとEBLv.が上がる」
      setEb(state, side, S.eb.level + 1);
    }
    emit(state, side, 'sp', { unit: u });
    return true;
  }

  // ---------- 作戦カード ----------

  function canUseTactic(state, side, which) {
    const t = state.sides[side].tactics[which];
    return !!t && !t.used && !t.locked && !state.over;
  }

  function useTactic(state, side, which) {
    if (!canUseTactic(state, side, which)) return false;
    const t = state.sides[side].tactics[which];
    t.used = true;
    applyActions(state, side, parseEffects(t.def.text).actions, { unit: null, src: 'tac' + which + side, durDefault: P.DEFAULT_EFFECT_TIME });
    log(state, side, `作戦カード「${t.def.name}」を使用`);
    state.banner = { text: t.def.name, side, t: 0, life: 1.4 };
    return true;
  }

  // ---------- ダメージ ----------

  function isDefended(state, st) {
    return fieldUnits(state, st.side).some((d) => d.def.ptype === '防衛' && !d.decoy && laneTarget(state, st.side, d.defendLane) === st && dist(d, st) <= P.DEFEND_RADIUS + st.radius);
  }

  function dealDamage(state, att, tgt, raw, opt) {
    let dmg = raw;
    let crit = false;
    if (!opt.raw) {
      if (state.rng() < P.CRIT_RATE) { dmg *= P.CRIT_MULT; crit = true; } // 戦術技にもクリティカルが出る(動画で確認)
      if (tgt.isStruct) {
        dmg *= (opt.sp ? P.SP_STRUCT_DAMAGE : P.STRUCT_DAMAGE) * statMult(att, 'struct') * timedMult(state.sides[tgt.side].structGuard);
        if (att.def.ptype === '制圧' && !opt.sp) dmg *= P.SUPPRESS_STRUCT;
        if (isDefended(state, tgt)) dmg *= P.DEFENDED_STRUCT;
      } else {
        if (TYPE_ADVANTAGE[att.def.ptype] === tgt.def.ptype) dmg *= P.TYPE_ADV;
        else if (TYPE_ADVANTAGE[tgt.def.ptype] === att.def.ptype) dmg *= P.TYPE_DISADV;
        dmg *= statMult(tgt, 'guard') * (opt.sp ? statMult(tgt, 'spGuard') : 1);
      }
    }
    dmg = Math.max(1, Math.round(dmg));
    tgt.hp -= dmg;
    // 隠密は攻撃が当たると解除される
    if (!tgt.isStruct && isHidden(tgt)) tgt.buffs = tgt.buffs.filter((b) => b.stat !== 'stealth');
    state.effects.push({ type: 'num', x: tgt.x, y: tgt.y, text: String(dmg), crit, t: 0, life: 0.9 });
    if (tgt.isStruct) {
      if (tgt.hp <= 0) {
        tgt.hp = 0;
        log(state, att.side, `${tgt.side === 0 ? 'プレイヤー' : 'CPU'}の${tgt.kind === 'ship' ? '戦艦' : (tgt.lane === 0 ? '左拠点' : '右拠点')}を撃破`);
        state.effects.push({ type: 'ring', x: tgt.x, y: tgt.y, r: 0.15, color: 'boom', t: 0, life: 1.0 });
        if (tgt.kind === 'ship') finish(state, att.side, '戦艦撃破');
      }
    } else if (tgt.hp <= 0 && tgt.state === 'field' && tgt.summon) {
      tgt.state = 'gone';
      tgt.hp = 0;
      state.effects.push({ type: 'ring', x: tgt.x, y: tgt.y, r: 0.04, color: 'boom', t: 0, life: 0.5 });
    } else if (tgt.hp <= 0 && tgt.state === 'field') {
      tgt.state = 'repair';
      tgt.repairLeft = P.REPAIR_TIME;
      tgt.hp = 0;
      tgt.buffs = [];
      // 撤退したユニットの常時発動スキルが味方に配っていた効果を外す
      for (const x of state.sides[tgt.side].units) x.buffs = x.buffs.filter((b) => b.src !== 'cond' + tgt.id && b.src !== 'sqmax' + tgt.id);
      tgt.condOn = false; tgt.maxOn = false; tgt.spRegenOn = false;
      log(state, att.side, `${tgt.def.msName}を撃破`);
      state.effects.push({ type: 'ring', x: tgt.x, y: tgt.y, r: 0.06, color: 'boom', t: 0, life: 0.6 });
      emit(state, att.side, 'kill', { unit: att.state === 'field' ? att : null });
      emit(state, tgt.side, 'retreatSelf', { unit: tgt });
      emit(state, tgt.side, 'allyRetreat', { exclude: tgt });
    }
  }

  function finish(state, winner, reason) {
    if (state.over) return;
    state.over = true;
    state.winner = winner;
    state.reason = reason;
    log(state, winner == null ? -1 : winner, reason);
  }

  function structPercent(state, side) {
    const ss = state.structs.filter((s) => s.side === side);
    return ss.reduce((a, s) => a + s.hp, 0) / ss.reduce((a, s) => a + s.maxHp, 0);
  }

  // ---------- ユニットの自動行動 ----------

  function chooseTarget(state, u) {
    const enemySide = 1 - u.side;
    if (u.def.ptype === '制圧') return laneTarget(state, enemySide, u.lane);
    const enemies = fieldUnits(state, enemySide).filter((e) => !isHidden(e));
    // 誘導: ロックオン距離内の敵のターゲットを自分に集める
    const taunter = enemies.find((e) => e.buffs.some((b) => b.stat === 'taunt') && dist(e, u) <= P.AGGRO_RADIUS);
    if (taunter) return taunter;
    if (u.def.ptype === '防衛') {
      const dp = defendPoint(state, u);
      const threats = enemies.filter((e) => dist(e, dp) <= P.DEFENSE_LEASH);
      threats.sort((a, b) => dist(a, u) - dist(b, u));
      return threats[0] || null;
    }
    // 殲滅: 近くの敵ユニット(同じレーンを優先)、いなければレーンの拠点/戦艦
    let best = null, bestScore = Infinity;
    for (const e of enemies) {
      const d = dist(e, u);
      if (d > P.AGGRO_RADIUS) continue;
      const score = d + (Math.abs(e.x - P.LANE_X[u.lane]) > 0.25 ? 0.15 : 0);
      if (score < bestScore) { bestScore = score; best = e; }
    }
    return best || laneTarget(state, enemySide, u.lane);
  }

  // 距離 d で使える武器のうちダメージが最大のもの
  function bestWeapon(u, d) {
    let best = null, bestDmg = 0;
    for (const w of u.def.weapons) {
      if (d > w.reach) continue;
      const v = u.def.stats[w.kind] * statMult(u, w.kind);
      if (v > bestDmg) { bestDmg = v; best = w; }
    }
    return best;
  }

  // 近づく目標距離: 攻撃力の高い方の武器の射程
  function engageReach(u) {
    let w = u.def.weapons[0];
    for (const x of u.def.weapons) if (u.def.stats[x.kind] > u.def.stats[w.kind]) w = x;
    return w.reach;
  }

  function moveToward(u, tx, ty, stopAt, dt) {
    const dx = tx - u.x, dy = ty - u.y;
    const d = Math.hypot(dx, dy);
    if (d <= stopAt) return;
    const speed = u.def.stats.mobility * P.SPEED_PER_MOBILITY * statMult(u, 'mobility');
    const step = Math.min(speed * dt, d - stopAt);
    u.x += (dx / d) * step;
    u.y += (dy / d) * step;
  }

  function onLock(state, u, target) {
    if (!target) return;
    if (target.isStruct) { emit(state, u.side, 'lockStruct', { unit: u }); return; }
    emit(state, u.side, 'lockUnit', { unit: u });
    if (target.targetRef !== u) emit(state, u.side, 'lockOneSided', { unit: u });
    if (fieldUnits(state, u.side).some((a) => a !== u && a.targetRef === target)) emit(state, u.side, 'lockShared', { unit: u });
  }

  function updateUnit(state, u, dt) {
    if (u.summon) {
      u.life -= dt;
      if (u.life <= 0) { u.state = 'gone'; return; }
      if (u.decoy) { for (const b of u.buffs) b.left -= dt; u.buffs = u.buffs.filter((b) => b.left > 0); return; }
    }
    for (const b of u.buffs) b.left -= dt;
    u.buffs = u.buffs.filter((b) => b.left > 0);
    if (u.abilityCd > 0) u.abilityCd -= dt;
    const ab = u.def.ability;
    if (ab && ab.auto && ab.periodic && ab.kind !== 'none') {
      u.periodicT += dt;
      if (u.periodicT >= P.PERIODIC_ABILITY) { u.periodicT = 0; applyAbility(state, u); }
    }
    updateSkillState(state, u, dt);
    if (u.state !== 'field') return;

    if (u.buffs.some((b) => b.stat === 'stun')) return;
    const target = chooseTarget(state, u);
    u.targetRef = target;
    if (target && target !== u.lastTarget) { u.lastTarget = target; onLock(state, u, target); }
    if (u.state !== 'field') return;
    if (!target) {
      const dp = defendPoint(state, u);
      moveToward(u, dp.x, dp.y, 0.01, dt);
    } else {
      const d = dist(u, target) - (target.radius || 0);
      const reach = engageReach(u);
      if (d > reach) moveToward(u, target.x, target.y, reach + (target.radius || 0) - 0.005, dt);
      u.atkTimer -= dt;
      if (u.atkTimer <= 0) {
        const d2 = dist(u, target) - (target.radius || 0);
        const w = bestWeapon(u, d2);
        if (w) {
          u.atkTimer = P.ATTACK_INTERVAL;
          const atk = u.def.stats[w.kind] * statMult(u, w.kind);
          state.effects.push({ type: w.kind === 'ranged' ? 'shot' : 'slash', x: u.x, y: u.y, tx: target.x, ty: target.y, side: u.side, t: 0, life: 0.25 });
          dealDamage(state, u, target, atk * P.DAMAGE_PER_ATK, {});
        } else {
          u.atkTimer = 0;
        }
      }
    }
    u.x = Math.min(0.97, Math.max(0.03, u.x));
    u.y = Math.min(P.FIELD_LEN - 0.02, Math.max(0.02, u.y));
  }

  // 味方同士が重ならないように軽く押し離す
  function separate(state) {
    const all = fieldUnits(state, 0).concat(fieldUnits(state, 1));
    const minD = 0.045;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j];
        if (a.side !== b.side) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.0001;
        if (d >= minD) continue;
        const push = (minD - d) / 2;
        a.x -= (dx / d) * push; a.y -= (dy / d) * push;
        b.x += (dx / d) * push; b.y += (dy / d) * push;
      }
    }
  }

  // ---------- 1ステップ進める ----------

  function tickTimed(list, dt) {
    for (const x of list) x.left -= dt;
    return list.filter((x) => x.left > 0);
  }

  function step(state, dt) {
    if (state.over) return;
    state.time += dt;
    state.count = Math.max(0, P.TIME_LIMIT - state.time);
    for (const s of state.sides) {
      s.spRegen = tickTimed(s.spRegen, dt);
      s.costRegen = tickTimed(s.costRegen, dt);
      s.summons = s.summons.filter((x) => x.state === 'field');
      s.structGuard = tickTimed(s.structGuard, dt);
      const plSpMult = fieldUnits(state, s.side).some((u) => u.spRegenOn) ? P.PL_SP_REGEN_BOOST : 1;
      const rushSpMult = s.sq.rushLeft > 0 ? P.SQ_RUSH_SP_MULT : 1;
      s.sp = Math.min(P.SP_MAX, s.sp + P.SP_REGEN * timedMult(s.spRegen) * plSpMult * rushSpMult * dt);
      if (s.sq.rushLeft > 0) {
        s.sq.rushLeft = Math.max(0, s.sq.rushLeft - dt);
        if (s.sq.rushLeft === 0) s.cost = Math.min(costMax(s), s.cost);
      } else if (!s.sq.rushUsed) {
        addSq(state, s.side, P.SQ_PASSIVE * dt);
      }
      s.cost = Math.min(costMax(s), s.cost + P.COST_REGEN * timedMult(s.costRegen) * dt);
      for (const u of s.units) {
        if (u.state === 'repair') {
          u.repairLeft -= dt;
          if (u.repairLeft <= 0) { u.state = 'hand'; u.hp = u.def.stats.hp; }
        }
      }
    }
    for (const side of [0, 1]) {
      const ai = state.ai[side];
      if (typeof ai === 'function') ai(state, side, dt);
      else if (ai && typeof ai.think === 'function') ai.think(state, side, dt);
      else if (ai) cpuThink(state, side, dt);
    }
    for (const side of [0, 1]) for (const u of fieldUnits(state, side)) {
      if (state.over) break;
      updateUnit(state, u, dt);
    }
    separate(state);
    for (const e of state.effects) e.t += dt;
    state.effects = state.effects.filter((e) => e.t < e.life);
    if (state.banner) { state.banner.t += dt; if (state.banner.t > state.banner.life) state.banner = null; }
    if (state.cutin) { state.cutin.t += dt; if (state.cutin.t > state.cutin.life) state.cutin = null; }
    if (!state.over && state.count <= 0) {
      const a = structPercent(state, 0), b = structPercent(state, 1);
      finish(state, a > b ? 0 : b > a ? 1 : null, `時間切れ(残耐久 ${Math.round(a * 100)}% 対 ${Math.round(b * 100)}%)`);
    }
  }

  // ---------- CPU ----------
  // ai[side] = { level: 'easy' | 'normal' | 'hard' }。判断間隔と貯めるコストが変わる。

  const AI_LEVELS = {
    easy: { interval: 2.0, reserve: 4, spChance: 0.4 },
    normal: { interval: 1.0, reserve: 2, spChance: 0.8 },
    hard: { interval: 0.5, reserve: 0, spChance: 1.0 },
  };

  // 作戦カードを今使う価値があるか(効果文の中身から判断する)
  function tacticWorthNow(state, side, which) {
    const t = state.sides[side].tactics[which];
    if (!canUseTactic(state, side, which)) return false;
    const S = state.sides[side];
    const acts = parseEffects(t.def.text).actions;
    const has = (type, f) => acts.some((a) => a.type === type && (!f || f(a)));
    const mine = fieldUnits(state, side), enemies = fieldUnits(state, 1 - side);
    const fighting = mine.filter((u) => u.targetRef && !u.targetRef.isStruct && dist(u, u.targetRef) < 0.3).length;
    if (has('costDownS')) return S.units.some((u) => !u.everDeployed && u.def.terrainRank === 'S');
    if (has('nextCostZero')) return S.units.some((u) => u.state === 'hand');
    if (has('repair')) return S.units.filter((u) => u.state === 'repair' && u.repairLeft > 10).length >= 2;
    if (has('dispel')) return enemies.reduce((n, e) => n + e.buffs.filter(isPositive).length, 0) >= 3;
    if (has('cleanse')) return mine.reduce((n, u) => n + u.buffs.filter((b) => !isPositive(b)).length, 0) >= 2;
    if (has('recall')) return mine.some((u) => u.hp / u.def.stats.hp < 0.25);
    if (has('transam')) return mine.some((u) => u.def.ability && /トランザム/.test(u.def.ability.name) && state.time <= u.abilityUntil);
    if (has('heal')) return mine.length >= 2 && mine.reduce((a, u) => a + u.hp / u.def.stats.hp, 0) / mine.length < 0.55;
    if (has('buff', (a) => a.scope === 'structs')) return state.structs.some((s) => s.side === side && s.hp > 0 && enemies.filter((e) => e.targetRef === s).length >= 2);
    if (has('buff', (a) => a.scope === 'enemies')) return enemies.length >= 3;
    if (has('buff', (a) => a.scope === 'allies' || a.scope.startsWith('alliesCost'))) return fighting >= 3 || (S.sq.rushLeft > 0 && mine.length >= 3);
    if (has('spRegen') || has('costRegen')) return state.count < 172;
    if (has('cost') || has('sp')) return S.cost < 6 && S.units.some((u) => u.state === 'hand');
    return state.count < 120;
  }

  function cpuThink(state, side, dt) {
    const ai = state.ai[side];
    const cfg = AI_LEVELS[ai.level] || AI_LEVELS.normal;
    ai._t = (ai._t || 0) + dt;
    if (ai._t < cfg.interval) return;
    ai._t = 0;
    const me = state.sides[side];
    const enemySide = 1 - side;
    const enemies = fieldUnits(state, enemySide);
    const mine = fieldUnits(state, side);
    const ownHalf = (e) => (side === 1 ? e.y < P.FIELD_LEN * 0.6 : e.y > P.FIELD_LEN * 0.4);

    // 0. SQUAD RUSH と作戦カード
    if (canRush(state, side) && mine.length >= 2) { startRush(state, side); return; }
    for (const which of ['main', 'sub']) {
      if (tacticWorthNow(state, side, which)) { useTactic(state, side, which); return; }
    }

    // 1. 自陣に入った敵の制圧を、防衛で止める
    for (const lane of [0, 1]) {
      const threat = enemies.some((e) => e.def.ptype === '制圧' && e.lane === lane && ownHalf(e));
      if (!threat) continue;
      if (mine.some((u) => u.def.ptype === '防衛' && u.defendLane === lane)) continue;
      const idle = mine.find((u) => u.def.ptype === '防衛' && !enemies.some((e) => e.lane === u.defendLane && ownHalf(e)));
      if (idle && canSwitchDefense(state, side, idle.def.slot)) { switchDefense(state, side, idle.def.slot); return; }
      const hand = me.units.find((u) => u.def.ptype === '防衛' && canDeploy(state, side, u.def.slot));
      if (hand) { deploy(state, side, hand.def.slot, lane); return; }
    }

    // 2. 戦術技: 当たる相手がいれば使う(EB/SQUAD SPに置き換わっていればそちらが出る)
    for (const u of mine) {
      if (canUseSP(state, side, u.def.slot) && spTargets(state, u).length && state.rng() < cfg.spChance) {
        useSP(state, side, u.def.slot);
        return;
      }
    }

    // 3. MSアビリティ: 交戦中に使う
    for (const u of mine) {
      if (!canUseAbility(state, side, u.def.slot)) continue;
      if (me.cost - u.def.ability.cost < cfg.reserve) continue;
      const busy = u.targetRef && !u.targetRef.isStruct ? dist(u, u.targetRef) < 0.3 : u.def.ptype === '制圧' && u.targetRef && dist(u, u.targetRef) < 0.2;
      if (busy) { useAbility(state, side, u.def.slot); return; }
    }

    // 4. 出撃: 開始直後は早期出撃ボーナスを取りに行き、その後は払える中で高コストのものから
    const ready = me.units.filter((u) => u.state === 'hand');
    if (!ready.length) return;
    const early = !me.earlyBonusUsed && state.count > P.EARLY_SORTIE_COUNT;
    const cost = (u) => deployCost(state, side, u.def.slot);
    const affordable = ready.filter((u) => cost(u) <= me.cost - (early ? 0 : cfg.reserve));
    if (!affordable.length) return;
    let pick;
    if (early) pick = affordable.slice().sort((a, b) => cost(a) - cost(b))[0];
    else {
      const maxCost = Math.max(...ready.map(cost));
      // 一番重いユニットを出せるまで少し待つ(全部出し切らないように)
      if (me.cost < maxCost && mine.length >= 2 && state.rng() < 0.5) return;
      pick = affordable.slice().sort((a, b) => cost(b) - cost(a))[0];
    }
    deploy(state, side, pick.def.slot, chooseLane(state, side, pick));
  }

  function chooseLane(state, side, u) {
    const enemySide = 1 - side;
    const enemies = fieldUnits(state, enemySide);
    const mine = fieldUnits(state, side);
    const count = (arr, lane, f) => arr.filter((x) => x.lane === lane && (!f || f(x))).length;
    if (u.def.ptype === '防衛') {
      return count(enemies, 0, (e) => e.def.ptype === '制圧') >= count(enemies, 1, (e) => e.def.ptype === '制圧') ? 0 : 1;
    }
    if (u.def.ptype === '制圧') {
      // 守りの薄いレーン。同点なら拠点の耐久が低い方
      const def0 = count(enemies, 0), def1 = count(enemies, 1);
      if (def0 !== def1) return def0 < def1 ? 0 : 1;
      return laneTarget(state, enemySide, 0).hp <= laneTarget(state, enemySide, 1).hp ? 0 : 1;
    }
    // 殲滅: 敵が多く、味方が少ないレーン
    const s0 = count(enemies, 0) - count(mine, 0), s1 = count(enemies, 1) - count(mine, 1);
    if (s0 !== s1) return s0 > s1 ? 0 : 1;
    return state.rng() < 0.5 ? 0 : 1;
  }

  return {
    P, TACTICS, buildDeck, buildUnits, createBattle, step, parseEffects, parseTrigger,
    canDeploy, deploy, deployCost, deployZone, abilityCost, defenseSwitchCost, canUseSP, useSP, spMode, canUseAbility, useAbility, canSwitchDefense, switchDefense,
    canRush, startRush, canUseTactic, useTactic, costMax, fieldUnits,
    structPercent, laneTarget, isDefended, isPositive, AI_LEVELS, structPos, chooseTarget, spTargets, summonSpec,
  };
});
