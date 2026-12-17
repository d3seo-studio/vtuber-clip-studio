/* VTuber Clip Studio Pure-Web · ASS / SRT 字幕生成器
 * 1:1 移植自 engine/renderer.py：
 *  - build_ass / buildAssContent
 *  - rgbHexToAss / secToAss / smartWrapZh（>22 字智能折行）
 *  - computeAutoPos（手拖 custom_pos 最高优先；纯视觉模式默认贴合原字幕正上方）
 *  - resolveItemFont（默认统一粗黑体只随原字色；可选仿原字体，禁止幼圆/宋体）
 *  - 92px 多轨防重叠错开
 * 纯原生 JS，无任何构建依赖。
 */
(function (global) {
  "use strict";

  const DEFAULT_PALETTE = {
    YELLOW: ["#FFFFFF", "#D9A400", 72, 7],
    WHITE: ["#FFFFFF", "#141414", 72, 7],
    PINK: ["#FFFFFF", "#EE6496", 74, 7],
    CYAN: ["#FFFFFF", "#38BEDC", 74, 7],
    BLUE: ["#FFFFFF", "#3278DC", 74, 7],
    PURPLE: ["#FFFFFF", "#8C5AD8", 74, 7],
    GREEN: ["#FFFFFF", "#18C028", 74, 7],
    ORANGE: ["#FFFFFF", "#F07810", 74, 7],
    RED: ["#FFFFFF", "#D81818", 76, 7],
    DARK: ["#FFFFFF", "#525A6E", 74, 7],
    BLK_WHT: ["#FFFFFF", "#141414", 76, 7],
    RED_EMP: ["#FFFFFF", "#D81818", 88, 8],
    RED_YEL_EMP: ["#FFFFFF", "#D81818", 86, 8],
    YEL_RED_EMP: ["#FFFFFF", "#D81818", 86, 8],
    YBIG: ["#FFFFFF", "#D9A400", 86, 8],
    WBIG: ["#FFFFFF", "#141414", 86, 8],
  };

  function palette() {
    if (global.VCSCatalog && global.VCSCatalog.BASE_PALETTE) return global.VCSCatalog.BASE_PALETTE;
    return DEFAULT_PALETTE;
  }

  // ---------------------------------------------------------------------------
  // Color & time helpers
  // ---------------------------------------------------------------------------
  function rgbHexToAss(hexRgb) {
    const h = String(hexRgb || "#FFFFFF").replace("#", "").trim();
    const r = (h.slice(0, 2) || "FF").padEnd(2, "0");
    const g = (h.slice(2, 4) || "FF").padEnd(2, "0");
    const b = (h.slice(4, 6) || "FF").padEnd(2, "0");
    return `&H00${b}${g}${r}`.toUpperCase();
  }

  function normalizeHexColor(raw) {
    let h = String(raw || "").trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split("").map((c) => c + c).join("");
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return "";
    return "#" + h.toUpperCase();
  }

  function defaultOutlineFor(pri) {
    const h = normalizeHexColor(pri);
    if (!h) return "#141414";
    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.72 ? "#141414" : "#FFFFFF";
  }


  // ---------------------------------------------------------------------------
  // unifyColors: prototype lesson -- never render per-row free-form hex.
  // Cluster chromatic pri_colors across the whole film by hue (circular
  // delta-H <= 12 on the OpenCV 0..179 scale), snap each cluster to ONE fixed
  // palette colour and rewrite every row in the cluster. Same speaker purple
  // stays one purple all film. Span colours snap to the palette individually.
  // ---------------------------------------------------------------------------
  function hexToHsv(hex) {
    const h = normalizeHexColor(hex);
    if (!h) return null;
    const r = parseInt(h.slice(1, 3), 16) / 255, g = parseInt(h.slice(3, 5), 16) / 255, b = parseInt(h.slice(5, 7), 16) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hue = 0;
    if (d > 0) {
      if (mx === r) hue = 60 * (((g - b) / d) % 6);
      else if (mx === g) hue = 60 * ((b - r) / d + 2);
      else hue = 60 * ((r - g) / d + 4);
    }
    if (hue < 0) hue += 360;
    return { h: hue / 2, s: mx ? (d / mx) * 255 : 0, v: mx * 255 };
  }
  function paletteKeyForHsv(hsv) {
    if (!hsv) return "WHITE";
    if (hsv.v < 95 || (hsv.v < 130 && hsv.s < 90)) return "DARK";
    if (hsv.s < 55) return "WHITE";
    const h = hsv.h;
    if (h <= 10 || h >= 170) return "RED";
    if (h <= 20) return "ORANGE";
    if (h <= 42) return "YELLOW";
    if (h <= 85) return "GREEN";
    if (h <= 105) return "CYAN";
    if (h <= 124) return "BLUE";
    if (h <= 150) return "PURPLE";
    return "PINK";
  }
  function snapColorToPalette(hex) {
    const pal = palette();
    const key = paletteKeyForHsv(hexToHsv(hex));
    const entry = pal[key] || DEFAULT_PALETTE[key] || DEFAULT_PALETTE.WHITE;
    return { key, color: entry[0], outline: entry[1] };
  }
  function unifyColors(items) {
    const list = items || [];
    const chromatic = [];
    const STYLE_HUE = { RED: 0, ORANGE: 15, YELLOW: 30, GREEN: 60, CYAN: 95, BLUE: 112, PURPLE: 137, PINK: 160 };
    for (const it of list) {
      if (!it || it.custom_pri) continue;
      const pri = normalizeHexColor(it.pri_color);
      if (!pri) {
        // Style-only rows (no AI colour) drift too: cluster them by the
        // style key's hue centre alongside pri_color rows.
        const key = String(it.style || "").toUpperCase().replace(/_(1L|2L|BIG)$/, "");
        if (key in STYLE_HUE) chromatic.push({ it, h: STYLE_HUE[key], styleOnly: true });
        continue;
      }
      let hsv = hexToHsv(pri);
      if (!hsv) continue;
      // Idempotent: already-unified rows are white fill + coloured outline;
      // cluster by the outline hue, never wash them back to WHITE.
      if (hsv.s < 55 && hsv.v > 200) {
        const outHsv = hexToHsv(normalizeHexColor(it.out_color));
        if (outHsv && outHsv.s >= 55) hsv = outHsv;
      }
      if (hsv.s < 55 || hsv.v < 95 || (hsv.v < 130 && hsv.s < 90)) {
        const snap = snapColorToPalette(pri);
        it.pri_color = snap.color; it.out_color = snap.outline;
        const suffix = /_(2L|BIG)$/.test(String(it.style || "")) ? String(it.style).match(/_(2L|BIG)$/)[0] : "_1L";
        it.style = snap.key + suffix;
      } else chromatic.push({ it, h: hsv.h });
    }
    chromatic.sort((a, b) => a.h - b.h);
    const clusters = [];
    // Anchor clusters on real AI colours first; style-only rows then join
    // the nearest anchor within delta-H 28 instead of forming stray clusters.
    const anchored = chromatic.filter((c) => !c.styleOnly);
    const styleOnly = chromatic.filter((c) => c.styleOnly);
    for (const c of anchored) {
      let best = null, bestDist = 1e9;
      for (const cl of clusters) {
        const med = cl.hues.slice().sort((a, b) => a - b)[cl.hues.length >> 1];
        let dist = Math.abs(c.h - med); dist = Math.min(dist, 180 - dist);
        if (dist < bestDist) { bestDist = dist; best = cl; }
      }
      if (best && bestDist <= 12) { best.rows.push(c); best.hues.push(c.h); }
      else clusters.push({ rows: [c], hues: [c.h] });
    }
    for (const c of styleOnly) {
      let best = null, bestDist = 1e9;
      for (const cl of clusters) {
        const med = cl.hues.slice().sort((a, b) => a - b)[cl.hues.length >> 1];
        let dist = Math.abs(c.h - med); dist = Math.min(dist, 180 - dist);
        if (dist < bestDist) { bestDist = dist; best = cl; }
      }
      if (best && bestDist <= 28) { best.rows.push(c); }
      else {
        let own = clusters.find((cl) => cl.styleOnlyHue === c.h);
        if (!own) { own = { rows: [], hues: [c.h], styleOnlyHue: c.h }; clusters.push(own); }
        own.rows.push(c);
      }
    }
    // Merge wrap-around clusters (red hues near 0 and 179).
    if (clusters.length >= 2) {
      const first = clusters[0], last = clusters[clusters.length - 1];
      const medF = first.hues.slice().sort((a, b) => a - b)[first.hues.length >> 1];
      const medL = last.hues.slice().sort((a, b) => a - b)[last.hues.length >> 1];
      if (180 - Math.abs(medL - medF) <= 12) {
        first.rows.push(...last.rows); first.hues.push(...last.hues.map((h) => h - 180));
        clusters.pop();
      }
    }
    // Outlier rows drifted far (blue/pink fringe of a purple speaker) form
    // tiny clusters; fold a small cluster into a much larger neighbour
    // within delta-H 24 instead of letting a few rows keep a stray colour.
    for (let i = clusters.length - 1; i >= 0; i--) {
      const cl = clusters[i];
      const medC = cl.hues.slice().sort((a, b) => a - b)[cl.hues.length >> 1];
      let target = null, targetDist = 1e9;
      clusters.forEach((other, j) => {
        if (j === i || other.rows.length < cl.rows.length * 3) return;
        const medO = other.hues.slice().sort((a, b) => a - b)[other.hues.length >> 1];
        let dist = Math.abs(medC - medO); dist = Math.min(dist, 180 - dist);
        if (dist < targetDist) { targetDist = dist; target = other; }
      });
      if (target && targetDist <= 24) {
        target.rows.push(...cl.rows); target.hues.push(...cl.hues);
        clusters.splice(i, 1);
      }
    }
    for (const cl of clusters) {
      const med = cl.hues.slice().sort((a, b) => a - b)[cl.hues.length >> 1];
      const key = paletteKeyForHsv({ h: ((med % 180) + 180) % 180, s: 200, v: 200 });
      const pal = palette();
      const entry = pal[key] || DEFAULT_PALETTE[key] || DEFAULT_PALETTE.WHITE;
      for (const c of cl.rows) {
        c.it.pri_color = entry[0]; c.it.out_color = entry[1];
        const suffix = /_(2L|BIG)$/.test(String(c.it.style || "")) ? String(c.it.style).match(/_(2L|BIG)$/)[0] : "_1L";
        c.it.style = key + suffix;
      }
    }
    for (const it of list) {
      if (!it || !Array.isArray(it.spans)) continue;
      it.spans = it.spans.map((sp) => {
        const snap = snapColorToPalette(sp && (sp.color || sp.pri_color));
        return { text: String((sp && sp.text) || ""), color: "#FFFFFF", outline: snap.outline };
      });
      if (new Set(it.spans.map((s) => s.outline)).size < 2) delete it.spans;
    }
    return list;
  }

  function normalizeSpans(item) {
    const it = item || {};
    if (!Array.isArray(it.spans) || it.spans.length < 2) return null;
    const basePri = normalizeHexColor(it.custom_pri || it.pri_color) || "#FFFFFF";
    const baseOut = normalizeHexColor(it.custom_out || it.out_color) || defaultOutlineFor(basePri);
    const spans = it.spans.map((sp) => {
      const text = String((sp && sp.text) || "");
      const color = normalizeHexColor(sp && (sp.color || sp.pri_color)) || basePri;
      const outline = normalizeHexColor(sp && (sp.outline || sp.out_color)) || defaultOutlineFor(color) || baseOut;
      return { text, color, outline };
    }).filter((sp) => sp.text);
    if (spans.length < 2) return null;
    // Stale spans (zh edited since) must not override the current text.
    const joined = spans.map((sp) => sp.text).join("").replace(/\s+/g, "");
    const zh = String(it.zh || "").replace(/\\N/g, "").replace(/\s+/g, "");
    if (zh && joined !== zh) return null;
    if (new Set(spans.map((sp) => sp.outline)).size < 2 && new Set(spans.map((sp) => sp.color)).size < 2) return null;
    return spans;
  }

  // Wrap multi-colour spans: the \N break lands in the text, never inside a tag.
  function buildSpansAssText(spans) {
    const plain = spans.map((sp) => sp.text).join("");
    let splitAt = -1;
    if (!plain.includes("\n") && Array.from(plain).length > 22) {
      const wrapped = smartWrapZh(plain);
      const idx = wrapped.indexOf("\\N");
      if (idx > 0) {
        const left = wrapped.slice(0, idx).trim();
        if (plain.startsWith(left)) splitAt = left.length;
      }
    }
    let pos = 0, out = "", broke = false;
    for (const sp of spans) {
      const tag = `{\\c${rgbHexToAss(sp.color)}\\3c${rgbHexToAss(sp.outline)}}`;
      let text = sp.text.replace(/\r\n/g, "\\N").replace(/\n/g, "\\N");
      if (splitAt > pos && splitAt < pos + sp.text.length && !broke) {
        const cut = splitAt - pos;
        text = sp.text.slice(0, cut).trimEnd() + "\\N" + sp.text.slice(cut).trimStart();
        broke = true;
      } else if (splitAt === pos && !broke && out) {
        out += "\\N"; broke = true;
      }
      out += tag + text;
      pos += sp.text.length;
    }
    return out;
  }

  function secToAss(t) {
    let cs = Math.round(Math.max(0, Number(t) || 0) * 100);
    const h = Math.floor(cs / 360000);
    cs %= 360000;
    const m = Math.floor(cs / 6000);
    cs %= 6000;
    const s = Math.floor(cs / 100);
    const c = cs % 100;
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
  }

  function secToSrt(t) {
    let ms = Math.round(Math.max(0, Number(t) || 0) * 1000);
    const h = Math.floor(ms / 3600000);
    ms %= 3600000;
    const m = Math.floor(ms / 60000);
    ms %= 60000;
    const s = Math.floor(ms / 1000);
    const r = ms % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
  }

  // ---------------------------------------------------------------------------
  // smartWrapZh: >22 chars auto balanced wrap using \N
  // ---------------------------------------------------------------------------
  function smartWrapZh(text, maxChars) {
    const lim = maxChars === undefined ? 22 : Number(maxChars);
    if (!text) return text;
    const str = String(text);
    if (str.includes("\\N") || str.includes("\n")) return str;
    const s = str.trim();
    // Use Array.from so surrogate pairs (emoji) count as single characters.
    const chars = Array.from(s);
    if (lim <= 0 || chars.length <= lim) return str;
    const n = chars.length;
    const mid = n / 2.0;
    const breakChars = new Set(["，", "。", "！", "？", "、", "…", "；", "：", ",", ".", "!", "?", ";", ":", " "]);
    const candidates = [];
    for (let idx = 0; idx < n; idx++) {
      const ch = chars[idx];
      if (!breakChars.has(ch)) continue;
      const split = ch === " " ? idx : idx + 1;
      if (split >= 1 && split < n) {
        const left = chars.slice(0, split).join("").trim();
        const right = chars.slice(split).join("").trim();
        if (left && right) candidates.push(split);
      }
    }
    const lo = Math.max(1, n - lim);
    const hi = Math.min(n - 1, lim);
    const inRange = candidates.filter((sp) => sp >= lo && sp <= hi);
    const pool = inRange.length ? inRange : candidates;
    if (pool.length) {
      let split = pool[0];
      let best = Math.abs(pool[0] - mid);
      for (let i = 1; i < pool.length; i++) {
        const d = Math.abs(pool[i] - mid);
        if (d < best) { best = d; split = pool[i]; }
      }
      const left = chars.slice(0, split).join("").trim();
      const right = chars.slice(split).join("").trim();
      if (left && right) return left + "\\N" + right;
    }
    const split = Math.max(1, Math.min(n - 1, Math.trunc(mid)));
    return chars.slice(0, split).join("").trim() + "\\N" + chars.slice(split).join("").trim();
  }

  // ---------------------------------------------------------------------------
  // computeAutoPos: manual custom_pos always wins. Otherwise, when
  // auto_follow_pos is on (pure vision mode default), sit just above the
  // original subtitle bbox (1920x1080 coords), smaller font handled by caller.
  // ---------------------------------------------------------------------------
  function computeAutoPos(item, subCfg) {
    const it = item || {};
    const cfg = subCfg || {};
    const cp = it.custom_pos;
    if (Array.isArray(cp) && cp.length === 2) {
      const px = Math.round(Number(cp[0]));
      const py = Math.round(Number(cp[1]));
      if (isFinite(px) && isFinite(py)) {
        return { tag: `\\an2\\pos(${px},${py})`, px, py, an: 2, auto: false, custom: true };
      }
    }
    if (cfg.auto_follow_pos === false) return { tag: "", px: null, py: null, an: 2, auto: false };
    const bb = it.bbox;
    if (Array.isArray(bb) && bb.length === 4) {
      const [x0, y0, x1, y1] = bb.map(Number);
      // Sanity: a bbox taller than 30% of the frame is mask noise (full-frame
      // scan catching avatar/UI edges), not a subtitle. Fall back to the
      // fixed MarginV preset instead of sticking to a bogus box.
      if ([x0, y0, x1, y1].every(isFinite) && x1 > x0 && y1 > y0 && (y1 - y0) <= 380) {
        let cx = Math.round((x0 + x1) / 2);
        cx = Math.abs(cx - 960) <= 120 ? 960 : Math.max(180, Math.min(1740, cx));
        if (y0 < 120) {
          const py = Math.min(1020, Math.round(y1 + 16));
          return { tag: `\\an8\\pos(${cx},${py})`, px: cx, py, an: 8, auto: true };
        }
        const py = Math.round(y0 - 16);
        return { tag: `\\an2\\pos(${cx},${py})`, px: cx, py, an: 2, auto: true };
      }
    }
    return { tag: "", px: null, py: null, an: 2, auto: false };
  }

  // ---------------------------------------------------------------------------
  // Mode gate: only pure vision AI mode (ocr_mode === "vision_api") may switch
  // fonts per row; every other mode uses the single main font.
  // ---------------------------------------------------------------------------
  function isVisionMode(ocrMode) {
    return String(ocrMode === undefined || ocrMode === null ? "" : ocrMode).trim() === "vision_api";
  }

  // Returns a copy of subCfg with mode-based gating applied.
  //  - font_mode "heavy" (default): unified heavy font, colour follows original
  //  - font_mode "match": imitate original style (vision mode only)
  //  - auto_follow_pos defaults on in vision mode; explicit false is respected
  function applyModeGate(subCfg, ocrMode) {
    const out = Object.assign({}, subCfg || {});
    const mode = ocrMode === undefined ? out.ocr_mode : ocrMode;
    if (mode !== undefined && mode !== null && String(mode).trim() !== "") {
      out.ocr_mode = String(mode).trim();
      if (!isVisionMode(mode)) {
        out.auto_match_font = false;
        out.font_mode = "heavy";
        out.auto_follow_pos = false;
      }
    }
    if (out.font_mode !== "match") out.font_mode = "heavy";
    out.auto_match_font = out.font_mode === "match";
    if (out.auto_follow_pos === undefined) out.auto_follow_pos = true;
    return out;
  }

  const BANNED_ROUND = /^(youyuan|kaiti|simkai)$/i;
  const BANNED_SERIF = /^(simsun|nsimsun|fangsong)$/i;

  function resolveBaseFontSize(basePal, subCfg) {
    const palSz = Number((basePal && basePal[2]) || 72);
    const customBase = Number(subCfg && subCfg.font_size);
    if (isFinite(customBase) && customBase >= 12 && customBase <= 240) {
      if (palSz >= 80) return Math.max(12, Math.round(customBase * (palSz / 72)));
      return Math.max(12, Math.round(customBase));
    }
    return palSz;
  }

  function resolveAutoSmallFontSize(basePal, subCfg) {
    const effBase = resolveBaseFontSize(basePal, subCfg);
    const customBase = Number(subCfg && subCfg.font_size);
    const raw = Math.round(effBase * 0.78);
    if (isFinite(customBase) && customBase >= 12 && customBase <= 240) {
      return Math.max(12, Math.min(200, raw));
    }
    return Math.max(44, Math.min(62, raw));
  }

  function resolveItemFont(item, subCfg) {
    const it = item || {};
    const cfg = applyModeGate(subCfg || {});
    if (it.custom_font) return String(it.custom_font);
    if (cfg.font_mode !== "match") return "";
    const heavy = String(cfg.font_name || cfg.font_heavy || "Noto Sans SC Black");
    const fs = String(it.font_style || "").trim().toLowerCase();
    if (fs === "round") {
      const f = String(cfg.font_round || "");
      return (!f || BANNED_ROUND.test(f)) ? "Microsoft YaHei Bold" : f;
    }
    if (fs === "serif") {
      const f = String(cfg.font_serif || "");
      return (!f || BANNED_SERIF.test(f)) ? heavy : f;
    }
    if (fs === "heavy") return heavy;
    return "";
  }

  // ---------------------------------------------------------------------------
  // buildAssContent: mirrors engine/renderer.py::build_ass
  // ---------------------------------------------------------------------------
  function buildAssContent(subs, subCfg, title) {
    const cfg = applyModeGate(subCfg || {});
    if (isVisionMode(cfg.ocr_mode)) unifyColors(subs || []);
    const pal = palette();
    const fontName = cfg.font_name || "Noto Sans SC Black";
    const playResX = Math.trunc(Number(cfg.play_res_x || 1920)) || 1920;
    const playResY = Math.trunc(Number(cfg.play_res_y || 1080)) || 1080;
    // Font/margins were designed on a 1920-wide canvas; scale by width so
    // vertical video does not blow the subtitle up to fill the frame.
    const resScale = playResX / 1920;
    const fontResScale = playResY / 1080;
    const fontScale = (Number(cfg.font_scale || 1.0) || 1.0) * fontResScale;
    const ml = Math.trunc(Number(cfg.margin_l === undefined ? 80 : cfg.margin_l) * resScale);
    const mr = Math.trunc(Number(cfg.margin_r === undefined ? 80 : cfg.margin_r) * resScale);
    const mv1 = Math.trunc(Number(cfg.mv1 === undefined ? 165 : cfg.mv1) * resScale);
    const mv2 = Math.trunc(Number(cfg.mv2 === undefined ? 315 : cfg.mv2) * resScale);
    const mvBig = Math.trunc(Number(cfg.mv_big === undefined ? 230 : cfg.mv_big) * resScale);

    const lines = [
      "[Script Info]",
      `Title: ${title || "VTuber Clip Studio"}`,
      "ScriptType: v4.00+",
      `PlayResX: ${playResX}`,
      `PlayResY: ${playResY}`,
      "ScaledBorderAndShadow: yes",
      "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, " +
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, " +
        "Alignment, MarginL, MarginR, MarginV, Encoding",
    ];
    const paletteKeys = Object.keys(pal);
    for (const name of paletteKeys) {
      const [pri, outC, sz, ow] = pal[name];
      const effSz = resolveBaseFontSize(pal[name], cfg);
      const scaledSz = Math.max(12, Math.round(effSz * fontScale));
      for (const [suffix, mv] of [["1L", mv1], ["2L", mv2], ["BIG", mvBig]]) {
        lines.push(
          `Style: ${name}_${suffix},${fontName},${scaledSz},${rgbHexToAss(pri)},&H000000FF,` +
            `${rgbHexToAss(outC)},&H64000000,-1,0,0,0,100,100,0,0,1,${ow},0,2,${ml},${mr},${mv},1`
        );
      }
    }
    lines.push("", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text");

    const validStyles = new Set();
    for (const n of paletteKeys) for (const s of ["1L", "2L", "BIG"]) validStyles.add(`${n}_${s}`);

    const placed = [];
    const sorted = (subs || []).slice().sort((a, b) => Number(a.start || 0) - Number(b.start || 0));
    for (const item of sorted) {
      const zh = String(item.zh || "").trim();
      if (!zh) continue;
      let start = Number(item.start || 0);
      let end = Number(item.end === undefined ? start + 1.0 : item.end);
      if (end <= start) end = start + 0.5;

      let style = String(item.style || "WHITE_1L").trim().toUpperCase();
      if (!validStyles.has(style)) {
        const base = style.split("_")[0];
        const nLines = Math.trunc(Number(item.lines || 1));
        const cand = `${base}_${nLines >= 2 ? "2L" : "1L"}`;
        style = validStyles.has(cand) ? cand : (nLines >= 2 ? "WHITE_2L" : "WHITE_1L");
      }

      let mvOverride = Math.trunc(Number(item.margin_v || 0));
      const overrides = [];
      const autoFont = resolveItemFont(item, cfg);
      if (autoFont) overrides.push(`\\fn${autoFont}`);
      const pos = computeAutoPos(item, cfg);
      const baseStyleKey = style.replace(/_(1L|2L|BIG)$/, "");
      const basePal = pal[baseStyleKey] || pal.WHITE || ["#FFFFFF", "#141414", 72, 7];
      if (item.custom_size) {
        overrides.push(`\\fs${Math.max(12, Math.round(Number(item.custom_size) * fontScale))}`);
      } else if (pos.auto) {
        // Auto-fit rows sit above the original: one size smaller, thinner outline.
        const smallSz = resolveAutoSmallFontSize(basePal, cfg);
        overrides.push(`\\fs${Math.max(12, Math.round(smallSz * fontScale))}`);
        const bord = Math.max(2, Math.round(Math.max(5, Math.min(6, Number(basePal[3] || 7) * 0.78)) * fontResScale));
        overrides.push(`\\bord${bord}`);
      }
      const spans = normalizeSpans(item);
      if (!spans) {
        const pri = normalizeHexColor(item.custom_pri || item.pri_color);
        const outC = normalizeHexColor(item.custom_out || item.out_color) || (pri ? defaultOutlineFor(pri) : "");
        if (pri) overrides.push(`\\c${rgbHexToAss(pri)}`);
        if (outC && (item.custom_out || item.out_color || pri)) overrides.push(`\\3c${rgbHexToAss(outC)}`);
      }

      let posTag = pos.tag;
      let styleMv;
      if (style.endsWith("_2L")) styleMv = mv2;
      else if (style.endsWith("_BIG")) styleMv = mvBig;
      else styleMv = mv1;

      let cx, curPy, usingPos;
      if (pos.px !== null && pos.py !== null) {
        cx = pos.px;
        curPy = pos.py;
        usingPos = true;
      } else {
        cx = 960;
        const effMv = mvOverride > 0 ? mvOverride : styleMv;
        curPy = Math.trunc(1080 - effMv);
        usingPos = false;
      }

      const collides = (testPy) => {
        for (const p of placed) {
          if (start < p.end && end > p.start && Math.abs(cx - p.cx) < 420 && Math.abs(testPy - p.py) < 92) {
            return true;
          }
        }
        return false;
      };

      if (collides(curPy)) {
        let moved = false;
        let candPy = curPy - 92;
        while (candPy >= 80) {
          if (!collides(candPy)) { curPy = Math.trunc(candPy); moved = true; break; }
          candPy -= 92;
        }
        if (!moved) {
          candPy = curPy + 92;
          while (candPy <= 990) {
            if (!collides(candPy)) { curPy = Math.trunc(candPy); moved = true; break; }
            candPy += 92;
          }
        }
        if (!moved) curPy = Math.trunc(Math.max(80, Math.min(990, curPy - 92)));
        if (!usingPos) usingPos = true;
      }

      if (usingPos) {
        // Design coords are 1920x1080; scale into the actual PlayRes canvas.
        const outPx = Math.round(cx * resScale);
        const outPy = Math.round(curPy * (playResY / 1080));
        overrides.push(`\\an${pos.an || 2}\\pos(${outPx},${outPy})`);
        mvOverride = 0;
      } else {
        const origMv = mvOverride > 0 ? mvOverride : styleMv;
        if (curPy !== Math.trunc(1080 - origMv)) {
          // Bottom rows staggered upward by the 92px anti-overlap rule keep
          // bottom alignment and just increase MarginV instead of emitting \pos.
          mvOverride = Math.max(0, Math.trunc(1080 - curPy));
        }
      }
      placed.push({ start, end, cx, py: curPy });

      const prefix = overrides.length ? `{${overrides.join("")}}` : "";
      const wrapped = spans ? buildSpansAssText(spans)
        : smartWrapZh(zh).replace(/\r\n/g, "\\N").replace(/\n/g, "\\N");
      const zhClean = prefix + wrapped;
      lines.push(`Dialogue: 0,${secToAss(start)},${secToAss(end)},${style},,0,0,${mvOverride},,${zhClean}`);
    }

    return lines.join("\n") + "\n";
  }

  // ---------------------------------------------------------------------------
  // SRT export
  // ---------------------------------------------------------------------------
  function buildSrtContent(subs) {
    const sorted = (subs || []).slice().sort((a, b) => Number(a.start || 0) - Number(b.start || 0));
    const out = [];
    let idx = 0;
    for (const item of sorted) {
      const zh = String(item.zh || "").trim();
      if (!zh) continue;
      idx += 1;
      const start = Number(item.start || 0);
      let end = Number(item.end === undefined ? start + 1.0 : item.end);
      if (end <= start) end = start + 0.5;
      const text = zh.replace(/\\N/g, "\r\n");
      out.push(`${idx}\r\n${secToSrt(start)} --> ${secToSrt(end)}\r\n${text}\r\n`);
    }
    return out.join("\r\n");
  }

  // Compute effective preview layout for a list of active subs (same 92px stagger).
  function layoutActiveSubs(activeSubs, subCfg) {
    const cfg = applyModeGate(subCfg || {});
    const mv1 = cfg.mv1 === undefined ? 165 : Number(cfg.mv1);
    const mv2 = cfg.mv2 === undefined ? 315 : Number(cfg.mv2);
    const mvBig = cfg.mv_big === undefined ? 230 : Number(cfg.mv_big);
    const placed = [];
    const out = [];
    for (const active of activeSubs || []) {
      const st = String(active.style || "WHITE_1L").toUpperCase();
      const pos = computeAutoPos(active, cfg);
      let posMode = "";
      let cx = 960, cy, an = 2;
      if (pos.px !== null && pos.py !== null) {
        cx = pos.px; cy = pos.py; an = pos.an;
        posMode = pos.custom ? "custom" : "auto";
      } else {
        const mv = st.endsWith("_2L") ? mv2 : st.endsWith("_BIG") ? mvBig : mv1;
        cy = Math.trunc(1080 - mv);
      }
      const collides = (testPy) => placed.some((p) => Math.abs(cx - p.cx) < 420 && Math.abs(testPy - p.py) < 92);
      if (collides(cy)) {
        let moved = false;
        let cand = cy - 92;
        while (cand >= 80) { if (!collides(cand)) { cy = cand; moved = true; break; } cand -= 92; }
        if (!moved) { cand = cy + 92; while (cand <= 990) { if (!collides(cand)) { cy = cand; moved = true; break; } cand += 92; } }
        if (!moved) cy = Math.max(80, Math.min(990, cy - 92));
        if (!posMode) { posMode = "stagger"; an = 2; cx = 960; }
      }
      placed.push({ cx, py: cy });
      const pal = palette();
      const baseKey = String(active.style || "WHITE_1L").toUpperCase().replace(/_(1L|2L|BIG)$/, "");
      const basePal = pal[baseKey] || pal.WHITE || ["#FFFFFF", "#141414", 72, 7];
      const autoFit = posMode === "auto" && !active.custom_size;
      out.push({
        sub: active, cx, py: cy, an, posMode, font: resolveItemFont(active, cfg),
        fontSize: active.custom_size ? Number(active.custom_size)
          : autoFit ? resolveAutoSmallFontSize(basePal, cfg) : resolveBaseFontSize(basePal, cfg),
        outlineWidth: autoFit ? Math.max(5, Math.min(6, Number(basePal[3] || 7) * 0.78)) : Number(basePal[3] || 7),
        spans: normalizeSpans(active),
      });
    }
    return out;
  }

  const AssBuilder = {
    DEFAULT_PALETTE,
    rgbHexToAss,
    secToAss,
    secToSrt,
    smartWrapZh,
    normalizeHexColor,
    defaultOutlineFor,
    normalizeSpans,
    buildSpansAssText,
    computeAutoPos,
    isVisionMode,
    applyModeGate,
    resolveBaseFontSize,
    resolveAutoSmallFontSize,
    resolveItemFont,
    buildAssContent,
    buildSrtContent,
    layoutActiveSubs,
    unifyColors,
    snapColorToPalette,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = AssBuilder;
  global.VCSAss = AssBuilder;
})(typeof window !== "undefined" ? window : globalThis);
