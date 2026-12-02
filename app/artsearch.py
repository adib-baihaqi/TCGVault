"""Artwork search: find a card from its picture alone, without the card number.

Every printing's image is turned into a fingerprint (embedding) by a small vision
model (DINOv2-small, ONNX, ~88 MB, downloaded once into data/models). A scanned photo
gets the same treatment and is compared with all of them at once.

The index is built in the background: images are downloaded once (politely), the
fingerprint is stored in the `art_vec` table, and the image is only kept on disk if it
was already cached. New printings from a price refresh are picked up on the next pass.
"""
import concurrent.futures as cf
import io
import threading
import time
import urllib.parse

import httpx
import numpy as np
from PIL import Image, ImageOps

from . import db
from .sources.http import UA

MODEL_URL = "https://huggingface.co/Xenova/dinov2-small/resolve/main/onnx/model.onnx"
MODEL_PATH = db.DATA_DIR / "models" / "dinov2-small.onnx"
SIZE = 224
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

# per-host politeness: (parallel downloads, pause after each request in seconds)
HOST_LIMITS = {"card.yuyu-tei.jp": (1, 0.5)}
DEFAULT_LIMIT = (6, 0.05)
MISSING = object()  # image doesn't exist at the source (don't retry it every pass)

STATUS = {"running": False, "done": 0, "total": 0, "indexed": 0, "message": ""}

_sess = None
_sess_lock = threading.Lock()
_index_lock = threading.Lock()
_matrix: np.ndarray | None = None
_ids: np.ndarray | None = None
_matrix_n = -1


def _init_table():
    with db.conn() as c:
        c.execute("CREATE TABLE IF NOT EXISTS art_vec (printing_id INTEGER PRIMARY KEY, vec BLOB)")


def _download_model():
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = MODEL_PATH.with_suffix(".part")
    with httpx.stream("GET", MODEL_URL, follow_redirects=True, timeout=120) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_bytes(1 << 20):
                f.write(chunk)
    tmp.replace(MODEL_PATH)


def session():
    global _sess
    with _sess_lock:
        if _sess is None:
            if not MODEL_PATH.exists():
                STATUS["message"] = "downloading artwork model (88 MB)"
                _download_model()
            import onnxruntime as ort
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 4
            _sess = ort.InferenceSession(str(MODEL_PATH), opts, providers=["CPUExecutionProvider"])
    return _sess


def _prep(im: Image.Image) -> np.ndarray:
    """Card image -> model input. Trims the outer border (sleeves, card edge, shop frames)."""
    im = im.convert("RGB").resize((500, 700), Image.BILINEAR)
    im = im.crop((18, 18, 482, 682)).resize((SIZE, SIZE), Image.BICUBIC)
    a = (np.asarray(im, dtype=np.float32) / 255.0 - MEAN) / STD
    return a.transpose(2, 0, 1)


def embed_many(ims: list[Image.Image]) -> np.ndarray:
    x = np.stack([_prep(im) for im in ims])
    h = session().run(None, {"pixel_values": x})[0]           # (n, 257, 384)
    v = np.concatenate([h[:, 0], h[:, 1:].mean(1)], axis=1)  # CLS + mean of patches
    v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-6
    return v.astype(np.float32)


def embed(im: Image.Image) -> np.ndarray:
    return embed_many([im])[0]


# ---------------------------------------------------------------- the index
def _load_matrix(force=False):
    """All stored fingerprints as one matrix (reloaded when the count changes)."""
    global _matrix, _ids, _matrix_n
    with db.conn() as c:
        n = c.execute("SELECT COUNT(*) FROM art_vec WHERE vec IS NOT NULL").fetchone()[0]
        if n == _matrix_n and not force:
            return
        rows = c.execute("SELECT printing_id, vec FROM art_vec WHERE vec IS NOT NULL").fetchall()
    _ids = np.array([r[0] for r in rows], dtype=np.int64)
    _matrix = np.stack([np.frombuffer(r[1], dtype=np.float32) for r in rows]) if rows else np.zeros((0, 768), np.float32)
    _matrix_n = n
    STATUS["indexed"] = n


def ready() -> bool:
    try:
        _load_matrix()
    except Exception:
        return False
    return _matrix is not None and len(_matrix) > 0


def vectors_for(pids: list[int]) -> dict[int, np.ndarray]:
    if not pids:
        return {}
    with db.conn() as c:
        rows = c.execute(f"SELECT printing_id, vec FROM art_vec WHERE vec IS NOT NULL AND printing_id IN ({','.join('?' * len(pids))})", pids)
        return {r[0]: np.frombuffer(r[1], dtype=np.float32) for r in rows}


