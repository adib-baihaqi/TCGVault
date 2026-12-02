"""Pull the latest card lists + prices from every source into the database."""
import datetime as dt
import re
import threading
import traceback

from . import db
from .sources import tcgplayer, yuyutei
from .sources.http import PoliteClient
from .variants import en_variant, jp_variant, poc_variant

SOURCES = ("jp", "en", "pjp", "pen")  # One Piece JP/EN, Pokémon JP/EN

# Pokémon: modern era only (Scarlet & Violet + Mega Evolution, 2023 onward)
POC_JP_EXTRA = {"mee", "mez", "mem", "mc", "mp1", "mbg", "mbd", "ma", "mgex", "mf", "wcs23", "clf", "cll", "clk"}


def poc_jp_modern(key: str) -> bool:
    return (key.startswith(("sv", "m0", "mpromo")) or key in POC_JP_EXTRA) and "energy" not in key


def poc_en_modern(g) -> bool:
    if re.match(r"^(SV|SVE|ME|MEE)\d*\s*:", g.name) or re.match(r"^(SV|ME)\d+\b", g.name):
        return True
    # other products released in the era (promos, McDonald's, Trick or Trade, Classic...). Old groups
    # were all re-stamped 2026-12-01 by TCGplayer, so that exact date doesn't mean "new".
    return "2023-03-01" <= g.published and g.published != "2026-12-01"

STATUS = {"running": False, "source": None, "done": 0, "total": 0, "message": "", "last_finished": None}
_lock = threading.Lock()


def _now():
    return dt.datetime.now().isoformat(timespec="seconds")


def _set(c, *, id, game, lang, code, name, sort, released=None):
    c.execute("INSERT INTO sets(id, game, lang, code, name, released, sort) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) "
              "DO UPDATE SET code=excluded.code, name=excluded.name, released=COALESCE(excluded.released, released), "
              "sort=excluded.sort, game=excluded.game", (id, game, lang, code, name, released, sort))


def _upsert(c, *, lang, source, source_id, card_code, name, base_name, rarity, variant, category, set_id,
            image_url, product_url, price, price_low, buy_price, currency, in_stock, day, game="opc"):
    c.execute(
        """INSERT INTO printings(game, lang, source, source_id, card_code, name, base_name, rarity, variant,
               category, set_id, image_url, product_url, price, price_low, buy_price, currency, in_stock, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(source, source_id) DO UPDATE SET
               card_code=excluded.card_code, name=excluded.name, base_name=excluded.base_name,
               rarity=excluded.rarity, variant=excluded.variant, category=excluded.category,
               set_id=excluded.set_id, image_url=excluded.image_url, product_url=excluded.product_url,
               price=excluded.price, price_low=excluded.price_low, buy_price=excluded.buy_price,
               in_stock=excluded.in_stock, updated_at=excluded.updated_at, game=excluded.game""",
        (game, lang, source, source_id, card_code, name, base_name, rarity, variant, category, set_id, image_url,
         product_url, price, price_low, buy_price, currency, in_stock, _now()))
    pid = c.execute("SELECT id FROM printings WHERE source=? AND source_id=?", (source, source_id)).fetchone()[0]
    if price is not None:
        c.execute("INSERT INTO price_history(printing_id, day, price) VALUES (?,?,?) "
                  "ON CONFLICT(printing_id, day) DO UPDATE SET price=excluded.price", (pid, day, price))


def refresh_jp(client: PoliteClient, only: list[str] | None = None):
    sets = yuyutei.list_sets(client)
    if only:
        sets = [s for s in sets if s.key in only]
    STATUS.update(source="Yuyu-tei (JP)", done=0, total=len(sets))
    day = dt.date.today().isoformat()
    n = 0
    for i, s in enumerate(sets):
        STATUS["message"] = f"JP {s.code} {s.name}"
        yuyutei.scrape_set(client, s)
        with db.conn() as c:
            promo = s.key.startswith("promo-")
            code = "PROMO" if promo else s.code
            c.execute("INSERT INTO sets(id, lang, code, name, sort) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE "
                      "SET code=excluded.code, name=excluded.name, sort=excluded.sort",
                      (f"jp:{s.key}", "JP", code, s.name if not promo else f"Promos & reprints {s.name}", i))
            for it in s.items:
                base, label, cat = jp_variant(it.name_full, it.rarity)
                _upsert(c, lang="JP", source="yuyutei", source_id=it.source_id, card_code=it.card_code,
                        name=it.name_full, base_name=base, rarity=it.rarity, variant=label, category=cat,
                        set_id=f"jp:{s.key}", image_url=it.image_url, product_url=it.product_url, price=it.price,
                        price_low=None, buy_price=it.buy_price, currency="JPY", in_stock=int(it.in_stock), day=day)
                n += 1
        STATUS["done"] = i + 1
    return n


