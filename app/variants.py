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


# ------------------------------------------------------------------ Pokémon
CATEGORIES = {
    "opc": ["Base", "Parallel", "Manga", "SP", "TR", "Promo"],
    "poc": ["Base", "Reverse Holo", "Holo", "Art Rare", "Special Art", "Ultra Rare", "Hyper Rare", "Promo"],
}

# rarity (JP code or EN TCGplayer name) -> category
POC_RARITY = {
    "C": "Base", "U": "Base", "R": "Base", "TD": "Base", "S-TD": "Holo", "K": "Base",
    "Common": "Base", "Uncommon": "Base", "Rare": "Base", "Code Card": "Base",
    "RR": "Holo", "RRR": "Holo", "ACE": "Holo", "Double Rare": "Holo", "Holo Rare": "Holo",
    "ACE SPEC Rare": "Holo", "Rare Holo": "Holo", "Radiant Rare": "Holo",
    "AR": "Art Rare", "Illustration Rare": "Art Rare", "S": "Art Rare", "Shiny Rare": "Art Rare",
    "SAR": "Special Art", "Special Illustration Rare": "Special Art", "SSR": "Special Art",
    "SR": "Ultra Rare", "Ultra Rare": "Ultra Rare", "BWR": "Ultra Rare", "Black White Rare": "Ultra Rare",
    "Shiny Ultra Rare": "Ultra Rare", "CHR": "Ultra Rare", "CSR": "Special Art",
    "UR": "Hyper Rare", "MUR": "Hyper Rare", "HR": "Hyper Rare", "Hyper Rare": "Hyper Rare",
    "Mega Hyper Rare": "Hyper Rare", "Secret Rare": "Hyper Rare",
    "PR": "Promo", "PROMO": "Promo", "Promo": "Promo",
}
POC_JP_TOKENS = {
    "モンスターボール柄/ミラー仕様": "Poké Ball Mirror", "マスターボール柄/ミラー仕様": "Master Ball Mirror",
    "ミラー仕様": "Mirror", "ミラー": "Mirror", "RR仕様": "RR style", "AR仕様": "AR style",
    "SR仕様": "SR style", "キラ": "Holo", "ノーマル": "Non-holo", "エネルギー柄/ミラー仕様": "Energy Mirror",
}


def poc_variant(name_full: str, rarity: str, finish: str = "", lang: str = "EN") -> tuple[str, str, str]:
    """Pokémon product name -> (base name, version label, category)."""
    # EN: "Bulbasaur - 001/132", "Mew ex - 205/165 (151 Metal Card)"
    name = re.sub(r"\s+-\s+[A-Z0-9]*\d+(/\d+)?(?=\s*(\(|\[|$))", "", name_full).strip()
    base, toks = split_name(name)
    if lang == "JP":
        toks = [POC_JP_TOKENS.get(t, t) for t in toks]
    labels = toks + ([finish] if finish else [])
    label = ", ".join(labels)
    low = label.lower()
    cat = POC_RARITY.get(rarity, "Base")
    if cat == "Base" and ("reverse" in low or "mirror" in low):
        cat = "Reverse Holo"
    elif cat == "Base" and finish == "Holo":
        cat = "Holo"
    return base, label, cat


def set_prefix(card_code: str) -> str:
    """'OP01-120' -> 'OP01', 'P-001' -> 'P'."""
    return card_code.split("-")[0]
