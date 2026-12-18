/* VTuber Clip Studio Pure-Web · 全站交互整合（纯原生 JS，零构建）
 * 页面：切片雷达 / 熟肉工作台 / 管人图鉴 / 频道偏好 / 筛选规则&词表 / AI与B站配置 / 自定义AI工具
 * 硬约束：雷达与工作台双重锁定 ≤ 660 秒（11 分钟）。
 */
(function (global) {
  "use strict";

  const MAX_DURATION_SEC = 660;
  const C = global.VCSCatalog || {};
  const S = global.VCSStorage || {};
  const P = global.VCSProxy || {};
  const A = global.VCSAss || {};
  const Scanner = global.VCSScanner || {};
  const AI = global.VCSAi || {};

  const $ = (s) => (typeof document !== "undefined" ? document.querySelector(s) : null);
  const $$ = (s) => (typeof document !== "undefined" ? Array.from(document.querySelectorAll(s)) : []);

  const state = {
    palette: C.BASE_PALETTE || {},
    config: null,
    catalog: [],
    agencyFilter: "",
    radar: { candidates: [], gta_hot_candidates: [], generated_at: "" },
    projects: [],
    currentPid: null,
    currentSubs: [],
    selectedSubIds: new Set(),
    currentMeta: null,
    pendingRecheck: null,
    lastClearedSubs: null,
    fetchedGatewayModels: [],
    selectedToolIdx: 0,
    activeJob: null,
    control: null,
    currentVideoUrl: "",
    currentVideoBlob: null,
    health: {},
    hcRois: [[80, 1840, 750, 1055]],
    hcActiveZone: 0,
  };

  const ROI_PRESETS = Scanner.ROI_PRESETS || {
    wide_bottom: [80, 1840, 750, 1055],
    full_frame: [40, 1880, 40, 1040],
  };

  const ROI_PRESET_LABELS = Scanner.ROI_PRESET_LABELS || { wide_bottom: "宽屏区", full_frame: "全画面", custom: "自定义区" };

  const SLOT_DEFS = [
    { key: "radar_dedup", title: "① 📡 幕后内容查重与译标题", desc: "刷新推荐时自动比对 B 站防撞车" },
    { key: "vision_ocr",  title: "② 👁️ 视觉看图识字", desc: "视觉 AI 识字、复核可疑行使用" },
    { key: "audio_asr",   title: "③ 🎧 听音频转字幕", desc: "无字幕视频 / 英语切片听译使用" },
    { key: "translate",   title: "④ ✍️ 字幕翻译润色", desc: "把提取出的外语翻成地道熟肉" },
    { key: "long_audit",  title: "⑤ 🔍 全片自动查错 & 起标题", desc: "通读全片标出可疑错译 + 生成标题分段" },
    { key: "custom_ai",   title: "⑥ ✨ 自定义 AI 工坊 & 关注话题", desc: "「🔥 自定义关注话题」及工坊快捷工具默认走此接口" },
  ];

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  function escapeHtml(s) {
    return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function escapeAttr(s) { return escapeHtml(s); }

  function fmtSec(s) {
    const n = Math.max(0, Number(s || 0));
    return `${String(Math.floor(n / 60)).padStart(2, "0")}:${(n % 60).toFixed(1).padStart(4, "0")}`;
  }

  function copyText(txt) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt || "").then(() => showLog("📋 已复制到剪贴板", String(txt || "").slice(0, 120))).catch(() => {});
      }
    } catch (_) {}
  }

  function showToast(title, text, opts) {
    const o = opts || {};
    const stack = $("#toastStack");
    if (!stack) return;
    const duration = Number(o.duration || o.timeout || 3600);
    const el = document.createElement("div");
    el.className = "toast-item";
    el.innerHTML = `<button class="toast-close" type="button" title="关闭">×</button><div class="toast-title"></div><div class="toast-text"></div>`;
    el.querySelector(".toast-title").textContent = title || "";
    const textEl = el.querySelector(".toast-text");
    if (text !== undefined && text !== null && String(text).trim()) {
      textEl.textContent = String(text);
    } else {
      textEl.remove();
    }
    let timer = null;
    const dismiss = () => {
      if (el.classList.contains("toast-out")) return;
      if (timer) clearTimeout(timer);
      el.classList.add("toast-out");
      setTimeout(() => el.remove(), 300);
    };
    el.querySelector(".toast-close").onclick = (e) => { e.stopPropagation(); dismiss(); };
    timer = setTimeout(dismiss, duration);
    el.addEventListener("mouseenter", () => { if (timer) { clearTimeout(timer); timer = null; } });
    el.addEventListener("mouseleave", () => { if (!el.classList.contains("toast-out")) timer = setTimeout(dismiss, 1200); });
    stack.appendChild(el);
    while (stack.children.length > 4) stack.firstElementChild.remove();
  }

  function showLog(title, text) {
    // All lightweight notifications now fade out as toasts (non-blocking).
    showToast(title, text);
  }

  function isLocalUrl(url) {
    return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(String(url || "").trim());
  }

  function isSlotUsable(slot) {
    if (!slot) return false;
    const base = String(slot.base_url || "").trim();
    const model = String(slot.model || "").trim();
    const key = String(slot.api_key || "").trim();
    if (!base || !model) return false;
    return Boolean(key || isLocalUrl(base));
  }

  function isAiConfigured(cfg) {
    const llm = (cfg && cfg.llm) || {};
    const def = llm.default || {};
    if (isSlotUsable(def)) return true;
    for (const k of ["vision_ocr", "translate"]) {
      if (isSlotUsable(llm[k])) return true;
    }
    return false;
  }

  function updateAiConfigLamp() {
    const lamp = $("#aiConfigLamp");
    if (!lamp) return;
    const ok = isAiConfigured(state.config);
    lamp.classList.toggle("blink-yellow", !ok);
    lamp.classList.toggle("ready-green", ok);
    lamp.title = ok ? "AI 接口已配置就绪" : "尚未配置 API Key，点击前往配置";
  }

  function isDurationAllowed(durationSec) {
    const d = Number(durationSec);
    return isFinite(d) && d > 0 && d <= MAX_DURATION_SEC;
  }

  function validateVideoDuration(durationSec) {
    const d = Number(durationSec);
    if (!isFinite(d) || d <= 0) return { ok: false, reason: "无法读取视频时长" };
    if (d > MAX_DURATION_SEC) {
      return {
        ok: false,
        reason: `视频时长 ${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, "0")}（${d.toFixed(1)} 秒）超过 11:00（660 秒）上限，纯网页轻量版拒绝载入。`,
      };
    }
    return { ok: true, reason: "" };
  }

  function normalizeCustomUrl(raw) {
    return P.normalizeBaseUrl ? P.normalizeBaseUrl(raw) : String(raw || "").trim();
  }

  function alertModal(msg, title) {
    // simple alert fallback for headless/non-blocking contexts
    try { alert(title ? `${title}\n${msg}` : msg); } catch (_) {}
  }

  function switchPage(name) {
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.page === name));
    $$(".page").forEach((p) => p.classList.toggle("active", p.id === `page-${name}`));
    try { localStorage.setItem("vcs_last_page", name); } catch (_) {}
  }

  function openManageTopics() {
    switchPage("rules");
    setTimeout(() => {
      const el = $("#specialRulesList");
      const card = el ? (el.closest(".surface-card") || el) : null;
      if (card && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
        const prev = card.style.boxShadow;
        card.style.boxShadow = "0 0 0 2px var(--gold, #f59e0b)";
        setTimeout(() => { card.style.boxShadow = prev || ""; }, 1600);
      }
    }, 60);
  }

  function parsePublishedAgeHours(published, nowMs) {
    const raw = String(published || "").trim();
    if (!raw) return null;
    if (/たった今|just\s*now|刚刚|剛剛/i.test(raw)) return 0;
    let m;
    if ((m = raw.match(/(\d+)\s*(?:秒前|seconds?\s*ago|secs?\s*ago)/i))) return Number(m[1]) / 3600;
    if ((m = raw.match(/(\d+)\s*(?:分前|分钟前|分鐘前|minutes?\s*ago|mins?\s*ago)/i))) return Number(m[1]) / 60;
    if ((m = raw.match(/(\d+)\s*(?:時間前|小时前|小時前|hours?\s*ago|hrs?\s*ago)/i))) return Number(m[1]);
    if ((m = raw.match(/(\d+)\s*(?:日前|天前|days?\s*ago)/i))) return Number(m[1]) * 24;
    if ((m = raw.match(/(\d+)\s*(?:週間前|周前|週前|weeks?\s*ago)/i))) return Number(m[1]) * 24 * 7;
    if ((m = raw.match(/(\d+)\s*(?:か月前|ヶ月前|カ月前|個月前|个月前|months?\s*ago)/i))) return Number(m[1]) * 24 * 30;
    if ((m = raw.match(/(\d+)\s*(?:年前|years?\s*ago)/i))) return Number(m[1]) * 24 * 365;
    const now = nowMs === undefined ? Date.now() : nowMs;
    if ((m = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/))) {
      const dt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (isFinite(dt)) return Math.max(0, (now - dt) / 3600000);
    }
    if ((m = raw.match(/^(\d{4})(\d{2})(\d{2})$/))) {
      const dt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (isFinite(dt)) return Math.max(0, (now - dt) / 3600000);
    }
    return null;
  }

  function isWithinWindowDays(c, windowDays, nowMs) {
    const d = Number(windowDays || 0);
    if (!isFinite(d) || d <= 0) return true;
    const ageH = parsePublishedAgeHours((c && (c.published || c.upload_date)) || "", nowMs);
    if (ageH === null) return true;
    return ageH <= d * 24;
  }

  // ---------------------------------------------------------------------------
  // Config persistence
  // ---------------------------------------------------------------------------
  let _cfgTimer = null;
  function scheduleAutoSaveConfig(msg, delay) {
    if (_cfgTimer) clearTimeout(_cfgTimer);
    _cfgTimer = setTimeout(() => { persistConfig(msg || "💾 设置已自动保存").catch(() => {}); }, delay || 600);
  }

  async function persistConfig(toastTitle) {
    state.config = S.saveConfig ? S.saveConfig(state.config) : state.config;
    updateAiConfigLamp();
    showLog(toastTitle || "💾 配置已保存", "配置已保存到你的浏览器本地（不会上传到服务器）");
    return state.config;
  }

  // ---------------------------------------------------------------------------
  // PAGE 1: RADAR (11-minute hard lock + Bilibili cross-check)
  // ---------------------------------------------------------------------------
  function sanitizeRadarData(data) {
    const out = Object.assign({ candidates: [], gta_hot_candidates: [], bilibili_recent_by_vtuber: {} }, data || {});
    const keep = (c) => {
      if (!c || typeof c !== "object") return false;
      const d = Number(c.duration_sec);
      if (isFinite(d) && d > MAX_DURATION_SEC) return false;
      return true;
    };
    out.candidates = (out.candidates || []).filter(keep);
    out.gta_hot_candidates = (out.gta_hot_candidates || []).filter(keep);
    // Also prune pool titles that encode durations > 11min? pool has no duration_sec; leave.
    return out;
  }

  function loadRadarFromStorage() {
    try {
      const raw = localStorage.getItem("vcs_radar_latest");
      if (!raw) return { candidates: [], gta_hot_candidates: [], generated_at: "" };
      return sanitizeRadarData(JSON.parse(raw));
    } catch (_) {
      return { candidates: [], gta_hot_candidates: [], generated_at: "" };
    }
  }

  function saveRadarToStorage(data) {
    try { localStorage.setItem("vcs_radar_latest", JSON.stringify(data)); } catch (_) {}
  }

  function formatLocalDateTime(value) {
    if (!value) return "尚未刷新";
    const raw = String(value).trim();
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(" ", "T") + "Z" : raw;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return raw;
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  async function loadRadar() {
    state.radar = sanitizeRadarData(loadRadarFromStorage());
    const gen = formatLocalDateTime(state.radar.generated_at);
    const c1 = (state.radar.candidates || []).length;
    const c2 = (state.radar.gta_hot_candidates || []).length;
    const meta = $("#radarMeta");
    if (meta) meta.textContent = `更新时间：${gen} · 今日候选 ${c1} 条 · 热门活动专区 ${c2} 条 · 已强制过滤 > 11 分钟视频`;
    renderRadar();
  }


  function normalizeTitleText(t) {
    return String(t || "").toLowerCase().replace(/[\s\u3000]+/g, "").replace(/[!！?？。.,，、:：;；'"'"'"“”‘’()（）\[\]【】<>《》|｜/\\_-]+/g, "");
  }
  function titleSimilarity(a, b) {
    const x = normalizeTitleText(a), y = normalizeTitleText(b);
    if (!x || !y) return 0;
    if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) / Math.max(x.length, y.length);
    const grams = (t) => { const set = new Set(); for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2)); return set; };
    const gx = grams(x), gy = grams(y);
    if (!gx.size || !gy.size) return 0;
    let hit = 0;
    for (const g of gx) if (gy.has(g)) hit += 1;
    return (2 * hit) / (gx.size + gy.size);
  }
  // Bilibili search is fuzzy: searching a YouTube ID with no exact match
  // returns unrelated recommendations. A hit only counts when the exact
  // YouTube ID appears in its title/desc, or titles are genuinely similar.
  function parseBiliDurationSec(dur) {
    if (typeof dur === "number" && isFinite(dur)) return Math.max(0, Math.round(dur));
    const s = String(dur || "").trim();
    if (!s) return 0;
    if (/^\d+$/.test(s)) return Number(s);
    const parts = s.split(":").map((x) => Number(x));
    if (parts.some((n) => !isFinite(n))) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  function isDurationClose(candDurSec, biliDur, tolSec = 12) {
    const a = Number(candDurSec || 0);
    const b = parseBiliDurationSec(biliDur);
    return a > 0 && b > 0 && Math.abs(a - b) <= tolSec;
  }

  function isVerifiedBiliHit(c, h) {
    if (!h || !h.bvid) return false;
    if (h.match_type === "source_same_dur") return true;
    const vid = String(c.id || "").toLowerCase();
    const hay = `${h.title || ""} ${h.description || h.desc || ""} ${(h.youtube_ids || []).join(" ")}`.toLowerCase();
    if (vid && hay.includes(vid)) return true;
    if (h.match_type === "pool_yt_id" && (h.youtube_ids || []).some((y) => String(y).toLowerCase() === vid)) return true;
    return titleSimilarity(c.title || "", h.title || "") >= 0.55;
  }

  function getVerifiedBiliHits(c) {
    const vid = (c.id || "").toLowerCase();
    const origTitle = (c.title || "").trim().toLowerCase();
    const ownAuthor = ((state.config && state.config.radar && state.config.radar.own_bili_author) || "").trim().toLowerCase();
    const realIdHits = (c.bilibili_id_hits || []).filter((h) => isVerifiedBiliHit(c, h));
    const srcHits = (c.bilibili_source_hits || []).filter((h) => h && h.bvid && (h.match_type === "recent_pool_desc" || h.match_type === "bili_search_source_id"));
    const aiBvMatch = (c.ai_reason || "").match(/BV[0-9A-Za-z]{10}/);
    const aiHit = aiBvMatch ? [{ bvid: aiBvMatch[0], url: `https://www.bilibili.com/video/${aiBvMatch[0]}/`, title: c.ai_reason }] : [];
    const allVerified = [...realIdHits, ...srcHits, ...aiHit];
    const ownHit = c.own_hit || (ownAuthor ? allVerified.find((h) => (h.author || "").trim().toLowerCase() === ownAuthor) : null);
    return { realIdHits, srcHits, aiHit, ownHit };
  }

  function renderClipCardHtml(c) {
    const frames = (c.frame_urls || []).slice(0, 3).map((u) => `<img src="${escapeAttr(u)}" loading="lazy" onerror="this.style.visibility='hidden'" />`).join("");
    const { realIdHits, srcHits, aiHit, ownHit } = getVerifiedBiliHits(c);
    const firstHit = ownHit || realIdHits[0] || srcHits[0] || aiHit[0] || null;
    const hitUrl = firstHit ? (firstHit.url || `https://www.bilibili.com/video/${firstHit.bvid}/`) : "";
    const dur = Number(c.duration_sec || 0);
    const durLabel = dur > 0
      ? (c.duration_str && c.duration_str !== "0:00" ? c.duration_str : `${Math.floor(dur / 60)}:${String(dur % 60).padStart(2, "0")}`)
      : (c.is_short ? "Shorts" : "?");
    let biliBadge = ownHit
      ? `<span class="tag pw-pill-purple">🟣 我自己发过</span>`
      : realIdHits.length ? `<span class="tag red">🔴 B站已有熟肉</span>`
      : srcHits.length ? `<span class="tag yellow">🟡 B站有同场切片</span>`
      : (c.bili_check_error || (c.bili_check_code && c.bili_check_code !== 0))
        ? `<span class="tag yellow" title="${escapeAttr(c.bili_check_error || "B站查重暂受限，请先安装防撞车助手油猴脚本后重试")}">⚠️ 未查重(请装防撞车脚本)</span>`
      : c.ai_check_state === "pending"
        ? `<span class="tag">⚪ 语义查重中…</span>`
      : c.ai_check_state === "failed"
        ? `<span class="tag yellow" title="语义查重这批没返回，仅基础查重未发现撞车，不代表确认没人做">⚠️ 语义查重未完成</span>`
      : `<span class="tag" title="仅基础查重未发现撞车，语义查重未覆盖/未完成，不代表确认没人做">⚪ 基础查重未发现</span>`;
    if (c.ai_status === "own") biliBadge = `<span class="tag pw-pill-purple">🟣 我自己发过</span>`;
    else if (c.ai_status === "red" && !ownHit) biliBadge = `<span class="tag red">🔴 B站已有熟肉</span>`;
    else if (c.ai_status === "yellow" && !ownHit && !realIdHits.length) biliBadge = `<span class="tag yellow">🟡 B站有相似内容</span>`;
    else if (c.ai_status === "green" && !ownHit && !realIdHits.length && !srcHits.length) biliBadge = `<span class="tag green">🟢 B站还没人做</span>`;
    return `
      <div class="clip-card" data-id="${escapeAttr(c.id || "")}">
        <div class="clip-frames">${frames}</div>
        <div class="clip-body">
          ${c.ai_zh_title ? `<div class="clip-title" style="color:var(--gold)">${escapeHtml(c.ai_zh_title)}</div><div class="muted small">${escapeHtml(c.title)}</div>` : `<div class="clip-title">${escapeHtml(c.title || c.id)}</div>`}
          <div class="clip-meta">
            <span class="tag lock-ok">⏱ ${escapeHtml(durLabel)} · ≤11分</span>
            <span class="tag">👁 ${Number(c.views || 0).toLocaleString()}</span>
            ${c.is_short ? `<span class="tag">Shorts</span>` : ""}
            ${biliBadge}
          </div>
          ${c.ai_reason ? `<div class="small" style="color:#cfd6e6">${escapeHtml(c.ai_reason)}</div>` : (firstHit && firstHit.title ? `<div class="muted small">疑似撞车：${escapeHtml(String(firstHit.title).slice(0, 42))}</div>` : "")}
          <div class="muted small">${escapeHtml(c.channel || "")}</div>
          <div class="clip-actions">
            <button class="btn primary btn-pick" data-id="${escapeAttr(c.id || "")}" data-url="${escapeAttr(c.url || "")}" data-title="${escapeAttr(c.title || "")}" data-ch="${escapeAttr(c.channel || "")}">✂️ 一键开烤</button>
            ${hitUrl
              ? `<a class="btn" href="${escapeAttr(hitUrl)}" target="_blank" rel="noopener" style="text-decoration:none;border-color:rgba(240,180,41,0.5);color:var(--yellow)" title="查看 B 站疑似撞车视频${firstHit && firstHit.bvid ? `（${escapeAttr(firstHit.bvid)}）` : ""}">🔗 看B站撞车</a>`
              : `<a class="btn" href="https://search.bilibili.com/all?keyword=${escapeAttr(encodeURIComponent(c.title || c.id || ""))}" target="_blank" rel="noopener" style="text-decoration:none" title="去 B 站搜索同名视频核对">🔍 搜B站同名</a>`}
            <a class="btn" href="${escapeAttr(c.url || "#")}" target="_blank" rel="noopener" style="text-decoration:none">↗ 油管</a>
          </div>
        </div>
      </div>`;
  }

  function renderRadar() {
    const hideHit = $("#fltNoHit") && $("#fltNoHit").checked;
    const filterFn = (c) => {
      const d = Number(c.duration_sec);
      if (isFinite(d) && d > MAX_DURATION_SEC) return false;
      if (!hideHit) return true;
      const { realIdHits, ownHit } = getVerifiedBiliHits(c);
      return !realIdHits.length && !ownHit && c.ai_status !== "red" && c.ai_status !== "own";
    };
    const regulars = (state.radar.candidates || []).filter(filterFn);
    const gtas = (state.radar.gta_hot_candidates || []).filter(filterFn);
    const groups = new Map();
    for (const c of regulars) {
      const names = (c.vtubers && c.vtubers.length) ? c.vtubers : ["其他候选"];
      const key = names[0];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    let html = "";
    for (const [charName, items] of groups.entries()) {
      const ava = lookupAvatarForName(charName);
      html += `
        <div class="radar-group">
          <div class="radar-group-head">
            ${ava ? `<img class="rg-ava" src="${escapeAttr(ava)}" onerror="this.style.display='none'" />` : `<div class="rg-ava">${escapeHtml(charName.slice(0, 2))}</div>`}
            <div class="rg-title">${escapeHtml(charName)}</div>
            <span class="rg-count">今日 ${items.length} 条候选</span>
          </div>
          <div class="card-grid">${items.map(renderClipCardHtml).join("")}</div>
        </div>`;
    }
    const enabledTopics = ((state.config && state.config.radar && state.config.radar.special_rules) || []).filter((x) => x.enabled !== false);
    if (gtas.length || enabledTopics.length) {
      html += `
        <div class="radar-group" style="border-color:var(--border-gold)">
          <div class="radar-group-head">
            <div class="rg-ava">🔥</div>
            <div class="rg-title">自定义关注话题目标（${enabledTopics.map((x) => escapeHtml(x.name)).join(" / ") || "热点专区"}）</div>
            <span class="rg-count">${gtas.length} 条高热</span>
            <button class="btn-mini btn-manage-topics" type="button" style="margin-left:auto">⚙️ 管理话题</button>
          </div>
          ${gtas.length ? `<div class="card-grid">${gtas.map(renderClipCardHtml).join("")}</div>` : `<div class="muted small">暂未抓取到该话题候选（点右上角「🔄 刷新今日推荐」即可更新）</div>`}
        </div>`;
    }
    const sec = $("#radarSections");
    if (sec) sec.innerHTML = html || `<div class="empty-state">暂无匹配的今日候选，点右上角「🔄 刷新今日推荐」拉取最新切片！</div>`;
    const meta = $("#radarMeta");
    if (meta) {
      const gen = formatLocalDateTime(state.radar && state.radar.generated_at);
      const allC1 = ((state.radar && state.radar.candidates) || []).length;
      const allC2 = ((state.radar && state.radar.gta_hot_candidates) || []).length;
      const countText = hideHit
        ? `显示 ${regulars.length}/${allC1} 条候选 · 热门活动专区 ${gtas.length}/${allC2} 条`
        : `今日候选 ${allC1} 条 · 热门活动专区 ${allC2} 条`;
      meta.textContent = `更新时间：${gen} · ${countText} · 已强制过滤 > 11 分钟视频`;
    }

    $$(".btn-pick").forEach((btn) => {
      btn.onclick = () => openCandidateInWorkbench(btn.dataset);
    });
    $$(".btn-manage-topics").forEach((btn) => {
      btn.onclick = () => openManageTopics();
    });
  }

  function lookupAvatarForName(name) {
    const low = (name || "").toLowerCase();
    const hit = state.catalog.find((c) => low.includes((c.cn || "").toLowerCase()) || (c.aliases || []).some((a) => low.includes(String(a).toLowerCase())));
    if (hit && hit.avatar) return hit.avatar;
    return "";
  }

  function allRadarCandidates() {
    return { regulars: (state.radar.candidates || []), gtas: (state.radar.gta_hot_candidates || []) };
  }

  function findRadarCandidate(id) {
    const all = allRadarCandidates();
    return all.regulars.find((c) => c.id === id) || all.gtas.find((c) => c.id === id) || null;
  }

  async function crossCheckCandidateById(id) {
    const c = findRadarCandidate(id);
    if (!c) throw new Error("未找到候选");
    const cookie = S.getBiliCookie ? S.getBiliCookie() : "";
    // 1) Search Bilibili with the YouTube ID (matches radar.py)
    try {
      const res = await P.biliSearch(c.id, { pageSize: 5, cookie });
      if (res && res.ok === false) {
        c.bili_check_code = Number(res.code !== undefined ? res.code : -1);
        c.bili_check_error = res.message || res.error || `B站接口受限 (${c.bili_check_code})`;
        return { blocked: true, code: c.bili_check_code, message: c.bili_check_error };
      }
      delete c.bili_check_code;
      delete c.bili_check_error;
      const hits = [];
      for (const it of (res.results || [])) {
        hits.push({
          bvid: it.bvid,
          url: it.url,
          title: it.title,
          author: it.author,
          duration: it.duration,
          pubdate: it.pubdate,
          match_type: "bili_search_yt_id",
        });
      }
      const seen = new Set(hits.map((h) => h.bvid));
      // 2) Search by original title too
      if (c.title && c.title.trim().length >= 6) {
        try {
          const res2 = await P.biliSearch(c.title.trim().slice(0, 60), { pageSize: 5, cookie });
          if (res2 && res2.ok === false && !hits.length) {
            c.bili_check_code = Number(res2.code !== undefined ? res2.code : -1);
            c.bili_check_error = res2.message || res2.error || `B站接口受限 (${c.bili_check_code})`;
            return { blocked: true, code: c.bili_check_code, message: c.bili_check_error };
          }
          for (const it of (res2.results || [])) {
            if (!it.bvid || seen.has(it.bvid)) continue;
            seen.add(it.bvid);
            hits.push({
              bvid: it.bvid, url: it.url, title: it.title, author: it.author,
              duration: it.duration, pubdate: it.pubdate, match_type: "bili_search_title",
            });
          }
        } catch (_) {}
      }
      // 3) For top hits, fetch view desc to enrich youtube_ids / own_author
      const enriched = [];
      for (const h of hits.slice(0, 6)) {
        let desc = "", yids = [];
        try {
          const v = await P.biliView(h.bvid, { cookie });
          if (v && v.ok) {
            desc = v.desc || "";
            yids = v.youtube_ids || [];
            if (v.author) h.author = v.author;
          }
        } catch (_) {}
        h.description = desc.slice(0, 400);
        h.youtube_ids = yids.length ? yids : (typeof Scanner !== "undefined" ? [] : []);
        if (!h.youtube_ids.length) {
          const m = `${h.title || ""} ${desc}`.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|live\/))([A-Za-z0-9_-]{11})/g);
          if (m) h.youtube_ids = m.map((x) => x.slice(-11));
        }
        enriched.push(h);
      }
      c.bilibili_id_hits = enriched.filter((h) => isVerifiedBiliHit(c, h));
      const ownAuthor = ((state.config && state.config.radar && state.config.radar.own_bili_author) || "").trim().toLowerCase();
      c.own_hit = ownAuthor ? (enriched.find((h) => (h.author || "").trim().toLowerCase() === ownAuthor) || null) : null;
      return { blocked: false, hits: c.bilibili_id_hits.length };
    } catch (e) {
      throw e;
    }
  }

  let dlModalRunId = 0;
  let dlModalCandidate = null;

  function closeDownloadModal() {
    dlModalRunId += 1;
    const modal = $("#downloadModal");
    if (modal) modal.classList.add("hidden");
  }

  function setDlModalProgress(pct, statusText, detailText) {
    const p = Math.max(0, Math.min(100, Math.round(Number(pct || 0))));
    if ($("#dlModalPct")) $("#dlModalPct").textContent = `${p}%`;
    if ($("#dlModalFill")) $("#dlModalFill").style.width = `${p}%`;
    if (statusText !== undefined && $("#dlModalStatus")) $("#dlModalStatus").textContent = statusText;
    if (detailText !== undefined && $("#dlModalDetail")) $("#dlModalDetail").textContent = detailText;
  }

  async function saveDownloadDirValue(rawDir, fromModal) {
    const dir = String(rawDir || "").trim();
    if (S.setDownloadDir) S.setDownloadDir(dir);
    state.config = state.config || {};
    state.config.download = Object.assign({}, state.config.download || {}, { save_dir: dir });
    if ($("#cfgDownloadDir") && $("#cfgDownloadDir").value.trim() !== dir) $("#cfgDownloadDir").value = dir;
    if ($("#dlModalDir") && $("#dlModalDir").value.trim() !== dir) $("#dlModalDir").value = dir;

    const statusEl = $("#dlDirStatus");
    const ping = P.downloadHelperPing ? await P.downloadHelperPing(1600) : { ok: false };
    if (ping && ping.ok && P.downloadHelperSetConfig) {
      try {
        const res = await P.downloadHelperSetConfig(dir);
        const resolved = (res && res.download_dir) || dir || "默认下载目录";
        if (statusEl) statusEl.textContent = `✅ 目录已保存并校验通过：${resolved}`;
        showToast("💾 下载目录已保存", resolved, { duration: 2800 });
        return { ok: true, download_dir: resolved };
      } catch (e) {
        const msg = e.message || "目录不可用，请检查路径是否正确";
        if (statusEl) statusEl.textContent = `❌ ${msg}`;
        if (fromModal) setDlModalProgress(0, "❌ 保存目录无效", msg);
        showToast("❌ 下载目录校验失败", msg, { duration: 3600 });
        return { ok: false, error: msg };
      }
    }
    const hint = dir ? `💾 已记住目录：${dir}（运行本地下载助手后会自动创建并生效）` : "💾 已恢复使用默认下载目录";
    if (statusEl) statusEl.textContent = hint;
    showToast("💾 下载目录已保存", dir || "默认下载目录", { duration: 2600 });
    return { ok: true, download_dir: dir };
  }

  function helperOutdated(ping) {
    const v = String((ping && ping.version) || "");
    if (!v) return true;
    const parts = v.split(".").map((x) => Number(x) || 0);
    return parts[0] < 1 || (parts[0] === 1 && parts[1] < 2);
  }

  async function refreshHelperStatus(showFeedback) {
    const el = $("#dlHelperStatus");
    const dirEl = $("#dlDirStatus");
    if (el) el.textContent = "⏳ 检测中...";
    const ping = P.downloadHelperPing ? await P.downloadHelperPing(1800) : { ok: false };
    if (ping && ping.ok && helperOutdated(ping)) {
      if (el) el.textContent = "⚠️ 本地下载助手版本旧：请重新下载最新版助手并重启（旧版下载完无法自动导入工作台）";
      if (showFeedback) showToast("⚠️ 下载助手版本旧", "请点「⬇️ 下载本地助手」更新到最新版「下载压制助手」后重启", { duration: 4200 });
      return false;
    }
    if (ping && ping.ok) {
      if (el) el.textContent = `✅ 本地下载助手已连接（v${ping.version}）`;
      try {
        const cfgRes = P.downloadHelperGetConfig ? await P.downloadHelperGetConfig() : null;
        const helperDir = (cfgRes && cfgRes.download_dir) || ping.download_dir || "";
        const localDir = S.getDownloadDir ? S.getDownloadDir() : "";
        if (!localDir && helperDir && $("#cfgDownloadDir")) {
          $("#cfgDownloadDir").placeholder = `当前默认：${helperDir}`;
        }
        if (dirEl && helperDir) {
          dirEl.textContent = `当前实际保存目录：${localDir || helperDir}`;
        }
      } catch (_) {}
      if (showFeedback) showToast("✅ 本地下载助手已连接", "点「✂️ 一键开烤」可自动下载并导入工作台", { duration: 2800 });
      return true;
    }
    if (el) el.textContent = "未检测到运行中的本地下载助手（可不装，直接拖入本地视频）";
    if (showFeedback) showToast("未检测到本地下载助手", "请先下载并运行本地下载助手，或直接拖入本地视频开烤", { duration: 3400 });
    return false;
  }

  async function startModalDownload() {
    if (!dlModalCandidate) return;
    const runId = ++dlModalRunId;
    const cand = dlModalCandidate;
    if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.add("hidden");
    if ($("#dlModalProgWrap")) $("#dlModalProgWrap").classList.remove("hidden");
    setDlModalProgress(2, "正在连接本地下载助手...", "即将自动下载并转入熟肉工作台");

    const ping = P.downloadHelperPing ? await P.downloadHelperPing(2200) : { ok: false };
    if (runId !== dlModalRunId) return;
    if (!ping || !ping.ok) {
      setDlModalProgress(0, "未检测到本地下载助手", "你可以下载并运行本地助手后重试，也可以直接拖入已备好的本地视频。");
      if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
      return;
    }
    if (helperOutdated(ping)) {
      setDlModalProgress(0, "⚠️ 本地下载助手版本旧", "旧版助手下载完无法自动导入工作台。请先关闭旧助手，重新下载最新版「下载压制助手」运行后再点重新下载。");
      if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
      return;
    }

    const customDir = ($("#dlModalDir") && $("#dlModalDir").value.trim()) || (S.getDownloadDir ? S.getDownloadDir() : "");
    if (customDir && S.setDownloadDir) S.setDownloadDir(customDir);

    let jobId = "";
    let actualDir = customDir || ping.download_dir || "";
    try {
      const startRes = await P.downloadViaHelper(cand.url, cand.title, customDir);
      if (runId !== dlModalRunId) return;
      jobId = startRes.job_id;
      if (startRes.download_dir) actualDir = startRes.download_dir;
      setDlModalProgress(6, "已开始下载视频...", actualDir ? `保存目录：${actualDir}` : "正在拉取视频流...");
    } catch (e) {
      if (runId !== dlModalRunId) return;
      setDlModalProgress(0, "❌ 启动下载失败", e.message || String(e));
      if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
      return;
    }

    for (let i = 0; i < 600; i++) {
      await new Promise((r) => setTimeout(r, 1200));
      if (runId !== dlModalRunId) return;
      let st;
      try {
        st = await P.downloadHelperStatus(jobId);
      } catch (e) {
        setDlModalProgress(0, "❌ 本地下载助手连接中断", e.message || "请确认本地下载助手窗口仍在运行");
        if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
        return;
      }
      if (runId !== dlModalRunId) return;
      if (st.status === "error") {
        setDlModalProgress(0, "❌ 下载失败", st.message || "视频下载出错，请重试或手动拖入本地视频");
        if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
        return;
      }
      if (st.status === "done") {
        setDlModalProgress(96, "下载完成，正在自动导入工作台...", st.file ? `已保存到：${st.file}` : "正在载入视频到工作台...");
        try {
          const fallbackDlName = st.filename || (st.file ? String(st.file).split(/[\\/]/).pop() : "");
          const fetched = await P.downloadHelperFetchFile(jobId, fallbackDlName);
          if (runId !== dlModalRunId) return;
          const videoFile = (fetched && fetched.file) ? fetched.file : fetched;
          const videoName = (fetched && fetched.filename) || (videoFile && videoFile.name) || fallbackDlName || "video.mp4";
          setDlModalProgress(99, "正在校验视频时长并创建项目...", videoName);
          const imported = await importLocalVideoFile(videoFile, {
            title: cand.title,
            source_url: cand.url,
            channel: cand.channel,
            force_new: true,
          });
          if (runId !== dlModalRunId) return;
          if (imported && imported.ok) {
            setDlModalProgress(100, "✅ 已导入工作台！", "请确认上方标黄的「🎯 文字扫描区」后点击「① 提取字幕」");
            closeDownloadModal();
            switchPage("workbench");
            showToast("✅ 视频已自动导入工作台", "请确认标黄的「🎯 文字扫描区」后点击「① 提取字幕」", { duration: 4200 });
          } else {
            setDlModalProgress(0, "⚠️ 导入工作台未完成", (imported && imported.reason) || "请检查视频时长是否超过 11 分钟");
          }
        } catch (e) {
          if (runId !== dlModalRunId) return;
          setDlModalProgress(95, "⚠️ 视频已下载但自动导入失败", `${e.message || e}（可直接把已下载的视频拖入下方继续开烤）`);
          if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
        }
        return;
      }
      if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.add("hidden");
      const pct = Math.max(6, Math.min(94, Number(st.progress || 0)));
      const msg = st.message ? `下载进度：${st.message}` : (actualDir ? `保存目录：${actualDir}` : "正在下载...");
      setDlModalProgress(pct, `正在下载视频（${Math.round(pct)}%）...`, msg);
    }
    setDlModalProgress(0, "⚠️ 下载等待超时", "请检查本地下载助手窗口状态，或直接拖入本地视频。");
    if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.remove("hidden");
  }

  function openCandidateInWorkbench(ds) {
    dlModalCandidate = {
      id: ds.id || "",
      url: ds.url || "",
      title: ds.title || "未命名切片",
      channel: ds.ch || "",
    };
    const modal = $("#downloadModal");
    if (!modal) {
      switchPage("workbench");
      createProject({
        title: dlModalCandidate.title,
        source_url: dlModalCandidate.url,
        channel: dlModalCandidate.channel,
      }).catch((e) => showLog("❌ 创建项目失败", e.message || String(e)));
      return;
    }
    if ($("#dlModalTitle")) $("#dlModalTitle").textContent = dlModalCandidate.title;
    if ($("#dlModalMeta")) $("#dlModalMeta").textContent = dlModalCandidate.channel ? `频道：${dlModalCandidate.channel}` : "准备自动下载并转入工作台";
    if ($("#dlModalDir")) $("#dlModalDir").value = S.getDownloadDir ? S.getDownloadDir() : "";
    if ($("#dlModalOfflineBox")) $("#dlModalOfflineBox").classList.add("hidden");
    modal.classList.remove("hidden");
    startModalDownload();
  }

  // Bounded concurrency pool: run async fn over items with at most `limit` in flight.
  async function mapPool(items, limit, fn) {
    const list = Array.isArray(items) ? items : [];
    const max = Math.max(1, Number(limit) || 3);
    const results = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (true) {
        const i = next++;
        if (i >= list.length) return;
        try { results[i] = await fn(list[i], i); }
        catch (e) { results[i] = { __error: e }; }
      }
    };
    const workers = [];
    for (let k = 0; k < Math.min(max, list.length); k++) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  // Excluded / favorite channel matchers (fuzzy by name or @handle).
  function normChKey(s) {
    let v = String(s || "").trim().toLowerCase();
    if (v.startsWith("@")) v = v.slice(1);
    v = v.replace(/\s+/g, " ");
    return v;
  }
  function channelMatches(c, ch) {
    if (!ch) return false;
    const hay = `${c && c.channel || ""}`.toLowerCase();
    const hayNorm = normChKey(hay);
    const names = [ch.name, ch.handle, ch.title, ch.owner].filter(Boolean).map(normChKey).filter(Boolean);
    if (!names.length) return false;
    for (const n of names) {
      if (hay && (hay.includes(n) || hayNorm.includes(n))) return true;
      if (hay && n.includes(hayNorm) && hayNorm.length >= 3) return true;
    }
    return false;
  }
  function isExcludedByChannel(c, radarCfg) {
    const list = (radarCfg && radarCfg.excluded_channels) || [];
    if (!list.length) return false;
    const maxSec = Number(radarCfg.excluded_short_max_sec === undefined ? 180 : radarCfg.excluded_short_max_sec);
    const dur = Number(c && c.duration_sec || 0);
    // Excluded channels are skipped when the clip is short (<= excluded_short_max_sec);
    // for Shorts with unknown duration (0), treat as short.
    const isShortEnough = (dur > 0 && isFinite(dur)) ? dur <= maxSec : Boolean(c && c.is_short);
    if (!isShortEnough && dur > maxSec) return false;
    for (const ch of list) {
      if (channelMatches(c, ch)) return true;
    }
    return false;
  }
  function isFavoriteByChannel(c, radarCfg) {
    const list = (radarCfg && radarCfg.favorite_channels) || [];
    if (!list.length) return false;
    for (const ch of list) {
      if (channelMatches(c, ch)) return true;
    }
    return false;
  }

  // Fair per-target aggregation: every tracked target gets up to `perTargetMax` clips,
  // sorted by (within_11min, views). Shared clips append additional target names to vtubers.
  function buildFairRadarCandidates(perTargetClips, opts) {
    const o = opts || {};
    const perTargetMax = Math.max(1, Number(o.perTargetMax) || 6);
    const maxTotal = Number(o.maxTotal) || 0;
    const seen = new Map(); // id -> row
    const order = []; // target order -> list of clip ids (best first)
    const targetIdsPerClip = new Map();
    for (const group of perTargetClips || []) {
      const t = group.target || {};
      const name = t.cn || t.id || "候选";
      const clips = (group.candidates || [])
        .filter((c) => c && c.id)
        .filter((c) => {
          const d = Number(c.duration_sec);
          return !(isFinite(d) && d > MAX_DURATION_SEC);
        })
        .slice()
        .sort((a, b) => (Number(Boolean(b.within_11min)) - Number(Boolean(a.within_11min))) || (Number(b.views || 0) - Number(a.views || 0)))
        .slice(0, perTargetMax);
      for (const c of clips) {
        const vid = String(c.id);
        if (!seen.has(vid)) {
          seen.set(vid, Object.assign({}, c, {
            vtubers: [name],
            agency: t.agency || c.agency || "",
            bilibili_id_hits: c.bilibili_id_hits || [],
            bilibili_source_hits: c.bilibili_source_hits || [],
          }));
          targetIdsPerClip.set(vid, [name]);
        } else {
          const row = seen.get(vid);
          const names = row.vtubers || [];
          if (!names.includes(name)) names.push(name);
          row.vtubers = names;
          if (!row.agency && t.agency) row.agency = t.agency;
        }
      }
      order.push(clips.map((c) => String(c.id)));
    }
    // Interleave (round-robin) across targets so each target is represented in the early positions,
    // then cap to maxTotal if provided.
    const outIds = [];
    const emitted = new Set();
    const maxLen = order.reduce((m, arr) => Math.max(m, arr.length), 0);
    for (let pos = 0; pos < maxLen; pos++) {
      for (const arr of order) {
        const vid = arr[pos];
        if (!vid || emitted.has(vid)) continue;
        emitted.add(vid);
        outIds.push(vid);
        if (maxTotal && outIds.length >= maxTotal) break;
      }
      if (maxTotal && outIds.length >= maxTotal) break;
    }
    return outIds.map((id) => seen.get(id)).filter(Boolean);
  }

  async function runRadarScan() {
    const cfg = state.config || {};
    const radarCfg = cfg.radar || {};
    const targets = (radarCfg.targets || []).slice();
    if (!targets.length) {
      alertModal("请先在「🎭 管人图鉴 & 追踪」里选择至少一个追踪目标");
      return;
    }
    const maxDur = Math.min(MAX_DURATION_SEC, Number(radarCfg.max_duration_sec || MAX_DURATION_SEC));
    const windowDays = Math.max(1, Number(radarCfg.window_days || 7));
    const includeShorts = radarCfg.include_shorts !== false;
    const perTargetMax = Math.max(1, Number(radarCfg.per_target_max || 6));
    const maxTotal = Math.max(60, targets.length * perTargetMax);
    const gtaList = [];
    const cookie = S.getBiliCookie ? S.getBiliCookie() : "";
    showLog("📡 正在刷新今日推荐", `正在检索全部 ${targets.length} 位追踪目标最近 ${windowDays} 天的 YouTube 切片（仅 ≤ 11 分钟）...`);
    // 1) Scan ALL targets with a bounded concurrency pool (3 in flight)
    let doneCount = 0;
    const perTargetResults = await mapPool(targets, 3, async (t) => {
      try {
        const data = await P.ytRadar({
          query: t.query || t.cn,
          max_duration_sec: maxDur,
          window_days: windowDays,
          include_shorts: includeShorts,
          limit: 12,
        });
        doneCount += 1;
        return { target: t, candidates: data.candidates || [] };
      } catch (e) {
        doneCount += 1;
        showLog("⚠️ 雷达检索部分失败", `${t.cn || t.id}: ${e.message || e}`);
        return { target: t, candidates: [], __error: e };
      }
    });
    // Flatten + filter per target (kana / excluded / favorites), keep per-target groups for fair quotas
    const groupsFiltered = [];
    const excludedSkipped = [];
    const favBoost = [];
    for (const grp of perTargetResults) {
      if (!grp || grp.__error) continue;
      const t = grp.target || {};
      const kept = [];
      for (const c of (grp.candidates || [])) {
        if (!c || !c.id) continue;
        const d = Number(c.duration_sec);
        if (isFinite(d) && d > MAX_DURATION_SEC) continue;
        if (!isWithinWindowDays(c, windowDays)) continue;
        if (t.require_jp_kana !== false && c.title && !/[\u3040-\u309F\u30A0-\u30FF]/.test(c.title)) continue;
        if (isExcludedByChannel(c, radarCfg)) { excludedSkipped.push(c); continue; }
        const row = Object.assign({}, c, {
          vtubers: [t.cn || t.id || "候选"],
          agency: t.agency || "",
          is_favorite_channel: isFavoriteByChannel(c, radarCfg),
        });
        kept.push(row);
      }
      groupsFiltered.push({ target: t, candidates: kept });
    }
    const candidates = buildFairRadarCandidates(groupsFiltered, { perTargetMax, maxTotal });
    const seen = new Map(candidates.map((c) => [String(c.id), c]));
    if (excludedSkipped.length) {
      showLog("🚫 已跳过避雷频道短切", `共过滤 ${excludedSkipped.length} 条命中避雷频道且 ≤ ${Number(radarCfg.excluded_short_max_sec === undefined ? 180 : radarCfg.excluded_short_max_sec)}s 的候选`);
    }
    // 2) Special rules (topics) — scan with concurrency pool too
    const topicJobs = [];
    for (const sr of (radarCfg.special_rules || [])) {
      if (sr.enabled === false) continue;
      for (const q of (sr.queries || []).slice(0, 2)) topicJobs.push({ sr, q });
    }
    const topicResults = await mapPool(topicJobs, 3, async (job) => {
      try {
        const data = await P.ytRadar({ query: job.q, max_duration_sec: maxDur, window_days: windowDays, include_shorts: includeShorts, limit: 6 });
        return { sr: job.sr, candidates: data.candidates || [] };
      } catch (_) { return { sr: job.sr, candidates: [] }; }
    });
    for (const res of topicResults) {
      if (!res || !res.candidates) continue;
      const sr = res.sr || {};
      for (const c of res.candidates) {
        if (!c.id || seen.has(String(c.id))) continue;
        if (Number(c.views || 0) < Number(sr.min_views || 20000)) continue;
        const d = Number(c.duration_sec);
        if (isFinite(d) && d > MAX_DURATION_SEC) continue;
        if (!isWithinWindowDays(c, windowDays)) continue;
        if (isExcludedByChannel(c, radarCfg)) continue;
        const row = Object.assign({}, c, {
          agency: sr.name || "热门话题",
          vtubers: [sr.name || "热门话题"],
          is_favorite_channel: isFavoriteByChannel(c, radarCfg),
          bilibili_source_hits: [],
        });
        seen.set(String(c.id), row);
        gtaList.push(row);
        if (gtaList.length >= (Number(sr.max_picks || 3) * 2)) break;
      }
    }
    // 3) Bilibili recent pool (pageSize=30 per target, 1 request each, low concurrency)
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const isRateLimitedCode = (code) => Number(code) === -412 || Number(code) === -352;
    const biliViewCache = (state._biliViewCache = state._biliViewCache || new Map());
    const biliSearchCache = (state._biliSearchCache = state._biliSearchCache || new Map());
    const ytResolveCache = (state._ytResolveCache = state._ytResolveCache || new Map());
    let biliRateLimited = false;
    let biliBlockedCode = 0;
    let biliBlockedMsg = "";

    const cachedBiliView = async (bvid) => {
      if (!bvid) return null;
      if (biliViewCache.has(bvid)) return biliViewCache.get(bvid);
      if (biliRateLimited) return null;
      try {
        const v = await P.biliView(bvid, { cookie });
        if (v && v.ok) {
          const rec = {
            desc: String(v.desc || "").slice(0, 600),
            youtube_ids: Array.isArray(v.youtube_ids) ? v.youtube_ids : [],
            author: v.author || "",
            duration_sec: Number(v.duration_sec || 0),
          };
          biliViewCache.set(bvid, rec);
          return rec;
        }
        if (v && isRateLimitedCode(v.code)) {
          biliRateLimited = true;
          if (!biliBlockedCode) { biliBlockedCode = Number(v.code); biliBlockedMsg = v.message || `B站风控(${v.code})`; }
        }
      } catch (_) {}
      return null;
    };

    const cachedBiliSearchId = async (ytId) => {
      const key = String(ytId || "").trim();
      if (!key) return { ok: true, results: [] };
      if (biliSearchCache.has(key)) return biliSearchCache.get(key);
      if (biliRateLimited) return { ok: false, blocked: true, code: biliBlockedCode, message: biliBlockedMsg, results: [] };
      try {
        const res = await P.biliSearch(key, { pageSize: 5, cookie });
        if (res && res.ok === false) {
          if (isRateLimitedCode(res.code)) biliRateLimited = true;
          if (!biliBlockedCode) { biliBlockedCode = Number(res.code !== undefined ? res.code : -1); biliBlockedMsg = res.message || res.error || ""; }
          return { ok: false, blocked: true, code: res.code, message: res.message || res.error || "", results: [] };
        }
        const out = { ok: true, results: (res && res.results) || [] };
        biliSearchCache.set(key, out);
        return out;
      } catch (e) {
        return { ok: false, results: [], error: e && e.message };
      }
    };

    const biliRecent = {};
    const biliResults = await mapPool(targets, 2, async (t) => {
      const kw = (t.bili_kw || t.cn || "").trim();
      if (!kw) return { t, results: [], ok: true };
      if (biliRateLimited) return { t, results: [], ok: false, code: biliBlockedCode, message: biliBlockedMsg };
      try {
        const res = await P.biliSearch(kw, { pageSize: 30, order: "pubdate", cookie });
        if (res && res.ok === false) {
          if (isRateLimitedCode(res.code)) biliRateLimited = true;
          return { t, results: [], ok: false, code: res.code, message: res.message || res.error };
        }
        return { t, results: (res.results || []).slice(0, 30), ok: true };
      } catch (e) { return { t, results: [], ok: false, code: -1, message: e && e.message }; }
    });
    const bvToPoolEntries = new Map();
    for (const br of biliResults) {
      if (!br || !br.t) continue;
      if (!br.ok && !biliBlockedCode) {
        biliBlockedCode = Number(br.code !== undefined ? br.code : -1);
        biliBlockedMsg = br.message || `B站接口受限 (${biliBlockedCode})`;
      }
      const kw = (br.t.bili_kw || br.t.cn || "").trim();
      if (!kw) continue;
      const list = (br.results || []).map((r) => ({
        bvid: r.bvid, url: r.url, title: r.title, author: r.author,
        duration: r.duration, pubdate: r.pubdate, play: r.play, desc: "", youtube_ids: [],
      }));
      biliRecent[br.t.cn || kw] = list;
      for (const e of list) {
        if (!e.bvid) continue;
        if (!bvToPoolEntries.has(e.bvid)) bvToPoolEntries.set(e.bvid, []);
        bvToPoolEntries.get(e.bvid).push(e);
      }
    }

    // 3b) Gently enrich recent pool descriptions/youtube_ids (cached, 2 concurrent + pacing, circuit-breaks on -412/-352)
    const poolBvs = Array.from(bvToPoolEntries.keys()).slice(0, 45);
    await mapPool(poolBvs, 2, async (bv) => {
      if (biliRateLimited) return;
      const wasCached = biliViewCache.has(bv);
      const info = await cachedBiliView(bv);
      if (info) {
        for (const e of (bvToPoolEntries.get(bv) || [])) {
          e.desc = info.desc;
          e.youtube_ids = info.youtube_ids;
        }
      }
      if (!wasCached && !biliRateLimited) await sleepMs(180);
    });

    // 3c) Fetch YouTube clip descriptions to extract source_stream_ids (YouTube-only, 0 Bilibili quota)
    const allCands = candidates.concat(gtaList);
    await mapPool(allCands.slice(0, 30), 4, async (c) => {
      if (!c || !c.id || (c.source_stream_ids && c.source_stream_ids.length)) return;
      if (ytResolveCache.has(c.id)) {
        c.source_stream_ids = ytResolveCache.get(c.id);
        return;
      }
      try {
        const info = await P.ytResolve(c.id);
        const sids = (info && Array.isArray(info.source_stream_ids)) ? info.source_stream_ids : [];
        ytResolveCache.set(c.id, sids);
        c.source_stream_ids = sids;
      } catch (_) {
        c.source_stream_ids = [];
      }
    });

    // 4) Pass A: Cross-check ALL candidates against enriched Bilibili pool (0 extra Bilibili requests)
    const ownAuthor = (radarCfg.own_bili_author || "").trim().toLowerCase();
    const allPool = [];
    const poolByYtId = new Map();
    for (const arr of Object.values(biliRecent)) {
      for (const e of arr) {
        allPool.push(e);
        for (const yid of (e.youtube_ids || [])) {
          const low = String(yid || "").toLowerCase();
          if (!low) continue;
          if (!poolByYtId.has(low)) poolByYtId.set(low, []);
          poolByYtId.get(low).push(e);
        }
      }
    }
    for (const c of allCands) {
      c.bilibili_id_hits = c.bilibili_id_hits || [];
      c.bilibili_source_hits = c.bilibili_source_hits || [];
      const vidLow = String(c.id || "").toLowerCase();
      // 4a) Exact clip ID in Bilibili pool description
      if (vidLow && poolByYtId.has(vidLow)) {
        for (const e of poolByYtId.get(vidLow)) {
          if (!c.bilibili_id_hits.some((h) => h.bvid === e.bvid)) {
            c.bilibili_id_hits.push(Object.assign({}, e, { match_type: "pool_yt_id" }));
          }
        }
      }
      // 4b) Source stream ID in Bilibili pool description (promote to red if duration matches within 12s)
      for (const sid of (c.source_stream_ids || [])) {
        const sLow = String(sid || "").toLowerCase();
        if (!sLow || !poolByYtId.has(sLow)) continue;
        for (const e of poolByYtId.get(sLow)) {
          if (isDurationClose(c.duration_sec, e.duration, 12)) {
            if (!c.bilibili_id_hits.some((h) => h.bvid === e.bvid)) {
              c.bilibili_id_hits.push(Object.assign({}, e, { match_type: "source_same_dur", matched_source_id: sid }));
            }
          } else if (!c.bilibili_source_hits.some((h) => h.bvid === e.bvid)) {
            c.bilibili_source_hits.push(Object.assign({}, e, { match_type: "recent_pool_desc", matched_source_id: sid }));
          }
        }
      }
      // 4c) Exact original title in pool
      const orig = (c.title || "").trim().toLowerCase();
      if (orig.length >= 6) {
        for (const e of allPool) {
          if (`${e.title || ""} ${e.desc || ""}`.toLowerCase().includes(orig)) {
            if (!c.bilibili_id_hits.some((h) => h.bvid === e.bvid)) {
              c.bilibili_id_hits.push(Object.assign({}, e, { match_type: "pool_orig_title" }));
            }
          }
        }
      }
    }

    // 5) Pass B: Throttled, deduplicated direct Bilibili search for unhit candidates (clip ID + source stream IDs)
    // Skip candidates already matched in pool; deduplicate search keys globally; 1 concurrent + 320ms pacing + circuit breaker.
    const unhitCands = allCands.filter((c) => !(c.bilibili_id_hits && c.bilibili_id_hits.length));
    for (const c of unhitCands) {
      if (biliRateLimited) break;
      const keysToSearch = [{ key: c.id, kind: "clip" }];
      for (const sid of (c.source_stream_ids || []).slice(0, 2)) {
        if (sid && sid.toLowerCase() !== String(c.id || "").toLowerCase()) {
          keysToSearch.push({ key: sid, kind: "source" });
        }
      }
      for (const job of keysToSearch) {
        if (biliRateLimited) break;
        const wasCached = biliSearchCache.has(job.key);
        const sr = await cachedBiliSearchId(job.key);
        if (!wasCached && !biliRateLimited) await sleepMs(320);
        if (!sr || !sr.ok || !sr.results.length) continue;
        const keyLow = String(job.key).toLowerCase();
        for (const it of sr.results.slice(0, 5)) {
          if (!it || !it.bvid || biliRateLimited) continue;
          const vCached = biliViewCache.has(it.bvid);
          const vInfo = await cachedBiliView(it.bvid);
          if (!vCached && !biliRateLimited) await sleepMs(160);
          const h = {
            bvid: it.bvid, url: it.url, title: it.title, author: (vInfo && vInfo.author) || it.author,
            duration: it.duration, pubdate: it.pubdate,
            description: (vInfo && vInfo.desc) || "",
            youtube_ids: (vInfo && vInfo.youtube_ids) || [],
          };
          const hay = `${h.title || ""} ${h.description || ""} ${(h.youtube_ids || []).join(" ")}`.toLowerCase();
          if (job.kind === "clip") {
            h.match_type = "bili_search_yt_id";
            if (isVerifiedBiliHit(c, h) && !c.bilibili_id_hits.some((x) => x.bvid === h.bvid)) {
              c.bilibili_id_hits.push(h);
            }
          } else if (hay.includes(keyLow)) {
            if (isDurationClose(c.duration_sec, h.duration, 12)) {
              h.match_type = "source_same_dur";
              h.matched_source_id = job.key;
              if (!c.bilibili_id_hits.some((x) => x.bvid === h.bvid)) c.bilibili_id_hits.push(h);
            } else {
              h.match_type = "bili_search_source_id";
              h.matched_source_id = job.key;
              if (!c.bilibili_source_hits.some((x) => x.bvid === h.bvid)) c.bilibili_source_hits.push(h);
            }
          }
        }
        if (c.bilibili_id_hits.length) break;
      }
    }

    if (biliBlockedCode && !allPool.length) {
      for (const c of allCands) {
        const hasHits = (c.bilibili_id_hits && c.bilibili_id_hits.length) || (c.bilibili_source_hits && c.bilibili_source_hits.length);
        if (!hasHits && !c.bili_check_code) {
          c.bili_check_code = biliBlockedCode;
          c.bili_check_error = biliBlockedMsg || "B站接口风控拦截，请安装助手脚本";
        }
      }
    }
    if (ownAuthor) {
      for (const c of allCands) {
        const hit = (c.bilibili_id_hits || []).concat(c.bilibili_source_hits || []).find((h) => (h.author || "").trim().toLowerCase() === ownAuthor);
        if (hit) c.own_hit = hit;
      }
    }
    // 6) Favorite channels float to the top (stable sort within same favorite tier, keep per-target presence)
    const favFirst = candidates.slice().sort((a, b) => {
      const fa = Number(Boolean(a.is_favorite_channel || isFavoriteByChannel(a, radarCfg)));
      const fb = Number(Boolean(b.is_favorite_channel || isFavoriteByChannel(b, radarCfg)));
      if (fb !== fa) return fb - fa;
      return 0;
    });
    const payload = sanitizeRadarData({
      generated_at: new Date().toISOString(),
      candidates: favFirst,
      gta_hot_candidates: gtaList,
      bilibili_recent_by_vtuber: biliRecent,
    });
    state.radar = payload;
    saveRadarToStorage(payload);
    renderRadar();
    // 7) Optional AI semantic dedup if radar_dedup (or global default) configured.
    // Batched (5 per request) with a progress bar; each finished batch re-renders immediately.
    const slot = S.resolveSlot ? S.resolveSlot(cfg, "radar_dedup") : null;
    if (slot && S.isLLMReady && S.isLLMReady(slot) && candidates.length) {
      const progWrap = $("#dedupProgWrap");
      const setDedupProg = (done, total, text) => {
        if (!progWrap) return;
        progWrap.classList.remove("hidden");
        const pct = total ? Math.round((done / total) * 100) : 0;
        if ($("#dedupProgFill")) $("#dedupProgFill").style.width = pct + "%";
        if ($("#dedupProgText")) $("#dedupProgText").textContent = text;
        if ($("#dedupProgPct")) $("#dedupProgPct").textContent = pct + "%";
      };
      for (const c of candidates.concat(gtaList)) c.ai_check_state = "pending";
      renderRadar();
      try {
        setDedupProg(0, 1, `🤖 B 站语义查重中（模型：${slot.model}）…`);
        const dedup = await AI.radarSemanticDedup(payload, cfg, {
          slot,
          batch_size: 5,
          on_progress: ({ done, total, batch, batches, failed, error }) => {
            setDedupProg(done, total, `🤖 B 站语义查重 ${done}/${total}（第 ${batch}/${batches} 批${failed ? `，${failed} 批失败已跳过${error ? `：${error}` : ""}` : ""}）`);
            saveRadarToStorage(state.radar);
            renderRadar();
          },
        });
        state.radar = sanitizeRadarData(dedup);
        saveRadarToStorage(state.radar);
        renderRadar();
        if (dedup.ai_dedup_failed_batches) {
          showLog("⚠️ 语义查重部分批次失败", `${dedup.ai_dedup_failed_batches} 批重试后仍失败已跳过，其余批次结果已更新到卡片。原因：${(dedup.ai_dedup_errors || []).join("；")}`);
        }
      } catch (e) {
        showLog("⚠️ 语义查重跳过（已保留基础查重结果）", e.message || String(e));
      } finally {
        if (progWrap) setTimeout(() => progWrap.classList.add("hidden"), 2500);
      }
    }
    const vtuberSet = new Set();
    for (const c of candidates) for (const v of (c.vtubers || [])) vtuberSet.add(v);
    const biliMsg = biliBlockedCode && !allPool.length
      ? `⚠️ B站风控(${biliBlockedCode})未完成查重，请装助手脚本`
      : `B 站熟肉池 ${allPool.length} 条`;
    showLog("✅ 今日推荐已刷新", `共保留 ${candidates.length} 条候选（覆盖 ${vtuberSet.size}/${targets.length} 位追踪目标，全部 ≤ 11 分钟） · ${biliMsg}`);
    return payload;
  }

  async function crossCheckCandidateByIdWithCookie(c, cookie) {
    try {
      const res = await P.biliSearch(c.id, { pageSize: 5, cookie });
      if (res && res.ok === false) {
        c.bili_check_code = Number(res.code !== undefined ? res.code : -1);
        c.bili_check_error = res.message || res.error || `B站接口受限 (${c.bili_check_code})`;
        return { blocked: true, code: c.bili_check_code, message: c.bili_check_error };
      }
      delete c.bili_check_code;
      delete c.bili_check_error;
      const hits = [];
      for (const it of (res.results || [])) {
        hits.push({
          bvid: it.bvid, url: it.url, title: it.title, author: it.author,
          duration: it.duration, pubdate: it.pubdate, match_type: "bili_search_yt_id",
        });
      }
      // Verify each fuzzy search result against the exact ID / title first
      const verified = [];
      for (const h of hits.slice(0, 6)) {
        try {
          const v = await P.biliView(h.bvid, { cookie });
          if (v && v.ok) {
            h.description = String(v.desc || "").slice(0, 400);
            h.youtube_ids = v.youtube_ids || [];
            if (v.author) h.author = v.author;
          }
        } catch (_) {}
        if (isVerifiedBiliHit(c, h)) verified.push(h);
      }
      // Merge with any existing verified hits instead of discarding them
      const prev = (c.bilibili_id_hits || []).filter((h) => h && h.bvid && h.match_type !== "bili_search_yt_id" && isVerifiedBiliHit(c, h));
      const seenBv = new Set(verified.map((h) => h.bvid));
      c.bilibili_id_hits = verified.concat(prev.filter((h) => !seenBv.has(h.bvid)));
      return { blocked: false };
    } catch (e) {
      return { blocked: false, error: e && e.message };
    }
  }

  // ---------------------------------------------------------------------------
  // PAGE 2: WORKBENCH
  // ---------------------------------------------------------------------------
  function makeProjectId() {
    const d = new Date();
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return `${ymd}_web_${Math.random().toString(36).slice(2, 8)}`;
  }

  async function createProject(meta) {
    const pid = meta.project_id || makeProjectId();
    const row = await S.saveProjectMeta({
      project_id: pid,
      title: meta.title || "未命名切片",
      source_url: meta.source_url || "",
      channel: meta.channel || "",
      duration_sec: meta.duration_sec || 0,
      delivery: meta.delivery || {},
      created_at: new Date().toISOString(),
    });
    await loadProjects(pid);
    return row;
  }

  async function loadProjects(selectPid) {
    state.projects = (await S.listProjects()) || [];
    const sel = $("#projectSelect");
    if (sel) {
      sel.innerHTML = state.projects.length
        ? state.projects.map((p) => `<option value="${escapeAttr(p.project_id)}">${escapeHtml(p.project_id)} · ${escapeHtml(String(p.title || "").slice(0, 26))}</option>`).join("")
        : `<option value="">（暂无本地项目）</option>`;
    }
    let savedPid = null;
    try { savedPid = localStorage.getItem("vcs_last_project"); } catch (_) {}
    const hasSaved = savedPid && state.projects.some((p) => p.project_id === savedPid);
    const target = selectPid || state.currentPid || (hasSaved ? savedPid : (state.projects[0] && state.projects[0].project_id));
    if (target) await openProject(target);
    else {
      state.currentPid = null;
      state.currentSubs = [];
      state.currentMeta = null;
      renderSubsTable();
      renderDelivery({});
      updateUndoClearBtn();
    }
  }

  async function openProject(pid) {
    if (!pid) return;
    state.currentPid = pid;
    try { localStorage.setItem("vcs_last_project", pid); } catch (_) {}
    state.selectedSubIds.clear();
    const meta = await S.getProjectMeta(pid);
    state.currentMeta = meta || { project_id: pid, title: "", delivery: {} };
    const projMode = String((state.currentMeta && state.currentMeta.ocr_mode) || "").trim();
    if (projMode && $("#ocrModeSelect") && ["vision_api", "audio_asr", "scan_only"].includes(projMode)) {
      $("#ocrModeSelect").value = projMode;
      if (state.syncModeUi) state.syncModeUi();
    }
    state.currentSubs = (await S.loadSubs(pid)) || [];
    if (A.unifyColors) A.unifyColors(state.currentSubs);
    state.pendingRecheck = await S.loadRecheckPending(pid);
    if (state.pendingRecheck && !state.pendingRecheck.reviewed_ids) {
      state.pendingRecheck = null;
    }
    const dirTxt = $("#projectDirText");
    if (dirTxt) dirTxt.textContent = `${pid} · 本地项目`;
    renderDelivery((state.currentMeta && state.currentMeta.delivery) || {});
    // Restore video blob from IndexedDB if present
    const vid = $("#videoPlayer");
    if (vid) {
      const blob = await S.loadVideoBlob(pid);
      if (blob) {
        setVideoSource(blob, state.currentMeta.filename || "video");
      } else if (!state.currentVideoBlob) {
        vid.style.display = "none";
        const emp = $("#videoEmpty");
        if (emp) emp.style.display = "block";
      }
    }
    renderSheetsPreview(pid);
    renderSubsTable();
    updateUndoClearBtn();
    syncSavedJobCardFromSubs();
  }

  function setVideoSource(blob, filename) {
    const vid = $("#videoPlayer");
    if (!vid) return;
    if (state.currentVideoUrl) {
      try { URL.revokeObjectURL(state.currentVideoUrl); } catch (_) {}
    }
    state.currentVideoBlob = blob;
    state.currentVideoUrl = URL.createObjectURL(blob);
    vid.src = state.currentVideoUrl;
    vid.style.display = "block";
    const emp = $("#videoEmpty");
    if (emp) emp.style.display = "none";
    vid.load();
  }

  async function renderSheetsPreview(pid) {
    const box = $("#sheetDetails");
    const strip = $("#sheetStrip");
    if (!box || !strip) return;
    let sheets = [];
    try { sheets = await S.listSheets(pid); } catch (_) {}
    if (!sheets.length) {
      box.classList.add("pw-hidden");
      strip.innerHTML = "";
      return;
    }
    box.classList.remove("pw-hidden");
    strip.innerHTML = sheets.map((sh, i) => `<img class="pw-sheet-thumb" data-sheet-idx="${i}" src="${sh.dataUrl}" title="${escapeAttr(sh.name)}" />`).join("");
    strip.querySelectorAll(".pw-sheet-thumb").forEach((img) => {
      img.onclick = () => {
        const sh = sheets[Number(img.dataset.sheetIdx)];
        if (!sh || !sh.dataUrl) return;
        const box = $("#sheetLightbox");
        const big = $("#sheetLightboxImg");
        if (box && big) { big.src = sh.dataUrl; box.classList.remove("hidden"); }
      };
    });
    const lb = $("#sheetLightbox");
    if (lb && !lb.dataset.bound) {
      lb.dataset.bound = "1";
      const closeLb = () => lb.classList.add("hidden");
      lb.addEventListener("click", (e) => { if (e.target === lb || e.target.id === "btnCloseLightbox") closeLb(); });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLb(); });
    }
  }

  async function importLocalVideoFile(file, extraMeta) {
    if (!file) return { ok: false, reason: "未选择视频文件" };
    const metaOpt = extraMeta && typeof extraMeta === "object" ? extraMeta : {};
    showLog("📂 正在校验本地视频时长", `文件：${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)...`);
    // Validate metadata on a hidden video element before creating project
    const check = await new Promise((resolve) => {
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.muted = true;
      const objUrl = URL.createObjectURL(file);
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        try { URL.revokeObjectURL(objUrl); probe.removeAttribute("src"); probe.load(); } catch (_) {}
        resolve(res);
      };
      probe.onloadedmetadata = () => {
        const dur = Number(probe.duration || 0);
        done({ ok: true, duration: dur, width: probe.videoWidth, height: probe.videoHeight });
      };
      probe.onerror = () => done({ ok: false, duration: 0, reason: "浏览器无法解码该视频格式" });
      probe.src = objUrl;
      setTimeout(() => done({ ok: false, duration: 0, reason: "读取视频元数据超时" }), 12000);
    });
    if (!check.ok) {
      alertModal(`❌ 无法载入视频：${check.reason}`);
      showLog("❌ 视频载入失败", check.reason);
      return { ok: false, reason: check.reason };
    }
    const verdict = validateVideoDuration(check.duration);
    if (!verdict.ok) {
      const ghUrl = (C && C.GITHUB_RELEASES_URL) || "";
      alertModal(`⛔ ${verdict.reason}\n\n如需处理超过 11 分钟的切片或一键压制，请前往 GitHub 下载本地 GPU 完整版：\n${ghUrl}`, "纯网页轻量版锁定 ≤ 11 分钟切片");
      showLog("⛔ 视频被 11 分钟硬锁拦截", `${verdict.reason}（可去下载本地完整版处理长视频）`);
      return { ok: false, reason: verdict.reason };
    }
    // Create / reuse project for this file
    const pid = metaOpt.project_id || (metaOpt.force_new ? makeProjectId() : (state.currentPid || makeProjectId()));
    const title = metaOpt.title || file.name.replace(/\.[^.]+$/, "");
    await S.saveProjectMeta({
      project_id: pid,
      title,
      source_url: metaOpt.source_url || (state.currentMeta && state.currentMeta.source_url) || "",
      channel: metaOpt.channel || (state.currentMeta && state.currentMeta.channel) || "",
      filename: file.name,
      duration_sec: Math.round(check.duration * 100) / 100,
      delivery: metaOpt.force_new ? {} : ((state.currentMeta && state.currentMeta.delivery) || {}),
      created_at: new Date().toISOString(),
    });
    try { await S.saveVideoRef(pid, file, file.name); } catch (_) {}
    setVideoSource(file, file.name);
    await loadProjects(pid);
    showLog("✅ 本地视频已载入（≤ 11 分钟校验通过）", `${file.name} · 时长 ${check.duration.toFixed(1)}s · ${check.width}x${check.height}`);
    return { ok: true, project_id: pid, duration: check.duration };
  }

  function updateUndoClearBtn() {
    const btn = $("#btnUndoClearSubs");
    if (!btn) return;
    const pid = state.currentPid;
    const hasUndo = Boolean(pid && state.lastClearedSubs && state.lastClearedSubs.pid === pid && Array.isArray(state.lastClearedSubs.subs) && state.lastClearedSubs.subs.length);
    if (hasUndo) {
      btn.style.display = "";
      btn.textContent = `↩️ 撤回清空 (${state.lastClearedSubs.subs.length}条)`;
    } else {
      btn.style.display = "none";
    }
  }

  function updateVisionRecheckBtns() {
    if ($("#btnVisionRecheck")) $("#btnVisionRecheck").style.display = "none";
    if ($("#btnWbVisionRecheck")) $("#btnWbVisionRecheck").style.display = "none";
    const fltWrap = $("#fltWarnOnly") && $("#fltWarnOnly").closest("label");
    if (fltWrap) fltWrap.style.display = "none";
  }

  function updateSelBadge() {
    const n = state.selectedSubIds.size;
    if ($("#selCountBadge")) $("#selCountBadge").textContent = n ? `已选 ${n} 行` : "勾选行改样式";
    updateVisionRecheckBtns();
  }

  function syncSavedJobCardFromSubs() {
    if (state.activeJob) return;
    const total = (state.currentSubs || []).length;
    const warns = (state.currentSubs || []).filter((s) => s.warning).length;
    const pending = state.pendingRecheck;
    const pendingN = pending && Array.isArray(pending.changes) ? pending.changes.length : (pending && pending.reviewed_ids ? pending.reviewed_ids.length : 0);
    const card = $("#wbJobCard");
    if (!card) return;
    if (pendingN > 0) {
      card.classList.remove("hidden");
      $("#wbJobStatusPill").className = "tag green";
      $("#wbJobStatusPill").textContent = "待应用";
      $("#wbJobTitle").textContent = `✅ 视觉复核完成：已修正 ${pendingN} 条，等待你确认应用到下方字幕轴`;
      $("#wbJobStage").textContent = warns > 0 ? `· 当前字幕轴仍有 ${warns} 条待替换` : "· 点击右侧绿色按钮正式写入";
      $("#wbJobPct").textContent = "100%";
      $("#wbJobFill").style.width = "100%";
      $("#wbJobDetail").textContent = "视觉 AI 识别结果已暂存，点右侧「✅ 应用复核结果到字幕轴」即可正式写入并清除标黄；或点「丢弃复核」保留原字幕。";
      $("#btnWbPause").style.display = "none";
      $("#btnWbCancel").style.display = "none";
      if ($("#btnWbVisionRecheck")) $("#btnWbVisionRecheck").style.display = "none";
      if ($("#btnWbApplyRecheck")) {
        $("#btnWbApplyRecheck").style.display = "inline-block";
        $("#btnWbApplyRecheck").textContent = `✅ 应用复核结果到字幕轴 (${pendingN}条)`;
      }
      if ($("#btnWbDiscardRecheck")) $("#btnWbDiscardRecheck").style.display = "inline-block";
    } else if (warns > 0) {
      card.classList.remove("hidden");
      $("#wbJobStatusPill").className = "tag yellow";
      $("#wbJobStatusPill").textContent = "待复核";
      $("#wbJobTitle").textContent = `⚠️ 字幕轴共 ${total} 条，标黄 ${warns} 条`;
      $("#wbJobStage").textContent = "· 可点右侧金色按钮用视觉 AI 精准重认";
      $("#wbJobPct").textContent = "100%";
      $("#wbJobFill").style.width = "100%";
      $("#wbJobDetail").textContent = "直接点右侧金色「👁️ 视觉复核标黄/勾选行」用视觉 AI 精准重认，或先勾选指定行再复核。";
      $("#btnWbPause").style.display = "none";
      $("#btnWbCancel").style.display = "none";
      if ($("#btnWbApplyRecheck")) $("#btnWbApplyRecheck").style.display = "none";
      if ($("#btnWbDiscardRecheck")) $("#btnWbDiscardRecheck").style.display = "none";
      if ($("#btnWbVisionRecheck")) {
        $("#btnWbVisionRecheck").style.display = "inline-block";
        updateVisionRecheckBtns();
      }
    } else {
      card.classList.add("hidden");
    }
  }

  function renderDelivery(d) {
    const list = [];
    if (d && d.literal_title) list.push({ lbl: "直译标题", text: d.literal_title });
    ((d && d.anti_clickbait_titles) || []).forEach((t, i) => list.push({ lbl: `防标题党 ${i + 1}`, text: t }));
    const titles = $("#titlesList");
    if (titles) {
      titles.innerHTML = list.length
        ? list.map((it) => `<div class="copy-item"><span><strong style="color:var(--gold)">[${it.lbl}]</strong> ${escapeHtml(it.text)}</span><button class="btn-mini copy-title-btn" data-text="${escapeAttr(it.text)}">复制</button></div>`).join("")
        : `<span class="muted small">点「② AI 翻译 & 自动查错」后自动生成</span>`;
      $$(".copy-title-btn").forEach((b) => { b.onclick = () => copyText(b.dataset.text || ""); });
    }
    const tl = ((d && d.timeline) || []).join("\n");
    const tags = ((d && d.cast_and_tags) || []).join(" ");
    const tpl = (state.config && state.config.delivery && state.config.delivery.bio_template) || "{url}\n{orig_title}";
    const bio = tpl.replace("{url}", (state.currentMeta && state.currentMeta.source_url) || "").replace("{orig_title}", (state.currentMeta && state.currentMeta.title) || "");
    const bioEl = $("#bioOutput");
    if (bioEl) bioEl.value = bio;
    const tlEl = $("#timelineOutput");
    if (tlEl) tlEl.value = [tl, tags ? `\n推荐标签：${tags}` : ""].filter(Boolean).join("\n");
  }

  function styleOptionsHtml(current) {
    const opts = [];
    for (const k of Object.keys(state.palette)) opts.push(`${k}_1L`, `${k}_2L`, `${k}_BIG`);
    if (current && !opts.includes(current)) opts.unshift(current);
    return opts.map((s) => `<option value="${escapeAttr(s)}" ${s === current ? "selected" : ""}>${escapeHtml(s)}</option>`).join("");
  }

  function renderSubsTable() {
    const warnOnly = $("#fltWarnOnly") && $("#fltWarnOnly").checked;
    const total = state.currentSubs.length;
    const warns = state.currentSubs.filter((s) => s.warning).length;
    if ($("#subStats")) $("#subStats").textContent = `共 ${total} 条 · ⚠️ 疑似异常 ${warns} 条`;
    updateVisionRecheckBtns();
    const rows = warnOnly ? state.currentSubs.filter((s) => s.warning) : state.currentSubs;
    const tbody = $("#subTbody");
    if (!tbody) return;
    tbody.innerHTML = rows.map((s) => {
      const checked = state.selectedSubIds.has(s.id) ? "checked" : "";
      const customTag = (s.custom_pri || s.custom_font || s.custom_size)
        ? `<span class="tag" style="margin-top:3px;display:inline-block;border-color:${s.custom_pri || "var(--border-gold)"};color:${s.custom_pri || "var(--gold)"}">🎨 ${escapeHtml(s.custom_font || "自定义")}${s.custom_size ? " " + s.custom_size + "px" : ""}</span>`
        : "";
      return `
        <tr class="sub-row ${s.warning ? "warn-row" : ""}" data-id="${s.id}">
          <td><input type="checkbox" class="sub-chk" data-id="${s.id}" ${checked} /></td>
          <td><div>${s.id}</div><button type="button" class="btn-mini btn-del-row" data-id="${s.id}" style="margin-top:4px;padding:1px 5px;font-size:11px;line-height:1.2;opacity:0.75" title="删除这一行（可撤回）">×</button></td>
          <td>
            <div class="time-link" data-t="${Number(s.start || 0)}" title="点击跳转预览">▶ ${fmtSec(s.start)}</div>
            <div style="display:flex;gap:3px;margin-top:3px">
              <input type="number" step="0.1" class="input sub-t-start" data-id="${s.id}" value="${Number(s.start || 0).toFixed(1)}" style="width:52px;padding:2px 4px;font-size:11px" title="开始秒数" />
              <input type="number" step="0.1" class="input sub-t-end" data-id="${s.id}" value="${Number(s.end || 0).toFixed(1)}" style="width:52px;padding:2px 4px;font-size:11px" title="结束秒数" />
            </div>
          </td>
          <td>
            <select class="select sub-style" data-id="${s.id}" style="padding:3px;font-size:11px;width:100%">${styleOptionsHtml(s.style || "WHITE_1L")}</select>
            ${customTag}
          </td>
          <td>
            <input class="ja-input" data-id="${s.id}" value="${escapeAttr(s.ja || "")}" placeholder="日语原文（可编辑修正 OCR 扫错）" title="OCR 识别的日语原文，可直接编辑修正；改完再点 AI 翻译会按修正后的原文译" />
            <input class="zh-input" data-id="${s.id}" value="${escapeAttr(s.zh || "")}" placeholder="输入中文字幕..." />
            ${s.warning ? `<div class="warn-badge">⚠️ ${escapeHtml(s.warning)}</div>` : ""}
          </td>
        </tr>`;
    }).join("");

    $$(".sub-chk").forEach((cb) => {
      cb.onchange = () => {
        const id = Number(cb.dataset.id);
        if (cb.checked) state.selectedSubIds.add(id); else state.selectedSubIds.delete(id);
        updateSelBadge();
      };
    });
    $$(".time-link").forEach((el) => { el.onclick = () => { const v = $("#videoPlayer"); if (v) { v.currentTime = Number(el.dataset.t) + 0.05; updateLiveOverlay(); } }; });
    $$(".sub-t-start").forEach((inp) => { inp.onchange = () => { const it = state.currentSubs.find((x) => x.id === Number(inp.dataset.id)); if (it) { it.start = Math.max(0, Number(inp.value || 0)); updateLiveOverlay(); scheduleAutoSaveSubs(); } }; });
    $$(".sub-t-end").forEach((inp) => { inp.onchange = () => { const it = state.currentSubs.find((x) => x.id === Number(inp.dataset.id)); if (it) { it.end = Math.max(it.start + 0.1, Number(inp.value || 0)); updateLiveOverlay(); scheduleAutoSaveSubs(); } }; });
    $$(".zh-input").forEach((inp) => { inp.oninput = () => { const it = state.currentSubs.find((x) => x.id === Number(inp.dataset.id)); if (it) { it.zh = inp.value; if (Array.isArray(it.spans) && it.spans.map((sp) => sp.text).join("").replace(/\s+/g, "") !== inp.value.replace(/\s+/g, "")) delete it.spans; updateLiveOverlay(); scheduleAutoSaveSubs(); } }; });
    $$(".ja-input").forEach((inp) => {
      inp.oninput = () => {
        const it = state.currentSubs.find((x) => x.id === Number(inp.dataset.id));
        if (!it) return;
        it.ja = inp.value; it.ja_edited = true;
        if (it.warning) {
          it.warning = "";
          const tr = inp.closest("tr");
          if (tr) { tr.classList.remove("warn-row"); const wb = tr.querySelector(".warn-badge"); if (wb) wb.remove(); }
          const total = state.currentSubs.length;
          const warns = state.currentSubs.filter((x) => x.warning).length;
          if ($("#subStats")) $("#subStats").textContent = `共 ${total} 条 · ⚠️ 疑似异常 ${warns} 条`;
          updateVisionRecheckBtns();
        }
        updateLiveOverlay(); scheduleAutoSaveSubs();
      };
    });
    $$(".sub-style").forEach((sel) => { sel.onchange = () => { const it = state.currentSubs.find((x) => x.id === Number(sel.dataset.id)); if (it) { it.style = sel.value; updateLiveOverlay(); scheduleAutoSaveSubs(); } }; });
    $$(".btn-del-row").forEach((btn) => { btn.onclick = () => deleteSubsByIds([Number(btn.dataset.id)]); });
    updateSelBadge();
  }

  async function deleteSubsByIds(ids) {
    const idSet = new Set((ids || []).map(Number).filter((x) => isFinite(x)));
    if (!idSet.size) return;
    const before = state.currentSubs.length;
    const remaining = state.currentSubs.filter((s) => !idSet.has(Number(s.id)));
    const removed = before - remaining.length;
    if (!removed) return;
    const snapshot = JSON.parse(JSON.stringify(state.currentSubs));
    state.lastClearedSubs = { pid: state.currentPid, subs: snapshot };
    remaining.forEach((s, i) => { s.id = i + 1; });
    state.currentSubs = remaining;
    state.selectedSubIds.clear();
    if ($("#chkAllSubs")) $("#chkAllSubs").checked = false;
    renderSubsTable();
    updateLiveOverlay();
    updateUndoClearBtn();
    if (state.currentPid) await S.saveSubs(state.currentPid, remaining);
    showLog("🗑️ 已删除字幕行", `已删除 ${removed} 条（剩余 ${remaining.length} 条），误删可点「↩️ 撤回删除」恢复`);
  }

  let _subsTimer = null;
  function scheduleAutoSaveSubs(delay) {
    if (!state.currentPid) return;
    if (_subsTimer) clearTimeout(_subsTimer);
    const pid = state.currentPid;
    _subsTimer = setTimeout(() => {
      S.saveSubs(pid, state.currentSubs).catch(() => {});
    }, delay || 800);
  }

  function parseFontScaleVal(raw, fallback) {
    const n = Number(raw);
    if (!isFinite(n) || n <= 0) return fallback === undefined ? 1 : fallback;
    const ratio = n >= 10 ? n / 100 : n;
    return Math.max(0.3, Math.min(5.0, Math.round(ratio * 100) / 100));
  }

  function currentSubCfg() {
    const subCfg = Object.assign({}, (state.config && state.config.subtitles) || {});
    const ocrMode = (state.currentMeta && state.currentMeta.ocr_mode) || ($("#ocrModeSelect") && $("#ocrModeSelect").value) || "vision_api";
    subCfg.ocr_mode = ocrMode;
    if ($("#wbFontName")) {
      const wbFont = $("#wbFontName").value.trim();
      if (wbFont) subCfg.font_name = wbFont;
    }
    if ($("#wbFontSize")) {
      const wbSizeRaw = $("#wbFontSize").value.trim();
      const wbSizeNum = Number(wbSizeRaw);
      if (wbSizeRaw !== "" && isFinite(wbSizeNum) && wbSizeNum >= 12 && wbSizeNum <= 240) {
        subCfg.font_size = Math.round(wbSizeNum);
      } else {
        delete subCfg.font_size;
      }
    }
    if ($("#wbFontScale")) subCfg.font_scale = parseFontScaleVal($("#wbFontScale").value, subCfg.font_scale || 1);
    if ($("#wbFontMode")) subCfg.font_mode = $("#wbFontMode").value;
    if ($("#wbAutoFollow")) subCfg.auto_follow_pos = $("#wbAutoFollow").checked;
    if (ocrMode !== "vision_api") { subCfg.font_mode = "heavy"; subCfg.auto_follow_pos = false; }
    subCfg.auto_match_font = subCfg.font_mode === "match";
    return subCfg;
  }

  // Actual rendered video rect inside #videoStage (accounts for object-fit: contain pillarbox/letterbox)
  function getVideoRenderRect(stageEl, videoEl) {
    const stageW = (stageEl && stageEl.clientWidth) || 640;
    const stageH = (stageEl && stageEl.clientHeight) || 360;
    const vidW = (videoEl && videoEl.videoWidth) || 1920;
    const vidH = (videoEl && videoEl.videoHeight) || 1080;
    const vidAspect = vidW / Math.max(1, vidH);
    const stageAspect = stageW / Math.max(1, stageH);
    let renderW = stageW, renderH = stageH, offsetX = 0, offsetY = 0;
    if (vidAspect < stageAspect) {
      renderH = stageH;
      renderW = stageH * vidAspect;
      offsetX = (stageW - renderW) / 2;
    } else if (vidAspect > stageAspect) {
      renderW = stageW;
      renderH = stageW / vidAspect;
      offsetY = (stageH - renderH) / 2;
    }
    return { stageW, stageH, vidW, vidH, renderW, renderH, offsetX, offsetY };
  }

  // Live overlay preview mirrors ASS layout (92px stagger, auto-fit pos, colours)
  function updateLiveOverlay() {
    const v = $("#videoPlayer");
    const ov = $("#liveSubtitleOverlay");
    if (!v || !ov) return;
    const t = v.currentTime || 0;
    const actives = state.currentSubs
      .filter((s) => t >= Number(s.start) && t <= Number(s.end) && String(s.zh || "").trim())
      .sort((a, b) => Number(a.start) - Number(b.start));
    $$(".sub-row.active-row").forEach((r) => r.classList.remove("active-row"));
    if (!actives.length) {
      Array.from(ov.querySelectorAll(".sub-overlay-line")).forEach((el) => el.remove());
      ov.textContent = "";
      ov.dataset.posMode = "";
      return;
    }
    for (const s of actives) {
      const rowEl = document.querySelector(`.sub-row[data-id="${s.id}"]`);
      if (rowEl) rowEl.classList.add("active-row");
    }
    const subCfg = ensureAvailableFont(currentSubCfg());
    subCfg.mv1 = Number(($("#wbMv1") && $("#wbMv1").value) || subCfg.mv1 || 165);
    subCfg.mv2 = Number(($("#wbMv2") && $("#wbMv2").value) || subCfg.mv2 || 315);
    subCfg.font_scale = $("#wbFontScale") ? parseFontScaleVal($("#wbFontScale").value, subCfg.font_scale || 1) : (Number(subCfg.font_scale) || 1);
    const rect = getVideoRenderRect($("#videoStage"), v);
    const stageH = rect.stageH, stageW = rect.stageW;
    const renderW = rect.renderW, renderH = rect.renderH;
    const offsetX = rect.offsetX, offsetY = rect.offsetY;
    const scale = renderH / 1080;
    const scaleX = renderW / 1920;
    // 与压制一致：字号按宽度缩放，底部边距按实际画布比例换算（竖屏不放大）
    const vidW = rect.vidW, vidH = rect.vidH;
    const resScale = vidW / 1920;
    const bottomPx = (py) => Math.round(stageH - (offsetY + renderH) + renderH * ((1080 - py) * resScale / vidH));
    const bgOn = $("#wbSubBg") && $("#wbSubBg").checked;
    const laidOut = A.layoutActiveSubs ? A.layoutActiveSubs(actives, subCfg) : actives.map((s) => ({ sub: s, cx: 960, py: 800, an: 2, posMode: "", font: "" }));
    const keepIds = new Set();
    let firstPosMode = "";
    for (const lo of laidOut) {
      const active = lo.sub;
      const st = String(active.style || "WHITE_1L").toUpperCase();
      const baseKey = Object.keys(state.palette).find((k) => st.startsWith(k + "_")) || "WHITE";
      const [basePri, baseOut, baseSz, baseOw] = state.palette[baseKey] || ["#FFFFFF", "#141414", 72, 7];
      const pri = active.custom_pri || active.pri_color || basePri;
      const outC = active.custom_out || active.out_color || (active.pri_color && A.defaultOutlineFor ? A.defaultOutlineFor(pri) : baseOut);
      const sz = Number(lo.fontSize) || Number(active.custom_size) || baseSz;
      let fontFam = lo.font || active.custom_font || "";
      if (!fontFam) fontFam = subCfg.font_name || "Noto Sans SC Black";
      if (!firstPosMode) firstPosMode = lo.posMode || "";
      keepIds.add(String(active.id));
      let lineEl = ov.querySelector(`.sub-overlay-line[data-id="${active.id}"]`);
      if (!lineEl) {
        lineEl = document.createElement("div");
        lineEl.className = "sub-overlay-line";
        lineEl.dataset.id = String(active.id);
        ov.appendChild(lineEl);
      }
      lineEl.dataset.posMode = lo.posMode || "";
      lineEl.dataset.cx = String(lo.cx);
      lineEl.dataset.py = String(lo.py);
      lineEl.dataset.posAn = String(lo.an);
      if (lo.spans && lo.spans.length >= 2) {
        lineEl.textContent = "";
        for (const sp of lo.spans) {
          const spanEl = document.createElement("span");
          spanEl.textContent = String(sp.text || "").replace(/\\N/g, "\n");
          spanEl.style.color = sp.color;
          spanEl.style.webkitTextStroke = `${Math.max(1.5, Math.round((lo.outlineWidth || baseOw || 7) * scale * 2.2))}px ${sp.outline}`;
          spanEl.style.textShadow = "0 2px 5px rgba(0,0,0,0.85)";
          lineEl.appendChild(spanEl);
        }
      } else {
        lineEl.textContent = String(active.zh || "").replace(/\\N/g, "\n");
      }
      if (lo.posMode) {
        lineEl.style.left = `${Math.round(offsetX + (lo.cx / 1920) * renderW)}px`;
        lineEl.style.right = "auto";
        lineEl.style.width = "auto";
        lineEl.style.maxWidth = `${Math.round(renderW * 0.94)}px`;
        lineEl.style.whiteSpace = "pre-wrap";
        lineEl.style.transform = "translateX(-50%)";
        if (lo.an === 8) {
          lineEl.style.top = `${Math.round(offsetY + (lo.py / 1080) * renderH)}px`;
          lineEl.style.bottom = "auto";
        } else {
          // posMode py is a design-canvas (1080) coordinate: map into the
          // actual rendered video rect (handles portrait pillarbox & landscape letterbox).
          lineEl.style.bottom = `${Math.round(stageH - (offsetY + (lo.py / 1080) * renderH))}px`;
          lineEl.style.top = "auto";
        }
      } else {
        lineEl.style.left = "4%";
        lineEl.style.right = "4%";
        lineEl.style.width = "auto";
        lineEl.style.maxWidth = "none";
        lineEl.style.whiteSpace = "pre-wrap";
        lineEl.style.transform = "none";
        lineEl.style.top = "auto";
        lineEl.style.bottom = `${bottomPx(lo.py)}px`;
      }
      lineEl.style.fontFamily = `"${fontFam}", "Noto Sans SC", "Microsoft YaHei", sans-serif`;
      lineEl.style.fontWeight = "900";
      lineEl.style.fontSize = `${Math.max(12, Math.round(sz * subCfg.font_scale * scale))}px`;
      lineEl.style.color = pri;
      lineEl.style.background = bgOn ? "rgba(0,0,0,0.55)" : "transparent";
      lineEl.style.padding = bgOn ? "2px 10px" : "0";
      lineEl.style.borderRadius = "6px";
      lineEl.style.webkitTextStroke = `${Math.max(1.5, Math.round((lo.outlineWidth || baseOw || 7) * scale * 2.2))}px ${outC}`;
      lineEl.style.textShadow = "0 2px 5px rgba(0,0,0,0.85)";
    }
    Array.from(ov.querySelectorAll(".sub-overlay-line")).forEach((el) => {
      if (!keepIds.has(el.dataset.id)) el.remove();
    });
    ov.dataset.posMode = firstPosMode;
  }

  // Job UI helpers
  function renderJobUi(job, title) {
    const pct = Math.max(0, Math.min(100, Number(job.pct || job.progress || 0)));
    const st = job.status || "running";
    const map = {
      running: { txt: "运行中", cls: "yellow", icon: "⏳" },
      paused: { txt: "已暂停", cls: "", icon: "⏸" },
      done: { txt: "已完成", cls: "green", icon: "✅" },
      cancelled: { txt: "已取消", cls: "red", icon: "⏹" },
      error: { txt: "出错", cls: "red", icon: "❌" },
    };
    const stMap = map[st] || map.running;
    const logsTxt = (job.logs || []).join("\n");
    const card = $("#wbJobCard");
    if (card) card.classList.remove("hidden");
    if ($("#wbJobStatusPill")) { $("#wbJobStatusPill").className = `tag ${stMap.cls}`; $("#wbJobStatusPill").textContent = stMap.txt; }
    if ($("#wbJobTitle")) $("#wbJobTitle").textContent = `${stMap.icon} ${title}`;
    if ($("#wbJobStage")) $("#wbJobStage").textContent = job.stage ? `· ${job.stage}` : "";
    if ($("#wbJobPct")) $("#wbJobPct").textContent = `${pct.toFixed(0)}%`;
    if ($("#wbJobFill")) $("#wbJobFill").style.width = `${pct}%`;
    if ($("#wbJobDetail")) $("#wbJobDetail").textContent = job.error ? `❌ ${job.error}` : (job.detail || (st === "paused" ? "任务已暂停，点「▶ 继续」恢复" : ""));
    if ($("#wbJobLogs")) {
      $("#wbJobLogs").textContent = logsTxt;
      if (st === "error") $("#wbJobLogs").classList.remove("hidden");
      $("#wbJobLogs").scrollTop = $("#wbJobLogs").scrollHeight;
    }
    const active = st === "running" || st === "paused";
    if ($("#btnWbPause")) { $("#btnWbPause").style.display = active ? "inline-block" : "none"; $("#btnWbPause").textContent = st === "paused" ? "▶ 继续" : "⏸ 暂停"; }
    if ($("#btnWbCancel")) $("#btnWbCancel").style.display = active ? "inline-block" : "none";
    if ($("#btnWbVisionRecheck")) $("#btnWbVisionRecheck").style.display = active ? "none" : "inline-block";
    if ($("#btnWbApplyRecheck")) $("#btnWbApplyRecheck").style.display = "none";
    if ($("#btnWbDiscardRecheck")) $("#btnWbDiscardRecheck").style.display = "none";
    // log bar
    if ($("#logProgTrack")) $("#logProgTrack").classList.toggle("hidden", !active);
    if ($("#logProgFill")) $("#logProgFill").style.width = `${pct}%`;
    if ($("#logProgPct")) $("#logProgPct").textContent = `${pct.toFixed(0)}% ${job.stage ? "· " + job.stage : ""}`;
    if ($("#btnLogPause")) { $("#btnLogPause").classList.toggle("hidden", !active); $("#btnLogPause").textContent = st === "paused" ? "▶ 继续" : "⏸ 暂停"; }
    if ($("#btnLogCancel")) $("#btnLogCancel").classList.toggle("hidden", !active);
    const bar = $("#logBar");
    if (bar) {
      if (active) {
        bar.classList.remove("hidden");
        if ($("#logTitle")) $("#logTitle").textContent = `${stMap.icon} ${title}（${stMap.txt}）`;
        if ($("#logOutput")) {
          $("#logOutput").textContent = logsTxt;
          $("#logOutput").scrollTop = $("#logOutput").scrollHeight;
        }
      } else {
        bar.classList.add("hidden");
      }
    }
  }

  async function runAsyncJob(title, runner) {
    const job = { status: "running", pct: 0, stage: "启动中...", detail: "", logs: [], title };
    state.activeJob = job;
    state.control = Scanner.createControl ? Scanner.createControl() : { isCancelled: () => false, isPaused: () => false, waitIfPaused: async () => {} };
    const onLog = (msg) => {
      job.logs.push(String(msg));
      renderJobUi(job, title);
    };
    const setProgress = (p) => {
      if (typeof p === "number") job.pct = p;
      else if (p && typeof p === "object") {
        if (p.pct !== undefined) job.pct = p.pct;
        if (p.stage) job.stage = p.stage;
        if (p.detail !== undefined) job.detail = p.detail;
      }
      renderJobUi(job, title);
    };
    renderJobUi(job, title);
    try {
      const result = await runner({ ctrl: state.control, log: onLog, progress: setProgress, job });
      if (result && result.cancelled) {
        job.status = "cancelled";
        job.pct = 100;
        renderJobUi(job, title);
        showLog("⏹ 任务已取消", job.logs.join("\n"));
        return null;
      }
      job.status = "done";
      job.pct = 100;
      job.stage = "完成";
      renderJobUi(job, title);
      return result;
    } catch (e) {
      job.status = "error";
      job.error = e.message || String(e);
      job.logs.push(`❌ ${job.error}`);
      renderJobUi(job, title);
      return null;
    } finally {
      state.activeJob = null;
      state.control = null;
    }
  }

  async function doScan() {
    if (!state.currentPid) { alertModal("请先选择本地视频或从雷达点「一键开烤」创建项目"); return; }
    if (!state.currentVideoBlob) { alertModal("请先导入 ≤ 11 分钟的本地视频文件"); return; }
    const mode = $("#ocrModeSelect") ? $("#ocrModeSelect").value : "vision_api";
    const pid = state.currentPid;
    if (state.currentMeta) {
      state.currentMeta.ocr_mode = mode;
      try { await S.saveProjectMeta(state.currentMeta); } catch (_) {}
    }
    await runAsyncJob("① 提取字幕", async ({ ctrl, log, progress }) => {
      const cfg = state.config || {};
      const scanCfg = Object.assign({}, cfg.scan || {});
      if ($("#wbScanFps")) scanCfg.scan_fps = normalizeScanFpsTier($("#wbScanFps").value || 2);
      if ($("#hcDiffThreshold")) scanCfg.diff_threshold = Number($("#hcDiffThreshold").value || 0.035);
      const scanMode = $("#scanModeSelect") ? $("#scanModeSelect").value : "auto";
      scanCfg.scan_mode = scanMode;

      if (mode === "audio_asr") {
        log("开始 AI 听译：正在提取人声音频...");
        const events = await AI.transcribeAudioAsr({
          cfg, blob: state.currentVideoBlob,
          slot: S.resolveSlot(cfg, "audio_asr"),
          ctrl, on_log: log, on_progress: progress,
        });
        let out = events;
        if (scanCfg.dedup_adjacent_text !== false && Scanner.mergeDuplicateEvents) {
          const before = out.length;
          out = Scanner.mergeDuplicateEvents(out);
          log(`已自动合并同句/分段重复字幕：${before} → ${out.length} 条`);
        }
        state.currentSubs = out;
      if (A.unifyColors) A.unifyColors(state.currentSubs);
        await S.saveSubs(pid, out);
        renderSubsTable();
        updateLiveOverlay();
        syncSavedJobCardFromSubs();
        return { count: out.length };
      }

      // Browser frame extraction + contact sheets
      log(`开始浏览器抽帧（${Number(scanCfg.scan_fps || 5) > 5 ? "高精度档 · 5fps分段+边界精修" : "默认档 · 5fps快速"}）...`);
      const scanRes = await Scanner.scanVideo({
        src: state.currentVideoUrl,
        scan_cfg: scanCfg,
        project_id: pid,
        control: ctrl,
        storage: S,
        on_log: log,
        on_progress: progress,
      });
      if (scanRes.cancelled) return { cancelled: true };
      await renderSheetsPreview(pid);
      let events = scanRes.events || [];
      log(`抽帧完成：共扫描 ${scanRes.sampled} 帧，检出 ${events.length} 条候选硬字幕，生成 ${(scanRes.sheets || []).length} 张拼图`);

      if (mode === "vision_api" && events.length) {
        progress({ pct: 60, stage: "正在调用视觉 AI 识字翻译", detail: `0 / ${(scanRes.sheets || []).length} 张` });
        events = await AI.visionOcrSheets({
          cfg, events, sheets: scanRes.sheets || [],
          orig_title: (state.currentMeta && state.currentMeta.title) || "",
          slot: S.resolveSlot(cfg, "vision_ocr"),
          ctrl, on_log: log, on_progress: progress,
        });
        const before = events.length;
        events = Scanner.mergeDuplicateEvents(events);
        if (events.length < before) log(`已自动合并同句/分段重复字幕：${before} → ${events.length} 条`);
      } else if (mode === "scan_only") {
        log("只打轴模式：已保留抽帧时间段，请手动填写/听译字幕。");
      }
      state.currentSubs = events;
      if (A.unifyColors) A.unifyColors(state.currentSubs);
      await S.saveSubs(pid, events);
      renderSubsTable();
      updateLiveOverlay();
      syncSavedJobCardFromSubs();
      return { count: events.length };
    });
  }

  async function doTranslate() {
    if (!state.currentPid) { alertModal("请先选择项目"); return; }
    if (!state.currentSubs.length) { alertModal("暂无字幕数据，请先执行「① 提取字幕」"); return; }
    const pid = state.currentPid;
    const subsSnapshot = JSON.parse(JSON.stringify(state.currentSubs));
    await runAsyncJob("② AI 翻译 & 全片自动查错", async ({ ctrl, log, progress }) => {
      const cfg = state.config || {};
      const origTitle = (state.currentMeta && state.currentMeta.title) || "";
      const { events, delivery } = await AI.translateAndAuditText(subsSnapshot, cfg, origTitle, ctrl, log, progress);
      state.currentSubs = events;
      if (A.unifyColors) A.unifyColors(state.currentSubs);
      await S.saveSubs(pid, events);
      if (state.currentMeta) {
        state.currentMeta.delivery = delivery;
        await S.saveProjectMeta(state.currentMeta);
      }
      renderDelivery(delivery);
      renderSubsTable();
      updateLiveOverlay();
      syncSavedJobCardFromSubs();
      return { delivery };
    });
  }

  async function doVisionRecheck() {
    if (!state.currentPid) { alertModal("请先选择项目"); return; }
    if (!state.currentSubs.length) { alertModal("暂无字幕数据，请先提取字幕"); return; }
    let targetIds = Array.from(state.selectedSubIds);
    if (!targetIds.length) targetIds = state.currentSubs.filter((e) => String(e.warning || "").trim()).map((e) => e.id);
    if (!targetIds.length) { alertModal("请先勾选要复核的字幕行，或先运行「② AI 翻译 & 自动查错」生成警告行"); return; }
    const pid = state.currentPid;
    const subsSnapshot = JSON.parse(JSON.stringify(state.currentSubs));
    await runAsyncJob("视觉 AI 复核可疑行", async ({ ctrl, log, progress }) => {
      const cfg = state.config || {};
      const pending = await AI.visionRecheckRows({
        cfg, project_id: pid, events: subsSnapshot, target_ids: targetIds,
        orig_title: (state.currentMeta && state.currentMeta.title) || "",
        slot: S.resolveSlot(cfg, "vision_ocr"),
        ctrl, on_log: log, on_progress: progress,
      });
      state.pendingRecheck = pending;
      renderSubsTable();
      syncSavedJobCardFromSubs();
      showLog("👁️ 视觉复核完成（待应用）", `复核 ${pending.reviewed_ids.length} 行，修正 ${pending.changes.length} 条。请点「✅ 应用复核结果到字幕轴」。`);
      return pending;
    });
  }

  async function applyPendingRecheck() {
    if (!state.currentPid || !state.pendingRecheck) return;
    const pending = state.pendingRecheck;
    const res = AI.applyRecheckToEvents(state.currentSubs, pending);
    let subs = res.events;
    if ($("#hcDedupAdj") && $("#hcDedupAdj").checked && Scanner.mergeDuplicateEvents) {
      subs = Scanner.mergeDuplicateEvents(subs);
    }
    state.currentSubs = subs;
      if (A.unifyColors) A.unifyColors(state.currentSubs);
    state.pendingRecheck = null;
    await S.saveSubs(state.currentPid, subs);
    await S.saveRecheckPending(state.currentPid, null);
    renderSubsTable();
    updateLiveOverlay();
    syncSavedJobCardFromSubs();
    showLog("✅ 已应用复核结果到字幕轴", `共正式写入 ${res.applied} 条修正字幕并清除标黄（自动合并重复句后共 ${subs.length} 条）`);
  }

  async function discardPendingRecheck() {
    if (!state.currentPid) return;
    state.pendingRecheck = null;
    await S.saveRecheckPending(state.currentPid, null);
    renderSubsTable();
    syncSavedJobCardFromSubs();
    showLog("已丢弃暂存的视觉复核结果", "");
  }

  function downloadTextFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (_) {} }, 500);
  }


  const FALLBACK_LOCAL_FONTS = [
    "Noto Sans SC Black",
    "Noto Sans SC",
    "Source Han Sans CN Heavy",
    "Source Han Sans CN Bold",
    "Source Han Sans CN",
    "Microsoft YaHei Bold",
    "Microsoft YaHei",
    "PingFang SC",
    "Hiragino Sans GB",
    "SimHei",
    "Sarasa Gothic SC",
    "HarmonyOS Sans SC",
    "MiSans",
    "Alibaba PuHuiTi 2.0",
    "OPPO Sans",
    "STHeiti",
    "KaiTi",
  ];

  function populateFontLists(fontNames) {
    const merged = [];
    const seen = new Set();
    const pushName = (n) => {
      const v = String(n || "").trim();
      if (!v) return;
      const key = v.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(v);
    };
    const currentCfgFont = state.config && state.config.subtitles && state.config.subtitles.font_name;
    if (currentCfgFont) pushName(currentCfgFont);
    for (const f of (C.CURATED_BILI_FONTS || [])) pushName(f);
    for (const f of (fontNames || [])) pushName(f);
    for (const f of FALLBACK_LOCAL_FONTS) pushName(f);

    const dl = $("#systemFontsList");
    if (dl) {
      dl.innerHTML = merged.map((f) => `<option value="${escapeAttr(f)}"></option>`).join("");
    }
    const wbSel = $("#wbFontSelect");
    if (wbSel) {
      const activeFont = (state.config && state.config.subtitles && state.config.subtitles.font_name) || ($("#wbFontName") && $("#wbFontName").value.trim()) || merged[0] || "Noto Sans SC Black";
      wbSel.innerHTML = merged.map((f) => `<option value="${escapeAttr(f)}">${escapeHtml(f)}</option>`).join("");
      if (merged.includes(activeFont)) wbSel.value = activeFont;
    }
    const cfgPreset = $("#cfgFontPreset");
    if (cfgPreset) {
      const prevVal = (state.config && state.config.subtitles && state.config.subtitles.font_name) || cfgPreset.value;
      const curatedSet = new Set(C.CURATED_BILI_FONTS || []);
      const extraFonts = merged.filter((f) => !curatedSet.has(f));
      const oldGroup = cfgPreset.querySelector('optgroup[data-local-fonts="1"]');
      if (oldGroup) oldGroup.remove();
      if (extraFonts.length) {
        const og = document.createElement("optgroup");
        og.label = "已读取的本机/常用字体";
        og.dataset.localFonts = "1";
        og.innerHTML = extraFonts.map((f) => `<option value="${escapeAttr(f)}">${escapeHtml(f)}</option>`).join("");
        const customOpt = cfgPreset.querySelector('option[value="__custom__"]');
        if (customOpt) cfgPreset.insertBefore(og, customOpt); else cfgPreset.appendChild(og);
      }
      if (Array.from(cfgPreset.options).some((o) => o.value === prevVal)) cfgPreset.value = prevVal;
    }
    const sel = $("#selFontFamily");
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = `<option value="">默认字体</option>` + merged.map((f) => `<option value="${escapeAttr(f)}">${escapeHtml(f)}</option>`).join("");
      if (prev && merged.includes(prev)) sel.value = prev;
    }
    return merged;
  }

  async function loadLocalSystemFonts(openCustomInRules) {
    const statusEl = $("#localFontsStatus");
    const setStatus = (txt) => { if (statusEl) statusEl.textContent = txt; };
    if (typeof window.queryLocalFonts !== "function") {
      populateFontLists(FALLBACK_LOCAL_FONTS);
      const msg = "当前浏览器不支持自动读取本地字体，已填充常用字体列表；也可直接在输入框手动输入已安装字体名";
      setStatus(msg);
      showToast("ℹ️ 已载入常用字体列表", msg, { duration: 4200 });
      return;
    }
    setStatus("⏳ 正在读取本机字体...");
    try {
      const raw = await window.queryLocalFonts();
      const families = [];
      const seen = new Set();
      for (const f of (raw || [])) {
        const fam = String((f && f.family) || "").trim();
        if (!fam) continue;
        const k = fam.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        families.push(fam);
      }
      if (!families.length) {
        populateFontLists(FALLBACK_LOCAL_FONTS);
        const msg = "未读取到本机字体（可能未授权），已填充常用字体列表；也可直接手动输入字体名";
        setStatus(msg);
        showToast("ℹ️ 未读取到本机字体", msg, { duration: 4200 });
        return;
      }
      const isCjkLike = (s) => /[\u4e00-\u9fff]|Noto|Source Han|PingFang|YaHei|Hei|Song|Kai|Fang|Sans SC|Sarasa|HarmonyOS|MiSans|PuHuiTi|OPPO|Hiragino/i.test(s);
      families.sort((a, b) => {
        const ac = isCjkLike(a) ? 0 : 1;
        const bc = isCjkLike(b) ? 0 : 1;
        if (ac !== bc) return ac - bc;
        return a.localeCompare(b, "zh-CN");
      });
      populateFontLists(families);
      if (openCustomInRules && $("#cfgFontPreset")) {
        if ($("#cfgFontCustomWrap")) $("#cfgFontCustomWrap").style.display = "block";
      }
      const msg = `✅ 已读取 ${families.length} 个本机字体（已在下拉框中展开，点选即刻生效）`;
      setStatus(msg);
      showToast("✅ 已读取本机字体", `共载入 ${families.length} 个字体，工作台与配置页均已更新`, { duration: 3200 });
    } catch (e) {
      populateFontLists(FALLBACK_LOCAL_FONTS);
      const msg = "读取本地字体权限被拒绝或失败，已填充常用字体列表；你也可以直接手动输入本机已安装字体名";
      setStatus(msg);
      showToast("⚠️ 无法读取本机字体", msg, { duration: 4200 });
    }
  }

  function syncFontNameUi(fontName) {
    const val = String(fontName || "").trim() || "Noto Sans SC Black";
    state.config = state.config || {};
    state.config.subtitles = state.config.subtitles || {};
    state.config.subtitles.font_name = val;
    if ($("#wbFontName") && $("#wbFontName").value.trim() !== val) $("#wbFontName").value = val;
    const wbSel = $("#wbFontSelect");
    if (wbSel) {
      if (!Array.from(wbSel.options).some((o) => o.value === val)) {
        const opt = document.createElement("option"); opt.value = val; opt.textContent = val;
        wbSel.insertBefore(opt, wbSel.firstChild);
      }
      wbSel.value = val;
    }
    const cfgPreset = $("#cfgFontPreset");
    const inPreset = cfgPreset && Array.from(cfgPreset.options).some((o) => o.value === val && o.value !== "__custom__");
    if (cfgPreset) cfgPreset.value = inPreset ? val : "__custom__";
    if ($("#cfgFontCustomWrap")) $("#cfgFontCustomWrap").style.display = inPreset ? "none" : "block";
    if ($("#cfgFontName") && $("#cfgFontName").value.trim() !== val) $("#cfgFontName").value = val;
  }

  function ensureAvailableFont(subCfg) {
    try {
      const name = String(subCfg.font_name || "").trim() || "Noto Sans SC Black";
      subCfg.font_name = name;
      // Never overwrite user's explicitly chosen font_name; warn once if browser cannot verify it.
      if (document.fonts && typeof document.fonts.check === "function" && !document.fonts.check(`700 20px "${name}"`)) {
        window.__vcsWarnedFonts = window.__vcsWarnedFonts || new Set();
        if (!window.__vcsWarnedFonts.has(name)) {
          window.__vcsWarnedFonts.add(name);
          showLog("⚠️ 浏览器未检测到该字体（已保留你的设置）", `「${name}」暂未在当前页面检测到；预览可能暂用系统默认字体显示，ASS 导出仍将按「${name}」写入`);
        }
      }
      // Match mode never falls into thin YouYuan/SimSun; unavailable = user's chosen heavy font.
      if (/^(YouYuan|KaiTi)$/i.test(String(subCfg.font_round || ""))) subCfg.font_round = "Microsoft YaHei Bold";
      if (/^SimSun$/i.test(String(subCfg.font_serif || ""))) subCfg.font_serif = name;
      if (document.fonts && subCfg.font_round && !document.fonts.check(`700 20px "${subCfg.font_round}"`)) subCfg.font_round = "Microsoft YaHei Bold";
      if (document.fonts && subCfg.font_serif && !document.fonts.check(`700 20px "${subCfg.font_serif}"`)) subCfg.font_serif = name;
      subCfg.font_heavy = name;
    } catch (_) {}
    return subCfg;
  }

  function exportAss() {
    if (!state.currentSubs.length) { alertModal("暂无可导出的字幕，请先提取/翻译或手动添加字幕"); return; }
    const subCfg = currentSubCfg();
    const title = (state.currentMeta && state.currentMeta.title) || "VTuber Clip Studio";
    const vid = $("#videoPlayer");
    if (vid && vid.videoWidth) { subCfg.play_res_x = vid.videoWidth; subCfg.play_res_y = vid.videoHeight; }
    const content = A.buildAssContent(state.currentSubs, ensureAvailableFont(subCfg), title);
    const base = (state.currentPid || "subtitles").replace(/[^\w.-]+/g, "_");
    downloadTextFile(`${base}.ass`, "\ufeff" + content, "text/plain;charset=utf-8");
    showLog("⬇️ 已导出 .ass 字幕", `${base}.ass · 共 ${state.currentSubs.length} 条`);
  }

  function exportSrt() {
    if (!state.currentSubs.length) { alertModal("暂无可导出的字幕，请先提取/翻译或手动添加字幕"); return; }
    const content = A.buildSrtContent(state.currentSubs);
    const base = (state.currentPid || "subtitles").replace(/[^\w.-]+/g, "_");
    downloadTextFile(`${base}.srt`, "\ufeff" + content, "text/plain;charset=utf-8");
    showLog("⬇️ 已导出 .srt 字幕", `${base}.srt · 共 ${state.currentSubs.length} 条`);
  }

  // ---------------------------------------------------------------------------
  // PAGE 3: TARGETS (93-member catalog + local avatars)
  // ---------------------------------------------------------------------------
  function loadCatalog() {
    const base = (C.BUILTIN_CATALOG || []).map((c) => Object.assign({}, c, { avatar: `./avatars/${c.id}.jpg` }));
    const seenIds = new Set(base.map((c) => String(c.id || "").toLowerCase()));
    const savedTargets = (state.config && state.config.radar && state.config.radar.targets) || [];
    const customItems = savedTargets
      .filter((t) => t && t.id && !seenIds.has(String(t.id).toLowerCase()))
      .map((t) => Object.assign({ agency: "自定义", sub: t.handle || "自定义追踪", avatar: "" }, t));
    state.catalog = customItems.concat(base);
    renderTargetsPage();
    renderRadar();
  }

  function renderTargetsPage() {
    const targets = (state.config && state.config.radar && state.config.radar.targets) || [];
    const trackedKeys = new Set(targets.map((t) => String(t.id || t.cn || "").toLowerCase()));
    if ($("#trackedCount")) $("#trackedCount").textContent = targets.length;
    if ($("#navTargetCount")) $("#navTargetCount").textContent = targets.length;
    const q = (($("#catalogFilter") && $("#catalogFilter").value) || "").trim().toLowerCase();
    const filtered = state.catalog.filter((c) => {
      if (state.agencyFilter && c.agency !== state.agencyFilter) return false;
      if (q && !`${c.cn} ${c.sub} ${c.agency} ${(c.aliases || []).join(" ")}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const grid = $("#catalogGrid");
    if (grid) {
      grid.innerHTML = filtered.map((c) => {
        const isTracked = trackedKeys.has(String(c.id || c.cn || "").toLowerCase());
        return `
          <div class="portrait-card ${isTracked ? "tracked" : ""}" data-cid="${escapeAttr(c.id)}">
            <img src="${escapeAttr(c.avatar)}" loading="lazy" onerror="this.outerHTML='<div class=&quot;portrait-placeholder&quot;>${escapeHtml(String(c.cn || "?").slice(0, 2))}</div>'" />
            <div class="portrait-badge">${isTracked ? "✓ 已追踪" : "+ 加入"}</div>
            <div class="portrait-overlay">
              <div class="portrait-name">${escapeHtml(c.cn)}</div>
              <div class="portrait-sub">${escapeHtml(c.sub || c.agency || "")}</div>
            </div>
          </div>`;
      }).join("");
    }
    $$(".portrait-card").forEach((card) => {
      card.onclick = () => {
        const item = state.catalog.find((x) => x.id === card.dataset.cid);
        if (!item) return;
        const list = state.config.radar.targets;
        const idx = list.findIndex((t) => String(t.id || t.cn || "").toLowerCase() === String(item.id).toLowerCase());
        if (idx >= 0) list.splice(idx, 1);
        else {
          list.push({
            id: item.id, agency: item.agency, cn: item.cn, sub: item.sub, query: item.query,
            bili_kw: item.bili_kw, aliases: item.aliases || [], yt_search: item.yt_search || "",
            handle: item.handle || "", avatar: item.avatar || "",
            require_jp_kana: item.require_jp_kana !== false,
            hardsub_required: item.hardsub_required !== false,
          });
        }
        renderTargetsPage();
        scheduleAutoSaveConfig("💾 追踪名单已自动保存", 300);
      };
    });
    const grid2 = $("#trackedGrid");
    if (grid2) {
      grid2.innerHTML = targets.length
        ? targets.map((t, idx) => {
            const item = state.catalog.find((c) => c.id === t.id);
            const ava = t.avatar || (item && item.avatar) || "";
            return `
              <div class="tracked-item">
                ${ava ? `<img class="mini-ava" src="${escapeAttr(ava)}" onerror="this.style.display='none'" />` : `<div class="mini-ava">${escapeHtml(String(t.cn || "?").slice(0, 2))}</div>`}
                <div class="tracked-info">
                  <div class="t-name">${escapeHtml(t.cn)}</div>
                  <div class="t-meta"><span>搜索词：${escapeHtml(t.query)}</span> · <span>B站查重：${escapeHtml(t.bili_kw)}</span></div>
                </div>
                <div class="tracked-ops">
                  <label class="chip" style="padding:2px 7px;font-size:11px"><input type="checkbox" class="t-hardsub" data-idx="${idx}" ${t.hardsub_required !== false ? "checked" : ""} /> 必须带原生字幕</label>
                  <label class="chip" style="padding:2px 7px;font-size:11px"><input type="checkbox" class="t-kana" data-idx="${idx}" ${t.require_jp_kana !== false ? "checked" : ""} /> 仅抓日语标题</label>
                  <button class="btn-mini btn-danger t-del" data-idx="${idx}">移除</button>
                </div>
              </div>`;
          }).join("")
        : `<div class="empty-state">尚未添加追踪目标，点击左侧头像卡片即可加入！</div>`;
    }
    $$(".t-hardsub").forEach((cb) => { cb.onchange = () => { targets[Number(cb.dataset.idx)].hardsub_required = cb.checked; scheduleAutoSaveConfig("💾 追踪名单已自动保存", 300); }; });
    $$(".t-kana").forEach((cb) => { cb.onchange = () => { targets[Number(cb.dataset.idx)].require_jp_kana = cb.checked; scheduleAutoSaveConfig("💾 追踪名单已自动保存", 300); }; });
    $$(".t-del").forEach((b) => { b.onclick = () => { targets.splice(Number(b.dataset.idx), 1); renderTargetsPage(); scheduleAutoSaveConfig("💾 追踪名单已自动保存", 300); }; });
  }

  // ---------------------------------------------------------------------------
  // PAGE 4: CHANNELS
  // ---------------------------------------------------------------------------
  function renderChannelsPage() {
    const r = (state.config && state.config.radar) || {};
    if ($("#cfgExclShortSec")) $("#cfgExclShortSec").value = r.excluded_short_max_sec || 180;
    const renderList = (elId, arr, kind) => {
      const el = $(elId);
      if (!el) return;
      el.innerHTML = (arr && arr.length)
        ? arr.map((ch, idx) => `
            <div class="ch-item">
              <div class="mini-ava">${kind === "fav" ? "⭐" : "🚫"}</div>
              <div class="tracked-info">
                <div class="t-name">${escapeHtml(ch.name || ch.handle || "")}</div>
                <div class="t-meta"><span>${escapeHtml(ch.handle || ch.url || "")}</span> ${ch.subs ? `· <span>${escapeHtml(ch.subs)} 粉</span>` : ""}</div>
              </div>
              <button class="btn-mini btn-danger ch-del" data-kind="${kind}" data-idx="${idx}">移除</button>
            </div>`).join("")
        : `<div class="empty-state">${kind === "fav" ? "暂无收藏的切片频道" : "暂无避雷的短切频道"}</div>`;
    };
    renderList("#favChList", r.favorite_channels || [], "fav");
    renderList("#blkChList", r.excluded_channels || [], "blk");
    $$(".ch-del").forEach((b) => {
      b.onclick = () => {
        const arr = b.dataset.kind === "fav" ? state.config.radar.favorite_channels : state.config.radar.excluded_channels;
        arr.splice(Number(b.dataset.idx), 1);
        renderChannelsPage();
        scheduleAutoSaveConfig("💾 频道偏好已自动保存", 300);
      };
    });
  }

  // ---------------------------------------------------------------------------
  // PAGE 5: RULES, SPECIAL RULES & GLOSSARY
  // ---------------------------------------------------------------------------
  function renderRulesPage() {
    const r = (state.config && state.config.radar) || {};
    const s = (state.config && state.config.subtitles) || {};
    if ($("#cfgWindowDays")) $("#cfgWindowDays").value = String(r.window_days || 7);
    if ($("#cfgDailyQuota")) $("#cfgDailyQuota").value = r.daily_quota || 5;
    if ($("#cfgMinDur")) $("#cfgMinDur").value = r.min_duration_sec === undefined ? 15 : r.min_duration_sec;
    if ($("#cfgMaxDur")) {
      const md = Math.min(MAX_DURATION_SEC, Number(r.max_duration_sec || MAX_DURATION_SEC));
      $("#cfgMaxDur").value = md;
      $("#cfgMaxDur").max = String(MAX_DURATION_SEC);
    }
    if ($("#cfgMinSubs")) $("#cfgMinSubs").value = r.min_channel_subs === undefined ? 5000 : r.min_channel_subs;
    if ($("#cfgMinViews")) $("#cfgMinViews").value = r.min_views_fallback === undefined ? 15000 : r.min_views_fallback;
    if ($("#cfgIncludeShorts")) $("#cfgIncludeShorts").checked = r.include_shorts !== false;
    if ($("#cfgReqHardsub")) $("#cfgReqHardsub").checked = r.require_hardsub_group !== false;
    if ($("#cfgMarkDanmaku")) $("#cfgMarkDanmaku").checked = r.mark_danmaku !== false;
    const fontVal = s.font_name || "Noto Sans SC Black";
    const curated = (C.CURATED_BILI_FONTS || []).includes(fontVal);
    if ($("#cfgFontPreset")) $("#cfgFontPreset").value = curated ? fontVal : "__custom__";
    if ($("#cfgFontCustomWrap")) $("#cfgFontCustomWrap").style.display = curated ? "none" : "block";
    if ($("#cfgFontName")) $("#cfgFontName").value = fontVal;
    syncFontNameUi(fontVal);
    if ($("#cfgMv1")) $("#cfgMv1").value = s.mv1 === undefined ? 165 : s.mv1;
    if ($("#cfgMv2")) $("#cfgMv2").value = s.mv2 === undefined ? 315 : s.mv2;
    if ($("#cfgMvBig")) $("#cfgMvBig").value = s.mv_big === undefined ? 230 : s.mv_big;
    if ($("#cfgOwnBili")) $("#cfgOwnBili").value = r.own_bili_author || "";
    if ($("#cfgBioTpl")) $("#cfgBioTpl").value = (state.config.delivery && state.config.delivery.bio_template) || "";
    renderSpecialRulesList();
    renderGlossaryList();
  }

  function renderSpecialRulesList() {
    const list = (state.config && state.config.radar && state.config.radar.special_rules) || [];
    const el = $("#specialRulesList");
    if (!el) return;
    el.innerHTML = list.length
      ? list.map((sr, idx) => `
          <div class="special-rule-card">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <label class="chip" style="padding:3px 8px"><input type="checkbox" class="sr-en" data-idx="${idx}" ${sr.enabled !== false ? "checked" : ""} /> 启用</label>
              <input class="input sr-name" data-idx="${idx}" value="${escapeAttr(sr.name || "")}" style="flex:1.4" placeholder="规则名称（如：新 GTA 服高热度专区）" />
              <span class="muted small">最低播放量</span>
              <input type="number" class="input sr-views" data-idx="${idx}" value="${sr.min_views || 20000}" style="width:96px" />
              <button class="btn-mini btn-danger sr-del" data-idx="${idx}">删除</button>
            </div>
            <input class="input full sr-qs" data-idx="${idx}" value="${escapeAttr((sr.queries || []).join(" , "))}" placeholder="YouTube 搜索词（多个用英文逗号隔开，如：GTA ぶいすぽ 切り抜き, GTA にじさんじ 切り抜き）" />
          </div>`).join("")
      : `<div class="muted small">暂无特殊规则，点右上角「+ 新增关注话题」即可追踪大型联动/新服爆款</div>`;
    $$(".sr-en").forEach((el) => { el.onchange = () => { list[Number(el.dataset.idx)].enabled = el.checked; }; });
    $$(".sr-name").forEach((el) => { el.oninput = () => { list[Number(el.dataset.idx)].name = el.value; }; });
    $$(".sr-views").forEach((el) => { el.oninput = () => { list[Number(el.dataset.idx)].min_views = Number(el.value || 0); }; });
    $$(".sr-qs").forEach((el) => { el.oninput = () => { list[Number(el.dataset.idx)].queries = el.value.split(",").map((x) => x.trim()).filter(Boolean); }; });
    $$(".sr-del").forEach((el) => { el.onclick = () => { list.splice(Number(el.dataset.idx), 1); renderSpecialRulesList(); }; });
  }

  function renderGlossaryList() {
    const list = (state.config && state.config.glossary) || [];
    const el = $("#glossaryList");
    if (!el) return;
    el.innerHTML = list.map((g, idx) => `
      <div class="glossary-row">
        <input class="input gl-ja" data-idx="${idx}" value="${escapeAttr(g.ja || "")}" placeholder="外语原词" />
        <input class="input gl-zh" data-idx="${idx}" value="${escapeAttr(g.zh || "")}" placeholder="固定中文译名" />
        <button class="btn-mini btn-danger gl-del" data-idx="${idx}">删除</button>
      </div>`).join("");
    $$(".gl-ja").forEach((inp) => { inp.oninput = () => { list[Number(inp.dataset.idx)].ja = inp.value; }; });
    $$(".gl-zh").forEach((inp) => { inp.oninput = () => { list[Number(inp.dataset.idx)].zh = inp.value; }; });
    $$(".gl-del").forEach((b) => { b.onclick = () => { list.splice(Number(b.dataset.idx), 1); renderGlossaryList(); }; });
  }

  // ---------------------------------------------------------------------------
  // PAGE 6: MODELS & BILIBILI CONFIG
  // ---------------------------------------------------------------------------
  function renderModelsPage() {
    const llm = (state.config && state.config.llm) || {};
    const def = llm.default || {};
    if ($("#cfgDefUrl")) $("#cfgDefUrl").value = def.base_url || "";
    if ($("#cfgDefKey")) $("#cfgDefKey").value = def.api_key || "";
    if ($("#cfgDefModel")) $("#cfgDefModel").value = def.model || "";
    if ($("#cfgProxyMode")) $("#cfgProxyMode").value = def.proxy_mode || "proxy";
    if ($("#cfgProxyBase")) $("#cfgProxyBase").value = S.getProxyBase ? S.getProxyBase() : "";
    if ($("#cfgDownloadDir")) $("#cfgDownloadDir").value = S.getDownloadDir ? S.getDownloadDir() : "";
    refreshHelperStatus(false);
    if (!window.__vcsHelperPoll) {
      window.__vcsHelperPoll = setInterval(() => {
        const page = document.querySelector("#page-models");
        if (page && page.classList.contains("active") && !document.hidden) refreshHelperStatus(false);
      }, 4000);
    }
    if ($("#fetchedModelsList") && state.fetchedGatewayModels.length) {
      $("#fetchedModelsList").innerHTML = state.fetchedGatewayModels.map((m) => `<option value="${escapeAttr(m)}"></option>`).join("");
    }
    renderSlotBoxes();
  }

  function renderSlotBoxes() {
    const llm = (state.config && state.config.llm) || {};
    const def = llm.default || {};
    const curGlobalModel = String(def.model || "").trim();
    const gwPlaceholder = curGlobalModel
      ? `模型名（留空跟随全局，当前：${curGlobalModel}）`
      : "模型名（留空跟随全局）";
    const container = $("#slotsContainer");
    if (!container) return;
    container.innerHTML = SLOT_DEFS.map((sd) => {
      const s = llm[sd.key] || {};
      const isCustom = Boolean(String(s.base_url || "").trim() || String(s.api_key || "").trim());
      let ph = gwPlaceholder;
      if (sd.key === "audio_asr" && !curGlobalModel) ph = "模型名（留空跟随全局，或填 whisper-1）";
      if (sd.key === "audio_asr" && curGlobalModel) ph = `模型名（留空跟随全局，或填 whisper-1；当前：${curGlobalModel}）`;
      return `
        <div class="slot-box" data-slot="${sd.key}">
          <div class="field-label" style="color:var(--gold);margin-top:0"><strong>${sd.title}</strong><span>${sd.desc}</span></div>
          <div class="slot-dual">
            <div class="slot-col ${!isCustom ? "active-col" : "dim-col"}" data-col="gateway">
              <label class="slot-radio"><input type="radio" name="mode_${sd.key}" value="gateway" ${!isCustom ? "checked" : ""} /> 🔌 跟随全局默认</label>
              <input class="input full slot-gw-model" data-slot="${sd.key}" value="${escapeAttr(s.model || "")}" placeholder="${escapeAttr(ph)}" style="padding:5px 8px;font-size:12px" />
            </div>
            <div class="slot-col ${isCustom ? "active-col" : "dim-col"}" data-col="custom">
              <label class="slot-radio"><input type="radio" name="mode_${sd.key}" value="custom" ${isCustom ? "checked" : ""} /> ✍️ 自定义独立 API</label>
              <input class="input full slot-c-url" value="${escapeAttr(s.base_url || "")}" placeholder="接口地址（可简写 deepseek / 端口号）" style="margin-bottom:5px;padding:5px 8px;font-size:12px" />
              <div class="row-2">
                <input type="password" class="input full slot-c-key" value="${escapeAttr(s.api_key || "")}" placeholder="API Key" style="padding:5px 8px;font-size:12px" />
                <input class="input full slot-c-model" value="${escapeAttr(s.model || "")}" placeholder="模型名" style="padding:5px 8px;font-size:12px" />
              </div>
            </div>
          </div>
        </div>`;
    }).join("");
    $$(".slot-box").forEach((box) => {
      const key = box.dataset.slot;
      box.querySelectorAll(`input[name="mode_${key}"]`).forEach((rad) => {
        rad.onchange = () => {
          const isC = rad.value === "custom";
          box.querySelector('[data-col="gateway"]').className = `slot-col ${!isC ? "active-col" : "dim-col"}`;
          box.querySelector('[data-col="custom"]').className = `slot-col ${isC ? "active-col" : "dim-col"}`;
        };
      });
    });
  }

  function collectModelsConfig() {
    const def = {
      base_url: normalizeCustomUrl($("#cfgDefUrl") ? $("#cfgDefUrl").value : ""),
      api_key: ($("#cfgDefKey") && $("#cfgDefKey").value.trim()) || "",
      model: ($("#cfgDefModel") && $("#cfgDefModel").value.trim()) || "",
      proxy_mode: ($("#cfgProxyMode") && $("#cfgProxyMode").value) || "proxy",
    };
    const llmOut = { default: def };
    for (const sd of SLOT_DEFS) {
      const box = document.querySelector(`.slot-box[data-slot="${sd.key}"]`);
      if (!box) continue;
      const checked = box.querySelector(`input[name="mode_${sd.key}"]:checked`);
      const mode = checked ? checked.value : "gateway";
      llmOut[sd.key] = mode === "custom"
        ? {
            base_url: normalizeCustomUrl(box.querySelector(".slot-c-url").value),
            api_key: box.querySelector(".slot-c-key").value.trim(),
            model: box.querySelector(".slot-c-model").value.trim(),
          }
        : { base_url: "", api_key: "", model: box.querySelector(".slot-gw-model").value.trim() };
    }
    state.config.llm = llmOut;
    const pb = $("#cfgProxyBase") ? $("#cfgProxyBase").value.trim() : "";
    if (S.setProxyBase) S.setProxyBase(pb);
    return llmOut;
  }

  async function testBiliNav() {
    const statusEl = $("#biliNavStatus");
    if (S.setBiliCookie) S.setBiliCookie("");
    if (statusEl) { statusEl.className = "pw-cookie-status"; statusEl.textContent = "⏳ 正在检测 B 站登录状态..."; }
    try {
      const data = await P.biliNav("");
      if (data && data.isLogin) {
        if (statusEl) {
          statusEl.className = "pw-cookie-status ok";
          statusEl.textContent = `✅ 登录有效：${data.uname || "（未知昵称）"} · UID ${data.mid || 0}`;
        }
        showLog("🧪 B 站登录态有效", `昵称：${data.uname}\nUID：${data.mid}`);
      } else {
        const hint = data && data.via === "helper"
          ? "请先在当前浏览器登录 B 站后再点一次测试"
          : "未检测到防撞车助手油猴脚本，请先完成第 1 步安装并刷新页面";
        if (statusEl) {
          statusEl.className = "pw-cookie-status err";
          statusEl.textContent = `⚠️ 未登录或未装助手脚本：${hint}`;
        }
        showLog("🧪 B 站登录态未就绪", hint);
      }
      return data;
    } catch (e) {
      if (statusEl) {
        statusEl.className = "pw-cookie-status err";
        statusEl.textContent = `❌ 检测失败：${e.message || e}`;
      }
      showLog("❌ B 站登录态检测失败", e.message || String(e));
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // PAGE 7: CUSTOM AI TOOLS
  // ---------------------------------------------------------------------------
  function renderSidebarCustomTools() {
    const pinned = (state.config && state.config.custom_tools || [])
      .map((t, idx) => Object.assign({}, t, { _idx: idx }))
      .filter((t) => t.enabled === true && t.pin_sidebar === true);
    const wrap = $("#sbCustomWrap");
    const nav = $("#sbCustomNav");
    if (!wrap || !nav) return;
    if (!pinned.length) { wrap.style.display = "none"; return; }
    wrap.style.display = "block";
    nav.innerHTML = pinned.map((t) => `
      <button class="nav-item sb-ct-btn" data-tidx="${t._idx}">
        <span class="ico">⚡</span><span>${escapeHtml(String(t.name || "自定义功能").slice(0, 12))}</span>
      </button>`).join("");
    $$(".sb-ct-btn").forEach((btn) => {
      btn.onclick = () => {
        state.selectedToolIdx = Number(btn.dataset.tidx);
        switchPage("custom_ai");
        renderCustomToolsPage();
      };
    });
  }

  function renderCustomToolsPage() {
    const list = (state.config && state.config.custom_tools) || [];
    if (state.selectedToolIdx >= list.length) state.selectedToolIdx = Math.max(0, list.length - 1);
    renderSidebarCustomTools();
    const listEl = $("#customToolList");
    if (listEl) {
      listEl.innerHTML = list.length
        ? list.map((t, idx) => `
            <div class="tracked-item" style="cursor:pointer;${idx === state.selectedToolIdx ? "border-color:var(--border-gold);background:var(--gold-soft)" : ""};${t.enabled ? "" : "opacity:0.62"}" data-tidx="${idx}">
              <div class="mini-ava">${t.enabled ? "✨" : "💤"}</div>
              <div class="tracked-info">
                <div class="t-name">${escapeHtml(t.name || "未命名功能")}</div>
                <div class="t-meta">
                  <span>${t.enabled ? "已启用" : "未启用"}</span>
                  ${t.pin_sidebar ? `· <span style="color:var(--gold)">📌 侧边栏</span>` : ""}
                </div>
              </div>
              <label class="switch" title="启用/关闭" onclick="event.stopPropagation()">
                <input type="checkbox" class="ct-card-en" data-tidx="${idx}" ${t.enabled ? "checked" : ""} />
                <span class="slider"></span>
              </label>
              <button class="btn-mini btn-danger ct-del" data-tidx="${idx}">删</button>
            </div>`).join("")
        : `<div class="empty-state">点右上角「+ 新建自定义功能」创建你自己的 AI 快捷工具</div>`;
    }
    $$("#customToolList .tracked-item").forEach((el) => {
      el.onclick = (ev) => {
        if (ev.target.classList.contains("ct-del") || ev.target.closest(".switch")) return;
        state.selectedToolIdx = Number(el.dataset.tidx);
        renderCustomToolsPage();
      };
    });
    $$(".ct-card-en").forEach((cb) => {
      cb.onchange = () => { list[Number(cb.dataset.tidx)].enabled = cb.checked; renderCustomToolsPage(); };
    });
    $$(".ct-del").forEach((b) => {
      b.onclick = () => { list.splice(Number(b.dataset.tidx), 1); renderCustomToolsPage(); };
    });
    const cur = list[state.selectedToolIdx];
    if (cur) {
      if ($("#ctName")) $("#ctName").value = cur.name || "";
      if ($("#ctSlot")) $("#ctSlot").value = cur.slot || "default";
      if ($("#ctEnabled")) $("#ctEnabled").checked = Boolean(cur.enabled);
      if ($("#ctPinSidebar")) $("#ctPinSidebar").checked = Boolean(cur.pin_sidebar);
      if ($("#ctApiUrl")) $("#ctApiUrl").value = cur.custom_base_url || "";
      if ($("#ctApiKey")) $("#ctApiKey").value = cur.custom_api_key || "";
      if ($("#ctApiModel")) $("#ctApiModel").value = cur.custom_model || "";
      if ($("#ctSystemPrompt")) $("#ctSystemPrompt").value = cur.system_prompt || "";
      if ($("#ctCustomApiRow")) $("#ctCustomApiRow").style.display = cur.slot === "custom" ? "grid" : "none";
    }
  }

  function syncCurrentCustomTool() {
    const list = (state.config && state.config.custom_tools) || [];
    const cur = list[state.selectedToolIdx];
    if (!cur) return;
    cur.name = ($("#ctName") && $("#ctName").value.trim()) || "";
    cur.slot = ($("#ctSlot") && $("#ctSlot").value) || "default";
    cur.enabled = Boolean($("#ctEnabled") && $("#ctEnabled").checked);
    cur.pin_sidebar = Boolean($("#ctPinSidebar") && $("#ctPinSidebar").checked);
    cur.custom_base_url = normalizeCustomUrl(($("#ctApiUrl") && $("#ctApiUrl").value) || "");
    cur.custom_api_key = ($("#ctApiKey") && $("#ctApiKey").value.trim()) || "";
    cur.custom_model = ($("#ctApiModel") && $("#ctApiModel").value.trim()) || "";
    cur.system_prompt = ($("#ctSystemPrompt") && $("#ctSystemPrompt").value) || "";
    renderSidebarCustomTools();
  }

  async function runCustomTool() {
    syncCurrentCustomTool();
    const cur = ((state.config && state.config.custom_tools) || [])[state.selectedToolIdx] || {};
    if (!cur.enabled) { alertModal("该功能目前处于关闭状态，请先打开「启用此功能」滑块开关！"); return; }
    const outEl = $("#ctOutput");
    if (outEl) outEl.value = "正在调用 AI 生成中...";
    try {
      let slot;
      if (cur.slot === "custom" && cur.custom_base_url && cur.custom_model) {
        slot = { base_url: normalizeCustomUrl(cur.custom_base_url), api_key: cur.custom_api_key || "", model: cur.custom_model, proxy_mode: "proxy" };
      } else if (cur.slot === "custom" || cur.slot === "default") {
        slot = S.resolveSlot(state.config, "default");
      } else {
        let cand = S.resolveSlot(state.config, cur.slot);
        // If the referenced slot has no independent model, fall back to the global default.
        if (!cand || !cand.base_url || !cand.model) cand = S.resolveSlot(state.config, "default");
        slot = cand;
      }
      if (!slot.base_url || !slot.model) throw new Error("请先在「🔌 AI 与 B 站配置」填好对应环节的 API 与模型名");
      let userInput = ($("#ctUserInput") && $("#ctUserInput").value) || "";
      if ($("#ctAttachRadar") && $("#ctAttachRadar").checked) {
        const titles = (state.radar.candidates || []).slice(0, 25).map((c) => `- [${(c.vtubers || [c.agency || ""]).join(",")}] ${c.title} (${Number(c.views || 0)}播)`);
        userInput += "\n\n【今日雷达候选列表】\n" + titles.join("\n");
      }
      const msgs = [];
      if (cur.system_prompt && cur.system_prompt.trim()) msgs.push({ role: "system", content: cur.system_prompt.trim() });
      msgs.push({ role: "user", content: userInput.trim() || "请开始" });
      const output = await P.aiChat({ base_url: slot.base_url, api_key: slot.api_key, model: slot.model, messages: msgs, temperature: 0.3, proxy_mode: slot.proxy_mode });
      if (outEl) outEl.value = output || "";
      showLog("✅ 自定义功能运行完成", `使用模型：${slot.model}`);
    } catch (e) {
      if (outEl) outEl.value = "❌ 出错：" + (e.message || String(e));
    }
  }

  // ---------------------------------------------------------------------------
  // Scan settings / ROI canvas (max 6 zones)
  // ---------------------------------------------------------------------------
  function clampRoiBoxLocal(r) {
    return Scanner.clampRoiBox ? Scanner.clampRoiBox(r) : [80, 1840, 750, 1055];
  }

  function normalizeScanFpsTier(val) {
    return Number(val || 5) > 5 ? 10 : 5;
  }

  function updateWbScanUi() {
    const scan = (state.config && state.config.scan) || {};
    const fps = normalizeScanFpsTier(scan.scan_fps || 2);
    if ($("#wbScanFps")) $("#wbScanFps").value = String(fps);
    if ($("#hcScanFps")) $("#hcScanFps").value = fps;
    $$(".hc-fps-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.fps) === fps));
    const presetKey = scan.roi_preset || "wide_bottom";
    if ($("#wbRoiPreset")) $("#wbRoiPreset").value = (presetKey === "wide_bottom" || presetKey === "full_frame") ? presetKey : "custom";
    if ($("#hcMinSubDur")) $("#hcMinSubDur").value = scan.min_sub_duration === undefined ? 0.25 : scan.min_sub_duration;
    if ($("#hcDedupAdj")) $("#hcDedupAdj").checked = scan.dedup_adjacent_text !== false;
    if ($("#hcDiffThreshold")) $("#hcDiffThreshold").value = scan.diff_threshold === undefined ? 0.035 : scan.diff_threshold;
    if ($("#hcSheetRows")) $("#hcSheetRows").value = scan.sheet_rows || 25;
  }

  function syncRoiInputsFromActive() {
    if (!state.hcRois.length) state.hcRois = [[...ROI_PRESETS.wide_bottom]];
    state.hcActiveZone = Math.max(0, Math.min(state.hcRois.length - 1, state.hcActiveZone));
    const cur = clampRoiBoxLocal(state.hcRois[state.hcActiveZone]);
    state.hcRois[state.hcActiveZone] = cur;
    if ($("#hcRoiX0")) $("#hcRoiX0").value = cur[0];
    if ($("#hcRoiX1")) $("#hcRoiX1").value = cur[1];
    if ($("#hcRoiY0")) $("#hcRoiY0").value = cur[2];
    if ($("#hcRoiY1")) $("#hcRoiY1").value = cur[3];
  }

  function renderRoiCanvas() {
    const layer = $("#hcRoiBoxesLayer");
    const stage = $("#hcRoiPreviewStage");
    if (!layer || !stage) return;
    syncRoiInputsFromActive();
    const total = state.hcRois.length;
    const sumEl = $("#hcRoiZoneSummary");
    if (sumEl) sumEl.textContent = `共 ${total} / 6 个扫描区 · 当前选中 #${state.hcActiveZone + 1}（可拖拽移动或拉边角缩放）`;
    const delBtn = $("#btnDelRoiZone");
    if (delBtn) delBtn.style.display = total > 1 ? "inline-block" : "none";
    const dirs = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
    layer.innerHTML = state.hcRois.map((raw, zi) => {
      const [x0, x1, y0, y1] = clampRoiBoxLocal(raw);
      const isAct = zi === state.hcActiveZone;
      const handles = isAct ? dirs.map((d) => `<div class="roi-handle h-${d}" data-dir="${d}"></div>`).join("") : "";
      return `
        <div class="roi-preview-box ${isAct ? "active" : ""}" data-zi="${zi}"
             style="left:${(x0 / 1920) * 100}%;width:${((x1 - x0) / 1920) * 100}%;top:${(y0 / 1080) * 100}%;height:${((y1 - y0) / 1080) * 100}%">
          <span class="roi-preview-lbl">#${zi + 1} ${x0}..${x1} × ${y0}..${y1}</span>
          ${handles}
        </div>`;
    }).join("");
    layer.querySelectorAll(".roi-preview-box").forEach((boxEl) => {
      boxEl.onpointerdown = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const zi = Number(boxEl.dataset.zi);
        const handleEl = ev.target.closest(".roi-handle");
        const dir = handleEl ? handleEl.dataset.dir : "move";
        if (state.hcActiveZone !== zi) {
          state.hcActiveZone = zi;
          renderRoiCanvas();
          return;
        }
        const rect = stage.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const startX = ev.clientX, startY = ev.clientY;
        const orig = [...state.hcRois[zi]];
        const onMove = (mv) => {
          const dx = Math.round(((mv.clientX - startX) / rect.width) * 1920);
          const dy = Math.round(((mv.clientY - startY) / rect.height) * 1080);
          let [x0, x1, y0, y1] = orig;
          if (dir === "move") {
            const bw = x1 - x0, bh = y1 - y0;
            x0 = Math.max(0, Math.min(1920 - bw, x0 + dx));
            y0 = Math.max(0, Math.min(1080 - bh, y0 + dy));
            x1 = x0 + bw; y1 = y0 + bh;
          } else {
            if (dir.includes("w")) x0 = Math.max(0, Math.min(x1 - 64, x0 + dx));
            if (dir.includes("e")) x1 = Math.min(1920, Math.max(x0 + 64, x1 + dx));
            if (dir.includes("n")) y0 = Math.max(0, Math.min(y1 - 40, y0 + dy));
            if (dir.includes("s")) y1 = Math.min(1080, Math.max(y0 + 40, y1 + dy));
          }
          state.hcRois[zi] = [x0, x1, y0, y1];
          if ($("#hcRoiPreset")) $("#hcRoiPreset").value = "custom";
          if ($("#hcRoiX0")) $("#hcRoiX0").value = x0;
          if ($("#hcRoiX1")) $("#hcRoiX1").value = x1;
          if ($("#hcRoiY0")) $("#hcRoiY0").value = y0;
          if ($("#hcRoiY1")) $("#hcRoiY1").value = y1;
          boxEl.style.left = `${(x0 / 1920) * 100}%`;
          boxEl.style.width = `${((x1 - x0) / 1920) * 100}%`;
          boxEl.style.top = `${(y0 / 1080) * 100}%`;
          boxEl.style.height = `${((y1 - y0) / 1080) * 100}%`;
          const lbl = boxEl.querySelector(".roi-preview-lbl");
          if (lbl) lbl.textContent = `#${zi + 1} ${x0}..${x1} × ${y0}..${y1}`;
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          renderRoiCanvas();
          syncScanConfigFromDom(true);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      };
    });
  }

  function renderCustomRoiPresets() {
    const listEl = $("#hcCustomRoiList");
    if (!listEl) return;
    const hc = (state.config && state.config.scan) || {};
    const customs = hc.custom_roi_presets || [];
    const activeId = hc.roi_preset || "";
    listEl.innerHTML = customs.length
      ? customs.map((cp, idx) => {
          const cnt = Array.isArray(cp.rois) && cp.rois.length > 1 ? ` (${cp.rois.length}区)` : "";
          return `
            <span class="custom-roi-chip ${cp.id === activeId ? "active" : ""}" data-cidx="${idx}" title="${escapeAttr((cp.rois && cp.rois[0] || cp.roi || []).join(", "))}">
              <span>📌 ${escapeHtml(cp.name)}${cnt}</span>
              <button type="button" class="custom-roi-del" data-cidx="${idx}" title="删除预设">×</button>
            </span>`;
        }).join("")
      : `<span class="muted small">暂无自定义预设（调好框体或坐标后可点「💾 存为我的预设」一键保存）</span>`;
    listEl.querySelectorAll(".custom-roi-chip").forEach((chip) => {
      chip.onclick = (ev) => {
        if (ev.target.classList.contains("custom-roi-del")) return;
        const cp = customs[Number(chip.dataset.cidx)];
        if (!cp) return;
        const rois = (Array.isArray(cp.rois) && cp.rois.length) ? cp.rois.map((r) => [...r]) : (Array.isArray(cp.roi) ? [[...cp.roi]] : [[...ROI_PRESETS.wide_bottom]]);
        state.config.scan = state.config.scan || {};
        state.config.scan.roi_preset = cp.id;
        state.config.scan.rois = rois;
        state.config.scan.roi = [...rois[0]];
        state.hcRois = rois;
        state.hcActiveZone = 0;
        if ($("#hcRoiPreset")) $("#hcRoiPreset").value = "custom";
        renderCustomRoiPresets();
        renderRoiCanvas();
      };
    });
    listEl.querySelectorAll(".custom-roi-del").forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const idx = Number(btn.dataset.cidx);
        const removed = customs.splice(idx, 1)[0];
        if (removed && state.config.scan && state.config.scan.roi_preset === removed.id) state.config.scan.roi_preset = "custom";
        renderCustomRoiPresets();
      };
    });
  }

  function renderScanSettingsPage() {
    const scan = (state.config && state.config.scan) || {};
    const preset = scan.roi_preset || "wide_bottom";
    const customMatch = (scan.custom_roi_presets || []).find((cp) => cp.id === preset);
    if ($("#hcRoiPreset")) $("#hcRoiPreset").value = (preset === "wide_bottom" || preset === "full_frame") ? preset : "custom";
    if (ROI_PRESETS[preset]) state.hcRois = [[...ROI_PRESETS[preset]]];
    else if (customMatch && Array.isArray(customMatch.rois) && customMatch.rois.length) state.hcRois = customMatch.rois.map((r) => [...r]);
    else if (customMatch && Array.isArray(customMatch.roi)) state.hcRois = [[...customMatch.roi]];
    else if (Array.isArray(scan.rois) && scan.rois.length) state.hcRois = scan.rois.map((r) => [...r]);
    else state.hcRois = [[...(scan.roi || ROI_PRESETS.wide_bottom)]];
    state.hcActiveZone = 0;
    updateWbScanUi();
    renderCustomRoiPresets();
    renderRoiCanvas();
  }

  function syncScanConfigFromDom(autoSave) {
    const oldCustoms = (state.config.scan && state.config.scan.custom_roi_presets) || [];
    const curSel = ($("#hcRoiPreset") && $("#hcRoiPreset").value) || "wide_bottom";
    const activeCustom = oldCustoms.find((cp) => cp.id === (state.config.scan && state.config.scan.roi_preset));
    const finalPreset = (curSel === "custom" && activeCustom) ? activeCustom.id : curSel;
    const rois = state.hcRois.map((r) => clampRoiBoxLocal(r));
    state.config.scan = {
      scan_fps: normalizeScanFpsTier(($("#hcScanFps") && $("#hcScanFps").value) || 2),
      roi_preset: finalPreset,
      roi: [...rois[0]],
      rois,
      custom_roi_presets: oldCustoms,
      min_sub_duration: Math.max(0.08, Number(($("#hcMinSubDur") && $("#hcMinSubDur").value) || 0.25)),
      dedup_adjacent_text: Boolean($("#hcDedupAdj") && $("#hcDedupAdj").checked),
      diff_threshold: Math.max(0.005, Math.min(0.2, Number(($("#hcDiffThreshold") && $("#hcDiffThreshold").value) || 0.035))),
      sheet_rows: Math.max(4, Math.min(25, Number(($("#hcSheetRows") && $("#hcSheetRows").value) || 25))),
    };
    if ($("#wbScanFps")) $("#wbScanFps").value = String(state.config.scan.scan_fps);
    if ($("#wbRoiPreset")) $("#wbRoiPreset").value = (finalPreset === "wide_bottom" || finalPreset === "full_frame") ? finalPreset : "custom";
    renderCustomRoiPresets();
    if (autoSave) scheduleAutoSaveConfig("💾 抽帧/扫区设置已自动保存");
  }

  function collectRulesFromDom() {
    const r = state.config.radar;
    r.window_days = Number(($("#cfgWindowDays") && $("#cfgWindowDays").value) || 7);
    r.daily_quota = Number(($("#cfgDailyQuota") && $("#cfgDailyQuota").value) || 5);
    r.min_duration_sec = Number(($("#cfgMinDur") && $("#cfgMinDur").value) || 15);
    let maxDur = Number(($("#cfgMaxDur") && $("#cfgMaxDur").value) || MAX_DURATION_SEC);
    if (!isFinite(maxDur) || maxDur > MAX_DURATION_SEC) {
      maxDur = MAX_DURATION_SEC;
      if ($("#cfgMaxDur")) $("#cfgMaxDur").value = MAX_DURATION_SEC;
      showLog("⏱ 已自动锁回 660 秒", "纯网页轻量版最长时长硬锁 ≤ 660 秒（11:00）");
    }
    r.max_duration_sec = Math.max(15, Math.min(MAX_DURATION_SEC, Math.round(maxDur)));
    r.min_channel_subs = Number(($("#cfgMinSubs") && $("#cfgMinSubs").value) || 5000);
    r.min_views_fallback = Number(($("#cfgMinViews") && $("#cfgMinViews").value) || 15000);
    r.include_shorts = Boolean($("#cfgIncludeShorts") && $("#cfgIncludeShorts").checked);
    r.require_hardsub_group = Boolean($("#cfgReqHardsub") && $("#cfgReqHardsub").checked);
    r.mark_danmaku = Boolean($("#cfgMarkDanmaku") && $("#cfgMarkDanmaku").checked);
    r.own_bili_author = (($("#cfgOwnBili") && $("#cfgOwnBili").value) || "").trim();
    const presetFont = ($("#cfgFontPreset") && $("#cfgFontPreset").value) || "";
    state.config.subtitles.font_name = (presetFont === "__custom__" ? (($("#cfgFontName") && $("#cfgFontName").value.trim()) || "") : presetFont) || "Noto Sans SC Black";
    state.config.subtitles.mv1 = Number(($("#cfgMv1") && $("#cfgMv1").value) || 165);
    state.config.subtitles.mv2 = Number(($("#cfgMv2") && $("#cfgMv2").value) || 315);
    state.config.subtitles.mv_big = Number(($("#cfgMvBig") && $("#cfgMvBig").value) || 230);
    state.config.delivery.bio_template = ($("#cfgBioTpl") && $("#cfgBioTpl").value) || "";
    state.config.glossary = (state.config.glossary || []).filter((g) => String(g.ja || "").trim() || String(g.zh || "").trim());
    syncFontNameUi(state.config.subtitles.font_name);
    if ($("#wbMv1")) $("#wbMv1").value = state.config.subtitles.mv1;
    if ($("#wbMv2")) $("#wbMv2").value = state.config.subtitles.mv2;
    updateLiveOverlay();
  }

  // ---------------------------------------------------------------------------
  // Theme & pages
  // ---------------------------------------------------------------------------
  function applyTheme(theme) {
    const t = theme || "gold";
    if (t === "gold") document.body.removeAttribute("data-theme");
    else document.body.setAttribute("data-theme", t);
    try { localStorage.setItem("vcs_theme", t); } catch (_) {}
    $$(".t-dot").forEach((d) => d.classList.toggle("active", d.dataset.theme === t));
  }

  function applyMode(m) {
    const mode = m === "light" ? "light" : "dark";
    if (mode === "light") document.body.setAttribute("data-mode", "light");
    else document.body.removeAttribute("data-mode");
    try { localStorage.setItem("vcs_mode", mode); } catch (_) {}
    if ($("#btnToggleMode")) $("#btnToggleMode").textContent = mode === "light" ? "☀️ 亮" : "🌙 暗";
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  async function init() {
    state.config = S.loadConfig ? S.loadConfig() : C.DEFAULT_CONFIG;
    updateAiConfigLamp();
    // Ensure catalog + radar dependencies exist
    loadCatalog();
    renderScanSettingsPage();
    renderChannelsPage();
    renderRulesPage();
    renderModelsPage();
    renderCustomToolsPage();
    renderDelivery({});
    renderSubsTable();
    updateUndoClearBtn();

    // Sync all GitHub Releases local-edition promo links from catalog.js
    const ghReleaseUrl = (C && C.GITHUB_RELEASES_URL) || "";
    if (ghReleaseUrl) {
      $$(".gh-release-link").forEach((a) => { a.href = ghReleaseUrl; });
    }
    // Navigation
    $$(".nav-item").forEach((b) => (b.onclick = () => switchPage(b.dataset.page)));
    if ($("#btnCloseLog")) $("#btnCloseLog").onclick = () => $("#logBar").classList.add("hidden");

    // Theme switcher
    $$(".t-dot").forEach((d) => (d.onclick = () => applyTheme(d.dataset.theme)));
    applyTheme((S.lsGet && S.lsGet("vcs_theme", "gold")) || "gold");
    if ($("#btnToggleMode")) $("#btnToggleMode").onclick = () => applyMode(((S.lsGet && S.lsGet("vcs_mode", "dark")) === "light") ? "dark" : "light");
    applyMode((S.lsGet && S.lsGet("vcs_mode", "dark")) || "dark");

    // Entry notice
    const NOTICE_KEY = "vcs_hide_notice_v1";
    const openNotice = () => {
      if ($("#chkHideNotice")) $("#chkHideNotice").checked = (S.lsGet ? S.lsGet(NOTICE_KEY, "0") : "0") === "1";
      if ($("#noticeModal")) $("#noticeModal").classList.remove("hidden");
    };
    if ($("#btnOpenNotice")) $("#btnOpenNotice").onclick = openNotice;
    if ($("#btnCloseNotice")) $("#btnCloseNotice").onclick = () => {
      if (S.lsSet) S.lsSet(NOTICE_KEY, ($("#chkHideNotice") && $("#chkHideNotice").checked) ? "1" : "0");
      $("#noticeModal").classList.add("hidden");
    };
    if ($("#btnNoticeGoModels")) $("#btnNoticeGoModels").onclick = () => {
      if (S.lsSet) S.lsSet(NOTICE_KEY, ($("#chkHideNotice") && $("#chkHideNotice").checked) ? "1" : "0");
      $("#noticeModal").classList.add("hidden");
      switchPage("models");
    };
    // Sponsor & local workflow help modal
    const AFDIAN_URL = "https://afdian.com/a/E1monk";
    const openSponsor = (revealHelp) => {
      const modal = $("#sponsorModal");
      if (!modal) return;
      modal.classList.remove("hidden");
      if (revealHelp) {
        const detail = $("#sponsorHelpDetail");
        if (detail) detail.classList.remove("hidden");
        const btn = $("#btnSponsorHelp");
        if (btn) btn.classList.add("active");
        try { detail && detail.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch (_) {}
      }
    };
    const closeSponsor = () => {
      const modal = $("#sponsorModal");
      if (modal) modal.classList.add("hidden");
    };
    if ($("#btnOpenSponsor")) $("#btnOpenSponsor").onclick = () => openSponsor(false);
    if ($("#btnOpenSponsorTop")) $("#btnOpenSponsorTop").onclick = () => openSponsor(false);
    if ($("#btnCloseSponsor")) $("#btnCloseSponsor").onclick = closeSponsor;
    if ($("#sponsorModal")) {
      $("#sponsorModal").addEventListener("click", (e) => {
        if (e.target && e.target.id === "sponsorModal") closeSponsor();
      });
    }
    if ($("#btnSponsorHelp")) {
      $("#btnSponsorHelp").onclick = () => {
        const detail = $("#sponsorHelpDetail");
        if (!detail) return;
        detail.classList.remove("hidden");
        try { detail.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch (_) {}
        showLog("🛠️ 作者帮配置 / 代烤服务", `请直接前往作者爱发电主页：${AFDIAN_URL}`);
      };
    }

    // Health check for proxy badge
    try {
      const h = await P.health();
      state.health = h || {};
      const badge = $("#proxyStatusBadge");
      if (badge) {
        badge.textContent = `🌐 服务就绪 · 仅限 ≤11 分钟`;
        badge.classList.add("ok");
      }
    } catch (e) {
      const badge = $("#proxyStatusBadge");
      if (badge) badge.textContent = "⚠️ 在线服务未连接，请刷新重试";
    }

    await loadProjects();
    await loadRadar();

    // Startup guidance: force AI config page + yellow lamp + fade-out toast when AI not configured.
    const aiReady = isAiConfigured(state.config);
    updateAiConfigLamp();
    if (!aiReady) {
      switchPage("models");
      if ($("#noticeModal")) $("#noticeModal").classList.add("hidden");
      showToast("⚠️ 您还没填写配置 API Key", "请先在此完成 AI 接口配置（或接入网关），再开始提取/翻译字幕", { duration: 4200 });
    } else {
      if ((S.lsGet ? S.lsGet(NOTICE_KEY, "0") : "0") !== "1") openNotice();
      try {
        const lastPage = S.lsGet ? S.lsGet("vcs_last_page", "") : "";
        if (lastPage && $(`#page-${lastPage}`)) switchPage(lastPage);
      } catch (_) {}
    }

    // Radar events
    if ($("#fltNoHit")) $("#fltNoHit").onchange = renderRadar;
    if ($("#btnRunRadar")) $("#btnRunRadar").onclick = async () => {
      const btn = $("#btnRunRadar");
      const old = btn.textContent;
      btn.disabled = true; btn.textContent = "⏳ 正在刷新...";
      try { await runRadarScan(); } catch (e) { showLog("❌ 刷新雷达失败", e.message || String(e)); }
      finally { btn.disabled = false; btn.textContent = old; }
    };

    // Workbench: mode switcher
    const syncAutoFontAvailability = () => {
      const mode = $("#ocrModeSelect") ? $("#ocrModeSelect").value : "vision_api";
      const isVision = mode === "vision_api";
      for (const el of [$("#wbFontMode"), $("#wbAutoFollow")]) {
        if (!el) continue;
        el.disabled = !isVision;
        const wrap = el.closest(".chip") || el.closest(".tuner-item");
        if (wrap) {
          wrap.style.opacity = isVision ? "1" : "0.45";
          wrap.title = isVision ? "" : "非纯视觉 AI 模式统一粗黑体、固定底部";
        }
      }
    };
    const syncModeUi = () => {
      const mode = $("#ocrModeSelect") ? $("#ocrModeSelect").value : "vision_api";
      $$(".sb-mode-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
      if ($("#scanModeSelect")) $("#scanModeSelect").style.display = mode === "audio_asr" ? "none" : "";
      if ($("#wbRoiPreset")) $("#wbRoiPreset").style.display = mode === "audio_asr" ? "none" : "";
      if ($("#wbScanFps")) $("#wbScanFps").style.display = mode === "audio_asr" ? "none" : "";
      if ($("#btnWbOpenScanSettings")) $("#btnWbOpenScanSettings").style.display = mode === "audio_asr" ? "none" : "";
      try { localStorage.setItem("vcs_global_mode", mode); } catch (_) {}
      if (state.currentMeta) state.currentMeta.ocr_mode = mode;
      syncAutoFontAvailability();
    };
    state.syncModeUi = syncModeUi;
    if ($("#ocrModeSelect")) $("#ocrModeSelect").onchange = syncModeUi;
    $$(".sb-mode-btn").forEach((btn) => {
      btn.onclick = () => {
        if ($("#ocrModeSelect")) $("#ocrModeSelect").value = btn.dataset.mode;
        syncModeUi();
        showLog("⚡ 已切换识字模式", `当前模式：${btn.textContent.trim()}`);
      };
    });
    const savedMode = (S.lsGet && S.lsGet("vcs_global_mode", "vision_api")) || "vision_api";
    if ($("#ocrModeSelect") && ["vision_api", "audio_asr", "scan_only"].includes(savedMode)) $("#ocrModeSelect").value = savedMode;
    syncModeUi();

    // Populate common fallback font lists immediately (before user clicks load local fonts)
    populateFontLists(FALLBACK_LOCAL_FONTS);

    // Workbench: tuner
    const subCfg = state.config.subtitles || {};
    if ($("#wbMv1")) $("#wbMv1").value = subCfg.mv1 === undefined ? 165 : subCfg.mv1;
    if ($("#wbMv2")) $("#wbMv2").value = subCfg.mv2 === undefined ? 315 : subCfg.mv2;
    if ($("#wbFontSize") && Number(subCfg.font_size) >= 12) $("#wbFontSize").value = String(Math.round(Number(subCfg.font_size)));
    const initScalePct = Math.round(parseFontScaleVal(subCfg.font_scale, 1) * 100);
    if ($("#wbFontScale")) $("#wbFontScale").value = String(initScalePct);
    if ($("#wbFontScaleVal")) $("#wbFontScaleVal").textContent = `${initScalePct}%`;
    syncFontNameUi(subCfg.font_name || "Noto Sans SC Black");
    if ($("#wbFontMode")) $("#wbFontMode").value = subCfg.font_mode === "match" ? "match" : "heavy";
    if ($("#wbAutoFollow")) $("#wbAutoFollow").checked = subCfg.auto_follow_pos !== false;
    const onTunerChange = () => {
      state.config.subtitles = state.config.subtitles || {};
      state.config.subtitles.mv1 = Number(($("#wbMv1") && $("#wbMv1").value) || 165);
      state.config.subtitles.mv2 = Number(($("#wbMv2") && $("#wbMv2").value) || 315);
      state.config.subtitles.font_scale = $("#wbFontScale") ? parseFontScaleVal($("#wbFontScale").value, 1) : 1;
      if ($("#wbFontScaleVal")) $("#wbFontScaleVal").textContent = `${Math.round(state.config.subtitles.font_scale * 100)}%`;
      if ($("#wbFontSize")) {
        const rawSz = $("#wbFontSize").value.trim();
        const parsedSz = Number(rawSz);
        if (rawSz !== "" && isFinite(parsedSz) && parsedSz >= 12 && parsedSz <= 240) {
          state.config.subtitles.font_size = Math.round(parsedSz);
        } else if (rawSz === "") {
          delete state.config.subtitles.font_size;
        }
      }
      updateLiveOverlay();
      scheduleAutoSaveConfig("💾 字幕样式/高度已自动保存");
    };
    const onWbFontNameChange = () => {
      const v = ($("#wbFontName") && $("#wbFontName").value.trim()) || "";
      if (!v) return;
      syncFontNameUi(v);
      updateLiveOverlay();
      scheduleAutoSaveConfig("💾 字幕字体已自动保存");
    };
    if ($("#wbMv1")) $("#wbMv1").oninput = onTunerChange;
    if ($("#wbMv2")) $("#wbMv2").oninput = onTunerChange;
    if ($("#wbFontSize")) $("#wbFontSize").oninput = onTunerChange;
    if ($("#wbFontScale")) { $("#wbFontScale").oninput = onTunerChange; $("#wbFontScale").onchange = onTunerChange; }
    if ($("#wbFontSelect")) {
      $("#wbFontSelect").onchange = () => {
        const v = $("#wbFontSelect").value.trim(); if (!v) return;
        syncFontNameUi(v); updateLiveOverlay(); scheduleAutoSaveConfig("💾 字幕字体已自动保存");
      };
    }
    if ($("#wbFontName")) {
      $("#wbFontName").oninput = onWbFontNameChange;
      $("#wbFontName").onchange = onWbFontNameChange;
    }
    if ($("#btnLoadLocalFontsWb")) $("#btnLoadLocalFontsWb").onclick = () => loadLocalSystemFonts(false);
    if ($("#btnLoadLocalFontsCfg")) $("#btnLoadLocalFontsCfg").onclick = () => loadLocalSystemFonts(true);
    if ($("#wbSubBg")) $("#wbSubBg").onchange = updateLiveOverlay;
    const onAutoToggle = () => {
      state.config.subtitles = state.config.subtitles || {};
      state.config.subtitles.font_mode = ($("#wbFontMode") && $("#wbFontMode").value) || "heavy";
      state.config.subtitles.auto_match_font = state.config.subtitles.font_mode === "match";
      state.config.subtitles.auto_follow_pos = Boolean($("#wbAutoFollow") && $("#wbAutoFollow").checked);
      updateLiveOverlay();
      scheduleAutoSaveConfig("💾 字幕字体设置已自动保存");
    };
    if ($("#wbFontMode")) $("#wbFontMode").onchange = onAutoToggle;
    if ($("#wbAutoFollow")) $("#wbAutoFollow").onchange = onAutoToggle;

    // Workbench: drag-to-position & double-click reset
    const ovEl = $("#liveSubtitleOverlay");
    if (ovEl) {
      let lastDownTs = 0, lastDownId = null, lastResetTs = 0;
      const activeSubAt = (t) => state.currentSubs.find((s) => t >= Number(s.start) && t <= Number(s.end) && String(s.zh || "").trim());
      const lineSub = (target, t) => {
        const line = target && target.closest ? target.closest(".sub-overlay-line") : null;
        if (line && line.dataset.id) {
          const byId = state.currentSubs.find((s) => String(s.id) === line.dataset.id && t >= Number(s.start) && t <= Number(s.end) && String(s.zh || "").trim());
          if (byId) return { sub: byId, el: line };
        }
        return { sub: activeSubAt(t), el: null };
      };
      ovEl.addEventListener("pointerdown", (e) => {
        if (!ovEl.textContent.trim()) return;
        e.preventDefault();
        e.stopPropagation();
        const t = ($("#videoPlayer") && $("#videoPlayer").currentTime) || 0;
        const hit = lineSub(e.target, t);
        const active = hit.sub;
        if (!active) return;
        const dragEl = hit.el || ovEl;
        const nowTs = Date.now();
        if (nowTs - lastDownTs < 380 && lastDownId === active.id) {
          lastDownTs = 0; lastDownId = null; lastResetTs = nowTs;
          delete active.custom_pos;
          updateLiveOverlay();
          scheduleAutoSaveSubs();
          showLog("📍 已重置当前行位置", `第 ${active.id} 行已恢复自动贴合/默认位置`);
          return;
        }
        lastDownTs = nowTs; lastDownId = active.id;
        const sc = state.config.subtitles || {};
        const hasCustomPos = Array.isArray(active.custom_pos) && active.custom_pos.length === 2;
        const freeDrag = true;
        const dragRect = getVideoRenderRect($("#videoStage"), $("#videoPlayer"));
        const scale = dragRect.renderH / 1080, scaleX = dragRect.renderW / 1920;
        const startX = e.clientX, startY = e.clientY;
        dragEl.classList.add("dragging");
        try { dragEl.setPointerCapture(e.pointerId); } catch (_) { try { ovEl.setPointerCapture(e.pointerId); } catch (_) {} }
        const st = String((active && active.style) || "WHITE_1L").toUpperCase();
        const is2L = st.endsWith("_2L");
        const isBig = st.endsWith("_BIG");
        const startMv = Number((is2L ? $("#wbMv2").value : $("#wbMv1").value) || (is2L ? 315 : 165));
        const effMv = isBig ? (Number(sc.mv_big) || 230) : startMv;
        let startCx = 960, startCy = 800;
        if (freeDrag) {
          if (hasCustomPos) { startCx = Number(active.custom_pos[0]); startCy = Number(active.custom_pos[1]); }
          else if (hit.el && hit.el.dataset.cx && hit.el.dataset.py) {
            startCx = Number(hit.el.dataset.cx); startCy = Number(hit.el.dataset.py);
          } else {
            startCx = 960; startCy = 1080 - effMv;
          }
        }
        const onMove = (ev) => {
          if (freeDrag) {
            const dx = (ev.clientX - startX) / Math.max(0.001, scaleX);
            const dy = (ev.clientY - startY) / Math.max(0.001, scale);
            active.custom_pos = [Math.round(Math.max(120, Math.min(1800, startCx + dx))), Math.round(Math.max(60, Math.min(1020, startCy + dy)))];
            updateLiveOverlay();
            return;
          }
          const nextMv = Math.max(20, Math.min(920, Math.round(startMv + (startY - ev.clientY) / scale)));
          if (is2L) { if ($("#wbMv2")) $("#wbMv2").value = nextMv; state.config.subtitles.mv2 = nextMv; }
          else { if ($("#wbMv1")) $("#wbMv1").value = nextMv; state.config.subtitles.mv1 = nextMv; }
          dragEl.style.bottom = `${Math.round(nextMv * scale)}px`;
        };
        const onUp = () => {
          dragEl.classList.remove("dragging");
          ovEl.removeEventListener("pointermove", onMove);
          ovEl.removeEventListener("pointerup", onUp);
          if (freeDrag) {
            scheduleAutoSaveSubs();
            scheduleAutoSaveConfig("💾 单行字幕位置已自动保存");
          } else {
            scheduleAutoSaveConfig("💾 字幕位置已自动保存");
          }
        };
        ovEl.addEventListener("pointermove", onMove);
        ovEl.addEventListener("pointerup", onUp);
      });
      ovEl.addEventListener("dblclick", (e) => {
        e.preventDefault(); e.stopPropagation();
        if (Date.now() - lastResetTs < 600) return;
        const t = ($("#videoPlayer") && $("#videoPlayer").currentTime) || 0;
        const active = lineSub(e.target, t).sub;
        if (!active) return;
        delete active.custom_pos;
        updateLiveOverlay();
        scheduleAutoSaveSubs();
        showLog("📍 已重置当前行位置", `第 ${active.id} 行已恢复自动贴合/默认位置`);
      });
    }

    // Workbench: scan settings panel toggle & controls
    if ($("#btnWbOpenScanSettings")) $("#btnWbOpenScanSettings").onclick = () => {
      const panel = $("#wbScanSettingsPanel");
      if (panel) panel.classList.toggle("pw-hidden");
    };
    if ($("#wbRoiPreset")) $("#wbRoiPreset").onchange = () => {
      const val = $("#wbRoiPreset").value || "wide_bottom";
      state.config.scan = state.config.scan || {};
      state.config.scan.roi_preset = val;
      if (ROI_PRESETS[val]) {
        state.hcRois = [[...ROI_PRESETS[val]]];
        state.hcActiveZone = 0;
        state.config.scan.roi = [...ROI_PRESETS[val]];
        state.config.scan.rois = [[...ROI_PRESETS[val]]];
      }
      if ($("#hcRoiPreset")) $("#hcRoiPreset").value = val;
      renderRoiCanvas();
      scheduleAutoSaveConfig("💾 已切换并保存扫描区域");
    };
    if ($("#wbScanFps")) $("#wbScanFps").onchange = () => {
      state.config.scan = state.config.scan || {};
      state.config.scan.scan_fps = normalizeScanFpsTier($("#wbScanFps").value || 2);
      updateWbScanUi();
      scheduleAutoSaveConfig("💾 已切换并保存扫描精度");
    };
    const syncFpsVal = (val) => {
      const n = normalizeScanFpsTier(val);
      if ($("#hcScanFps")) $("#hcScanFps").value = n;
      if ($("#wbScanFps")) $("#wbScanFps").value = String(n);
      $$(".hc-fps-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.fps) === n));
    };
    $$(".hc-fps-btn").forEach((b) => { b.onclick = () => { syncFpsVal(b.dataset.fps); syncScanConfigFromDom(true); }; });
    if ($("#hcRoiPreset")) $("#hcRoiPreset").onchange = () => {
      const p = $("#hcRoiPreset").value;
      if (ROI_PRESETS[p]) { state.hcRois = [[...ROI_PRESETS[p]]]; state.hcActiveZone = 0; }
      renderRoiCanvas();
    };
    ["#hcRoiX0", "#hcRoiX1", "#hcRoiY0", "#hcRoiY1"].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.oninput = () => {
        if ($("#hcRoiPreset")) $("#hcRoiPreset").value = "custom";
        state.hcRois[state.hcActiveZone] = clampRoiBoxLocal([
          Number($("#hcRoiX0") && $("#hcRoiX0").value || 0),
          Number($("#hcRoiX1") && $("#hcRoiX1").value || 1920),
          Number($("#hcRoiY0") && $("#hcRoiY0").value || 0),
          Number($("#hcRoiY1") && $("#hcRoiY1").value || 1080),
        ]);
        renderRoiCanvas();
      };
    });
    if ($("#btnAddRoiZone")) $("#btnAddRoiZone").onclick = () => {
      if (state.hcRois.length >= 6) { alertModal("最多支持同时添加 6 个扫描区"); return; }
      const first = state.hcRois[0] || ROI_PRESETS.wide_bottom;
      const newBox = first[2] > 450 ? [160, 1760, 80, 320] : [320, 1600, 360, 620];
      state.hcRois.push(newBox);
      state.hcActiveZone = state.hcRois.length - 1;
      if ($("#hcRoiPreset")) $("#hcRoiPreset").value = "custom";
      renderRoiCanvas();
    };
    if ($("#btnDelRoiZone")) $("#btnDelRoiZone").onclick = () => {
      if (state.hcRois.length <= 1) return;
      state.hcRois.splice(state.hcActiveZone, 1);
      state.hcActiveZone = Math.max(0, Math.min(state.hcRois.length - 1, state.hcActiveZone));
      if ($("#hcRoiPreset")) $("#hcRoiPreset").value = "custom";
      renderRoiCanvas();
    };
    if ($("#btnSaveCustomRoi")) $("#btnSaveCustomRoi").onclick = async () => {
      const name = (($("#hcCustomRoiName") && $("#hcCustomRoiName").value) || "").trim();
      if (!name) { alertModal("请先输入自定义扫描区预设名称"); return; }
      const rois = state.hcRois.map((r) => clampRoiBoxLocal(r));
      state.config.scan = state.config.scan || {};
      state.config.scan.custom_roi_presets = state.config.scan.custom_roi_presets || [];
      const np = { id: `roi_${Date.now()}`, name, roi: [...rois[0]], rois };
      state.config.scan.custom_roi_presets.push(np);
      state.config.scan.roi_preset = np.id;
      state.config.scan.roi = [...rois[0]];
      state.config.scan.rois = rois.map((r) => [...r]);
      if ($("#hcCustomRoiName")) $("#hcCustomRoiName").value = "";
      if ($("#hcRoiPreset")) $("#hcRoiPreset").value = "custom";
      renderCustomRoiPresets();
      renderRoiCanvas();
      await persistConfig("💾 已保存自定义扫描区预设");
    };
    const scanPanel = $("#wbScanSettingsPanel");
    if (scanPanel) {
      scanPanel.addEventListener("change", (ev) => {
        if (ev.target && ev.target.id === "hcCustomRoiName") return;
        syncScanConfigFromDom(true);
      });
    }

    // Workbench: video file picker & drag/drop with 11-min hard lock
    const stage = $("#videoStage");
    if ($("#btnPickLocalFile")) $("#btnPickLocalFile").onclick = () => { if ($("#filePickerInput")) $("#filePickerInput").click(); };
    if ($("#filePickerInput")) $("#filePickerInput").onchange = (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importLocalVideoFile(f);
      e.target.value = "";
    };
    if (stage) {
      ["dragenter", "dragover"].forEach((ev) => stage.addEventListener(ev, (e) => {
        e.preventDefault(); stage.classList.add("drag-over");
        if ($("#dropHint")) $("#dropHint").classList.remove("hidden");
      }));
      ["dragleave", "drop"].forEach((ev) => stage.addEventListener(ev, (e) => {
        e.preventDefault(); stage.classList.remove("drag-over");
        if ($("#dropHint")) $("#dropHint").classList.add("hidden");
      }));
      stage.addEventListener("drop", (e) => {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) importLocalVideoFile(f);
      });
    }
    if ($("#videoPlayer")) {
      $("#videoPlayer").addEventListener("timeupdate", updateLiveOverlay);
    }

    // Workbench: job controls
    if ($("#btnWbPause")) $("#btnWbPause").onclick = () => {
      if (!state.control) return;
      if (state.control.isPaused()) state.control.resume(); else state.control.pause();
      if (state.activeJob) { state.activeJob.status = state.control.isPaused() ? "paused" : "running"; renderJobUi(state.activeJob, state.activeJob.title || "任务"); }
    };
    if ($("#btnWbCancel")) $("#btnWbCancel").onclick = () => { if (state.control) state.control.cancel(); };
    if ($("#btnLogPause")) $("#btnLogPause").onclick = () => { if ($("#btnWbPause")) $("#btnWbPause").click(); };
    if ($("#btnLogCancel")) $("#btnLogCancel").onclick = () => { if ($("#btnWbCancel")) $("#btnWbCancel").click(); };
    if ($("#btnWbToggleLogs")) $("#btnWbToggleLogs").onclick = () => { if ($("#wbJobLogs")) $("#wbJobLogs").classList.toggle("hidden"); };

    // Workbench: project & pipeline events
    if ($("#projectSelect")) $("#projectSelect").onchange = (e) => openProject(e.target.value);
    if ($("#btnScan")) $("#btnScan").onclick = () => doScan();
    if ($("#btnTranslate")) $("#btnTranslate").onclick = () => doTranslate();
    if ($("#btnSaveSubs")) $("#btnSaveSubs").onclick = async () => {
      if (!state.currentPid) return;
      const mode = $("#ocrModeSelect") ? $("#ocrModeSelect").value : "vision_api";
      if (state.currentMeta) state.currentMeta.ocr_mode = mode;
      await S.saveSubs(state.currentPid, state.currentSubs);
      await S.saveProjectMeta(state.currentMeta || { project_id: state.currentPid });
      showLog("💾 字幕已保存", `已保存 ${state.currentSubs.length} 条字幕`);
    };
    if ($("#btnExportAss")) $("#btnExportAss").onclick = exportAss;
    if ($("#btnExportSrt")) $("#btnExportSrt").onclick = exportSrt;
    // ---- Compress in-page via 下载压制助手 (with reconnect) ----
    let compressVideoFile = null, compressAssFile = null, compressPollTimer = null;
    function setCompressProgress(pct, text) {
      if ($("#compressProgWrap")) $("#compressProgWrap").classList.remove("hidden");
      if ($("#compressFill")) $("#compressFill").style.width = Math.max(0, Math.min(100, pct)) + "%";
      if ($("#compressPct")) $("#compressPct").textContent = Math.round(pct) + "%";
      if ($("#compressStatus") && text) $("#compressStatus").textContent = text;
    }
    function refreshCompressBtn() {
      if ($("#btnStartCompress")) $("#btnStartCompress").disabled = !(compressVideoFile && compressAssFile);
      if ($("#compressVideoName")) $("#compressVideoName").textContent = compressVideoFile ? compressVideoFile.name : "";
      if ($("#compressAssName")) $("#compressAssName").textContent = compressAssFile ? compressAssFile.name : "";
    }
    function bindCompressDrop(zoneSel, inputSel, setter) {
      const zone = $(zoneSel), input = $(inputSel);
      if (!zone || !input) return;
      zone.onclick = () => input.click();
      input.onchange = () => { if (input.files[0]) { setter(input.files[0]); refreshCompressBtn(); } };
      zone.ondragover = (e) => { e.preventDefault(); };
      zone.ondrop = (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) { setter(f); refreshCompressBtn(); } };
    }
    let compressVideoAutoPid = null;
    let compressAssManual = false;
    bindCompressDrop("#compressDropVideo", "#compressFileVideo", (f) => { compressVideoFile = f; compressVideoAutoPid = "__manual__"; });
    bindCompressDrop("#compressDropAss", "#compressFileAss", (f) => { compressAssFile = f; compressAssManual = true; });
    async function pollCompress(jobId) {
      if (compressPollTimer) { clearTimeout(compressPollTimer); compressPollTimer = null; }
      let failures = 0;
      const tick = async () => {
        try {
          const st = await P.compressStatus(jobId);
          failures = 0;
          setCompressProgress(st.progress || 0, st.message || "压制中…");
          if (st.status === "done") {
            localStorage.removeItem("vcs_compress_job");
            setCompressProgress(100, "✅ 压制完成！");
            const dl = $("#btnCompressDownload");
            if (dl) {
              dl.textContent = "📁 打开成品所在文件夹";
              dl.href = "#";
              dl.classList.remove("hidden");
              dl.onclick = (e) => { e.preventDefault(); if (P.openLocalFolder) P.openLocalFolder(st.output_path || ""); };
            }
            if (st.output_path) setCompressProgress(100, "✅ 压制完成！成品已保存到：" + st.output_path);
            if ($("#btnStartCompress")) $("#btnStartCompress").disabled = false;
            return;
          }
          if (st.status === "error") {
            localStorage.removeItem("vcs_compress_job");
            setCompressProgress(0, "❌ " + (st.message || "压制失败"));
            if ($("#btnStartCompress")) $("#btnStartCompress").disabled = false;
            return;
          }
        } catch (_) {
          failures += 1;
          // 防挂断：助手暂时连不上不放弃，持续重连（最多约 5 分钟）
          setCompressProgress($("#compressFill") ? parseFloat($("#compressFill").style.width) || 0 : 0,
            `与助手连接中断，正在重连…（${failures}）压制在后台继续，不用关弹窗`);
          if (failures > 300) { setCompressProgress(0, "❌ 长时间连不上助手，请确认助手窗口还开着，再重新打开本弹窗接上进度"); return; }
        }
        compressPollTimer = setTimeout(tick, 1000);
      };
      tick();
    }
    async function openCompressModal() {
      const m = $("#compressModal"); if (m) m.classList.remove("hidden");
      // 自动带入工作台当前原视频 + 当前字幕生成的 .ass，不用再拖
      if (state.currentVideoBlob && (!compressVideoFile || (compressVideoAutoPid !== "__manual__" && compressVideoAutoPid !== state.currentPid))) {
        const base = ((state.currentMeta && state.currentMeta.title) || state.currentPid || "video").replace(/[\\/:*?"<>|]+/g, "_");
        compressVideoFile = new File([state.currentVideoBlob], base + ".mp4", { type: state.currentVideoBlob.type || "video/mp4" });
        compressVideoAutoPid = state.currentPid || "__auto__";
        if ($("#compressVideoName")) $("#compressVideoName").textContent = "✅ 已自动带入工作台原视频：" + compressVideoFile.name;
      }
      if (state.currentSubs && state.currentSubs.length && !compressAssManual) {
        const subCfg = currentSubCfg();
        const vid = $("#videoPlayer");
        if (vid && vid.videoWidth) { subCfg.play_res_x = vid.videoWidth; subCfg.play_res_y = vid.videoHeight; }
        const content = A.buildAssContent(state.currentSubs, ensureAvailableFont(subCfg), (state.currentMeta && state.currentMeta.title) || "VTuber Clip Studio");
        compressAssFile = new File(["\ufeff" + content], ((state.currentPid || "subtitles") + ".ass"), { type: "text/plain" });
        if ($("#compressAssName")) $("#compressAssName").textContent = `✅ 已自动生成字幕（${state.currentSubs.length} 条）`;
      }
      refreshCompressBtn();
      if (compressVideoFile && $("#compressVideoName") && !$("#compressVideoName").textContent) $("#compressVideoName").textContent = compressVideoFile.name;
      if (compressAssFile && $("#compressAssName") && !$("#compressAssName").textContent) $("#compressAssName").textContent = compressAssFile.name;
      const ping = P.downloadHelperPing ? await P.downloadHelperPing(1800) : { ok: false };
      const el = $("#compressHelperStatus");
      if (el) el.textContent = ping && ping.ok
        ? (ping.ffmpeg ? `✅ 助手已连接（v${ping.version}），FFmpeg 就绪` : `⚠️ 助手已连接（v${ping.version}），但没检测到 FFmpeg`)
        : "未检测到助手：下载后双击运行，保持窗口开着";
      // 接上未完成的压制任务
      const savedJob = localStorage.getItem("vcs_compress_job");
      if (savedJob && ping && ping.ok) pollCompress(savedJob);
    }
    if ($("#btnGoCompress")) $("#btnGoCompress").onclick = openCompressModal;
    if ($("#btnCloseCompress")) $("#btnCloseCompress").onclick = () => { const m = $("#compressModal"); if (m) m.classList.add("hidden"); };
    if ($("#compressModal")) $("#compressModal").addEventListener("click", (e) => { if (e.target && e.target.id === "compressModal") e.target.classList.add("hidden"); });
    if ($("#btnStartCompress")) $("#btnStartCompress").onclick = async () => {
      if (!compressVideoFile || !compressAssFile) return;
      $("#btnStartCompress").disabled = true;
      if ($("#btnCompressDownload")) $("#btnCompressDownload").classList.add("hidden");
      try {
        setCompressProgress(2, "正在把文件交给本机助手…");
        const vp = await P.compressUpload(compressVideoFile, "video");
        const ap = await P.compressUpload(compressAssFile, "ass");
        const started = await P.compressStart(vp, ap, ($("#compressOutDir") && $("#compressOutDir").value.trim()) || "");
        localStorage.setItem("vcs_compress_job", started.job_id);
        pollCompress(started.job_id);
      } catch (e) {
        setCompressProgress(0, "❌ " + (e.message || e) + "（确认助手已运行）");
        $("#btnStartCompress").disabled = false;
      }
    };
    $$(".btn-copy-cmd").forEach((btn) => { btn.onclick = () => { const el = document.getElementById(btn.dataset.target); const txt = el ? el.textContent.trim() : ""; if (txt && navigator.clipboard) navigator.clipboard.writeText(txt).then(() => showToast("📋 命令已复制", "粘贴到终端回车即可", { duration: 2400 })).catch(() => {}); }; });
    if ($("#btnVisionRecheck")) $("#btnVisionRecheck").onclick = doVisionRecheck;
    if ($("#btnWbVisionRecheck")) $("#btnWbVisionRecheck").onclick = doVisionRecheck;
    if ($("#btnWbApplyRecheck")) $("#btnWbApplyRecheck").onclick = applyPendingRecheck;
    if ($("#btnWbDiscardRecheck")) $("#btnWbDiscardRecheck").onclick = discardPendingRecheck;
    if ($("#fltWarnOnly")) $("#fltWarnOnly").onchange = renderSubsTable;
    if ($("#chkAllSubs")) $("#chkAllSubs").onchange = () => {
      const on = $("#chkAllSubs").checked;
      state.selectedSubIds.clear();
      if (on) state.currentSubs.forEach((s) => state.selectedSubIds.add(s.id));
      renderSubsTable();
    };
    if ($("#btnApplySelStyle")) $("#btnApplySelStyle").onclick = () => {
      if (!state.selectedSubIds.size) { alertModal("请先在右侧勾选要修改样式的字幕行！"); return; }
      const font = ($("#selFontFamily") && $("#selFontFamily").value.trim()) || "";
      const size = Number(($("#selFontSize") && $("#selFontSize").value) || 0);
      const pri = ($("#selPriColor") && $("#selPriColor").value) || "#ffffff";
      const outC = ($("#selOutColor") && $("#selOutColor").value) || "#141414";
      for (const s of state.currentSubs) {
        if (!state.selectedSubIds.has(s.id)) continue;
        if (font) s.custom_font = font;
        if (size > 0) s.custom_size = size;
        s.custom_pri = pri; s.custom_out = outC;
      }
      renderSubsTable();
      updateLiveOverlay();
      scheduleAutoSaveSubs();
      showLog("🎨 样式已应用", `已更新 ${state.selectedSubIds.size} 条字幕`);
    };
    if ($("#btnResetSelStyle")) $("#btnResetSelStyle").onclick = () => {
      if (!state.selectedSubIds.size) return;
      for (const s of state.currentSubs) {
        if (!state.selectedSubIds.has(s.id)) continue;
        delete s.custom_font; delete s.custom_size; delete s.custom_pri; delete s.custom_out;
      }
      renderSubsTable();
      updateLiveOverlay();
      scheduleAutoSaveSubs();
    };
    const shiftSelected = (delta) => {
      if (!state.selectedSubIds.size) { alertModal("请先勾选要对齐时间轴的字幕行"); return; }
      for (const s of state.currentSubs) {
        if (!state.selectedSubIds.has(s.id)) continue;
        s.start = Number(Math.max(0, Number(s.start) + delta).toFixed(2));
        s.end = Number(Math.max(s.start + 0.2, Number(s.end) + delta).toFixed(2));
      }
      renderSubsTable(); updateLiveOverlay(); scheduleAutoSaveSubs();
    };
    if ($("#btnShiftMinus")) $("#btnShiftMinus").onclick = () => shiftSelected(-0.2);
    if ($("#btnShiftPlus")) $("#btnShiftPlus").onclick = () => shiftSelected(0.2);
    if ($("#btnSnapStart")) $("#btnSnapStart").onclick = () => {
      if (!state.selectedSubIds.size) { alertModal("请先勾选要对齐起点的字幕行"); return; }
      const t = Number((($("#videoPlayer") && $("#videoPlayer").currentTime) || 0).toFixed(2));
      for (const s of state.currentSubs) {
        if (!state.selectedSubIds.has(s.id)) continue;
        s.start = t;
        if (s.end <= s.start) s.end = Number((t + 1.5).toFixed(2));
      }
      renderSubsTable(); updateLiveOverlay(); scheduleAutoSaveSubs();
    };
    if ($("#btnSnapEnd")) $("#btnSnapEnd").onclick = () => {
      if (!state.selectedSubIds.size) { alertModal("请先勾选要对齐终点的字幕行"); return; }
      const t = Number((($("#videoPlayer") && $("#videoPlayer").currentTime) || 0).toFixed(2));
      for (const s of state.currentSubs) {
        if (!state.selectedSubIds.has(s.id)) continue;
        s.end = Math.max(Number(s.start) + 0.2, t);
      }
      renderSubsTable(); updateLiveOverlay(); scheduleAutoSaveSubs();
    };
    if ($("#btnMergeDupSubs")) $("#btnMergeDupSubs").onclick = async () => {
      if (!state.currentPid) { alertModal("请先选择项目"); return; }
      const before = state.currentSubs.length;
      const merged = Scanner.mergeDuplicateEvents ? Scanner.mergeDuplicateEvents(state.currentSubs) : state.currentSubs;
      state.currentSubs = merged;
      if (A.unifyColors) A.unifyColors(state.currentSubs);
      await S.saveSubs(state.currentPid, merged);
      renderSubsTable();
      updateLiveOverlay();
      showLog("🔗 已合并重复句", `字幕行数：${before} → ${merged.length} 条`);
    };
    if ($("#btnAddSub")) $("#btnAddSub").onclick = () => {
      const t = Number((($("#videoPlayer") && $("#videoPlayer").currentTime) || 0));
      const nextId = state.currentSubs.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
      state.currentSubs.push({ id: nextId, start: Number(t.toFixed(2)), end: Number((t + 2).toFixed(2)), style: "WHITE_1L", ja: "", zh: "", warning: "" });
      renderSubsTable();
      scheduleAutoSaveSubs();
    };
    if ($("#btnDeleteSelectedSubs")) $("#btnDeleteSelectedSubs").onclick = async () => {
      if (!state.selectedSubIds.size) { alertModal("请先勾选要删除的字幕行，或直接点每行左侧的 × 删除单行"); return; }
      await deleteSubsByIds(Array.from(state.selectedSubIds));
    };
    if ($("#btnClearSubs")) $("#btnClearSubs").onclick = async () => {
      if (!state.currentSubs.length) { showLog("字幕区已经是空的", ""); return; }
      const snapshot = JSON.parse(JSON.stringify(state.currentSubs));
      state.lastClearedSubs = { pid: state.currentPid, subs: snapshot };
      state.currentSubs = [];
      state.selectedSubIds.clear();
      if ($("#chkAllSubs")) $("#chkAllSubs").checked = false;
      renderSubsTable();
      updateLiveOverlay();
      updateUndoClearBtn();
      if (state.currentPid) await S.saveSubs(state.currentPid, []);
      showLog("🗑️ 已清空字幕区", `已缓存清空前的 ${snapshot.length} 条字幕，误操作可点「↩️ 撤回清空」恢复`);
    };
    if ($("#btnUndoClearSubs")) $("#btnUndoClearSubs").onclick = async () => {
      if (!state.lastClearedSubs || state.lastClearedSubs.pid !== state.currentPid) return;
      const restored = JSON.parse(JSON.stringify(state.lastClearedSubs.subs));
      state.currentSubs = restored;
      if (A.unifyColors) A.unifyColors(state.currentSubs);
      state.lastClearedSubs = null;
      renderSubsTable();
      updateLiveOverlay();
      updateUndoClearBtn();
      if (state.currentPid) await S.saveSubs(state.currentPid, restored);
      showLog("↩️ 已撤回清空", `已恢复 ${restored.length} 条字幕`);
    };
    if ($("#btnCopyBio")) $("#btnCopyBio").onclick = () => copyText($("#bioOutput") && $("#bioOutput").value);
    if ($("#btnCopyTags")) $("#btnCopyTags").onclick = () => copyText($("#timelineOutput") && $("#timelineOutput").value);

    // Targets page events
    if ($("#catalogFilter")) $("#catalogFilter").oninput = renderTargetsPage;
    $$("#agencyPills button").forEach((b) => {
      b.onclick = () => {
        state.agencyFilter = b.dataset.agency || "";
        $$("#agencyPills button").forEach((x) => x.classList.toggle("active-pill", x === b));
        renderTargetsPage();
      };
    });
    if ($("#btnSaveTargets")) $("#btnSaveTargets").onclick = () => persistConfig("💾 追踪名单已保存");
    const addCustomTarget = async () => {
      const inp = $("#ytResolveInput");
      const raw = (inp && inp.value || "").trim();
      if (!raw) { showLog("⚠️ 请输入内容", "请输入自定义管人名字、@handle 或 YouTube 频道链接"); return; }
      const btn = $("#btnResolveVtuber");
      if (btn) { btn.disabled = true; btn.textContent = "⏳ 添加中..."; }
      let resolved = null;
      try {
        const res = await P.ytResolve(raw);
        if (res && res.ok && res.kind === "channel" && res.name) resolved = res;
      } catch (_) {}
      const cleanName = (resolved && resolved.name ? String(resolved.name) : raw.replace(/^https?:\/\/(www\.)?youtube\.com\/(@?)/i, "").replace(/^@/, "").split(/[/?#]/)[0]).trim() || raw;
      const handle = (resolved && resolved.handle) || (raw.startsWith("@") ? raw : "");
      const isAsciiOnly = /^[\x00-\x7F]+$/.test(cleanName);
      const slugBase = (handle || cleanName).replace(/[^A-Za-z0-9_]/g, "").toLowerCase();
      const customId = slugBase ? `custom_${slugBase}` : `custom_${Date.now().toString(36)}`;
      const list = (state.config && state.config.radar && state.config.radar.targets) || [];
      const exists = list.some((t) => String(t.id || "").toLowerCase() === customId || String(t.cn || "").toLowerCase() === cleanName.toLowerCase());
      if (exists) {
        if (inp) inp.value = "";
        if (btn) { btn.disabled = false; btn.textContent = "+ 添加/拉取追踪"; }
        showLog("ℹ️ 已在追踪名单中", cleanName);
        return;
      }
      const newTarget = {
        id: customId,
        agency: "自定义",
        cn: cleanName,
        sub: `${handle || "自定义追踪"}${resolved && resolved.subs ? " · " + resolved.subs + "粉" : ""}`.trim(),
        query: isAsciiOnly ? `${cleanName} clip` : `${cleanName} 切り抜き`,
        bili_kw: cleanName,
        aliases: [cleanName],
        handle,
        avatar: (resolved && resolved.avatar) || "",
        require_jp_kana: !isAsciiOnly,
        hardsub_required: !isAsciiOnly,
      };
      if (!state.catalog.some((c) => c.id === customId)) state.catalog.unshift(newTarget);
      list.push(newTarget);
      if (inp) inp.value = "";
      if (btn) { btn.disabled = false; btn.textContent = "+ 添加/拉取追踪"; }
      renderTargetsPage();
      persistConfig(resolved ? `✅ 已拉取并加入追踪：${cleanName}` : `✅ 已加入自定义追踪：${cleanName}`);
    };
    if ($("#btnResolveVtuber")) $("#btnResolveVtuber").onclick = addCustomTarget;
    if ($("#ytResolveInput")) {
      $("#ytResolveInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addCustomTarget(); } });
    }

    // Channels page events
    const addChannel = (inputSel, arrKey, label) => {
      const sel = $(inputSel);
      const q = sel && sel.value.trim();
      if (!q) return;
      state.config.radar[arrKey] = state.config.radar[arrKey] || [];
      state.config.radar[arrKey].push({ name: q, handle: q.startsWith("@") ? q : "", url: "", avatar: "", subs: "" });
      sel.value = "";
      renderChannelsPage();
      scheduleAutoSaveConfig("💾 频道偏好已自动保存", 300);
      showLog(`✅ 已加入${label}`, q);
    };
    if ($("#btnAddFavCh")) $("#btnAddFavCh").onclick = () => addChannel("#favChInput", "favorite_channels", "收藏频道");
    if ($("#btnAddBlkCh")) $("#btnAddBlkCh").onclick = () => addChannel("#blkChInput", "excluded_channels", "避雷频道");
    if ($("#btnSaveChannels")) $("#btnSaveChannels").onclick = () => {
      state.config.radar.excluded_short_max_sec = Number(($("#cfgExclShortSec") && $("#cfgExclShortSec").value) || 180);
      persistConfig("💾 频道偏好已保存");
    };

    // Rules page events
    if ($("#btnAddSpecialRule")) $("#btnAddSpecialRule").onclick = () => {
      state.config.radar.special_rules = state.config.radar.special_rules || [];
      state.config.radar.special_rules.push({ id: `topic_${Date.now()}`, name: "新关注话题（如：VCR GTA / 彩虹甲子园）", enabled: true, queries: [], min_views: 20000, max_picks: 3 });
      renderSpecialRulesList();
    };
    if ($("#btnAddGlossaryRow")) $("#btnAddGlossaryRow").onclick = () => {
      state.config.glossary = state.config.glossary || [];
      state.config.glossary.push({ ja: "", zh: "" });
      renderGlossaryList();
    };
    if ($("#cfgFontPreset")) $("#cfgFontPreset").onchange = () => {
      const v = $("#cfgFontPreset").value;
      const isCustom = v === "__custom__";
      if ($("#cfgFontCustomWrap")) $("#cfgFontCustomWrap").style.display = isCustom ? "block" : "none";
      if (!isCustom) {
        if ($("#cfgFontName")) $("#cfgFontName").value = v;
        syncFontNameUi(v);
        updateLiveOverlay();
      }
    };
    if ($("#cfgFontName")) {
      const onCfgFontInput = () => {
        const v = $("#cfgFontName").value.trim();
        if (!v) return;
        state.config.subtitles = state.config.subtitles || {};
        state.config.subtitles.font_name = v;
        if ($("#wbFontName")) $("#wbFontName").value = v;
        updateLiveOverlay();
        scheduleAutoSaveConfig("💾 字幕字体已自动保存");
      };
      $("#cfgFontName").oninput = onCfgFontInput;
      $("#cfgFontName").onchange = onCfgFontInput;
    }
    if ($("#cfgMaxDur")) $("#cfgMaxDur").oninput = () => {
      const el = $("#cfgMaxDur");
      let v = Number(el.value || MAX_DURATION_SEC);
      if (v > MAX_DURATION_SEC) {
        el.value = MAX_DURATION_SEC;
        showLog("⏱ 时长上限已硬锁回 660 秒", "纯网页轻量版不允许设置超过 660 秒（11 分钟）的切片上限");
      }
    };
    if ($("#btnSaveRules")) $("#btnSaveRules").onclick = () => {
      collectRulesFromDom();
      persistConfig("💾 筛选规则与译名表已保存");
    };
    ["#page-rules", "#page-channels", "#page-targets"].forEach((pg) => {
      const el = $(pg);
      if (!el) return;
      el.addEventListener("change", () => {
        if (pg === "#page-channels") state.config.radar.excluded_short_max_sec = Number(($("#cfgExclShortSec") && $("#cfgExclShortSec").value) || 180);
        if (pg === "#page-rules") collectRulesFromDom();
        scheduleAutoSaveConfig("💾 设置已自动保存");
      });
    });

    // Models & Bili config events
    const pickFreshModelFromList = (models, current) => {
      const list = (models || []).filter(Boolean);
      if (!list.length) return current || "";
      const cur = String(current || "").trim();
      if (cur && list.includes(cur)) return cur;
      // Prefer a vision-capable model when picking fallback first item if available, else first.
      const preferRe = /(gemini[-_ ]?2|gpt-4o|claude-3|qwen.*vl|glm-4v|vision|omni)/i;
      const preferred = list.find((m) => preferRe.test(m));
      return preferred || list[0];
    };
    const refreshSlotPlaceholders = () => {
      const model = ($("#cfgDefModel") && $("#cfgDefModel").value.trim()) || "";
      $$(".slot-gw-model").forEach((inp) => {
        const slotKey = inp.dataset.slot || "";
        if (slotKey === "audio_asr") {
          inp.placeholder = model
            ? `模型名（留空跟随全局，或填 whisper-1；当前：${model}）`
            : "模型名（留空跟随全局，或填 whisper-1）";
        } else {
          inp.placeholder = model ? `模型名（留空跟随全局，当前：${model}）` : "模型名（留空跟随全局）";
        }
      });
    };
    const onModelsFieldChange = () => {
      collectModelsConfig();
      updateAiConfigLamp();
      refreshSlotPlaceholders();
      scheduleAutoSaveConfig("💾 AI 接口配置已自动保存", 300);
    };
    const doFetchModels = async (baseUrl, apiKey) => {
      if (!baseUrl) { alertModal("请先填写接口地址"); return; }
      const statusEl = $("#modelsStatus");
      if (statusEl) statusEl.textContent = "正在连接并拉取模型列表...";
      try {
        const mode = ($("#cfgProxyMode") && $("#cfgProxyMode").value) || "proxy";
        const r = await P.fetchModels({ base_url: baseUrl, api_key: apiKey, proxy_mode: mode });
        state.fetchedGatewayModels = r.models || [];
        if ($("#fetchedModelsList")) $("#fetchedModelsList").innerHTML = state.fetchedGatewayModels.map((m) => `<option value="${escapeAttr(m)}"></option>`).join("");
        const curModel = ($("#cfgDefModel") && $("#cfgDefModel").value.trim()) || "";
        let defModel = curModel;
        // If empty, a stale default (e.g. "deepseek-chat"), or not in the fetched list -> switch to suitable first item
        if (!defModel || !state.fetchedGatewayModels.includes(defModel)) {
          defModel = pickFreshModelFromList(state.fetchedGatewayModels, "");
        }
        if ($("#cfgDefUrl")) $("#cfgDefUrl").value = baseUrl;
        if ($("#cfgDefKey")) $("#cfgDefKey").value = apiKey;
        if ($("#cfgProxyMode")) $("#cfgProxyMode").value = mode;
        if ($("#cfgDefModel")) $("#cfgDefModel").value = defModel;
        collectModelsConfig();
        state.config.llm.default = { base_url: baseUrl, api_key: apiKey, model: defModel, proxy_mode: mode };
        const statusTxt = `✅ 连接成功 · 已拉到 ${r.count} 个模型${defModel ? ` · 当前默认：${defModel}` : ""}`;
        if (statusEl) statusEl.textContent = statusTxt;
        await persistConfig("🔍 自定义 API 已连接并自动保存");
        renderSlotBoxes();
        updateAiConfigLamp();
        showLog("🔍 已拉取网关模型", `共 ${r.count} 个模型${defModel ? `，默认模型已选：${defModel}` : ""}`);
      } catch (e) {
        if (statusEl) statusEl.textContent = `❌ ${e.message || e}`;
        showLog("❌ 连接失败", e.message || String(e));
      }
    };
    if ($("#btnFetchModels")) $("#btnFetchModels").onclick = () => {
      const baseUrl = normalizeCustomUrl($("#cfgDefUrl") && $("#cfgDefUrl").value);
      if ($("#cfgDefUrl")) $("#cfgDefUrl").value = baseUrl;
      doFetchModels(baseUrl, ($("#cfgDefKey") && $("#cfgDefKey").value.trim()) || "");
    };
    if ($("#cfgDefUrl")) $("#cfgDefUrl").onblur = () => { const f = normalizeCustomUrl($("#cfgDefUrl").value); if (f) $("#cfgDefUrl").value = f; };
    const saveModels = async (toastMsg) => {
      collectModelsConfig();
      if ($("#cfgDownloadDir") && S.setDownloadDir) {
        S.setDownloadDir($("#cfgDownloadDir").value.trim());
      }
      await persistConfig(toastMsg || "💾 AI 与 B 站配置已保存");
      renderModelsPage();
    };
    if ($("#btnSaveModels")) $("#btnSaveModels").onclick = () => saveModels("💾 AI 与 B 站配置已保存");
    // Real-time binding: global inputs + all slot controls (input + change)
    const modelsPage = $("#page-models");
    if (modelsPage) {
      ["input", "change"].forEach((evt) => {
        modelsPage.addEventListener(evt, (e) => {
          const t = e.target;
          if (!t) return;
          if (t.id === "cfgProxyBase" || t.id === "cfgDefUrl" || t.id === "cfgDefKey" || t.id === "cfgDefModel" || t.id === "cfgProxyMode") {
            if (t.id === "cfgDefUrl" || t.id === "cfgDefKey" || t.id === "cfgDefModel" || t.id === "cfgProxyMode") onModelsFieldChange();
            else if (t.id === "cfgProxyBase" && S.setProxyBase) S.setProxyBase(t.value.trim());
            return;
          }
          if (t.closest && t.closest("#slotsContainer")) {
            onModelsFieldChange();
            return;
          }
        });
      });
    }
    // Also bind direct events on global fields (covers when event bubbles are stopped / synthetic dispatch)
    ["#cfgDefUrl", "#cfgDefKey", "#cfgDefModel"].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.addEventListener("input", onModelsFieldChange);
      el.addEventListener("change", onModelsFieldChange);
    });
    if ($("#cfgDefUrl")) {
      const origBlur = $("#cfgDefUrl").onblur;
      $("#cfgDefUrl").onblur = () => {
        try { if (origBlur) origBlur(); } catch (_) {}
        onModelsFieldChange();
      };
    }

    // Auxiliary helpers & custom download directory
    if ($("#btnTestBiliNav")) $("#btnTestBiliNav").onclick = testBiliNav;
    if ($("#btnTestHelper")) $("#btnTestHelper").onclick = () => refreshHelperStatus(true);
    if ($("#btnSaveDownloadDir")) $("#btnSaveDownloadDir").onclick = () => {
      saveDownloadDirValue($("#cfgDownloadDir") ? $("#cfgDownloadDir").value : "", false);
    };

    // One-click download & import modal
    if ($("#btnCloseDlModal")) $("#btnCloseDlModal").onclick = closeDownloadModal;
    if ($("#btnDlModalSaveDir")) $("#btnDlModalSaveDir").onclick = () => {
      saveDownloadDirValue($("#dlModalDir") ? $("#dlModalDir").value : "", true);
    };
    if ($("#btnDlModalRetry")) $("#btnDlModalRetry").onclick = () => startModalDownload();
    if ($("#btnDlModalSkipToWb")) $("#btnDlModalSkipToWb").onclick = () => {
      const cand = dlModalCandidate;
      closeDownloadModal();
      switchPage("workbench");
      if (cand) {
        createProject({ title: cand.title, source_url: cand.url, channel: cand.channel }).catch(() => {});
      }
    };
    if ($("#btnDlModalPickLocal") && $("#dlModalFileInput")) {
      $("#btnDlModalPickLocal").onclick = () => $("#dlModalFileInput").click();
      $("#dlModalFileInput").onchange = async (e) => {
        const f = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!f) return;
        const cand = dlModalCandidate || {};
        const res = await importLocalVideoFile(f, {
          title: cand.title || undefined,
          source_url: cand.url || "",
          channel: cand.channel || "",
          force_new: true,
        });
        if (res && res.ok) {
          closeDownloadModal();
          switchPage("workbench");
        }
      };
    }
    const dlDropZone = $("#dlModalDropZone");
    if (dlDropZone) {
      dlDropZone.ondragover = (e) => { e.preventDefault(); dlDropZone.classList.add("dragover"); };
      dlDropZone.ondragleave = () => dlDropZone.classList.remove("dragover");
      dlDropZone.ondrop = async (e) => {
        e.preventDefault();
        dlDropZone.classList.remove("dragover");
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!f) return;
        const cand = dlModalCandidate || {};
        const res = await importLocalVideoFile(f, {
          title: cand.title || undefined,
          source_url: cand.url || "",
          channel: cand.channel || "",
          force_new: true,
        });
        if (res && res.ok) {
          closeDownloadModal();
          switchPage("workbench");
        }
      };
    }
    if ($("#cfgProxyBase")) $("#cfgProxyBase").onchange = () => { S.setProxyBase && S.setProxyBase($("#cfgProxyBase").value.trim()); };
    if ($("#cfgProxyMode")) $("#cfgProxyMode").onchange = () => {
      state.config.llm = state.config.llm || {};
      state.config.llm.default = state.config.llm.default || {};
      state.config.llm.default.proxy_mode = $("#cfgProxyMode").value;
    };

    // Custom AI tools events
    if ($("#ctSlot")) $("#ctSlot").onchange = () => {
      if ($("#ctCustomApiRow")) $("#ctCustomApiRow").style.display = $("#ctSlot").value === "custom" ? "grid" : "none";
      syncCurrentCustomTool();
    };
    ["#ctName", "#ctApiUrl", "#ctApiKey", "#ctApiModel", "#ctSystemPrompt"].forEach((sel) => {
      const el = $(sel);
      if (el) el.oninput = syncCurrentCustomTool;
    });
    ["#ctEnabled", "#ctPinSidebar"].forEach((sel) => {
      const el = $(sel);
      if (el) el.onchange = () => { syncCurrentCustomTool(); renderCustomToolsPage(); };
    });
    if ($("#btnNewCustomTool")) $("#btnNewCustomTool").onclick = () => {
      state.config.custom_tools = state.config.custom_tools || [];
      state.config.custom_tools.push({ id: `tool_${Date.now()}`, name: "新自定义功能", slot: "default", enabled: true, pin_sidebar: false, system_prompt: "" });
      state.selectedToolIdx = state.config.custom_tools.length - 1;
      renderCustomToolsPage();
    };
    if ($("#btnSaveCustomTools")) $("#btnSaveCustomTools").onclick = () => {
      syncCurrentCustomTool();
      renderCustomToolsPage();
      persistConfig("💾 自定义 AI 工具已保存");
    };
    if ($("#btnRunCustomTool")) $("#btnRunCustomTool").onclick = runCustomTool;
    if ($("#btnCopyCtOut")) $("#btnCopyCtOut").onclick = () => copyText($("#ctOutput") && $("#ctOutput").value);

    // Restore last page only when AI is configured (otherwise stay on models).
    if (aiReady) {
      try {
        const lastPage = S.lsGet ? S.lsGet("vcs_last_page", "") : "";
        if (lastPage && $(`#page-${lastPage}`)) switchPage(lastPage);
      } catch (_) {}
    }
  }

  // Expose helpers for testing & debugging
  global.vcsValidateVideoDuration = validateVideoDuration;
  global.vcsIsDurationAllowed = isDurationAllowed;
  global.vcsFilterRadarCandidates = (arr, maxSec) => (arr || []).filter((c) => {
    const d = Number(c && c.duration_sec);
    return !(isFinite(d) && d > Math.min(MAX_DURATION_SEC, Number(maxSec) || MAX_DURATION_SEC));
  });
  global.vcsSanitizeRadarData = sanitizeRadarData;
  global.vcsAppState = state;
  global.vcsSwitchPage = switchPage;
  global.switchPage = switchPage;
  global.vcsOpenManageTopics = openManageTopics;
  global.vcsParsePublishedAgeHours = parsePublishedAgeHours;
  global.vcsIsWithinWindowDays = isWithinWindowDays;
  global.vcsShowToast = showToast;
  global.vcsIsAiConfigured = isAiConfigured;
  global.vcsBuildFairRadarCandidates = buildFairRadarCandidates;
  global.vcsMapPool = mapPool;
  global.vcsIsExcludedByChannel = isExcludedByChannel;
  global.vcsIsFavoriteByChannel = isFavoriteByChannel;
  global.vcsChannelMatches = channelMatches;
  global.vcsRunRadarScan = runRadarScan;

  const App = {
    MAX_DURATION_SEC,
    isDurationAllowed,
    validateVideoDuration,
    sanitizeRadarData,
    buildFairRadarCandidates,
    mapPool,
    isExcludedByChannel,
    isFavoriteByChannel,
    renderRadar,
    init,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = App;
  global.VCSApp = App;

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => init().catch((e) => showLog("❌ 初始化失败", e.message || String(e))));
    } else {
      init().catch((e) => showLog("❌ 初始化失败", e.message || String(e)));
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
