/* VTuber Clip Studio · 纯浏览器 AI 流水线
 * 1) 纯视觉 AI 识字与翻译
 * 2) AI 语音听译
 * 3) AI 批量翻译、全片润色与投稿素材 5 件套
 * 4) 视觉 AI 复核可疑行
 * 5) 雷达 B 站防撞车语义查重
 */
(function (global) {
  "use strict";

  const FONT_STYLES = ["heavy", "round", "serif"];
  const ASR_MAX_BYTES = 18 * 1024 * 1024;

  function storage() {
    return global.VCSStorage || null;
  }

  function proxy() {
    return global.VCSProxy || null;
  }

  function formatGlossary(cfg) {
    const items = ((cfg && cfg.glossary) || [])
      .filter((g) => g && String(g.ja || "").trim())
      .map((g) => ({ ja: String(g.ja).trim(), zh: String(g.zh || "").trim() }));
    // Hidden built-in name table from the VTuber catalog (Bilibili Chinese names).
    // User entries win on conflicts; this list is never shown in the UI.
    const C = global.VCSCatalog || {};
    const seen = new Set(items.map((g) => g.ja));
    const hidden = [];
    for (const m of C.BUILTIN_CATALOG || []) {
      const zh = (C.NAME_ZH && C.NAME_ZH[m.id]) || m.cn || "";
      if (!zh) continue;
      for (const alias of m.aliases || []) {
        const ja = String(alias || "").trim();
        if (!ja || ja === zh || seen.has(ja)) continue;
        seen.add(ja);
        hidden.push({ ja, zh: (C.NAME_SHORT_ZH && C.NAME_SHORT_ZH[ja]) || (C.NAME_NICK_ZH && C.NAME_NICK_ZH[ja]) || zh });
      }
    }
    for (const [ja, zh] of Object.entries(C.NAME_NICK_ZH || {})) {
      if (seen.has(ja)) continue;
      seen.add(ja);
      hidden.push({ ja, zh });
    }
    const all = items.concat(hidden);
    if (!all.length) return "（无特殊词表）";
    return "（人名/外号按表译：外号保持外号形式，不要展开成本名，不要按字面直译）\n" +
      all.map((g) => `- ${g.ja} → ${g.zh}`).join("\n");
  }

  function normalizeFontStyle(raw) {
    const s = String(raw || "").trim().toLowerCase();
    for (const cand of FONT_STYLES) if (s.includes(cand)) return cand;
    return "heavy";
  }


  function normalizeHexColor(raw) {
    let h = String(raw || "").trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split("").map((c) => c + c).join("");
    return /^[0-9a-fA-F]{6}$/.test(h) ? "#" + h.toUpperCase() : "";
  }

  function defaultOutlineFor(pri) {
    const h = normalizeHexColor(pri);
    if (!h) return "#141414";
    const lum = (0.299 * parseInt(h.slice(1, 3), 16) + 0.587 * parseInt(h.slice(3, 5), 16) + 0.114 * parseInt(h.slice(5, 7), 16)) / 255;
    return lum > 0.72 ? "#141414" : "#FFFFFF";
  }

  function normalizeSpans(raw, zh) {
    let arr = raw;
    if (typeof arr === "string") {
      const t = arr.trim();
      if (!t || t === "-" || t === "[]") return null;
      try { arr = JSON.parse(t); } catch (_) { return null; }
    }
    if (!Array.isArray(arr) || arr.length < 2) return null;
    const spans = arr.map((sp) => {
      const text = String((sp && sp.text) || "");
      const color = normalizeHexColor(sp && (sp.color || sp.pri_color)) || "#FFFFFF";
      const outline = normalizeHexColor(sp && (sp.outline || sp.out_color)) || defaultOutlineFor(color);
      return { text, color, outline };
    }).filter((sp) => sp.text);
    if (spans.length < 2 || new Set(spans.map((sp) => sp.color)).size < 2) return null;
    const joined = spans.map((sp) => sp.text).join("").replace(/\s+/g, "");
    const want = String(zh || "").replace(/\\N/g, "").replace(/\s+/g, "");
    if (want && joined !== want) return null;
    return spans;
  }

  const COLOR_PROMPT =
    "同时精确识别每条原字幕的主色与描边色：第 5 列 pri_color、第 6 列 out_color，均写 #RRGGBB（白字配黑边 #141414，彩字/深色字配白边 #FFFFFF，按画面实际颜色估，不要只写颜色名）。" +
    "如果一句话内有 2 种及以上字色（前半句白字后半句红/黄强调、双人同屏不同色等），第 7 列输出分段 JSON 数组，text 是中文翻译的对应片段、各段拼起来必须等于第 3 列中文：" +
    '[{"text":"前半句","color":"#FFFFFF","outline":"#141414"},{"text":"后半句","color":"#B42838","outline":"#FFFFFF"}]；单色句第 7 列写 -。\n';

  function parseVisionRowsEx(content) {
    const parsed = {};
    for (const rawLine of String(content || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("```")) continue;
      if (/^[\|\-\:\s]+$/.test(line)) continue;
      let parts = [];
      if (line.includes("\t")) {
        parts = line.split("\t").map((p) => p.trim());
      } else if (line.includes("|")) {
        const cells = line.replace(/^\|+|\|+$/g, "").split("|").map((c) => c.trim());
        if (cells.length >= 2) parts = cells;
      } else if (line.includes("=>") || line.includes("->")) {
        const sep = line.includes("=>") ? "=>" : "->";
        const idx = line.indexOf(sep);
        const left = line.slice(0, idx).trim();
        const right = line.slice(idx + sep.length).trim();
        const mLeft = left.match(/^#?(\d+)\s+(.+)$/);
        if (mLeft) parts = [mLeft[1], mLeft[2].trim(), right];
      } else {
        const mSp = line.match(/^#?(\d+)\s{2,}(.+)$/);
        if (mSp) {
          const rest = mSp[2].trim().split(/\s{2,}/).map((x) => x.trim()).filter(Boolean);
          if (rest.length >= 3 && /(heavy|round|serif)/i.test(rest[rest.length - 1])) {
            parts = [mSp[1], rest[0], rest.slice(1, -1).join(" "), rest[rest.length - 1]];
          } else {
            parts = [mSp[1], rest[0], rest.length > 1 ? rest.slice(1).join(" ") : ""];
          }
        }
      }
      if (parts.length < 2) continue;
      const mId = String(parts[0] || "").trim().match(/^#?(\d+)$/);
      if (!mId) continue;
      const eid = parseInt(mId[1], 10);
      let jaT = String(parts[1] || "").trim();
      let zhT = parts.length >= 3 ? String(parts[2] || "").trim() : "";
      let styleRaw = parts.length >= 4 ? String(parts[3] || "").trim() : "";
      if (!styleRaw && parts.length >= 3) {
        const mSt = zhT.match(/(heavy|round|serif)\s*$/i);
        if (mSt && mSt.index > 0) {
          styleRaw = mSt[1];
          zhT = zhT.slice(0, mSt.index).trim();
        }
      }
      const fontStyle = styleRaw ? normalizeFontStyle(styleRaw) : "heavy";
      // Optional colour columns (old 4-column rows still parse): pri, out, spans JSON.
      let priColor = normalizeHexColor(parts[4]);
      let outColor = normalizeHexColor(parts[5]);
      const spansRaw = parts.length >= 7 ? parts.slice(6).join("\t") : "";
      const spans = normalizeSpans(spansRaw, zhT);
      if (spans && !priColor) { priColor = spans[0].color; outColor = outColor || spans[0].outline; }
      if (priColor && !outColor) outColor = defaultOutlineFor(priColor);
      if (jaT && !/^(无|空|无字幕|なし|none|-+)$/i.test(jaT)) {
        const row = [jaT, zhT, fontStyle];
        if (priColor) row.pri_color = priColor;
        if (outColor) row.out_color = outColor;
        if (spans) row.spans = spans;
        parsed[eid] = row;
      }
    }
    return parsed;
  }

  function buildVisionOcrPrompt(glossaryTxt, origTitle) {
    return (
      `你是专业 VTuber 熟肉字幕 OCR 与翻译师。视频原标题：${origTitle || ""}\n` +
      `必须严格遵守术语表：\n${glossaryTxt}\n\n` +
      "请读取图片中每一行带编号（#数字）的原生日语硬字幕，逐条精准识别日文原文，并翻译成自然流畅的 B 站管人熟肉中文（不要使用斜杠 / 凑字）。\n" +
      "重要过滤规则：请忽略角色立绘发饰/衣服文字/背景招牌/游戏 UI/频道水印等装饰性文字（例如发卡上的英文词等），只识别并翻译真正的说话字幕；如果某一行没有说话字幕，直接跳过该编号不要输出。\n" +
      "未知名词/自创昵称规则：遇到词表外的不明专有名词、主播自创可爱自称或圈内造词（如 うみんぐ / Umingu、うみんぎんぐ 等），严禁强行汉字音译或瞎直译（如不要翻成「乌明咕」「积明金咕」），请保留原假名或罗马音。\n" +
      "同时判断每条原文字体风格倾向，在第 4 列输出以下三档之一：" +
      "heavy（粗黑/综艺醒目）、round（圆润/可爱手写）、serif（宋体/衬线严肃）。\n" + COLOR_PROMPT +
      "严格按如下 7 列制表符（TAB）格式输出，每行一条，不要输出任何多余解释或代码块标记：\n" +
      "<编号数字>\t<日文原文>\t<中文翻译>\t<字体风格 heavy|round|serif>\t<pri_color #RRGGBB>\t<out_color #RRGGBB>\t<分段JSON或->"
    );
  }

  function buildVisionRecheckPrompt(glossaryTxt, origTitle) {
    return (
      `你是专业 VTuber 熟肉字幕 OCR 与翻译师。视频原标题：${origTitle || ""}\n` +
      `必须严格遵守术语表：\n${glossaryTxt}\n\n` +
      "请读取图片中每一行带编号（#数字）的原生日语硬字幕，逐条精准识别日文原文并翻成地道中文（不用 / 凑字）。\n" +
      "重要过滤规则：请忽略角色立绘发饰/衣服文字/背景招牌/游戏界面/小地图/频道水印等非台词杂字（例如发卡上的英文词等），只保留真正的说话字幕。\n" +
      "未知名词/自创昵称规则：遇到词表外的不明专有名词、主播自创可爱自称或圈内造词（如 うみんぐ / Umingu、うみんぎんぐ 等），严禁强行汉字音译或瞎直译（如不要翻成「乌明咕」「积明金咕」），请保留原假名或罗马音。\n" +
      "同时判断每条原文字体风格倾向，在第 4 列输出以下三档之一：" +
      "heavy（粗黑/综艺醒目）、round（圆润/可爱手写）、serif（宋体/衬线严肃）。\n" + COLOR_PROMPT +
      "严格按如下 7 列制表符（TAB）格式输出，每行一条，不要输出多余解释：\n" +
      "<编号数字>\t<日文原文>\t<中文翻译>\t<字体风格 heavy|round|serif>\t<pri_color #RRGGBB>\t<out_color #RRGGBB>\t<分段JSON或->"
    );
  }

  function buildTranslatePrompt(glossaryTxt, origTitle, linesIn) {
    return (
      `你是专业 VTuber 熟肉翻译师。原标题：${origTitle || ""}\n` +
      `术语表：\n${glossaryTxt}\n\n` +
      "注意：输入日文可能来自 OCR（偶有错字，或混入角色立绘发饰/衣服文字/游戏 UI/频道水印等非台词杂字，如发卡上的英文词等）。" +
      "请结合前后文自动剔除这些非台词杂字并顺手修正明显错别字，只翻译真正的说话字幕，翻成自然接地气的 B 站管人熟肉中文（不要用斜杠 / 凑字）。\n" +
      "未知名词/自创昵称规则：遇到词表外的不明专有名词、主播自创可爱自称或圈内造词（如 うみんぐ / Umingu、うみんぎんぐ 等），严禁强行汉字音译或瞎直译（如不要翻成「乌明咕」「积明金咕」），请保留原假名或罗马音。\n" +
      "严格输出制表符格式：<id>\\t<中文翻译>，不要多余说明。" +
      "若输入行尾附有分段配色 JSON（原字幕多色），请在译文后加第 3 列分段 JSON：text 为中文对应片段、拼起来等于译文、color/outline 原样保留；无分段的行不要加第 3 列：\n\n" + linesIn
    );
  }

  function buildAuditPrompt(glossaryTxt, origTitle, fullScript) {
    return (
      "严禁调用任何工具，直接输出合法 JSON（不要 Markdown 代码块，不要多余解释）。\n" +
      `你是 VTuber 熟肉终审总监。视频原标题：${origTitle || ""}\n` +
      `术语表：\n${glossaryTxt}\n\n` +
      "输入每行格式为 id|日文|中文。请通读全片后只返回一个严格 JSON 对象，字段如下：\n" +
      '1. "polish_fixes": 最多 15 条，对生硬/机翻腔、人称不统一、上下文不连贯、强行音译不明自称造词（如把 うみんぐ/Umingu 瞎译成「乌明咕」应改回 Umingu/うみんぐ）、或残留非台词杂字（如饰品英文/UI字）的行给出通顺中文，格式 {"id":数字,"zh":"润色后中文"}（没问题不要输出）。输入行尾若附分段配色 JSON，润色该行时必须同步输出 "spans" 分段数组：text 为润色后中文的对应片段、拼起来等于 zh、color/outline 保持原配色按语义对应。\n' +
      '2. "warnings": 最多 8 条，最可疑、必须回看原图核对的处，格式 {"id":数字,"reason":"简短原因"}。\n' +
      '3. "literal_title": 按原标题直译的中文标题（格式：【熟】...）。\n' +
      '4. "anti_clickbait_titles": 3 个基于全片实际台词的防标题党中文标题。\n' +
      '5. "timeline": 简明内容时间轴分段，如 ["00:00 开场..."]。\n' +
      '6. "cast_and_tags": B 站 Tag 字符串数组（含出场管人名）。\n\n' +
      "全片剧本（id|ja|zh）：\n" + fullScript
    );
  }

  function withTimeout(promise, ms, label) {
    const timeoutMs = Number(ms || 0);
    if (!(timeoutMs > 0)) return promise;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`${label || "请求"}超时（${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);
      Promise.resolve(promise).then((v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
      }, (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  async function callChat(slot, messages, opts, logCb) {
    const o = opts || {};
    const P = proxy();
    if (!P) throw new Error("网络模块未就绪");
    if (o.ctrl) await o.ctrl.waitIfPaused();
    const onLog = typeof logCb === "function" ? logCb : () => {};
    onLog(`调用模型 ${slot.model}...`);
    return withTimeout(P.aiChat({
      base_url: slot.base_url,
      api_key: slot.api_key,
      model: slot.model,
      messages,
      temperature: o.temperature === undefined ? 0.2 : o.temperature,
      proxy_mode: slot.proxy_mode,
      timeout_ms: Number(o.timeout_ms || 0),
    }), Number(o.timeout_ms || 120000), "AI 接口调用");
  }

  function isReady(slot) {
    const S = storage();
    if (S && S.isLLMReady) return S.isLLMReady(slot);
    if (!slot || !slot.base_url || !slot.model) return false;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(slot.base_url)) return true;
    return Boolean(slot.api_key);
  }

  async function visionOcrSheets(opts) {
    const o = opts || {};
    const cfg = o.cfg || {};
    const S = storage();
    const slot = o.slot || (S ? S.resolveSlot(cfg, "vision_ocr") : {});
    if (!isReady(slot)) throw new Error("请先在「🔌 AI 与 B 站配置 → ② 视觉看图识字」填写可用的视觉 AI 接口与 API Key");
    const sheets = o.sheets || [];
    if (!sheets.length) throw new Error("未找到抽帧拼图，请先执行「① 提取字幕」");
    const events = o.events || [];
    const glossaryTxt = formatGlossary(cfg);
    const prompt = buildVisionOcrPrompt(glossaryTxt, o.orig_title || "");
    const ctrl = o.ctrl || null;
    const onProgress = typeof o.on_progress === "function" ? o.on_progress : () => {};
    const onLog = typeof o.on_log === "function" ? o.on_log : () => {};
    const P = proxy();
    const merged = {};
    const batchSz = Math.min(Number(o.concurrency || 4), sheets.length);
    let done = 0;

    for (let start = 0; start < sheets.length; start += batchSz) {
      if (ctrl) await ctrl.waitIfPaused();
      const batch = sheets.slice(start, start + batchSz);
      const results = await Promise.all(batch.map(async (sh) => {
        if (ctrl && ctrl.isCancelled()) return {};
        try {
          const content = await P.aiChat({
            base_url: slot.base_url,
            api_key: slot.api_key,
            model: slot.model,
            proxy_mode: slot.proxy_mode,
            messages: [{
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: sh.dataUrl || sh.data_url || sh.url } },
              ],
            }],
            temperature: 0.2,
          });
          return parseVisionRowsEx(content);
        } catch (e) {
          onLog(`⚠️ 第 ${start + 1} 批拼图识别失败：${e.message}`);
          return {};
        }
      }));
      for (const r of results) Object.assign(merged, r);
      done += batch.length;
      onProgress({ pct: 60 + (done / sheets.length) * 39, stage: "正在调用视觉 AI 识字翻译", detail: `${done} / ${sheets.length} 张 · 已识别 ${Object.keys(merged).length} 条` });
      onLog(`视觉识字进度：${done}/${sheets.length} 张完成（已识别 ${Object.keys(merged).length} 条）`);
    }

    // Retry sheets that contain ids the model skipped (common: last row / blue text).
    const missingIds = () => events.filter((ev) => !merged[ev.id]).map((ev) => ev.id);
    let missing = missingIds();
    if (missing.length && sheets.length) {
      const ranges = [];
      let acc = 0;
      for (const sh of sheets) {
        const cnt = Number(sh.count || 0) || Math.ceil(events.length / sheets.length);
        ranges.push([acc, acc + cnt]);
        acc += cnt;
      }
      const retrySheets = sheets.filter((sh, i) => {
        const [a, b] = ranges[i];
        return events.slice(a, b).some((ev) => missing.includes(ev.id));
      });
      onLog(`🔁 有 ${missing.length} 条未识别（编号 ${missing.join(",")}），单独重试 ${retrySheets.length} 张拼图...`);
      for (const sh of retrySheets) {
        try {
          const content = await P.aiChat({
            base_url: slot.base_url,
            api_key: slot.api_key,
            model: slot.model,
            proxy_mode: slot.proxy_mode,
            messages: [{
              role: "user",
              content: [
                { type: "text", text: prompt + `\n注意：编号 ${missing.join("、")} 上次没读出来，请再仔细看一遍；但如果某一行确实没有说话字幕（只有游戏UI/立绘/背景），就不要输出该编号，严禁编造台词。` },
                { type: "image_url", image_url: { url: sh.dataUrl || sh.data_url || sh.url } },
              ],
            }],
            temperature: 0.2,
          });
          Object.assign(merged, parseVisionRowsEx(content));
        } catch (e) {
          onLog(`⚠️ 漏识别重试失败：${e.message}`);
        }
      }
      missing = missingIds();
      if (missing.length) onLog(`⚠️ 仍有 ${missing.length} 条未识别（编号 ${missing.join(",")}），已保留空行标黄，请手动填写`);
    }

    let matchedCount = 0;
    for (const ev of events) {
      const hit = merged[ev.id];
      if (hit) {
        ev.ja = hit[0];
        ev.zh = hit[1];
        ev.font_style = hit[2] || "heavy";
        if (hit.pri_color) ev.pri_color = hit.pri_color;
        if (hit.out_color) ev.out_color = hit.out_color;
        if (hit.spans) ev.spans = hit.spans; else delete ev.spans;
        matchedCount += 1;
      }
    }
    // Never silently drop unrecognized rows mid-film: keep blank + warned.
    // Edge rows (before first / after last recognized) are scanner noise
    // (game UI at the head/tail), drop them instead of leaving empty rows.
    if (matchedCount > 0) {
      for (const ev of events) {
        if (!String(ev.ja || "").trim() && !String(ev.zh || "").trim()) {
          ev.warning = ev.warning || "未识别，请手动填写";
        }
      }
      const hasText = (ev) => String(ev.ja || "").trim() || String(ev.zh || "").trim();
      let first = events.findIndex(hasText);
      let last = events.length - 1;
      while (last >= 0 && !hasText(events[last])) last -= 1;
      if (first > 0 || last < events.length - 1) {
        const kept = events.slice(Math.max(0, first), last + 1);
        kept.forEach((ev, i) => { ev.id = i + 1; });
        return kept;
      }
    }
    return events;
  }

  function encodeWav16kMono(float32Data, sampleRate) {
    const sr = sampleRate || 16000;
    const n = float32Data.length;
    const buf = new ArrayBuffer(44 + n * 2);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + n * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, n * 2, true);
    let off = 44;
    for (let i = 0; i < n; i++) {
      let s = Math.max(-1, Math.min(1, float32Data[i] || 0));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  async function decodeTo16kMono(arrayBuffer) {
    const AC = global.AudioContext || global.webkitAudioContext;
    const OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    if (!AC && !OAC) throw new Error("当前浏览器不支持音频解码，请更换最新版 Chrome 或 Edge");
    let decoded;
    if (AC) {
      const ac = new AC();
      try {
        decoded = await new Promise((resolve, reject) => {
          const p = ac.decodeAudioData(arrayBuffer.slice(0), resolve, reject);
          if (p && typeof p.then === "function") p.then(resolve, reject);
        });
      } finally {
        try { if (ac.close) ac.close(); } catch (_) {}
      }
    }
    if (!decoded) throw new Error("视频音频解码失败");
    const targetRate = 16000;
    const targetLen = Math.max(1, Math.ceil(decoded.duration * targetRate));
    if (OAC) {
      const oac = new OAC(1, targetLen, targetRate);
      const src = oac.createBufferSource();
      src.buffer = decoded;
      src.connect(oac.destination);
      src.start(0);
      const rendered = await oac.startRendering();
      return rendered.getChannelData(0);
    }
    const srcData = decoded.getChannelData(0);
    const ratio = decoded.sampleRate / targetRate;
    const out = new Float32Array(targetLen);
    for (let i = 0; i < targetLen; i++) out[i] = srcData[Math.min(srcData.length - 1, Math.floor(i * ratio))] || 0;
    return out;
  }

  async function transcribeAudioAsr(opts) {
    const o = opts || {};
    const cfg = o.cfg || {};
    const S = storage();
    const P = proxy();
    const slot = o.slot || (S ? S.resolveSlot(cfg, "audio_asr") : {});
    if (!isReady(slot)) throw new Error("请先在「🔌 AI 与 B 站配置 → ③ 听音频转字幕」填写可用的听译接口与 API Key");
    const onProgress = typeof o.on_progress === "function" ? o.on_progress : () => {};
    const onLog = typeof o.on_log === "function" ? o.on_log : () => {};
    const ctrl = o.ctrl || null;

    onProgress({ pct: 8, stage: "正在提取视频语音", detail: "准备送给 AI 听译" });
    let arrayBuffer = o.audio_array_buffer;
    if (!arrayBuffer) {
      const blob = o.blob || (o.file instanceof Blob ? o.file : null);
      if (!blob) throw new Error("缺少视频或音频文件");
      arrayBuffer = await blob.arrayBuffer();
    }
    const pcm = await decodeTo16kMono(arrayBuffer);
    const sampleRate = 16000;
    const totalSec = pcm.length / sampleRate;
    const bytesPerSec = sampleRate * 2;
    const maxBytes = Number(o.max_bytes || ASR_MAX_BYTES);
    const chunkSec = Math.max(30, Math.floor(maxBytes / bytesPerSec));
    const chunks = [];
    if (pcm.length * 2 <= maxBytes) {
      chunks.push({ startSec: 0, samples: pcm });
    } else {
      for (let s = 0; s < pcm.length; s += chunkSec * sampleRate) {
        chunks.push({ startSec: s / sampleRate, samples: pcm.subarray(s, Math.min(pcm.length, s + chunkSec * sampleRate)) });
      }
    }
    onLog(`语音提取完成：时长 ${totalSec.toFixed(1)} 秒 · 共 ${chunks.length} 段`);
    if (ctrl) await ctrl.waitIfPaused();

    const events = [];
    let nextId = 1;
    for (let ci = 0; ci < chunks.length; ci++) {
      if (ctrl && ctrl.isCancelled()) break;
      const ch = chunks[ci];
      const wav = encodeWav16kMono(ch.samples, sampleRate);
      onProgress({ pct: 25 + (ci / chunks.length) * 65, stage: "正在调用 AI 语音听写", detail: `第 ${ci + 1}/${chunks.length} 段 · ${slot.model}` });
      const payload = await P.aiTranscribe({
        base_url: slot.base_url,
        api_key: slot.api_key,
        model: slot.model,
        proxy_mode: slot.proxy_mode,
        blob: wav,
        filename: chunks.length > 1 ? `audio_part_${ci + 1}.wav` : "audio_asr.wav",
        response_format: "verbose_json",
        prompt: o.prompt || "",
      });
      const segments = (payload && payload.segments) || [];
      if (segments.length) {
        for (const seg of segments) {
          const txt = String(seg.text || "").trim();
          if (!txt) continue;
          events.push({
            id: nextId++,
            start: Math.round((Number(seg.start || 0) + ch.startSec) * 100) / 100,
            end: Math.round((Number(seg.end || 0) + ch.startSec) * 100) / 100,
            color: "WHITE",
            lines: 1,
            style: "WHITE_1L",
            ja: txt,
            zh: "",
            warning: "",
          });
        }
      } else if (payload && payload.text) {
        events.push({
          id: nextId++,
          start: Math.round(ch.startSec * 100) / 100,
          end: Math.round((ch.startSec + Math.max(1, ch.samples.length / sampleRate)) * 100) / 100,
          color: "WHITE",
          lines: 1,
          style: "WHITE_1L",
          ja: String(payload.text).trim(),
          zh: "",
          warning: "",
        });
      }
    }
    events.sort((a, b) => a.start - b.start);
    events.forEach((ev, i) => { ev.id = i + 1; });
    onLog(`听译完成：共生成 ${events.length} 条带时间轴台词，可继续点「② AI 翻译 & 自动查错」`);
    onProgress({ pct: 96, stage: "已整理听译时间轴", detail: `${events.length} 条台词` });
    return events;
  }

  async function translateAndAuditText(events, cfg, origTitle, ctrl, logCb, onProgress, slots) {
    const S = storage();
    const glossaryTxt = formatGlossary(cfg || {});
    const onLog = typeof logCb === "function" ? logCb : () => {};
    const prog = typeof onProgress === "function" ? onProgress : () => {};
    const out = events || [];

    const needTr = out.filter((e) => String(e.ja || "").trim() && !String(e.zh || "").trim());
    if (needTr.length) {
      const trSlot = (slots && slots.translate) || (S ? S.resolveSlot(cfg, "translate") : {});
      if (!trSlot.base_url || !trSlot.model) throw new Error("请先在「🔌 AI 与 B 站配置 → ④ 字幕翻译润色」填写接口地址与模型名");
      onLog(`调用翻译模型 (${trSlot.model}) 翻译 ${needTr.length} 条字幕...`);
      prog({ pct: 2, stage: "正在 AI 翻译字幕", detail: `0 / ${needTr.length} 条` });
      const chunkSize = 30;
      const byId = {};
      out.forEach((e) => { byId[e.id] = e; });
      for (let i = 0; i < needTr.length; i += chunkSize) {
        if (ctrl) await ctrl.waitIfPaused();
        const chunk = needTr.slice(i, i + chunkSize);
        const linesIn = chunk.map((e) => `${e.id}\t${e.ja}` + (Array.isArray(e.spans) && e.spans.length >= 2 ? `\t${JSON.stringify(e.spans)}` : "")).join("\n");
        const prompt = buildTranslatePrompt(glossaryTxt, origTitle || "", linesIn);
        const text = await callChat(trSlot, [{ role: "user", content: prompt }], { ctrl }, null);
        for (const rawLine of String(text || "").split(/\r?\n/)) {
          const sLine = rawLine.trim();
          if (!sLine || sLine.startsWith("[jet-hub]")) continue;
          let parts;
          if (sLine.includes("\t")) parts = sLine.split("\t");
          else if (sLine.includes("|")) parts = sLine.replace(/^\|+|\|+$/g, "").split("|").map((c) => c.trim());
          else continue;
          if (parts.length >= 2 && /^\d+$/.test(String(parts[0]).trim().replace(/^#/, ""))) {
            const eid = parseInt(String(parts[0]).trim().replace(/^#/, ""), 10);
            if (byId[eid]) {
              byId[eid].zh = String(parts[1] || "").trim();
              // Single colours (pri_color/out_color) are untouched; spans only
              // survive when the model re-annotated them for the new zh.
              const sp = parts.length >= 3 ? normalizeSpans(parts.slice(2).join("\t"), byId[eid].zh) : null;
              if (sp) byId[eid].spans = sp;
              else if (Array.isArray(byId[eid].spans) && !normalizeSpans(byId[eid].spans, byId[eid].zh)) delete byId[eid].spans;
            }
          }
        }
        const doneN = Math.min(i + chunk.length, needTr.length);
        prog({ pct: 5 + (doneN / needTr.length) * 70, stage: "正在 AI 翻译字幕", detail: `${doneN} / ${needTr.length} 条` });
      }
    }

    if (ctrl) await ctrl.waitIfPaused();
    const auSlot = (slots && slots.long_audit) || (S ? S.resolveSlot(cfg, "long_audit") : {});
    if (!auSlot.base_url || !auSlot.model) throw new Error("请先在「🔌 AI 与 B 站配置 → ⑤ 全片查错 & 起标题」填写接口地址与模型名");
    onLog(`调用润色模型 (${auSlot.model}) 执行全片通顺润色与起标题...`);
    prog({ pct: 78, stage: "全片自动润色 & 起标题", detail: `模型：${auSlot.model}` });

    const scriptLines = out
      .filter((e) => e.zh || e.ja)
      .slice(0, 250)
      .map((e) => `${e.id}|${e.ja || ""}|${e.zh || ""}` + (Array.isArray(e.spans) && e.spans.length >= 2 ? `|${JSON.stringify(e.spans)}` : ""));
    const auditPrompt = buildAuditPrompt(glossaryTxt, origTitle || "", scriptLines.join("\n"));

    const baseDelivery = {
      literal_title: origTitle ? `【熟】${origTitle}` : "",
      anti_clickbait_titles: [],
      timeline: [],
      cast_and_tags: [],
      warning_count: 0,
      polished_count: 0,
      audit_ok: false,
    };

    let pack;
    try {
      const raw = await callChat(auSlot, [{ role: "user", content: auditPrompt }], { ctrl, timeout_ms: 90000 }, null);
      const m = String(raw || "").match(/\{[\s\S]*\}/);
      if (!m) throw new Error("润色结果格式异常");
      pack = JSON.parse(m[0]);
      if (!pack || typeof pack !== "object" || Array.isArray(pack)) throw new Error("润色结果格式异常");
    } catch (e) {
      onLog(`⚠️ 全片润色跳过（${e.message}），已保留全部已翻译台词`);
      baseDelivery.audit_error = e.message;
      return { events: out, delivery: baseDelivery };
    }

    const byIdAll = {};
    out.forEach((e) => { if (e && e.id !== undefined) byIdAll[e.id] = e; });
    let polishedCnt = 0;
    for (const pf of (pack.polish_fixes || []).slice(0, 15)) {
      if (pf && /^\d+$/.test(String(pf.id || ""))) {
        const eid = parseInt(pf.id, 10);
        const newZh = String(pf.zh || "").trim();
        if (byIdAll[eid] && newZh && newZh !== String(byIdAll[eid].zh || "").trim()) {
          byIdAll[eid].zh = newZh;
          const sp = normalizeSpans(pf.spans, newZh);
          if (sp) byIdAll[eid].spans = sp;
          else if (Array.isArray(byIdAll[eid].spans) && !normalizeSpans(byIdAll[eid].spans, newZh)) delete byIdAll[eid].spans;
          polishedCnt += 1;
        }
      }
    }
    const warnMap = {};
    for (const w of (pack.warnings || []).slice(0, 8)) {
      if (w && /^\d+$/.test(String(w.id || ""))) {
        warnMap[parseInt(w.id, 10)] = String(w.reason || "疑似异常");
      }
    }
    for (const e of out) {
      e.warning = warnMap[e.id] || "";
    }
    onLog(`全片润色完成：已自动润色 ${polishedCnt} 条台词，标黄 ${Object.keys(warnMap).length} 条疑似错字`);
    return {
      events: out,
      delivery: {
        literal_title: pack.literal_title || "",
        anti_clickbait_titles: Array.isArray(pack.anti_clickbait_titles) ? pack.anti_clickbait_titles : [],
        timeline: Array.isArray(pack.timeline) ? pack.timeline : [],
        cast_and_tags: Array.isArray(pack.cast_and_tags) ? pack.cast_and_tags : [],
        warning_count: Object.keys(warnMap).length,
        polished_count: polishedCnt,
        audit_ok: true,
      },
    };
  }

  function buildFixSheets(cropItems, opts) {
    const o = opts || {};
    const items = (cropItems || []).filter((x) => x && x.dataUrl);
    if (!items.length) return [];
    return new Promise((resolve) => {
      const images = [];
      let pending = items.length;
      const finish = () => {
        if (pending > 0) return;
        const withImg = items.map((it, i) => ({ id: it.id, img: images[i] })).filter((x) => x.img);
        if (!withImg.length) { resolve([]); return; }
        const first = withImg[0].img;
        const aspect = Math.max(1.0, first.width / Math.max(1, first.height));
        const rowW = 1400;
        const rowH = Math.max(120, Math.min(360, Math.round(rowW / Math.max(aspect, 1.0))));
        const maxSheetPx = 2400000;
        const maxRows = Math.max(4, Math.min(25, Number(o.max_rows || 25)));
        const perSheet = Math.max(4, Math.min(maxRows, Math.floor(maxSheetPx / ((rowW + 110) * rowH))));
        const sheets = [];
        for (let s = 0; s < withImg.length; s += perSheet) {
          const chunk = withImg.slice(s, s + perSheet);
          const canvas = o.makeCanvas ? o.makeCanvas() : document.createElement("canvas");
          canvas.width = rowW + 110;
          canvas.height = chunk.length * rowH;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#000000";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          chunk.forEach((it, j) => {
            const yOff = j * rowH;
            const scale = Math.min(rowW / it.img.width, (rowH - 4) / it.img.height);
            const nw = Math.max(1, Math.round(it.img.width * scale));
            const nh = Math.max(1, Math.round(it.img.height * scale));
            const ry = yOff + 2 + Math.floor((rowH - 4 - nh) / 2);
            ctx.drawImage(it.img, 110, ry, nw, nh);
            ctx.fillStyle = "#00e6ff";
            ctx.font = "bold 34px Consolas, monospace";
            ctx.textBaseline = "top";
            ctx.fillText(`#${it.id}`, 10, yOff + 34);
            ctx.strokeStyle = "rgba(80,80,80,1)";
            ctx.beginPath();
            ctx.moveTo(0, yOff + rowH - 1);
            ctx.lineTo(canvas.width, yOff + rowH - 1);
            ctx.stroke();
          });
          sheets.push({
            name: `复核拼图_${String(sheets.length + 1).padStart(2, "0")}.jpg`,
            dataUrl: canvas.toDataURL("image/jpeg", 0.88),
            count: chunk.length,
          });
        }
        resolve(sheets);
      };
      items.forEach((it, i) => {
        const img = new Image();
        img.onload = () => { images[i] = img; pending -= 1; finish(); };
        img.onerror = () => { images[i] = null; pending -= 1; finish(); };
        img.src = it.dataUrl;
      });
    });
  }

  async function visionRecheckRows(opts) {
    const o = opts || {};
    const cfg = o.cfg || {};
    const S = storage();
    const P = proxy();
    const slot = o.slot || (S ? S.resolveSlot(cfg, "vision_ocr") : {});
    if (!isReady(slot)) throw new Error("请先在「🔌 AI 与 B 站配置 → ② 视觉看图识字」填写可用的视觉 AI 接口与 API Key");
    const events = o.events || [];
    const targetIds = (o.target_ids || []).map(Number);
    const byId = {};
    events.forEach((e) => { byId[e.id] = e; });
    const orderedIds = Array.from(new Set(targetIds)).filter((id) => byId[id]);
    if (!orderedIds.length) throw new Error("请先勾选要复核的字幕行，或先运行「② AI 翻译 & 自动查错」生成警告行");

    const cropItems = [];
    for (const eid of orderedIds) {
      let dataUrl = o.crops && o.crops[eid];
      if (!dataUrl && S) {
        try { dataUrl = await S.loadCrop(o.project_id, eid); } catch (_) {}
      }
      if (dataUrl) cropItems.push({ id: eid, dataUrl });
    }
    if (!cropItems.length) throw new Error("未找到可复核的字幕截图，请先执行一次「① 提取字幕」");

    const sheets = await buildFixSheets(cropItems, { makeCanvas: o.makeCanvas });
    const glossaryTxt = formatGlossary(cfg);
    const prompt = buildVisionRecheckPrompt(glossaryTxt, o.orig_title || "");
    const onLog = typeof o.on_log === "function" ? o.on_log : () => {};
    const onProgress = typeof o.on_progress === "function" ? o.on_progress : () => {};
    onLog(`调用视觉 AI (${slot.model}) 定向精修 ${cropItems.length} 条字幕（共 ${sheets.length} 张复核拼图）...`);
    onProgress({ pct: 10, stage: "正在视觉 AI 定向精修可疑行", detail: `0 / ${sheets.length} 张` });

    const merged = {};
    const batchSz = Math.min(Number(o.concurrency || 4), sheets.length);
    let done = 0;
    for (let start = 0; start < sheets.length; start += batchSz) {
      const batch = sheets.slice(start, start + batchSz);
      const results = await Promise.all(batch.map(async (sh) => {
        try {
          const content = await P.aiChat({
            base_url: slot.base_url,
            api_key: slot.api_key,
            model: slot.model,
            proxy_mode: slot.proxy_mode,
            messages: [{
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: sh.dataUrl } },
              ],
            }],
            temperature: 0.2,
          });
          return parseVisionRowsEx(content);
        } catch (e) {
          onLog(`⚠️ 复核拼图识别失败：${e.message}`);
          return {};
        }
      }));
      for (const r of results) Object.assign(merged, r);
      done += batch.length;
      onProgress({ pct: 10 + (done / sheets.length) * 85, stage: "正在视觉 AI 定向精修可疑行", detail: `${done} / ${sheets.length} 张 · 已修正 ${Object.keys(merged).length} 条` });
    }

    const changes = [];
    for (const eid of orderedIds) {
      const hit = merged[eid];
      const orig = byId[eid];
      if (!hit) continue;
      const [jaT, zhT, fontStyle] = hit;
      const newJa = jaT || orig.ja || "";
      const newZh = zhT || orig.zh || "";
      if (newJa !== (orig.ja || "") || newZh !== (orig.zh || "") || fontStyle) {
        changes.push({
          id: eid,
          old_ja: orig.ja || "",
          new_ja: newJa,
          old_zh: orig.zh || "",
          new_zh: newZh,
          font_style: fontStyle || orig.font_style || "heavy",
          pri_color: hit.pri_color || orig.pri_color || "",
          out_color: hit.out_color || orig.out_color || "",
          spans: hit.spans || null,
          ocr_score: 1.0,
        });
      }
    }
    const pending = { reviewed_ids: orderedIds, changes };
    if (S && o.project_id) {
      try { await S.saveRecheckPending(o.project_id, pending); } catch (_) {}
    }
    onLog(`视觉复核完成：共复核 ${orderedIds.length} 行（修正 ${changes.length} 条），请点「✅ 应用复核结果到字幕轴」确认写入`);
    return pending;
  }

  function applyRecheckToEvents(events, pending) {
    const byId = {};
    (events || []).forEach((e) => { byId[e.id] = e; });
    const reviewed = new Set((pending && pending.reviewed_ids) || []);
    const changes = (pending && pending.changes) || [];
    let applied = 0;
    for (const ch of changes) {
      const ev = byId[ch.id];
      if (!ev) continue;
      if (ch.new_ja) ev.ja = ch.new_ja;
      if (ch.new_zh) ev.zh = ch.new_zh;
      if (ch.font_style) ev.font_style = ch.font_style;
      if (ch.pri_color) ev.pri_color = ch.pri_color;
      if (ch.out_color) ev.out_color = ch.out_color;
      if (ch.spans) ev.spans = ch.spans;
      ev.warning = "";
      ev.ocr_score = 1.0;
      applied += 1;
    }
    for (const eid of reviewed) {
      const ev = byId[eid];
      if (!ev) continue;
      ev.warning = "";
      ev.ocr_score = Math.max(Number(ev.ocr_score || 0) || 0, 1.0);
    }
    return { events, applied };
  }

  async function radarSemanticDedup(radarData, cfg, opts) {
    const o = opts || {};
    const S = storage();
    const slot = o.slot || (S ? S.resolveSlot(cfg, "radar_dedup") : {});
    if (!slot.base_url || !slot.model) {
      throw new Error("请先在「🔌 AI 与 B 站配置 → ① 雷达语义查重」或「全局默认」填写接口地址与模型名");
    }
    const data = radarData || {};
    const cands = (data.candidates || []).slice();
    const gta = (data.gta_hot_candidates || []).slice();
    const allItems = cands.concat(gta);
    if (!allItems.length) throw new Error("当前雷达没有候选切片，请先刷新雷达");

    const biliPool = data.bilibili_recent_by_vtuber || data.bilibili_recent_by_target || {};
    const ownAuthor = (data._own_bili_author !== undefined ? data._own_bili_author : ((cfg && cfg.radar && cfg.radar.own_bili_author) || ""));
    const batchSize = Math.max(1, Number(o.batch_size || 5));
    const onProgress = typeof o.on_progress === "function" ? o.on_progress : () => {};
    const batches = [];
    for (let i = 0; i < allItems.length; i += batchSize) batches.push(allItems.slice(i, i + batchSize));
    for (const c of allItems) c.ai_check_state = "pending";
    let doneCount = 0;
    let failedBatches = 0;
    let firstError = null;
    for (let bi = 0; bi < batches.length; bi++) {
      const batch = batches[bi];
      // Only send the Bilibili pool slices relevant to this batch to keep each request small.
      const batchNames = batch.flatMap((c) => [].concat(c.vtubers || [], [c.agency || "", c.channel || ""])).filter(Boolean);
      const compactPool = {};
      for (const k of Object.keys(biliPool)) {
        const relevant = batchNames.some((n) => n && (k.includes(n) || n.includes(k)));
        if (!relevant && batchNames.length) continue;
        compactPool[k] = (biliPool[k] || []).slice(0, 30).map((x) => ({
          bvid: x.bvid,
          title: x.title,
          author: x.author,
          duration: x.duration || "",
          pubdate: x.pubdate || "",
        }));
      }
      const compactCands = batch.map((c) => ({
        id: c.id,
        title: c.title,
        vtubers: (c.vtubers && c.vtubers.length) ? c.vtubers : [c.agency || ""],
        duration: c.duration_str,
        views: c.views,
        id_hits: (c.bilibili_id_hits || []).map((h) => h.bvid),
        source_hits: (c.bilibili_source_hits || []).map((h) => h.bvid),
      }));
      const prompt =
        "你是 VTuber 切片雷达的 B 站防撞车语义查重员。\n" +
        `用户自己的 B 站账号名：${ownAuthor || "（未设置）"}（若命中自己账号，标 status="own"）。\n` +
        `专有名词表：\n${formatGlossary(cfg)}\n\n` +
        "请将候选切片的日文/英文原标题与 B 站近 14 天熟肉池做**跨语言语义比对**（识别即使换了中文标题但讲的是同一场直播同一个梗的撞车），" +
        "严格返回 JSON 数组（不要 Markdown 代码块，不要多余解释），每项格式：\n" +
        '{"id":"11位视频ID","status":"green|yellow|red|own","zh_title":"自然中文标题","reason":"一句话查重结论与看点（命中附BV号）"}\n\n' +
        `候选列表：\n${JSON.stringify(compactCands)}\n\n` +
        `B站近14天熟肉池：\n${JSON.stringify(compactPool)}`;
      let batchError = null;
      for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await callChat(slot, [{ role: "user", content: prompt }], { ctrl: o.ctrl, temperature: 0.1, timeout_ms: 60000 }, o.on_log);
        const m = String(raw || "").match(/\[[\s\S]*\]/);
        if (!m) throw new Error("语义查重返回格式异常，请稍后重试");
        const rows = JSON.parse(m[0]);
        const byId = {};
        for (const r of rows || []) if (r && r.id) byId[r.id] = r;
        for (const c of batch) {
          const info = byId[c.id];
          c.ai_check_state = info ? "done" : "failed";
          if (info) {
            c.ai_status = info.status || "green";
            c.ai_zh_title = info.zh_title || "";
            c.ai_reason = info.reason || "";
          }
        }
        batchError = null;
        break;
      } catch (e) {
        batchError = e;
        if (attempt === 0) continue;
        for (const c of batch) c.ai_check_state = "failed";
        failedBatches += 1;
        if (!firstError) firstError = e;
        (data.ai_dedup_errors = data.ai_dedup_errors || []).push(`第 ${bi + 1} 批：${e.message || e}`);
      }
      }
      doneCount += batch.length;
      onProgress({ done: doneCount, total: allItems.length, batch: bi + 1, batches: batches.length, failed: failedBatches, error: batchError ? (batchError.message || String(batchError)) : "", data });
    }
    if (failedBatches && failedBatches === batches.length) throw firstError || new Error("语义查重失败");
    data.ai_dedup_failed_batches = failedBatches;
    data.ai_dedup_at = slot.model;
    return data;
  }

  const AiPipeline = {
    FONT_STYLES,
    ASR_MAX_BYTES,
    formatGlossary,
    normalizeFontStyle,
    normalizeHexColor,
    normalizeSpans,
    parseVisionRowsEx,
    buildVisionOcrPrompt,
    buildVisionRecheckPrompt,
    buildTranslatePrompt,
    buildAuditPrompt,
    encodeWav16kMono,
    decodeTo16kMono,
    visionOcrSheets,
    transcribeAudioAsr,
    translateAndAuditText,
    buildFixSheets,
    visionRecheckRows,
    applyRecheckToEvents,
    radarSemanticDedup,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = AiPipeline;
  global.VCSAi = AiPipeline;
})(typeof window !== "undefined" ? window : globalThis);
