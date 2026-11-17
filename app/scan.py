"""Card scanning: find the card in a photo, OCR its code, then pick the exact
printing (normal / parallel / manga / ...) by comparing artwork with every
printing that shares that code."""
import io
import re
import threading
from pathlib import Path

import cv2
import httpx
import numpy as np
from PIL import Image, ImageOps

from . import db
from .sources.http import UA

CARD_W, CARD_H = 500, 700
WARP_W, WARP_H = 900, 1260
IMG_DIR = db.DATA_DIR / "images"
IMG_DIR.mkdir(parents=True, exist_ok=True)

_ocr = None
_ocr_lock = threading.Lock()


def get_ocr():
    global _ocr
    with _ocr_lock:
        if _ocr is None:
            from rapidocr_onnxruntime import RapidOCR
            _ocr = RapidOCR()
    return _ocr


# ---------------------------------------------------------------- image utils
def load_image(data: bytes) -> Image.Image:
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    im.thumbnail((1600, 1600))
    return im


def _order_quad(pts: np.ndarray) -> np.ndarray:
    s, d = pts.sum(1), np.diff(pts, axis=1).ravel()
    return np.array([pts[s.argmin()], pts[d.argmin()], pts[s.argmax()], pts[d.argmax()]], dtype=np.float32)


