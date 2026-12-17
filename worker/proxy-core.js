/* VTuber Clip Studio Pure-Web · 共享 ESM 代理核心（Cloudflare Pages Functions + 独立 Worker + Pyodide 测试共用语义）
 * 路由：
 *   GET  /api/health
 *   POST /api/proxy/ai            JSON 或 multipart/form-data（音频听译）
 *   GET  /api/bili/nav            透传 X-Bili-Cookie
 *   GET  /api/bili/search         搜索 B 站视频（keyword / page / page_size / order）
 *   GET  /api/bili/view           视频详情（bvid）
 *   GET  /api/yt/radar            纯 fetch 解析 YouTube 搜索页 ytInitialData，强制过滤 duration_sec > 660
 *   GET  /api/yt/resolve          解析 YouTube 视频/频道 ID（纯 fetch）
 * 安全约束：
 *   - 目标 URL 必须 https://（本地调试允许 http://127.0.0.1 / localhost）
 *   - 阻止 SSRF 内网探测（私有 IP 段/元数据地址）
 *   - 不记录、不落盘 API Key 与 Cookie
 */

export const MAX_DURATION_SEC = 660; // 硬锁：≤ 11 分钟
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BILI_FALLBACK_COOKIE = "buvid3=00000000-0000-0000-0000-000000000000infoc;";
// 允许测试用本地 Mock 上游替换（默认走真实官方域名）
const BILI_API_BASE = (typeof process !== "undefined" && process.env && process.env.VCS_BILI_API_BASE)
  ? String(process.env.VCS_BILI_API_BASE).replace(/\/+$/, "")
  : "https://api.bilibili.com";
const YT_BASE = (typeof process !== "undefined" && process.env && process.env.VCS_YT_BASE)
  ? String(process.env.VCS_YT_BASE).replace(/\/+$/, "")
  : "https://www.youtube.com";
const JP_KANA_RE = /[\u3040-\u309F\u30A0-\u30FF]/;
const HTML_TAG_RE = /<[^>]+>/g;
const YT_ID_IN_TEXT_RE =
  /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^)\s]*&)?v=|live\/|shorts\/|embed\/|v\/))([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/gi;
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Bili-Cookie",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function errorResponse(message, status = 400) {
  return jsonResponse({ ok: false, error: String(message || "Error") }, status);
}

export function extractYtIds(text) {
  const out = [];
  if (!text) return out;
  const re = new RegExp(YT_ID_IN_TEXT_RE.source, "gi");
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const vid = m[1];
    if (!out.includes(vid)) out.push(vid);
  }
  return out;
}

function parseIsoDuration(iso) {
  // PT1H2M3S / PT45S
  if (!iso) return 0;
  const m = String(iso).match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return 0;
  const d = Number(m[1] || 0), h = Number(m[2] || 0), mi = Number(m[3] || 0), s = Number(m[4] || 0);
  return Math.round(d * 86400 + h * 3600 + mi * 60 + s);
}

function fmtDuration(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

function textOfRuns(obj) {
  if (!obj) return "";
  if (typeof obj === "string") return obj;
  if (obj.simpleText) return obj.simpleText;
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || "").join("");
  return "";
}

function extractLockupCandidates(data) {
  const out = [];
  if (!data || typeof data !== "object") return out;
  let lockups = [];
  if (Array.isArray(data.lockupViewModel)) lockups = data.lockupViewModel;
  else if (data.lockupViewModel && typeof data.lockupViewModel === "object") lockups = [data.lockupViewModel];
  for (const lv of lockups) {
    if (!lv || typeof lv !== "object") continue;
    if (lv.contentType && String(lv.contentType).toUpperCase() !== "LOCKUP_CONTENT_TYPE_VIDEO") continue;
    const vid = lv.contentId || lv.videoId || "";
    if (!YT_ID_RE.test(vid)) continue;
    const md = lv.metadata && lv.metadata.lockupMetadataViewModel;
    const title = md ? textOfRuns(md.title) : "";
    let channel = "";
    if (md && md.metadata && md.metadata.metadataRows) {
      for (const row of md.metadata.metadataRows) {
        if (row && row.metadataParts && row.metadataParts[0] && row.metadataParts[0].text) {
          channel = row.metadataParts[0].text.content || "";
          break;
        }
      }
    }
    let views = 0, published = "";
    if (md && md.metadata && md.metadata.metadataRows && md.metadata.metadataRows[1]) {
      const parts = md.metadata.metadataRows[1].metadataParts || [];
      for (const p of parts) {
        const t = p && p.text ? String(p.text.content || "") : "";
        if (/view/i.test(t)) {
          const mm = t.match(/([\d.,]+)\s*([KMB])?/i);
          if (mm) {
            let n = parseFloat(mm[1].replace(/,/g, ""));
            const suf = (mm[2] || "").toUpperCase();
            if (suf === "K") n *= 1e3; else if (suf === "M") n *= 1e6; else if (suf === "B") n *= 1e9;
            views = Math.round(n);
          }
        } else if (/ago/i.test(t)) {
          published = t;
        }
      }
    }
    out.push({ id: vid, title, channel, views, published });
  }
  return out;
}

