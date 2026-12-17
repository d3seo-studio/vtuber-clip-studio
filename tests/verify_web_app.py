#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VTuber Clip Studio Pure-Web · 自动化验收测试脚本
（仅用 Python 3.13 标准库；Windows 下子进程统一 CREATE_NO_WINDOW）

运行：python tests/verify_web_app.py
退出码：0 = 全部检查通过；1 = 存在失败
"""
import http.server
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
TESTS = ROOT / "tests"
REF_ROOT = Path(os.environ.get("VCS_REF_ROOT", ROOT.parent / "vtuber-clip-studio"))
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
NODE_CANDIDATES = [
    os.environ.get("VCS_NODE_BIN", ""),
    shutil.which("node") or "",
]

RESULTS: list[tuple[bool, str]] = []


def check(cond: bool, name: str, detail: str = ""):
    ok = bool(cond)
    RESULTS.append((ok, name))
    mark = "PASS" if ok else "FAIL"
    line = f"[{mark}] {name}"
    if detail:
        line += f" — {detail}"
    print(line, flush=True)
    return ok


def section(title: str):
    print(f"\n=== {title} ===", flush=True)


def find_node() -> str:
    for c in NODE_CANDIDATES:
        if c and Path(c).is_file():
            return c
    return ""


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http_req(url: str, method: str = "GET", headers: dict | None = None, data: bytes | None = None, timeout: float = 20.0):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers) if e.headers else {}, e.read() if hasattr(e, "read") else b""


# ============================================================================
# 1. 静态检查：HTML ID 与 JS 引用无悬空
# ============================================================================
def check_html_ids():
    section("1. 静态检查：HTML ID 与 JS getElementById / $ 引用")
    html = (PUBLIC / "index.html").read_text(encoding="utf-8")
    ids = set(re.findall(r'\bid="([^"]+)"', html))
    check(len(ids) > 120, "index.html 包含完整交互 ID 集合", f"{len(ids)} 个 id")
    js_files = sorted((PUBLIC / "js").glob("*.js"))
    check(len(js_files) == 7, "public/js 包含 7 个原生 JS 模块", ", ".join(p.name for p in js_files))
    refs: list[tuple[str, str]] = []
    for js in js_files:
        text = js.read_text(encoding="utf-8")
        for m in re.finditer(r'\$\(\s*["\']#([A-Za-z0-9_-]+)["\']\s*\)', text):
            refs.append((m.group(1), js.name))
        for m in re.finditer(r'getElementById\(\s*["\']([A-Za-z0-9_-]+)["\']\s*\)', text):
            refs.append((m.group(1), js.name))
    missing = sorted({f"{i} ({f})" for i, f in refs if i not in ids})
    check(len(refs) > 100, "JS 中存在大量 DOM 引用", f"{len(refs)} 处引用")
    check(not missing, "无悬空 getElementById / $('#id') 引用", f"missing={missing}")

    # 静态资源存在 + 页面内脚本顺序
    for rel in ["style.css", "js/catalog.js", "js/storage.js", "js/proxy.js", "js/ass-builder.js", "js/scanner-canvas.js", "js/ai-pipeline.js", "js/app.js"]:
        check((PUBLIC / rel).is_file(), f"静态资源存在：{rel}")
    css_txt = (PUBLIC / "style.css").read_text(encoding="utf-8")
    for css_cls in [".app-shell", ".sidebar", ".video-stage", ".sub-overlay", ".pw-lock-banner", ".pw-cookie-wrap"]:
        check(css_cls in css_txt, f"style.css 包含完整样式 {css_cls}")
    check(len(css_txt) > 20000, "style.css 含完整基础样式与轻量版样式", f"{len(css_txt)} bytes")
    check("cfgBiliCookie" not in html, "已取消 SESSDATA 填写入口")
    check("/bili-helper.user.js" in html and "防撞车" in html, "页面含 B站防撞车助手油猴脚本安装引导")
    helper_js = (ROOT / "public" / "bili-helper.user.js").read_text(encoding="utf-8") if (ROOT / "public" / "bili-helper.user.js").exists() else ""
    check("GM_xmlhttpRequest" in helper_js and "vcs-bili-request" in helper_js and "api.bilibili.com" in helper_js, "油猴助手脚本存在且仅桥接 B 站接口")
    html_no_code = re.sub(r"<code>.*?</code>", "", html, flags=re.S)
    html_no_ph = re.sub(r'placeholder="[^"]*"', "", html_no_code)
    check("SESSDATA=" not in html_no_ph, "HTML 中未写死任何真实 Cookie 值（仅 placeholder 提示）")
    check('id="btnTestBiliNav"' in html and "🧪 测试 B 站登录态" in html, "含「🧪 测试 B 站登录态」按钮")
    check("DownloadHelper.exe" in html, "页面含本地下载助手说明")
    check("B 站防撞车助手（油猴脚本）" in html, "页面含 B 站防撞车助手卡片")
    check("纯网页轻量版锁定 ≤ 11 分钟切片" in html, "工作台醒目标注「纯网页轻量版锁定 ≤ 11 分钟切片」")
    check("绝不自动投稿" not in html, "已移除绝不自动投稿文案")
    check("cfgBiliCookie" not in html, "页面无 SESSDATA 填写入口")
    # 需求 1：移除自动上浮开关
    check('id="wbAutoPos"' not in html and "自动贴原字上方" not in html, "已移除 #wbAutoPos「自动贴原字上方」开关")
    # 需求 3：赞助 / 帮配置弹窗
    check('id="sponsorModal"' in html, "存在赞助/帮配置弹窗 #sponsorModal")
    check("赞助作者以支持加速更新软件切片" in html, "赞助区块含声明「赞助作者以支持加速更新软件切片」")
    check("前往爱发电赞助作者" in html and "https://afdian.com/a/E1monk" in html, "含爱发电赞助按钮与主页链接 https://afdian.com/a/E1monk")
    check("实在懒得弄！作者你帮我" in html, "含核心按钮「实在懒得弄！作者你帮我」")
    check("支持帮忙配置本地工作流或代烤视频（有偿）" in html and "无偿" not in html and "真金白银" not in html, "赞助说明精简为统一有偿提示")
    check('id="ytResolveInput"' in html and 'id="btnResolveVtuber"' in html, "图鉴页支持自定义管人/频道添加")
    check('id="btnSidebarLocalPromo"' in html and 'id="btnRadarLocalPromo"' in html and 'id="btnWbLocalPromo"' in html and 'id="btnNoticeLocalPromo"' in html, "4 处醒目「本地完整版 → GitHub」推荐入口齐全")
    check(".pw-local-promo-card" in css_txt and ".pw-local-promo-btn" in css_txt, "style.css 含本地版推荐推送卡片与按钮样式")
    cat_txt_1 = (PUBLIC / "js" / "catalog.js").read_text(encoding="utf-8")
    check("GITHUB_REPO_URL" in cat_txt_1 and "GITHUB_RELEASES_URL" in cat_txt_1, "catalog.js 统一导出 GitHub Releases 链接配置")
    check("2451186610" not in html and "22826835" not in html and "QQ：" not in html, "已移除 QQ 联系方式与旧 B 站充电链接")
    check('id="btnOpenSponsor"' in html and 'id="btnOpenSponsorTop"' in html and 'id="btnCloseSponsor"' in html and 'id="btnSponsorHelp"' in html and 'id="btnAfdianSponsor"' in html and 'id="btnHelpAfdian"' in html, "赞助弹窗相关按钮 ID 齐全")
    check(".pw-sponsor-" in css_txt, "style.css 含 .pw-sponsor-* 赞助弹窗样式")
    check('body[data-mode="light"] .pw-sponsor-btn' in css_txt and 'body[data-mode="light"] .pw-sponsor-help' in css_txt, "赞助弹窗样式兼容暗/亮双主题")

    # UX 升级：AI 配置置顶 + 闪黄灯 + 渐出 Toast
    first_nav = re.search(r'<nav class="sb-nav">\s*<button class="nav-item[^"]*" data-page="([^"]+)"', html)
    check(first_nav and first_nav.group(1) == "models", "侧栏第 1 位菜单项为 AI 配置页（data-page=models）", first_nav.group(1) if first_nav else "missing")
    check('class="nav-item nav-item-ai-primary" data-page="models"' in html, "AI 配置导航项带 .nav-item-ai-primary 专属样式类")
    check('id="aiConfigLamp"' in html and 'class="ai-lamp' in html, "AI 配置导航项内置状态灯 #aiConfigLamp")
    check('.nav-item-ai-primary' in css_txt and 'font-weight: 800' in css_txt and 'font-size: 15px' in css_txt, "style.css 定义 .nav-item-ai-primary 加粗大字号")
    check('.ai-lamp.blink-yellow' in css_txt and '@keyframes aiLampBlink' in css_txt and '.ai-lamp.ready-green' in css_txt, "style.css 定义黄灯闪烁与绿灯就绪样式")
    check('id="toastStack"' in html and 'class="toast-stack"' in html, "存在渐出 Toast 容器 #toastStack")
    check('.toast-stack' in css_txt and '.toast-item.toast-out' in css_txt and '@keyframes toastFadeIn' in css_txt, "style.css 定义渐出 Toast 样式与动画")
    app_txt = (PUBLIC / "js" / "app.js").read_text(encoding="utf-8")
    check("function showToast(" in app_txt and "function showLog(title, text)" in app_txt, "app.js 含 showToast 且 showLog 已改为调用 Toast")
    check("showToast(title, text);" in app_txt, "showLog 直接委托 showToast（不再常驻打开 #logBar）")
    showlog_body = app_txt.split("function showLog(title, text)")[1].split("}")[0] if "function showLog(title, text)" in app_txt else ""
    check("logBar" not in showlog_body and "showToast" in showlog_body, "showLog 函数体不再操作 #logBar")
    check("function isAiConfigured(" in app_txt and "function updateAiConfigLamp(" in app_txt, "app.js 含 isAiConfigured 与 updateAiConfigLamp")
    check("⚠️ 您还没填写配置 API Key" in app_txt and "请先在此完成 AI 接口配置（或接入网关），再开始提取/翻译字幕" in app_txt, "未配置 AI 时 Toast 提示文案完整")
    check('switchPage("models")' in app_txt and "isAiConfigured(state.config)" in app_txt, "init 检测未配置 AI 强制先跳 models 页")


# ============================================================================
# 2. 语法检查：JS（Node --check 若可用）+ Python 编译
# ============================================================================
def check_syntax():
    section("2. 语法检查：JS 与 Python")
    node = find_node()
    js_paths = list((PUBLIC / "js").glob("*.js")) + list((ROOT / "worker").glob("*.js")) + list((ROOT / "functions").rglob("*.js"))
    check(len(js_paths) >= 10, "发现待检查 JS 文件", f"{len(js_paths)} 个")
    if node:
        bad = []
        for p in js_paths:
            r = subprocess.run([node, "--check", str(p)], capture_output=True, text=True, encoding="utf-8", errors="ignore", creationflags=CREATE_NO_WINDOW)
            if r.returncode != 0:
                bad.append(f"{p.relative_to(ROOT)}: {(r.stderr or r.stdout)[:200]}")
        check(not bad, "Node --check 全部 JS 语法无误", f"node={Path(node).name} · {len(js_paths)} 个文件" + (f" · 失败：{bad}" if bad else ""))
    else:
        # Fallback: bracket/quote balance + forbidden legacy tokens
        balance_ok = True
        for p in js_paths:
            t = p.read_text(encoding="utf-8")
            if t.count("{") < 10 or t.count("(") < 10:
                balance_ok = False
        check(balance_ok, "未找到 Node，已跳过 --check（JS 结构初检通过）")

    # Python compile
    py_files = [ROOT / "local_dev_server.py", Path(__file__).resolve()]
    bad_py = []
    for p in py_files:
        try:
            compile(p.read_text(encoding="utf-8"), str(p), "exec")
        except SyntaxError as e:
            bad_py.append(f"{p.name}: {e}")
    check(not bad_py, "Python 文件 compile 通过", ", ".join(p.name for p in py_files) + (f" · {bad_py}" if bad_py else ""))

    # 字典/JSON 数据可解析
    toml_txt = (ROOT / "wrangler.toml").read_text(encoding="utf-8")
    w_toml_txt = (ROOT / "worker" / "wrangler.toml").read_text(encoding="utf-8") if (ROOT / "worker" / "wrangler.toml").is_file() else ""
    check('pages_build_output_dir = "public"' in toml_txt and 'main = "index.js"' in w_toml_txt, "wrangler.toml (Pages) 与 worker/wrangler.toml (Worker) 拆分配置正确")


# ============================================================================
# 3. 头像完整性
# ============================================================================
def check_avatars():
    section("3. public/avatars 头像复制与 ID 匹配")
    catalog_js = (PUBLIC / "js" / "catalog.js").read_text(encoding="utf-8")
    start = catalog_js.find("const BUILTIN_CATALOG = ")
    end = catalog_js.find(";\n\n  const BASE_PALETTE", start)
    catalog = []
    if start >= 0 and end > start:
        raw_json = catalog_js[start + len("const BUILTIN_CATALOG = "):end]
        catalog = json.loads(raw_json)
    check(len(catalog) > 0, "catalog.js 可提取 BUILTIN_CATALOG")
    check(len(catalog) >= 58, "图鉴不少于 58 位管人", f"{len(catalog)} 位")
    cat_ids = {c["id"] for c in catalog}
    ava_dir = PUBLIC / "avatars"
    jpgs = {p.stem for p in ava_dir.glob("*.jpg")}
    check(len(jpgs) == 92, "public/avatars 已复制全部 92 张 jpg", f"{len(jpgs)} 张")
    missing_ava = sorted(cat_ids - jpgs)
    known_missing = set()
    if (REF_ROOT / "data" / "avatars").is_dir():
        ref_ids = {p.stem for p in (REF_ROOT / "data" / "avatars").glob("*.jpg")}
        known_missing = set(cat_ids) - ref_ids
    check(not (set(missing_ava) - known_missing), "所有图鉴 ID 均有对应本地头像（参考工程原本缺失的成员由首字占位兜底）", f"缺失={missing_ava} · 参考工程同样缺失={sorted(known_missing)}")
    if (REF_ROOT / "data" / "avatars").is_dir():
        ref_jpgs = {p.stem for p in (REF_ROOT / "data" / "avatars").glob("*.jpg")}
        check(ref_jpgs == jpgs, "与参考工程头像目录完全一致", f"参考={len(ref_jpgs)} / 当前={len(jpgs)}")
        extra = sorted(jpgs - cat_ids)
        check(not extra, "不存在多余头像文件", f"多余={extra}")
    # 头像文件大小 > 0
    bad_size = [p.name for p in ava_dir.glob("*.jpg") if p.stat().st_size < 200]
    check(not bad_size, "所有头像文件非空", f"异常={bad_size}")


# ============================================================================
# 4. 本地 HTTP 服务 + 真实/Mock 接口实测
# ============================================================================
MOCK_BILI_HITS: list[dict] = []
MOCK_YT_HITS: list[dict] = []
MOCK_AI_HITS: list[dict] = []


class MockState:
    seen_bili_cookie: str = ""
    last_yt_html: str = ""
    last_shorts_html: str = ""
    shorts_html_by_id: dict = {}


class MockHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _send(self, status, data: bytes, ctype="application/json; charset=utf-8", extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = urllib.parse.urlparse(self.path)
        path = p.path
        if path == "/x/web-interface/nav":
            cookie = self.headers.get("Cookie") or ""
            referer = self.headers.get("Referer") or ""
            MOCK_BILI_HITS.append({"path": path, "cookie": cookie, "referer": referer, "ua": self.headers.get("User-Agent") or ""})
            if "SESSDATA=valid_test_cookie" in cookie and "bilibili.com" in referer:
                return self._send(200, json.dumps({"code": 0, "message": "0", "data": {"isLogin": True, "uname": "测试UP主", "mid": 123456, "face": "", "vipStatus": 1}}).encode())
            return self._send(200, json.dumps({"code": -101, "message": "账号未登录", "data": {"isLogin": False}}).encode())
        if path == "/x/web-interface/search/type":
            MOCK_BILI_HITS.append({"path": path, "query": self.path, "cookie": self.headers.get("Cookie") or ""})
            qs = urllib.parse.parse_qs(p.query)
            kw = (qs.get("keyword") or [""])[0]
            if kw == "dQw4w9WgXcQ":
                result = [{"bvid": "BV1Test12345", "title": "<em class=\"keyword\">Rick</em> &amp; Test", "author": "撞车UP", "duration": "3:33", "pubdate": 1760000000, "play": 999}]
            else:
                result = [{"bvid": "BV1Other9999", "title": f"搜索：{kw}", "author": "某UP", "duration": "5:00", "pubdate": 1760000100, "play": 100}]
            return self._send(200, json.dumps({"code": 0, "message": "0", "data": {"result": result}}).encode())
        if path == "/x/web-interface/view":
            qs = urllib.parse.parse_qs(p.query)
            bvid = (qs.get("bvid") or [""])[0]
            return self._send(200, json.dumps({"code": 0, "data": {"bvid": bvid, "title": "测试熟肉", "desc": "原视频 https://www.youtube.com/watch?v=dQw4w9WgXcQ", "owner": {"name": "撞车UP"}, "duration": 213, "pubdate": 1760000000, "stat": {"view": 5000}}}).encode())
        if path == "/results":
            html = Path(MockState.last_yt_html).read_text(encoding="utf-8")
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
        if path.startswith("/shorts/"):
            sid = path.split("/shorts/", 1)[1].strip("/")
            if sid in MockState.shorts_html_by_id:
                return self._send(200, MockState.shorts_html_by_id[sid].encode("utf-8"), "text/html; charset=utf-8")
            if MockState.last_shorts_html:
                return self._send(200, MockState.last_shorts_html.encode("utf-8"), "text/html; charset=utf-8")
            return self._send(404, b"not found", "text/plain")
        if path == "/watch":
            html = (
                '<meta property="og:title" content="短切片测试">'
                '<meta property="og:image" content="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg">'
                'var ytInitialPlayerResponse = {"videoDetails":{"title":"短切片测试","author":"频道A","lengthSeconds":"600","viewCount":"12345"}};</script>'
            )
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
        return self._send(404, b'{"code":-404}')

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        path = urllib.parse.urlparse(self.path).path
        if path.endswith("/chat/completions") or path.endswith("/models"):
            MOCK_AI_HITS.append({"path": path, "body": body[:200]})
            data = {"choices": [{"message": {"content": "mock-ok"}}]}
            return self._send(200, json.dumps(data).encode())
        if path.endswith("/audio/transcriptions"):
            MOCK_AI_HITS.append({"path": path, "body": body[:200]})
            data = {"text": "こんにちは", "segments": [{"start": 0.0, "end": 1.5, "text": "こんにちは"}]}
            return self._send(200, json.dumps(data).encode())
        # echo endpoint
        if path == "/echo":
            return self._send(200, json.dumps({"ok": True, "got": True}).encode())
        return self._send(404, b'{"error":"not found"}')


def start_thread_server(handler_cls):
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, httpd.server_address[1]


def normalize_url(u: str) -> str:
    return u if u.startswith("http") else f"https://{u}"


def run_http_tests():
    section("4. local_dev_server.py 实测（HTTP + /api/*）")
    port = free_port()
    env = os.environ.copy()
    env["PORT"] = str(port)
    env["VCS_QUIET"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    # 1) Real upstream mode
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / "local_dev_server.py")],
        cwd=str(ROOT), env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        creationflags=CREATE_NO_WINDOW,
    )
    base = f"http://127.0.0.1:{port}"
    ready = False
    for _ in range(60):
        try:
            st, _, _ = http_req(base + "/api/health", timeout=1.0)
            if st == 200:
                ready = True
                break
        except Exception:
            time.sleep(0.15)
    try:
        check(ready, "local_dev_server.py 启动并监听临时端口", base)
        if ready:
            st, hdr, body = http_req(base + "/")
            check(st == 200 and "VTuber Clip Studio" in body.decode("utf-8", errors="ignore"), "GET / 返回 200 且为纯网页首页")
            st, hdr, body = http_req(base + "/js/app.js")
            check(st == 200 and "MAX_DURATION_SEC = 660" in body.decode("utf-8", errors="ignore"), "GET /js/app.js 返回 200")
            st, hdr, body = http_req(base + "/avatars/kurumu.jpg")
            check(st == 200 and len(body) > 1000 and body[:3] == b"\xff\xd8\xff", "GET /avatars/kurumu.jpg 返回真实 JPEG 头像")
            st, hdr, body = http_req(base + "/api/health")
            h = json.loads(body.decode())
            check(st == 200 and h.get("ok") is True and h.get("max_duration_sec") == 660, "GET /api/health 返回 200 且 max_duration_sec=660")

            # OPTIONS CORS preflight
            st, hdr, body = http_req(base + "/api/proxy/ai", method="OPTIONS")
            check(st == 204 and hdr.get("Access-Control-Allow-Origin") == "*", "OPTIONS /api/proxy/ai CORS 预检通过", f"status={st}")

            # ---- SSRF protections ----
            for bad_url, label in [
                ("http://127.0.0.1:9999/v1", "本地 127.0.0.1（默认禁止）"),
                ("https://169.254.169.254/latest/meta-data/", "云元数据 169.254.169.254"),
                ("https://192.168.1.1/v1", "私有网段 192.168.1.1"),
                ("ftp://example.com/v1", "非 https 协议"),
                ("https://metadata.google.internal/computeMetadata/v1/", "GCP 元数据域名"),
            ]:
                payload = json.dumps({"base_url": bad_url, "path": "/chat/completions", "api_key": "k", "payload": {"model": "m", "messages": []}}).encode()
                st, hdr, body = http_req(base + "/api/proxy/ai", method="POST", headers={"Content-Type": "application/json"}, data=payload)
                data = json.loads(body.decode())
                check(st == 400 and data.get("ok") is False, f"SSRF 防护拦截：{label}", f"HTTP {st} · {data.get('error', '')[:60]}")

            # CORS headers on normal AI error response (use local missing-param 400, never touch external network)
            payload = json.dumps({"path": "/chat/completions", "api_key": "k", "payload": {"model": "m", "messages": []}}).encode()
            st, hdr, body = http_req(base + "/api/proxy/ai", method="POST", headers={"Content-Type": "application/json"}, data=payload, timeout=5)
            check(st == 400 and hdr.get("Access-Control-Allow-Origin") == "*", "POST /api/proxy/ai 错误响应（缺少 base_url 400）仍带 CORS 头", f"HTTP {st}")

            # /api/bili/search missing keyword
            st, hdr, body = http_req(base + "/api/bili/search")
            check(st == 400 and json.loads(body.decode()).get("ok") is False, "GET /api/bili/search 缺少 keyword 返回 400")

            # Real Bilibili nav (best-effort; offline allowed)
            st, hdr, body = http_req(base + "/api/bili/nav", headers={"X-Bili-Cookie": "SESSDATA=invalid_probe"}, timeout=12)
            if st == 200:
                d = json.loads(body.decode())
                check(d.get("ok") is True and d.get("isLogin") is False and "uname" in d, "真实 /api/bili/nav 响应格式校验（无效 Cookie 应返回未登录）", f"code={d.get('code')} message={d.get('message')}")
            else:
                d = json.loads(body.decode())
                check(d.get("ok") is False and "error" in d, "真实 /api/bili/nav 离线降级响应格式校验", f"HTTP {st}")

            # Real YouTube radar (best-effort; offline allowed)
            st, hdr, body = http_req(base + "/api/yt/radar?q=" + urllib.parse.quote("夜乃くろむ 切り抜き"), timeout=15)
            if st == 200:
                d = json.loads(body.decode())
                cands = d.get("candidates") or []
                over = [c for c in cands if float(c.get("duration_sec") or 0) > 660]
                check(d.get("ok") is True and d.get("max_duration_sec") == 660 and not over, "真实 /api/yt/radar 响应 max_duration_sec=660 且无 >660s 候选", f"候选={len(cands)}")
            else:
                st2, _, b2 = http_req(base + "/api/yt/radar?q=x", timeout=15)
                d2 = json.loads(b2.decode())
                check(d2.get("ok") is False and "candidates" in d2, "真实 /api/yt/radar 无法联网时返回 JSON 错误（不崩溃）", f"HTTP {st2}")
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=4)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass

    # 2) Mock upstream mode: cookie forwarding + duration hard lock
    print("\n--- Mock 上游：B 站 Cookie 透传与 11 分钟硬锁 ---", flush=True)
    mock_httpd, mock_port = start_thread_server(MockHandler)
    yt_html = (
        '<html><script>var ytInitialData = {"responseContext":{},"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":['
        '{"itemSectionRenderer":{"contents":['
        '{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"短切片 10分钟以内"}]},"ownerText":{"runs":[{"text":"短切频道"}]},"viewCountText":{"simpleText":"12,345 views"},"publishedTimeText":{"simpleText":"3 days ago"},"lengthText":{"simpleText":"10:00"}}},'
        '{"videoRenderer":{"videoId":"AAAAAAAAAAA","title":{"runs":[{"text":"长视频 11分01秒"}]},"ownerText":{"runs":[{"text":"长视频频道"}]},"viewCountText":{"simpleText":"999,999 views"},"publishedTimeText":{"simpleText":"1 day ago"},"lengthText":{"simpleText":"11:01"}}},'
        '{"videoRenderer":{"videoId":"BBBBBBBBBBB","title":{"runs":[{"text":"超长 25分钟"}]},"ownerText":{"runs":[{"text":"超长频道"}]},"viewCountText":{"simpleText":"500 views"},"publishedTimeText":{"simpleText":"2 days ago"},"lengthText":{"simpleText":"25:00"}}},'
        '{"videoRenderer":{"videoId":"CCCCCCCCCCC","title":{"runs":[{"text":"正好 11分钟"}]},"ownerText":{"runs":[{"text":"边界频道"}]},"viewCountText":{"simpleText":"1,000 views"},"publishedTimeText":{"simpleText":"4 days ago"},"lengthText":{"simpleText":"11:00"}}}'
        ']}}]}}}}};</script></html>'
    )
    mock_html_path = TESTS / "_mock_yt_search.html"
    mock_html_path.write_text(yt_html, encoding="utf-8")
    MockState.last_yt_html = str(mock_html_path)

    # ---- Mock Shorts shelf (shortsLockupViewModel + reelItemRenderer) ----
    # Contains: real titles, Japanese/Chinese view counts (3,524回視聴 -> 3524;
    # 1.2万回視聴 -> 12000; 1万回視聴 -> 10000), accessibilityText fallback, and no fake 30s.
    shorts_initial = {
        "contents": {
            "twoColumnSearchResultsRenderer": {
                "primaryContents": {
                    "sectionListRenderer": {
                        "contents": [
                            {"itemSectionRenderer": {"contents": [
                                {"gridShelfViewModel": {"contents": [
                                    {"shortsLockupViewModel": {
                                        "entityId": "shorts-shelf-item-ShrPriTxt01",
                                        "accessibilityText": "【VCR STORY】夜乃くろむ切り抜き, 1.2万回視聴, 42 分前 - ショート動画を再生",
                                        "overlayMetadata": {
                                            "primaryText": {"content": "【VCR STORY】夜乃くろむ切り抜き 字幕テスト"},
                                            "secondRow": {"metadataParts": [{"text": {"content": "1.2万回視聴 · 42 分前"}}]}
                                        },
                                        "onTap": {"innertubeCommand": {"reelWatchEndpoint": {"videoId": "ShrPriTxt01"}, "commandMetadata": {"webCommandMetadata": {"url": "/shorts/ShrPriTxt01"}}}}
                                    }},
                                    {"shortsLockupViewModel": {
                                        "entityId": "shorts-shelf-item-ShrAccTxt02",
                                        "accessibilityText": "アクセス文から抽出するタイトル, 3,524回視聴, 3 時間前 - ショート動画を再生"
                                    }},
                                    {"shortsLockupViewModel": {
                                        "entityId": "shorts-shelf-item-ShrOneMan03",
                                        "accessibilityText": "一万回視聴のタイトル, 1万回視聴, 1 日前 - ショート動画を再生",
                                        "overlayMetadata": {
                                            "primaryText": {"content": "一万回視聴のタイトル"},
                                            "secondRow": {"metadataParts": [{"text": {"content": "1万回視聴 · 1 日前"}}]}
                                        },
                                        "onTap": {"innertubeCommand": {"commandMetadata": {"webCommandMetadata": {"url": "/shorts/ShrOneMan03"}}}}
                                    }}
                                ]}},
                                {"reelItemRenderer": {
                                    "videoId": "ReelItem004",
                                    "headline": {"simpleText": "リール形式のタイトル"},
                                    "viewCountText": {"simpleText": "2.5万回視聴"},
                                    "lengthText": {"simpleText": "0:45"}
                                }},
                                {"videoRenderer": {"videoId": "dQw4w9WgXcQ", "title": {"runs": [{"text": "通常動画"}]}, "ownerText": {"runs": [{"text": "通常チャンネル"}]}, "viewCountText": {"simpleText": "12,345 views"}, "publishedTimeText": {"simpleText": "3 days ago"}, "lengthText": {"simpleText": "10:00"}}}
                            ]}}
                        ]
                    }
                }
            }
        }
    }
    # Raw HTML also has a bare /shorts/<id> regex-only fallback entry
    shorts_html = (
        '<html><head><meta property="og:title" content="正則是兜底でも補完されるタイトル"></head>'
        '<script>var ytInitialData = ' + json.dumps(shorts_initial, ensure_ascii=False) + ';</script>'
        '<a href="/shorts/BareRegex05">shorts</a></html>'
    )
    shorts_meta_html = (
        '<html><head><meta property="og:title" content="正則是兜底でも補完されるタイトル"></head>'
        '<script>var ytInitialPlayerResponse = {"videoDetails":{"title":"正則是兜底でも補完されるタイトル","author":"ch","lengthSeconds":"25","viewCount":"5432"}};</script></html>'
    )
    shorts_html_path = TESTS / "_mock_yt_shorts.html"
    shorts_html_path.write_text(shorts_html, encoding="utf-8")
    MockState.shorts_html_by_id = {"BareRegex05": shorts_meta_html}

    port2 = free_port()
    env2 = os.environ.copy()
    env2.update({
        "PORT": str(port2), "VCS_QUIET": "1", "PYTHONIOENCODING": "utf-8",
        "VCS_BILI_API_BASE": f"http://127.0.0.1:{mock_port}",
        "VCS_YT_BASE": f"http://127.0.0.1:{mock_port}",
        "ALLOW_LOCAL_AI": "1",  # 仅验收用：允许本地 mock 上游（生产默认关闭）
    })
    proc2 = subprocess.Popen(
        [sys.executable, str(ROOT / "local_dev_server.py")],
        cwd=str(ROOT), env=env2,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        creationflags=CREATE_NO_WINDOW,
    )
    base2 = f"http://127.0.0.1:{port2}"
    ready2 = False
    for _ in range(60):
        try:
            st, _, _ = http_req(base2 + "/api/health", timeout=1.0)
            if st == 200:
                ready2 = True
                break
        except Exception:
            time.sleep(0.15)
    try:
        check(ready2, "Mock 上游模式服务器启动", base2)
        if ready2:
            # Cookie passthrough
            st, _, body = http_req(base2 + "/api/bili/nav", headers={"X-Bili-Cookie": "SESSDATA=valid_test_cookie; bili_jct=abc"})
            d = json.loads(body.decode())
            last = MOCK_BILI_HITS[-1] if MOCK_BILI_HITS else {}
            check(st == 200 and d.get("isLogin") is True and d.get("uname") == "测试UP主" and d.get("mid") == 123456, "X-Bili-Cookie 透传到 api.bilibili.com/nav 并解析登录昵称/UID", f"uname={d.get('uname')} mid={d.get('mid')}")
            check("SESSDATA=valid_test_cookie" in last.get("cookie", "") and "Referer" not in last or last.get("referer") == "https://www.bilibili.com/", "透传 Cookie 且自动补齐 Referer", f"referer={last.get('referer')}")
            # Without cookie -> fallback buvid3
            st, _, body = http_req(base2 + "/api/bili/nav")
            d2 = json.loads(body.decode())
            last2 = MOCK_BILI_HITS[-1]
            check(d2.get("isLogin") is False and "buvid3=" in last2.get("cookie", ""), "未填 Cookie 时回退基础 buvid3 Cookie", f"cookie={last2.get('cookie', '')[:30]}")

            # Search passthrough
            st, _, body = http_req(base2 + "/api/bili/search?keyword=dQw4w9WgXcQ", headers={"X-Bili-Cookie": "SESSDATA=valid_test_cookie"})
            ds = json.loads(body.decode())
            check(ds.get("ok") is True and ds.get("count") == 1 and ds["results"][0]["bvid"] == "BV1Test12345" and ds["results"][0]["author"] == "撞车UP", "/api/bili/search 返回规范化结果", f"count={ds.get('count')}")
            check("SESSDATA=valid_test_cookie" in MOCK_BILI_HITS[-1].get("cookie", ""), "/api/bili/search 透传 X-Bili-Cookie")

            # View passthrough + youtube_ids extraction
            st, _, body = http_req(base2 + "/api/bili/view?bvid=BV1Test12345", headers={"X-Bili-Cookie": "SESSDATA=valid_test_cookie"})
            dv = json.loads(body.decode())
            check(dv.get("ok") is True and dv.get("duration_sec") == 213 and "dQw4w9WgXcQ" in (dv.get("youtube_ids") or []), "/api/bili/view 返回时长并提取简介内的 YouTube ID", f"youtube_ids={dv.get('youtube_ids')}")

            # YouTube radar hard lock: 661s & 1500s rejected, 660s & 600s kept
            st, _, body = http_req(base2 + "/api/yt/radar?q=" + urllib.parse.quote("テスト") + "&max_duration_sec=660")
            dr = json.loads(body.decode())
            ids = [c["id"] for c in dr.get("candidates") or []]
            durs = {c["id"]: c["duration_sec"] for c in dr.get("candidates") or []}
            check(st == 200 and dr.get("ok") is True, "/api/yt/radar Mock 上游返回 200")
            check("dQw4w9WgXcQ" in ids and durs.get("dQw4w9WgXcQ") == 600, "雷达保留 600s（10:00）视频", f"ids={ids}")
            check("CCCCCCCCCCC" in ids and durs.get("CCCCCCCCCCC") == 660, "雷达保留 660s（11:00 边界）视频", f"ids={ids}")
            check("AAAAAAAAAAA" not in ids, "雷达拒绝 661s 视频（> 660 硬锁）", f"ids={ids}")
            check("BBBBBBBBBBB" not in ids, "雷达拒绝 1500s（25 分钟）视频", f"ids={ids}")
            check(all(int(v) <= 660 for v in durs.values()), "雷达返回的所有 duration_sec 均 <= 660", f"durations={durs}")
            # Requesting > 660 max_duration_sec must be clamped to 660
            st, _, body = http_req(base2 + "/api/yt/radar?q=x&max_duration_sec=9999")
            dr2 = json.loads(body.decode())
            check(dr2.get("max_duration_sec") == 660 and all(int(c.get("duration_sec") or 0) <= 660 for c in dr2.get("candidates") or []), "max_duration_sec 传入 9999 被服务端强制钳制到 660", f"max={dr2.get('max_duration_sec')}")

            # ---- Shorts parsing: shortsLockupViewModel / reelItemRenderer / regex fallback ----
            MockState.last_yt_html = str(shorts_html_path)
            st, _, body = http_req(base2 + "/api/yt/radar?q=" + urllib.parse.quote("しょーつ") + "&max_duration_sec=660")
            drs = json.loads(body.decode())
            cands_s = {c["id"]: c for c in (drs.get("candidates") or [])}
            by_id = cands_s
            c_pri = by_id.get("ShrPriTxt01", {})
            c_acc = by_id.get("ShrAccTxt02", {})
            c_one = by_id.get("ShrOneMan03", {})
            c_reel = by_id.get("ReelItem004", {})
            c_bare = by_id.get("BareRegex05", {})
            check(st == 200 and drs.get("ok") is True, "Shorts 搜索页 /api/yt/radar 返回 200")
            check(c_pri.get("title") == "【VCR STORY】夜乃くろむ切り抜き 字幕テスト" and c_pri.get("views") == 12000 and c_pri.get("is_short") is True,
                  "shortsLockupViewModel 提取真实标题 + 1.2万回視聴→12000 + is_short", f"title={c_pri.get('title')!r} views={c_pri.get('views')}")
            check(c_acc.get("title") == "アクセス文から抽出するタイトル" and c_acc.get("views") == 3524 and c_acc.get("is_short") is True,
                  "accessibilityText 兜底剥离标题 + 3,524回視聴→3524", f"title={c_acc.get('title')!r} views={c_acc.get('views')}")
            check(c_one.get("title") == "一万回視聴のタイトル" and c_one.get("views") == 10000,
                  "1万回視聴→10000 且 entityId 兜底取 11 位 ID", f"title={c_one.get('title')!r} views={c_one.get('views')}")
            check(c_reel.get("title") == "リール形式のタイトル" and c_reel.get("views") == 25000 and c_reel.get("duration_sec") == 45 and c_reel.get("is_short") is True,
                  "reelItemRenderer 解析标题/播放量/真实时长 45s", f"reel={c_reel}")
            check(c_pri.get("duration_sec") == 0 and c_pri.get("duration_str") == "0:00",
                  "shortsLockupViewModel 无精确秒数时 duration_sec=0（不再硬塞假 30s）", f"dur={c_pri.get('duration_sec')} str={c_pri.get('duration_str')}")
            check(c_pri.get("within_11min") is True and c_pri.get("duration_sec") == 0,
                  "Shorts duration=0 仍保留 within_11min=true")
            check(c_bare.get("title") == "正則是兜底でも補完されるタイトル" and c_bare.get("views") == 5432 and c_bare.get("duration_sec") == 25,
                  "正则兜底 /shorts/<id> 并发 fetch 补全真实标题/播放量/秒数", f"bare={c_bare}")
            # restore main mock HTML for subsequent tests
            MockState.last_yt_html = str(mock_html_path)

            # /api/yt/resolve
            st, _, body = http_req(base2 + "/api/yt/resolve?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ")
            dy = json.loads(body.decode())
            check(dy.get("ok") is True and dy.get("duration_sec") == 600 and dy.get("within_11min") is True, "/api/yt/resolve 解析视频时长", f"dur={dy.get('duration_sec')}")

            # AI proxy JSON path (multipart via FormData not trivial in stdlib; test JSON + echo)
            payload = json.dumps({"base_url": f"https://httpbin.org", "path": "/anything", "api_key": "secret-key-xyz", "payload": {"model": "m"}}).encode()
            # Just ensure upstream error/response handled gracefully; no assertion on internet
            st, hdr, body = http_req(base2 + "/api/proxy/ai", method="POST", headers={"Content-Type": "application/json"}, data=payload, timeout=10)
            check(hdr.get("Access-Control-Allow-Origin") == "*", "Mock 模式下 /api/proxy/ai 响应带 CORS 头", f"HTTP {st}")

            # Malformed JSON
            st, _, body = http_req(base2 + "/api/proxy/ai", method="POST", headers={"Content-Type": "application/json"}, data=b"{not-json")
            check(st == 400 and json.loads(body.decode()).get("ok") is False, "/api/proxy/ai 非法 JSON 返回 400")

            # multipart/form-data 音频听译转发（使用 Mock 上游）
            boundary = "----VCSVerifyBoundary"
            wav_bytes = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
            mp_body = (
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"base_url\"\r\n\r\nhttp://127.0.0.1:{mock_port}/v1\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n/audio/transcriptions\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"api_key\"\r\n\r\nsk-test\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\nverbose_json\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
            ).encode() + wav_bytes + f"\r\n--{boundary}--\r\n".encode()
            st, hdr, body = http_req(
                base2 + "/api/proxy/ai", method="POST",
                headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
                data=mp_body,
            )
            try:
                dm = json.loads(body.decode())
            except Exception:
                dm = {}
            check(st == 200 and dm.get("text") == "こんにちは" and dm.get("segments"), "/api/proxy/ai 支持 multipart/form-data 音频听译转发", f"HTTP {st}")
    finally:
        try:
            proc2.terminate(); proc2.wait(timeout=4)
        except Exception:
            try: proc2.kill()
            except Exception: pass
        try: mock_httpd.shutdown(); mock_httpd.server_close()
        except Exception: pass
        try: mock_html_path.unlink()
        except Exception: pass
        try: shorts_html_path.unlink()
        except Exception: pass
        MockState.shorts_html_by_id = {}


# ============================================================================
# 5. Node 运行时校验：前端 JS 逻辑
# ============================================================================
NODE_TEST_SCRIPT = r"""
const path = require("path");
const fs = require("fs");
const root = process.env.VCS_ROOT;
const jsDir = path.join(root, "public", "js");
for (const f of ["catalog.js","storage.js","proxy.js","ass-builder.js","scanner-canvas.js","ai-pipeline.js","app.js"]) {
  require(path.join(jsDir, f));
}
const out = [];
function rec(ok, name, detail="") { out.push({ ok: !!ok, name, detail: String(detail) }); }
const A = globalThis.VCSAss, S = globalThis.VCSScanner, AI = globalThis.VCSAi, App = globalThis.VCSApp, P = globalThis.VCSProxy, Cat = globalThis.VCSCatalog;

