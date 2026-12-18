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

// Unified duration parser: H:MM:SS / MM:SS / ISO-8601 (PT...)
export function parseDurationText(txt) {
  if (txt === null || txt === undefined) return 0;
  if (typeof txt === "number") return isFinite(txt) && txt > 0 ? Math.round(txt) : 0;
  const s = String(txt).trim();
  if (!s) return 0;
  // 1) ISO-8601: PT1H2M3S / PT45S / PT3M45S
  if (/^P/i.test(s)) {
    const iso = parseIsoDuration(s);
    if (iso > 0) return iso;
  }
  // Find clock-like H:MM:SS or MM:SS inside text (tolerate surrounding whitespace/labels)
  const mm = s.match(/(?:^|\s)(\d{1,3}):(\d{2}):(\d{2})(?:\s|$)/);
  if (mm) return Number(mm[1]) * 3600 + Number(mm[2]) * 60 + Number(mm[3]);
  const ms = s.match(/(?:^|\s)(\d{1,3}):(\d{2})(?:\s|$)/);
  if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  // Plain seconds like "45" or "45.5s"/"45秒"
  const plain = s.match(/^(\d+(?:\.\d+)?)\s*(?:s|sec|秒)?$/i);
  if (plain) return Math.max(0, Math.round(Number(plain[1])));
  return 0;
}

// Unified view-count parser: supports 万/萬 (×10000), 亿/億 (×100000000), K/M/B,
// Japanese/Chinese formats like "3,524回視聴", "1.2万回視聴", "1.5万回視聴 · 42 分前".
export function parseViewCount(txt) {
  if (txt === null || txt === undefined) return 0;
  const s = String(txt).replace(/\u00a0/g, " ");
  if (!s.trim()) return 0;
  // Prefer number attached to a view-count marker when present
  const mk = s.match(/([\d.,]+)\s*(万|萬|亿|億|[KMB])?\s*(?:回視聴|次观看|次觀看|view|views|播放|观看|視聴)/i);
  const raw = mk ? mk : s.match(/([\d.,]+)\s*(万|萬|亿|億|[KMB])?/i);
  if (!raw) return 0;
  let numStr = raw[1];
  // Remove thousands separators / trailing dots
  if (numStr.includes(",") && numStr.includes(".")) numStr = numStr.replace(/,/g, "");
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(numStr)) numStr = numStr.replace(/,/g, "");
  else if (numStr.includes(",")) numStr = numStr.replace(/,/g, "");
  let n = parseFloat(numStr);
  if (!isFinite(n)) return 0;
  const suf = String(raw[2] || "");
  if (suf === "万" || suf === "萬") n *= 10000;
  else if (suf === "亿" || suf === "億") n *= 100000000;
  else {
    const u = suf.toUpperCase();
    if (u === "K") n *= 1000;
    else if (u === "M") n *= 1000000;
    else if (u === "B") n *= 1000000000;
  }
  return Math.round(n) || 0;
}

function fmtDuration(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

export { fmtDuration };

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
        if (/view|回視聴|次观看|播放/i.test(t)) {
          views = parseViewCount(t);
        } else if (/ago/i.test(t) || /前/.test(t)) {
          published = t;
        }
      }
    }
    out.push({ id: vid, title, channel, views, published });
  }
  return out;
}

