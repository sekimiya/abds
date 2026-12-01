#!/usr/bin/env python3
"""アーセナルコマンダー(AC)版デッキシミュレータのデータを生成する。

  python3 scripts/build_commander_data.py

入力: commander/ocr/<カード番号>.json(仕様は docs/OCR_AC_LAYOUT.md)
      commander/ocr/parallel/<番号>_p<N>.json(パラレル。ocr_data を省略するとベースのデータをコピー)
出力: commander/data/card_index.json / card_details.json / version.json /
      link_index.json(ACにリンクは無いので空) / tactics_cards.json(同じく空)

アーセナルベース側の data/ と rebuild_index.py には一切触れない。
UIはAB版のコードを流用しているので、AB互換のフィールド名(pilot_skill.effect など)も併せて出力する。
"""
import glob
import json
import os
import re
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AC_DIR = os.path.join(ROOT, 'commander')
OCR_DIR = os.path.join(AC_DIR, 'ocr')
IMG_DIR = os.path.join(AC_DIR, 'images')
DATA_DIR = os.path.join(AC_DIR, 'data')
IMG_URL = './images/'

TYPES = {'MS', 'PL', 'CMD'}
COLORS = {'赤', '緑', '青'}
CATEGORIES = {'MS': {'遠距離', '近距離'}, 'PL': {'殲滅', '制圧', '防衛'}, 'CMD': {'遠距離', '近距離'}}
SERIES_LABEL = {'TEST': 'オープンβ', 'PR': 'PR NEXT'}


def validate(num, o):
    errs = []
    t = o.get('type')
    if t not in TYPES:
        errs.append(f'type {t!r}')
    for c in o.get('colors') or []:
        if c not in COLORS:
            errs.append(f'color {c!r}')
    cat = o.get('category')
    if t in CATEGORIES and cat not in CATEGORIES[t]:
        errs.append(f'category {cat!r}')
    if t in ('MS', 'PL'):
        if not isinstance(o.get('cost'), int):
            errs.append('cost が整数でない')
        st = o.get('stats') or {}
        if not isinstance(st.get('atk'), int) or not isinstance(st.get('hp'), int):
            errs.append('stats.atk/hp が整数でない')
    if t == 'MS' and not o.get('special_attack'):
        errs.append('special_attack が無い')
    if t == 'PL' and not o.get('pilot_skill'):
        errs.append('pilot_skill が無い')
    if t == 'CMD' and not (o.get('commander_skill') and o.get('commander_system')):
        errs.append('commander_skill/system が無い')
    return [f'{num}: {e}' for e in errs]


def to_app_ocr(o):
    """ACのOCRデータにAB版UIが読むフィールド名を足す"""
    a = json.loads(json.dumps(o))
    ps = a.get('pilot_skill')
    if ps:
        ps.setdefault('effect', ps.get('description', ''))
    ab = a.get('ms_ability')
    if ab and ab.get('shape'):
        ab.setdefault('condition', ab['shape'])
    sp = a.get('special_attack')
    if sp and sp.get('shape'):
        sp.setdefault('attack_type', sp['shape'])
    a['color'] = a.get('colors') or []
    a['link_ability'] = []
    return a


# ---- バッジ分類(ACのカード文言から作成。対象はMSアビリティ・戦術技・PLスキル・コマンダースキル/システム) ----
# ステータス系: 自分/味方にかかる強化(ABの 遠/近/HP バッジに相当)。敵への「ダウン」は含めない
BUFF_RULES = [
    ('攻', r'\[攻撃力\][^。]*アップ|\[攻撃力\]をアップ|\[遠距離攻撃力\][^。]*アップ|\[近距離攻撃力\][^。]*アップ|\[遠/近攻撃力\]をアップ'),
    ('速', r'\[移動速度\][^。]*アップ'),
    ('SP', r'\[SP威力\][^。]*アップ'),
    ('軽減', r'被ダメージを軽減|受けるダメージを軽減'),
    ('回復', r'HPを[^。]*回復'),
]
# 効果系(ABの 貫通/範囲/スタン/変身 等に相当)
TAG_RULES = [
    ('貫通', lambda t, a: '貫通' in (a.get('target') or '')),
    ('範囲', lambda t, a: (a.get('target') or '').startswith('範囲')),
    ('連撃', lambda t, a: '連続攻撃' in t),
    ('スタン', lambda t, a: 'スタン' in t),
    ('変形', lambda t, a: '変形' in t),
    ('デバフ', lambda t, a: bool(re.search(r'\]をダウン|攻撃力ダウン|被ダメージをアップ|弱体化する', t))),
    ('誘導', lambda t, a: 'ターゲットを自身に向ける' in t),
    ('解除', lambda t, a: '弱体化状態を無効化' in t),
    ('CMD支援', lambda t, a: '味方コマンダー' in t and '場合' not in t),
    ('全体', lambda t, a: '全味方ユニット' in t),
    ('コスト', lambda t, a: bool(re.search(r'コスト(ゲージ)?を?回復|出撃コストをダウン|コストゲージ回復速度', t))),
    ('拠点', lambda t, a: bool(re.search(r'戦艦/拠点|拠点数', t))),
    ('修理', lambda t, a: '修理時間' in t),
    ('CT短縮', lambda t, a: 'クールタイムが短縮' in t),
]