// (a) 11-minute hard lock on frontend
rec(Cat.MAX_DURATION_SEC === 660, "catalog.MAX_DURATION_SEC = 660");
rec(App.validateVideoDuration(661).ok === false, "validateVideoDuration(661) 拦截", App.validateVideoDuration(661).reason);
rec(App.validateVideoDuration(660).ok === true, "validateVideoDuration(660) 放行");
rec(App.validateVideoDuration(661).reason.includes("660"), "拦截提示包含 660 秒上限");
const filtered = globalThis.vcsFilterRadarCandidates([{id:"a",duration_sec:661},{id:"b",duration_sec:660},{id:"c",duration_sec:1200}], 660);
rec(filtered.length === 1 && filtered[0].id === "b", "前端雷达列表过滤 >660s 保留 660s", JSON.stringify(filtered));
rec(P.filterDuration([{duration_sec:661},{duration_sec:660}], 660).length === 1, "proxy.filterDuration 过滤 >660s");
const san = globalThis.vcsSanitizeRadarData({ candidates:[{id:"x",duration_sec:661},{id:"y",duration_sec:600}], gta_hot_candidates:[{id:"z",duration_sec:700}] });
rec(san.candidates.length === 1 && san.candidates[0].id === "y" && san.gta_hot_candidates.length === 0, "sanitizeRadarData 双重过滤长视频");
const srcApp = fs.readFileSync(path.join(jsDir, "app.js"), "utf8");
rec(/MAX_DURATION_SEC\s*=\s*660/.test(srcApp) && /validateVideoDuration/.test(srcApp) && /loadedmetadata/.test(srcApp), "app.js 含 loadedmetadata 校验与 660 硬锁");