// Extract Shorts from the modern shelf renderer: shortsLockupViewModel
// Real shape (2026 YouTube):
// {
//   entityId: "shorts-shelf-item-<11id>",
//   accessibilityText: "<title>, <views like 1.5万回視聴>, <time> - ショート動画を再生",
//   overlayMetadata: {
//     primaryText: { content: "<real title>" },
//     secondRow: { metadataParts: [{ text: { content: "1.5万回視聴 · 42 分前" } }] }
//   },
//   onTap: { innertubeCommand: { reelWatchEndpoint: { videoId }, commandMetadata: { webCommandMetadata: { url: "/shorts/<id>" } } } }
// }
function extractShortsId(sh) {
  if (!sh || typeof sh !== "object") return "";
  const cand = [];
  const tap = sh.onTap && sh.onTap.innertubeCommand;
  if (tap) {
    if (tap.reelWatchEndpoint && tap.reelWatchEndpoint.videoId) cand.push(tap.reelWatchEndpoint.videoId);
    if (tap.watchEndpoint && tap.watchEndpoint.videoId) cand.push(tap.watchEndpoint.videoId);
    const url = tap.commandMetadata && tap.commandMetadata.webCommandMetadata && tap.commandMetadata.webCommandMetadata.url;
    if (url) {
      const m = String(url).match(/\/shorts\/([A-Za-z0-9_-]{11})/);
      if (m) cand.push(m[1]);
    }
  }
  if (sh.videoId) cand.push(sh.videoId);
  if (sh.contentId) cand.push(sh.contentId);
  if (sh.entityId) {
    const s = String(sh.entityId);
    const m = s.match(/shorts-shelf-item-([A-Za-z0-9_-]{11})/);
    if (m) cand.push(m[1]);
    else if (YT_ID_RE.test(s)) cand.push(s);
  }
  for (const c of cand) if (YT_ID_RE.test(String(c || ""))) return String(c);
  return "";
}

// Strip trailing ", <views>, <time> - ..." from accessibilityText to recover the title
function shortsTitleFromA11y(a11y) {
  const s = String(a11y || "").trim();
  if (!s) return "";
  const cut = s.indexOf(", ");
  if (cut > 0) {
    const head = s.slice(0, cut).trim(); // title is everything before ", <views>"
    const rest = s.slice(cut + 2);
    if (/回視聴|次观看|views?|播放|\d/.test(rest)) return head;
  }
  return s.replace(/\s*-\s*ショート動画を再生\s*$/, "").replace(/\s*-\s*Shorts\s*$/i, "").trim();
}

function extractViewsFromA11y(a11y) {
  const s = String(a11y || "");
  const m = s.match(/([\d.,]+\s*(?:万|萬|亿|億|[KMB])?)\s*(?:回視聴|次观看|views?|播放)/i);
  if (!m) return 0;
  return parseViewCount(m[0]);
}

function extractShortsLockupCandidates(data) {
  const out = [];
  if (!data || typeof data !== "object") return out;
  let items = [];
  if (Array.isArray(data.shortsLockupViewModel)) items = data.shortsLockupViewModel;
  else if (data.shortsLockupViewModel && typeof data.shortsLockupViewModel === "object") items = [data.shortsLockupViewModel];
  for (const sh of items) {
    const vid = extractShortsId(sh);
    if (!vid) continue;
    const om = sh.overlayMetadata || {};
    let title = "";
    if (om.primaryText && om.primaryText.content) title = String(om.primaryText.content);
    else if (sh.headline && sh.headline.content) title = String(sh.headline.content);
    else if (sh.headline && sh.headline.simpleText) title = String(sh.headline.simpleText);
    else if (sh.title && sh.title.content) title = String(sh.title.content);
    else if (sh.title && sh.title.simpleText) title = String(sh.title.simpleText);
    if (!title) title = shortsTitleFromA11y(sh.accessibilityText);
    title = title.trim();
    let views = 0;
    let published = "";
    const secondRow = om.secondRow || om.secondaryText || {};
    const TIME_PART_RE = /(\d+\s*(?:秒前|分前|時間前|日前|週間前|か月前|年前|seconds? ago|minutes? ago|hours? ago|days? ago|weeks? ago|months? ago|years? ago))/i;
    const parts = Array.isArray(secondRow.metadataParts) ? secondRow.metadataParts : [];
    for (const p of parts) {
      const t = String((p && p.text && (p.text.content || p.text.simpleText)) || "");
      if (!t) continue;
      if (!views) views = parseViewCount(t);
      const tm = t.match(TIME_PART_RE);
      if (tm) published = tm[1].trim();
    }
    const secText = secondRow.content || secondRow.simpleText || "";
    if (typeof secText === "string" && secText) {
      if (!views) views = parseViewCount(secText);
      if (!published) {
        const tm = secText.match(TIME_PART_RE);
        if (tm) published = tm[1].trim();
      }
    }
    if (!views) views = parseViewCount(sh.viewCountText && (sh.viewCountText.simpleText || sh.viewCountText.content));
    if (!views) views = parseViewCount(sh.shortViewCountText && (sh.shortViewCountText.simpleText || sh.shortViewCountText.content));
    if (!views) views = extractViewsFromA11y(sh.accessibilityText);
    if (!published) {
      const tm = String(sh.accessibilityText || "").match(TIME_PART_RE);
      if (tm) published = tm[1].trim();
    }
    let duration = 0;
    // Do NOT fabricate 30s. Only use real duration if the renderer supplies one.
    const dm = sh.lengthText || sh.durationText;
    if (dm) duration = parseDurationText((dm.simpleText !== undefined ? dm.simpleText : dm.content) || dm);
    if (!duration) duration = parseDurationText(sh.accessibilityText && /(\d{1,3}:\d{2})/.test(sh.accessibilityText) ? sh.accessibilityText : "");
    out.push({ id: vid, title, channel: sh.channel || sh.ownerText ? (textOfRuns(sh.ownerText) || "") : "", views, published, duration_sec: duration, is_short: true });
  }
  return out;
}