def detect_card(im: Image.Image) -> Image.Image | None:
    """Find the biggest card-shaped quadrilateral and flatten it to 500x700."""
    arr = np.array(im)
    gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    area_img = arr.shape[0] * arr.shape[1]
    best = None
    for lo, hi in ((30, 120), (10, 60), (60, 200)):
        edges = cv2.dilate(cv2.Canny(gray, lo, hi), np.ones((3, 3), np.uint8), iterations=2)
        cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in sorted(cnts, key=cv2.contourArea, reverse=True)[:5]:
            area = cv2.contourArea(c)
            if area < 0.15 * area_img or area > 0.98 * area_img:
                continue
            approx = cv2.approxPolyDP(c, 0.02 * cv2.arcLength(c, True), True)
            if len(approx) != 4:
                continue
            q = _order_quad(approx.reshape(4, 2).astype(np.float32))
            w = (np.linalg.norm(q[1] - q[0]) + np.linalg.norm(q[2] - q[3])) / 2
            h = (np.linalg.norm(q[3] - q[0]) + np.linalg.norm(q[2] - q[1])) / 2
            ratio = min(w, h) / max(w, h)
            if 0.6 < ratio < 0.8 and (best is None or area > best[0]):
                best = (area, q, w > h)
        if best:
            break
    if not best:
        return None
    _, q, landscape = best
    if landscape:  # rotate corner order so the long side is vertical
        q = np.roll(q, -1, axis=0)
    dst = np.array([[0, 0], [WARP_W, 0], [WARP_W, WARP_H], [0, WARP_H]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(q, dst)
    return Image.fromarray(cv2.warpPerspective(arr, M, (WARP_W, WARP_H)))


def fit_card(im: Image.Image) -> Image.Image:
    """Fallback when no card outline is found: centre-crop to card ratio."""
    return ImageOps.fit(im, (WARP_W, WARP_H), Image.LANCZOS)


# ------------------------------------------------------------------- OCR bits
CODE_RE = re.compile(
    r"(OP|0P|CP|QP|DP|ST|5T|EB|E8|PRB)\s*([0-9OoIl]{2})\s*[-‐_~=.]?\s*([0-9OoIlSB]{3,4})"  # OP01-120, EB04007
    r"|(P)\s*[-‐_~=]?\s*([0-9OoIlSB]{3})(?![0-9])",                                   # P-051, P051
    re.I)
_DIGIT = str.maketrans({"O": "0", "I": "1", "L": "1", "S": "5", "B": "8"})
_PREFIX_FIX = {"0P": "OP", "CP": "OP", "QP": "OP", "DP": "OP", "5T": "ST", "E8": "EB"}


def extract_codes(texts: list[str]) -> list[str]:
    out = []
    for t in texts:
        t = t.upper().replace(" ", "")
        for m in CODE_RE.finditer(t):
            if m.group(1):
                pre = _PREFIX_FIX.get(m.group(1), m.group(1))
                num = m.group(3).translate(_DIGIT)
                raw = m.group(3)
                if len(raw) == 4 and not raw[3].isdigit():  # "120S" -> rarity letters after the number
                    num = num[:3]
                nums = [num] if len(num) == 3 else [num[:3]] + [num[:i] + num[i + 1:] for i in range(4)]
                codes = [f"{pre}{m.group(2).translate(_DIGIT)}-{n[:3]}" for n in nums]
            else:
                codes = [f"P-{m.group(5).translate(_DIGIT)}"]
            for code in codes:
                if code not in out:
                    out.append(code)
    return out


_known: set[str] | None = None
_known_at = 0.0


def known_codes() -> set[str]:
    global _known, _known_at
    import time
    if _known is None or time.time() - _known_at > 300:  # pick up new sets after refreshes
        _known_at = time.time()
        with db.conn() as c:
            _known = {r[0] for r in c.execute("SELECT DISTINCT card_code FROM printings")}
    return _known


def resolve_codes(texts: list[str]) -> list[str]:
    """Regex-extract codes, keep the ones that exist; else snap 1-char OCR slips to a unique known code."""
    raw = extract_codes(texts)
    known = known_codes()
    hits = [c for c in raw if c in known]
    if hits:
        return hits
    out = []
    for c in raw:
        near = [k for k in known if len(k) == len(c) and sum(a != b for a, b in zip(k, c)) == 1]
        if len(near) == 1 and near[0] not in out:
            out.append(near[0])
    return out


def neighbours(codes: list[str], limit: int = 80) -> list[str]:
    """Known codes one character away from any read code (for weak visual matches)."""
    known = known_codes()
    out = []
    for c in codes:
        for k in sorted(known):
            if k not in codes and k not in out and len(k) == len(c) and sum(a != b for a, b in zip(k, c)) == 1:
                out.append(k)
    sets = {c.split("-")[0] for c in codes}
    out.sort(key=lambda k: (k.split("-")[0] not in sets, k))  # same set first
    return out[:limit]


def detect_lang(texts: list[str]) -> str | None:
    joined = "".join(texts)
    cjk = len(re.findall(r"[぀-ヿ一-鿿]", joined))
    latin_words = len(re.findall(r"[A-Za-z]{4,}", joined))
    if cjk >= 4 and cjk >= latin_words:
        return "JP"
    if latin_words >= 4:
        return "EN"
    return None


def run_ocr(im: Image.Image) -> list[str]:
    res, _ = get_ocr()(np.array(im))
    return [r[1] for r in (res or [])]


# ------------------------------------------------------------ visual matching
def features(im: Image.Image) -> np.ndarray:
    im = im.convert("RGB").resize((CARD_W, CARD_H))
    im = im.crop((20, 20, CARD_W - 20, CARD_H - 20))  # ignore outer border / sleeve
    g = np.asarray(ImageOps.equalize(im.convert("L")).resize((24, 34), Image.BILINEAR), dtype=np.float32).ravel()
    g = (g - g.mean()) / (g.std() + 1e-6)
    hsv = np.asarray(im.resize((60, 84)).convert("HSV")).reshape(-1, 3)
    hist, _ = np.histogramdd(hsv[:, :2].astype(np.float32), bins=(12, 4), range=((0, 256), (0, 256)))
    hist = hist.ravel() / hist.sum()
    return np.concatenate([g / np.sqrt(len(g)), hist]).astype(np.float32)


def similarity(a: np.ndarray, b: np.ndarray) -> float:
    n = 24 * 34
    corr = float(np.dot(a[:n], b[:n]))              # -1..1
    hist = float(np.minimum(a[n:], b[n:]).sum())    # 0..1
    return 0.65 * corr + 0.35 * hist


_http = None
_pool = __import__('concurrent.futures').futures.ThreadPoolExecutor(8)
WEAK_MATCH = 0.7


def fetch_image(pid: int, url: str) -> Image.Image | None:
    global _http
    path = IMG_DIR / f"{pid}.jpg"
    if not path.exists():
        if not url:
            return None
        if _http is None:
            _http = httpx.Client(headers={"User-Agent": UA}, timeout=20, follow_redirects=True)
        try:
            r = _http.get(url)
            r.raise_for_status()
            path.write_bytes(r.content)
        except httpx.HTTPError:
            return None
    try:
        return Image.open(path).convert("RGB")
    except Exception:
        path.unlink(missing_ok=True)
        return None


def printing_features(p: dict) -> np.ndarray | None:
    with db.conn() as c:
        row = c.execute("SELECT vec FROM features WHERE printing_id=?", (p["id"],)).fetchone()
    if row:
        return np.frombuffer(row["vec"], dtype=np.float32)
    im = fetch_image(p["id"], p["image_url"])
    if im is None:
        return None
    vec = features(im)
    with db.conn() as c:
        c.execute("INSERT OR REPLACE INTO features(printing_id, vec) VALUES (?,?)", (p["id"], vec.tobytes()))
    return vec


# ----------------------------------------------------------------- top level
def scan(data: bytes, lang_hint: str = "auto", code_hint: str | None = None) -> dict:
    im = load_image(data)
    card = detect_card(im)
    found_outline = card is not None
    if card is None:
        card = fit_card(im)

    texts: list[str] = []
    codes: list[str] = [code_hint.strip().upper()] if code_hint else []
    if not codes:
        for attempt in range(2):
            src = card if found_outline else im
            t = run_ocr(src)
            # always also zoom into the bottom-right where the number is printed: small text
            # reads far more reliably there, and a misread on the full card can look like a real code
            w, h = src.size
            strip = src.crop((int(w * .45), int(h * .82), w, h))
            t2 = run_ocr(strip.resize((strip.width * 3, strip.height * 3), Image.LANCZOS))
            texts += t + t2
            codes = resolve_codes(t2)
            codes += [c for c in resolve_codes(t) if c not in codes]
            if codes or not found_outline:
                break
            card = card.rotate(180)  # maybe the card is upside down
        if not codes:
            codes = extract_codes(texts)  # report what we read even if unknown
    lang = lang_hint.upper() if lang_hint and lang_hint.lower() != "auto" else detect_lang(texts)

    def load(cs):
        if not cs:
            return []
        with db.conn() as c:
            return db.rows(c.execute(f"SELECT * FROM printings WHERE card_code IN ({','.join('?' * len(cs))})", cs))

    def rank(cands):
        vecs = list(_pool.map(printing_features, cands))
        for p, vec in zip(cands, vecs):
            p["score"] = round(similarity(photo_vec, vec), 4) if vec is not None else 0.0
            if lang and p["lang"] == lang:
                p["score"] += 0.05  # small bonus, language is a hint not a filter
        cands.sort(key=lambda p: p["score"], reverse=True)
        return cands

    photo_vec = features(card)
    known = [c for c in codes if c in known_codes()]
    cands = rank(load(known))
    if (not cands or cands[0]["score"] < WEAK_MATCH) and codes and not code_hint:
        # OCR may have misread a digit: let the artwork decide among near-miss codes
        extra = rank(load(neighbours(codes)))
        if extra and (not cands or extra[0]["score"] > cands[0]["score"] + 0.1):
            known = sorted({extra[0]["card_code"]} | set(known), key=lambda c: c != extra[0]["card_code"])
            cands = sorted(cands + [p for p in extra if p["card_code"] == extra[0]["card_code"]],
                           key=lambda p: p["score"], reverse=True)
    if cands and cands[0]["score"] >= WEAK_MATCH:
        top_code = cands[0]["card_code"]
        cands = [p for p in cands if p["card_code"] == top_code]
        known = [top_code] + [c for c in known if c != top_code]
    if lang:
        cands.sort(key=lambda p: p["lang"] != lang)  # stable: preferred language first, still by score

    return {
        "codes": known or codes,
        "ocr_text": texts,
        "lang": lang,
        "card_found": found_outline,
        "candidates": cands[:24],
    }
