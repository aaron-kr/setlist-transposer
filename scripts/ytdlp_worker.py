"""Long-running yt-dlp worker.

Starting yt-dlp costs 3-4 s on this ARM PC (x64 emulation) before it does any work. This worker
imports yt-dlp once and then answers requests over stdin/stdout, one JSON object per line:

  -> {"id": 1, "op": "url", "v": "XtwIT8JjddM"}
  <- {"id": 1, "ok": true, "url": "https://...", "ext": "m4a"}
  -> {"id": 2, "op": "search", "q": "10000 reasons", "n": 24}
  <- {"id": 2, "ok": true, "items": [{"id": ..., "title": ..., "channel": ..., "duration": ..., "views": ...}]}
  -> {"id": 3, "op": "playlist", "list": "PL..."}
  <- {"id": 3, "ok": true, "title": ..., "items": [...]}

Run by server.js as:  python scripts/ytdlp_worker.py bin/yt-dlp.pyz
"""

import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, sys.argv[1])  # the yt-dlp zipapp is importable as a zip
import yt_dlp  # noqa: E402

out_lock = threading.Lock()
BASE = {"quiet": True, "no_warnings": True, "noprogress": True, "skip_download": True}


def reply(obj):
    with out_lock:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def entries(info):
    for e in info.get("entries") or []:
        if e and e.get("id") and len(e["id"]) == 11:
            yield {
                "id": e["id"],
                "title": e.get("title"),
                "channel": e.get("channel") or e.get("uploader"),
                "duration": e.get("duration"),
                "views": e.get("view_count"),
            }


def handle(req):
    op = req.get("op")
    try:
        if op == "url":
            opts = {**BASE, "format": "bestaudio[ext=m4a]/bestaudio", "noplaylist": True}
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info("https://www.youtube.com/watch?v=" + req["v"], download=False)
            return {"ok": True, "url": info["url"], "ext": info.get("ext"),
                    "title": info.get("title"), "channel": info.get("channel"), "duration": info.get("duration")}
        if op == "search":
            with yt_dlp.YoutubeDL({**BASE, "extract_flat": True}) as ydl:
                info = ydl.extract_info(f"ytsearch{int(req.get('n', 24))}:{req['q']}", download=False)
            return {"ok": True, "items": list(entries(info))}
        if op == "playlist":
            with yt_dlp.YoutubeDL({**BASE, "extract_flat": True}) as ydl:
                info = ydl.extract_info("https://www.youtube.com/playlist?list=" + req["list"], download=False)
            return {"ok": True, "title": info.get("title"), "items": list(entries(info))}
        if op == "ping":
            return {"ok": True, "version": yt_dlp.version.__version__}
        return {"ok": False, "error": f"unknown op {op!r}"}
    except Exception as e:  # report every failure to the caller; never crash the worker
        msg = str(e).replace("\x1b[0;31m", "").replace("\x1b[0m", "")
        return {"ok": False, "error": msg[-500:]}


pool = ThreadPoolExecutor(max_workers=4)


def run(req):
    res = handle(req)
    res["id"] = req.get("id")
    reply(res)


reply({"id": 0, "ok": True, "ready": True, "version": yt_dlp.version.__version__})
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        pool.submit(run, json.loads(line))
    except json.JSONDecodeError:
        reply({"id": None, "ok": False, "error": "bad json"})
