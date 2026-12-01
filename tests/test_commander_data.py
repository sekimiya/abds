"""アーセナルコマンダー(AC)版 commander/ のデータと画面の整合性テスト"""

import json
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent
AC_DIR = ROOT / "commander"
DATA_DIR = AC_DIR / "data"
PAGES = [AC_DIR / "index.html", AC_DIR / "mobile.html"]

sys.path.insert(0, str(ROOT / "scripts"))
from build_commander_data import CATEGORIES, COLORS, TYPES  # noqa: E402


@pytest.fixture(scope="module")
def ac_index():
    with open(DATA_DIR / "card_index.json", encoding="utf-8") as f:
        return json.load(f)


@pytest.fixture(scope="module")
def ac_details():
    with open(DATA_DIR / "card_details.json", encoding="utf-8") as f:
        return json.load(f)


@pytest.fixture(scope="module")
def ac_by_number(ac_index):
    return {c["number"]: c for c in ac_index}


def _rel_path(url):
    assert url.startswith("./images/"), url
    return AC_DIR / url[2:]


def test_numbers_unique(ac_index):
    numbers = [c["number"] for c in ac_index]
    assert len(numbers) == len(set(numbers))


def test_index_and_details_match(ac_index, ac_details):
    assert {c["number"] for c in ac_index} == set(ac_details)
    for num, d in ac_details.items():
        assert d["number"] == num


def test_front_back_images_exist(ac_index, ac_details):
    missing = []
    for c in ac_index:
        for key in ("front_url", "back_url"):
            if not c.get(key) or not _rel_path(c[key]).is_file():
                missing.append(f"{c['number']}: {key}={c.get(key)}")
        d = ac_details[c["number"]]
        if d["front"]["image_url"] != c["front_url"] or d["back"]["image_url"] != c["back_url"]:
            missing.append(f"{c['number']}: card_details と画像URLが違う")
    assert not missing, missing


def test_vocabulary(ac_index):
    bad = []
    for c in ac_index:
        if c["type"] not in TYPES:
            bad.append(f"{c['number']}: type {c['type']}")
            continue
        if c["category"] not in CATEGORIES[c["type"]]:
            bad.append(f"{c['number']}: category {c['category']}")
        for col in c["color"]:
            if col not in COLORS:
                bad.append(f"{c['number']}: color {col}")
    assert not bad, bad


def test_unit_stats_are_ints(ac_index):
    for c in ac_index:
        if c["type"] in ("MS", "PL"):
            assert isinstance(c["atk"], int) and c["atk"] > 0, c["number"]
            assert isinstance(c["hp"], int) and c["hp"] > 0, c["number"]


def test_parallel_has_base(ac_by_number):
    for num, c in ac_by_number.items():
        m = re.match(r"^(.+)_p\d+$", num)
        if not m:
            continue
        base = ac_by_number.get(m.group(1))
        assert base, f"{num}: ベースが無い"
        assert base["type"] == c["type"] and base["name"] == c["name"], num
        assert base["front_url"] != c["front_url"], f"{num}: 画像がベースと同じ"


def _default_deck(page):
    """初回表示の既定デッキ(_applyNumbers に渡す配列)を取り出す"""
    s = page.read_text(encoding="utf-8")
    m = re.search(r"// デフォルトデッキ（初回アクセス時）.*?await this\._applyNumbers\(\[(.*?)\]\);", s, re.S)
    assert m, f"{page.name}: 既定デッキが見つからない"
    return re.findall(r"'([^']*)'", m.group(1))


@pytest.mark.parametrize("page", PAGES, ids=lambda p: p.name)
def test_default_deck_is_valid_ac_deck(page, ac_by_number):
    # デッキコードの並び: 0-4 MS / 5-9 PL / 10,11 旧作戦カード枠(空) / 12 コマンダー
    nums = _default_deck(page)
    assert len(nums) == 13
    assert [ac_by_number[n]["type"] for n in nums[:5]] == ["MS"] * 5
    assert [ac_by_number[n]["type"] for n in nums[5:10]] == ["PL"] * 5
    assert nums[10:12] == ["", ""]
    cmd = ac_by_number[nums[12]]
    assert cmd["type"] == "CMD"
    assert len(set(nums[:10])) == 10
    # コマンダーと色がそろっていること
    for n in nums[:10]:
        assert set(ac_by_number[n]["color"]) & set(cmd["color"]), n


@pytest.mark.parametrize("page", PAGES, ids=lambda p: p.name)
def test_both_pages_use_same_default_deck(page):
    assert _default_deck(page) == _default_deck(PAGES[0])


@pytest.mark.parametrize("page", PAGES, ids=lambda p: p.name)
def test_no_ab_shared_storage_or_missing_files(page):
    """AB版と共有していた保存先・commander/ に無いファイルへの参照が戻っていないこと"""
    s = page.read_text(encoding="utf-8")
    # 旧キーは移行元としてだけ現れる
    assert re.findall(r"'gab_card_bookmarks'", s) == ["'gab_card_bookmarks'"]
    assert re.findall(r"'abds_owned_cards'", s) == ["'abds_owned_cards'"]
    # commander/ に無いファイルへのリンク・読み込み(コメント中の言及は対象外)
    for name in ["sw.js", "manifest.json", "deck_scan.js", "data/card_signatures.json", "corrections.html",
                 "guide.html", "download_images.html", "icons/icon-192.png"]:
        assert not re.search(r"[\"']\./" + re.escape(name), s), f"{page.name}: ./{name}"
    assert not re.search(r"[\"']\.\./ac/", s), f"{page.name}: ../ac/"
    for needle in [
        "abds-pwa-v1", "./images/cards/", "#アーセナルベース", "ARSENAL BASE", "card_text_reports",
        "'abds_badgeState'", "'abds_cacheCreated'", "'abds_setStatBars'", "'abds_halfMode2'",
        "'abds_halfTop'", "'abds_pickerCols'", "'abds_trade'",
    ]:
        assert needle not in s, f"{page.name}: {needle}"