def refresh_en(client: PoliteClient, only: list[str] | None = None):
    groups = tcgplayer.list_groups(client)
    if only:
        groups = [g for g in groups if g.key in only or g.code in only]
    groups.sort(key=lambda g: g.published, reverse=True)
    STATUS.update(source="TCGplayer (EN)", done=0, total=len(groups))
    day = dt.date.today().isoformat()
    n = 0
    for i, g in enumerate(groups):
        STATUS["message"] = f"EN {g.code} {g.name}"
        tcgplayer.scrape_group(client, g)
        with db.conn() as c:
            c.execute("INSERT INTO sets(id, lang, code, name, released, sort) VALUES (?,?,?,?,?,?) ON CONFLICT(id) "
                      "DO UPDATE SET code=excluded.code, name=excluded.name, released=excluded.released, "
                      "sort=excluded.sort", (f"en:{g.key}", "EN", g.code, g.name, g.published, i))
            for it in g.items:
                base, label, cat = en_variant(it.name_full, it.rarity, it.card_code)
                _upsert(c, lang="EN", source="tcgplayer", source_id=it.source_id, card_code=it.card_code,
                        name=it.name_full, base_name=base, rarity=it.rarity, variant=label, category=cat,
                        set_id=f"en:{g.key}", image_url=it.image_url, product_url=it.product_url, price=it.price,
                        price_low=it.price_low, buy_price=None, currency="USD", in_stock=None, day=day)
                n += 1
        STATUS["done"] = i + 1
    return n


def refresh_poc_jp(client: PoliteClient, only: list[str] | None = None):
    sets = [s for s in yuyutei.list_sets(client, "poc") if poc_jp_modern(s.key)]
    if only:
        sets = [s for s in sets if s.key in only]
    STATUS.update(source="Yuyu-tei (Pokémon JP)", done=0, total=len(sets))
    day = dt.date.today().isoformat()
    n = 0
    for i, s in enumerate(sets):
        STATUS["message"] = f"Pokémon JP {s.code} {s.name}"
        yuyutei.scrape_set(client, s, game="poc")
        with db.conn() as c:
            promo = "promo" in s.key
            _set(c, id=f"pjp:{s.key}", game="poc", lang="JP", code="PROMO" if promo else s.code.upper(),
                 name=s.name, sort=i)
            for it in s.items:
                base, label, cat = poc_variant(it.name_full, it.rarity, lang="JP")
                _upsert(c, game="poc", lang="JP", source="yuyutei-poc", source_id=it.source_id,
                        card_code=it.card_code, name=it.name_full, base_name=base, rarity=it.rarity, variant=label,
                        category=cat, set_id=f"pjp:{s.key}", image_url=it.image_url, product_url=it.product_url,
                        price=it.price, price_low=None, buy_price=it.buy_price, currency="JPY",
                        in_stock=int(it.in_stock), day=day)
                n += 1
        STATUS["done"] = i + 1
    return n