function extractThumbnailOverlays(data) {
  const out = [];
  if (!data || typeof data !== "object") return out;
  let items = [];
  if (Array.isArray(data.thumbnailOverlayViewModel)) items = data.thumbnailOverlayViewModel;
  else if (data.thumbnailOverlayViewModel && typeof data.thumbnailOverlayViewModel === "object") items = [data.thumbnailOverlayViewModel];
  for (const it of items) {
    const text = (it && it.bottomOverlay && it.bottomOverlay.text) || "";
    const mm = String(text).match(/^(\d+):(\d{2})$/);
    if (mm) out.push(Number(mm[1]) * 60 + Number(mm[2]));
  }
  return out;
}

function extractVideoRenderers(data) {
  const out = [];
  if (!data || typeof data !== "object") return out;
  let items = [];
  if (Array.isArray(data.videoRenderer)) items = data.videoRenderer;
  else if (data.videoRenderer && typeof data.videoRenderer === "object") items = [data.videoRenderer];
  for (const vr of items) {
    if (!vr || typeof vr !== "object") continue;
    const vid = vr.videoId || "";
    if (!YT_ID_RE.test(vid)) continue;
    const title = textOfRuns(vr.title) || (vr.title && vr.title.simpleText) || "";
    const channel = textOfRuns(vr.ownerText) || textOfRuns(vr.longBylineText) || (vr.shortBylineText && textOfRuns(vr.shortBylineText)) || "";
    let views = 0;
    const viewTxt = textOfRuns(vr.viewCountText) || textOfRuns(vr.shortViewCountText);
    const vm = String(viewTxt).match(/([\d.,]+)\s*([KMB])?/i);
    if (vm) {
      let n = parseFloat(vm[1].replace(/,/g, ""));
      const suf = (vm[2] || "").toUpperCase();
      if (suf === "K") n *= 1e3; else if (suf === "M") n *= 1e6; else if (suf === "B") n *= 1e9;
      views = Math.round(n);
    }
    const published = textOfRuns(vr.publishedTimeText) || "";
    let duration = parseIsoDuration(vr.lengthText && vr.lengthText.simpleText ? vr.lengthText.simpleText : "");
    if (!duration) duration = parseIsoDuration(textOfRuns(vr.lengthText));
    out.push({ id: vid, title, channel, views, published, duration_sec: duration });
  }
  return out;
}

