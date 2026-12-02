"""OPTCG Tracker – FastAPI app: prices, scanning, and your vault."""
import csv
import datetime as dt
import io
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import artsearch, db, refresh, scan

STATIC = Path(__file__).resolve().parent.parent / "static"


# ------------------------------------------------------------------ lifecycle
def _auto_refresh_loop():
    """Refresh prices when the last successful refresh is older than the setting."""
    time.sleep(10)
    while True:
        try:
            hours = float(db.get_settings().get("auto_refresh_hours") or 0)
            if hours > 0 and not refresh.STATUS["running"]:
                with db.conn() as c:
                    row = c.execute("SELECT MAX(finished) f FROM refresh_log WHERE status='ok'").fetchone()
                last = dt.datetime.fromisoformat(row["f"]) if row and row["f"] else None
                if last is None or dt.datetime.now() - last > dt.timedelta(hours=hours):
                    refresh.run()
        except Exception as e:  # never kill the loop
            print("auto-refresh error:", e)
        if not refresh.STATUS["running"]:
            artsearch.start_background()  # fingerprint artwork of any new printings
        time.sleep(600)


@asynccontextmanager
async def lifespan(app):
    db.init()
    refresh.renormalize()
    artsearch._init_table()
    threading.Thread(target=_auto_refresh_loop, daemon=True).start()
    threading.Thread(target=scan.get_ocr, daemon=True).start()  # warm OCR model
    from .rates import try_update_rates
    threading.Thread(target=try_update_rates, daemon=True).start()  # fresh MYR/USD/JPY rates
    yield


app = FastAPI(title="OPTCG Tracker", lifespan=lifespan)


# ---------------------------------------------------------------- helpers
def _convert(amount, cur, settings):
    if amount is None:
        return None
    rates = settings["rates"]
    disp = settings["display_currency"]
    if cur not in rates or disp not in rates:
        return None
    return amount / rates[cur] * rates[disp]


def _decorate(rows, settings):
    for r in rows:
        r["price_display"] = _convert(r.get("price"), r.get("currency"), settings)
    return rows


PRINTING_COLS = """p.*, s.name AS set_name, s.code AS set_code, n.en_name, n.jp_name,
    COALESCE((SELECT SUM(qty) FROM collection WHERE printing_id=p.id), 0) AS owned"""
PRINTING_FROM = """printings p LEFT JOIN sets s ON s.id=p.set_id LEFT JOIN card_names n ON n.card_code=p.card_code"""


# ------------------------------------------------------------------- status
@app.get("/api/meta")
def meta():
    from .variants import CATEGORIES
    return {"games": db.GAMES, "categories": CATEGORIES}


@app.get("/api/stats")
def stats():
    with db.conn() as c:
        counts = db.rows(c.execute("SELECT game, lang, COUNT(*) n, MAX(updated_at) updated FROM printings "
                                   "GROUP BY game, lang ORDER BY game, lang DESC"))
        log = db.rows(c.execute("SELECT * FROM refresh_log ORDER BY id DESC LIMIT 8"))
    return {"counts": counts, "log": log, "refresh": refresh.STATUS}


class RefreshReq(BaseModel):
    sources: list[str] = list(refresh.SOURCES)


@app.post("/api/refresh")
def start_refresh(req: RefreshReq):
    srcs = tuple(s for s in req.sources if s in refresh.SOURCES) or refresh.SOURCES
    return {"started": refresh.start_background(srcs), "status": refresh.STATUS}


@app.get("/api/refresh/status")
def refresh_status():
    return refresh.STATUS


@app.get("/api/artindex/status")
def artindex_status():
    artsearch.ready()  # refreshes the indexed count
    with db.conn() as c:
        total = c.execute("SELECT COUNT(*) FROM printings").fetchone()[0]
    return {**artsearch.STATUS, "printings": total}


# --------------------------------------------------------- catalogue / search
@app.get("/api/sets")
def sets(lang: str | None = None, game: str | None = None):
    q = """SELECT s.*, COUNT(p.id) AS printings,
              SUM(CASE WHEN EXISTS(SELECT 1 FROM collection c WHERE c.printing_id=p.id) THEN 1 ELSE 0 END) AS owned
           FROM sets s LEFT JOIN printings p ON p.set_id=s.id"""
    where, args = [], []
    if lang:
        where.append("s.lang=?")
        args.append(lang.upper())
    if game:
        where.append("s.game=?")
        args.append(game)
    if where:
        q += " WHERE " + " AND ".join(where)
    q += " GROUP BY s.id HAVING printings > 0 ORDER BY s.lang DESC, s.sort"
    with db.conn() as c:
        return db.rows(c.execute(q, args))


