"""Japanese prices from Yuyu-tei (遊々亭), https://yuyu-tei.jp/sell/opc/ .

Each set page lists every printing (normal, parallel, super parallel, manga, ...)
as a separate product with its own shop selling price in JPY. We also read the
buylist (買取) pages for what the shop pays.
"""
import re
from dataclasses import dataclass, field
from bs4 import BeautifulSoup

from .http import PoliteClient

BASE = "https://yuyu-tei.jp"
CODE_RE = re.compile(r"^([A-Z]{1,4}\d{0,2}-\d{3})\s+(\S+)\s+(.*)$")
# Pokémon: "114/078 MUR メガルカリオZex", promos "001/SV-P PROMO ピカチュウ" (energies "- - ..." are skipped)
POC_RE = re.compile(r"^(\d{1,3}/[A-Za-z0-9\-]+)\s+(\S+)\s+(.*)$")


def poc_code(set_code: str, number: str) -> str:
    """Card code printed on the card: 'SV2A 015/165'; promos '001/SV-P' -> 'SV-P 001'."""
    num, tail = number.split("/", 1)
    if tail.isdigit():
        return f"{set_code.upper()} {num}/{tail}"
    return f"{tail.upper()} {num}"


@dataclass
class YytItem:
    source_id: str          # "<ver>/<cid>"
    card_code: str
    rarity: str
    name_full: str          # e.g. シャンクス(パラレル)(スーパーパラレル)
    price: float | None
    in_stock: bool
    image_url: str
    product_url: str
    set_key: str
    buy_price: float | None = None


@dataclass
class YytSet:
    key: str     # e.g. op01, promo-st10
    code: str    # e.g. OP01
    name: str    # e.g. ROMANCE DAWN
    items: list = field(default_factory=list)


def _yen(text: str) -> float | None:
    digits = re.sub(r"[^\d]", "", text or "")
    return float(digits) if digits else None


def list_sets(client: PoliteClient, game: str = "opc") -> list[YytSet]:
    html = client.get(f"{BASE}/sell/{game}/s/{'op01' if game == 'opc' else 'search'}").text
    soup = BeautifulSoup(html, "lxml")
    modal = soup.select_one("#ModalSearchVersPhone") or soup
    sets = []
    seen = set()
    for inp in modal.select('input[name="vers[]"]'):
        key = inp.get("value")
        if not key or key in seen or key == "don":
            continue
        seen.add(key)
        label = modal.select_one(f'label[for="{inp.get("id")}"]')
        text = label.get_text(" ", strip=True) if label else key
        m = re.match(r"\[([^\]]+)\]\s*(.*)", text)
        code, name = (m.group(1), m.group(2) or m.group(1)) if m else (key.upper(), text)
        sets.append(YytSet(key=key, code=code, name=name.strip() or code))
    return sets


def _parse_page(html: str, set_key: str, game: str = "opc", set_code: str = "") -> list[YytItem]:
    soup = BeautifulSoup(html, "lxml")
    items = []
    for div in soup.select("div.card-product"):
        img = div.select_one("img.card")
        link = div.select_one('a[href*="/card/"]')
        if not img or not link:
            continue
        alt = img.get("alt", "").strip()
        m = (CODE_RE if game == "opc" else POC_RE).match(alt)
        if not m:
            continue  # DON!! cards, basic energies, supplies etc.
        code, rarity, name = m.groups()
        if game == "poc":
            code = poc_code(set_code, code)
        href = link["href"]
        cid = href.rstrip("/").split("/")[-1]
        ver = href.rstrip("/").split("/")[-2]
        price_el = div.select_one("strong")
        stock_el = div.select_one(".cart_sell_zaiko")
        stock_txt = stock_el.get_text(" ", strip=True) if stock_el else ""
        in_stock = "sold-out" not in (div.get("class") or []) and "×" not in stock_txt
        thumb = img.get("src", "")
        image = thumb.replace("/100_140/", "/front/")
        items.append(YytItem(
            source_id=f"{ver}/{cid}", card_code=code, rarity=rarity, name_full=name,
            price=_yen(price_el.get_text() if price_el else ""), in_stock=in_stock,
            image_url=image, product_url=href, set_key=set_key))
    return items


def scrape_set(client: PoliteClient, s: YytSet, with_buylist: bool = True, game: str = "opc") -> YytSet:
    s.items = _parse_page(client.get(f"{BASE}/sell/{game}/s/{s.key}").text, s.key, game, s.code)
    if with_buylist:
        try:
            buy = {i.source_id: i.price for i in _parse_page(client.get(f"{BASE}/buy/{game}/s/{s.key}").text,
                                                             s.key, game, s.code)}
            for it in s.items:
                it.buy_price = buy.get(it.source_id)
        except Exception:
            pass  # buylist is optional
    return s
