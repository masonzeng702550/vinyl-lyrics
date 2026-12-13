#!/usr/bin/env python3
"""Vinyl Lyrics MV 小幫手

只在本機 127.0.0.1 執行。Spotify 裡的黑膠歌詞擴充功能播到新歌時，
會來問這支程式「這首歌的 MV 是哪一支」，程式用你自己的網路上 YouTube 搜尋，
挑出最像官方 MV 的影片回傳。結果會快取，同一首歌不會重複搜尋。

端點：
  GET /health                          -> {"ok": true}
  GET /mv?artist=..&title=..&dur=秒數   -> {"id": "...", "title": "...", "candidates": [...]}
"""
import json
import os
import re
import sys
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST, PORT = "127.0.0.1", 47823
VERSION = 2
DATA_DIR = os.path.dirname(os.path.abspath(__file__))
CACHE_PATH = os.path.join(DATA_DIR, "cache.json")
CACHE_TTL = 30 * 24 * 3600  # 一個月後重新找一次
MISS_TTL = 24 * 3600  # 沒找到的隔天再試
ALLOWED_ORIGINS = {"https://xpui.app.spotify.com"}

# Windows 用 pythonw.exe 在背景執行時沒有主控台，sys.stdout / sys.stderr 會是 None，改寫到記錄檔
if sys.stdout is None or sys.stderr is None:
    _log = open(os.path.join(DATA_DIR, "helper.log"), "a", encoding="utf-8", buffering=1)
    sys.stdout = sys.stdout or _log
    sys.stderr = sys.stderr or _log

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")

GOOD = re.compile(r"(official\s*(music\s*)?video|\bm\s*/?\s*v\b|music\s*video|官方|完整版mv|official\s*mv)", re.I)
BAD = re.compile(
    r"(\blive\b|現場|演唱會|concert|cover|翻唱|lyric|歌詞|動態歌詞|karaoke|伴奏|純音樂|instrumental|"
    r"reaction|教學|tutorial|piano|鋼琴|吉他|guitar|remix|sped\s*up|slowed|reverb|8d|1\s*hour|一小時|loop|"
    r"teaser|預告|behind|花絮|making|shorts|dance\s*practice|fancam|直拍|audio\b|visualizer)",
    re.I,
)

_cache_lock = threading.Lock()


def load_cache():
    try:
        with open(CACHE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


CACHE = load_cache()


def save_cache():
    tmp = CACHE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(CACHE, f, ensure_ascii=False)
    os.replace(tmp, CACHE_PATH)


def norm(s):
    s = unicodedata.normalize("NFKC", s or "").lower()
    return re.sub(r"[\s\-_.,·・'’\"“”()（）\[\]【】「」『』!！?？&/|｜:：]+", "", s)


def parse_len(text):
    if not text:
        return None
    parts = [int(p) for p in text.split(":") if p.isdigit()]
    secs = 0
    for p in parts:
        secs = secs * 60 + p
    return secs or None


def youtube_search(query):
    url = "https://www.youtube.com/results?" + urllib.parse.urlencode({"search_query": query, "hl": "zh-TW"})
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        "Cookie": "CONSENT=YES+1; SOCS=CAI",
    })
    with urllib.request.urlopen(req, timeout=12) as r:
        html = r.read().decode("utf-8", "replace")
    i = html.find("ytInitialData = ")
    j = html.find(";</script>", i)
    if i < 0 or j < 0:
        return []
    data = json.loads(html[i + len("ytInitialData = "):j])
    out = []

    def walk(o):
        if len(out) >= 15:
            return
        if isinstance(o, dict):
            v = o.get("videoRenderer")
            if v and v.get("videoId"):
                out.append({
                    "id": v["videoId"],
                    "title": "".join(r.get("text", "") for r in v.get("title", {}).get("runs", [])),
                    "channel": "".join(r.get("text", "") for r in (v.get("ownerText") or {}).get("runs", [])),
                    "len": parse_len((v.get("lengthText") or {}).get("simpleText")),
                })
                return
            for x in o.values():
                walk(x)
        elif isinstance(o, list):
            for x in o:
                walk(x)

    walk(data)
    return out