def search(vec: np.ndarray, k: int = 40) -> list[tuple[int, float]]:
    """vec: one fingerprint, or several views of the same photo (best view counts per card)."""
    _load_matrix()
    if _matrix is None or not len(_matrix):
        return []
    sims = _matrix @ np.atleast_2d(vec).T
    sims = sims.max(1)
    top = np.argpartition(-sims, min(k, len(sims) - 1))[:k]
    top = top[np.argsort(-sims[top])]
    return [(int(_ids[i]), float(sims[i])) for i in top]


def _fetch(client: httpx.Client, pid: int, url: str):
    """Image, MISSING (source says it doesn't exist), or None (temporary failure)."""
    from .scan import IMG_DIR
    path = IMG_DIR / f"{pid}.jpg"
    if path.exists():
        try:
            return Image.open(path).convert("RGB")
        except Exception:
            path.unlink(missing_ok=True)
    host = urllib.parse.urlparse(url).netloc
    pause = HOST_LIMITS.get(host, DEFAULT_LIMIT)[1]
    for attempt in range(3):
        try:
            r = client.get(url)
            if r.status_code in (403, 404, 410):
                time.sleep(pause)
                return MISSING
            r.raise_for_status()
            time.sleep(pause)
            return ImageOps.exif_transpose(Image.open(io.BytesIO(r.content))).convert("RGB")
        except (httpx.HTTPError, OSError):
            time.sleep(2 * (attempt + 1))
    return None


def build_index():
    """Fingerprint every printing that doesn't have one yet. Safe to call repeatedly."""
    if not _index_lock.acquire(blocking=False):
        return
    try:
        _init_table()
        with db.conn() as c:
            # printings that share an image (e.g. Pokémon Normal / Reverse Holo / Holo) reuse its fingerprint
            c.execute("""INSERT OR IGNORE INTO art_vec(printing_id, vec)
                         SELECT p.id, (SELECT a2.vec FROM art_vec a2 JOIN printings p2 ON p2.id = a2.printing_id
                                       WHERE p2.image_url = p.image_url LIMIT 1)
                         FROM printings p LEFT JOIN art_vec a ON a.printing_id = p.id
                         WHERE a.printing_id IS NULL AND p.image_url != '' AND EXISTS (
                             SELECT 1 FROM art_vec a3 JOIN printings p3 ON p3.id = a3.printing_id
                             WHERE p3.image_url = p.image_url)""")
            rows = c.execute("""SELECT p.id, p.image_url FROM printings p
                                LEFT JOIN art_vec a ON a.printing_id = p.id
                                WHERE a.printing_id IS NULL AND p.image_url != ''""").fetchall()
        _load_matrix()
        by_url: dict[str, list[int]] = {}
        for pid, url in rows:
            by_url.setdefault(url, []).append(pid)
        if not by_url:
            STATUS.update(running=False, message="ready")
            return
        STATUS.update(running=True, done=0, total=len(by_url), message="starting")
        session()
        by_host: dict[str, list] = {}
        for url, pids in by_url.items():
            by_host.setdefault(urllib.parse.urlparse(url).netloc, []).append((pids, url))
        lock = threading.Lock()
        batch: list[tuple[list[int], Image.Image]] = []

        def flush():
            nonlocal batch
            with lock:
                items, batch = batch, []
            if not items:
                return
            vecs = embed_many([im for _, im in items])
            with db.conn() as c:
                c.executemany("INSERT OR REPLACE INTO art_vec(printing_id, vec) VALUES (?,?)",
                              [(pid, v.tobytes()) for (pids, _), v in zip(items, vecs) for pid in pids])
            STATUS["done"] += len(items)
            STATUS["indexed"] += sum(len(p) for p, _ in items)

        def worker(items):
            with httpx.Client(headers={"User-Agent": UA}, timeout=20, follow_redirects=True) as client:
                for pids, url in items:
                    im = _fetch(client, pids[0], url)
                    if im is MISSING:
                        with db.conn() as c:
                            c.executemany("INSERT OR REPLACE INTO art_vec(printing_id, vec) VALUES (?, NULL)",
                                          [(pid,) for pid in pids])
                    if im is None or im is MISSING:
                        STATUS["done"] += 1
                        continue
                    with lock:
                        batch.append((pids, im))
                        full = len(batch) >= 32
                    if full:
                        flush()

        jobs = []
        for host, items in by_host.items():
            n = HOST_LIMITS.get(host, DEFAULT_LIMIT)[0]
            jobs += [items[i::n] for i in range(n)]
        STATUS["message"] = "fingerprinting card artwork"
        with cf.ThreadPoolExecutor(len(jobs)) as ex:
            for f in [ex.submit(worker, j) for j in jobs]:
                f.result()
        flush()
        _load_matrix(force=True)
        STATUS.update(running=False, message="ready")
    except Exception as e:
        STATUS.update(running=False, message=f"error: {e}")
        print("art index error:", e)
    finally:
        _index_lock.release()


def start_background():
    threading.Thread(target=build_index, daemon=True).start()
