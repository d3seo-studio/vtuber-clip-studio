/* VTuber Clip Studio Pure-Web · 本地存储层
 * - localStorage：配置、AI API 槽位、B 站登录 Cookie（仅本机浏览器）、Proxy Base URL、主题
 * - IndexedDB：项目元数据、字幕轴、裁剪缩略图、待应用复核 recheckPending、本地视频缓存/引用
 * 纯原生 JS，无任何构建依赖。
 */
(function (global) {
  "use strict";

  const LS_KEYS = {
    config: "vcs_config",
    biliCookie: "vcs_bili_cookie",
    proxyBase: "vcs_proxy_base",
    theme: "vcs_theme",
    mode: "vcs_mode",
    hideNotice: "vcs_hide_notice_v1",
    lastPage: "vcs_last_page",
    lastProject: "vcs_last_project",
  };

  const DB_NAME = "vcs_pure_web";
  const DB_VERSION = 1;
  const STORES = ["projects", "subs", "crops", "sheets", "recheck", "videos"];

  // ---------------------------------------------------------------------------
  // Safe localStorage helpers
  // ---------------------------------------------------------------------------
  // Non-browser fallback (tests / restricted contexts): in-memory map
  const __memLS = new Map();

  function hasLS() {
    try {
      return typeof localStorage !== "undefined" && localStorage !== null;
    } catch (_) {
      return false;
    }
  }

  function lsGet(key, fallback) {
    try {
      if (!hasLS()) return __memLS.has(key) ? __memLS.get(key) : fallback;
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch (_) {
      return fallback;
    }
  }

  function lsSet(key, value) {
    try {
      if (!hasLS()) { __memLS.set(key, String(value)); return true; }
      localStorage.setItem(key, String(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function lsRemove(key) {
    try {
      if (!hasLS()) { __memLS.delete(key); return; }
      localStorage.removeItem(key);
    } catch (_) {}
  }

  function lsGetJSON(key, fallback) {
    const raw = lsGet(key, null);
    if (raw === null) return fallback;
    try {
      const v = JSON.parse(raw);
      return v === null || v === undefined ? fallback : v;
    } catch (_) {
      return fallback;
    }
  }

  function lsSetJSON(key, value) {
    try {
      return lsSet(key, JSON.stringify(value));
    } catch (_) {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Config (merged with defaults, hard-locking max_duration_sec <= 660)
  // ---------------------------------------------------------------------------
  function deepMerge(base, override) {
    if (Array.isArray(base)) {
      return Array.isArray(override) ? JSON.parse(JSON.stringify(override)) : JSON.parse(JSON.stringify(base));
    }
    if (base && typeof base === "object") {
      const out = JSON.parse(JSON.stringify(base));
      if (override && typeof override === "object") {
        for (const k of Object.keys(override)) {
          const v = override[k];
          if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
            out[k] = deepMerge(out[k], v);
          } else {
            out[k] = v;
          }
        }
      }
      return out;
    }
    return override === undefined ? base : override;
  }

  function clampMaxDuration(v) {
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return 660;
    return Math.min(660, Math.max(15, Math.round(n)));
  }

  function defaultConfig() {
    const C = global.VCSCatalog || {};
    const def = C.DEFAULT_CONFIG ? JSON.parse(JSON.stringify(C.DEFAULT_CONFIG)) : {};
    if (def.radar) def.radar.max_duration_sec = 660;
    return def;
  }

  function normalizeConfig(cfg) {
    const base = defaultConfig();
    const merged = deepMerge(base, cfg || {});
    merged.radar = merged.radar || {};
    merged.radar.max_duration_sec = clampMaxDuration(merged.radar.max_duration_sec);
    merged.scan = merged.scan || {};
    const fps = Number(merged.scan.scan_fps || 2);
    merged.scan.scan_fps = Math.max(1, Math.min(10, Math.round(fps)));
    merged.subtitles = merged.subtitles || {};
    merged.llm = merged.llm || {};
    merged.llm.default = merged.llm.default || { base_url: "", api_key: "", model: "", proxy_mode: "proxy" };
    // One-time safe migration (v2): old caches hardcoded vision_ocr="deepseek-v4.1-flash"
    // and audio_asr="whisper-1" on sub-slots with empty base_url/api_key, which silently
    // overrode the user's global default model via resolveSlot(). Clear those once so
    // sub-slots truly follow the global default. Manual per-slot models are preserved.
    if (!merged._slot_def_migrated_v2) {
      const LEGACY_DEFAULTS = ["deepseek-v4.1-flash", "whisper-1"];
      for (const key of ["radar_dedup", "vision_ocr", "audio_asr", "translate", "long_audit", "custom_ai"]) {
        const slot = merged.llm[key];
        if (!slot || typeof slot !== "object") continue;
        const baseUrl = String(slot.base_url || "").trim();
        const apiKey = String(slot.api_key || "").trim();
        const model = String(slot.model || "").trim();
        if (!baseUrl && !apiKey && LEGACY_DEFAULTS.includes(model)) {
          slot.model = "";
        }
      }
      merged._slot_def_migrated_v2 = true;
    }
    return merged;
  }

  function loadConfig() {
    return normalizeConfig(lsGetJSON(LS_KEYS.config, {}));
  }

  function saveConfig(cfg) {
    const norm = normalizeConfig(cfg);
    lsSetJSON(LS_KEYS.config, norm);
    return norm;
  }

  function resolveSlot(cfg, slot) {
    const llm = (cfg && cfg.llm) || {};
    const d = llm.default || {};
    const s = llm[slot] || {};
    return {
      base_url: String(s.base_url || d.base_url || "").trim(),
      api_key: String(s.api_key || d.api_key || "").trim(),
      model: String(s.model || d.model || "").trim(),
      proxy_mode: String(s.proxy_mode || d.proxy_mode || "proxy"),
    };
  }

  function isLLMReady(slot) {
    if (!slot || !slot.base_url || !slot.model) return false;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(slot.base_url)) return true;
    return Boolean(slot.api_key);
  }

  // ---------------------------------------------------------------------------
  // Bilibili cookie (localStorage only, never written to disk/server logs)
  // ---------------------------------------------------------------------------
  function getBiliCookie() {
    return String(lsGet(LS_KEYS.biliCookie, "") || "").trim();
  }

  function setBiliCookie(raw) {
    const v = String(raw || "").trim();
    if (!v) lsRemove(LS_KEYS.biliCookie);
    else lsSet(LS_KEYS.biliCookie, v);
    return v;
  }

  function normalizeBiliCookieInput(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    // Allow users to paste either a bare SESSDATA value or a full cookie header.
    if (s.includes("=")) return s.replace(/^cookie:\s*/i, "").trim();
    return `SESSDATA=${s}`;
  }

  // ---------------------------------------------------------------------------
  // Proxy base URL (empty string = same origin)
  // ---------------------------------------------------------------------------
  function getProxyBase() {
    return String(lsGet(LS_KEYS.proxyBase, "") || "").trim().replace(/\/+$/, "");
  }

  function setProxyBase(url) {
    const v = String(url || "").trim().replace(/\/+$/, "");
    if (!v) lsRemove(LS_KEYS.proxyBase);
    else lsSet(LS_KEYS.proxyBase, v);
    return v;
  }

  // ---------------------------------------------------------------------------
  // IndexedDB wrapper with in-memory fallback (for tests / private mode)
  // ---------------------------------------------------------------------------
  const memStores = {};
  STORES.forEach((s) => { memStores[s] = new Map(); });
  let _dbPromise = null;

  function hasIDB() {
    try {
      return typeof indexedDB !== "undefined" && indexedDB !== null;
    } catch (_) {
      return false;
    }
  }

  function openDB() {
    if (!hasIDB()) return Promise.resolve(null);
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (_) {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) {
            const kp = name === "subs" || name === "recheck" || name === "videos" || name === "projects" ? "project_id" : "key";
            db.createObjectStore(name, { keyPath: kp });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    return _dbPromise;
  }

  async function idbPut(store, value) {
    const db = await openDB();
    if (!db) {
      const kp = (store === "subs" || store === "recheck" || store === "videos" || store === "projects") ? "project_id" : "key";
      memStores[store].set(value[kp], value);
      return value;
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).put(value);
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error || new Error("IndexedDB put failed"));
      } catch (e) {
        reject(e);
      }
    });
  }

  async function idbGet(store, key) {
    const db = await openDB();
    if (!db) return memStores[store].get(key) || null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, "readonly");
        const req = tx.objectStore(store).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function idbGetAll(store) {
    const db = await openDB();
    if (!db) return Array.from(memStores[store].values());
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, "readonly");
        const req = tx.objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      } catch (_) {
        resolve([]);
      }
    });
  }

  async function idbDelete(store, key) {
    const db = await openDB();
    if (!db) {
      memStores[store].delete(key);
      return;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  async function idbClear(store) {
    const db = await openDB();
    if (!db) {
      memStores[store].clear();
      return;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  async function idbDeleteWhere(store, predicate) {
    const all = await idbGetAll(store);
    for (const item of all) {
      const kp = (store === "subs" || store === "recheck" || store === "videos" || store === "projects") ? "project_id" : "key";
      if (predicate(item)) await idbDelete(store, item[kp]);
    }
  }

  // Higher-level project helpers -------------------------------------------------
  async function listProjects() {
    const all = await idbGetAll("projects");
    return all.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
  }

  async function saveProjectMeta(meta) {
    const row = Object.assign({ updated_at: new Date().toISOString() }, meta);
    await idbPut("projects", row);
    lsSet(LS_KEYS.lastProject, row.project_id);
    return row;
  }

  async function getProjectMeta(pid) {
    return idbGet("projects", pid);
  }

  async function deleteProject(pid) {
    await idbDelete("projects", pid);
    await idbDelete("subs", pid);
    await idbDelete("recheck", pid);
    await idbDelete("videos", pid);
    await idbDeleteWhere("crops", (x) => x.project_id === pid);
    await idbDeleteWhere("sheets", (x) => x.project_id === pid);
  }

  async function saveSubs(pid, subs) {
    return idbPut("subs", { project_id: pid, subs: subs || [], updated_at: new Date().toISOString() });
  }

  async function loadSubs(pid) {
    const row = await idbGet("subs", pid);
    return row && Array.isArray(row.subs) ? row.subs : [];
  }

  async function saveRecheckPending(pid, pending) {
    if (pending === null || pending === undefined) {
      await idbDelete("recheck", pid);
      return null;
    }
    return idbPut("recheck", { project_id: pid, pending });
  }

  async function loadRecheckPending(pid) {
    const row = await idbGet("recheck", pid);
    return row ? row.pending : null;
  }

  async function saveCrop(pid, eid, dataUrl) {
    return idbPut("crops", { key: `${pid}:${eid}`, project_id: pid, eid: Number(eid), dataUrl });
  }

  async function loadCrop(pid, eid) {
    const row = await idbGet("crops", `${pid}:${eid}`);
    return row ? row.dataUrl : "";
  }

  async function clearCrops(pid) {
    await idbDeleteWhere("crops", (x) => x.project_id === pid);
  }

  async function saveSheet(pid, name, dataUrl) {
    return idbPut("sheets", { key: `${pid}:${name}`, project_id: pid, name, dataUrl });
  }

  async function listSheets(pid) {
    const all = await idbGetAll("sheets");
    return all.filter((x) => x.project_id === pid).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async function clearSheets(pid) {
    await idbDeleteWhere("sheets", (x) => x.project_id === pid);
  }

  async function saveVideoRef(pid, blob, name) {
    return idbPut("videos", {
      project_id: pid,
      blob: blob || null,
      name: name || "",
      size: blob ? blob.size : 0,
      saved_at: new Date().toISOString(),
    });
  }

  async function loadVideoBlob(pid) {
    const row = await idbGet("videos", pid);
    return row ? row.blob : null;
  }

  async function deleteVideoBlob(pid) {
    await idbDelete("videos", pid);
  }

  const Storage = {
    LS_KEYS,
    STORES,
    lsGet, lsSet, lsRemove, lsGetJSON, lsSetJSON,
    deepMerge, clampMaxDuration,
    defaultConfig, normalizeConfig, loadConfig, saveConfig,
    resolveSlot, isLLMReady,
    getBiliCookie, setBiliCookie, normalizeBiliCookieInput,
    getProxyBase, setProxyBase,
    openDB, idbPut, idbGet, idbGetAll, idbDelete, idbClear,
    listProjects, saveProjectMeta, getProjectMeta, deleteProject,
    saveSubs, loadSubs, saveRecheckPending, loadRecheckPending,
    saveCrop, loadCrop, clearCrops, saveSheet, listSheets, clearSheets,
    saveVideoRef, loadVideoBlob, deleteVideoBlob,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Storage;
  global.VCSStorage = Storage;
})(typeof window !== "undefined" ? window : globalThis);