function extractReelItemCandidates(data) {
  const out = [];
  if (!data || typeof data !== "object") return out;
  let items = [];
  if (Array.isArray(data.reelItemRenderer)) items = data.reelItemRenderer;
  else if (data.reelItemRenderer && typeof data.reelItemRenderer === "object") items = [data.reelItemRenderer];
  for (const r of items) {
    const vid = (r && (r.videoId || extractShortsId(r))) || "";
    if (!YT_ID_RE.test(String(vid))) continue;
    const title = textOfRuns(r.headline) || (r.headline && r.headline.simpleText) || (r.title && (r.title.simpleText || r.title.content)) || "";
    let views = 0;
    if (r.viewCountText) views = parseViewCount(textOfRuns(r.viewCountText) || r.viewCountText.simpleText || r.viewCountText.content);
    if (!views && r.shortViewCountText) views = parseViewCount(textOfRuns(r.shortViewCountText) || r.shortViewCountText.simpleText || r.shortViewCountText.content);
    if (!views && r.navigationEndpoint && r.navigationEndpoint.reelWatchEndpoint) {
      // nothing
    }
    let duration = parseDurationText(textOfRuns(r.lengthText) || (r.lengthText && r.lengthText.simpleText) || "");
    const channel = textOfRuns(r.ownerText) || textOfRuns(r.shortBylineText) || "";
    out.push({ id: vid, title, channel, views, published: "", duration_sec: duration, is_short: true });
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
    views = parseViewCount(viewTxt);
    const published = textOfRuns(vr.publishedTimeText) || "";
    let duration = parseDurationText(vr.lengthText && vr.lengthText.simpleText ? vr.lengthText.simpleText : "");
    if (!duration) duration = parseDurationText(textOfRuns(vr.lengthText));
    out.push({ id: vid, title, channel, views, published, duration_sec: duration });
  }
  return out;
}