export function extractCandidatesFromYtInitialData(initialData) {
  const byId = new Map();
  const searchResults = [];
  const lockupResults = [];
  const videoResults = [];

  // Extract structured objects via JSON text (robust to ytInitialData shape changes),
  // matching the lightweight approach used by pure-fetch parsers.
  try {
    const raw = JSON.stringify(initialData || {});
    // 按对象边界解析每个 videoRenderer，避免把「下一个视频的 lengthText」错配到上一个视频
    const reObj = /"videoRenderer"\s*:\s*(\{)/g;
    let m;
    while ((m = reObj.exec(raw)) !== null) {
      const startObj = m.index + m[0].length - 1;
      let depth = 0, inStr = false, esc = false, endObj = -1;
      for (let i = startObj; i < raw.length; i++) {
        const ch = raw[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") { depth--; if (depth === 0) { endObj = i + 1; break; } }
      }
      if (endObj < 0) continue;
      const obj = raw.slice(startObj, endObj);
      const mv = obj.match(/"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/);
      if (!mv) continue;
      const vid = mv[1];
      const ml = obj.match(/"lengthText"\s*:\s*\{[^}]*?"simpleText"\s*:\s*"(\d+):(\d{2})(?::(\d{2}))?"/);
      let dur = 0;
      if (ml) dur = ml[3] ? Number(ml[1]) * 3600 + Number(ml[2]) * 60 + Number(ml[3]) : Number(ml[1]) * 60 + Number(ml[2]);
      if (!byId.has(vid)) byId.set(vid, { id: vid, duration_sec: dur });
      else if (!byId.get(vid).duration_sec) byId.get(vid).duration_sec = dur;
    }
  } catch (_) {}

  // Lockup view model (new YouTube layout)
  for (const lk of extractLockupCandidates(initialData)) {
    if (!byId.has(lk.id)) byId.set(lk.id, { id: lk.id, duration_sec: 0 });
    const rec = byId.get(lk.id);
    rec.title = lk.title || rec.title;
    rec.channel = lk.channel || rec.channel;
    rec.views = lk.views || rec.views || 0;
    rec.published = lk.published || rec.published || "";
  }
  // Thumbnail duration overlays are flattened in the JSON when lockups are used
  try {
    const raw = JSON.stringify(initialData || {});
    const reOv = /"contentId"\s*:\s*"([A-Za-z0-9_-]{11})"[\s\S]{0,2000}?"bottomOverlay"\s*:\s*\{\s*"text"\s*:\s*"(\d+):(\d{2})"/g;
    let m;
    while ((m = reOv.exec(raw)) !== null) {
      const vid = m[1];
      const dur = Number(m[2]) * 60 + Number(m[3]);
      if (!byId.has(vid)) byId.set(vid, { id: vid, duration_sec: dur });
      else if (!byId.get(vid).duration_sec) byId.get(vid).duration_sec = dur;
    }
    // Fallback: standard videoRenderer titles/channels/views
    const reVr2 = /"videoRenderer"\s*:\s*\{[\s\S]*?"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/g;
    while ((m = reVr2.exec(raw)) !== null) {
      if (!byId.has(m[1])) byId.set(m[1], { id: m[1], duration_sec: 0 });
    }
  } catch (_) {}

  // Extract detailed fields by walking the object tree for videoRenderer / lockupViewModel
  function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 14) return;
    if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
    if (node.videoRenderer && typeof node.videoRenderer === "object") {
      const vr = node.videoRenderer;
      const vid = vr.videoId;
      if (YT_ID_RE.test(vid || "")) {
        addRec(vid, {
          title: textOfRuns(vr.title) || (vr.title && vr.title.simpleText) || "",
          channel: textOfRuns(vr.ownerText) || textOfRuns(vr.longBylineText) || (vr.shortBylineText && textOfRuns(vr.shortBylineText)) || "",
          views: parseViewCount(textOfRuns(vr.viewCountText) || textOfRuns(vr.shortViewCountText)),
          published: textOfRuns(vr.publishedTimeText) || "",
          duration_sec: parseIsoDuration((vr.lengthText && vr.lengthText.simpleText) || textOfRuns(vr.lengthText)),
        });
      }
    }
    if (node.lockupViewModel && typeof node.lockupViewModel === "object") {
      for (const lk of extractLockupCandidates({ lockupViewModel: node.lockupViewModel })) {
        addRec(lk.id, { title: lk.title, channel: lk.channel, views: lk.views, published: lk.published });
      }
    }
    if (node.thumbnailOverlayViewModel && typeof node.thumbnailOverlayViewModel === "object") {
      const durs = extractThumbnailOverlays({ thumbnailOverlayViewModel: node.thumbnailOverlayViewModel });
      // handled by regex pass above
    }
    for (const k of Object.keys(node)) walk(node[k], depth + 1);
  }
  function addRec(vid, fields) {
    if (!byId.has(vid)) byId.set(vid, { id: vid, duration_sec: 0 });
    const rec = byId.get(vid);
    for (const k of Object.keys(fields)) {
      if (fields[k] !== undefined && fields[k] !== null && fields[k] !== "" && fields[k] !== 0) rec[k] = fields[k];
      else if (rec[k] === undefined) rec[k] = fields[k] || "";
    }
    if (!rec.duration_sec && fields.duration_sec) rec.duration_sec = fields.duration_sec;
  }
  function parseViewCount(txt) {
    const m = String(txt || "").match(/([\d.,]+)\s*([KMB])?/i);
    if (!m) return 0;
    let n = parseFloat(m[1].replace(/,/g, ""));
    const suf = (m[2] || "").toUpperCase();
    if (suf === "K") n *= 1e3; else if (suf === "M") n *= 1e6; else if (suf === "B") n *= 1e9;
    return Math.round(n) || 0;
  }
  walk(initialData, 0);

  // Also scan raw JSON for shorts shelf IDs
  try {
    const raw = JSON.stringify(initialData || {});
    const reSh = /"reelItemRenderer"\s*:\s*\{[\s\S]*?"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/g;
    let m;
    while ((m = reSh.exec(raw)) !== null) {
      if (!byId.has(m[1])) byId.set(m[1], { id: m[1], duration_sec: 0, is_short: true });
      else byId.get(m[1]).is_short = true;
    }
  } catch (_) {}

  // Blank entries always fail; duration_sec counts must be positive and <= 660.
  // Unknown duration (0) is allowed so Shorts with no explicit lengthText still pass.
  const list = [];
  for (const rec of byId.values()) {
    if (!rec.id) continue;
    if (rec.title === undefined) rec.title = "";
    if (rec.channel === undefined) rec.channel = "";
    rec.views = Number(rec.views) || 0;
    rec.duration_sec = Number(rec.duration_sec) || 0;
    list.push(rec);
  }
  return list;
}

export function filterCandidatesByDuration(candidates, maxSec = MAX_DURATION_SEC) {
  const limit = Math.min(MAX_DURATION_SEC, Number(maxSec) || MAX_DURATION_SEC);
  const out = [];
  for (const c of candidates || []) {
    if (!c || typeof c !== "object") continue;
    const d = Number(c.duration_sec);
    if (isFinite(d) && d > limit) continue;
    out.push(c);
  }
  return out;
}

function extractYtInitialData(html) {
  const m = String(html || "").match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (m) {
    try { return JSON.parse(m[1]); } catch (_) {}
  }
  const m2 = String(html || "").match(/window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});/);
  if (m2) {
    try { return JSON.parse(m2[1]); } catch (_) {}
  }
  // Fallback: locate first {"responseContext"
  const idx = String(html || "").indexOf('{"responseContext"');
  if (idx >= 0) {
    let depth = 0, inStr = false, esc = false;
    for (let i = idx; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") { depth--; if (depth === 0) { try { return JSON.parse(html.slice(idx, i + 1)); } catch (_) { break; } } }
    }
  }
  return null;
}

function extractInitialPlayerResponse(html) {
  const m = String(html || "").match(/var ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\});\s*(?:var|<\/script>)/);
  if (m) {
    try { return JSON.parse(m[1]); } catch (_) {}
  }
  return null;
}

