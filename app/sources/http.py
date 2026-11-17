"""Shared polite HTTP client for scrapers."""
import time
import httpx

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"


class PoliteClient:
    """httpx client with a minimum delay between requests and simple retries."""

    def __init__(self, min_interval: float = 1.0, timeout: float = 30.0):
        self.min_interval = min_interval
        self._last = 0.0
        self.client = httpx.Client(headers={"User-Agent": UA, "Accept-Language": "ja,en;q=0.8"},
                                   timeout=timeout, follow_redirects=True)

    def get(self, url: str, retries: int = 3) -> httpx.Response:
        err = None
        for attempt in range(retries):
            wait = self.min_interval - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            try:
                r = self.client.get(url)
                if r.status_code in (429, 500, 502, 503, 504):
                    raise httpx.HTTPStatusError(f"HTTP {r.status_code}", request=r.request, response=r)
                r.raise_for_status()
                return r
            except httpx.HTTPError as e:  # network or retryable status
                err = e
                time.sleep(2 * (attempt + 1))
        raise err

    def close(self):
        self.client.close()