export function extractCandidatesFromYtInitialData(initialData) {
  const byId = new Map();

  function ensureRec(vid) {
    if (!byId.has(vid)) {
      byId.set(vid, { id: vid, title: "", channel: "", views: 0, published: "", duration_sec: 0, is_short: false });
    }
    return byId.get(vid);
  }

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
      const rec = ensureRec(vid);
      if (!rec.duration_sec && dur) rec.duration_sec = dur;
    }
  } catch (_) {}

  // Lockup view model (new YouTube layout)
  for (const lk of extractLockupCandidates(initialData)) {
    const rec = ensureRec(lk.id);
    if (lk.title) rec.title = lk.title;
    if (lk.channel) rec.channel = lk.channel;
    if (lk.views) rec.views = lk.views;
    if (lk.published) rec.published = lk.published;
  }
  // Thumbnail duration overlays are flattened in the JSON when lockups are used
  try {
    const raw = JSON.stringify(initialData || {});
    const reOv = /"contentId"\s*:\s*"([A-Za-z0-9_-]{11})"[\s\S]{0,2000}?"bottomOverlay"\s*:\s*\{\s*"text"\s*:\s*"(\d+):(\d{2})"/g;
    let m;
    while ((m = reOv.exec(raw)) !== null) {
      const vid = m[1];
      const dur = Number(m[2]) * 60 + Number(m[3]);
      const rec = ensureRec(vid);
      if (!rec.duration_sec) rec.duration_sec = dur;
    }
    // Fallback: standard videoRenderer IDs
    const reVr2 = /"videoRenderer"\s*:\s*\{[\s\S]*?"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/g;
    while ((m = reVr2.exec(raw)) !== null) {
      ensureRec(m[1]);
    }
  } catch (_) {}

  function addRec(vid, fields) {
    const rec = ensureRec(vid);
    for (const k of Object.keys(fields)) {
      if (fields[k] !== undefined && fields[k] !== null && fields[k] !== "" && fields[k] !== 0 && fields[k] !== false) rec[k] = fields[k];
      else if (rec[k] === undefined) rec[k] = fields[k] || "";
    }
    if (!rec.duration_sec && fields.duration_sec) rec.duration_sec = fields.duration_sec;
    if (fields.is_short) rec.is_short = true;
  }

  // Extract detailed fields by walking the object tree for videoRenderer / lockupViewModel / shortsLockupViewModel / reelItemRenderer
  function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 16) return;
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
          duration_sec: parseDurationText((vr.lengthText && vr.lengthText.simpleText) || textOfRuns(vr.lengthText)),
        });
      }
    }
    if (node.lockupViewModel && typeof node.lockupViewModel === "object") {
      for (const lk of extractLockupCandidates({ lockupViewModel: node.lockupViewModel })) {
        addRec(lk.id, { title: lk.title, channel: lk.channel, views: lk.views, published: lk.published });
      }
    }
    if (node.shortsLockupViewModel && typeof node.shortsLockupViewModel === "object") {
      for (const sh of extractShortsLockupCandidates({ shortsLockupViewModel: node.shortsLockupViewModel })) {
        addRec(sh.id, {
          title: sh.title,
          channel: sh.channel,
          views: sh.views,
          published: sh.published,
          duration_sec: sh.duration_sec,
          is_short: true,
        });
      }
    }
    if (node.reelItemRenderer && typeof node.reelItemRenderer === "object") {
      for (const rl of extractReelItemCandidates({ reelItemRenderer: node.reelItemRenderer })) {
        addRec(rl.id, {
          title: rl.title,
          channel: rl.channel,
          views: rl.views,
          published: rl.published,
          duration_sec: rl.duration_sec,
          is_short: true,
        });
      }
    }
    for (const k of Object.keys(node)) walk(node[k], depth + 1);
  }
  walk(initialData, 0);

  // Raw JSON fallback for shorts shelf item IDs (entityId: shorts-shelf-item-<id>) and reelItemRenderer
  try {
    const raw = JSON.stringify(initialData || {});
    const reEnt = /"entityId"\s*:\s*"shorts-shelf-item-([A-Za-z0-9_-]{11})"/g;
    let m;
    while ((m = reEnt.exec(raw)) !== null) {
      const rec = ensureRec(m[1]);
      rec.is_short = true;
    }
    const reSh = /"reelItemRenderer"\s*:\s*\{[\s\S]*?"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/g;
    while ((m = reSh.exec(raw)) !== null) {
      const rec = ensureRec(m[1]);
      rec.is_short = true;
    }
  } catch (_) {}

  // Blank entries always fail; duration_sec counts must be positive and <= 660.
  // Unknown duration (0) is allowed so Shorts with no explicit lengthText still pass
  // (Shorts are naturally <= 180s <= 660s). We never fabricate a fake 30s.
  const list = [];
  for (const rec of byId.values()) {
    if (!rec.id) continue;
    if (rec.title === undefined) rec.title = "";
    if (rec.channel === undefined) rec.channel = "";
    rec.views = Number(rec.views) || 0;
    rec.duration_sec = Number(rec.duration_sec) || 0;
    rec.is_short = Boolean(rec.is_short);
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
let biliBuvidCache = { cookie: "", expiresAt: 0 };
async function getBiliBuvidCookie() {
  if (biliBuvidCache.cookie && Date.now() < biliBuvidCache.expiresAt) return biliBuvidCache.cookie;
  try {
    const res = await fetch(`${BILI_API_BASE}/x/frontend/finger/spi`, {
      headers: { "User-Agent": UA, Referer: "https://www.bilibili.com/", Accept: "application/json, text/plain, */*" },
    });
    const data = await res.json();
    const b3 = data && data.data && data.data.b_3;
    const b4 = data && data.data && data.data.b_4;
    if (b3) {
      biliBuvidCache = {
        cookie: `buvid3=${b3}${b4 ? `; buvid4=${b4}` : ""}`,
        expiresAt: Date.now() + 6 * 60 * 60 * 1000,
      };
      return biliBuvidCache.cookie;
    }
  } catch (_) {}
  return "";
}

async function biliHeaders(request, referer) {
  const cookie = (request.headers.get("x-bili-cookie") || "").trim();
  const h = {
    "User-Agent": UA,
    Referer: referer || "https://www.bilibili.com/",
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };
  // A fake all-zero buvid3 triggers Bilibili -412 risk control; always
  // attach a real buvid3/buvid4 fingerprint unless the user cookie has one.
  if (/(?:^|;\s*)buvid3=/.test(cookie)) {
    h["Cookie"] = cookie;
  } else {
    const buvid = await getBiliBuvidCookie();
    const ticket = /(?:^|;\s*)bili_ticket=/.test(cookie) ? "" : await getBiliTicket();
    h["Cookie"] = [cookie, buvid, ticket ? `bili_ticket=${ticket}` : "", `b_nut=${Math.floor(Date.now() / 1000)}`].filter(Boolean).join("; ") || BILI_FALLBACK_COOKIE;
  }
  return h;
}

async function fetchBili(url, request, referer) {
  const res = await fetch(url, { headers: await biliHeaders(request, referer) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (_) { data = { code: -1, message: "上游返回非 JSON" }; }
  return { status: res.status, data };
}

function md5Hex(input){const K=[];for(let i=0;i<64;i++)K[i]=Math.floor(Math.abs(Math.sin(i+1))*4294967296);const S=[7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];const bytes=new TextEncoder().encode(input);const bitLen=bytes.length*8;const padded=new Uint8Array(Math.floor((bytes.length+9+63)/64)*64);padded.set(bytes);padded[bytes.length]=0x80;const dv=new DataView(padded.buffer);dv.setUint32(padded.length-8,bitLen>>>0,true);dv.setUint32(padded.length-4,Math.floor(bitLen/4294967296),true);let a0=0x67452301,b0=0xefcdab89,c0=0x98badcfe,d0=0x10325476;const rot=(x,c)=>(x<<c)|(x>>>(32-c));for(let off=0;off<padded.length;off+=64){const M=[];for(let i=0;i<16;i++)M[i]=dv.getUint32(off+i*4,true);let A=a0,B=b0,C=c0,D=d0;for(let i=0;i<64;i++){let F,g;if(i<16){F=(B&C)|(~B&D);g=i;}else if(i<32){F=(D&B)|(~D&C);g=(5*i+1)%16;}else if(i<48){F=B^C^D;g=(3*i+5)%16;}else{F=C^(B|~D);g=(7*i)%16;}F=(F+A+K[i]+M[g])|0;A=D;D=C;C=B;B=(B+rot(F,S[i]))|0;}a0=(a0+A)|0;b0=(b0+B)|0;c0=(c0+C)|0;d0=(d0+D)|0;}return[a0,b0,c0,d0].map(x=>{let s="";for(let i=0;i<4;i++)s+=((x>>(i*8))&255).toString(16).padStart(2,"0");return s;}).join("");}
let biliTicketCache = { ticket: "", expiresAt: 0 };
async function getBiliTicket() {
  if (biliTicketCache.ticket && Date.now() < biliTicketCache.expiresAt) return biliTicketCache.ticket;
  try {
    const ts = Math.floor(Date.now() / 1000);
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode("XgwSnGZ1p"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`ts${ts}`));
    const hexsign = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
    const res = await fetch(`${BILI_API_BASE}/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket?key_id=ec02&hexsign=${hexsign}&context[ts]=${ts}&csrf=`, {
      method: "POST",
      headers: { "User-Agent": UA, Referer: "https://www.bilibili.com/", Accept: "application/json, text/plain, */*" },
    });
    const data = await res.json();
    const ticket = data && data.data && data.data.ticket;
    if (ticket) {
      biliTicketCache = { ticket, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
      return ticket;
    }
  } catch (_) {}
  return "";
}

let biliWbiCache = { mixinKey: "", expiresAt: 0 };
async function getBiliWbiMixinKey(request) {
  if (biliWbiCache.mixinKey && Date.now() < biliWbiCache.expiresAt) return biliWbiCache.mixinKey;
  try {
    const { data } = await fetchBili(`${BILI_API_BASE}/x/web-interface/nav`, request, "https://www.bilibili.com/");
    const img = data && data.data && data.data.wbi_img;
    if (!img) return "";
    const imgKey = String(img.img_url || "").split("/").pop().split(".")[0];
    const subKey = String(img.sub_url || "").split("/").pop().split(".")[0];
    const table = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
    const raw = imgKey + subKey;
    const mixinKey = table.map((i) => raw[i]).join("").slice(0, 32);
    biliWbiCache = { mixinKey, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
    return mixinKey;
  } catch (_) { return ""; }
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
  let searchUrl = `${BILI_API_BASE}/x/web-interface/search/type?${qs.toString()}`;
  const mixinKey = await getBiliWbiMixinKey(request);
  if (mixinKey) {
    const params = { search_type: "video", keyword, order, page: String(page), page_size: String(pageSize), wts: String(Math.floor(Date.now() / 1000)) };
    const query = Object.keys(params).sort().map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join("&");
    searchUrl = `${BILI_API_BASE}/x/web-interface/wbi/search/type?${query}&w_rid=${md5Hex(query + mixinKey)}`;
  }
  const { data } = await fetchBili(searchUrl, request, "https://search.bilibili.com/");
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
    diag: { buvid_ok: Boolean(biliBuvidCache.cookie), ticket_ok: Boolean(biliTicketCache.ticket), wbi_ok: Boolean(biliWbiCache.mixinKey) },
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
export function youtubeSpForWindowDays(windowDays) {
  const d = Number(windowDays || 0);
  if (!isFinite(d) || d <= 0) return "";
  if (d <= 1) return "EgQIAhAB"; // Last 24 hours (Today)
  if (d <= 7) return "EgQIAxAB"; // This week
  if (d <= 30) return "EgQIBBAB"; // This month
  return "EgQIBRAB"; // This year
}

export function parsePublishedAgeHours(published, nowMs = Date.now()) {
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
  if ((m = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/))) {
    const dt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (isFinite(dt)) return Math.max(0, (nowMs - dt) / 3600000);
  }
  if ((m = raw.match(/^(\d{4})(\d{2})(\d{2})$/))) {
    const dt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (isFinite(dt)) return Math.max(0, (nowMs - dt) / 3600000);
  }
  return null;
}

export function filterCandidatesByWindow(candidates, windowDays, nowMs = Date.now()) {
  const d = Number(windowDays || 0);
  if (!isFinite(d) || d <= 0) return candidates || [];
  const maxHours = d * 24;
  return (candidates || []).filter((c) => {
    if (!c) return false;
    const ageH = parsePublishedAgeHours(c.published || c.upload_date || "", nowMs);
    if (ageH === null) return true;
    return ageH <= maxHours;
  });
}

export function normalizeRadarQuery(query, opts = {}) {
  const q = String(query || "").trim();
  const maxDur = Math.min(MAX_DURATION_SEC, Number(opts.max_duration_sec) || MAX_DURATION_SEC);
  const includeShorts = opts.include_shorts === undefined ? true : Boolean(opts.include_shorts);
  const limit = Math.max(1, Math.min(60, Number(opts.limit) || 30));
  const rawWin = Number(opts.window_days || 0);
  const windowDays = isFinite(rawWin) && rawWin > 0 ? Math.min(365, Math.round(rawWin)) : 0;
  return { q, maxDur, includeShorts, limit, windowDays };
}

export function buildCandidateRow(vid, c, opts = {}) {
  const dur = Math.max(0, Math.round(Number((c && c.duration_sec) || 0)));
  const isShort = Boolean(c && c.is_short) || opts.forceShort === true;
  const title = sanitizeText((c && c.title) || "");
  return {
    id: vid,
    url: `https://www.youtube.com/watch?v=${vid}`,
    title,
    channel: (c && c.channel) || "",
    published: sanitizeText((c && c.published) || ""),
    upload_date: String((c && c.upload_date) || ""),
    views: Number((c && c.views) || 0),
    duration_sec: dur,
    duration_str: fmtDuration(dur),
    is_short: isShort,
    // Shorts are naturally <= 180s <= 660s; unknown duration (0) on Shorts is allowed.
    // Known explicit durations still obey the hard <= 660s lock.
    within_11min: isShort ? (dur === 0 || dur <= MAX_DURATION_SEC) : (dur > 0 && dur <= MAX_DURATION_SEC),
    frame_urls: [1, 2, 3].map((i) => `https://i.ytimg.com/vi/${vid}/${i}.jpg`),
    bilibili_id_hits: [],
    bilibili_source_hits: [],
  };
}

// Fill in real metadata for Shorts found only via raw /shorts/<id> regex fallback:
// fetch /shorts/<id> page (fallback to /watch?v=<id>) and extract og:title, views, duration.
export async function enrichShortCandidate(sid, fetchImpl = fetch) {
  const headers = { "User-Agent": UA, "Accept-Language": "ja,en;q=0.9" };
  const tryFetchText = async (u) => {
    try {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const tId = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 8000) : null;
      const r = await fetchImpl(u, { headers, signal: ctrl ? ctrl.signal : undefined });
      const txt = await r.text();
      if (tId) clearTimeout(tId);
      return r.ok ? txt : "";
    } catch (_) { return ""; }
  };
  let html = await tryFetchText(`${YT_BASE}/shorts/${sid}`);
  let title = "";
  let views = 0;
  let dur = 0;
  let uploadDate = "";
  const parseMeta = (h) => {
    if (!h) return;
    if (!title) {
      const og = h.match(/<meta property="og:title" content="([^"]+)"/);
      if (og) title = sanitizeText(og[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
    }
    if (!views || !dur) {
      const pr = extractInitialPlayerResponse(h);
      const vd = pr && pr.videoDetails ? pr.videoDetails : {};
      if (!dur && vd.lengthSeconds) dur = Math.round(Number(vd.lengthSeconds) || 0);
      if (!views && vd.viewCount) views = Number(vd.viewCount) || 0;
      if (!title && vd.title) title = sanitizeText(vd.title);
    }
    if (!views) {
      const vc = h.match(/"viewCount"\s*:\s*\{[^}]*?"simpleText"\s*:\s*"([^"]+)"/);
      if (vc) views = parseViewCount(vc[1]);
    }
    if (!dur) {
      const dm = h.match(/"lengthSeconds"\s*:\s*"(\d+)"/);
      if (dm) dur = Number(dm[1]) || 0;
    }
    if (!uploadDate) {
      const ud = h.match(/"(?:uploadDate|publishDate)"\s*:\s*"(\d{4}-\d{2}-\d{2})/);
      if (ud) uploadDate = ud[1];
    }
  };
  parseMeta(html);
  if (!title || !views || !dur) {
    const html2 = await tryFetchText(`${YT_BASE}/watch?v=${sid}`);
    if (html2) { parseMeta(html2); if (!html) html = html2; }
  }
  if (!title) {
    const mr = html.match(/<title>([^<]*)<\/title>/);
    if (mr) title = sanitizeText(mr[1].replace(/\s*-\s*YouTube\s*$/i, "").trim());
  }
  return { id: sid, title, channel: "", views, duration_sec: dur, upload_date: uploadDate, is_short: true };
}

export async function buildYtRadar(query, opts = {}) {
  const { q, maxDur, includeShorts, limit, windowDays } = normalizeRadarQuery(query, opts);
  if (!q) return { ok: true, query: "", candidates: [], total: 0, max_duration_sec: MAX_DURATION_SEC, window_days: windowDays };
  const spCode = youtubeSpForWindowDays(windowDays);
  const searchUrl = `${YT_BASE}/results?search_query=${encodeURIComponent(q)}${spCode ? `&sp=${spCode}` : ""}&hl=ja&gl=JP`;
  const res = await fetch(searchUrl, {
    headers: { "User-Agent": UA, "Accept-Language": "ja,en;q=0.9" },
  });
  const html = await res.text();
  const initial = extractYtInitialData(html);
  let candidates = [];
  if (initial) {
    const list = extractCandidatesFromYtInitialData(initial);
    candidates = list.map((c) => buildCandidateRow(c.id, c));
  }
  // Shorts fallback: scan raw html for /shorts/<id> entries not already parsed from ytInitialData
  const bareShorts = [];
  if (includeShorts) {
    const seen = new Set(candidates.map((c) => c.id));
    const shortsRe = /\/shorts\/([A-Za-z0-9_-]{11})/g;
    let m;
    while ((m = shortsRe.exec(html)) !== null) {
      const sid = m[1];
      if (seen.has(sid)) continue;
      seen.add(sid);
      const row = buildCandidateRow(sid, { title: "", duration_sec: 0, views: 0 }, { forceShort: true });
      row.url = `https://www.youtube.com/shorts/${sid}`;
      candidates.push(row);
      if (!row.title) bareShorts.push(row);
    }
  }
  // Try to enrich the first 6 title-less fallback Shorts concurrently (failures are silently tolerated)
  if (bareShorts.length) {
    const batch = bareShorts.slice(0, 6);
    const enriched = await Promise.all(batch.map(async (row) => {
      try {
        const info = await enrichShortCandidate(row.id);
        if (info && info.title) row.title = info.title;
        if (info && info.views) row.views = info.views;
        if (info && info.duration_sec) {
          row.duration_sec = info.duration_sec;
          row.duration_str = fmtDuration(info.duration_sec);
        }
        if (info && info.upload_date && !row.upload_date) {
          row.upload_date = info.upload_date;
          if (!row.published) row.published = info.upload_date;
        }
        row.within_11min = row.duration_sec === 0 || row.duration_sec <= MAX_DURATION_SEC;
      } catch (_) {}
      return row;
    }));
    void enriched;
  }
  // Hard duration lock + publish time-window lock
  const durFiltered = filterCandidatesByDuration(candidates, maxDur);
  const filtered = filterCandidatesByWindow(durFiltered, windowDays);
  filtered.sort((a, b) => (Number(b.within_11min) - Number(a.within_11min)) || (b.views - a.views));
  return {
    ok: true,
    query: q,
    max_duration_sec: maxDur,
    window_days: windowDays,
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
  if (!vid && !/youtu\.be/i.test(raw)) {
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
  const shortDesc = String(vd.shortDescription || "");
  const sourceStreamIds = extractYtIds(shortDesc).filter((x) => x.toLowerCase() !== vid.toLowerCase()).slice(0, 6);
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
    description: shortDesc.slice(0, 600),
    source_stream_ids: sourceStreamIds,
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
        window_days: url.searchParams.get("window_days") || 0,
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