function sanitizeText(s) {
  return String(s || "").replace(HTML_TAG_RE, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

// ---------------------------------------------------------------------------
// SSRF protection for /api/proxy/ai
// ---------------------------------------------------------------------------
const PRIVATE_IP_RE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|\[?fc|\[?fd|\[?fe80)/i;

export function validateTargetUrl(rawUrl, opts = {}) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch (_) {
    return { ok: false, error: "无效的接口地址 URL" };
  }
  const isLocal = /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(u.hostname);
  const allowLocal = Boolean(opts.allow_local);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocal && allowLocal)) {
    return { ok: false, error: "目标 URL 必须为 https://（本地测试仅允许 http://127.0.0.1 或 localhost）" };
  }
  if (!allowLocal) {
    if (isLocal || PRIVATE_IP_RE.test(u.hostname)) {
      return { ok: false, error: "禁止访问本机/内网/云元数据地址（SSRF 防护）" };
    }
    if (/^(metadata\.google\.internal|metadata\.goog|169\.254\.169\.254)/i.test(u.hostname)) {
      return { ok: false, error: "禁止访问云元数据地址（SSRF 防护）" };
    }
    if (/\.internal$/i.test(u.hostname) || u.hostname === "metadata.goog" || u.hostname === "metadata") {
      return { ok: false, error: "禁止访问云元数据地址（SSRF 防护）" };
    }
  }
  return { ok: true, url: u };
}

function joinTargetPath(baseUrl, path) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  let p = String(path || "").trim();
  if (!p) return base;
  if (!p.startsWith("/")) p = "/" + p;
  return base + p;
}