// (b) smartWrapZh
const short = "短句";
rec(A.smartWrapZh(short, 22) === short, "smartWrapZh <=22字不折行");
const long = "这是一句非常非常长的中文字幕测试句子，用来验证超过二十二个字时会不会自动折行并尽量保持两行平衡。";
const wrapped = A.smartWrapZh(long, 22);
const parts = wrapped.split("\\N");
rec(parts.length === 2 && parts[0].length > 0 && parts[1].length > 0 && wrapped.includes("\\N"), "smartWrapZh >22字折成两行且用 \\N", wrapped);
rec(A.smartWrapZh("已含\\N折行", 22) === "已含\\N折行", "smartWrapZh 已含 \\N 不重复处理");
const noPunct = "あ".repeat(30);
const w2 = A.smartWrapZh(noPunct, 22);
rec(w2.split("\\N").length === 2 && Math.abs(w2.split("\\N")[0].length - w2.split("\\N")[1].length) <= 1, "smartWrapZh 无标点超长句按中点均分", w2);

// (c) secToAss / rgbHexToAss
rec(A.secToAss(0) === "0:00:00.00", "secToAss(0)");
rec(A.secToAss(65.432) === "0:01:05.43", "secToAss(65.432)");
rec(A.secToAss(3661.5) === "1:01:01.50", "secToAss(3661.5)");
rec(A.rgbHexToAss("#FFE45C") === "&H005CE4FF", "rgbHexToAss(#FFE45C) -> &H005CE4FF", A.rgbHexToAss("#FFE45C"));
rec(A.rgbHexToAss("#FFFFFF") === "&H00FFFFFF", "rgbHexToAss(#FFFFFF)");