def ability_blocks(o):
    return [o.get(k) for k in ('ms_ability', 'special_attack', 'pilot_skill', 'commander_skill', 'commander_system') if o.get(k)]


def card_badges(o):
    buffs, tags = [], []
    for a in ability_blocks(o):
        # 「リンクアビリティ[..]が発動している場合」はAB側の条件でACには無いので、その文は数えない
        t = '。'.join(x for x in (a.get('description') or '').split('。') if 'リンクアビリティ' not in x)
        for label, pat in BUFF_RULES:
            if label not in buffs and re.search(pat, t):
                buffs.append(label)
        for label, fn in TAG_RULES:
            if label not in tags and fn(t, a):
                tags.append(label)
    return buffs, tags


def cmd_conditions(o):
    """カードに書かれたコマンダー条件。[{kind:'name'|'trait', value}]"""
    conds = []
    for a in ability_blocks(o):
        t = a.get('description') or ''
        for m in re.finditer(r'味方コマンダーが\[([^\]]+)\]の場合', t):
            conds.append({'kind': 'name', 'value': m.group(1)})
        for m in re.finditer(r'特徴\[([^\]]+)\]を持つ味方コマンダー', t):
            conds.append({'kind': 'trait', 'value': m.group(1)})
    return conds


def cmd_target_traits(o):
    """コマンダースキル/システムが対象にする特徴(例: SEED DESTINY)と効果の要約"""
    out = []
    for key in ('commander_skill', 'commander_system'):
        t = (o.get(key) or {}).get('description') or ''
        for m in re.finditer(r'特徴\[([^\]]+)\]を持つ味方ユニット', t):
            effect = '出撃コスト↓' if '出撃コストをダウン' in t else 'コスト回復' if 'コストを回復' in t else '効果対象'
            out.append({'trait': m.group(1), 'effect': effect})
    return out


def index_entry(num, card, o, front, back):
    st = o.get('stats') or {}
    series = num.split('-')[0]
    ms_ab = o.get('ms_ability') or {}
    sp = o.get('special_attack') or {}
    ps = o.get('pilot_skill') or {}
    cs = o.get('commander_skill') or {}
    csys = o.get('commander_system') or {}
    text = ' '.join(str(x) for x in [
        num, o.get('name'), o.get('english_name'), o.get('model'), ' '.join(o.get('traits') or []),
        ' '.join(o.get('colors') or []), ms_ab.get('name'), ms_ab.get('description'),
        sp.get('name'), sp.get('description'), ps.get('name'), ps.get('description'),
        cs.get('description'), csys.get('name'), csys.get('description'), o.get('illustrator'),
    ] if x)
    return {
        'number': num,
        'name': o.get('name') or card.get('card_name', ''),
        'type': o['type'],
        'category': o.get('category') or '',
        'cost': o.get('cost') or 0,
        'series': SERIES_LABEL.get(series, series),
        'rarity': o.get('rarity') or '',
        'color': o.get('colors') or [],
        'traits': o.get('traits') or [],
        'atk': st.get('atk') or 0,
        'hp': st.get('hp') or 0,
        'front_url': IMG_URL + front,
        'back_url': IMG_URL + back,
        'has_back_image': True,
        'has_ocr': True,
        'illustrator': o.get('illustrator') or '',
        'model': o.get('model') or '',
        'skill_name': ps.get('name') or '',
        'skill_trigger': ps.get('trigger') or '',
        'ability_name': ms_ab.get('name') or '',
        'sp_name': sp.get('name') or '',
        'search_text': text.lower(),
        'ac_buffs': card_badges(o)[0],
        'ac_tags': card_badges(o)[1],
        'ac_cmd_conds': cmd_conditions(o),
        'ac_cmd_targets': cmd_target_traits(o),
        # AB版UIが参照する項目(ACでは常に無し)
        'mobility': 0, 'ranged': 0, 'melee': 0,
        'terrain': {}, 'has_sqsp': False, 'has_sq_skill': False, 'has_sq_link': False,
        'has_eb': False, 'has_eb_skill': False, 'has_eb_link': False, 'has_ab_link': False,
        'has_skip_sp': False, 'sp_effect_tags': [], 'skill_effect_tags': [],
        'sq_skill_effect_tags': [], 'sqsp_effect_tags': [], 'ebsp_effect_tags': [],
    }