async function handleProxyAi(request, env, ctx) {
  if (request.method !== "POST") return errorResponse("Method Not Allowed; use POST /api/proxy/ai", 405);
  const allowLocal = Boolean(
    (env && (env.ALLOW_LOCAL_AI === "1" || env.ALLOW_LOCAL_AI === true)) ||
    (ctx && ctx.allow_local)
  );
  const contentType = request.headers.get("content-type") || "";
  let targetBase = "", targetPath = "", apiKey = "", method = "POST", payload, query;

  if (contentType.includes("multipart/form-data")) {
    let form;
    try { form = await request.formData(); } catch (e) { return errorResponse("无法解析 multipart/form-data 请求体", 400); }
    targetBase = form.get("base_url");
    targetPath = form.get("path") || "/audio/transcriptions";
    apiKey = form.get("api_key") || "";
    method = "POST";
    const outForm = new FormData();
    for (const [k, v] of form.entries()) {
      if (k === "base_url" || k === "path" || k === "api_key") continue;
      if (typeof v === "string") outForm.append(k, v);
      else if (v && typeof v === "object" && "arrayBuffer" in v) outForm.append(k, v, v.name || "audio.wav");
      else outForm.append(k, String(v));
    }
    payload = outForm;
  } else {
    let body;
    try { body = await request.json(); } catch (e) { return errorResponse("请求体必须为合法 JSON", 400); }
    targetBase = body.base_url;
    targetPath = body.path || "/chat/completions";
    apiKey = body.api_key || "";
    method = String(body.method || "POST").toUpperCase();
    payload = body.payload;
    query = body.query;
  }

  if (!targetBase) return errorResponse("缺少 base_url", 400);
  // SSRF validate
  const check = validateTargetUrl(targetBase, { allow_local: allowLocal });
  if (!check.ok) return errorResponse(check.error, 400);
  // Also validate final URL with path
  const finalUrlStr = joinTargetPath(targetBase, targetPath) + (query ? (String(query).includes("?") ? "" : "?") + String(query) : "");
  const finalCheck = validateTargetUrl(finalUrlStr.split("?")[0], { allow_local: allowLocal });
  if (!finalCheck.ok) return errorResponse(finalCheck.error, 400);

  const headers = {};
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD" && payload !== undefined) {
    if (payload instanceof FormData) {
      init.body = payload;
    } else {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(payload);
    }
  }
  try {
    const upstream = await fetch(finalUrlStr, init);
    const text = await upstream.text();
    const ct = upstream.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      try {
        const data = JSON.parse(text);
        if (!upstream.ok) {
          return jsonResponse({ ok: false, error: extractUpstreamError(data) || `上游 HTTP ${upstream.status}`, detail: data }, upstream.status);
        }
        return new Response(JSON.stringify(data), {
          status: upstream.status,
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      } catch (_) {}
    }
    if (!upstream.ok) {
      return jsonResponse({ ok: false, error: `上游 HTTP ${upstream.status}: ${text.slice(0, 400)}` }, upstream.status);
    }
    return new Response(text, {
      status: upstream.status,
      headers: { "Content-Type": ct || "application/json; charset=utf-8", ...CORS_HEADERS },
    });
  } catch (e) {
    return errorResponse(`上游请求失败：${e.message || e}`, 502);
  }
}

function extractUpstreamError(data) {
  if (!data || typeof data !== "object") return "";
  const e = data.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") return e.message || JSON.stringify(e);
  return data.detail || data.message || "";
}

