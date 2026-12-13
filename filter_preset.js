// ================================================================
// FilterPreset — カード検索の条件を保存して、ワンタップで呼び出す
// デッキを組む間に、同じ条件へ何度も戻れるようにする。保存先はこのブラウザ。
// index.html と mobile.html で共用。各ページの SearchPanel が次を用意する前提:
//   _filterState()      今の条件（シリーズ・BMを含む）を返す
//   _applyPreset(state) 条件を全部置き換えて検索する
//   _lockedType         'MS' | 'PL' | null（今選んでいる枠）
// ================================================================
const FilterPreset = {
  _KEY: 'abds_filter_presets',
  MAX: 20,
  _list: null,
  _load() {
    if (!this._list) {
      try { this._list = JSON.parse(localStorage.getItem(this._KEY) || '[]'); } catch (e) { this._list = null; }
      if (!Array.isArray(this._list)) this._list = [];
    }
    return this._list;
  },
  _store() {
    try { localStorage.setItem(this._KEY, JSON.stringify(this._list)); }
    catch (e) { Toast.show('保存できませんでした（ブラウザの保存領域がいっぱいです）', 'error'); }
  },
  // 並び順の違いや表示だけの切替を無視して、同じ条件かを比べるための文字列
  _sig(st) {
    const norm = v => Array.isArray(v) ? [...v].sort()
      : (v && typeof v === 'object')
        ? Object.fromEntries(Object.keys(v).sort()
            .filter(k => !(Array.isArray(v[k]) && !v[k].length))
            .map(k => [k, norm(v[k])]))
        : v;
    const s = norm(st || {});
    ['sqsp', 'eb', 'sqSkill', 'ebSkill'].forEach(k => delete s[k]); // 「詳細表示」のチェック
    return JSON.stringify(s);
  },
  // 条件から短い名前を作る（画面に出ているボタンの文字を使う）
  _autoName(st) {
    const txt = sel => [...new Set([...document.querySelectorAll(sel)].map(b => b.textContent.trim()).filter(Boolean))];
    const val = id => { const el = document.getElementById(id); return el && el.value ? (el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].textContent.trim() : el.value) : ''; };
    const p = [];
    if (!st.allSeries) p.push(...txt('.series-btn.active'));
    if (st.quickSeries) p.push(val('filterSeriesQuick') || st.quickSeries);
    if (st.bookmark) p.push('★BM');
    const links = Array.isArray(st.linkSelected) ? st.linkSelected : (st.linkSelected ? [st.linkSelected] : []);
    links.forEach(l => p.push('リンク:' + l));
    if (st.linkName) p.push('リンク:' + st.linkName);
    if (st.linkName2) p.push('リンク:' + st.linkName2);
    if (st.searchInput) p.push('「' + st.searchInput + '」');
    if (st.searchTextInput) p.push('文:' + st.searchTextInput);
    p.push(...txt('.cat-btn.active'), ...txt('.rarity-btn.active'));
    if (st.altArt) p.push('イラスト違い');
    const cMin = +(st.costMin ?? 0), cMax = +(st.costMax ?? 13);
    if (cMin > 0 && cMax < 13) p.push(cMin === cMax ? 'コスト' + cMin : 'コスト' + cMin + '〜' + cMax);
    else if (cMin > 0) p.push('コスト' + cMin + '以上');
    else if (cMax < 13) p.push('コスト' + cMax + '以下');
    [['mobility', '機動'], ['ranged', '射撃'], ['melee', '格闘'], ['hp', 'HP']].forEach(([k, l]) => { if (+st[k] > 0) p.push(l + st[k] + '以上'); });
    if (st.terrainType) p.push(st.terrainType + (st.terrainRank || ''));
    p.push(...txt('.tbtn[class*="active-"]'));
    if (st.skillName) p.push(st.skillName);
    if (st.illustrator) p.push(st.illustrator);
    const name = p.join(' / ') || 'すべてのカード';
    return name.length > 40 ? name.slice(0, 39) + '…' : name;
  },
  save() {
    const list = this._load();
    if (list.length >= this.MAX) { Toast.show(`プリセットは${this.MAX}件までです。不要なものを×で消してください`, 'info'); return; }
    const st = SearchPanel._filterState();
    const sig = this._sig(st);
    const dup = list.find(p => this._sig(p.state) === sig);
    if (dup) { Toast.show(`同じ条件のプリセット「${dup.name}」があります`, 'info'); return; }
    const def = this._autoName(st);
    const name = prompt('プリセット名（このままでも保存できます）', def);
    if (name === null) return;
    list.push({ name: name.trim().slice(0, 40) || def, type: SearchPanel._lockedType || null, state: st });
    this._store();
    this.render();
    Toast.show('プリセットを保存しました', 'success');
  },
  apply(i) {
    const p = this._load()[i];
    if (p) SearchPanel._applyPreset(p.state);
  },
  remove(i, ev) {
    if (ev) ev.stopPropagation();
    const list = this._load();
    if (!list[i] || !confirm(`プリセット「${list[i].name}」を削除しますか？`)) return;
    list.splice(i, 1);
    this._store();
    this.render();
  },
  rename(i, ev) {
    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
    const p = this._load()[i];
    if (!p) return;
    const name = prompt('プリセット名を変更', p.name);
    if (name === null || !name.trim()) return;
    p.name = name.trim().slice(0, 40);
    this._store();
    this.render();
  },
  render() {
    const box = document.getElementById('presetList');
    if (!box) return;
    const list = this._load();
    const t = SearchPanel._lockedType;
    let cur = '';
    try { cur = this._sig(SearchPanel._filterState()); } catch (e) { /* 初期化前 */ }
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    box.innerHTML = list.length ? list.map((p, i) => {
      const on = this._sig(p.state) === cur;
      const off = p.type && t && p.type !== t;
      const title = esc(p.name) + (off ? `（${p.type}の枠で保存した条件）` : '') + ' / 名前の変更は✎';
      return `<span class="fp-chip${on ? ' on' : ''}${off ? ' off' : ''}">`
        + `<button type="button" class="fp-name" title="${title}" onclick="FilterPreset.apply(${i})">`
        + (p.type ? `<b class="fp-type fp-${p.type}">${p.type}</b>` : '') + esc(p.name) + '</button>'
        + `<button type="button" class="fp-btn" title="名前を変更" aria-label="名前を変更" onclick="FilterPreset.rename(${i},event)">&#9998;</button>`
        + `<button type="button" class="fp-btn fp-del" title="削除" aria-label="削除" onclick="FilterPreset.remove(${i},event)">&times;</button></span>`;
    }).join('') : '<div class="fp-empty">今の条件を保存すると、ここからワンタップで呼び出せます</div>';
    const cnt = document.getElementById('presetCount');
    if (cnt) cnt.textContent = list.length ? `${list.length}/${this.MAX}` : '';
  },
};

