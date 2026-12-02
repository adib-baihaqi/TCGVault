import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DATA_DIR = Path(os.environ.get("OPTCG_DATA", Path(__file__).resolve().parent.parent / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "tracker.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS sets (
    id TEXT PRIMARY KEY,          -- 'jp:op01', 'en:3188'
    lang TEXT NOT NULL,           -- 'JP' | 'EN'
    code TEXT,                    -- 'OP01'
    name TEXT,
    released TEXT,
    sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS printings (
    id INTEGER PRIMARY KEY,
    lang TEXT NOT NULL,
    source TEXT NOT NULL,         -- 'yuyutei' | 'tcgplayer'
    source_id TEXT NOT NULL,
    card_code TEXT NOT NULL,      -- 'OP01-120'
    name TEXT NOT NULL,           -- full product name incl. version
    base_name TEXT NOT NULL,
    rarity TEXT,
    variant TEXT,                 -- human version label ('' = regular)
    category TEXT,                -- Base | Parallel | Manga | SP | TR | Promo
    set_id TEXT,
    image_url TEXT,
    product_url TEXT,
    price REAL,                   -- current market / shop sell price
    price_low REAL,
    buy_price REAL,               -- shop buylist price (JP)
    currency TEXT NOT NULL,       -- 'JPY' | 'USD'
    in_stock INTEGER,
    updated_at TEXT,
    UNIQUE(source, source_id)
);
CREATE INDEX IF NOT EXISTS ix_print_code ON printings(card_code);
CREATE INDEX IF NOT EXISTS ix_print_set ON printings(set_id);
CREATE TABLE IF NOT EXISTS price_history (
    printing_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    price REAL,
    PRIMARY KEY (printing_id, day)
);
CREATE TABLE IF NOT EXISTS card_names (
    card_code TEXT PRIMARY KEY,
    en_name TEXT,
    jp_name TEXT
);
CREATE TABLE IF NOT EXISTS collection (
    id INTEGER PRIMARY KEY,
    printing_id INTEGER NOT NULL,
    qty INTEGER NOT NULL DEFAULT 1,
    condition TEXT DEFAULT 'NM',
    purchase_price REAL,
    purchase_currency TEXT,
    notes TEXT,
    added_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_coll_print ON collection(printing_id);
CREATE TABLE IF NOT EXISTS features (
    printing_id INTEGER PRIMARY KEY,
    vec BLOB
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS refresh_log (
    id INTEGER PRIMARY KEY,
    source TEXT, started TEXT, finished TEXT, status TEXT, message TEXT, count INTEGER
);
"""

DEFAULT_SETTINGS = {
    "display_currency": "MYR",        # main currency for all totals
    "also_show": ["USD", "JPY"],       # shown under every price
    # units of each currency per 1 USD; editable in Settings, or auto-updated
    "rates": {"USD": 1.0, "JPY": 155.0, "MYR": 4.25, "SGD": 1.33, "IDR": 16300.0, "EUR": 0.92,
              "GBP": 0.79, "AUD": 1.52, "PHP": 58.0, "THB": 35.5},
    "auto_refresh_hours": 24,
}


@contextmanager
def conn():
    c = sqlite3.connect(DB_PATH, timeout=30)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA foreign_keys=ON")
    try:
        yield c
        c.commit()
    finally:
        c.close()


GAMES = {"opc": "One Piece", "poc": "Pokémon"}


def _migrate(c):
    """Add columns introduced after the first release (SQLite can't ADD COLUMN IF NOT EXISTS)."""
    for table in ("sets", "printings"):
        cols = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
        if "game" not in cols:  # everything before Pokémon support was One Piece
            c.execute(f"ALTER TABLE {table} ADD COLUMN game TEXT NOT NULL DEFAULT 'opc'")
    c.execute("CREATE INDEX IF NOT EXISTS ix_print_game ON printings(game)")
    c.execute("CREATE INDEX IF NOT EXISTS ix_print_img ON printings(image_url)")


def init():
    with conn() as c:
        c.executescript(SCHEMA)
        _migrate(c)
        first_multi = not c.execute("SELECT 1 FROM settings WHERE key='also_show'").fetchone()
        for k, v in DEFAULT_SETTINGS.items():
            c.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (k, json.dumps(v)))
        if first_multi:  # upgrading from the USD-only version: switch the main currency to MYR once
            c.execute("UPDATE settings SET value=? WHERE key='display_currency'", (json.dumps("MYR"),))


def get_settings() -> dict:
    with conn() as c:
        return {r["key"]: json.loads(r["value"]) for r in c.execute("SELECT key, value FROM settings")}


def set_setting(key: str, value) -> None:
    with conn() as c:
        c.execute("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                  (key, json.dumps(value)))


def rows(cur) -> list[dict]:
    return [dict(r) for r in cur]