@app.get("/api/search")
def search(q: str = "", lang: str | None = None, set_id: str | None = None, category: str | None = None,
           rarity: str | None = None, owned: bool = False, sort: str = "price_desc", limit: int = 60,
           offset: int = 0, game: str | None = None):
    where, args = [], []
    if game:
        where.append("p.game=?")
        args.append(game)
    q = q.strip()
    if q:
        like = f"%{q}%"
        where.append("(p.card_code LIKE ? OR p.name LIKE ? OR n.en_name LIKE ? OR n.jp_name LIKE ?)")
        args += [like, like, like, like]
    if lang:
        where.append("p.lang=?")
        args.append(lang.upper())
    if set_id:
        where.append("p.set_id=?")
        args.append(set_id)
    if category:
        where.append("p.category=?")
        args.append(category)
    if rarity:
        where.append("p.rarity=?")
        args.append(rarity)
    if owned:
        where.append("EXISTS(SELECT 1 FROM collection c WHERE c.printing_id=p.id)")
    order = {
        "price_desc": "p.price IS NULL, (p.price / CASE p.currency WHEN 'JPY' THEN :jpy ELSE 1 END) DESC",
        "price_asc": "p.price IS NULL, (p.price / CASE p.currency WHEN 'JPY' THEN :jpy ELSE 1 END) ASC",
        "code": "p.card_code, p.lang, p.price",
        "name": "COALESCE(n.en_name, p.base_name), p.card_code",
    }.get(sort, "p.card_code")
    settings = db.get_settings()
    jpy = settings["rates"].get("JPY", 155.0)
    w = (" WHERE " + " AND ".join(where)) if where else ""
    order = order.replace(":jpy", str(float(jpy)))
    with db.conn() as c:
        total = c.execute(f"SELECT COUNT(*) FROM {PRINTING_FROM}{w}", args).fetchone()[0]
        items = db.rows(c.execute(f"SELECT {PRINTING_COLS} FROM {PRINTING_FROM}{w} ORDER BY {order} "
                                  f"LIMIT ? OFFSET ?", args + [min(limit, 200), offset]))
    return {"total": total, "items": _decorate(items, settings)}


@app.get("/api/cards/{code:path}")  # Pokémon codes contain "/" (e.g. "SV2A 015/165")
def card(code: str):
    settings = db.get_settings()
    with db.conn() as c:
        items = db.rows(c.execute(f"SELECT {PRINTING_COLS} FROM {PRINTING_FROM} WHERE p.card_code=? "
                                  "ORDER BY p.lang DESC, p.price DESC", (code.upper(),)))
        if not items:
            raise HTTPException(404, "Unknown card code")
        for it in items:
            it["history"] = db.rows(c.execute("SELECT day, price FROM price_history WHERE printing_id=? "
                                              "ORDER BY day DESC LIMIT 120", (it["id"],)))[::-1]
    return {"code": code.upper(), "game": items[0]["game"], "en_name": items[0]["en_name"],
            "jp_name": items[0]["jp_name"], "printings": _decorate(items, settings)}


@app.get("/api/img/{pid}")
def image(pid: int):
    """Local cache/proxy for card images (used by the scanner and offline viewing)."""
    with db.conn() as c:
        row = c.execute("SELECT id, image_url FROM printings WHERE id=?", (pid,)).fetchone()
    if not row:
        raise HTTPException(404)
    if scan.fetch_image(row["id"], row["image_url"]) is None:
        raise HTTPException(502, "image unavailable")
    return FileResponse(scan.IMG_DIR / f"{pid}.jpg", media_type="image/jpeg",
                        headers={"Cache-Control": "public, max-age=604800"})


# ------------------------------------------------------------------ scanning
@app.post("/api/scan")
async def do_scan(file: UploadFile = File(...), lang: str = Form("auto"), code: str | None = Form(None),
                  game: str = Form("auto")):
    data = await file.read()
    if not data:
        raise HTTPException(400, "empty image")
    import anyio
    g = game if game in db.GAMES else None
    try:
        res = await anyio.to_thread.run_sync(scan.scan, data, lang, code or None, g)
    except Exception as e:
        raise HTTPException(422, f"Could not read image: {e}")
    settings = db.get_settings()
    with db.conn() as c:
        for cand in res["candidates"]:
            cand["owned"] = c.execute("SELECT COALESCE(SUM(qty),0) FROM collection WHERE printing_id=?",
                                      (cand["id"],)).fetchone()[0]
            s = c.execute("SELECT name FROM sets WHERE id=?", (cand["set_id"],)).fetchone()
            cand["set_name"] = s["name"] if s else ""
    _decorate(res["candidates"], settings)
    return res


# ---------------------------------------------------------------- collection
class CollAdd(BaseModel):
    printing_id: int
    qty: int = 1
    condition: str = "NM"
    purchase_price: float | None = None
    purchase_currency: str | None = None
    notes: str | None = None