(function () {
  const css = `
.fp-list{display:flex;flex-wrap:wrap;gap:4px}
.fp-chip{display:inline-flex;align-items:stretch;max-width:100%;border:1px solid #3a4a44;border-radius:4px;background:#161c1a;overflow:hidden}
.fp-chip.on{border-color:#68efbd;background:#1e2924;box-shadow:0 0 6px rgba(104,239,189,0.25)}
.fp-chip.off{opacity:0.45}
.fp-chip button{background:none;border:none;color:#ccc;cursor:pointer;font-size:0.72rem;font-family:inherit}
.fp-name{padding:4px 6px;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px}
.fp-chip.on .fp-name{color:#68efbd;font-weight:bold}
.fp-btn{padding:0 6px;color:#777 !important;border-left:1px solid #2a3330 !important}
.fp-btn:hover{color:#fff !important;background:#2a3330}
.fp-del:hover{background:#5a1f1f}
.fp-type{display:inline-block;font-size:0.6rem;padding:0 3px;margin-right:4px;border-radius:2px;background:#333;color:#aaa;vertical-align:1px}
.fp-type.fp-MS{background:#1f3a5a;color:#82b1ff}
.fp-type.fp-PL{background:#4a3a1a;color:#ffd54f}
.fp-empty{color:#666;font-size:0.7rem}
.fp-save{align-self:flex-start;padding:3px 10px;font-size:0.72rem;border:1px dashed #68efbd;border-radius:4px;background:transparent;color:#68efbd;cursor:pointer;font-family:inherit}
.fp-save:hover{background:#1e2924}
#presetCount{margin-left:auto;margin-right:6px;font-size:0.65rem;color:#666}
body.light .fp-chip{background:#f4f4f4;border-color:#ccc}
body.light .fp-chip button{color:#333}
body.light .fp-chip.on{background:#e3f7ef;border-color:#2a9d73}
body.light .fp-chip.on .fp-name{color:#1b7a57}
body.light .fp-btn{border-left-color:#ddd !important}
body.light .fp-save{color:#1b7a57;border-color:#2a9d73}
@media (pointer:coarse){.fp-chip button{font-size:0.8rem}.fp-name{padding:7px 8px}.fp-btn{padding:0 9px}}
`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
})();
