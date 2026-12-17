#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VTuber Clip Studio Pure-Web · 本地一键开发与验收服务器（仅 Python 3.13 标准库）

- 托管 public/ 静态资源（首页 / 头像 / JS / CSS）
- 1:1 镜像实现全部 /api/* 代理接口：
    GET  /api/health
    POST /api/proxy/ai            JSON 与 multipart/form-data（音频听译）
    GET  /api/bili/nav            透传 X-Bili-Cookie
    GET  /api/bili/search         搜索 B 站视频
    GET  /api/bili/view           视频详情
    GET  /api/yt/radar            纯 urllib 解析 YouTube 搜索页 ytInitialData，强制过滤 duration_sec > 660
    GET  /api/yt/resolve          解析 YouTube 视频/频道 ID
- 安全：/api/proxy/ai 仅允许 https:// 目标（ALLOW_LOCAL_AI=1 时才放行 127.0.0.1/localhost），
        阻止私有网段/云元数据 SSRF；永不记录/落盘 API Key 与 Cookie。
- 支持环境变量 PORT（默认 8765），Windows 下子进程使用 CREATE_NO_WINDOW 规范。
- 用法：python local_dev_server.py            （默认 http://127.0.0.1:8765）
        PORT=8790 python local_dev_server.py
"""
import datetime
import html as html_lib
import json
import mimetypes
import os
import re
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT / "public"
MAX_DURATION_SEC = 660
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
BILI_FALLBACK_COOKIE = "buvid3=00000000-0000-0000-0000-000000000000infoc;"
# 允许验收测试用本地 Mock 上游替换（默认走真实官方域名）
BILI_API_BASE = os.environ.get("VCS_BILI_API_BASE", "https://api.bilibili.com").rstrip("/")
YT_BASE = os.environ.get("VCS_YT_BASE", "https://www.youtube.com").rstrip("/")
HTML_TAG_RE = re.compile(r"<[^>]+>")
YT_ID_IN_TEXT_RE = re.compile(
    r"(?:youtu\.be/|youtube\.com/(?:watch\?(?:[^)\s]*&)?v=|live/|shorts/|embed/|v/))"
    r"([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])",
    re.I,
)
YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
PRIVATE_HOST_RE = re.compile(
    r"^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|localhost$|\[?::1\]?$|\[?fc|\[?fd|\[?fe80)",
    re.I,
)
CREATIONFLAGS = getattr(__import__("subprocess"), "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


def extract_yt_ids(text: str) -> list[str]:
    out: list[str] = []
    if not text:
        return out
    for m in YT_ID_IN_TEXT_RE.finditer(str(text)):
        vid = m.group(1)
        if vid not in out:
            out.append(vid)
    return out


def fmt_duration(sec) -> str:
    n = max(0, int(round(float(sec or 0))))
    return f"{n // 60}:{n % 60:02d}"


def parse_view_count(txt: str) -> int:
    m = re.search(r"([\d.,]+)\s*([KMB])?", str(txt or ""), re.I)
    if not m:
        return 0
    try:
        n = float(m.group(1).replace(",", ""))
    except Exception:
        return 0
    suf = (m.group(2) or "").upper()
    if suf == "K":
        n *= 1e3
    elif suf == "M":
        n *= 1e6
    elif suf == "B":
        n *= 1e9
    return int(round(n))


def parse_iso_duration(iso: str) -> int:
    m = re.match(r"^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$", str(iso or ""), re.I)
    if not m:
        return 0
    d, h, mi, s = (float(x or 0) for x in m.groups())
    return int(round(d * 86400 + h * 3600 + mi * 60 + s))


def filter_candidates_by_duration(candidates: list[dict], max_sec: int = MAX_DURATION_SEC) -> list[dict]:
    limit = min(MAX_DURATION_SEC, int(max_sec or MAX_DURATION_SEC))
    out = []
    for c in candidates or []:
        if not isinstance(c, dict):
            continue
        try:
            d = float(c.get("duration_sec") or 0)
        except Exception:
            d = 0.0
        if d > limit:
            continue
        out.append(c)
    return out


def extract_yt_initial_data(html: str):
    m = re.search(r"var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*</script>", html)
    if m:
        try:
            return json.loads(m.group(1))
        except Exception:
            pass
    m2 = re.search(r'window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});', html)
    if m2:
        try:
            return json.loads(m2.group(1))
        except Exception:
            pass
    idx = html.find('{"responseContext"')
    if idx >= 0:
        depth = 0
        in_str = False
        esc = False
        for i in range(idx, len(html)):
            ch = html[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(html[idx : i + 1])
                    except Exception:
                        break
    return None


def _text_of_runs(obj) -> str:
    if not obj:
        return ""
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        if "simpleText" in obj:
            return str(obj.get("simpleText") or "")
        if isinstance(obj.get("runs"), list):
            return "".join(str(r.get("text") or "") for r in obj["runs"] if isinstance(r, dict))
    return ""


def extract_candidates_from_yt_initial_data(initial_data) -> list[dict]:
    by_id: dict[str, dict] = {}
    if not isinstance(initial_data, (dict, list)):
        return []
    try:
        raw = json.dumps(initial_data, ensure_ascii=False)
    except Exception:
        return []

    # 按对象边界解析每个 videoRenderer，避免把「下一个视频的 lengthText」错配到上一个视频
    for mObj in re.finditer(r'"videoRenderer"\s*:\s*(\{)', raw):
        start_obj = mObj.start(1)
        depth, in_str, esc, end_obj = 0, False, False, -1
        for i in range(start_obj, len(raw)):
            ch = raw[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    end_obj = i + 1
                    break
        if end_obj < 0:
            continue
        obj = raw[start_obj:end_obj]
        mv = re.search(r'"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"', obj)
        if not mv:
            continue
        vid = mv.group(1)
        ml = re.search(r'"lengthText"\s*:\s*\{[^}]*?"simpleText"\s*:\s*"(\d+):(\d{2})(?::(\d{2}))?"', obj)
        dur = 0
        if ml:
            dur = int(ml.group(1)) * 3600 + int(ml.group(2)) * 60 + int(ml.group(3)) if ml.group(3) else int(ml.group(1)) * 60 + int(ml.group(2))
        rec = by_id.setdefault(vid, {"id": vid, "duration_sec": 0, "title": "", "channel": "", "views": 0, "published": "", "is_short": False})
        rec["duration_sec"] = max(int(rec.get("duration_sec") or 0), dur)

    for m in re.finditer(
        r'"contentId"\s*:\s*"([A-Za-z0-9_-]{11})"[\s\S]{0,2000}?'
        r'"bottomOverlay"\s*:\s*\{\s*"text"\s*:\s*"(\d+):(\d{2})"',
        raw,
    ):
        vid = m.group(1)
        dur = int(m.group(2)) * 60 + int(m.group(3))
        rec = by_id.setdefault(vid, {"id": vid, "duration_sec": 0, "title": "", "channel": "", "views": 0, "published": "", "is_short": False})
        if not rec.get("duration_sec"):
            rec["duration_sec"] = dur

    def walk(node, depth=0):
        if depth > 14:
            return
        if isinstance(node, list):
            for x in node:
                walk(x, depth + 1)
            return
        if not isinstance(node, dict):
            return
        vr = node.get("videoRenderer")
        if isinstance(vr, dict):
            vid = vr.get("videoId") or ""
            if YT_ID_RE.match(vid):
                rec = by_id.setdefault(vid, {"id": vid, "duration_sec": 0, "title": "", "channel": "", "views": 0, "published": "", "is_short": False})
                title = _text_of_runs(vr.get("title"))
                ch = _text_of_runs(vr.get("ownerText")) or _text_of_runs(vr.get("longBylineText")) or _text_of_runs(vr.get("shortBylineText"))
                views = parse_view_count(_text_of_runs(vr.get("viewCountText")) or _text_of_runs(vr.get("shortViewCountText")))
                pub = _text_of_runs(vr.get("publishedTimeText"))
                dur = parse_iso_duration((vr.get("lengthText") or {}).get("simpleText") or _text_of_runs(vr.get("lengthText")))
                if title:
                    rec["title"] = title
                if ch:
                    rec["channel"] = ch
                if views:
                    rec["views"] = views
                if pub:
                    rec["published"] = pub
                if dur:
                    rec["duration_sec"] = dur
        lv = node.get("lockupViewModel")
        if isinstance(lv, dict) and str(lv.get("contentType") or "").upper() == "LOCKUP_CONTENT_TYPE_VIDEO":
            vid = lv.get("contentId") or ""
            if YT_ID_RE.match(vid):
                rec = by_id.setdefault(vid, {"id": vid, "duration_sec": 0, "title": "", "channel": "", "views": 0, "published": "", "is_short": False})
                md = ((lv.get("metadata") or {}).get("lockupMetadataViewModel")) or {}
                title = _text_of_runs(md.get("title"))
                if title:
                    rec["title"] = title
                rows = (((md.get("metadata") or {}).get("metadataRows")) or [])
                for r_idx, row in enumerate(rows):
                    parts = row.get("metadataParts") or []
                    for p_idx, part in enumerate(parts):
                        txt = str(((part or {}).get("text") or {}).get("content") or "")
                        if r_idx == 0 and p_idx == 0 and txt:
                            rec["channel"] = txt
                        elif "/view" in txt.lower() or "回視聴" in txt or "次观看" in txt or "views" in txt.lower():
                            v = parse_view_count(txt)
                            if v:
                                rec["views"] = v
                        elif "ago" in txt.lower() or "前" in txt:
                            rec["published"] = txt
        for k, v in node.items():
            walk(v, depth + 1)

    walk(initial_data)

    for m in re.finditer(r'"reelItemRenderer"\s*:\s*\{[\s\S]*?"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"', raw):
        vid = m.group(1)
        rec = by_id.setdefault(vid, {"id": vid, "duration_sec": 0, "title": "", "channel": "", "views": 0, "published": "", "is_short": False})
        rec["is_short"] = True

    return list(by_id.values())


def validate_target_url(raw_url: str, allow_local: bool = False):
    try:
        u = urllib.parse.urlparse(str(raw_url or ""))
    except Exception:
        return None, "无效的接口地址 URL"
    if not u.scheme or not u.hostname:
        return None, "无效的接口地址 URL"
    host = u.hostname.lower()
    is_local = host in ("127.0.0.1", "localhost", "::1")
    if u.scheme != "https" and not (u.scheme == "http" and is_local and allow_local):
        return None, "目标 URL 必须为 https://（本地测试仅允许 http://127.0.0.1 或 localhost）"
    if not allow_local:
        if is_local or PRIVATE_HOST_RE.match(host):
            return None, "禁止访问本机/内网/云元数据地址（SSRF 防护）"
        if host in ("metadata.google.internal", "metadata.goog", "metadata", "instance-data") or host.endswith(".internal"):
            return None, "禁止访问云元数据地址（SSRF 防护）"
    return u, ""


def parse_multipart(content_type: str, body: bytes):
    """Minimal multipart/form-data parser (stdlib only). Returns (fields, files)."""
    m = re.search(r'boundary=(?:"([^"]+)"|([^;\s]+))', content_type or "", re.I)
    if not m:
        return None, None
    boundary = (m.group(1) or m.group(2)).encode("utf-8")
    delim = b"--" + boundary
    fields: dict[str, str] = {}
    files: dict[str, tuple[str, str, bytes]] = {}
    for part in body.split(delim):
        if not part or part in (b"--", b"--\r\n") or part.strip() == b"--":
            continue
        part = part.lstrip(b"\r\n")
        if part.startswith(b"--"):
            continue
        if b"\r\n\r\n" not in part:
            continue
        head, data = part.split(b"\r\n\r\n", 1)
        if data.endswith(b"\r\n"):
            data = data[:-2]
        head_txt = head.decode("utf-8", errors="ignore")
        nm = re.search(r'name="([^"]*)"', head_txt)
        if not nm:
            continue
        name = nm.group(1)
        fn = re.search(r'filename="([^"]*)"', head_txt)
        ct = re.search(r"Content-Type:\s*([^\r\n]+)", head_txt, re.I)
        if fn:
            files[name] = (fn.group(1), (ct.group(1).strip() if ct else "application/octet-stream"), data)
        else:
            fields[name] = data.decode("utf-8", errors="ignore")
    return fields, files


def build_multipart(fields: dict[str, str], files: dict[str, tuple[str, str, bytes]]):
    boundary = "----VCSBoundary" + datetime.datetime.now().strftime("%Y%m%d%H%M%S%f")
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(f"--{boundary}\r\n".encode())
        chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n'.encode())
        chunks.append(str(v).encode("utf-8"))
        chunks.append(b"\r\n")
    for k, (fn, ct, data) in files.items():
        chunks.append(f"--{boundary}\r\n".encode())
        chunks.append(f'Content-Disposition: form-data; name="{k}"; filename="{fn}"\r\n'.encode())
        chunks.append(f"Content-Type: {ct}\r\n\r\n".encode())
        chunks.append(data)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode())
    return f"multipart/form-data; boundary={boundary}", b"".join(chunks)


class Handler(BaseHTTPRequestHandler):
    server_version = "VtuberClipStudioPureWeb/1.0"
    allow_local_ai = os.environ.get("ALLOW_LOCAL_AI", "0") == "1"
    quiet = os.environ.get("VCS_QUIET", "0") == "1"

    def log_message(self, fmt, *args):
        if not self.quiet:
            sys.stderr.write("[dev-server] %s - %s\n" % (self.address_string(), fmt % args))

    # ------------------------- response helpers -------------------------
    def send_json(self, data: dict, status: int = 200):
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Bili-Cookie")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def send_bytes(self, data: bytes, status: int = 200, content_type: str = "application/octet-stream", extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def read_body(self) -> bytes:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except Exception:
            length = 0
        if length <= 0:
            return b""
        return self.rfile.read(length)

    # ------------------------- HTTP verbs -------------------------
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Bili-Cookie")
        self.send_header("Access-Control-Max-Age", "86400")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        if path.startswith("/api/"):
            return self.handle_api("GET", path, qs, b"")
        return self.serve_static(parsed.path)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        body = self.read_body()
        if path.startswith("/api/"):
            return self.handle_api("POST", path, qs, body)
        return self.send_json({"ok": False, "error": "Not Found"}, 404)

    # ------------------------- static files -------------------------
    def serve_static(self, req_path: str):
        rel = urllib.parse.unquote(req_path.lstrip("/")) or "index.html"
        if rel.endswith("/"):
            rel += "index.html"
        cand = (PUBLIC_DIR / rel).resolve()
        try:
            cand.relative_to(PUBLIC_DIR.resolve())
        except Exception:
            return self.send_json({"ok": False, "error": "Forbidden"}, 403)
        if cand.is_dir():
            cand = cand / "index.html"
        if not cand.is_file():
            return self.send_json({"ok": False, "error": "Not Found"}, 404)
        ctype = mimetypes.guess_type(str(cand))[0] or "application/octet-stream"
        if cand.suffix.lower() == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif cand.suffix.lower() == ".css":
            ctype = "text/css; charset=utf-8"
        elif cand.suffix.lower() == ".html":
            ctype = "text/html; charset=utf-8"
        data = cand.read_bytes()
        self.send_bytes(data, 200, ctype, {"Cache-Control": "no-cache"})

    # ------------------------- API router -------------------------
    def handle_api(self, method: str, path: str, qs: dict, body: bytes):
        if path == "/api/health":
            return self.send_json({
                "ok": True,
                "service": "vtuber-clip-studio-pure-web-local",
                "max_duration_sec": MAX_DURATION_SEC,
                "proxy_core": "local_dev_server.py",
                "features": ["ai_proxy", "bili_cookie_passthrough", "yt_radar_pure_fetch"],
            })
        if path == "/api/proxy/ai":
            return self.api_proxy_ai(method, body)
        if path == "/api/bili/nav":
            return self.api_bili_nav()
        if path == "/api/bili/search":
            return self.api_bili_search(qs)
        if path == "/api/bili/view":
            return self.api_bili_view(qs)
        if path == "/api/yt/radar":
            return self.api_yt_radar(qs)
        if path == "/api/yt/resolve":
            return self.api_yt_resolve(qs)
        return self.send_json({"ok": False, "error": "Not Found"}, 404)

    def upstream_fetch(self, url: str, method: str = "GET", headers: dict | None = None, data: bytes | None = None, timeout: float = 20.0):
        req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.headers.get("Content-Type", ""), r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get("Content-Type", "") if e.headers else "", e.read() if hasattr(e, "read") else b""
        except Exception as e:
            return 0, "", str(e).encode("utf-8", errors="ignore")

    # ------------------------- /api/proxy/ai -------------------------
    def api_proxy_ai(self, method: str, body: bytes):
        if method != "POST":
            return self.send_json({"ok": False, "error": "Method Not Allowed; use POST /api/proxy/ai"}, 405)
        ctype = self.headers.get("Content-Type") or ""
        if "multipart/form-data" in ctype.lower():
            fields, files = parse_multipart(ctype, body)
            if fields is None:
                return self.send_json({"ok": False, "error": "无法解析 multipart/form-data 请求体"}, 400)
            target_base = (fields.get("base_url") or "").strip()
            target_path = (fields.get("path") or "/audio/transcriptions").strip()
            api_key = (fields.get("api_key") or "").strip()
            req_method = "POST"
            fwd_fields = {k: v for k, v in fields.items() if k not in ("base_url", "path", "api_key")}
            out_ct, out_body = build_multipart(fwd_fields, files or {})
        else:
            try:
                payload = json.loads(body.decode("utf-8") or "{}")
            except Exception:
                return self.send_json({"ok": False, "error": "请求体必须为合法 JSON"}, 400)
            target_base = str(payload.get("base_url") or "").strip()
            target_path = str(payload.get("path") or "/chat/completions").strip()
            api_key = str(payload.get("api_key") or "").strip()
            req_method = str(payload.get("method") or "POST").upper()
            query = str(payload.get("query") or "").strip()
            json_payload = payload.get("payload")
            out_ct = "application/json"
            if req_method in ("GET", "HEAD") or json_payload is None:
                out_body = None
            else:
                out_body = json.dumps(json_payload, ensure_ascii=False).encode("utf-8")
            if query and req_method == "GET":
                target_path = target_path + ("&" if "?" in target_path else "?") + query

        if not target_base:
            return self.send_json({"ok": False, "error": "缺少 base_url"}, 400)
        allow_local = bool(self.allow_local_ai)
        u, err = validate_target_url(target_base, allow_local=allow_local)
        if err:
            return self.send_json({"ok": False, "error": err}, 400)
        base_clean = target_base.rstrip("/")
        if not target_path.startswith("/"):
            target_path = "/" + target_path
        final_url = base_clean + target_path
        _, err2 = validate_target_url(final_url, allow_local=allow_local)
        if err2:
            return self.send_json({"ok": False, "error": err2}, 400)

        headers = {}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        if out_body is not None:
            headers["Content-Type"] = out_ct
        status, resp_ct, raw = self.upstream_fetch(final_url, method=req_method, headers=headers, data=out_body, timeout=300.0 if "multipart" in ctype.lower() else 180.0)
        if status == 0:
            return self.send_json({"ok": False, "error": f"上游请求失败：{raw.decode('utf-8', errors='ignore')}"}, 502)
        text = raw.decode("utf-8", errors="ignore")
        if "json" in (resp_ct or "").lower() or text.strip().startswith(("{", "[")):
            try:
                data = json.loads(text)
                if status >= 400:
                    msg = ""
                    if isinstance(data, dict):
                        e = data.get("error")
                        msg = e if isinstance(e, str) else ((e or {}).get("message") if isinstance(e, dict) else "") or data.get("detail") or data.get("message") or ""
                    return self.send_json({"ok": False, "error": msg or f"上游 HTTP {status}", "detail": data}, status)
                return self.send_json(data if isinstance(data, dict) else {"data": data}, status)
            except Exception:
                pass
        if status >= 400:
            return self.send_json({"ok": False, "error": f"上游 HTTP {status}: {text[:400]}"}, status)
        return self.send_json({"ok": True, "text": text}, status)

    # ------------------------- /api/bili/* -------------------------
    def _bili_headers(self, referer: str = "https://www.bilibili.com/"):
        cookie = (self.headers.get("X-Bili-Cookie") or "").strip()
        return {
            "User-Agent": UA,
            "Referer": referer,
            "Accept": "application/json, text/plain, */*",
            "Cookie": cookie or BILI_FALLBACK_COOKIE,
        }, bool(cookie)

    def _fetch_bili_json(self, url: str, referer: str):
        headers, cookie_present = self._bili_headers(referer)
        status, _, raw = self.upstream_fetch(url, headers=headers, timeout=15.0)
        try:
            data = json.loads(raw.decode("utf-8", errors="ignore"))
        except Exception:
            data = {"code": -1, "message": "上游返回非 JSON"}
        return status, data, cookie_present

    def api_bili_nav(self):
        status, data, _ = self._fetch_bili_json(f"{BILI_API_BASE}/x/web-interface/nav", "https://www.bilibili.com/")
        if status == 0:
            return self.send_json({"ok": False, "error": "无法连接 B 站接口", "isLogin": False, "uname": "", "mid": 0}, 502)
        d = data.get("data") if isinstance(data.get("data"), dict) else {}
        is_login = int(data.get("code", -1)) == 0 and bool(d.get("isLogin"))
        return self.send_json({
            "ok": True,
            "code": data.get("code", -1),
            "message": data.get("message", ""),
            "isLogin": is_login,
            "uname": d.get("uname") or "",
            "mid": d.get("mid") or 0,
            "face": d.get("face") or "",
            "vip": d.get("vipStatus") or 0,
        })

    def api_bili_search(self, qs: dict):
        keyword = (qs.get("keyword") or [""])[0].strip()
        if not keyword:
            return self.send_json({"ok": False, "error": "缺少 keyword 参数"}, 400)
        try:
            page = max(1, int((qs.get("page") or ["1"])[0] or 1))
            page_size = max(1, min(50, int((qs.get("page_size") or ["10"])[0] or 10)))
        except Exception:
            page, page_size = 1, 10
        order = (qs.get("order") or ["totalrank"])[0] or "totalrank"
        params = urllib.parse.urlencode({
            "search_type": "video", "keyword": keyword, "order": order, "page": page, "page_size": page_size,
        })
        url = f"{BILI_API_BASE}/x/web-interface/search/type?{params}"
        status, data, cookie_present = self._fetch_bili_json(url, "https://search.bilibili.com/")
        if status == 0:
            return self.send_json({"ok": False, "error": "无法连接 B 站接口", "code": -1, "results": [], "cookie_used": cookie_present}, 502)
        results = []
        if int(data.get("code", -1)) == 0:
            for it in ((data.get("data") or {}).get("result") or []):
                if not isinstance(it, dict):
                    continue
                bvid = it.get("bvid") or ""
                pub_ts = int(it.get("pubdate") or 0) or 0
                pub_str = datetime.date.fromtimestamp(pub_ts).isoformat() if pub_ts else ""
                title = html_lib.unescape(HTML_TAG_RE.sub("", str(it.get("title") or "")))
                pic = str(it.get("pic") or "")
                results.append({
                    "bvid": bvid,
                    "url": f"https://www.bilibili.com/video/{bvid}/" if bvid else "",
                    "title": title,
                    "author": it.get("author") or "",
                    "duration": it.get("duration") or "",
                    "pubdate": pub_str,
                    "play": it.get("play") or 0,
                    "mid": it.get("mid") or 0,
                    "pic": ("https:" + pic) if pic.startswith("//") else pic,
                })
        return self.send_json({
            "ok": int(data.get("code", -1)) == 0,
            "code": data.get("code", -1),
            "message": data.get("message", ""),
            "cookie_used": cookie_present,
            "count": len(results),
            "results": results,
        })

    def api_bili_view(self, qs: dict):
        bvid = (qs.get("bvid") or [""])[0].strip()
        if not bvid:
            return self.send_json({"ok": False, "error": "缺少 bvid 参数"}, 400)
        url = f"{BILI_API_BASE}/x/web-interface/view?bvid={urllib.parse.quote(bvid)}"
        status, data, _ = self._fetch_bili_json(url, "https://www.bilibili.com/")
        if status == 0:
            return self.send_json({"ok": False, "error": "无法连接 B 站接口", "bvid": bvid}, 502)
        if int(data.get("code", -1)) == 0 and isinstance(data.get("data"), dict):
            v = data["data"]
            desc = str(v.get("desc") or "")
            title = html_lib.unescape(HTML_TAG_RE.sub("", str(v.get("title") or "")))
            return self.send_json({
                "ok": True,
                "code": 0,
                "bvid": v.get("bvid") or bvid,
                "title": title,
                "desc": desc,
                "author": ((v.get("owner") or {}).get("name") or ""),
                "duration_sec": int(v.get("duration") or 0),
                "pubdate": v.get("pubdate") or 0,
                "youtube_ids": extract_yt_ids(f"{title} {desc}"),
                "view": ((v.get("stat") or {}).get("view") or 0),
            })
        return self.send_json({
            "ok": False,
            "code": data.get("code", -1),
            "message": data.get("message") or "视频不存在或接口受限",
            "bvid": bvid,
        })

    # ------------------------- /api/yt/* -------------------------
    def api_yt_radar(self, qs: dict):
        q = (qs.get("q") or qs.get("query") or [""])[0].strip()
        try:
            max_dur = int(float((qs.get("max_duration_sec") or [str(MAX_DURATION_SEC)])[0] or MAX_DURATION_SEC))
        except Exception:
            max_dur = MAX_DURATION_SEC
        max_dur = max(1, min(MAX_DURATION_SEC, max_dur))
        include_shorts = (qs.get("include_shorts") or ["1"])[0] != "0"
        try:
            limit = max(1, min(60, int((qs.get("limit") or ["30"])[0] or 30)))
        except Exception:
            limit = 30
        if not q:
            return self.send_json({"ok": True, "query": "", "max_duration_sec": max_dur, "candidates": [], "total": 0})
        url = f"{YT_BASE}/results?search_query={urllib.parse.quote(q)}&hl=ja&gl=JP"
        status, _, raw = self.upstream_fetch(url, headers={"User-Agent": UA, "Accept-Language": "ja,en;q=0.9"}, timeout=15.0)
        if status == 0:
            return self.send_json({"ok": False, "error": f"无法连接 YouTube：{raw.decode('utf-8', errors='ignore')[:200]}", "candidates": []}, 502)
        html = raw.decode("utf-8", errors="ignore")
        init = extract_yt_initial_data(html)
        candidates = []
        if init:
            for c in extract_candidates_from_yt_initial_data(init):
                vid = c["id"]
                dur = int(c.get("duration_sec") or 0)
                candidates.append({
                    "id": vid,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "title": html_lib.unescape(c.get("title") or ""),
                    "channel": c.get("channel") or "",
                    "views": int(c.get("views") or 0),
                    "duration_sec": dur,
                    "duration_str": fmt_duration(dur),
                    "is_short": bool(c.get("is_short")) or dur <= 60,
                    "within_11min": 0 < dur <= MAX_DURATION_SEC,
                    "frame_urls": [f"https://i.ytimg.com/vi/{vid}/{i}.jpg" for i in (1, 2, 3)],
                    "bilibili_id_hits": [],
                    "bilibili_source_hits": [],
                })
        if include_shorts:
            seen = {c["id"] for c in candidates}
            for m in re.finditer(r"/shorts/([A-Za-z0-9_-]{11})", html):
                sid = m.group(1)
                if sid in seen:
                    continue
                seen.add(sid)
                candidates.append({
                    "id": sid,
                    "url": f"https://www.youtube.com/shorts/{sid}",
                    "title": "",
                    "channel": "",
                    "views": 0,
                    "duration_sec": 30,
                    "duration_str": "0:30",
                    "is_short": True,
                    "within_11min": True,
                    "frame_urls": [f"https://i.ytimg.com/vi/{sid}/{i}.jpg" for i in (1, 2, 3)],
                    "bilibili_id_hits": [],
                    "bilibili_source_hits": [],
                })
        filtered = filter_candidates_by_duration(candidates, max_dur)
        filtered.sort(key=lambda x: (bool(x.get("within_11min")), int(x.get("views") or 0)), reverse=True)
        return self.send_json({
            "ok": True,
            "query": q,
            "max_duration_sec": max_dur,
            "include_shorts": include_shorts,
            "candidates": filtered[:limit],
            "total": len(filtered),
            "fetched_at": datetime.datetime.now().isoformat(timespec="seconds"),
        })

    def api_yt_resolve(self, qs: dict):
        raw_arg = (qs.get("url") or qs.get("id") or [""])[0].strip()
        if not raw_arg:
            return self.send_json({"ok": False, "error": "缺少 url 参数"}, 400)
        vid = raw_arg if YT_ID_RE.match(raw_arg) else ""
        if not vid:
            ids = extract_yt_ids(raw_arg)
            if ids:
                vid = ids[0]
        if not vid:
            # channel resolution
            if raw_arg.startswith("@"):
                ch_url = f"{YT_BASE}/{raw_arg}"
            elif raw_arg.startswith("http"):
                ch_url = raw_arg
            else:
                ch_url = f"{YT_BASE}/results?search_query={urllib.parse.quote(raw_arg)}&sp=EgIQAg%3D%3D"
            status, _, raw = self.upstream_fetch(ch_url, headers={"User-Agent": UA, "Accept-Language": "ja,en;q=0.9"}, timeout=15.0)
            if status == 0:
                return self.send_json({"ok": False, "error": "无法连接 YouTube"}, 502)
            page = raw.decode("utf-8", errors="ignore")
            if "/results" in ch_url:
                hm = re.search(r'"canonicalBaseUrl":"(/@[^"]+)"', page)
                if hm:
                    ch_url = f"{YT_BASE}{hm.group(1)}"
                    st2, _, raw2 = self.upstream_fetch(ch_url, headers={"User-Agent": UA, "Accept-Language": "ja,en;q=0.9"}, timeout=15.0)
                    if st2 != 0:
                        page = raw2.decode("utf-8", errors="ignore")
            av = re.search(r'<meta property="og:image" content="([^"]+)"', page)
            tt = re.search(r'<meta property="og:title" content="([^"]+)"', page)
            hd = re.search(r'"canonicalBaseUrl":"(/@[^"]+)"', page)
            sub = re.search(r'"content":"([0-9.,]+\s*[KMB]?)\s+subscribers"', page, re.I)
            return self.send_json({
                "ok": True,
                "kind": "channel",
                "name": html_lib.unescape(tt.group(1)) if tt else raw_arg,
                "handle": hd.group(1).lstrip("/") if hd else (raw_arg if raw_arg.startswith("@") else ""),
                "url": ch_url,
                "avatar": av.group(1) if av else "",
                "subs": sub.group(1) if sub else "",
            })
        url = f"{YT_BASE}/watch?v={vid}"
        status, _, raw = self.upstream_fetch(url, headers={"User-Agent": UA, "Accept-Language": "ja,en;q=0.9"}, timeout=15.0)
        if status == 0:
            return self.send_json({"ok": False, "error": "无法连接 YouTube"}, 502)
        page = raw.decode("utf-8", errors="ignore")
        dur = 0
        title = ""
        channel = ""
        views = 0
        pr_m = re.search(r"var ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\});\s*(?:var|</script>)", page)
        if pr_m:
            try:
                pr = json.loads(pr_m.group(1))
                vd = pr.get("videoDetails") or {}
                dur = int(vd.get("lengthSeconds") or 0)
                title = vd.get("title") or ""
                channel = vd.get("author") or ""
                views = int(vd.get("viewCount") or 0)
            except Exception:
                pass
        if not title:
            m = re.search(r'<meta property="og:title" content="([^"]+)"', page)
            if m:
                title = m.group(1)
        return self.send_json({
            "ok": True,
            "kind": "video",
            "id": vid,
            "url": url,
            "title": html_lib.unescape(title),
            "channel": channel,
            "views": views,
            "duration_sec": dur,
            "duration_str": fmt_duration(dur),
            "within_11min": 0 < dur <= MAX_DURATION_SEC,
            "over_limit": dur > MAX_DURATION_SEC,
            "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        })


def run_server(host: str = "127.0.0.1", port: int | None = None):
    if port is None:
        try:
            port = int(os.environ.get("PORT", "8765"))
        except Exception:
            port = 8765
    httpd = ThreadingHTTPServer((host, port), Handler)
    httpd.daemon_threads = True
    actual = httpd.server_address[1]
    print(f"[VTuber Clip Studio Pure-Web] local server: http://{host}:{actual}/", flush=True)
    print(f"[VTuber Clip Studio Pure-Web] static root: {PUBLIC_DIR}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    run_server()