class CollPatch(BaseModel):
    qty: int | None = None
    condition: str | None = None
    purchase_price: float | None = None
    purchase_currency: str | None = None
    notes: str | None = None


@app.post("/api/collection")
def coll_add(item: CollAdd):
    with db.conn() as c:
        if not c.execute("SELECT 1 FROM printings WHERE id=?", (item.printing_id,)).fetchone():
            raise HTTPException(404, "printing not found")
        # merge with an existing identical entry (same printing + condition, no custom cost)
        row = c.execute("SELECT id FROM collection WHERE printing_id=? AND condition=? AND purchase_price IS NULL "
                        "AND ? IS NULL", (item.printing_id, item.condition, item.purchase_price)).fetchone()
        if row:
            c.execute("UPDATE collection SET qty=qty+? WHERE id=?", (item.qty, row["id"]))
            return {"id": row["id"], "merged": True}
        cid = c.execute("INSERT INTO collection(printing_id, qty, condition, purchase_price, purchase_currency, "
                        "notes) VALUES (?,?,?,?,?,?)",
                        (item.printing_id, item.qty, item.condition, item.purchase_price,
                         item.purchase_currency or db.get_settings()["display_currency"], item.notes)).lastrowid
    return {"id": cid, "merged": False}


@app.post("/api/collection/toggle/{printing_id}")
def coll_toggle(printing_id: int):
    """Collected <-> not collected, for checklist-style use."""
    with db.conn() as c:
        if c.execute("SELECT 1 FROM collection WHERE printing_id=?", (printing_id,)).fetchone():
            c.execute("DELETE FROM collection WHERE printing_id=?", (printing_id,))
            return {"owned": False}
        c.execute("INSERT INTO collection(printing_id, qty) VALUES (?, 1)", (printing_id,))
    return {"owned": True}


@app.patch("/api/collection/{cid}")
def coll_patch(cid: int, patch: CollPatch):
    fields = {k: v for k, v in patch.model_dump(exclude_unset=True).items()}
    if not fields:
        return {"ok": True}
    if fields.get("qty") is not None and fields["qty"] <= 0:
        return coll_delete(cid)
    sets_ = ", ".join(f"{k}=?" for k in fields)
    with db.conn() as c:
        c.execute(f"UPDATE collection SET {sets_} WHERE id=?", [*fields.values(), cid])
    return {"ok": True}


@app.delete("/api/collection/{cid}")
def coll_delete(cid: int):
    with db.conn() as c:
        c.execute("DELETE FROM collection WHERE id=?", (cid,))
    return {"ok": True, "deleted": True}


def _collection_rows(game: str | None = None):
    with db.conn() as c:
        return db.rows(c.execute(
            """SELECT c.id AS entry_id, c.qty, c.condition, c.purchase_price, c.purchase_currency, c.notes,
                      c.added_at, p.*, s.name AS set_name, s.code AS set_code, n.en_name, n.jp_name
               FROM collection c JOIN printings p ON p.id=c.printing_id
               LEFT JOIN sets s ON s.id=p.set_id LEFT JOIN card_names n ON n.card_code=p.card_code
               WHERE ? IS NULL OR p.game=?
               ORDER BY c.added_at DESC""", (game, game)))


@app.get("/api/collection")
def coll_list(game: str | None = None):
    settings = db.get_settings()
    items = _decorate(_collection_rows(game), settings)
    for it in items:
        it["value_display"] = (it["price_display"] or 0) * it["qty"]
        it["cost_display"] = (_convert(it["purchase_price"], it["purchase_currency"], settings) or 0) * it["qty"] \
            if it["purchase_price"] is not None else None
    return {"currency": settings["display_currency"], "items": items}


