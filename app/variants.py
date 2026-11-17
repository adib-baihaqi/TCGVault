"""Turn shop product names into (base name, version label, version category).

Version category lets the same card be compared across shops/languages:
Base, Parallel, Manga, SP, TR, Promo.
"""
import re

PAREN_RE = re.compile(r"[\(（]([^\)）]*)[\)）]")

JP_TOKENS = {
    "パラレル": "Parallel", "スーパーパラレル": "Super Parallel", "特別パラレル": "Special Parallel",
    "金パラレル": "Gold Parallel", "銀パラレル": "Silver Parallel", "レッドスーパーパラレル": "Red Super Parallel",
    "海賊団スーパーパラレル": "Pirate Crew Super Parallel", "描き下ろしパラレル": "New Art Parallel",
    "ラメフォイル": "Glitter Foil", "海賊旗フォイル": "Jolly Roger Foil", "ホロなし": "Non-Holo",
    "ホロあり": "Holo", "ホロ": "Holo", "箔押し": "Foil Stamp", "刻印なし": "No Stamp", "刻印あり": "Stamped",
    "オーバーフレーム": "Overframe", "テキスト修正前版": "Pre-errata Text", "テキスト修正後版": "Errata Text",
    "イラスト修正前版": "Pre-fix Art", "漫画": "Manga", "コミック": "Manga",
}


def _translate_jp(tok: str) -> str:
    parts = [JP_TOKENS.get(p.strip(), p.strip()) for p in tok.split("/")]
    return " / ".join(parts)


def split_name(name_full: str) -> tuple[str, list[str]]:
    tokens = PAREN_RE.findall(name_full)
    base = PAREN_RE.sub("", name_full).strip()
    return base or name_full, [t.strip() for t in tokens if t.strip()]


def jp_variant(name_full: str, rarity: str) -> tuple[str, str, str]:
    base, toks = split_name(name_full)
    label = ", ".join(_translate_jp(t) for t in toks)
    joined = " ".join(toks)
    if rarity == "TR":
        cat = "TR"
    elif rarity == "SP" or "SP" in toks:
        cat = "SP"
    elif "スーパーパラレル" in joined or "漫画" in joined or "コミック" in joined:
        cat = "Manga"
    elif rarity.startswith("P-") and rarity != "P-P" or "パラレル" in joined:
        cat = "Parallel"
    elif rarity in ("P", "P-P"):
        cat = "Promo"
    else:
        cat = "Base"
    return base, label, cat


PROMO_RE = re.compile(r"box topper|pack|regional|championship|judge|event|anniversary|celebration|winner|promo|"
                      r"pre-?release|tournament|collection|gift|campaign|treasure cup|deck|kit|binder|edition|"
                      r"film red|wanted poster|store|dash|cup|finalist|trophy|serial|coliseum|battle", re.I)


def en_variant(name_full: str, rarity: str, card_code: str) -> tuple[str, str, str]:
    base, toks = split_name(name_full)
    # "(002)" / "(OP01-120)" just disambiguate the name
    toks = [t for t in toks if not t.isdigit() and not re.fullmatch(r"[A-Z]{1,4}\d{0,2}-\d{3}", t)]
    label = ", ".join(toks)
    low = " ".join(toks).lower()
    if rarity == "TR" or re.search(r"\btr\b|treasure rare", low):
        cat = "TR"
    elif re.search(r"\bsp\b", low):
        cat = "SP"
    elif "manga" in low:
        cat = "Manga"
    elif "parallel" in low or "alternate art" in low or "full art" in low:
        cat = "Parallel"
    elif rarity == "PR" or card_code.startswith("P-") or PROMO_RE.search(low):
        cat = "Promo"
    else:
        cat = "Base"
    return base, label, cat


def set_prefix(card_code: str) -> str:
    """'OP01-120' -> 'OP01', 'P-001' -> 'P'."""
    return card_code.split("-")[0]