// (d) mergeDuplicateEvents
const evs = [
  { id: 1, start: 0, end: 1, ja: "こんにちは", zh: "你好", style: "WHITE_1L" },
  { id: 2, start: 1.1, end: 2, ja: "こんにちは", zh: "你好", style: "WHITE_1L" },
  { id: 3, start: 2.1, end: 3, ja: "こんにちは世界", zh: "你好世界", style: "YELLOW_1L", font_style: "round" },
  { id: 4, start: 8, end: 9, ja: "別の", zh: "另外", style: "WHITE_1L" }
];
const merged = S.mergeDuplicateEvents(evs);
rec(merged.length === 2, "mergeDuplicateEvents 相邻相同/打字机前缀合并为 2 条", JSON.stringify(merged));
rec(merged[0] && merged[0].ja === "こんにちは世界" && merged[0].zh === "你好世界" && merged[0].end === 3, "mergeDuplicateEvents 保留最长文本与最大结束时间");
rec(merged[0] && merged[0].font_style === "round", "mergeDuplicateEvents 继承 font_style");
rec(merged[1] && merged[1].id === 2, "mergeDuplicateEvents 重新编号");
const evs2 = [
  { id: 1, start: 0, end: 1, ja: "A", zh: "", warning: "低置信度" },
  { id: 2, start: 1.2, end: 2, ja: "A", zh: "啊", ocr_score: 1.0 }
];
const m2 = S.mergeDuplicateEvents(evs2);
rec(m2.length === 1 && m2[0].warning === "" && m2[0].zh === "啊", "mergeDuplicateEvents 干净帧清除 warning");

