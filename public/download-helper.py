#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VTuber Clip Studio · 下载压制助手 v2.0.0

双击运行本脚本（或命令行运行 python download-helper.py），保持窗口开着。
回到网页版点「✂️ 一键开烤」即可自动下载视频并直接导入熟肉工作台。
支持在网页设置区或下载弹窗中自由修改「自动下载保存目录」。
"""
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

PORT = 8766
VERSION = "2.0.0"
CONFIG_PATH = Path.home() / ".vtuber_clip_studio_helper.json"
DEFAULT_DOWNLOAD_DIR = Path.home() / "Downloads" / "VTuberClipStudio"

ALLOWED_ORIGIN_RE = re.compile(
    r"^(https://([a-z0-9-]+\.)?vtuber-clip-studio\.pages\.dev|http://(127\.0\.0\.1|localhost)(:\d+)?)$",
    re.I,
)
YT_URL_RE = re.compile(
    r"^https?://(www\.|m\.)?(youtube\.com/(watch\?|shorts/|live/)|youtu\.be/)",
    re.I,
)
YT_ID_RE = re.compile(r"(?:v=|/shorts/|/live/|youtu\.be/)([A-Za-z0-9_-]{11})")
INVALID_PATH_CHARS_RE = re.compile(r'[\x00-\x1f<>"|?*]')

JOBS = {}
COMPRESS_JOBS = {}
COMPRESS_WORKDIR = Path(tempfile.mkdtemp(prefix="vcs-compress-"))
CONFIG_LOCK = threading.Lock()


def _load_saved_dir() -> Path:
    try:
        if CONFIG_PATH.is_file():
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            raw = str(data.get("download_dir") or "").strip()
            if raw:
                return Path(os.path.expandvars(os.path.expanduser(raw))).resolve()
    except Exception:
        pass
    return DEFAULT_DOWNLOAD_DIR.resolve()


def _save_dir_to_disk(target: Path) -> None:
    try:
        CONFIG_PATH.write_text(
            json.dumps({"download_dir": str(target)}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass


CURRENT_DOWNLOAD_DIR = _load_saved_dir()


def get_download_dir() -> Path:
    with CONFIG_LOCK:
        return CURRENT_DOWNLOAD_DIR


def validate_and_prepare_dir(raw_dir: str) -> tuple[bool, Path | None, str]:
    raw = str(raw_dir or "").strip()
    if not raw:
        target = DEFAULT_DOWNLOAD_DIR.resolve()
    else:
        # On Windows, allow drive letter colon (e.g. D:\Videos) while rejecting illegal chars elsewhere
        check_str = raw[2:] if (len(raw) >= 2 and raw[1] == ":" and raw[0].isalpha()) else raw
        if INVALID_PATH_CHARS_RE.search(check_str):
            return False, None, "目录路径包含非法字符，请重新填写"
        try:
            expanded = os.path.expandvars(os.path.expanduser(raw))
            target = Path(expanded).resolve()
        except Exception as e:
            return False, None, f"目录路径无效：{e}"

    try:
        target.mkdir(parents=True, exist_ok=True)
        if not target.is_dir():
            return False, None, "该路径不是有效的文件夹"
        probe = target / f".vcs_write_test_{uuid.uuid4().hex[:8]}"
        probe.write_bytes(b"ok")
        probe.unlink(missing_ok=True)
    except PermissionError:
        return False, None, "没有该目录的写入权限，请换一个文件夹"
    except OSError as e:
        return False, None, f"无法创建或写入该目录：{e}"

    return True, target, ""


def set_download_dir(raw_dir: str) -> tuple[bool, Path | None, str]:
    global CURRENT_DOWNLOAD_DIR
    ok, target, err = validate_and_prepare_dir(raw_dir)
    if not ok or target is None:
        return False, None, err
    with CONFIG_LOCK:
        CURRENT_DOWNLOAD_DIR = target
        _save_dir_to_disk(target)
    return True, target, ""


def ytdlp_cmd():
    if getattr(sys, "frozen", False):
        # Packaged .exe: yt-dlp is bundled inside, re-invoke self in yt-dlp mode.
        return [sys.executable, "--run-yt-dlp"]
    if shutil.which("yt-dlp"):
        return ["yt-dlp"]
    return [sys.executable, "-m", "yt_dlp"]


def _extract_yt_id(url: str) -> str:
    m = YT_ID_RE.search(str(url or ""))
    return m.group(1) if m else ""


def _resolve_downloaded_file(target_dir: Path, candidates: list[str], yt_id: str, started_at: float) -> Path | None:
    for p in reversed(candidates):
        if not p:
            continue
        fp = Path(p.strip().strip('"'))
        if fp.is_file() and fp.stat().st_size > 0:
            return fp
    # Fallback: scan target_dir for matching [yt_id] or most recently modified video file
    video_exts = {".mp4", ".mkv", ".webm", ".mov", ".m4v"}
    matched = []
    recent = []
    try:
        for entry in target_dir.iterdir():
            if not entry.is_file() or entry.suffix.lower() not in video_exts:
                continue
            st = entry.stat()
            if st.st_size <= 0:
                continue
            if yt_id and f"[{yt_id}]" in entry.name:
                matched.append((st.st_mtime, entry))
            elif st.st_mtime >= started_at - 5:
                recent.append((st.st_mtime, entry))
    except Exception:
        pass
    if matched:
        matched.sort(key=lambda x: x[0], reverse=True)
        return matched[0][1]
    if recent:
        recent.sort(key=lambda x: x[0], reverse=True)
        return recent[0][1]
    return None


def run_download(job_id: str, url: str, title: str, target_dir: Path):
    job = JOBS[job_id]
    started_at = time.time()
    yt_id = _extract_yt_id(url)
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
    except Exception as e:
        job.update(status="error", message=f"无法创建保存目录：{e}")
        return

    safe_title = re.sub(r'[\\/:*?"<>|]', "_", str(title or "video"))[:80].strip() or "video"
    out = str(target_dir / f"{safe_title} [%(id)s].%(ext)s")
    cmd = ytdlp_cmd() + [
        "--newline",
        "--no-playlist",
        "-f", "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
        "--merge-output-format", "mp4",
        "--print", "after_move:__VCS_FILE__:%(filepath)s",
        "-o", out,
        url,
    ]
    job.update(status="running", message="正在连接并下载视频...", download_dir=str(target_dir))
    attempts = [
        ([], "正在连接并下载视频..."),
        (["--cookies-from-browser", "chrome"], "YouTube 要求登录验证，正在带 Chrome 登录态重试..."),
        (["--cookies-from-browser", "edge"], "正在带 Edge 登录态重试..."),
        (["--cookies-from-browser", "firefox"], "正在带 Firefox 登录态重试..."),
    ]
    for attempt_idx, (extra, label) in enumerate(attempts):
      file_candidates: list[str] = []
      log_lines: list[str] = []
      job.update(status="running", progress=0, message=label)
      try:
        proc = subprocess.Popen(
            cmd[:-1] + extra + cmd[-1:],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="ignore",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0,
        )
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            if line.startswith("__VCS_FILE__:"):
                fp = line.split("__VCS_FILE__:", 1)[1].strip()
                if fp:
                    file_candidates.append(fp)
                continue
            m = re.search(r"\[download\]\s+([\d.]+)%", line)
            if m:
                pct = float(m.group(1))
                job["progress"] = min(98.0, pct)
                job["message"] = f"下载中 {pct:.1f}%"
            if "Destination:" in line:
                file_candidates.append(line.split("Destination:", 1)[1].strip())
            if "has already been downloaded" in line:
                m_dup = re.search(r"\[download\]\s+(.+?)\s+has already been downloaded", line)
                if m_dup:
                    file_candidates.append(m_dup.group(1).strip())
            if "Merging formats into" in line:
                file_candidates.append(line.split("Merging formats into", 1)[1].strip().strip('"'))
                job["progress"] = 99.0
                job["message"] = "正在合并音视频..."
            job["log"] = line[-200:]
            log_lines.append(line)
        proc.wait()
        if proc.returncode != 0:
            log_text = "\n".join(log_lines).lower()
            needs_cookies = any(k in log_text for k in ("sign in", "cookies", "bot", "confirm you", "login"))
            cookie_locked = any(k in log_text for k in ("could not copy", "permission denied", "database is locked", "failed to decrypt"))
            if attempt_idx < len(attempts) - 1 and (needs_cookies or cookie_locked or attempt_idx > 0):
                continue
            if needs_cookies or cookie_locked:
                job.update(status="error", message="下载失败：YouTube 要求登录验证，带浏览器登录态也没成功。请先在 Chrome 打开 YouTube 确认已登录，或关闭 Chrome 后再试一次。")
                return
            job.update(status="error", message=f"下载失败（{job.get('log', '请检查网络或视频链接')}）")
            return
        if proc.returncode == 0:
            final_fp = _resolve_downloaded_file(target_dir, file_candidates, yt_id, started_at)
            if not final_fp:
                job.update(status="error", message="下载似乎已完成，但未在保存目录找到视频文件")
                return
            mime = mimetypes.guess_type(final_fp.name)[0] or "video/mp4"
            job.update(
                status="done",
                progress=100.0,
                message="下载完成，正在导入工作台...",
                file=str(final_fp),
                filename=final_fp.name,
                size=final_fp.stat().st_size,
                mime=mime,
                download_dir=str(target_dir),
            )
            return
      except FileNotFoundError:
        job.update(status="error", message="本机未检测到下载组件 yt-dlp，请先安装 yt-dlp 后再试")
        return
      except Exception as e:
        job.update(status="error", message=f"下载出错：{e}")
        return


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    here = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
    for cand in (here / "ffmpeg.exe", here / "ffmpeg", here / "bin" / "ffmpeg.exe"):
        if cand.is_file():
            return str(cand)
    return None


def run_compress(job_id, video, ass, output_dir=""):
    job = COMPRESS_JOBS[job_id]
    try:
        ffmpeg = find_ffmpeg()
        if not ffmpeg:
            job.update(status="error", message="没检测到 FFmpeg，请先安装后重启助手")
            return
        raw_out_dir = str(output_dir or "").strip()
        if raw_out_dir:
            ok, target_out_dir, err = validate_and_prepare_dir(raw_out_dir)
            if not ok or target_out_dir is None:
                job.update(status="error", message=f"输出目录不可用：{err}")
                return
        else:
            target_out_dir = get_download_dir()
            target_out_dir.mkdir(parents=True, exist_ok=True)
        out = target_out_dir / (Path(video).stem + "_zh.mp4")
        duration = 0
        try:
            probe = subprocess.run([ffmpeg, "-i", str(video)], capture_output=True, text=True, timeout=30).stderr
            m = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", probe)
            if m:
                duration = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        except Exception:
            pass
        ass_name = Path(ass).name
        attempts = [
            ("显卡压制中…", ["-c:v", "h264_nvenc", "-cq", "19", "-preset", "p5"]),
            ("CPU 压制中…", ["-c:v", "libx264", "-crf", "18", "-preset", "medium"]),
        ]
        tail = []
        for label, venc in attempts:
            job.update(status="running", progress=1, message=label)
            cmd = [ffmpeg, "-y", "-i", str(video), "-vf", f"subtitles={ass_name}", *venc, "-c:a", "copy", str(out)]
            proc = subprocess.Popen(cmd, cwd=str(Path(ass).parent), stdout=subprocess.DEVNULL,
                                    stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="ignore",
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0)
            for line in proc.stderr:
                tail.append(line.strip())
                m = re.search(r"time=(\d+):(\d+):([\d.]+)", line)
                if m and duration:
                    t = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                    job["progress"] = min(99, int(t / duration * 100))
            proc.wait()
            if proc.returncode == 0 and out.is_file() and out.stat().st_size > 0:
                job.update(status="done", progress=100, message="压制完成", output=str(out), filename=out.name)
                return
        job.update(status="error", message="压制失败：" + (tail[-1] if tail else "未知错误"))

    except Exception as e:
        job.update(status="error", message=f"压制异常：{e}")

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin") or ""
        return not origin or bool(ALLOWED_ORIGIN_RE.match(origin))

    def _cors(self):
        origin = self.headers.get("Origin") or ""
        if origin and ALLOWED_ORIGIN_RE.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Expose-Headers", "Content-Disposition, X-File-Name, Content-Length")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, code: int, obj: dict):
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
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/ping":
            cur_dir = get_download_dir()
            return self._send_json(200, {
                "ok": True,
                "helper": "vcs-download-compress",
                "ffmpeg": bool(find_ffmpeg()),
                "version": VERSION,
                "download_dir": str(cur_dir),
                "default_dir": str(DEFAULT_DOWNLOAD_DIR.resolve()),
            })

        if path == "/config":
            cur_dir = get_download_dir()
            return self._send_json(200, {
                "ok": True,
                "download_dir": str(cur_dir),
                "default_dir": str(DEFAULT_DOWNLOAD_DIR.resolve()),
                "exists": cur_dir.is_dir(),
            })

        if path == "/status":
            job_id = (parse_qs(parsed.query).get("id") or [""])[0]
            job = JOBS.get(job_id)
            if not job:
                return self._send_json(404, {"ok": False, "message": "下载任务不存在"})
            return self._send_json(200, {"ok": True, **job})

        if path == "/file":
            if not self._origin_ok():
                return self._send_json(403, {"ok": False, "message": "来源不允许"})
            job_id = (parse_qs(parsed.query).get("id") or [""])[0]
            job = JOBS.get(job_id)
            if not job or job.get("status") != "done" or not job.get("file"):
                return self._send_json(404, {"ok": False, "message": "视频文件尚未就绪"})
            fp = Path(job["file"])
            if not fp.is_file():
                return self._send_json(404, {"ok": False, "message": "本地视频文件已不存在或被移动"})
            size = fp.stat().st_size
            mime = job.get("mime") or mimetypes.guess_type(fp.name)[0] or "video/mp4"
            encoded_name = quote(fp.name)
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(size))
            self.send_header("X-File-Name", encoded_name)
            self.send_header("Content-Disposition", f"inline; filename*=UTF-8''{encoded_name}")
            self.end_headers()
            try:
                with fp.open("rb") as f:
                    while True:
                        chunk = f.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return

        if path == "/compress/status":
            job_id = (parse_qs(parsed.query).get("id") or [""])[0]
            job = COMPRESS_JOBS.get(job_id)
            if not job:
                return self._send_json(404, {"ok": False, "message": "压制任务不存在"})
            return self._send_json(200, {"ok": True, **job, "output_path": job.get("output", "")})

        if path == "/compress/download":
            if not self._origin_ok():
                return self._send_json(403, {"ok": False, "message": "来源不允许"})
            job_id = (parse_qs(parsed.query).get("id") or [""])[0]
            job = COMPRESS_JOBS.get(job_id)
            fp = Path((job or {}).get("output") or "")
            if not job or job.get("status") != "done" or not fp.is_file():
                return self._send_json(404, {"ok": False, "message": "成品还没就绪"})
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(fp.stat().st_size))
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(fp.name)}")
            self.end_headers()
            try:
                with fp.open("rb") as f:
                    while True:
                        chunk = f.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return

        return self._send_json(404, {"ok": False, "message": "未找到接口"})

    def do_POST(self):
        if not self._origin_ok():
            return self._send_json(403, {"ok": False, "message": "来源不允许"})
        parsed0 = urlparse(self.path)
        if parsed0.path == "/compress/upload":
            qs = parse_qs(parsed0.query)
            kind = re.sub(r"[^a-zA-Z0-9_-]", "", (qs.get("kind") or ["file"])[0]) or "file"
            raw_name = Path((qs.get("name") or ["file"])[0]).name or "file"
            name = re.sub(r"[\[\]:;,'\\/\"\s]+", "_", raw_name) or "file"
            dest = COMPRESS_WORKDIR / f"{kind}_{uuid.uuid4().hex[:8]}_{name}"
            remaining = int(self.headers.get("Content-Length") or 0)
            with dest.open("wb") as f:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)
            return self._send_json(200, {"ok": True, "path": str(dest)})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except Exception:
            return self._send_json(400, {"ok": False, "message": "请求格式错误"})

        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/config":
            raw_dir = data.get("download_dir", "")
            ok, target, err = set_download_dir(raw_dir)
            if not ok or target is None:
                return self._send_json(400, {"ok": False, "message": err})
            return self._send_json(200, {
                "ok": True,
                "download_dir": str(target),
                "default_dir": str(DEFAULT_DOWNLOAD_DIR.resolve()),
                "exists": True,
                "message": "保存目录已生效",
            })

        if path == "/download":
            url = str(data.get("url") or "").strip()
            if not YT_URL_RE.match(url):
                return self._send_json(400, {"ok": False, "message": "仅支持下载 YouTube 视频链接"})
            raw_dir = str(data.get("download_dir") or "").strip()
            if raw_dir:
                ok, target_dir, err = set_download_dir(raw_dir)
                if not ok or target_dir is None:
                    return self._send_json(400, {"ok": False, "message": f"保存目录无效：{err}"})
            else:
                ok, target_dir, err = validate_and_prepare_dir(str(get_download_dir()))
                if not ok or target_dir is None:
                    return self._send_json(400, {"ok": False, "message": f"保存目录不可用：{err}"})

            job_id = uuid.uuid4().hex[:12]
            JOBS[job_id] = {
                "status": "queued",
                "progress": 0.0,
                "message": "排队中...",
                "url": url,
                "download_dir": str(target_dir),
                "created_at": time.time(),
            }
            threading.Thread(
                target=run_download,
                args=(job_id, url, data.get("title"), target_dir),
                daemon=True,
            ).start()
            return self._send_json(200, {
                "ok": True,
                "job_id": job_id,
                "download_dir": str(target_dir),
            })

        if path == "/reveal":
            target = Path(str(data.get("path") or ""))
            folder = target.parent if target.suffix else target
            if folder.is_dir():
                try:
                    if os.name == "nt":
                        os.startfile(str(folder))
                    else:
                        subprocess.Popen(["xdg-open", str(folder)])
                except Exception:
                    pass
                return self._send_json(200, {"ok": True})
            return self._send_json(400, {"ok": False, "message": "文件夹不存在"})

        if path == "/compress/start":
            video, ass = str(data.get("video") or ""), str(data.get("ass") or "")
            output_dir = str(data.get("output_dir") or "").strip()
            if not Path(video).is_file() or not Path(ass).is_file():
                return self._send_json(400, {"ok": False, "message": "视频或字幕文件不存在，请重新拖入"})
            if any(j.get("status") == "running" for j in COMPRESS_JOBS.values()):
                return self._send_json(409, {"ok": False, "message": "正在压制中，请等它完成"})
            job_id = uuid.uuid4().hex[:12]
            COMPRESS_JOBS[job_id] = {"status": "running", "progress": 0, "message": "准备压制…", "created_at": time.time()}
            threading.Thread(target=run_compress, args=(job_id, video, ass, output_dir), daemon=True).start()
            return self._send_json(200, {"ok": True, "job_id": job_id})

        return self._send_json(404, {"ok": False, "message": "未找到接口"})


def run_gui(server):
    import tkinter as tk
    root = tk.Tk()
    root.title("下载压制助手")
    root.geometry("360x230")
    root.resizable(False, False)
    root.configure(bg="#14161c")
    tk.Label(root, text="🎬 下载压制助手", font=("Microsoft YaHei", 15, "bold"),
             fg="#f0b429", bg="#14161c").pack(pady=(18, 4))
    tk.Label(root, text=f"v{VERSION} · 保持本窗口开着即可", font=("Microsoft YaHei", 9),
             fg="#9aa3b2", bg="#14161c").pack()
    status = tk.Label(root, text="● 已启动，等待网页连接…", font=("Microsoft YaHei", 10),
                      fg="#38d39f", bg="#14161c")
    status.pack(pady=(14, 4))
    tk.Label(root, text=f"保存目录：{get_download_dir()}", font=("Microsoft YaHei", 8),
             fg="#9aa3b2", bg="#14161c", wraplength=330).pack()
    tk.Label(root, text=("FFmpeg：已检测到 ✅" if find_ffmpeg() else "FFmpeg：未检测到 ⚠️（压制需要，配置页有下载入口）"),
             font=("Microsoft YaHei", 8), fg="#9aa3b2", bg="#14161c").pack(pady=(4, 0))
    def on_close():
        threading.Thread(target=server.shutdown, daemon=True).start()
        root.destroy()
    tk.Button(root, text="关闭助手", font=("Microsoft YaHei", 10), fg="#14161c", bg="#f0b429",
              activebackground="#d9a41f", relief="flat", padx=18, pady=5, command=on_close).pack(pady=16)
    root.protocol("WM_DELETE_WINDOW", on_close)
    root.mainloop()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--run-yt-dlp":
        sys.argv = [sys.argv[0]] + sys.argv[2:]
        from yt_dlp import main as _ytdlp_main
        _ytdlp_main()
        sys.exit(0)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        run_gui(server)
    except Exception:
        print(f"VTuber Clip Studio · 下载压制助手 v{VERSION}（保持窗口开着，Ctrl+C 退出）")
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
