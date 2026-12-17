#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VTuber Clip Studio · 本地下载助手

用法：
  1. 先装 yt-dlp：  pip install -U yt-dlp
  2. 双击运行本脚本（或 python download-helper.py），保持窗口开着
  3. 回到网页版，点候选卡片上的「⬇️ yt-dlp下载」，视频会下到
     下载目录/VTuberClipStudio 文件夹

安全边界：
  - 只监听 127.0.0.1，只接受 vtuber-clip-studio.pages.dev 与本机页面来源
  - 只接受 YouTube 链接，不执行任意命令
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 8766
ALLOWED_ORIGINS = {
    "https://vtuber-clip-studio.pages.dev",
    "http://127.0.0.1:8765",
    "http://localhost:8765",
}
YT_URL_RE = re.compile(
    r"^https?://(www\.|m\.)?(youtube\.com/(watch\?|shorts/|live/)|youtu\.be/)",
    re.I,
)
DOWNLOAD_DIR = Path.home() / "Downloads" / "VTuberClipStudio"
JOBS = {}


def ytdlp_cmd():
    if shutil.which("yt-dlp"):
        return ["yt-dlp"]
    return [sys.executable, "-m", "yt_dlp"]


def run_download(job_id, url, title):
    job = JOBS[job_id]
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    safe_title = re.sub(r'[\\/:*?"<>|]', "_", str(title or "video"))[:80].strip() or "video"
    out = str(DOWNLOAD_DIR / f"{safe_title} [%(id)s].%(ext)s")
    cmd = ytdlp_cmd() + [
        "--newline", "--no-playlist",
        "-f", "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
        "--merge-output-format", "mp4",
        "-o", out,
        url,
    ]
    job.update(status="running", message="yt-dlp 下载中...")
    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="ignore",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0,
        )
        last_file = ""
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            m = re.search(r"\[download\]\s+([\d.]+)%", line)
            if m:
                job["progress"] = float(m.group(1))
                job["message"] = f"下载中 {m.group(1)}%"
            if "Destination:" in line:
                last_file = line.split("Destination:", 1)[1].strip()
            if "Merging formats into" in line:
                last_file = line.split("Merging formats into", 1)[1].strip().strip('"')
                job["message"] = "合并音视频中..."
            job["log"] = line[-200:]
        proc.wait()
        if proc.returncode == 0:
            job.update(status="done", progress=100.0, message="下载完成", file=last_file)
        else:
            job.update(status="error", message=f"yt-dlp 退出码 {proc.returncode}：{job.get('log', '')}")
    except FileNotFoundError:
        job.update(status="error", message="未找到 yt-dlp，请先运行 pip install -U yt-dlp")
    except Exception as e:
        job.update(status="error", message=str(e))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _cors(self):
        origin = self.headers.get("Origin") or ""
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _origin_ok(self):
        origin = self.headers.get("Origin") or ""
        return not origin or origin in ALLOWED_ORIGINS

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path == "/ping":
            return self._send_json(200, {"ok": True, "helper": "vcs-download", "version": "1.0.0",
                                         "download_dir": str(DOWNLOAD_DIR)})
        if self.path.startswith("/status"):
            from urllib.parse import urlparse, parse_qs
            job_id = (parse_qs(urlparse(self.path).query).get("id") or [""])[0]
            job = JOBS.get(job_id)
            if not job:
                return self._send_json(404, {"ok": False, "message": "任务不存在"})
            return self._send_json(200, {"ok": True, **job})
        return self._send_json(404, {"ok": False, "message": "not found"})

    def do_POST(self):
        if self.path != "/download":
            return self._send_json(404, {"ok": False, "message": "not found"})
        if not self._origin_ok():
            return self._send_json(403, {"ok": False, "message": "来源不允许"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except Exception:
            return self._send_json(400, {"ok": False, "message": "请求格式错误"})
        url = str(data.get("url") or "").strip()
        if not YT_URL_RE.match(url):
            return self._send_json(400, {"ok": False, "message": "只接受 YouTube 链接"})
        job_id = uuid.uuid4().hex[:12]
        JOBS[job_id] = {"status": "queued", "progress": 0.0, "message": "排队中",
                        "url": url, "created_at": time.time()}
        threading.Thread(target=run_download, args=(job_id, url, data.get("title")),
                         daemon=True).start()
        return self._send_json(200, {"ok": True, "job_id": job_id})


if __name__ == "__main__":
    print("=" * 56)
    print("VTuber Clip Studio · 本地下载助手 v1.0.0")
    print(f"监听 http://127.0.0.1:{PORT} ，下载目录：{DOWNLOAD_DIR}")
    print("保持本窗口开着，回网页版点「⬇️ yt-dlp下载」即可。Ctrl+C 退出。")
    print("=" * 56)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
