/* VTuber Clip Studio Pure-Web · 纯浏览器抽帧与拼图引擎
 * 隐藏 <video> + <canvas> 按 1~10 fps 跳帧采样，Canvas ImageData 像素差分去重合并时间段，
 * 只保留变化代表帧的 ROI 裁图（IndexedDB）并生成编号拼图 sheet_XX（JPEG DataURL）。
 * 同时 1:1 移植 engine/scanner.py 的 mergeDuplicateEvents() 相邻相同/打字机前缀递增句合并逻辑。
 * 纯原生 JS，无任何构建依赖。
 */
(function (global) {
  "use strict";

  const ROI_PRESETS = {
    wide_bottom: [80, 1840, 750, 1055],
    center_bottom: [280, 1640, 760, 1055],
    lower_tight: [220, 1700, 820, 1055],
    avoid_right_avatar: [80, 1460, 760, 1055],
    avoid_left_hud: [420, 1840, 760, 1055],
    multi_track_tall: [120, 1800, 560, 1055],
    upper_top: [160, 1760, 40, 320],
    shorts_center: [120, 1800, 380, 920],
    full_frame: [40, 1880, 40, 1040],
  };

  const ROI_PRESET_LABELS = {
    wide_bottom: "宽屏区",
    center_bottom: "避开游戏UI",
    lower_tight: "贴底窄带",
    avoid_right_avatar: "避开右立绘",
    avoid_left_hud: "避开左UI",
    multi_track_tall: "多轨高区",
    upper_top: "顶部字幕区",
    shorts_center: "Shorts区",
    full_frame: "全画面",
    custom: "自定义区",
  };

  const BASE_PALETTE = {
  "YELLOW": [
    "#FFE45C",
    "#141414",
    72,
    7
  ],
  "WHITE": [
    "#FFFFFF",
    "#141414",
    72,
    7
  ],
  "PINK": [
    "#EE6496",
    "#FFFFFF",
    74,
    7
  ],
  "CYAN": [
    "#38BEDC",
    "#FFFFFF",
    74,
    7
  ],
  "BLUE": [
    "#3278DC",
    "#FFFFFF",
    74,
    7
  ],
  "PURPLE": [
    "#8C5AD8",
    "#FFFFFF",
    74,
    7
  ],
  "GREEN": [
    "#18C028",
    "#FFFFFF",
    74,
    7
  ],
  "ORANGE": [
    "#F07810",
    "#FFFFFF",
    74,
    7
  ],
  "RED": [
    "#D81818",
    "#FFFFFF",
    76,
    7
  ],
  "DARK": [
    "#525A6E",
    "#FFFFFF",
    74,
    7
  ],
  "BLK_WHT": [
    "#1E1E1E",
    "#FFFFFF",
    76,
    7
  ],
  "RED_EMP": [
    "#D81818",
    "#FFFFFF",
    88,
    8
  ],
  "RED_YEL_EMP": [
    "#D81818",
    "#FFE020",
    86,
    8
  ],
  "YEL_RED_EMP": [
    "#FFC800",
    "#D81818",
    86,
    8
  ],
  "YBIG": [
    "#FFE45C",
    "#141414",
    86,
    8
  ],
  "WBIG": [
    "#FFFFFF",
    "#141414",
    86,
    8
  ]
};

  const MAX_ROI_ZONES = 6;

  // ---------------------------------------------------------------------------
  // Geometry helpers (1920x1080 authoring coordinates -> real video pixels)
  // ---------------------------------------------------------------------------
  function clampRoiBox(r) {
    let x0 = Math.round(Math.max(0, Math.min(1856, Number(r && r[0] !== undefined ? r[0] : 0))));
    let x1 = Math.round(Math.max(x0 + 64, Math.min(1920, Number(r && r[1] !== undefined ? r[1] : 1920))));
    let y0 = Math.round(Math.max(0, Math.min(1040, Number(r && r[2] !== undefined ? r[2] : 0))));
    let y1 = Math.round(Math.max(y0 + 40, Math.min(1080, Number(r && r[3] !== undefined ? r[3] : 1080))));
    return [x0, x1, y0, y1];
  }

  function scaleRoiBox(rawRoi, w, h) {
    const [x0, x1, y0, y1] = [Number(rawRoi[0]), Number(rawRoi[1]), Number(rawRoi[2]), Number(rawRoi[3])];
    const sx0 = Math.max(0, Math.min(w - 32, Math.trunc(x0 * w / 1920)));
    const sx1 = Math.max(sx0 + 32, Math.min(w, Math.trunc(x1 * w / 1920)));
    const sy0 = Math.max(0, Math.min(h - 32, Math.trunc(y0 * h / 1080)));
    const sy1 = Math.max(sy0 + 32, Math.min(h, Math.trunc(y1 * h / 1080)));
    return [sx0, sx1, sy0, sy1];
  }

  function resolveRois(cfg, w, h) {
    const c = cfg || {};
    const preset = String(c.roi_preset || "wide_bottom");
    let rawList = null;
    if (ROI_PRESETS[preset]) {
      rawList = [ROI_PRESETS[preset]];
    } else {
      for (const cp of c.custom_roi_presets || []) {
        if (cp && cp.id === preset) {
          if (Array.isArray(cp.rois) && cp.rois.length) rawList = cp.rois.filter((r) => Array.isArray(r) && r.length === 4);
          else if (Array.isArray(cp.roi) && cp.roi.length === 4) rawList = [cp.roi];
          break;
        }
      }
    }
    if (!rawList || !rawList.length) {
      if (Array.isArray(c.rois) && c.rois.length) rawList = c.rois.filter((r) => Array.isArray(r) && r.length === 4);
      else if (Array.isArray(c.roi) && c.roi.length === 4) rawList = [c.roi];
      else rawList = [ROI_PRESETS.wide_bottom];
    }
    rawList = rawList.slice(0, MAX_ROI_ZONES);
    return rawList.map((r) => scaleRoiBox(r, w, h));
  }

  function frameBboxTo1080(x0, y0, x1, y1, w, h) {
    if (w <= 0 || h <= 0) return null;
    const bx0 = Math.max(0, Math.min(1920, Math.round(x0 * 1920 / w)));
    const by0 = Math.max(0, Math.min(1080, Math.round(y0 * 1080 / h)));
    const bx1 = Math.max(bx0 + 1, Math.min(1920, Math.round(x1 * 1920 / w)));
    const by1 = Math.max(by0 + 1, Math.min(1080, Math.round(y1 * 1080 / h)));
    if (bx1 <= bx0 || by1 <= by0) return null;
    return [bx0, by0, bx1, by1];
  }

  // ---------------------------------------------------------------------------
  // Pixel helpers
  // ---------------------------------------------------------------------------
  function pixelDiffRatio(a, b) {
    if (!a || !b || a.length !== b.length) return 1;
    const step = 4; // sample RGBA every pixel; cheap enough at downscaled ROI resolution
    let changed = 0, total = 0;
    for (let i = 0; i < a.length; i += step) {
      const dr = Math.abs(a[i] - b[i]);
      const dg = Math.abs(a[i + 1] - b[i + 1]);
      const db = Math.abs(a[i + 2] - b[i + 2]);
      total += 1;
      if (dr + dg + db > 72) changed += 1;
    }
    return total ? changed / total : 0;
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const d = mx - mn;
    let h = 0;
    if (d !== 0) {
      if (mx === r) h = ((g - b) / d) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    const s = mx === 0 ? 0 : d / mx;
    const v = mx;
    return [h, s, v];
  }

  function classifyColorFromData(data) {
    if (!data || data.length < 4) return "WHITE";
    let colored = 0, total = 0, darkCnt = 0;
    const hueBins = new Array(6).fill(0); // red, orange, yellow, green, cyan, blue/purple/pink
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 16) continue;
      const [h, s, v] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      total += 1;
      if (v < 0.35) darkCnt += 1;
      if (s > 0.22 && v > 0.35) {
        colored += 1;
        if (h <= 20 || h >= 340) hueBins[0] += 1;
        else if (h <= 45) hueBins[1] += 1;
        else if (h <= 70) hueBins[2] += 1;
        else if (h <= 160) hueBins[3] += 1;
        else if (h <= 200) hueBins[4] += 1;
        else hueBins[5] += 1;
      }
    }
    if (!total) return "WHITE";
    if (darkCnt / total > 0.55) return "DARK";
    if (colored / total < 0.28) return "WHITE";
    const names = ["RED", "ORANGE", "YELLOW", "GREEN", "CYAN", "BLUE"];
    let best = 0;
    for (let i = 1; i < hueBins.length; i++) if (hueBins[i] > hueBins[best]) best = i;
    return names[best];
  }

  // ---------------------------------------------------------------------------
  // mergeDuplicateEvents: 1:1 port of engine/scanner.py::merge_duplicate_events
  // ---------------------------------------------------------------------------
  function normMergeText(t) {
    return String(t || "").trim().replace(/[\s・….。、！？!?ー～~]+/g, "");
  }

  function validBbox(b) {
    if (!Array.isArray(b) || b.length !== 4) return false;
    const nums = b.map(Number);
    if (!nums.every((v) => isFinite(v))) return false;
    return nums[2] > nums[0] && nums[3] > nums[1];
  }

  function bboxArea(b) {
    if (!validBbox(b)) return 0;
    return (Number(b[2]) - Number(b[0])) * (Number(b[3]) - Number(b[1]));
  }

  function pickBetterBbox(prev, cur, curIsClean) {
    const pb = prev.bbox, cb = cur.bbox;
    if (!validBbox(cb)) return pb;
    if (!validBbox(pb)) return cb.map((v) => Math.round(Number(v)));
    if (curIsClean && prev.warning && !cur.warning) return cb.map((v) => Math.round(Number(v)));
    if (bboxArea(cb) >= bboxArea(pb)) return cb.map((v) => Math.round(Number(v)));
    return pb.map((v) => Math.round(Number(v)));
  }

  function mergeDuplicateEvents(events, maxGap) {
    const gapLimit = maxGap === undefined ? 0.65 : Number(maxGap);
    if (!events || !events.length) return [];
    const ordered = events.slice().sort((a, b) => {
      const d = Number(a.start || 0) - Number(b.start || 0);
      return d !== 0 ? d : Number(a.end || 0) - Number(b.end || 0);
    });
    const merged = [];
    for (const raw of ordered) {
      const cur = Object.assign({}, raw);
      if (!merged.length) { merged.push(cur); continue; }
      const prev = merged[merged.length - 1];
      const gap = Number(cur.start || 0) - Number(prev.end || 0);
      if (gap <= gapLimit) {
        const pJa = String(prev.ja || "").trim();
        const cJa = String(cur.ja || "").trim();
        const pZh = String(prev.zh || "").trim();
        const cZh = String(cur.zh || "").trim();
        const npJa = normMergeText(pJa), ncJa = normMergeText(cJa);
        const npZh = normMergeText(pZh), ncZh = normMergeText(cZh);
        const sameJa = Boolean(npJa && npJa === ncJa);
        const sameZh = Boolean(npZh && npZh === ncZh);
        const prefixJa = Boolean(npJa && ncJa && (ncJa.startsWith(npJa) || npJa.startsWith(ncJa)));
        if (sameJa || sameZh || prefixJa) {
          prev.end = Math.round(Math.max(Number(prev.end || 0), Number(cur.end || 0)) * 100) / 100;
          if (cJa.length > pJa.length) prev.ja = cJa;
          if (cZh.length > pZh.length) prev.zh = cZh;
          const pSc = Number(prev.ocr_score || 0) || 0;
          const cSc = Number(cur.ocr_score || 0) || 0;
          const curClean = !cur.warning;
          const better = pickBetterBbox(prev, cur, curClean);
          if (better !== undefined) prev.bbox = better;
          if (cur.font_style) prev.font_style = cur.font_style;
          if (cur.custom_pos && !prev.custom_pos) prev.custom_pos = cur.custom_pos.slice();
          if (curClean && prev.warning) {
            prev.warning = "";
            prev.ocr_score = Math.max(pSc, cSc);
            if (cur.style) prev.style = cur.style;
          } else if (cSc > pSc) {
            prev.ocr_score = cSc;
            if (cur.style) prev.style = cur.style;
          }
          continue;
        }
      }
      merged.push(cur);
    }
    merged.forEach((ev, i) => { ev.id = i + 1; });
    return merged;
  }

  // ---------------------------------------------------------------------------
  // Control signal: pause / resume / cancel
  // ---------------------------------------------------------------------------
  function createControl() {
    const ctrl = {
      _paused: false,
      _cancelled: false,
      _waiters: [],
      pause() { this._paused = true; },
      resume() { this._paused = false; const ws = this._waiters.splice(0); ws.forEach((w) => w()); },
      cancel() { this._cancelled = true; this.resume(); },
      isPaused() { return this._paused; },
      isCancelled() { return this._cancelled; },
      async waitIfPaused() {
        while (this._paused && !this._cancelled) {
          await new Promise((r) => this._waiters.push(r));
        }
      },
    };
    return ctrl;
  }

  function seekVideo(video, t) {
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        video.removeEventListener("seeked", onSeeked);
        video.removeEventListener("error", onErr);
        if (ok) resolve(); else reject(new Error("视频跳帧失败"));
      };
      const onSeeked = () => finish(true);
      const onErr = () => finish(false);
      video.addEventListener("seeked", onSeeked, { once: true });
      video.addEventListener("error", onErr, { once: true });
      try { video.currentTime = Math.max(0.001, t); } catch (_) { finish(false); }
      setTimeout(() => finish(false), 6000);
    });
  }

  function loadHiddenVideo(src) {
    return new Promise((resolve, reject) => {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.style.display = "none";
      video.addEventListener("loadedmetadata", () => resolve(video), { once: true });
      video.addEventListener("error", () => reject(new Error("无法解码视频文件")), { once: true });
      video.src = src;
      document.body.appendChild(video);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl || "").split(",");
    const mime = (parts[0].match(/:(.*?);/) || [])[1] || "image/jpeg";
    const bin = atob(parts[1] || "");
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  // ---------------------------------------------------------------------------
  // Contact sheet builder: numbered #id rows, aspect preserved, 20-25 rows max
  // ---------------------------------------------------------------------------
  function buildContactSheets(events, crops, opts) {
    const o = opts || {};
    if (!crops || !crops.length) return [];
    // crops: array of HTMLCanvasElement (same aspect as first)
    const first = crops[0];
    const aspect = Math.max(1.0, first.width / Math.max(1, first.height));
    const rowW = 1400;
    const rowH = Math.max(120, Math.min(360, Math.round(rowW / Math.max(aspect, 1.0))));
    const maxSheetPx = 2400000;
    const maxRows = Math.max(4, Math.min(25, Number(o.max_rows || 25)));
    const perSheet = Math.max(4, Math.min(maxRows, Math.floor(maxSheetPx / ((rowW + 110) * rowH))));
    const sheets = [];
    for (let s = 0; s < crops.length; s += perSheet) {
      const chunk = crops.slice(s, s + perSheet);
      const evChunk = events.slice(s, s + perSheet);
      const canvas = (o.makeCanvas ? o.makeCanvas() : document.createElement("canvas"));
      canvas.width = rowW + 110;
      canvas.height = chunk.length * rowH;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      chunk.forEach((crop, j) => {
        const yOff = j * rowH;
        const scale = Math.min(rowW / crop.width, (rowH - 4) / crop.height);
        const nw = Math.max(1, Math.round(crop.width * scale));
        const nh = Math.max(1, Math.round(crop.height * scale));
        const ry = yOff + 2 + Math.floor((rowH - 4 - nh) / 2);
        ctx.drawImage(crop, 110, ry, nw, nh);
        ctx.fillStyle = "#00e6ff";
        ctx.font = "bold 34px Consolas, monospace";
        ctx.textBaseline = "top";
        ctx.fillText(`#${evChunk[j] ? evChunk[j].id : (s + j + 1)}`, 10, yOff + 28);
        ctx.fillStyle = "#c8c8c8";
        ctx.font = "22px Consolas, monospace";
        ctx.fillText(String((evChunk[j] && evChunk[j].color) || "WHITE").slice(0, 6), 10, yOff + 72);
        ctx.strokeStyle = "rgba(80,80,80,1)";
        ctx.beginPath();
        ctx.moveTo(0, yOff + rowH - 1);
        ctx.lineTo(canvas.width, yOff + rowH - 1);
        ctx.stroke();
      });
      const dataUrl = (o.encode ? o.encode(canvas) : canvas.toDataURL("image/jpeg", 0.88));
      sheets.push({ name: `sheet_${String(sheets.length + 1).padStart(2, "0")}.jpg`, dataUrl, count: chunk.length });
    }
    return sheets;
  }

  // ---------------------------------------------------------------------------
  // Main scanner: scans a local video Blob/File/URL, returns events + sheets
  // ---------------------------------------------------------------------------
  async function scanVideo(opts) {
    const o = opts || {};
    const src = o.src;
    const scanCfg = o.scan_cfg || o.scanCfg || {};
    const projectId = o.project_id || "proj";
    const onProgress = typeof o.on_progress === "function" ? o.on_progress : () => {};
    const onLog = typeof o.on_log === "function" ? o.on_log : () => {};
    const ctrl = o.control || createControl();

    const scanFps = Math.max(1, Math.min(10, Number(scanCfg.scan_fps || 2)));
    const minSubDur = Math.max(0.08, Number(scanCfg.min_sub_duration || 0.25));
    const diffThr = scanCfg.diff_threshold === undefined ? 0.035 : Number(scanCfg.diff_threshold);
    const dt = 1 / scanFps;

    const video = o.video_element || await loadHiddenVideo(src);
    const w = video.videoWidth || 1920;
    const h = video.videoHeight || 1080;
    const duration = Number(video.duration || 0);
    const roiBoxes = resolveRois(scanCfg, w, h);
    const expectedSamples = Math.max(1, Math.round(duration * scanFps));

    const work = o.makeCanvas ? o.makeCanvas() : document.createElement("canvas");
    const ctx = work.getContext("2d", { willReadFrequently: true });

    const events = [];
    const crops = [];
    const curList = new Array(roiBoxes.length).fill(null);
    const prevDataList = new Array(roiBoxes.length).fill(null);
    const prevTList = new Array(roiBoxes.length).fill(-99);
    const store = o.storage || global.VCSStorage;
    if (o.clear_old !== false && store) {
      try { await store.clearCrops(projectId); await store.clearSheets(projectId); } catch (_) {}
    }

    const makeCrop = (box) => {
      const [rx0, rx1, ry0, ry1] = box;
      const rw = Math.max(1, rx1 - rx0), rh = Math.max(1, ry1 - ry0);
      const cw = Math.min(1400, rw);
      const ch = Math.max(1, Math.round(rh * cw / rw));
      const saved = o.makeCanvas ? o.makeCanvas() : document.createElement("canvas");
      saved.width = cw;
      saved.height = ch;
      saved.getContext("2d").drawImage(video, rx0, ry0, rw, rh, 0, 0, cw, ch);
      return saved;
    };

    const finalizeCur = async (zi) => {
      const cur = curList[zi];
      if (!cur) return;
      if (cur.end - cur.start >= Math.max(0.12, Math.min(minSubDur, dt * 0.9))) {
        const id = events.length + 1;
        const color = cur.colors.sort((a, b) => cur.colors.filter((x) => x === b).length - cur.colors.filter((x) => x === a).length)[0] || "WHITE";
        const lines = cur.twoLineVotes >= Math.max(1, Math.floor(cur.frames / 3)) ? 2 : 1;
        let evBbox = cur.bbox;
        if (!validBbox(evBbox)) {
          const [rx0, rx1, ry0, ry1] = roiBoxes[zi];
          evBbox = frameBboxTo1080(rx0, ry0, rx1, ry1, w, h);
        }
        events.push({
          id,
          start: Math.round(cur.start * 100) / 100,
          end: Math.round(cur.end * 100) / 100,
          color,
          lines,
          style: `${color}_${lines >= 2 ? "2L" : "1L"}`,
          zone: zi + 1,
          bbox: evBbox,
          ja: "",
          zh: "",
          warning: "",
        });
        // Save per-row crop (already an independent canvas)
        crops.push(cur.bestCrop);
        if (store && o.persist_crops !== false) {
          try { await store.saveCrop(projectId, id, cur.bestCrop.toDataURL("image/jpeg", 0.88)); } catch (_) {}
        }
      }
      curList[zi] = null;
      prevDataList[zi] = null;
      prevTList[zi] = -99;
    };

    const midYs = roiBoxes.map((b) => Math.floor((b[3] - b[2]) / 2));
    let sampled = 0;
    let lastProgTs = 0;
    onLog(`开始 ${scanFps.toFixed(1)}fps 抽帧：${w}x${h} · 时长 ${duration.toFixed(1)}s · ${roiBoxes.length} 个扫描区`);

    // Sample loop
    for (let t = 0; t < duration; t += dt) {
      if (ctrl.isCancelled()) break;
      await ctrl.waitIfPaused();
      let seekOk = true;
      try { await seekVideo(video, t); } catch (_) { seekOk = false; }
      if (!seekOk) continue;
      sampled += 1;

      for (let zi = 0; zi < roiBoxes.length; zi++) {
        const box = roiBoxes[zi];
        const [rx0, rx1, ry0, ry1] = box;
        const rw = Math.max(1, rx1 - rx0), rh = Math.max(1, ry1 - ry0);
        // Downscale ROI to max 640 wide for fast pixel diff
        const diffW = Math.min(640, rw);
        const diffH = Math.max(1, Math.round(rh * diffW / rw));
        if (work.width !== diffW || work.height !== diffH) { work.width = diffW; work.height = diffH; }
        ctx.drawImage(video, rx0, ry0, rw, rh, 0, 0, diffW, diffH);
        let frameData;
        try { frameData = ctx.getImageData(0, 0, diffW, diffH).data; } catch (_) { frameData = null; }

        // Diff against previous sample in this zone; skip if almost unchanged (keep segment open).
        const prevT = prevTList[zi];
        if (frameData && prevDataList[zi]) {
          const ratio = pixelDiffRatio(prevDataList[zi], frameData);
          const gapTol = Math.max(0.45, dt * 2.2);
          if (ratio < diffThr && (t - prevT) <= gapTol) {
            const cur = curList[zi];
            if (cur) {
              cur.end = t + dt;
              cur.frames += 1;
              // Keep larger-motion frame as representative
              if (ratio > cur.bestDiff) {
                cur.bestDiff = ratio;
                cur.bestCrop = makeCrop(box);
                cur.color = classifyColorFromData(frameData);
              }
            }
            prevDataList[zi] = frameData;
            prevTList[zi] = t + dt;
            continue;
          }
        }

        // Changed frame: either extend current segment or start a new one
        const cur = curList[zi];
        if (cur && (t - cur.end) <= Math.max(0.45, dt * 2.2)) {
          // Continuous movement within same subtitle appearance: keep extending
          cur.end = t + dt;
          cur.frames += 1;
          cur.bestDiff = Math.max(cur.bestDiff, 1.0);
        } else {
          await finalizeCur(zi);
          if (ctrl.isCancelled()) break;
          curList[zi] = {
            start: t,
            end: t + dt,
            frames: 1,
            colors: [],
            twoLineVotes: 0,
            bestDiff: 0,
            bestCrop: makeCrop(box),
            bbox: frameBboxTo1080(rx0, ry0, rx1, ry1, w, h),
          };
          // Estimate two-line via upper/lower band brightness heuristics
          if (frameData) {
            const mid = Math.floor(diffH / 2);
            let topBright = 0, botBright = 0;
            for (let y = 0; y < diffH; y++) {
              for (let x = 0; x < diffW; x++) {
                const i = (y * diffW + x) * 4;
                const lum = (frameData[i] * 0.299 + frameData[i + 1] * 0.587 + frameData[i + 2] * 0.114) / 255;
                if (lum > 0.72) { if (y < mid) topBright += 1; else botBright += 1; }
              }
            }
            const totalPx = diffW * diffH;
            if (topBright > totalPx * 0.02 && botBright > totalPx * 0.02) curList[zi].twoLineVotes = 1;
          }
        }
        // Update color & bbox from changed frame
        if (frameData) {
          const c = curList[zi];
          const col = classifyColorFromData(frameData);
          if (c && c.colors.length < 60) c.colors.push(col);
        }
        prevDataList[zi] = frameData;
        prevTList[zi] = t + dt;
      }

      const now = Date.now();
      if (now - lastProgTs >= 350 || sampled === expectedSamples) {
        lastProgTs = now;
        const pct = Math.min(85, 2 + (sampled / expectedSamples) * 83);
        onProgress({ pct, stage: "正在抽帧扫描字幕区域", detail: `${sampled} / ~${expectedSamples} 帧 · 已检出 ${events.length} 条` });
      }
    }

    for (let zi = 0; zi < roiBoxes.length; zi++) {
      await finalizeCur(zi);
      if (ctrl.isCancelled()) break;
    }

    if (!o.video_element) {
      try { video.pause(); video.removeAttribute("src"); video.load(); video.remove(); } catch (_) {}
    }
    if (ctrl.isCancelled()) {
      return { cancelled: true, duration, width: w, height: h, sampled, events: [], sheets: [], count: 0 };
    }

    // Sort by start time if multi-zone
    if (roiBoxes.length > 1 && events.length) {
      const paired = events.map((ev, i) => ({ ev, crop: crops[i] })).sort((a, b) => (a.ev.start - b.ev.start) || (a.ev.zone - b.ev.zone));
      events.length = 0;
      crops.length = 0;
      paired.forEach((p, i) => { p.ev.id = i + 1; events.push(p.ev); crops.push(p.crop); });
    }

    onProgress({ pct: 88, stage: "正在生成字幕编号拼图", detail: `${events.length} 条 · 0 张` });
    const sheets = buildContactSheets(events, crops, { encode: o.encode_canvas, makeCanvas: o.makeCanvas, max_rows: scanCfg.sheet_rows || 25 });
    if (store && o.persist_sheets !== false) {
      for (const sh of sheets) {
        try { await store.saveSheet(projectId, sh.name, sh.dataUrl); } catch (_) {}
      }
    }
    onProgress({ pct: 99, stage: "抽帧与拼图完成", detail: `共 ${events.length} 条候选 · ${sheets.length} 张拼图` });
    return {
      cancelled: false,
      duration: Math.round(duration * 100) / 100,
      width: w,
      height: h,
      scan_fps: scanFps,
      sampled,
      count: events.length,
      events,
      sheets,
    };
  }

  const Scanner = {
    ROI_PRESETS,
    ROI_PRESET_LABELS,
    BASE_PALETTE,
    MAX_ROI_ZONES,
    clampRoiBox,
    scaleRoiBox,
    resolveRois,
    frameBboxTo1080,
    pixelDiffRatio,
    classifyColorFromData,
    mergeDuplicateEvents,
    normMergeText,
    validBbox,
    pickBetterBbox,
    createControl,
    loadHiddenVideo,
    seekVideo,
    buildContactSheets,
    dataUrlToBlob,
    scanVideo,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Scanner;
  global.VCSScanner = Scanner;
})(typeof window !== "undefined" ? window : globalThis);
