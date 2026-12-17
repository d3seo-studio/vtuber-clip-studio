#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
VTuber Clip Studio · 本地压制小助手
双击运行后会自动打开浏览器页面：把原视频和 .ass 字幕拖进去，点「开始压制」，
FFmpeg 在后台把字幕烧进视频，压好后点「下载成品」即可。不用敲任何命令。

需要本机装有 FFmpeg（https://www.gyan.dev/ffmpeg/builds/ 下 essentials 版，
把 bin 加入 PATH，或把 ffmpeg.exe 放到本文件同一文件夹）。
仅监听 127.0.0.1，文件只在本机处理。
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
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "1.0.0"
PORT = 8767
WORKDIR = Path(tempfile.mkdtemp(prefix="vcs-compress-"))
JOB = {"status": "idle", "progress": 0, "message": "", "output": "", "filename": ""}
LOCK = threading.Lock()

PAGE = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>VTuber Clip Studio · 本地压制</title>
<style>
body{font-family:"Microsoft YaHei",sans-serif;background:#14161c;color:#e8eaf0;display:flex;justify-content:center;padding:40px 16px}
.card{width:min(640px,100%);background:#1d2029;border:1px solid #333845;border-radius:14px;padding:28px}
h1{font-size:20px;color:#f0b429;margin:0 0 6px}.sub{color:#9aa3b2;font-size:13px;margin-bottom:20px}
.drop{border:2px dashed #3d4356;border-radius:12px;padding:26px;text-align:center;color:#9aa3b2;cursor:pointer;margin-bottom:14px;transition:.15s}
.drop.over{border-color:#f0b429;color:#f0b429;background:rgba(240,180,41,.06)}
.drop b{color:#e8eaf0}
button{width:100%;padding:13px;border:0;border-radius:10px;background:#f0b429;color:#14161c;font-size:16px;font-weight:700;cursor:pointer}
button:disabled{background:#3d4356;color:#9aa3b2;cursor:not-allowed}
.track{height:10px;background:#262a35;border-radius:5px;margin:18px 0 8px;overflow:hidden}
.fill{height:100%;width:0;background:#38d39f;transition:width .4s}
#msg{font-size:13px;color:#9aa3b2;min-height:20px}
a.dl{display:none;margin-top:14px;text-align:center;padding:13px;border-radius:10px;background:#38d39f;color:#0c1a14;font-weight:700;text-decoration:none}
.warn{background:rgba(240,180,41,.1);border:1px solid rgba(240,180,41,.4);border-radius:10px;padding:12px;font-size:13px;margin-bottom:14px;display:none}
</style></head><body><div class="card">
<h1>🎬 本地压制</h1>
<div class="sub">把原视频和导出的 .ass 字幕拖进来，点压制，字幕就烧进视频了。全程在本机完成。</div>
<div class="warn" id="noFfmpeg">⚠️ 没检测到 FFmpeg。去 <a href="https://www.gyan.dev/ffmpeg/builds/" target="_blank" style="color:#f0b429">gyan.dev/ffmpeg/builds</a> 下载 essentials 版，解压后把 bin 文件夹加入系统 PATH，或把 ffmpeg.exe 放到本助手同一文件夹，然后重启本助手。</div>
<div class="drop" id="dropVideo">🎞️ <b>拖入原视频</b>（或点击选择）<div id="videoName"></div></div>
<div class="drop" id="dropAss">💬 <b>拖入 .ass 字幕</b>（或点击选择）<div id="assName"></div></div>
<input type="file" id="fileVideo" accept="video/*,.mp4,.mkv,.webm,.mov" hidden>
<input type="file" id="fileAss" accept=".ass,.srt" hidden>
<button id="btn" disabled>开始压制</button>
<div class="track"><div class="fill" id="fill"></div></div>
<div id="msg"></div>
<a class="dl" id="dl" href="/download">⬇️ 下载成品视频</a>
</div><script>
let video=null, ass=null;
function bind(dropId,inputId,nameId,setter){
  const drop=document.getElementById(dropId), input=document.getElementById(inputId);
  drop.onclick=()=>input.click();
  input.onchange=()=>{if(input.files[0])setter(input.files[0]);};
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('over');};
  drop.ondragleave=()=>drop.classList.remove('over');
  drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');const f=e.dataTransfer.files[0];if(f)setter(f);};
}
function refresh(){
  document.getElementById('videoName').textContent=video?video.name:'';
  document.getElementById('assName').textContent=ass?ass.name:'';
  document.getElementById('btn').disabled=!(video&&ass);
}
bind('dropVideo','fileVideo','videoName',f=>{video=f;refresh();});
bind('dropAss','fileAss','assName',f=>{ass=f;refresh();});
fetch('/ping').then(r=>r.json()).then(d=>{if(!d.ffmpeg)document.getElementById('noFfmpeg').style.display='block';}).catch(()=>{});
const msg=document.getElementById('msg'), fill=document.getElementById('fill'), btn=document.getElementById('btn');
async function upload(file,kind){
  const r=await fetch('/upload?kind='+kind+'&name='+encodeURIComponent(file.name),{method:'POST',body:file});
  const d=await r.json(); if(!d.ok)throw new Error(d.message||'上传失败'); return d.path;
}
btn.onclick=async()=>{
  btn.disabled=true; document.getElementById('dl').style.display='none';
  try{
    msg.textContent='正在把文件交给本机助手…'; fill.style.width='3%';
    const vp=await upload(video,'video'); const ap=await upload(ass,'ass');
    const r=await fetch('/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({video:vp,ass:ap})});
    const d=await r.json(); if(!d.ok)throw new Error(d.message||'启动失败');
    const timer=setInterval(async()=>{
      const s=await (await fetch('/status')).json();
      fill.style.width=(s.progress||0)+'%'; msg.textContent=s.message||'';
      if(s.status==='done'){clearInterval(timer);msg.textContent='✅ 压制完成！';document.getElementById('dl').style.display='block';btn.disabled=false;}
      if(s.status==='error'){clearInterval(timer);msg.textContent='❌ '+s.message;btn.disabled=false;}
    },800);
  }catch(e){msg.textContent='❌ '+e.message;btn.disabled=false;}
};
</script></body></html>"""


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    here = Path(__file__).resolve().parent
    for cand in (here / "ffmpeg.exe", here / "ffmpeg", here / "bin" / "ffmpeg.exe"):
        if cand.is_file():
            return str(cand)
    return None


def probe_duration(ffmpeg, video):
    try:
        out = subprocess.run([ffmpeg, "-i", str(video)], capture_output=True, text=True, timeout=30).stderr
        m = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", out)
        if m:
            return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    except Exception:
        pass
    return 0


def run_compress(video, ass):
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        JOB.update(status="error", message="没检测到 FFmpeg，请先安装后重启本助手")
        return
    out = WORKDIR / (Path(video).stem + "_zh.mp4")
    duration = probe_duration(ffmpeg, video)
    # subtitles 滤镜对路径里的冒号/反斜杠敏感：切到字幕所在目录用相对文件名
    ass_name = Path(ass).name
    attempts = [
        ("显卡压制中…", ["-c:v", "h264_nvenc", "-cq", "19", "-preset", "p5"]),
        ("CPU 压制中…", ["-c:v", "libx264", "-crf", "18", "-preset", "medium"]),
    ]
    for label, venc in attempts:
        JOB.update(status="running", progress=1, message=label)
        cmd = [ffmpeg, "-y", "-i", str(video), "-vf", f"subtitles={ass_name}",
               *venc, "-c:a", "copy", str(out)]
        proc = subprocess.Popen(cmd, cwd=str(Path(ass).parent),
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="ignore")
        tail = []
        for line in proc.stderr:
            tail.append(line.strip())
            m = re.search(r"time=(\d+):(\d+):([\d.]+)", line)
            if m and duration:
                t = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                JOB["progress"] = min(99, int(t / duration * 100))
        proc.wait()
        if proc.returncode == 0 and out.is_file() and out.stat().st_size > 0:
            JOB.update(status="done", progress=100, message="压制完成",
                       output=str(out), filename=out.name)
            return
    JOB.update(status="error", message="压制失败：" + (tail[-1] if tail else "未知错误"))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/":
            body = PAGE.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif parsed.path == "/ping":
            self._json(200, {"ok": True, "version": VERSION, "ffmpeg": bool(find_ffmpeg())})
        elif parsed.path == "/status":
            self._json(200, {"ok": True, **JOB})
        elif parsed.path == "/download":
            fp = Path(JOB.get("output") or "")
            if JOB.get("status") != "done" or not fp.is_file():
                return self._json(404, {"ok": False, "message": "成品还没就绪"})
            data = fp.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition",
                             f"attachment; filename*=UTF-8''{urllib.parse.quote(fp.name)}")
            self.end_headers()
            self.wfile.write(data)
        else:
            self._json(404, {"ok": False, "message": "not found"})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        length = int(self.headers.get("Content-Length") or 0)
        if parsed.path == "/upload":
            kind = (qs.get("kind") or ["file"])[0]
            name = Path((qs.get("name") or ["file"])[0]).name or "file"
            dest = WORKDIR / f"{kind}_{name}"
            with dest.open("wb") as f:
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)
            return self._json(200, {"ok": True, "path": str(dest)})
        if parsed.path == "/start":
            try:
                data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            except Exception:
                return self._json(400, {"ok": False, "message": "请求格式错误"})
            video, ass = data.get("video", ""), data.get("ass", "")
            if not Path(video).is_file() or not Path(ass).is_file():
                return self._json(400, {"ok": False, "message": "视频或字幕文件不存在，请重新拖入"})
            with LOCK:
                if JOB["status"] == "running":
                    return self._json(409, {"ok": False, "message": "正在压制中，请等它完成"})
                JOB.update(status="running", progress=0, message="准备压制…", output="", filename="")
            threading.Thread(target=run_compress, args=(video, ass), daemon=True).start()
            return self._json(200, {"ok": True})
        self._json(404, {"ok": False, "message": "not found"})


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = f"http://127.0.0.1:{PORT}/"
    print(f"VTuber Clip Studio · 本地压制小助手 v{VERSION}")
    print(f"页面已打开：{url}（关掉这个窗口即停止）")
    if not find_ffmpeg():
        print("⚠️ 没检测到 FFmpeg，页面里有安装提示。")
    threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
