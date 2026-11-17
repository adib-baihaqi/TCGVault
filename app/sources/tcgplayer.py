"""English prices from TCGplayer, via the free daily mirror at https://tcgcsv.com .

TCGplayer category 68 = One Piece Card Game (English). Each "group" is a set;
each product is one printing (base, Parallel, Manga, SP, ...) priced in USD.
"""
from dataclasses import dataclass, field

from .http import PoliteClient

BASE = "https://tcgcsv.com/tcgplayer/68"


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


@dataclass
class TcgGroup:
    key: str
    code: str
    name: str
    published: str
    items: list = field(default_factory=list)


def list_groups(client: PoliteClient) -> list[TcgGroup]:
    data = client.get(f"{BASE}/groups").json()["results"]
    return [TcgGroup(key=str(g["groupId"]), code=g.get("abbreviation") or "", name=g["name"],
                     published=(g.get("publishedOn") or "")[:10]) for g in data]


def scrape_group(client: PoliteClient, g: TcgGroup) -> TcgGroup:
    products = client.get(f"{BASE}/{g.key}/products").json()["results"]
    prices = client.get(f"{BASE}/{g.key}/prices").json()["results"]
    best: dict[int, dict] = {}
    for p in prices:
        cur = best.get(p["productId"])
        if cur is None or (cur.get("marketPrice") is None and p.get("marketPrice") is not None):
            best[p["productId"]] = p
    items = []
    for prod in products:
        ext = {e["name"]: e["value"] for e in prod.get("extendedData") or []}
        code = (ext.get("Number") or "").strip()
        if not code:
            continue  # sealed product, accessories
        pr = best.get(prod["productId"], {})
        price = pr.get("marketPrice") or pr.get("midPrice") or pr.get("lowPrice")
        img = (prod.get("imageUrl") or "").replace("_200w", "_400w")
        items.append(TcgItem(
            source_id=str(prod["productId"]), card_code=code, rarity=ext.get("Rarity", ""),
            name_full=prod["name"], price=price, price_low=pr.get("lowPrice"),
            image_url=img, product_url=prod.get("url", ""), set_key=g.key))
    g.items = items
    return g