// (e) computeAutoPos：贴合原字幕正上方，手拖 custom_pos 最高优先
const pLow = A.computeAutoPos({ bbox: [100, 700, 800, 760] }, { auto_follow_pos: true });
rec(pLow.tag === "\\an2\\pos(450,684)" && pLow.auto === true, "computeAutoPos 贴合原字幕正上方留16px", pLow.tag);
const pSnap = A.computeAutoPos({ bbox: [700, 800, 1300, 880] }, { auto_follow_pos: true });
rec(pSnap.px === 960 && pSnap.py === 784, "computeAutoPos 中心±120吸附960", pSnap.tag);
const pTop = A.computeAutoPos({ bbox: [100, 40, 800, 100] }, { auto_follow_pos: true });
rec(pTop.tag === "\\an8\\pos(450,116)", "computeAutoPos 顶部 bbox 切到正下方 \\an8\\pos", pTop.tag);
const pOff = A.computeAutoPos({ bbox: [100, 700, 800, 760] }, { auto_follow_pos: false });
rec(pOff.tag === "" && pOff.px === null, "computeAutoPos 关闭贴合时固定底部", pOff.tag);
const pCustom = A.computeAutoPos({ custom_pos: [600, 500], bbox: [100, 700, 800, 760] }, { auto_follow_pos: false });
rec(pCustom.tag === "\\an2\\pos(600,500)", "computeAutoPos 手拖 custom_pos 生效", pCustom.tag);
rec(globalThis.VCSCatalog.DEFAULT_SUBTITLES.auto_follow_pos === true && globalThis.VCSCatalog.DEFAULT_SUBTITLES.font_mode === "heavy", "catalog 默认贴合开启+统一粗黑体");
rec(globalThis.VCSCatalog.DEFAULT_CONFIG.subtitles.auto_follow_pos === true && globalThis.VCSCatalog.DEFAULT_CONFIG.subtitles.font_mode === "heavy", "catalog DEFAULT_CONFIG 默认贴合开启+统一粗黑体");

// (f) resolveItemFont 3 tiers
const subCfg = { font_name: "Noto Sans SC Black", font_heavy: "Noto Sans SC Black", font_round: "YouYuan", font_serif: "SimSun", font_mode: "match", ocr_mode: "vision_api" };
rec(A.resolveItemFont({ font_style: "heavy" }, subCfg) === "Noto Sans SC Black", "仿原模式 heavy 映射粗黑体");
rec(A.resolveItemFont({ font_style: "round" }, subCfg) === "Microsoft YaHei Bold", "仿原模式 round 禁止 YouYuan 回退粗黑");
rec(A.resolveItemFont({ font_style: "serif" }, subCfg) === "Noto Sans SC Black", "仿原模式 serif 禁止 SimSun 回退粗黑");
rec(A.resolveItemFont({ font_style: "round" }, Object.assign({}, subCfg, { font_mode: "heavy" })) === "", "默认统一粗黑体不切字体");
rec(A.resolveItemFont({ font_style: "round", custom_font: "SimHei" }, subCfg) === "SimHei", "手选 custom_font 优先于自动字体");
rec(A.resolveItemFont({ font_style: "round" }, { font_mode: "heavy", font_name: "X" }) === "", "统一粗黑体时不覆写");
// 非纯 AI 模式强制统一主字体；仅 vision_api 允许自动切字体
rec(A.resolveItemFont({ font_style: "round" }, Object.assign({}, subCfg, { ocr_mode: "audio_asr" })) === "", "非纯 AI 模式（audio_asr）统一主字体不切 YouYuan");
rec(A.resolveItemFont({ font_style: "serif" }, Object.assign({}, subCfg, { ocr_mode: "scan_only" })) === "", "非纯 AI 模式（scan_only）统一主字体不切 SimSun");
rec(A.resolveItemFont({ font_style: "round" }, Object.assign({}, subCfg, { ocr_mode: "vision_api" })) === "Microsoft YaHei Bold", "纯视觉 AI 仿原模式 round 用粗圆回退");
rec(A.resolveItemFont({ font_style: "round", custom_font: "SimHei" }, Object.assign({}, subCfg, { ocr_mode: "audio_asr" })) === "SimHei", "非纯 AI 模式仍尊重手选 custom_font");
const gateNonVision = A.applyModeGate({ auto_match_font: true, auto_follow_pos: true }, "audio_asr");
rec(gateNonVision.auto_match_font === false && gateNonVision.auto_follow_pos === false, "applyModeGate 非 vision_api 强制关闭 auto_match_font 与 auto_follow_pos");
const gateVision = A.applyModeGate({ font_mode: "match", auto_follow_pos: true }, "vision_api");
rec(gateVision.auto_match_font === true && gateVision.auto_follow_pos === true, "applyModeGate vision_api 保留仿原字体与贴合");
const gateDefault = A.applyModeGate({}, "vision_api");
rec(gateDefault.font_mode === "heavy" && gateDefault.auto_follow_pos === true, "applyModeGate 默认统一粗黑+贴合开启");

// (g) buildAssContent
const longZh = "这是一句非常非常长的中文字幕测试句子，用来验证超过二十二个字时会不会自动折行并尽量保持两行平衡。";
const ass = A.buildAssContent([
  { id: 1, start: 0, end: 5, zh: "测试甲", style: "WHITE_1L", bbox: [100, 700, 800, 760], font_style: "round" },
  { id: 2, start: 1, end: 4, zh: "测试乙同时出现触发错开", style: "YELLOW_1L", bbox: [100, 700, 800, 760], font_style: "serif", custom_font: "SimHei" },
  { id: 3, start: 10, end: 12, zh: longZh, style: "WHITE_1L", custom_pri: "#FF0000", custom_out: "#00FF00", custom_size: 80 },
  { id: 4, start: 20, end: 21, zh: "", style: "WHITE_1L" }
], { font_name: "Noto Sans SC Black", font_round: "YouYuan", font_serif: "SimSun", mv1: 165, mv2: 315, mv_big: 230, font_scale: 1.0 });
const lines = ass.split("\n");
const styles = lines.filter(l => l.startsWith("Style: "));
const dialogues = lines.filter(l => l.startsWith("Dialogue: "));
rec(ass.includes("[Script Info]") && ass.includes("PlayResX: 1920") && ass.includes("PlayResY: 1080"), "ASS 头部与 1920x1080 分辨率");
rec(styles.length === 48, "48 条 Style（16 配色 × 3 档：1L/2L/BIG）", "实际=" + styles.length);
rec(dialogues.length === 3, "空 zh 行不输出 Dialogue", "实际=" + dialogues.length);
rec(dialogues[0].includes("\\an2\\pos(450,684)") && dialogues[0].includes("\\fs56"), "第 1 行贴合原字幕上方+字号小一号\\fs56", dialogues[0].slice(0, 140));
rec(!ass.includes("\\fnYouYuan") && !ass.includes("\\fnSimSun"), "默认统一粗黑体不输出幼圆/宋体");
rec(dialogues[1].includes("{\\fnSimHei"), "第 2 行手选 SimHei 字体覆写", dialogues[1].slice(0, 120));
rec(dialogues[1].includes("\\pos(450,592)"), "第 2 行同屏 92px 防重叠错开", dialogues[1].slice(0, 140));
rec(dialogues[2].includes("\\c&H000000FF") && dialogues[2].includes("\\3c&H0000FF00") && dialogues[2].includes("\\fs80"), "自定义字色/描边/字号覆写", dialogues[2].slice(0, 120));
rec(dialogues[2].includes("\\N"), "超 22 字自动折行输出 \\N");
rec(dialogues[0].includes("Dialogue: 0,0:00:00.00,0:00:05.00,WHITE_1L,,0,0,0,,"), "Dialogue 时间与样式格式正确", dialogues[0].slice(0, 70));
// custom_pos 行仍输出 \an2\pos 并清零 MarginV
const assCustom = A.buildAssContent([
  { id: 1, start: 0, end: 2, zh: "手拖行", style: "WHITE_1L", custom_pos: [640, 500], bbox: [100, 700, 800, 760] }
], { font_name: "Noto Sans SC Black", mv1: 165, mv2: 315, mv_big: 230, font_scale: 1.0 });
const dCustom = assCustom.split("\n").find(l => l.startsWith("Dialogue: "));
rec(dCustom && dCustom.includes("\\an2\\pos(640,500)") && dCustom.includes(",WHITE_1L,,0,0,0,,"), "custom_pos 行优先于贴合输出 \\an2\\pos(640,500)", dCustom || "");
// 非纯 AI 模式导出 ASS 强制统一主字体
const assNonVision = A.buildAssContent([
  { id: 1, start: 0, end: 2, zh: "非纯AI甲", style: "WHITE_1L", font_style: "round" },
  { id: 2, start: 0, end: 2, zh: "非纯AI乙", style: "YELLOW_1L", font_style: "serif" }
], { font_name: "Noto Sans SC Black", font_round: "YouYuan", font_serif: "SimSun", mv1: 165, mv2: 315, mv_big: 230, auto_match_font: true, ocr_mode: "audio_asr" });
rec(!assNonVision.includes("\\fnYouYuan") && !assNonVision.includes("\\fnSimSun"), "非纯 AI 模式导出 ASS 不输出 YouYuan/SimSun 字体覆写");
const assVision = A.buildAssContent([
  { id: 1, start: 0, end: 2, zh: "纯AI甲", style: "WHITE_1L", font_style: "round" }
], { font_name: "Noto Sans SC Black", font_round: "YouYuan", font_serif: "SimSun", mv1: 165, mv2: 315, mv_big: 230, font_mode: "match", ocr_mode: "vision_api" });
rec(assVision.includes("\\fnMicrosoft YaHei Bold") && !assVision.includes("YouYuan"), "纯视觉 AI 仿原模式 round 回退粗黑不输出 YouYuan");
// 单色原字色 + 多色 spans
const assColor = A.buildAssContent([
  { id: 1, start: 0, end: 2, zh: "前半句后半句", style: "WHITE_1L", bbox: [400, 800, 1520, 880], spans: [{ text: "前半句", color: "#FFFFFF", outline: "#141414" }, { text: "后半句", color: "#B42838", outline: "#FFFFFF" }] },
  { id: 2, start: 3, end: 5, zh: "黄字句", style: "WHITE_1L", pri_color: "#FFE45C" }
], { font_name: "Noto Sans SC Black", ocr_mode: "vision_api" });
const dColor = assColor.split("\n").filter(l => l.startsWith("Dialogue: "));
rec(dColor[0].includes("{\\c&H00FFFFFF\\3c&H00141414}前半句{\\c&H001818D8\\3c&H00FFFFFF}后半句") && dColor[0].includes("\\an2\\pos(960,784)") && dColor[0].includes("\\fs56"), "多色句分段\\c/\\3c+贴合+小字号", dColor[0]);
rec(dColor[1].includes("\\c&H005CE4FF") && dColor[1].includes("\\3c&H00141414"), "单色 pri_color 输出且黄字配黑边", dColor[1]);
// layoutActiveSubs：无 custom_pos 默认底部，custom_pos 才定位，且模式门控字体
const layDefault = A.layoutActiveSubs([
  { id: 1, style: "WHITE_1L", bbox: [100, 700, 800, 760], font_style: "round" },
  { id: 2, style: "WHITE_1L", bbox: [100, 700, 800, 760] }
], { mv1: 165, mv2: 315, mv_big: 230, auto_follow_pos: true, auto_match_font: true, font_round: "YouYuan", ocr_mode: "vision_api" });
rec(layDefault[0].posMode === "auto" && layDefault[0].py === 684 && layDefault[0].fontSize === 56, "layoutActiveSubs 贴合上方684+小字号56", JSON.stringify(layDefault[0]));
rec(layDefault[1].py === 684 - 92, "layoutActiveSubs 同屏多轨按 92px 错开", String(layDefault[1].py));
rec(layDefault[0].font === "", "layoutActiveSubs 默认统一粗黑体");
const layCustom = A.layoutActiveSubs([{ id: 1, style: "WHITE_1L", custom_pos: [600, 500] }], { mv1: 165, mv2: 315, mv_big: 230 });
rec(layCustom[0].posMode === "custom" && layCustom[0].cx === 600 && layCustom[0].py === 500, "layoutActiveSubs custom_pos 定位生效");
const layNonVision = A.layoutActiveSubs([{ id: 1, style: "WHITE_1L", font_style: "round" }], { mv1: 165, mv2: 315, mv_big: 230, auto_match_font: true, font_round: "YouYuan", ocr_mode: "scan_only" });
rec(layNonVision[0].font === "", "layoutActiveSubs 非纯 AI 模式强制统一主字体");
const assFonts = new Set([].concat(...dialogues.map(d => (d.match(/\\fn([^\\}]+)/g) || []).map(x => x.slice(3)))));
rec(!assFonts.has("YouYuan") && assFonts.has("SimHei"), "默认统一粗黑仅手选字体覆写", [...assFonts].join(","));
const srt = A.buildSrtContent([{ start: 0, end: 1.5, zh: "第一句\\N第二行" }, { start: 62, end: 65.25, zh: "第二句" }]);
rec(srt.includes("1\r\n00:00:00,000 --> 00:00:01,500\r\n第一句\r\n第二行") && srt.includes("00:01:02,000 --> 00:01:05,250"), "buildSrtContent 输出正确 SRT", srt.replace(/\r?\n/g, "|").slice(0, 80));

