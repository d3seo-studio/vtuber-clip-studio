/* VTuber Clip Studio · 纯浏览器抽帧与拼图引擎
 * 隐藏 <video> + <canvas> 按 1~10 fps 采样，结合像素差分与高对比字幕掩码切分字幕时间段，
 * 保留每段清晰代表帧裁图并生成编号拼图，再与 mergeDuplicateEvents() 协同去重合并。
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
    wide_bottom: "底边栏扫",
    center_bottom: "避开游戏UI",
    lower_tight: "贴底窄带",
    avoid_right_avatar: "避开右立绘",
    avoid_left_hud: "避开左UI",
    multi_track_tall: "多轨高区",
    upper_top: "顶部字幕区",
    shorts_center: "Shorts区",
    full_frame: "全屏扫",
    custom: "自定义区",
  };

  const BASE_PALETTE = {
    "YELLOW": ["#FFFFFF", "#D9A400", 72, 7],
    "WHITE": ["#FFFFFF", "#141414", 72, 7],
    "PINK": ["#FFFFFF", "#EE6496", 74, 7],
    "CYAN": ["#FFFFFF", "#38BEDC", 74, 7],
    "BLUE": ["#FFFFFF", "#3278DC", 74, 7],
    "PURPLE": ["#FFFFFF", "#8C5AD8", 74, 7],
    "GREEN": ["#FFFFFF", "#18C028", 74, 7],
    "ORANGE": ["#FFFFFF", "#F07810", 74, 7],
    "RED": ["#FFFFFF", "#D81818", 76, 7],
    "DARK": ["#FFFFFF", "#525A6E", 74, 7],
    "BLK_WHT": ["#FFFFFF", "#141414", 76, 7],
    "RED_EMP": ["#FFFFFF", "#D81818", 88, 8],
    "RED_YEL_EMP": ["#FFFFFF", "#D81818", 86, 8],
    "YEL_RED_EMP": ["#FFFFFF", "#D81818", 86, 8],
    "YBIG": ["#FFFFFF", "#D9A400", 86, 8],
    "WBIG": ["#FFFFFF", "#141414", 86, 8],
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
  // Pixel & subtitle-stroke change helpers
  // ---------------------------------------------------------------------------
  function pixelDiffRatio(a, b) {
    if (!a || !b || a.length !== b.length) return 1;
    let changed = 0, total = 0;
    for (let i = 0; i < a.length; i += 4) {
      const dr = Math.abs(a[i] - b[i]);
      const dg = Math.abs(a[i + 1] - b[i + 1]);
      const db = Math.abs(a[i + 2] - b[i + 2]);
      total += 1;
      if (dr + dg + db > 60) changed += 1;
    }
    return total ? changed / total : 0;
  }

  /**
   * Separable 2D binary dilation (Chebyshev radius r, O(w*h)).
   * Approximates OpenCV cv2.dilate(bin, k9) cleanly at any downsampled resolution.
   */
  function dilateBinary(src, w, h, r) {
    const rad = Math.max(1, r | 0);
    const tmp = new Uint8Array(w * h);
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let run = 0;
      for (let x = 0; x < Math.min(w, rad + 1); x++) run += src[row + x];
      for (let x = 0; x < w; x++) {
        if (x + rad < w && x > 0) run += src[row + x + rad];
        if (x - rad - 1 >= 0) run -= src[row + x - rad - 1];
        tmp[row + x] = run > 0 ? 1 : 0;
      }
    }
    for (let x = 0; x < w; x++) {
      let run = 0;
      for (let y = 0; y < Math.min(h, rad + 1); y++) run += tmp[y * w + x];
      for (let y = 0; y < h; y++) {
        if (y + rad < h && y > 0) run += tmp[(y + rad) * w + x];
        if (y - rad - 1 >= 0) run -= tmp[(y - rad - 1) * w + x];
        out[y * w + x] = run > 0 ? 1 : 0;
      }
    }
    return out;
  }

  /**
   * 3x3 morphological noise removal (keeps pixels with >= 2 neighbors in 3x3, matching cv2 MORPH_OPEN at downsampled scale).
   */
  function denoiseBinary(src, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        if (!src[r1 + x]) continue;
        const cnt =
          src[r0 + x - 1] + src[r0 + x] + src[r0 + x + 1] +
          src[r1 + x - 1] +               src[r1 + x + 1] +
          src[r2 + x - 1] + src[r2 + x] + src[r2 + x + 1];
        if (cnt >= 2) out[r1 + x] = 1;
      }
    }
    return out;
  }

  /**
   * Exact port of local GPU edition engine/scanner.py `extract_mask(roi_bgr, mode)` + `classify_color`.
   * Isolates outlined hardsub text pixels (dark-outlined bright/colored text & white-outlined colored/dark text),
   * ignoring plain moving backgrounds without subtitle strokes.
   */
  function extractTextMask(data, w, h, scanMode, origW) {
    const total = Math.max(1, w * h);
    const mask = new Uint8Array(total);
    if (!data || data.length < total * 4) {
      return { mask, px: 0, fgCount: 0, edgeCount: 0, topPx: 0, botPx: 0, total, color: "WHITE", bboxLocal: null };
    }
    const mode = String(scanMode || "auto");
    const H = new Uint8Array(total); // OpenCV scale 0..179
    const S = new Uint8Array(total); // 0..255
    const V = new Uint8Array(total); // 0..255

    const wantDark = mode === "auto" || mode === "dark_outline";
    const wantWhite = mode === "auto" || mode === "white_outline";
    const darkSeed = wantDark ? new Uint8Array(total) : null;
    const whiteSeed = wantWhite ? new Uint8Array(total) : null;

    for (let idx = 0; idx < total; idx++) {
      const p = idx * 4;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const diff = mx - mn;
      const v = mx;
      const s = mx > 0 ? ((diff * 255) / mx) | 0 : 0;
      let hv = 0;
      if (diff > 0) {
        if (mx === r) hv = 30 * ((g - b) / diff);
        else if (mx === g) hv = 60 + 30 * ((b - r) / diff);
        else hv = 120 + 30 * ((r - g) / diff);
        if (hv < 0) hv += 180;
      }
      H[idx] = hv | 0;
      S[idx] = s;
      V[idx] = v;
      if (darkSeed && v < 58) darkSeed[idx] = 1;
      if (whiteSeed && v > 225 && s < 38) whiteSeed[idx] = 1;
    }

    // Scale 9x9 (radius 4) kernel at native resolution down to working canvas width
    const scaleRatio = origW && origW > 0 ? (w / origW) : 0.25;
    const dilR = Math.max(1, Math.min(4, Math.round(4 * scaleRatio)));
    const nearDark = darkSeed ? dilateBinary(darkSeed, w, h, dilR) : null;
    const nearWhite = whiteSeed ? dilateBinary(whiteSeed, w, h, dilR) : null;

    const rawFill = new Uint8Array(total);
    for (let idx = 0; idx < total; idx++) {
      const s = S[idx], v = V[idx];
      let hit = 0;
      if (nearDark && nearDark[idx] && (v > 185 || (s > 110 && v > 130))) hit = 1;
      if (!hit && nearWhite && nearWhite[idx] && ((s > 45 && v > 75) || v < 95)) hit = 1;
      rawFill[idx] = hit;
    }

    const clean = (w >= 40 && h >= 20) ? denoiseBinary(rawFill, w, h) : rawFill;
    let px = 0, topPx = 0, botPx = 0;
    const midY = h >> 1;
    const rowCounts = new Int32Array(h);
    const rowRuns = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let prevOn = 0;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        const on = clean[idx] ? 1 : 0;
        if (on && !prevOn) rowRuns[y] += 1;
        prevOn = on;
        if (!on) continue;
        mask[idx] = 1;
        px += 1;
        rowCounts[y] += 1;
        if (y < midY) topPx += 1;
        else botPx += 1;
      }
    }
    // Density band: subtitle text is a concentrated horizontal band; stray
    // mask pixels (avatar edges, game UI) elsewhere must not stretch the
    // bbox or pollute colour stats. Find peak row, expand while rows stay
    // dense (small gaps allowed for two-line subtitles).
    let bandY0 = 0, bandY1 = h - 1, minX = w, maxX = -1;
    let darkVCount = 0, satCount = 0, bandPx = 0;
    const satHues = [];
    if (px > 0) {
      let peakY = 0;
      for (let y = 1; y < h; y++) if (rowCounts[y] > rowCounts[peakY]) peakY = y;
      const thr = Math.max(3, rowCounts[peakY] * 0.06);
      const gapAllow = Math.max(2, Math.round(h * 0.02));
      // Enumerate horizontal bands and pick by area x height: a wide thin
      // game-UI banner must not beat the taller subtitle band.
      const bands = [];
      let cur = null, gap = 0;
      for (let y = 0; y < h; y++) {
        if (rowCounts[y] >= thr) {
          if (!cur) cur = { y0: y, y1: y, area: 0 };
          cur.y1 = y; cur.area += rowCounts[y]; gap = 0;
        } else if (cur && ++gap > gapAllow) { bands.push(cur); cur = null; gap = 0; }
      }
      if (cur) bands.push(cur);
      let bestBand = bands[0] || { y0: peakY, y1: peakY, area: 0 };
      for (const b of bands) {
        const score = b.area * Math.max(1, b.y1 - b.y0 + 1);
        const bestScore = bestBand.area * Math.max(1, bestBand.y1 - bestBand.y0 + 1);
        if (score > bestScore) bestBand = b;
      }
      bandY0 = bestBand.y0; bandY1 = bestBand.y1;
      const colCounts = new Int32Array(w);
      for (let y = bandY0; y <= bandY1; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const idx = row + x;
          if (!clean[idx]) continue;
          colCounts[x] += 1;
        }
      }
      let peakX = 0;
      for (let x = 1; x < w; x++) if (colCounts[x] > colCounts[peakX]) peakX = x;
      const thrX = Math.max(2, colCounts[peakX] * 0.08);
      const gapAllowX = Math.max(3, Math.round(w * 0.03));
      minX = peakX; maxX = peakX;
      gap = 0;
      for (let x = peakX - 1; x >= 0; x--) {
        if (colCounts[x] >= thrX) { minX = x; gap = 0; }
        else if (++gap > gapAllowX) break;
      }
      gap = 0;
      for (let x = peakX + 1; x < w; x++) {
        if (colCounts[x] >= thrX) { maxX = x; gap = 0; }
        else if (++gap > gapAllowX) break;
      }
    }

    if (px > 0 && maxX >= minX) {
      for (let y = bandY0; y <= bandY1; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          const idx = row + x;
          if (!clean[idx]) continue;
          // Interior only: background pixels hugging the white outline
          // would otherwise dominate the hue median.
          let nb = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx >= 0 && nx < w && ny >= 0 && ny < h && clean[ny * w + nx]) nb += 1;
          }
          if (nb < 7) continue;
          bandPx += 1;
          if (V[idx] < 90) darkVCount += 1;
          if (S[idx] > 75) { satCount += 1; satHues.push(H[idx]); }
        }
      }
    }
    // Exact port of local GPU `classify_color(fill_mask, hsv)`
    let color = "WHITE";
    if (bandPx >= Math.max(10, Math.round(total * 0.0002))) {
      if (darkVCount / bandPx > 0.55) {
        color = "DARK";
      } else if (satCount / bandPx < 0.28 || !satHues.length) {
        color = "WHITE";
      } else {
        satHues.sort((a, b) => a - b);
        const medH = satHues[satHues.length >> 1];
        if (medH <= 10 || medH >= 170) color = "RED";
        else if (medH <= 20) color = "ORANGE";
        else if (medH <= 42) color = "YELLOW";
        else if (medH <= 85) color = "GREEN";
        else if (medH <= 105) color = "CYAN";
        else if (medH <= 124) color = "BLUE";
        else if (medH <= 150) color = "PURPLE";
        else color = "PINK";
      }
    }

    // Dedicated subtitle-band bbox detector (does NOT affect colour stats above).
    // Uses horizontal stroke transitions (rowRuns) so actual multi-character text
    // beats tall anime avatar/background regions in full-frame vertical videos,
    // and never rewards oversized bands by multiplying by band height.
    let bboxLocal = null;
    let subScore = 0;
    if (px > 0) {
      const rowTextW = new Float32Array(h);
      let peakTW = 0;
      for (let y = 0; y < h; y++) {
        if (!rowCounts[y]) continue;
        const runs = rowRuns[y];
        const runFactor = runs >= 4 ? Math.min(14, runs) : runs * 0.25;
        const tw = rowCounts[y] * runFactor;
        rowTextW[y] = tw;
        if (tw > peakTW) peakTW = tw;
      }

      const maxBandH = Math.max(24, Math.round(h * 0.30));
      const minBandH = Math.max(4, Math.round(h * 0.015));

      const collectBands = (yStart, yEnd, thrVal, gapMax) => {
        const out = [];
        let c = null, g = 0;
        for (let y = yStart; y <= yEnd; y++) {
          if (rowTextW[y] >= thrVal) {
            if (!c) c = { y0: y, y1: y, weight: 0, runsSum: 0 };
            c.y1 = y;
            c.weight += rowTextW[y];
            c.runsSum += rowRuns[y];
            g = 0;
          } else if (c && ++g > gapMax) {
            out.push(c);
            c = null;
            g = 0;
          }
        }
        if (c) out.push(c);
        return out;
      };

      const rawBands = peakTW > 0
        ? collectBands(0, h - 1, Math.max(20, peakTW * 0.14), Math.max(2, Math.round(h * 0.02)))
        : [];

      const candBands = [];
      for (const b of rawBands) {
        const bh = b.y1 - b.y0 + 1;
        if (bh <= maxBandH) {
          candBands.push(b);
          continue;
        }
        // Oversized band (merged with avatar/UI): peel off dense text core at higher threshold
        let locPeak = 0;
        for (let y = b.y0; y <= b.y1; y++) if (rowTextW[y] > locPeak) locPeak = rowTextW[y];
        const peeled = collectBands(b.y0, b.y1, Math.max(24, locPeak * 0.32), Math.max(1, Math.round(h * 0.014)));
        let added = false;
        for (const pb of peeled) {
          if ((pb.y1 - pb.y0 + 1) <= maxBandH) {
            candBands.push(pb);
            added = true;
          }
        }
        if (!added) {
          // Sliding compact window fallback of height maxBandH inside the oversized band
          let winSum = 0, bestSum = -1, bestY0 = b.y0;
          for (let y = b.y0; y <= b.y1; y++) {
            winSum += rowTextW[y];
            if (y - b.y0 >= maxBandH) winSum -= rowTextW[y - maxBandH];
            if (y - b.y0 + 1 >= maxBandH && winSum > bestSum) {
              bestSum = winSum;
              bestY0 = y - maxBandH + 1;
            }
          }
          let wy0 = bestY0, wy1 = Math.min(b.y1, bestY0 + maxBandH - 1);
          const trimThr = Math.max(16, locPeak * 0.22);
          while (wy0 < wy1 && rowTextW[wy0] < trimThr) wy0++;
          while (wy1 > wy0 && rowTextW[wy1] < trimThr) wy1--;
          let wSum = 0, rSum = 0;
          for (let y = wy0; y <= wy1; y++) { wSum += rowTextW[y]; rSum += rowRuns[y]; }
          candBands.push({ y0: wy0, y1: wy1, weight: wSum, runsSum: rSum });
        }
      }

      let bestSub = null;
      let bestSubScore = -1;
      for (const b of candBands) {
        const bh = Math.max(1, b.y1 - b.y0 + 1);
        const avgRuns = b.runsSum / bh;
        const hBonus = bh >= minBandH ? 1.0 : 0.25;
        const sc = (b.weight * Math.sqrt(Math.max(1, avgRuns)) * hBonus) / Math.pow(bh, 0.35);
        if (sc > bestSubScore) { bestSubScore = sc; bestSub = b; }
      }

      if (bestSub) {
        subScore = bestSubScore;
        const sy0 = bestSub.y0, sy1 = bestSub.y1;
        const sColCounts = new Int32Array(w);
        let sPeakX = 0;
        for (let y = sy0; y <= sy1; y++) {
          const row = y * w;
          for (let x = 0; x < w; x++) {
            if (!clean[row + x]) continue;
            sColCounts[x] += 1;
            if (sColCounts[x] > sColCounts[sPeakX]) sPeakX = x;
          }
        }
        const sThrX = Math.max(2, Math.floor(sColCounts[sPeakX] * 0.08));
        const sGapX = Math.max(4, Math.round(w * 0.05));
        let sx0 = sPeakX, sx1 = sPeakX, gx = 0;
        for (let x = sPeakX - 1; x >= 0; x--) {
          if (sColCounts[x] >= sThrX) { sx0 = x; gx = 0; }
          else if (++gx > sGapX) break;
        }
        gx = 0;
        for (let x = sPeakX + 1; x < w; x++) {
          if (sColCounts[x] >= sThrX) { sx1 = x; gx = 0; }
          else if (++gx > sGapX) break;
        }
        if (sx1 >= sx0) bboxLocal = [sx0, sy0, sx1 + 1, sy1 + 1];
      } else if (maxX >= minX) {
        bboxLocal = [minX, bandY0, maxX + 1, bandY1 + 1];
      }
    }
    return { mask, px, fgCount: px, edgeCount: px, topPx, botPx, total, color, bboxLocal, subScore };
  }

  function computeMaskIoU(maskA, maskB) {
    if (!maskA || !maskB || maskA.length !== maskB.length) return 0;
    let inter = 0, uni = 0;
    for (let i = 0; i < maskA.length; i++) {
      const a = maskA[i], b = maskB[i];
      if (a && b) { inter += 1; uni += 1; }
      else if (a || b) { uni += 1; }
    }
    return uni > 0 ? inter / uni : 0;
  }

  function computeFrameChange(prevData, prevMaskObj, curData, curMaskObj) {
    const rawDiff = pixelDiffRatio(prevData, curData);
    const iou = (prevMaskObj && curMaskObj) ? computeMaskIoU(prevMaskObj.mask, curMaskObj.mask) : 0;
    return { rawDiff, iou, maskXorRatio: 1 - iou };
  }

  function classifyColorFromData(data, w, h) {
    if (!data || !data.length) return "WHITE";
    const ww = w || Math.max(1, Math.round(Math.sqrt(data.length / 4)));
    const hh = h || Math.max(1, Math.floor((data.length / 4) / ww));
    return extractTextMask(data, ww, hh, "auto", 1760).color;
  }

  // ---------------------------------------------------------------------------
  // mergeDuplicateEvents: merge adjacent identical / typewriter-prefix subtitles
  // ---------------------------------------------------------------------------
  function normMergeText(t) {
    return String(t || "").replace(/\\N/gi, "").trim().toLowerCase().replace(/[\s・….。、！？!?ー～~「」『』【】()（）"'‘’“”,.:;·\-—]+/g, "");
  }

  function textDiceSim(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const counts = new Map();
    for (let i = 0; i < a.length - 1; i++) { const bg = a.slice(i, i + 2); counts.set(bg, (counts.get(bg) || 0) + 1); }
    let inter = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const bg = b.slice(i, i + 2); const c = counts.get(bg) || 0;
      if (c > 0) { inter += 1; counts.set(bg, c - 1); }
    }
    return (2 * inter) / ((a.length - 1) + (b.length - 1));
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

  function isPlausibleSubBbox(b) {
    if (!validBbox(b)) return false;
    const bh = Number(b[3]) - Number(b[1]);
    return bh >= 14 && bh <= 380;
  }

  function pickBetterBbox(prev, cur, curIsClean) {
    const pb = prev.bbox, cb = cur.bbox;
    if (!validBbox(cb)) return pb;
    if (!validBbox(pb)) return cb.map((v) => Math.round(Number(v)));
    const pOk = isPlausibleSubBbox(pb), cOk = isPlausibleSubBbox(cb);
    if (cOk && !pOk) return cb.map((v) => Math.round(Number(v)));
    if (pOk && !cOk) return pb.map((v) => Math.round(Number(v)));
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
      if (gap <= Math.max(gapLimit, 0.85)) {
        const pJa = String(prev.ja || "").trim();
        const cJa = String(cur.ja || "").trim();
        const pZh = String(prev.zh || "").trim();
        const cZh = String(cur.zh || "").trim();
        const npJa = normMergeText(pJa), ncJa = normMergeText(cJa);
        const npZh = normMergeText(pZh), ncZh = normMergeText(cZh);
        const sameJa = Boolean(npJa && npJa === ncJa);
        const sameZh = Boolean(npZh && npZh === ncZh);
        const containJa = Boolean(npJa && ncJa && Math.min(npJa.length, ncJa.length) >= 2 && (ncJa.includes(npJa) || npJa.includes(ncJa)));
        const containZh = Boolean(npZh && ncZh && Math.min(npZh.length, ncZh.length) >= 2 && (ncZh.includes(npZh) || npZh.includes(ncZh)));
        const simJa = (npJa && ncJa && Math.min(npJa.length, ncJa.length) >= 3) ? textDiceSim(npJa, ncJa) : 0;
        const simZh = (npZh && ncZh && Math.min(npZh.length, ncZh.length) >= 3) ? textDiceSim(npZh, ncZh) : 0;
        const exactHit = sameJa || sameZh;
        const nearHit = gap <= gapLimit && (containJa || containZh || simJa >= 0.72 || simZh >= 0.72);
        if (exactHit || nearHit) {
          prev.end = Math.round(Math.max(Number(prev.end || 0), Number(cur.end || 0)) * 100) / 100;
          if (cJa.length > pJa.length) prev.ja = cJa;
          if (cZh.length > pZh.length) prev.zh = cZh;
          const pSc = Number(prev.ocr_score || 0) || 0;
          const cSc = Number(cur.ocr_score || 0) || 0;
          const curClean = !cur.warning;
          const better = pickBetterBbox(prev, cur, curClean);
          if (better !== undefined) prev.bbox = better;
          if (cur.font_style) prev.font_style = cur.font_style;
          if (cur.pri_color && (!prev.pri_color || cZh.length > pZh.length)) prev.pri_color = cur.pri_color;
          if (cur.out_color && (!prev.out_color || cZh.length > pZh.length)) prev.out_color = cur.out_color;
          if (Array.isArray(cur.spans) && cur.spans.length >= 2 && cZh.length >= pZh.length) prev.spans = cur.spans;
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

  function seekVideo(video, t, timeoutMs) {
    if (!video || (!video.currentSrc && !video.src && Number(video.readyState || 0) === 0)) {
      return Promise.reject(new Error("视频源不可用"));
    }
    const dur = Number(video.duration || 0);
    const maxT = dur > 0.05 ? dur - 0.02 : Math.max(0.001, t);
    const targetT = Math.min(Math.max(0.001, Number(t || 0)), maxT);
    if (Math.abs(Number(video.currentTime || 0) - targetT) < 0.002 && Number(video.readyState || 0) >= 2) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      let done = false;
      const ms = Math.max(300, Number(timeoutMs || 6000));
      const timer = setTimeout(() => finish(false), ms);
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener("seeked", onSeeked);
        video.removeEventListener("error", onErr);
        if (ok) resolve(); else reject(new Error("视频跳帧失败"));
      };
      const onSeeked = () => finish(true);
      const onErr = () => finish(false);
      video.addEventListener("seeked", onSeeked, { once: true });
      video.addEventListener("error", onErr, { once: true });
      try { video.currentTime = targetT; } catch (_) { finish(false); }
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
    const first = crops[0];
    const aspect = Math.max(0.2, first.width / Math.max(1, first.height));
    // Adaptive row size: vertical video gets a narrow-but-tall row so the text
    // stays large when the vision model downscales the sheet (no huge black bars).
    let rowH = 360;
    let rowW = Math.round((rowH - 4) * aspect);
    if (rowW < 560) {
      rowH = Math.min(760, Math.round(564 / aspect));
      rowW = Math.round((rowH - 4) * aspect);
    }
    if (rowW > 1400) {
      rowW = 1400;
      rowH = Math.max(120, Math.min(360, Math.round(rowW / aspect)));
    }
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

    const scanFps = Math.max(1, Math.min(10, Number(scanCfg.scan_fps || 5)));
    const highPrecision = scanFps > 5;
    // Both Default (5fps) and High Precision (10) lock coarse segmentation to 5fps so
    // subtitle counts stay 1:1 identical; High Precision adds 4-step binary boundary
    // refinement (~±0.02s) only at subtitle transitions.
    const coarseFps = highPrecision ? 5 : Math.max(2, scanFps);
    const minSubDur = Math.max(0.08, Number(scanCfg.min_sub_duration || 0.25));
    const diffThr = scanCfg.diff_threshold === undefined ? 0.035 : Math.max(0.005, Math.min(0.25, Number(scanCfg.diff_threshold)));
    const scanMode = String(scanCfg.scan_mode || "auto");
    const skipBlank = scanCfg.skip_blank !== false && scanCfg.ocr_mode !== "scan_only";
    const maxSegDur = Math.max(3.0, Number(scanCfg.max_seg_duration || 8.0));
    const dt = 1 / coarseFps;
    // Mask XOR threshold tracks diffThr so sensitivity preset / threshold slider work seamlessly
    const maskXorThr = Math.max(0.16, Math.min(0.48, diffThr * 7.5));

    const video = o.video_element || await loadHiddenVideo(src);
    try { if (video.pause) video.pause(); } catch (_) {}
    const w = video.videoWidth || 1920;
    const h = video.videoHeight || 1080;
    const duration = Number(video.duration || 0);
    const roiBoxes = resolveRois(scanCfg, w, h);
    const expectedSamples = Math.max(1, Math.round(duration * coarseFps));

    const work = o.makeCanvas ? o.makeCanvas() : document.createElement("canvas");
    const ctx = work.getContext("2d", { willReadFrequently: true });

    const events = [];
    const crops = [];
    const curList = new Array(roiBoxes.length).fill(null);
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

    // Align segmentation thresholds directly with local GPU edition (engine/scanner.py):
    // default diff_threshold=0.035 -> iouThr=0.70; lower diff_threshold -> higher IoU sensitivity
    const iouThr = Math.max(0.55, Math.min(0.84, 0.70 + (0.035 - diffThr) * 3.0));
    // Frame-rate invariant segmentation aligned with local GPU edition:
    // compare against a locked segment anchor (updated only during the initial 0.10s fade-in)
    // and enforce a constant physical minSubDur floor so 2x/5x/10x stay consistent.
    const effIouThr = Math.max(0.28, Math.min(0.58, iouThr - 0.32));
    const anchorLockSec = 0.10;
    const flickerTol = coarseFps >= 4 ? 0.15 : 0;
    const gapTol = Math.max(0.45, dt * 2.2);

    const maskBboxTo1080 = (maskObj, box, diffW, diffH) => {
      if (!maskObj || !maskObj.bboxLocal) return null;
      const [rx0, rx1, ry0, ry1] = box;
      const [mx0, my0, mx1, my1] = maskObj.bboxLocal;
      const rw = Math.max(1, rx1 - rx0), rh = Math.max(1, ry1 - ry0);
      return frameBboxTo1080(
        rx0 + (mx0 * rw) / diffW,
        ry0 + (my0 * rh) / diffH,
        rx0 + (mx1 * rw) / diffW,
        ry0 + (my1 * rh) / diffH,
        w, h
      );
    };

    const startNewSegment = (zi, t, box, maskObj, diffW, diffH) => {
      const [rx0, rx1, ry0, ry1] = box;
      const twoLineThr = Math.max(6, Math.round(maskObj.total * 0.00048));
      const isTwoLine = maskObj.topPx > twoLineThr && maskObj.botPx > twoLineThr;
      curList[zi] = {
        start: t,
        end: Math.min(duration, t + dt),
        lastHitT: t,
        frames: 1,
        mask: maskObj.mask,
        bestPx: maskObj.px,
        bestSubScore: maskObj.subScore || 0,
        bestCrop: makeCrop(box),
        colors: [maskObj.color || "WHITE"],
        twoLineVotes: isTwoLine ? 1 : 0,
        bbox: maskBboxTo1080(maskObj, box, diffW, diffH) || frameBboxTo1080(rx0, ry0, rx1, ry1, w, h),
      };
    };

    const finalizeCur = async (zi) => {
      const cur = curList[zi];
      if (!cur) return;
      curList[zi] = null;
      const segDur = cur.end - cur.start;
      const keepFloor = minSubDur;
      if (segDur >= keepFloor) {
        const id = events.length + 1;
        const color = cur.colors.length
          ? cur.colors.slice().sort((a, b) => cur.colors.filter((x) => x === b).length - cur.colors.filter((x) => x === a).length)[0]
          : "WHITE";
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
          _mask: cur.mask,
        });
        crops.push(cur.bestCrop);
        if (store && o.persist_crops !== false) {
          try { await store.saveCrop(projectId, id, cur.bestCrop.toDataURL("image/jpeg", 0.88)); } catch (_) {}
        }
      }
    };

    let sampled = 0;
    let lastProgTs = 0;
    const tierDesc = highPrecision ? "高精度档（5.0fps 稳定分段 + 逐帧级边界精修）" : `默认档（${coarseFps.toFixed(1)}fps 快速扫描）`;
    onLog(`开始${tierDesc}：${w}x${h} · 时长 ${duration.toFixed(1)} 秒 · ${roiBoxes.length} 个文字扫描区`);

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
        const diffW = Math.min(480, rw);
        const diffH = Math.max(1, Math.round(rh * diffW / rw));
        if (work.width !== diffW || work.height !== diffH) { work.width = diffW; work.height = diffH; }
        ctx.drawImage(video, rx0, ry0, rw, rh, 0, 0, diffW, diffH);
        let frameData = null;
        try { frameData = ctx.getImageData(0, 0, diffW, diffH).data; } catch (_) { frameData = null; }
        if (!frameData) continue;

        const maskObj = extractTextMask(frameData, diffW, diffH, scanMode, rw);
        // Local GPU uses px < 420 on 1760x305 (~0.078% of ROI area); scale proportionally
        const minPx = Math.max(12, Math.round(diffW * diffH * 0.00078));
        if (skipBlank && maskObj.px < minPx) {
          if (curList[zi] && (t - (curList[zi].lastHitT ?? curList[zi].end)) > flickerTol) {
            await finalizeCur(zi);
          }
          continue;
        }

        const cur = curList[zi];
        if (!cur) {
          startNewSegment(zi, t, box, maskObj, diffW, diffH);
          continue;
        }

        const iou = computeMaskIoU(cur.mask, maskObj.mask);
        if (iou >= effIouThr && (t - cur.end) <= gapTol && (cur.end - cur.start) < maxSegDur) {
          // Same subtitle still on screen: extend segment & keep sharpest/fullest crop
          cur.end = Math.min(duration, t + dt);
          cur.lastHitT = t;
          cur.frames += 1;
          const twoLineThr = Math.max(6, Math.round(maskObj.total * 0.00048));
          if (maskObj.topPx > twoLineThr && maskObj.botPx > twoLineThr) cur.twoLineVotes += 1;
          if (cur.colors.length < 60) cur.colors.push(maskObj.color || "WHITE");
          const curBb = maskBboxTo1080(maskObj, box, diffW, diffH);
          const curBbOk = isPlausibleSubBbox(curBb);
          const prevBbOk = isPlausibleSubBbox(cur.bbox);
          if (curBbOk && (!prevBbOk || (maskObj.subScore || 0) >= (cur.bestSubScore || 0))) {
            cur.bbox = curBb;
            cur.bestSubScore = maskObj.subScore || 0;
          }
          if (maskObj.px > cur.bestPx) {
            if (!prevBbOk && !curBbOk && validBbox(curBb)) cur.bbox = curBb;
            cur.bestPx = maskObj.px;
            cur.bestCrop = makeCrop(box);
            if ((t - cur.start) <= anchorLockSec) {
              cur.mask = maskObj.mask;
            }
          }
        } else {
          // Subtitle changed: immediately cut previous segment and start a new one
          await finalizeCur(zi);
          if (ctrl.isCancelled()) break;
          startNewSegment(zi, t, box, maskObj, diffW, diffH);
        }
      }

      const now = Date.now();
      if (now - lastProgTs >= 300 || sampled === expectedSamples) {
        lastProgTs = now;
        const pct = Math.min(58, 2 + (sampled / expectedSamples) * 56);
        onProgress({ pct, stage: "正在抽帧扫描文字区域", detail: `${sampled} / ~${expectedSamples} 帧 · 已切出 ${events.length} 段` });
      }
    }

    for (let zi = 0; zi < roiBoxes.length; zi++) {
      await finalizeCur(zi);
      if (ctrl.isCancelled()) break;
    }

    const cleanupHiddenVideo = () => {
      if (!o.video_element) {
        try { video.pause(); video.removeAttribute("src"); video.load(); video.remove(); } catch (_) {}
      }
    };

    if (ctrl.isCancelled()) {
      for (const ev of events) delete ev._mask;
      cleanupHiddenVideo();
      return { cancelled: true, duration, width: w, height: h, sampled, events: [], sheets: [], count: 0 };
    }

    // Boundary refinement: binary-search each boundary while video is alive,
    // strict per-probe & total timeouts, failure keeps coarse time.
    try {
      if (events.length && highPrecision) {
        const refineThr = Math.max(0.25, effIouThr - 0.08);
        const bsSteps = 4;
        const minSpan = 0.04;
        const probeTimeoutMs = 1500;
        const refineBudgetMs = highPrecision
          ? Math.max(10000, Math.min(25000, events.length * 550))
          : Math.max(8000, Math.min(20000, events.length * 450));
        const refineStartTs = Date.now();
        let consecutiveFails = 0;
        let abortedRefine = false;
        let lastRefineProgTs = 0;
        const lastEndByZone = {};
        onProgress({ pct: 58, stage: "正在细化字幕时间轴", detail: `0 / ${events.length} 段` });
        const probeMask = async (t, zi) => {
          if (ctrl.isCancelled()) return null;
          try { await seekVideo(video, t, probeTimeoutMs); } catch (_) { consecutiveFails += 1; return null; }
          consecutiveFails = 0;
          const box = roiBoxes[zi] || roiBoxes[0];
          const [rx0, rx1, ry0, ry1] = box;
          const rw = Math.max(1, rx1 - rx0), rh = Math.max(1, ry1 - ry0);
          const diffW = Math.min(480, rw);
          const diffH = Math.max(1, Math.round(rh * diffW / rw));
          if (work.width !== diffW || work.height !== diffH) { work.width = diffW; work.height = diffH; }
          try {
            ctx.drawImage(video, rx0, ry0, rw, rh, 0, 0, diffW, diffH);
            const frameData = ctx.getImageData(0, 0, diffW, diffH).data;
            return extractTextMask(frameData, diffW, diffH, scanMode, rw);
          } catch (_) { consecutiveFails += 1; return null; }
        };
        for (let ei = 0; ei < events.length; ei++) {
          const ev = events[ei];
          if (ctrl.isCancelled()) break;
          await ctrl.waitIfPaused();
          if (ctrl.isCancelled()) break;
          if (Date.now() - refineStartTs > refineBudgetMs || consecutiveFails >= 3) { abortedRefine = true; break; }
          if (!ev._mask) {
            const ziSkip = Math.max(0, (ev.zone || 1) - 1);
            lastEndByZone[ziSkip] = Math.max(lastEndByZone[ziSkip] || 0, Number(ev.end || 0));
            continue;
          }
          const zi = Math.max(0, (ev.zone || 1) - 1);
          const origStart = Number(ev.start || 0);
          const origEnd = Number(ev.end || origStart);
          const prevZoneEnd = Number(lastEndByZone[zi] || 0);
          const minKeep = Math.min(0.12, Math.max(0.05, origEnd - origStart));
          const probePresent = async (t) => {
            const m = await probeMask(t, zi);
            if (!m) return null;
            return computeMaskIoU(ev._mask, m.mask) >= refineThr;
          };
          if (origStart > 0) {
            let lo = Math.max(0, prevZoneEnd, origStart - dt);
            let hi = origStart;
            if (hi - lo > minSpan) {
              let ok = true;
              for (let s = 0; s < bsSteps; s++) {
                if (ctrl.isCancelled() || consecutiveFails >= 3 || (Date.now() - refineStartTs > refineBudgetMs)) { ok = false; break; }
                const mid = (lo + hi) / 2;
                const hit = await probePresent(mid);
                if (hit === null) { ok = false; break; }
                if (hit) hi = mid; else lo = mid;
              }
              if (ok) {
                const refinedStart = Math.round(((lo + hi) / 2) * 100) / 100;
                ev.start = Math.max(prevZoneEnd, Math.min(origStart, refinedStart));
              }
            }
          }
          if (origEnd < duration && !ctrl.isCancelled() && consecutiveFails < 3 && (Date.now() - refineStartTs <= refineBudgetMs)) {
            let lo = Math.max(ev.start + 0.05, origEnd - dt);
            let hi = origEnd;
            if (hi - lo > minSpan) {
              let ok = true;
              for (let s = 0; s < bsSteps; s++) {
                if (ctrl.isCancelled() || consecutiveFails >= 3 || (Date.now() - refineStartTs > refineBudgetMs)) { ok = false; break; }
                const mid = (lo + hi) / 2;
                const hit = await probePresent(mid);
                if (hit === null) { ok = false; break; }
                if (hit) lo = mid; else hi = mid;
              }
              if (ok) {
                const refinedEnd = Math.round(((lo + hi) / 2) * 100) / 100;
                ev.end = Math.min(duration, Math.max(ev.start + minKeep, Math.min(origEnd, refinedEnd)));
              }
            }
          }
          if (ev.start < prevZoneEnd) ev.start = prevZoneEnd;
          if (ev.end < ev.start + minKeep) ev.end = Math.min(duration, Math.round((ev.start + minKeep) * 100) / 100);
          lastEndByZone[zi] = ev.end;
          delete ev._mask;
          const now = Date.now();
          if (now - lastRefineProgTs >= 250 || ei === events.length - 1) {
            lastRefineProgTs = now;
            const frac = (ei + 1) / events.length;
            onProgress({ pct: 58 + frac * 1.0, stage: "正在细化字幕时间轴", detail: `${ei + 1} / ${events.length} 段` });
          }
        }
        if (abortedRefine || consecutiveFails >= 3 || (Date.now() - refineStartTs > refineBudgetMs)) {
          onLog("时间轴细化已触发超时/跳帧兜底，剩余片段保留粗扫时间");
        }
      }
    } catch (_) {
      onLog("时间轴细化异常，已自动保留粗扫时间");
    } finally {
      for (const ev of events) delete ev._mask;
      cleanupHiddenVideo();
    }

    if (ctrl.isCancelled()) {
      return { cancelled: true, duration, width: w, height: h, sampled, events: [], sheets: [], count: 0 };
    }

    if (roiBoxes.length > 1 && events.length) {
      const paired = events.map((ev, i) => ({ ev, crop: crops[i] })).sort((a, b) => (a.ev.start - b.ev.start) || (a.ev.zone - b.ev.zone));
      events.length = 0;
      crops.length = 0;
      paired.forEach((p, i) => { p.ev.id = i + 1; events.push(p.ev); crops.push(p.crop); });
    }

    onProgress({ pct: 59, stage: "正在生成字幕编号拼图", detail: `${events.length} 段候选` });
    const sheets = buildContactSheets(events, crops, { encode: o.encode_canvas, makeCanvas: o.makeCanvas, max_rows: scanCfg.sheet_rows || 25 });
    if (store && o.persist_sheets !== false) {
      for (const sh of sheets) {
        try { await store.saveSheet(projectId, sh.name, sh.dataUrl); } catch (_) {}
      }
    }
    onProgress({ pct: 60, stage: "抽帧与拼图完成", detail: `共 ${events.length} 段候选 · ${sheets.length} 张拼图` });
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
    extractTextMask,
    computeFrameChange,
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