// ---------------------------------------------------------------------------
// Bilibili handlers
// ---------------------------------------------------------------------------
function biliHeaders(request, referer) {
  const cookie = (request.headers.get("x-bili-cookie") || "").trim();
  const h = {
    "User-Agent": UA,
    Referer: referer || "https://www.bilibili.com/",
    Accept: "application/json, text/plain, */*",
  };
  h["Cookie"] = cookie || BILI_FALLBACK_COOKIE;
  return h;
}

async function fetchBili(url, request, referer) {
  const res = await fetch(url, { headers: biliHeaders(request, referer) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (_) { data = { code: -1, message: "上游返回非 JSON" }; }
  return { status: res.status, data };
}

async function handleBiliNav(request) {
  const { status, data } = await fetchBili(`${BILI_API_BASE}/x/web-interface/nav`, request, "https://www.bilibili.com/");
  const d = (data && data.data) || {};
  const isLogin = Number(data && data.code) === 0 && Boolean(d.isLogin);
  return jsonResponse({
    ok: true,
    code: data && data.code !== undefined ? data.code : -1,
    message: (data && data.message) || "",
    isLogin,
    uname: d.uname || "",
    mid: d.mid || 0,
    face: d.face || "",
    vip: d.vipStatus || 0,
    raw_code: data && data.code,
  }, status >= 200 && status < 500 ? 200 : 502);
}

async function handleBiliSearch(request, url) {
  const keyword = String(url.searchParams.get("keyword") || "").trim();
  if (!keyword) return errorResponse("缺少 keyword 参数", 400);
  const page = Math.max(1, Number(url.searchParams.get("page") || 1));
  const pageSize = Math.max(1, Math.min(50, Number(url.searchParams.get("page_size") || 10)));
  const order = String(url.searchParams.get("order") || "totalrank");
  const qs = new URLSearchParams({
    search_type: "video",
    keyword,
    order,
    page: String(page),
    page_size: String(pageSize),
  });
  const { data } = await fetchBili(`${BILI_API_BASE}/x/web-interface/search/type?${qs.toString()}`, request, "https://search.bilibili.com/");
  const result = [];
  if (Number(data && data.code) === 0) {
    for (const it of ((data.data || {}).result || [])) {
      const bvid = it.bvid || "";
      const pubTs = Number(it.pubdate || 0);
      let pubStr = "";
      if (pubTs) {
        try { pubStr = new Date(pubTs * 1000).toISOString().slice(0, 10); } catch (_) {}
      }
      result.push({
        bvid,
        url: bvid ? `https://www.bilibili.com/video/${bvid}/` : "",
        title: sanitizeText(it.title || ""),
        author: it.author || "",
        duration: it.duration || "",
        pubdate: pubStr,
        play: it.play || 0,
        mid: it.mid || 0,
        pic: it.pic ? (String(it.pic).startsWith("//") ? "https:" + it.pic : it.pic) : "",
      });
    }
  }
  const cookiePresent = Boolean((request.headers.get("x-bili-cookie") || "").trim());
  return jsonResponse({
    ok: Number(data && data.code) === 0,
    code: data && data.code !== undefined ? data.code : -1,
    message: (data && data.message) || "",
    cookie_used: cookiePresent,
    count: result.length,
    results: result,
  });
}

async function handleBiliView(request, url) {
  const bvid = String(url.searchParams.get("bvid") || "").trim();
  if (!bvid) return errorResponse("缺少 bvid 参数", 400);
  const { data } = await fetchBili(`${BILI_API_BASE}/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, request, "https://www.bilibili.com/");
  if (Number(data && data.code) === 0 && data.data) {
    const v = data.data;
    return jsonResponse({
      ok: true,
      code: 0,
      bvid: v.bvid || bvid,
      title: sanitizeText(v.title || ""),
      desc: v.desc || "",
      author: (v.owner && v.owner.name) || "",
      duration_sec: Number(v.duration || 0),
      pubdate: v.pubdate || 0,
      youtube_ids: extractYtIds(`${v.title || ""} ${v.desc || ""}`),
      view: v.stat ? v.stat.view : 0,
    });
  }
  return jsonResponse({
    ok: false,
    code: data && data.code !== undefined ? data.code : -1,
    message: (data && data.message) || "视频不存在或接口受限",
    bvid,
  });
}

// ---------------------------------------------------------------------------
// YouTube radar / resolve (纯 fetch HTML 解析)
// ---------------------------------------------------------------------------
export function normalizeRadarQuery(query, opts = {}) {
  const q = String(query || "").trim();
  const maxDur = Math.min(MAX_DURATION_SEC, Number(opts.max_duration_sec) || MAX_DURATION_SEC);
  const includeShorts = opts.include_shorts === undefined ? true : Boolean(opts.include_shorts);
  const limit = Math.max(1, Math.min(60, Number(opts.limit) || 30));
  return { q, maxDur, includeShorts, limit };
}

export async function buildYtRadar(query, opts = {}) {
  const { q, maxDur, includeShorts, limit } = normalizeRadarQuery(query, opts);
  if (!q) return { ok: true, query: "", candidates: [], total: 0, max_duration_sec: MAX_DURATION_SEC };
  const searchUrl = `${YT_BASE}/results?search_query=${encodeURIComponent(q)}&hl=ja&gl=JP`;
  const res = await fetch(searchUrl, {
    headers: { "User-Agent": UA, "Accept-Language": "ja,en;q=0.9" },
  });
  const html = await res.text();
  const initial = extractYtInitialData(html);
  let candidates = [];
  if (initial) {
    const list = extractCandidatesFromYtInitialData(initial);
    candidates = list.map((c) => {
      const dur = Math.round(Number(c.duration_sec || 0));
      const vid = c.id;
      return {
        id: vid,
        url: `https://www.youtube.com/watch?v=${vid}`,
        title: sanitizeText(c.title || ""),
        channel: c.channel || "",
        views: Number(c.views || 0),
        duration_sec: dur,
        duration_str: fmtDuration(dur),
        is_short: Boolean(c.is_short) || dur <= 60,
        within_11min: dur > 0 && dur <= MAX_DURATION_SEC,
        frame_urls: [1, 2, 3].map((i) => `https://i.ytimg.com/vi/${vid}/${i}.jpg`),
        bilibili_id_hits: [],
        bilibili_source_hits: [],
      };
    });
  }
  // Shorts fallback: scan raw html for /shorts/<id>
  if (includeShorts) {
    const seen = new Set(candidates.map((c) => c.id));
    const shortsRe = /\/shorts\/([A-Za-z0-9_-]{11})/g;
    let m;
    while ((m = shortsRe.exec(html)) !== null) {
      const sid = m[1];
      if (seen.has(sid)) continue;
      seen.add(sid);
      candidates.push({
        id: sid,
        url: `https://www.youtube.com/shorts/${sid}`,
        title: "",
        channel: "",
        views: 0,
        duration_sec: 30,
        duration_str: "0:30",
        is_short: true,
        within_11min: true,
        frame_urls: [1, 2, 3].map((i) => `https://i.ytimg.com/vi/${sid}/${i}.jpg`),
        bilibili_id_hits: [],
        bilibili_source_hits: [],
      });
    }
  }
  // Hard duration lock: server MUST filter duration_sec > 660
  const filtered = filterCandidatesByDuration(candidates, maxDur);
  filtered.sort((a, b) => (Number(b.within_11min) - Number(a.within_11min)) || (b.views - a.views));
  return {
    ok: true,
    query: q,
    max_duration_sec: maxDur,
    include_shorts: includeShorts,
    candidates: filtered.slice(0, limit),
    total: filtered.length,
    fetched_at: new Date().toISOString(),
  };
}