def refresh_poc_en(client: PoliteClient, only: list[str] | None = None):
    groups = [g for g in tcgplayer.list_groups(client, "poc") if poc_en_modern(g)]
    if only:
        groups = [g for g in groups if g.key in only or g.code in only]
    groups.sort(key=lambda g: g.published, reverse=True)
    STATUS.update(source="TCGplayer (Pokémon EN)", done=0, total=len(groups))
    day = dt.date.today().isoformat()
    n = 0
    for i, g in enumerate(groups):
        STATUS["message"] = f"Pokémon EN {g.code} {g.name}"
        tcgplayer.scrape_group(client, g, "poc")
        with db.conn() as c:
            _set(c, id=f"pen:{g.key}", game="poc", lang="EN", code=g.code, name=g.name, sort=i,
                 released=g.published)
            for it in g.items:
                base, label, cat = poc_variant(it.name_full, it.rarity, it.finish, "EN")
                _upsert(c, game="poc", lang="EN", source="tcgplayer-poc", source_id=it.source_id,
                        card_code=it.card_code, name=it.name_full, base_name=base, rarity=it.rarity, variant=label,
                        category=cat, set_id=f"pen:{g.key}", image_url=it.image_url, product_url=it.product_url,
                        price=it.price, price_low=it.price_low, buy_price=None, currency="USD", in_stock=None,
                        day=day)
                n += 1
        STATUS["done"] = i + 1
    return n


def renormalize():
    """Recompute base name / version label / category from stored names (after rule changes)."""
    from .sources.tcgplayer import FINISH
    with db.conn() as c:
        rows = c.execute("SELECT id, game, lang, name, rarity, card_code, source_id FROM printings").fetchall()
        for r in rows:
            if r["game"] == "poc":
                sub = r["source_id"].split(":", 1)[1] if ":" in r["source_id"] else ""
                base, label, cat = poc_variant(r["name"], r["rarity"] or "", FINISH.get(sub, sub), r["lang"])
            elif r["lang"] == "JP":
                base, label, cat = jp_variant(r["name"], r["rarity"] or "")
            else:
                base, label, cat = en_variant(r["name"], r["rarity"] or "", r["card_code"])
            c.execute("UPDATE printings SET base_name=?, variant=?, category=? WHERE id=?", (base, label, cat, r["id"]))


def rebuild_card_names():
    with db.conn() as c:
        c.execute("DELETE FROM card_names")
        c.execute("""INSERT INTO card_names(card_code, en_name, jp_name)
            SELECT card_code,
                   (SELECT base_name FROM printings p2 WHERE p2.card_code=p.card_code AND lang='EN'
                    GROUP BY base_name ORDER BY COUNT(*) DESC LIMIT 1),
                   (SELECT base_name FROM printings p3 WHERE p3.card_code=p.card_code AND lang='JP'
                    GROUP BY base_name ORDER BY COUNT(*) DESC LIMIT 1)
            FROM printings p GROUP BY card_code""")


RUNNERS = {"jp": refresh_jp, "en": refresh_en, "pjp": refresh_poc_jp, "pen": refresh_poc_en}


def run(sources=SOURCES, only=None):
    """Blocking refresh. Returns dict of counts. Safe to call from a thread."""
    if not _lock.acquire(blocking=False):
        return {"error": "already running"}
    STATUS.update(running=True, message="starting")
    client = PoliteClient(min_interval=1.0)
    result = {}
    try:
        for src in sources:
            with db.conn() as c:
                logid = c.execute("INSERT INTO refresh_log(source, started, status) VALUES (?,?,?)",
                                  (src, _now(), "running")).lastrowid
            try:
                n = RUNNERS[src](client, only)
                result[src] = n
                status, msg = "ok", ""
            except Exception as e:  # keep going with other sources
                traceback.print_exc()
                result[src] = 0
                status, msg, n = "error", f"{type(e).__name__}: {e}", 0
            with db.conn() as c:
                c.execute("UPDATE refresh_log SET finished=?, status=?, message=?, count=? WHERE id=?",
                          (_now(), status, msg, n, logid))
        rebuild_card_names()
        from .rates import try_update_rates
        STATUS["message"] = "exchange rates"
        result["rates"] = try_update_rates()
    finally:
        client.close()
        STATUS.update(running=False, source=None, message="done", last_finished=_now())
        _lock.release()
    from . import artsearch
    artsearch.start_background()  # fingerprint the artwork of any new printings right away
    return result


def start_background(sources=SOURCES) -> bool:
    if STATUS["running"]:
        return False
    threading.Thread(target=run, args=(sources,), daemon=True).start()
    return True
