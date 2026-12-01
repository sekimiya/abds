/*
 * バトルシミュ(battle.html)と戦術マップ(tacmap.html)で共通の部品。
 * カードデータの読み込み、デッキコードの読み取り、デッキの選択肢、ランダムデッキ。
 * battle_engine.js の後に読み込む。classic script なので、ここの const/let は後のスクリプトから見える。
 */
'use strict';
const E = window.BattleEngine;
const IMG = (n) => './images/cards/' + encodeURIComponent(n) + '.jpg';
const TYPE_COLOR = { '殲滅': '#ff6a3d', '制圧': '#3d8bff', '防衛': '#3ddc84' };
const TERRAIN_BG = { ground: '#2c3a2a', space: '#121729', desert: '#4a3d27', water: '#173a52' };
const TERRAIN_NAME = { ground: '地上', space: '宇宙', desert: '砂漠', water: '水中' };

// 地形ごとの戦場の背景(グラデーション+模様。宇宙=星、地上=草、砂漠=砂丘、水中=波)。
// 毎フレーム描くと重いので、地形と大きさごとに一度だけ別のキャンバスに描いて使い回す
const TERRAIN_STYLE = {
  ground: { top: '#34502c', bottom: '#263f22' },
  space: { top: '#070b22', bottom: '#141b3f' },
  desert: { top: '#7a6033', bottom: '#5a4524' },
  water: { top: '#0f4a70', bottom: '#0b3150' },
};
const terrainCache = {};
// z / ox / oy: 戦術マップの拡大(倍率と、表示の左上の位置px)。省略時は等倍
function drawTerrainBg(ctx, terrain, w, h, dpr, z = 1, ox = 0, oy = 0) {
  const key = `${terrain}:${w}:${h}:${dpr}`;
  let cv = terrainCache[key];
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    const st = TERRAIN_STYLE[terrain] || TERRAIN_STYLE.ground;
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, st.top); grad.addColorStop(0.5, st.bottom); grad.addColorStop(1, st.top);
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    // 模様の位置は毎回同じになるよう固定の乱数で決める
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    if (terrain === 'space') {
      for (let i = 0; i < Math.round(w * h / 1800); i++) {
        const r = rnd() < 0.85 ? 0.6 + rnd() * 0.5 : 1.2 + rnd() * 0.6;
        g.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.6})`;
        g.beginPath(); g.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2); g.fill();
      }
      const neb = g.createRadialGradient(w * 0.7, h * 0.35, 0, w * 0.7, h * 0.35, w * 0.6);
      neb.addColorStop(0, 'rgba(120,90,200,0.16)'); neb.addColorStop(1, 'rgba(120,90,200,0)');
      g.fillStyle = neb; g.fillRect(0, 0, w, h);
    } else if (terrain === 'ground') {
      g.strokeStyle = 'rgba(160,220,120,0.13)'; g.lineWidth = 1;
      for (let i = 0; i < Math.round(w * h / 700); i++) {
        const x = rnd() * w, y = rnd() * h, len = 3 + rnd() * 4, lean = (rnd() - 0.5) * 3;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + lean, y - len); g.stroke();
      }
    } else if (terrain === 'desert') {
      g.strokeStyle = 'rgba(255,225,160,0.14)'; g.lineWidth = 1.5;
      for (let y = 10; y < h; y += 22) {
        const ph = rnd() * Math.PI * 2, amp = 3 + rnd() * 4;
        g.beginPath();
        for (let x = 0; x <= w; x += 6) { const yy = y + Math.sin(x / 40 + ph) * amp; if (x === 0) g.moveTo(x, yy); else g.lineTo(x, yy); }
        g.stroke();
      }
    } else if (terrain === 'water') {
      g.strokeStyle = 'rgba(150,215,255,0.14)'; g.lineWidth = 1.2;
      for (let y = 8; y < h; y += 16) {
        const ph = rnd() * Math.PI * 2;
        g.beginPath();
        for (let x = 0; x <= w; x += 4) { const yy = y + Math.sin(x / 12 + ph) * 2; if (x === 0) g.moveTo(x, yy); else g.lineTo(x, yy); }
        g.stroke();
      }
      g.fillStyle = 'rgba(200,235,255,0.18)';
      for (let i = 0; i < Math.round(w * h / 6000); i++) { g.beginPath(); g.arc(rnd() * w, rnd() * h, 1 + rnd() * 2, 0, Math.PI * 2); g.fill(); }
    }
    terrainCache[key] = cv;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (z === 1 && !ox && !oy) ctx.drawImage(cv, 0, 0);
  else ctx.drawImage(cv, -ox * dpr, -oy * dpr, cv.width * z, cv.height * z);
  ctx.restore();
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let DETAILS = null;   // card_details.json
let SAMPLES = [];     // decks.json
const getOcr = (n) => { const d = DETAILS && DETAILS[n]; return d ? (d.ocr_data || d) : null; };

// ================= デッキの読み込み =================

function readLS(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }

// index.html の DeckManager.parseCode と同じ形式(base64のカード番号カンマ区切り)
function parseDeckCode(text) {
  let raw = (text || '').trim();
  if (!raw) return null;
  if (raw.includes('#')) raw = raw.slice(raw.indexOf('#') + 1);
  raw = raw.replace(/&(rec|copy)$/, '');
  try {
    // 11, 12番目はメイン/サブ作戦カード(DeckManager.generateCode)
    const nums = decodeURIComponent(escape(atob(decodeURIComponent(raw)))).split(',');
    return nums.length >= 10 ? { cards: nums.slice(0, 10), tactics: { main: nums[10] || null, sub: nums[11] || null } } : null;
  } catch { return null; }
}

function deckSources() {
  const list = [];
  const auto = readLS('gab_autosave');
  if (auto && Array.isArray(auto.cards) && auto.cards.some((n) => n)) list.push({ id: 'auto', label: '編集中のデッキ(デッキシミュ)', cards: auto.cards, tactics: { main: auto.tacticsMain, sub: auto.tacticsSub } });
  const saved = readLS('gab_decks') || {};
  for (const d of Object.values(saved)) if (d && Array.isArray(d.cards)) list.push({ id: 'saved:' + d.name, label: '保存: ' + d.name, cards: d.cards, tactics: { main: d.tacticsMain, sub: d.tacticsSub } });
  for (const d of SAMPLES) list.push({ id: 'sample:' + d.id, label: 'サンプル: ' + d.deck_name, cards: d.cards, tactics: { main: d.tactics_main, sub: d.tactics_sub } });
  list.push({ id: 'random', label: 'ランダム(リンク重視)' });
  list.push({ id: 'code', label: 'デッキコードを貼り付け' });
  return list;
}

// リンクを1つ選び、そのリンクを持つPLを集めてリンクが発動するランダムデッキを作る。
// EBリンクならEB戦術技を持つMS、SQリンクならSQUAD SPを持つMSを優先する(EB/SQの動きが見られるように)
function randomDeck() {
  const ms = [], pl = [];
  for (const [num, v] of Object.entries(DETAILS)) {
    if (num.includes('_p')) continue;
    const o = v.ocr_data || v;
    if (!o || !o.stats || !o.cost) continue;
    if (o.type === 'MS' && o.weapon && o.weapon.main) ms.push(num);
    else if (o.type === 'PL' && ['殲滅', '制圧', '防衛'].includes(o.category)) pl.push(num);
  }
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const shuffle = (arr) => arr.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const linksOf = (n) => (getOcr(n).link_ability || []);
  const byLink = {};
  for (const n of pl) for (const l of linksOf(n)) (byLink[l.name] = byLink[l.name] || { pl: [], eb: false, sq: false }).pl.push(n);
  for (const n of pl) for (const l of linksOf(n)) { if (l.is_eb_link) byLink[l.name].eb = true; if (l.is_sq_link) byLink[l.name].sq = true; }
  const themes = Object.entries(byLink).filter(([, v]) => v.pl.length >= 4);
  const [link, info] = pick(themes);
  const plPick = shuffle(info.pl).slice(0, 4);
  while (plPick.length < 5) plPick.push(pick(pl));
  let msPool = ms.filter((n) => linksOf(n).some((l) => l.name === link));
  if (info.eb) msPool = ms.filter((n) => (getOcr(n).special_attack || {}).echoes_beat);
  if (info.sq) msPool = ms.filter((n) => (getOcr(n).special_attack || {}).squad_sp).concat(msPool);
  const msPick = [];
  const names = new Set();
  for (const n of shuffle(msPool).concat(shuffle(ms))) {
    const nm = getOcr(n).name;
    if (names.has(nm)) continue;
    names.add(nm); msPick.push(n);
    if (msPick.length === 5) break;
  }
  const cards = msPick.concat(plPick);
  return { cards, tactics: randomTactics(cards) };
}

// デッキで使える作戦カードからランダムに選ぶ(専用作戦カードがあれば優先)
function randomTactics(cards) {
  const active = E.buildDeck(cards, getOcr, 'ground').activeLinks;
  const usable = (prefix) => Object.entries(E.TACTICS).filter(([id, t]) => id.startsWith(prefix) && (!t.links || t.links.some((l) => active.includes(l))));
  const choose = (prefix) => {
    const list = usable(prefix);
    const special = list.filter(([, t]) => t.links);
    const from = special.length ? special : list;
    return from[Math.floor(Math.random() * from.length)][0];
  };
  return { main: choose('TM-'), sub: choose('TS-') };
}

// card_details.json と decks.json を読む(decks.json は無くてもよい)
async function loadCardData() {
  const [d, s] = await Promise.all([
    fetch('./data/card_details.json').then((r) => r.json()),
    fetch('./decks.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
  ]);
  DETAILS = d;
  SAMPLES = Array.isArray(s) ? s : [];
}

// スマホで不意に拡大されないようにする。iOS Safari は user-scalable=no を無視するので、
// ピンチ(gesture*、2本指の touchmove)を止める。ダブルタップ拡大は CSS の touch-action: manipulation で止める
// (touchend で止めるとボタンの素早い2回目のタップが効かなくなるので使わない)
(function preventZoom() {
  if (typeof document === 'undefined') return;
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  // PCのトラックパッドでのピンチ(ctrl+ホイール)も止める
  document.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
})();