def title_variants(title):
    """「アイモライモ - Aimoraimo」「Song (feat. X)」這類標題，拆成幾種可能的寫法"""
    out = []
    def add(x):
        x = (x or "").strip()
        n = norm(x)
        if len(n) >= 2 and x not in out:
            out.append(x)
    base = re.sub(r"[(（\[【].*?[)）\]】]", "", title or "")
    add(title)
    add(base)
    for part in re.split(r"\s+[-–—/|｜]\s+", base):
        add(part)
    return out or [title]


def score(c, artist, title, dur):
    t, ch = c["title"], c["channel"]
    nt, nch = norm(t), norm(ch)
    s = 0
    if GOOD.search(t):
        s += 30
    else:
        s -= 100  # 沒有 MV / Official Video 字樣，多半是靜態音檔，不採用
    if BAD.search(t):
        s -= 45
    if any(norm(v) in nt for v in title_variants(title)):
        s += 15
    else:
        s -= 100  # 標題沒有歌名就不採用，避免放到同歌手的別首歌
    artist_tokens = [norm(a) for a in re.split(r"[\s,、&/]+", artist or "") if len(norm(a)) >= 2]
    if any(a in nch for a in artist_tokens):
        s += 15
    elif any(a in nt for a in artist_tokens):
        s += 6
    if nch.endswith("topic"):
        s -= 25  # 「- 主題」頻道只有靜態封面
    if dur and c["len"]:
        ratio = c["len"] / dur
        if ratio < 0.6 or ratio > 2.2:
            s -= 60
        else:
            s -= min(25, abs(c["len"] - dur) / dur * 50)
    return round(s, 1)


def find_mv(artist, title, dur):
    key = f"{norm(artist)}|{norm(title)}"
    with _cache_lock:
        hit = CACHE.get(key)
        ttl = CACHE_TTL if hit and hit.get("r", {}).get("id") else MISS_TTL
        if hit and hit.get("v") == VERSION and time.time() - hit.get("t", 0) < ttl:
            return hit["r"]
    cands = []
    seen = set()
    vs = title_variants(title)
    short = vs[2] if len(vs) > 2 else vs[-1]  # 「A - B」取前半段來搜尋
    qs = [f"{artist} {short} MV", f"{artist} {short} official music video"]
    if short != title:
        qs.insert(1, f"{artist} {title} MV")
    for q in qs:
        try:
            for c in youtube_search(q):
                if c["id"] not in seen:
                    seen.add(c["id"])
                    cands.append(c)
        except Exception as e:
            print("search error:", e, file=sys.stderr, flush=True)
        if any(GOOD.search(c["title"]) for c in cands):
            break
    for c in cands:
        c["score"] = score(c, artist, title, dur)
    cands = [c for c in cands if c["score"] >= 25]
    cands.sort(key=lambda c: c["score"], reverse=True)
    best = cands[0] if cands else None
    result = {
        "id": best["id"] if best else None,
        "title": best["title"] if best else None,
        "candidates": [{k: c[k] for k in ("id", "title", "channel", "score")} for c in cands[:6]],
    }
    with _cache_lock:
        CACHE[key] = {"t": time.time(), "v": VERSION, "r": result}
        try:
            save_cache()
        except Exception as e:
            print("cache write error:", e, file=sys.stderr, flush=True)
    return result


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        origin = self.headers.get("Origin")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/health":
            return self._json(200, {"ok": True, "version": VERSION})
        if u.path == "/mv":
            artist = (q.get("artist") or [""])[0][:200]
            title = (q.get("title") or [""])[0][:200]
            try:
                dur = float((q.get("dur") or ["0"])[0]) or None
            except ValueError:
                dur = None
            if not title:
                return self._json(400, {"error": "missing title"})
            try:
                return self._json(200, find_mv(artist, title, dur))
            except Exception as e:
                return self._json(502, {"error": str(e)[:200]})
        self._json(404, {"error": "not found"})

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    os.makedirs(DATA_DIR, exist_ok=True)
    print(f"Vinyl Lyrics MV helper on http://{HOST}:{PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