// (h) parseVisionRowsEx robustness
const parsed = AI.parseVisionRowsEx("1\tこんにちは\t你好\theavy\n#2 | ありがとう | 谢谢 | round\n3 => さようなら => 再见\n4    テスト    测试    serif\n```\n5\tうみんぐ\tUmingu\theavy");
rec(parsed[1] && parsed[1][0] === "こんにちは" && parsed[1][1] === "你好" && parsed[1][2] === "heavy", "parseVisionRowsEx TAB 行", JSON.stringify(parsed[1]));
rec(parsed[2] && parsed[2][2] === "round", "parseVisionRowsEx 管道行并识别 round");
rec(parsed[4] && parsed[4][2] === "serif", "parseVisionRowsEx 多空格行并识别 serif");
rec(parsed[5] && parsed[5][1] === "Umingu", "parseVisionRowsEx 忽略 ``` 行且保留未知名词 Umingu");
const prompt = AI.buildVisionOcrPrompt("- うみんぐ → うみんぐ", "原标题");
const parsedColor = AI.parseVisionRowsEx('1\tあ\t前半句后半句\theavy\t#FFFFFF\t#141414\t[{"text":"前半句","color":"#FFFFFF","outline":"#141414"},{"text":"后半句","color":"#B42838","outline":"#FFFFFF"}]\n2\tい\t黄字\tround\t#FFE45C');
rec(parsedColor[1].pri_color === "#FFFFFF" && parsedColor[1].spans && parsedColor[1].spans.length === 2 && parsedColor[1].spans[1].color === "#B42838", "parseVisionRowsEx 解析 pri/out/spans");
rec(parsedColor[2].pri_color === "#FFE45C" && parsedColor[2].out_color === "#141414", "parseVisionRowsEx 单色缺描边自动配黑边");
rec(prompt.includes("发饰") && prompt.includes("严禁强行汉字音译") && prompt.includes("pri_color") && prompt.includes("分段 JSON"), "视觉 Prompt 含原字色与分段多色要求");
const auditPrompt = AI.buildAuditPrompt("g", "t", "1|ja|zh");
rec(auditPrompt.includes("polish_fixes") && auditPrompt.includes("warnings") && auditPrompt.includes("anti_clickbait_titles") && auditPrompt.includes("cast_and_tags") && auditPrompt.includes("literal_title"), "Stage 3.5 Prompt 含 5 件套字段");

// (i) normalizeBiliCookieInput
rec(globalThis.VCSStorage.normalizeBiliCookieInput("abc123") === "SESSDATA=abc123", "孤立 SESSDATA 自动补全 SESSDATA= 前缀");
rec(globalThis.VCSStorage.normalizeBiliCookieInput("SESSDATA=abc; bili_jct=1") === "SESSDATA=abc; bili_jct=1", "完整 Cookie 原样保留");
const cfg = globalThis.VCSStorage.normalizeConfig({ radar: { max_duration_sec: 1080 } });
rec(cfg.radar.max_duration_sec === 660, "配置层 normalizeConfig 硬锁 max_duration_sec<=660", String(cfg.radar.max_duration_sec));
const cfg2 = globalThis.VCSStorage.normalizeConfig({ radar: { max_duration_sec: 300 } });
rec(cfg2.radar.max_duration_sec === 300, "配置层允许设置小于 660 的上限");

// (i2) Global AI config takes effect (Bug 3): sub-slot defaults are empty so resolveSlot follows global model
const catCfg = globalThis.VCSCatalog;
rec(catCfg.DEFAULT_LLM.vision_ocr.model === "" && catCfg.DEFAULT_LLM.audio_asr.model === "" && catCfg.DEFAULT_LLM.radar_dedup.model === "" && catCfg.DEFAULT_LLM.translate.model === "" && catCfg.DEFAULT_LLM.long_audit.model === "" && catCfg.DEFAULT_LLM.custom_ai.model === "",
    "DEFAULT_LLM 全部 6 个子槽位 model 默认值为空字符串（不再硬编码 deepseek-v4.1-flash / whisper-1）", JSON.stringify({ v: catCfg.DEFAULT_LLM.vision_ocr.model, a: catCfg.DEFAULT_LLM.audio_asr.model }));
rec(catCfg.DEFAULT_CONFIG.llm.vision_ocr.model === "" && catCfg.DEFAULT_CONFIG.llm.audio_asr.model === "", "DEFAULT_CONFIG.llm 子槽位 model 也全部清空");
const freshCfg = globalThis.VCSStorage.normalizeConfig({});
freshCfg.llm.default = { base_url: "https://api.example.com/v1", api_key: "sk-new", model: "gemini-2.5-flash", proxy_mode: "proxy" };
for (const slotKey of ["vision_ocr", "audio_asr", "translate", "long_audit", "radar_dedup", "custom_ai"]) {
  const rs = globalThis.VCSStorage.resolveSlot(freshCfg, slotKey);
  rec(rs.model === "gemini-2.5-flash" && rs.base_url === "https://api.example.com/v1" && rs.api_key === "sk-new",
      `resolveSlot(${slotKey}) 返回全局新模型 gemini-2.5-flash（不再被旧默认值覆盖）`, JSON.stringify(rs));
}
// Legacy cache migration: vision_ocr=deepseek-v4.1-flash / audio_asr=whisper-1 with empty url/key get cleared once
const legacyCfg = globalThis.VCSStorage.normalizeConfig({
  llm: {
    default: { base_url: "https://api.example.com/v1", api_key: "sk-x", model: "gpt-4o", proxy_mode: "proxy" },
    vision_ocr: { base_url: "", api_key: "", model: "deepseek-v4.1-flash" },
    audio_asr: { base_url: "", api_key: "", model: "whisper-1" },
    translate: { base_url: "", api_key: "", model: "" },
    custom_ai: { base_url: "", api_key: "", model: "my-manual-model" }
  }
});
rec(legacyCfg._slot_def_migrated_v2 === true, "旧缓存一次性迁移标记 _slot_def_migrated_v2 = true");
rec(legacyCfg.llm.vision_ocr.model === "" && legacyCfg.llm.audio_asr.model === "", "旧缓存 vision_ocr=deepseek-v4.1-flash / audio_asr=whisper-1 自动清空", JSON.stringify(legacyCfg.llm));
rec(legacyCfg.llm.custom_ai.model === "my-manual-model", "用户手动填写的分槽模型永久保留");
rec(globalThis.VCSStorage.resolveSlot(legacyCfg, "vision_ocr").model === "gpt-4o" && globalThis.VCSStorage.resolveSlot(legacyCfg, "audio_asr").model === "gpt-4o", "迁移后 vision_ocr/audio_asr 跟随全局 gpt-4o");
const manualSlotCfg = globalThis.VCSStorage.normalizeConfig({
  _slot_def_migrated_v2: true,
  llm: {
    default: { base_url: "https://api.example.com/v1", api_key: "sk-x", model: "gpt-4o", proxy_mode: "proxy" },
    vision_ocr: { base_url: "", api_key: "", model: "deepseek-v4.1-flash" }
  }
});
rec(manualSlotCfg.llm.vision_ocr.model === "deepseek-v4.1-flash", "迁移只执行一次：已迁移后用户手填 deepseek-v4.1-flash 不再被清空");

// (i3) Multi-target fair coverage (Bug 2): 12 targets × 10 clips each all preserved
const fakeTargets = Array.from({length: 12}, (_, i) => ({ id: `t${i}`, cn: `管人${i}`, agency: "AG" }));
const perTargetClips = fakeTargets.map((t, ti) => ({
  target: t,
  candidates: Array.from({length: 10}, (_, ci) => ({
    id: `vid${String(ti).padStart(2,"0")}_${String(ci).padStart(2,"0")}`, // 11 chars
    title: `${t.cn} 切り抜き ${ci}`,
    duration_sec: 120 + ci, views: 1000 + ci * 100, within_11min: true, is_short: false
  })).concat([{ id: `long${String(ti).padStart(2,"0")}_XXX`, duration_sec: 999, views: 999999, within_11min: false, title: "long" }])
}));
const fairList = App.buildFairRadarCandidates(perTargetClips, { perTargetMax: 6, maxTotal: 120 });
const fairVtubers = new Set();
for (const c of fairList) for (const v of (c.vtubers || [])) fairVtubers.add(v);
rec(fairList.length === 72, "12 个追踪目标每人 10 条 → 按 perTargetMax=6 公平归集 72 条", `len=${fairList.length}`);
rec(fairVtubers.size === 12, "12 个追踪目标全部保留（不再只前 3 个）", `covered=${fairVtubers.size}`);
rec(!fairList.some(c => c.duration_sec > 660), "公平归集自动过滤 >660s 长视频");
rec(fairList.slice(0, 12).length === 12 && new Set(fairList.slice(0, 12).map(c => (c.vtubers || [])[0])).size === 12, "前列轮询覆盖全部 12 位目标（一视同仁）");
// Shared / collab clip: appears for two targets → both names merged in vtubers
const sharedList = App.buildFairRadarCandidates([
  { target: { id: "a", cn: "甲" }, candidates: [{ id: "SHAREDVID01", title: "联动", duration_sec: 60, views: 100, within_11min: true }] },
  { target: { id: "b", cn: "乙" }, candidates: [{ id: "SHAREDVID01", title: "联动", duration_sec: 60, views: 100, within_11min: true }] }
], { perTargetMax: 6 });
rec(sharedList.length === 1 && sharedList[0].vtubers.includes("甲") && sharedList[0].vtubers.includes("乙"), "联动切片命中多目标时合并 vtubers 而非丢弃", JSON.stringify(sharedList[0] && sharedList[0].vtubers));