def main():
    sources = sorted(glob.glob(os.path.join(OCR_DIR, '*.json')))
    if not sources:
        sys.exit(f'{OCR_DIR} にOCRソースが無い')
    index, details, errors = [], {}, []
    bases = {}
    for path in sources:
        card = json.load(open(path, encoding='utf-8'))
        bases[card['card_number']] = card

    # パラレルは commander/ocr/parallel/<番号>_p<N>.json が正(画像名の規則には頼らない)。
    # 画像だけ差し替えたパラレルは ocr_data を省略でき、その場合はベースのデータをコピーする
    parallels = {}
    for path in sorted(glob.glob(os.path.join(OCR_DIR, 'parallel', '*.json'))):
        name = os.path.basename(path)
        pc = json.load(open(path, encoding='utf-8'))
        n = pc.get('card_number') or ''
        m = re.match(r'^(.+)_p\d+$', n)
        if not m or name != f'{n}.json':
            errors.append(f'parallel/{name}: card_number {n!r} がファイル名と合わないか <番号>_p<N> の形でない')
            continue
        if m.group(1) not in bases:
            errors.append(f'parallel/{name}: ベースのOCR {m.group(1)}.json が無い')
            continue
        if not pc.get('front_image') or not pc.get('back_image'):
            errors.append(f'parallel/{name}: front_image/back_image が無い')
            continue
        parallels.setdefault(m.group(1), []).append(pc)

    for num, card in bases.items():
        o = card['ocr_data']
        errors += validate(num, o)
        entries = [(num, card['front_image'], card['back_image'], o)]
        for pc in parallels.get(num, []):
            o_p = pc.get('ocr_data') or o
            if pc.get('ocr_data'):
                errors += validate(pc['card_number'], o_p)
            entries.append((pc['card_number'], pc['front_image'], pc['back_image'], o_p))
        for n, front, back, o_n in entries:
            for img in (front, back):
                if not os.path.exists(os.path.join(IMG_DIR, img)):
                    errors.append(f'{n}: 画像 {img} が無い')
            index.append(index_entry(n, card, o_n, front, back))
            details[n] = {
                'number': n,
                'name': o_n.get('name', ''),
                'url': IMG_URL + front,
                'category': o_n.get('category', ''),
                'series': index[-1]['series'],
                'front': {'image_url': IMG_URL + front},
                'back': {'image_url': IMG_URL + back},
                'ocr_data': to_app_ocr(o_n),
            }

    # どのカードからも参照されない画像(OCRやパラレル定義の付け忘れ)も止める
    used = {u.rsplit('/', 1)[-1] for c in index for u in (c['front_url'], c['back_url'])}
    for img in sorted(os.listdir(IMG_DIR)):
        if not img.startswith('.') and img not in used:
            errors.append(f'画像 {img} がどのカードからも参照されていない(パラレルなら ocr/parallel/ に定義が要る)')

    if errors:
        print('検証エラー:')
        for e in errors:
            print('  ' + e)
        sys.exit(1)

    index.sort(key=lambda c: c['number'])
    now = datetime.now()
    version = {
        'version': now.strftime('%Y%m%d-%H%M%S'),
        'card_count': len(index),
        'detail_count': len(details),
        'link_count': 0,
        'index_hash': f'ac_{now.strftime("%Y%m%d")}',
        'built_at': now.isoformat(timespec='seconds'),
    }
    out = {
        'card_index.json': index,
        'card_details.json': details,
        'version.json': version,
        'link_index.json': {},
        'tactics_cards.json': {'main': [], 'sub': []},
    }
    for name, data in out.items():
        with open(os.path.join(DATA_DIR, name), 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    kinds = {}
    for c in index:
        kinds[c['type']] = kinds.get(c['type'], 0) + 1
    print(f'{len(index)}枚を書き出し {kinds}')


if __name__ == '__main__':
    main()