@app.get("/api/collection/summary")
def coll_summary(game: str | None = None):
    settings = db.get_settings()
    items = coll_list(game)["items"]
    total = sum(i["value_display"] for i in items)
    cost_items = [i for i in items if i["cost_display"] is not None]
    cost = sum(i["cost_display"] for i in cost_items)
    value_of_costed = sum(i["value_display"] for i in cost_items)
    by_set, by_lang = {}, {}
    for i in items:
        k = i["set_name"] or i["set_id"]
        b = by_set.setdefault(k, {"set": k, "lang": i["lang"], "set_id": i["set_id"], "value": 0, "cards": 0})
        b["value"] += i["value_display"]
        b["cards"] += i["qty"]
        l = by_lang.setdefault(i["lang"], {"lang": i["lang"], "value": 0, "cards": 0})
        l["value"] += i["value_display"]
        l["cards"] += i["qty"]
    # value history: current holdings priced at each day's recorded prices
    with db.conn() as c:
        hist = db.rows(c.execute(
            """SELECT h.day, p.currency, SUM(h.price * q.qty) AS v
               FROM (SELECT printing_id, SUM(qty) qty FROM collection GROUP BY printing_id) q
               JOIN price_history h ON h.printing_id=q.printing_id
               JOIN printings p ON p.id=q.printing_id
               WHERE h.day >= date('now', '-180 day') AND (? IS NULL OR p.game=?)
               GROUP BY h.day, p.currency ORDER BY h.day""", (game, game)))
    days = {}
    for h in hist:
        days[h["day"]] = days.get(h["day"], 0) + (_convert(h["v"], h["currency"], settings) or 0)
    top = sorted(items, key=lambda i: i["price_display"] or 0, reverse=True)[:8]
    return {
        "currency": settings["display_currency"],
        "total_value": total,
        "total_cards": sum(i["qty"] for i in items),
        "unique": len({i["id"] for i in items}),
        "cost": cost if cost_items else None,
        "gain": (value_of_costed - cost) if cost_items else None,
        "missing_price": sum(1 for i in items if i["price"] is None),
        "by_set": sorted(by_set.values(), key=lambda b: b["value"], reverse=True),
        "by_lang": list(by_lang.values()),
        "history": [{"day": d, "value": v} for d, v in sorted(days.items())],
        "top": top,
    }


@app.get("/api/sets/{set_id}/checklist")
def checklist(set_id: str, category: str | None = None):
    settings = db.get_settings()
    args = [set_id]
    extra = ""
    if category:
        extra = " AND p.category=?"
        args.append(category)
    with db.conn() as c:
        s = c.execute("SELECT * FROM sets WHERE id=?", (set_id,)).fetchone()
        if not s:
            raise HTTPException(404)
        items = db.rows(c.execute(f"SELECT {PRINTING_COLS} FROM {PRINTING_FROM} WHERE p.set_id=?{extra} "
                                  "ORDER BY p.card_code, p.price", args))
    _decorate(items, settings)
    owned = [i for i in items if i["owned"]]
    return {"set": dict(s), "items": items, "owned": len(owned), "total": len(items),
            "owned_value": sum((i["price_display"] or 0) * i["owned"] for i in owned),
            "set_value": sum(i["price_display"] or 0 for i in items),
            "currency": settings["display_currency"]}


@app.get("/api/export.csv")
def export_csv():
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["game", "card_code", "lang", "name", "variant", "rarity", "set", "qty", "condition", "purchase_price",
                "purchase_currency", "market_price", "market_currency", "source", "source_id", "notes"])
    for r in _collection_rows():
        w.writerow([r["game"], r["card_code"], r["lang"], r["name"], r["variant"], r["rarity"], r["set_name"], r["qty"],
                    r["condition"], r["purchase_price"], r["purchase_currency"], r["price"], r["currency"],
                    r["source"], r["source_id"], r["notes"]])
    return StreamingResponse(iter([out.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": "attachment; filename=tcgvault-collection.csv"})


@app.post("/api/import")
async def import_csv(file: UploadFile = File(...)):
    """Re-import a CSV produced by /api/export.csv (matched on source + source_id)."""
    text = (await file.read()).decode("utf-8-sig")
    added, skipped = 0, 0
    with db.conn() as c:
        for r in csv.DictReader(io.StringIO(text)):
            p = c.execute("SELECT id FROM printings WHERE source=? AND source_id=?",
                          (r.get("source"), r.get("source_id"))).fetchone()
            if not p:
                skipped += 1
                continue
            pp = float(r["purchase_price"]) if r.get("purchase_price") else None
            c.execute("INSERT INTO collection(printing_id, qty, condition, purchase_price, purchase_currency, notes) "
                      "VALUES (?,?,?,?,?,?)", (p["id"], int(r.get("qty") or 1), r.get("condition") or "NM", pp,
                                                r.get("purchase_currency") or None, r.get("notes") or None))
            added += 1
    return {"added": added, "skipped": skipped}


# ------------------------------------------------------------------ settings
@app.get("/api/settings")
def get_settings():
    return db.get_settings()


class SettingsPatch(BaseModel):
    display_currency: str | None = None
    also_show: list[str] | None = None
    rates: dict[str, float] | None = None
    auto_refresh_hours: float | None = None


@app.put("/api/settings")
def put_settings(patch: SettingsPatch):
    for k, v in patch.model_dump(exclude_unset=True).items():
        if v is not None:
            db.set_setting(k, v)
    return db.get_settings()


@app.post("/api/settings/rates/update")
def update_rates():
    """Pull current exchange rates (base USD) from open.er-api.com (free, no key)."""
    from .rates import update_rates as _update
    try:
        return _update()
    except Exception as e:
        raise HTTPException(502, f"Could not fetch rates: {e}")


# -------------------------------------------------------------------- static
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/manifest.webmanifest")
def manifest():
    return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json")