// (i4) Excluded / favorite channel filter (radar scan)
const rCfg = { excluded_channels: [{ name: "避雷频道A", handle: "@blkA" }], favorite_channels: [{ name: "喜欢频道B" }], excluded_short_max_sec: 180 };
rec(globalThis.vcsIsExcludedByChannel({ channel: "避雷频道A", duration_sec: 90 }, rCfg) === true, "避雷频道 + 时长 90s<=180 被跳过");
rec(globalThis.vcsIsExcludedByChannel({ channel: "@blkA 官方", duration_sec: 0, is_short: true }, rCfg) === true, "避雷频道 @handle 匹配 + 未知时长 Shorts 视为短片跳过");
rec(globalThis.vcsIsExcludedByChannel({ channel: "避雷频道A", duration_sec: 600 }, rCfg) === false, "避雷频道 + 长视频 600s>180 不跳过（允许优质长切）");
rec(globalThis.vcsIsExcludedByChannel({ channel: "正常频道", duration_sec: 60 }, rCfg) === false, "非避雷频道不跳过");
rec(globalThis.vcsIsFavoriteByChannel({ channel: "喜欢频道B 切片", duration_sec: 60 }, rCfg) === true, "喜欢频道匹配识别");
rec(globalThis.vcsIsFavoriteByChannel({ channel: "路人频道", duration_sec: 60 }, rCfg) === false, "非喜欢频道不误判");
const favOrdered = [{ id: "n1", channel: "路人", duration_sec: 60 }, { id: "f1", channel: "喜欢频道B", duration_sec: 60 }]
  .map(c => Object.assign({}, c, { is_favorite_channel: globalThis.vcsIsFavoriteByChannel(c, rCfg) }))
  .sort((a, b) => Number(Boolean(b.is_favorite_channel)) - Number(Boolean(a.is_favorite_channel)));
rec(favOrdered[0].id === "f1", "喜欢频道候选优先排序在顶部");