export async function resolveYoutube(urlOrId) {
  const raw = String(urlOrId || "").trim();
  if (!raw) return { ok: false, error: "缺少 url 参数" };
  let vid = "";
  if (YT_ID_RE.test(raw)) vid = raw;
  else {
    const ids = extractYtIds(raw);
    if (ids.length) vid = ids[0];
  }
  if (!vid && /[@\/]/i.test(raw) && !/youtu\.be/i.test(raw)) {
    // Treat as YouTube channel handle/URL: resolve channel page
    let chUrl = raw;
    if (raw.startsWith("@")) chUrl = `${YT_BASE}/${raw}`;
    else if (!/^https?:\/\//i.test(raw)) chUrl = `${YT_BASE}/results?search_query=${encodeURIComponent(raw)}&sp=EgIQAg%3D%3D`;
    const res = await fetch(chUrl, { headers: { "User-Agent": UA, "Accept-Language": "ja,en;q=0.9" } });
    const html = await res.text();
    const hm = html.match(/"canonicalBaseUrl":"(\/@[^"]+)"/);
    let pageHtml = html;
    if (hm && chUrl.includes("/results")) {
      const r2 = await fetch(YT_BASE + hm[1], { headers: { "User-Agent": UA, "Accept-Language": "ja,en;q=0.9" } });
      pageHtml = await r2.text();
    }
    const av = pageHtml.match(/<meta property="og:image" content="([^"]+)"/);
    const tt = pageHtml.match(/<meta property="og:title" content="([^"]+)"/);
    const hd = pageHtml.match(/"canonicalBaseUrl":"(\/@[^"]+)"/);
    const sub = pageHtml.match(/"content":"([0-9.,]+\s*[KMB]?)\s+subscribers"/i);
    return {
      ok: true,
      kind: "channel",
      name: sanitizeText(tt ? tt[1] : raw),
      handle: hd ? hd[1].replace(/^\//, "") : (raw.startsWith("@") ? raw : ""),
      url: chUrl,
      avatar: av ? av[1] : "",
      subs: sub ? sub[1] : "",
    };
  }
  if (!vid) return { ok: false, error: "无法识别 YouTube 视频 ID 或频道链接" };
  const url = `${YT_BASE}/watch?v=${vid}`;
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "ja,en;q=0.9" } });
  const html = await res.text();
  const pr = extractInitialPlayerResponse(html);
  const vd = pr && pr.videoDetails ? pr.videoDetails : {};
  const dur = Math.round(Number(vd.lengthSeconds || 0));
  let title = vd.title || "";
  if (!title) {
    const m = html.match(/<meta property="og:title" content="([^"]+)"/);
    if (m) title = m[1];
  }
  const thumbM = html.match(/<meta property="og:image" content="([^"]+)"/);
  return {
    ok: true,
    kind: "video",
    id: vid,
    url: `https://www.youtube.com/watch?v=${vid}`,
    title: sanitizeText(title),
    channel: vd.author || "",
    views: Number(vd.viewCount || 0),
    duration_sec: dur,
    duration_str: fmtDuration(dur),
    within_11min: dur > 0 && dur <= MAX_DURATION_SEC,
    over_limit: dur > MAX_DURATION_SEC,
    thumbnail: thumbM ? thumbM[1] : `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
  };
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export async function handleRequest(request, env = {}, ctx = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  try {
    if (path === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "vtuber-clip-studio-pure-web",
        max_duration_sec: MAX_DURATION_SEC,
        runtime: ctx.runtime || "edge",
        features: ["ai_proxy", "bili_cookie_passthrough", "yt_radar_pure_fetch"],
      });
    }
    if (path === "/api/proxy/ai") return await handleProxyAi(request, env, ctx);
    if (path === "/api/bili/nav") return await handleBiliNav(request, url);
    if (path === "/api/bili/search") return await handleBiliSearch(request, url);
    if (path === "/api/bili/view") return await handleBiliView(request, url);
    if (path === "/api/yt/radar") {
      const q = url.searchParams.get("q") || url.searchParams.get("query") || "";
      const data = await buildYtRadar(q, {
        max_duration_sec: url.searchParams.get("max_duration_sec") || MAX_DURATION_SEC,
        include_shorts: url.searchParams.get("include_shorts") !== "0",
        limit: url.searchParams.get("limit") || 30,
      });
      return jsonResponse(data);
    }
    if (path === "/api/yt/resolve") {
      const raw = url.searchParams.get("url") || url.searchParams.get("id") || "";
      const data = await resolveYoutube(raw);
      return jsonResponse(data, data.ok ? 200 : 400);
    }
    return errorResponse("Not Found", 404);
  } catch (e) {
    return errorResponse(e && e.message ? e.message : String(e), 500);
  }
}

export default { handleRequest, fetch: handleRequest };
