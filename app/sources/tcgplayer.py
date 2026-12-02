"""English prices from TCGplayer, via the free daily mirror at https://tcgcsv.com .

TCGplayer category 68 = One Piece Card Game (English), category 3 = Pokémon (English).
Each "group" is a set; each product is one printing priced in USD. For Pokémon, one
product has a separate price per finish (Normal / Holofoil / Reverse Holofoil), so each
finish becomes its own printing.
"""
import re
from dataclasses import dataclass, field

from .http import PoliteClient

CATEGORY = {"opc": 68, "poc": 3}
FINISH = {"Normal": "", "Holofoil": "Holo", "Reverse Holofoil": "Reverse Holo",
          "1st Edition Holofoil": "1st Edition Holo", "1st Edition Normal": "1st Edition", "Unlimited Holofoil": "Holo"}


def base(game: str) -> str:
    return f"https://tcgcsv.com/tcgplayer/{CATEGORY[game]}"


@dataclass
class TcgItem:
    source_id: str
    card_code: str
    rarity: str
    name_full: str
    price: float | None
    price_low: float | None
    image_url: str
    product_url: str
    set_key: str
    finish: str = ""


@dataclass
class TcgGroup:
    key: str
    code: str
    name: str
    published: str
    items: list = field(default_factory=list)


def _fallback_code(name: str) -> str:
    """Groups without an abbreviation: 'First Partner Collection 2026' -> 'FPC2026'."""
    words = re.findall(r"[A-Za-z0-9]+", name)
    return "".join(w if w.isdigit() else w[0] for w in words).upper()[:8] or "PROMO"


def list_groups(client: PoliteClient, game: str = "opc") -> list[TcgGroup]:
    data = client.get(f"{base(game)}/groups").json()["results"]
    return [TcgGroup(key=str(g["groupId"]), code=(g.get("abbreviation") or "").strip() or
                     (_fallback_code(g["name"]) if game == "poc" else ""), name=g["name"],
                     published=(g.get("publishedOn") or "")[:10]) for g in data]


def poc_code(set_code: str, number: str) -> str:
    """'MEG' + '001/132' -> 'MEG 001/132'; promos 'SVP' + '002' -> 'SVP 002'."""
    number = number.strip().upper().replace(" ", "")
    return f"{set_code.upper().replace(' ', '')} {number}"


def scrape_group(client: PoliteClient, g: TcgGroup, game: str = "opc") -> TcgGroup:
    products = client.get(f"{base(game)}/{g.key}/products").json()["results"]
    prices = client.get(f"{base(game)}/{g.key}/prices").json()["results"]
    by_prod: dict[int, list[dict]] = {}
    for p in prices:
        by_prod.setdefault(p["productId"], []).append(p)
    items = []
    for prod in products:
        ext = {e["name"]: e["value"] for e in prod.get("extendedData") or []}
        number = (ext.get("Number") or "").strip()
        if not number:
            continue  # sealed product, accessories
        img = (prod.get("imageUrl") or "").replace("_200w", "_400w")
        rows = by_prod.get(prod["productId"], [])
        if game == "opc":
            best = None
            for p in rows:
                if best is None or (best.get("marketPrice") is None and p.get("marketPrice") is not None):
                    best = p
            pr = best or {}
            items.append(TcgItem(
                source_id=str(prod["productId"]), card_code=number, rarity=ext.get("Rarity", ""),
                name_full=prod["name"], price=pr.get("marketPrice") or pr.get("midPrice") or pr.get("lowPrice"),
                price_low=pr.get("lowPrice"), image_url=img, product_url=prod.get("url", ""), set_key=g.key))
            continue
        code = poc_code(g.code, number)
        for pr in rows or [{"subTypeName": "Normal"}]:
            sub = pr.get("subTypeName") or "Normal"
            items.append(TcgItem(
                source_id=f"{prod['productId']}:{sub}", card_code=code, rarity=ext.get("Rarity", ""),
                name_full=prod["name"], price=pr.get("marketPrice") or pr.get("midPrice") or pr.get("lowPrice"),
                price_low=pr.get("lowPrice"), image_url=img, product_url=prod.get("url", ""), set_key=g.key,
                finish=FINISH.get(sub, sub)))
    g.items = items
    return g