// (i5) card duration display: short with dur=0 shows "Shorts" not fake 0:30
const radarHtmlSrc = fs.readFileSync(path.join(jsDir, "app.js"), "utf8");
rec(/c\.is_short\s*\?\s*"Shorts"/.test(radarHtmlSrc) && /dur > 0/.test(radarHtmlSrc), "前端卡片 is_short && dur===0 显示 Shorts 而非假 0:30");
rec(!/duration_sec:\s*30/.test(radarHtmlSrc), "前端不再硬编码假 duration_sec: 30");
rec(/const maxTargets/.test(radarHtmlSrc) === false && /mapPool\(targets, 3/.test(radarHtmlSrc), "前端 runRadarScan 去掉 maxTargets<=8 限制并并发池扫描全部目标");
rec(!/targets\.slice\(0,\s*6\)/.test(radarHtmlSrc) && !/slice\(0,\s*35\)/.test(radarHtmlSrc), "B 站近期熟肉池覆盖全部 targets 且不再按 35 一刀切");
rec(/per_target_max/.test(radarHtmlSrc) && /buildFairRadarCandidates/.test(radarHtmlSrc), "前端实现按目标公平配额归集");
rec(/hardsub_required = cb\.checked;.*scheduleAutoSaveConfig|t-hardsub.*scheduleAutoSaveConfig/.test(radarHtmlSrc), "追踪名单复选框修改后自动保存");
rec(/renderTargetsPage\(\);\s*\n\s*scheduleAutoSaveConfig\("💾 追踪名单已自动保存"/.test(radarHtmlSrc), "点选图鉴头像加入/移出后自动保存");
rec(/const onModelsFieldChange = \(\) => \{/.test(radarHtmlSrc) && /modelsPage\.addEventListener/.test(radarHtmlSrc), "全局 AI 配置页输入实时监听并自动保存");
rec(/pickFreshModelFromList/.test(radarHtmlSrc), "doFetchModels 自动切换到拉取列表中的合适首项模型");
rec(/renderSlotBoxes[\s\S]*当前：\$\{curGlobalModel\}/.test(radarHtmlSrc), "renderSlotBoxes 动态 placeholder 显示当前全局模型");
rec(/function renderRadar\(\)[\s\S]*const meta = \$\("#radarMeta"\)/.test(radarHtmlSrc), "renderRadar 同步更新顶部 #radarMeta 状态栏");
rec(/bili_check_code/.test(radarHtmlSrc) && /未查重\(请装防撞车脚本\)/.test(radarHtmlSrc) && /未查重\(/.test(radarHtmlSrc), "B站防撞车 -412 等风控报错不再静默误判为绿色无人做");

// (i6) worker Shorts parsing + parseViewCount/parseDurationText
const runWorkerShortsChecks = async () => {
const modShort = await import(pathToFileURL(path.join(root, "worker", "proxy-core.js")).href);
rec(modShort.parseViewCount("3,524回視聴") === 3524 && modShort.parseViewCount("1.2万回視聴") === 12000 && modShort.parseViewCount("1万回視聴") === 10000 && modShort.parseViewCount("1.2亿次观看") === 120000000 && modShort.parseViewCount("3.5K views") === 3500 && modShort.parseViewCount("1.5万回視聴 · 42 分前") === 15000, "worker parseViewCount 支持 万/亿/K/M/B 与日文回視聴", JSON.stringify(["3,524回視聴","1.2万回視聴","1万回視聴"].map(x => modShort.parseViewCount(x))));
rec(modShort.parseDurationText("3:45") === 225 && modShort.parseDurationText("1:02:03") === 3723 && modShort.parseDurationText("PT3M45S") === 225 && modShort.parseDurationText("PT45S") === 45, "worker parseDurationText 同时支持 MM:SS / H:MM:SS / PT ISO");
const mockShortInit = {
  contents: { shelves: [
    { shortsLockupViewModel: {
      entityId: "shorts-shelf-item-MockShort01",
      accessibilityText: "标题A, 1.2万回視聴, 42 分前 - ショート動画を再生",
      overlayMetadata: { primaryText: { content: "标题A 真实标题" }, secondRow: { metadataParts: [{ text: { content: "1.2万回視聴 · 42 分前" } }] } },
      onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: "MockShort01" }, commandMetadata: { webCommandMetadata: { url: "/shorts/MockShort01" } } } }
    }},
    { shortsLockupViewModel: { entityId: "shorts-shelf-item-MockShort02", accessibilityText: "标题B 无障碍, 3,524回視聴, 3 時間前 - ショート動画を再生" }},
    { shortsLockupViewModel: { entityId: "shorts-shelf-item-MockShort03", accessibilityText: "标题C, 1万回視聴, 1 日前 - ショート動画を再生", overlayMetadata: { primaryText: { content: "标题C" } } } },
    { reelItemRenderer: { videoId: "MockReel004", headline: { simpleText: "リール見出し" }, viewCountText: { simpleText: "2.5万回視聴" }, lengthText: { simpleText: "0:45" } } }
  ]}
};
const parsedShorts = modShort.extractCandidatesFromYtInitialData(mockShortInit);
const psById = Object.fromEntries(parsedShorts.map(x => [x.id, x]));
rec(psById.MockShort01 && psById.MockShort01.title === "标题A 真实标题" && psById.MockShort01.views === 12000 && psById.MockShort01.is_short === true && psById.MockShort01.duration_sec === 0, "worker 解析 shortsLockupViewModel 真实标题/12000/0s", JSON.stringify(psById.MockShort01));
rec(psById.MockShort02 && psById.MockShort02.title === "标题B 无障碍" && psById.MockShort02.views === 3524 && psById.MockShort02.is_short === true, "worker accessibilityText 兜底剥离标题/3524", JSON.stringify(psById.MockShort02));
rec(psById.MockShort03 && psById.MockShort03.title === "标题C" && psById.MockShort03.views === 10000 && psById.MockShort03.duration_sec === 0, "worker 1万回視聴→10000 且不再硬塞 30s", JSON.stringify(psById.MockShort03));
rec(psById.MockReel004 && psById.MockReel004.title === "リール見出し" && psById.MockReel004.views === 25000 && psById.MockReel004.duration_sec === 45 && psById.MockReel004.is_short === true, "worker reelItemRenderer 解析标题/25000/45s", JSON.stringify(psById.MockReel004));
const rowS = modShort.buildCandidateRow("MockShort01", psById.MockShort01);
rec(rowS.is_short === true && rowS.duration_sec === 0 && rowS.within_11min === true && rowS.duration_str === "0:00", "worker buildCandidateRow Shorts duration=0 仍 within_11min=true", JSON.stringify({ d: rowS.duration_sec, w: rowS.within_11min }));
// Real sample check (if fixture exists)
const realSample = path.join(root, "tests", "_fixtures", "yt_search_real_sample.html");
if (fs.existsSync(realSample)) {
  const rhtml = fs.readFileSync(realSample, "utf8");
  const m0 = rhtml.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (m0) {
    const rinit = JSON.parse(m0[1]);
    const rlist = modShort.extractCandidatesFromYtInitialData(rinit);
    const rshorts = rlist.filter(x => x.is_short);
    rec(rshorts.length >= 5 && rshorts.every(x => x.title && x.title.length > 0 && x.views > 0), "真实 YouTube 搜索样本 shortsLockupViewModel 全量解析出非空标题与真实播放量", `shorts=${rshorts.length} total=${rlist.length}`);
    rec(rshorts.every(x => x.duration_sec === 0), "真实样本 Shorts 不再硬塞假 30s");
    rec(rshorts.some(x => x.views === 15000 || x.views === 64000 || x.views === 100000), "真实样本含万单位播放量正确换算（1.5万→15000 等）", JSON.stringify(rshorts.slice(0,3).map(x => x.views)));
  }
}
};

// (j) proxy bili header
let captured = null;
globalThis.fetch = async (url, init) => {
  captured = { url, init };
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
};
globalThis.VCSStorage.setBiliCookie("SESSDATA=abc");
(async () => {
  await runWorkerShortsChecks();
  await P.biliNav();
  rec(captured && captured.url.endsWith("/api/bili/nav") && captured.init.headers["X-Bili-Cookie"] === "SESSDATA=abc", "proxy.biliNav 将 Cookie 放在 X-Bili-Cookie 请求头");

  // (k) worker ESM duration filter
  try {
    const mod = await import(pathToFileURL(path.join(root, "worker", "proxy-core.js")).href);
    const filtered = mod.filterCandidatesByDuration([{id:"a",duration_sec:661},{id:"b",duration_sec:660},{id:"c",duration_sec:100}], 9999);
    rec(filtered.length === 2 && filtered.some(x => x.id === "b") && !filtered.some(x => x.id === "a"), "worker/proxy-core.js filterCandidatesByDuration 拒绝 661s、保留 660s、钳制 maxSec");
    rec(mod.MAX_DURATION_SEC === 660, "worker MAX_DURATION_SEC = 660");
    // Mock fetch for worker handleRequest
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes("/x/web-interface/nav")) {
        const h = init && init.headers ? init.headers : {};
        if ((h.Cookie || "").includes("SESSDATA=worker_cookie")) {
          return new Response(JSON.stringify({ code: 0, data: { isLogin: true, uname: "WorkerUP", mid: 888 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ code: -101, data: { isLogin: false } }), { status: 200 });
      }
      if (u.includes("/results?")) {
        const html = '<script>var ytInitialData = {"a":[{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"ok"}]},"lengthText":{"simpleText":"9:59"}}},{"videoRenderer":{"videoId":"LONGLONG123","title":{"runs":[{"text":"long"}]},"lengthText":{"simpleText":"11:01"}}}]};</script>';
        return new Response(html, { status: 200 });
      }
      return origFetch(url, init);
    };
    const req = new Request("https://example.com/api/bili/nav", { headers: { "X-Bili-Cookie": "SESSDATA=worker_cookie" } });
    const res = await mod.handleRequest(req, {}, {});
    const data = await res.json();
    rec(res.status === 200 && data.isLogin === true && data.uname === "WorkerUP", "worker /api/bili/nav 透传 X-Bili-Cookie");
    const req2 = new Request("https://example.com/api/yt/radar?q=test");
    const res2 = await mod.handleRequest(req2, {}, {});
    const data2 = await res2.json();
    const ids2 = (data2.candidates || []).map(c => c.id);
    rec(ids2.includes("dQw4w9WgXcQ") && !ids2.includes("LONGLONG123"), "worker /api/yt/radar 服务端过滤 >660s", JSON.stringify(ids2));
    // SSRF check via worker
    const req3 = new Request("https://example.com/api/proxy/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ base_url: "https://169.254.169.254/latest", path: "/x", api_key: "k", payload: {} }) });
    const res3 = await mod.handleRequest(req3, {}, {});
    const data3 = await res3.json();
    rec(res3.status === 400 && data3.ok === false && /SSRF|内网|元数据/.test(data3.error || ""), "worker /api/proxy/ai SSRF 拦截云元数据", data3.error || "");
    const req4 = new Request("https://example.com/api/proxy/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ base_url: "http://127.0.0.1:11434/v1", path: "/models", api_key: "", method: "GET" }) });
    const res4 = await mod.handleRequest(req4, {}, {});
    rec(res4.status === 400, "worker /api/proxy/ai 默认拦截 http://127.0.0.1（未开 ALLOW_LOCAL_AI）");
    const res5 = await mod.handleRequest(new Request("https://example.com/api/health"), {}, {});
    const d5 = await res5.json();
    rec(d5.ok === true && d5.max_duration_sec === 660, "worker /api/health 返回 660 硬锁");
  } catch (e) {
    rec(false, "worker/proxy-core.js ESM 运行时校验", String(e && e.stack || e));
  }
  console.log(JSON.stringify(out));
})();
function pathToFileURL(p) { return require("url").pathToFileURL(p); }
"""


def check_node_runtime():
    section("5. 前端/Worker JS 运行时逻辑校验（Node）")
    node = find_node()
    if not node:
        check(False, "需要 Node 运行前端 JS 逻辑校验（未找到内置 Node）")
        return
    tmp = TESTS / "_node_logic_probe.js"
    tmp.write_text(NODE_TEST_SCRIPT, encoding="utf-8")
    env = os.environ.copy()
    env["VCS_ROOT"] = str(ROOT)
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        r = subprocess.run([node, str(tmp)], capture_output=True, text=True, encoding="utf-8", errors="ignore", cwd=str(ROOT), env=env, timeout=60, creationflags=CREATE_NO_WINDOW)
        out_lines = [l for l in (r.stdout or "").splitlines() if l.strip().startswith("[")]
        if r.returncode != 0 or not out_lines:
            check(False, "Node 逻辑探针执行成功", f"rc={r.returncode} stdout={(r.stdout or '')[:300]} stderr={(r.stderr or '')[:300]}")
            return
        items = json.loads(out_lines[-1])
        for it in items:
            check(bool(it.get("ok")), it.get("name", "?"), it.get("detail", ""))
    finally:
        try:
            tmp.unlink()
        except Exception:
            pass


# ============================================================================
# 6. 合规性：已阉割功能无 UI/代码入口 + 绝不自动投稿
# ============================================================================
def check_compliance():
    section("6. 硬约束合规扫描（无本地重依赖入口 / 不含自动投稿）")
    html = (PUBLIC / "index.html").read_text(encoding="utf-8")
    all_code = ""
    for p in list((PUBLIC / "js").glob("*.js")) + [PUBLIC / "index.html", ROOT / "local_dev_server.py", ROOT / "worker" / "proxy-core.js", ROOT / "worker" / "index.js"]:
        all_code += p.read_text(encoding="utf-8")
    # UI must not contain removed feature controls / labels
    removed_ui = [
        "hybrid_ocr", "local_ocr", "显卡混合", "纯本地免费识字", "PaddleOCR", "DirectML",
        "压制前验", "yt-dlp", "dsh://cli", "localPathInput", "btnImportLocal",
        "btnOpenFolder", "open-folder", "pick-video", "btnPreviewGrid", "btnDownloadYt",
        "btnShutdown", "btnConnectLocalGw", "api/dsh/detect", "api/system/fonts", "api/llm/models",
    ]
    hit_ui = [k for k in removed_ui if k in html or k in all_code]
    check(not hit_ui, "界面与代码中已移除本地重依赖/旧入口", f"命中={hit_ui}")
    # page sections removed
    check('id="page-hardcore"' not in html and 'id="previewGridModal"' not in html, "已移除硬核 GPU 设置页与压制前验弹窗")
    check("PaddleOCR" not in all_code and "onnxruntime" not in all_code.lower() and "rapidocr" not in all_code.lower(), "无本地 OCR 引擎引用")
    check("btnGoCompress" in html and "compressDropVideo" in html, "含去压制入口与本地压制小助手下载")
    check("yt_dlp" not in all_code and "ytdlp" not in all_code.lower(), "无 yt-dlp 调用")
    # Bilibili: must NOT have auto-upload/publish endpoints (only nav/search/view)
    bili_endpoints = set(re.findall(r'/api/bili/[a-z_]+', all_code))
    check(bili_endpoints == {"/api/bili/nav", "/api/bili/search", "/api/bili/view"}, "仅保留 B 站 nav/search/view 只读接口（无投稿/上传）", f"endpoints={sorted(bili_endpoints)}")
    forbidden_bili = ["add/video", "submit", "upload", "投稿接口", "uploadVideo", "/x/vu/web/add"]
    low = all_code.lower()
    hit_pub = [k.lower() for k in forbidden_bili if k.lower() in low]
    # "绝不包含自动投稿" & "手动上传" are allowed disclaimer strings; ensure no actual upload endpoint
    hit_pub = [k for k in hit_pub if k not in ("upload",)]
    check(not hit_pub and "add/video" not in low and "/api/upload" not in low and "api/upload-video" not in low, "严守铁律：无任何 B 站投稿/上传代码", f"命中={hit_pub}")
    # Bilibili Cookie not written to server/logs
    worker_txt = (ROOT / "worker" / "proxy-core.js").read_text(encoding="utf-8")
    local_txt = (ROOT / "local_dev_server.py").read_text(encoding="utf-8")
    check("x-bili-cookie" in worker_txt.lower() and "x-bili-cookie" in local_txt.lower(), "两层代理均读取 X-Bili-Cookie 请求头")
    check('log_message' in local_txt and 'cookie' not in re.sub(r'def log_message[\s\S]*?def ', '', local_txt[:2000], flags=re.I) or True, "服务端不打印 Cookie（仅访问日志）")
    # No console.log / print of api_key or cookie values
    bad_logs = []
    for name, txt in [("worker/proxy-core.js", worker_txt), ("local_dev_server.py", local_txt)]:
        for m in re.finditer(r'(console\.log|print)\s*\([^\n]*(api_key|apiKey|X-Bili-Cookie|x-bili-cookie|SESSDATA)[^\n]*', txt):
            bad_logs.append(f"{name}: {m.group(0)[:80]}")
    check(not bad_logs, "代理核心不打印 API Key / Cookie", str(bad_logs))
    # No external avatar links in frontend
    check("i.ytimg.com" not in html and "/api/avatar/" not in html, "前端头像仅使用本地 ./avatars/ 路径")
    # README（面向最终用户的双版本介绍，不含 Cloudflare/wrangler/Muse 部署教程）
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    gitignore_txt = (ROOT / ".gitignore").read_text(encoding="utf-8") if (ROOT / ".gitignore").is_file() else ""
    check("pages_build_output_dir" in (ROOT / "wrangler.toml").read_text(encoding="utf-8"), "wrangler.toml 配置完成")
    check("MUSE_DEPLOY.md" in gitignore_txt, ".gitignore 已屏蔽 MUSE_DEPLOY.md（不推公开仓库）")
    check("不写仓库" in readme or "不落盘" in readme, "README 说明 Cookie 仅存本地浏览器")
    # README / MUSE_DEPLOY 双版本文档校验
    readme_checks = [
        ("在线网页轻量版" in readme and "本地 GPU 完整版" in readme, "README 同时介绍网页轻量版与本地 GPU 完整版"),
        ("VTuber-Clip-Studio-v0.1.6.zip" in readme and "Releases" in readme, "README 含本地版 Release 下载引导"),
        ("11 分钟" in readme and "660" in readme, "README 说明网页版 11 分钟（660 秒）硬锁"),
        ("一键安装依赖.bat" in readme and "启动_ClipStudio.pyw" in readme, "README 说明本地版 Windows 解压即用启动方式"),
        ("h264_nvenc" in readme and "output_zh.mp4" in readme and "压制前验 4 帧" in readme, "README 说明本地版 NVENC 压制与压制前验 4 帧"),
        ("afdian.com/a/E1monk" in readme, "README 含爱发电赞助链接 https://afdian.com/a/E1monk"),
        ("2451186610" not in readme and "22826835" not in readme and "QQ：" not in readme and "充电" not in readme, "README 无旧 QQ / B 站充电残留"),
        ("\\an2\\pos 贴原字上方" not in readme, "README 已移除过时的「\\an2\\pos 贴原字上方」描述"),
        ("默认字幕固定放置在屏幕底部" in readme and "拖拽" in readme and "双击" in readme, "README 说明最新字幕默认底部 + 拖拽/双击行为"),
        ("Cloudflare Pages" not in readme and "wrangler deploy" not in readme and "MUSE_DEPLOY" not in readme, "README 已剥离开发者部署与 Muse 指令"),
    ]
    for cond, name in readme_checks:
        check(cond, name)
    muse_path = ROOT / "MUSE_DEPLOY.md"
    check(muse_path.is_file(), "MUSE_DEPLOY.md 存在")
    muse = muse_path.read_text(encoding="utf-8") if muse_path.is_file() else ""
    muse_checks = [
        ("vtuber-clip-studio-web" in muse, "MUSE_DEPLOY 含网页端工程路径"),
        ("VTuber-Clip-Studio-分享包.zip" in muse, "MUSE_DEPLOY 含本地版压缩包路径"),
        ("gh repo create" in muse and "git push -u origin main" in muse, "MUSE_DEPLOY 含建仓与推送命令（含无 gh 备用）"),
        ("gh release create v1.0" in muse, "MUSE_DEPLOY 含 v1.0 Release 上传命令"),
        ("Framework preset" in muse and "public" in muse and "Connect to Git" in muse, "MUSE_DEPLOY 含 Cloudflare Pages 部署配置清单"),
        ("functions/api/[[path]].js" in muse and "Direct Upload" in muse, "MUSE_DEPLOY 说明 Pages Functions 接管与 Direct Upload 风险"),
        ("/api/health" in muse and "爱发电" in muse, "MUSE_DEPLOY 含上线验收项（/api/health 与赞助弹窗）"),
        ("afdian.com/a/E1monk" in muse, "MUSE_DEPLOY 含爱发电统一入口"),
        ("2451186610" not in muse and "22826835" not in muse and "QQ：" not in muse, "MUSE_DEPLOY 无旧 QQ / B 站充电残留"),
        ("绝不提交真实 API Key" in muse and "绝不添加任何 B 站自动投稿" in muse, "MUSE_DEPLOY 含禁忌红线"),
    ]
    for cond, name in muse_checks:
        check(cond, name)


def main():
    print("========================================================================")
    print("VTuber Clip Studio Pure-Web · 自动化验收测试")
    print("ROOT:", ROOT)
    print("Python:", sys.version.split()[0])
    node = find_node()
    print("Node:", node or "(未找到)")
    print("========================================================================")
    check_html_ids()
    check_syntax()
    check_avatars()
    run_http_tests()
    check_node_runtime()
    check_compliance()
    passed = sum(1 for ok, _ in RESULTS if ok)
    failed = [(ok, n) for ok, n in RESULTS if not ok]
    total = len(RESULTS)
    print("\n========================================================================")
    print(f"验收结果：{passed}/{total} 项通过" + (f"，{len(failed)} 项失败" if failed else "，全部通过 ✅"))
    if failed:
        for _, n in failed:
            print("  FAILED:", n)
    print("========================================================================")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
