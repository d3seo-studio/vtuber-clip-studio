/* VTuber Clip Studio · 网络接口层
 * 负责调用 AI 接口、B 站查重助手、YouTube 雷达以及本地下载助手。
 */
(function (global) {
  "use strict";

  const MAX_DURATION_SEC = 660;

  const URL_SHORTCUTS = {
    deepseek: "https://api.deepseek.com/v1",
    siliconflow: "https://api.siliconflow.cn/v1",
    zhipu: "https://open.bigmodel.cn/api/paas/v4",
    glm: "https://open.bigmodel.cn/api/paas/v4",
    kimi: "https://api.moonshot.cn/v1",
    moonshot: "https://api.moonshot.cn/v1",
    minimax: "https://api.minimaxi.com/v1",
    bailian: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    aliyun: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    openrouter: "https://openrouter.ai/api/v1",
    groq: "https://api.groq.com/openai/v1",
    ollama: "http://127.0.0.1:11434/v1",
    lmstudio: "http://127.0.0.1:1234/v1",
  };

  function normalizeBaseUrl(raw) {
    let s = String(raw || "").trim();
    if (!s) return "";
    const low = s.toLowerCase();
    if (URL_SHORTCUTS[low]) return URL_SHORTCUTS[low];
    if (/^\d{4,5}$/.test(s)) return `http://127.0.0.1:${s}/v1`;
    if (!/^https?:\/\//i.test(s)) s = "https://" + s;
    return s.replace(/\/+$/, "");
  }

  function getProxyBase() {
    try {
      if (global.VCSStorage) return global.VCSStorage.getProxyBase();
      const v = global.localStorage ? global.localStorage.getItem("vcs_proxy_base") : "";
      return String(v || "").trim().replace(/\/+$/, "");
    } catch (_) {
      return "";
    }
  }

  function buildProxyUrl(path) {
    const base = getProxyBase();
    const p = String(path || "").startsWith("/") ? path : "/" + path;
    return base ? base + p : p;
  }

  function getBiliCookie() {
    try {
      if (global.VCSStorage) return global.VCSStorage.getBiliCookie();
      return String(global.localStorage ? global.localStorage.getItem("vcs_bili_cookie") || "" : "").trim();
    } catch (_) {
      return "";
    }
  }

  async function parseResponse(res) {
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch (_) {
      data = { raw: text };
    }
    if (!res.ok) {
      const msg = (data && (data.error || data.detail || data.message)) || `请求失败 (${res.status})`;
      const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data || {};
  }

  async function proxyFetch(path, opts) {
    const o = opts || {};
    const headers = Object.assign({}, o.headers || {});
    const init = { method: o.method || "GET", headers };
    if (o.json !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(o.json);
    } else if (o.body !== undefined) {
      init.body = o.body;
    }
    const timeoutMs = Number(o.timeout_ms || o.timeout || 0);
    if (timeoutMs > 0 && typeof AbortController !== "undefined") {
      const ctrl = new AbortController();
      init.signal = ctrl.signal;
      const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
      try {
        const res = await fetch(buildProxyUrl(path), init);
        return await parseResponse(res);
      } catch (e) {
        if (e && (e.name === "AbortError" || /abort/i.test(String(e.message || "")))) {
          throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒），接口长时间未响应`);
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    }
    const res = await fetch(buildProxyUrl(path), init);
    return parseResponse(res);
  }

  async function health() {
    return proxyFetch("/api/health");
  }

  function isLocalBase(baseUrl) {
    return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(String(baseUrl || ""));
  }

  async function aiChatRaw(opts) {
    const o = opts || {};
    const baseUrl = normalizeBaseUrl(o.base_url);
    const apiKey = String(o.api_key || "").trim();
    const model = String(o.model || "").trim();
    const messages = o.messages || [];
    const path = o.path || "/chat/completions";
    const payload = Object.assign({ model, messages, temperature: o.temperature === undefined ? 0.2 : o.temperature }, o.extra || {});

    if (!baseUrl) throw new Error("请先填写 AI 接口地址");
    if (!model) throw new Error("请先选择或填写模型名称");
    if (!apiKey && !isLocalBase(baseUrl)) throw new Error("请先在「🔌 AI 与 B 站配置」填写 API Key");

    const direct = String(o.proxy_mode || "proxy").toLowerCase() === "direct";
    if (direct) {
      const res = await fetch(baseUrl.replace(/\/+$/, "") + path, {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        body: JSON.stringify(payload),
      });
      const data = await parseResponse(res);
      if (o.returnFull) return data;
      const c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof c !== "string") throw new Error("AI 返回内容格式异常，请稍后重试或切换模型");
      return c;
    }

    const data = await proxyFetch("/api/proxy/ai", {
      method: "POST",
      json: { base_url: baseUrl, path, api_key: apiKey, method: o.method || "POST", payload: o.method === "GET" ? undefined : payload, query: o.query },
      timeout_ms: Number(o.timeout_ms || 120000),
    });
    if (o.returnFull) return data;
    const c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (typeof c !== "string") {
      if (data && typeof data.content === "string") return data.content;
      if (data && typeof data.raw === "string") return data.raw;
      throw new Error("AI 返回内容格式异常，请稍后重试或切换模型");
    }
    return c;
  }

  async function aiChat(opts) {
    return aiChatRaw(opts);
  }

  async function fetchModels(opts) {
    const o = opts || {};
    const baseUrl = normalizeBaseUrl(o.base_url);
    const apiKey = String(o.api_key || "").trim();
    if (!baseUrl) throw new Error("请先填写接口地址");
    const direct = String(o.proxy_mode || "proxy").toLowerCase() === "direct";
    let data;
    if (direct) {
      const res = await fetch(baseUrl + "/models", {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      });
      data = await parseResponse(res);
    } else {
      data = await proxyFetch("/api/proxy/ai", {
        method: "POST",
        json: { base_url: baseUrl, path: "/models", api_key: apiKey, method: "GET" },
      });
    }
    const rawList = Array.isArray(data) ? data : (data && (data.data || data.models)) || [];
    const models = Array.from(new Set(
      rawList.map((m) => (m && typeof m === "object" ? String(m.id || "") : String(m || ""))).filter(Boolean)
    )).sort();
    return { ok: true, count: models.length, models };
  }

  async function aiTranscribe(opts) {
    const o = opts || {};
    const baseUrl = normalizeBaseUrl(o.base_url);
    const apiKey = String(o.api_key || "").trim();
    const model = String(o.model || "").trim();
    const blob = o.blob;
    if (!baseUrl) throw new Error("请先填写听译接口地址");
    if (!model) throw new Error("请先填写听译模型名");
    if (!blob) throw new Error("缺少音频数据");
    const filename = o.filename || "audio.wav";
    const responseFormat = o.response_format || "verbose_json";
    const direct = String(o.proxy_mode || "proxy").toLowerCase() === "direct";

    if (direct) {
      const fd = new FormData();
      fd.append("file", blob, filename);
      fd.append("model", model);
      fd.append("response_format", responseFormat);
      if (o.prompt) fd.append("prompt", o.prompt);
      const res = await fetch(baseUrl + "/audio/transcriptions", {
        method: "POST",
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        body: fd,
      });
      return parseResponse(res);
    }

    const fd = new FormData();
    fd.append("base_url", baseUrl);
    fd.append("path", "/audio/transcriptions");
    fd.append("api_key", apiKey);
    fd.append("model", model);
    fd.append("response_format", responseFormat);
    if (o.prompt) fd.append("prompt", o.prompt);
    fd.append("file", blob, filename);
    const res = await fetch(buildProxyUrl("/api/proxy/ai"), { method: "POST", body: fd });
    return parseResponse(res);
  }

  function biliHeaders(cookie) {
    const c = String(cookie === undefined ? getBiliCookie() : cookie || "").trim();
    return c ? { "X-Bili-Cookie": c } : {};
  }

  let biliHelperPromise = null;
  function biliHelperRequest(action, fields, timeoutMs) {
    if (typeof window === "undefined" || !window.addEventListener || !window.postMessage) {
      return Promise.reject(new Error("当前环境不支持助手通信"));
    }
    return new Promise((resolve, reject) => {
      const id = `vcs-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMsg);
        reject(new Error("助手脚本响应超时"));
      }, timeoutMs || 15000);
      function onMsg(event) {
        if (event.origin && event.origin !== window.location.origin) return;
        const msg = event.data;
        if (!msg || msg.type !== "vcs-bili-response" || msg.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        resolve(msg.payload);
      }
      window.addEventListener("message", onMsg);
      window.postMessage(Object.assign({ type: "vcs-bili-request", id, action }, fields || {}), window.location.origin);
    });
  }
  let biliHelperReady = false;
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("message", (event) => {
      if (event.data && event.data.type === "vcs-bili-helper-ready") {
        biliHelperReady = true;
        biliHelperPromise = Promise.resolve(true);
      }
    });
  }
  function biliHelperAvailable() {
    if (biliHelperReady) return Promise.resolve(true);
    if (!biliHelperPromise) {
      biliHelperPromise = biliHelperRequest("ping", {}, 2500)
        .then((r) => {
          const ok = Boolean(r && r.helper);
          if (!ok) biliHelperPromise = null;
          return ok;
        })
        .catch(() => { biliHelperPromise = null; return false; });
    }
    return biliHelperPromise;
  }
  async function biliViaHelperOrServer(action, fields, serverFn) {
    if (await biliHelperAvailable()) {
      try {
        return await biliHelperRequest(action, fields, 20000);
      } catch (_) {
        biliHelperPromise = null;
      }
    }
    return serverFn();
  }

  async function biliNav(cookie) {
    return biliViaHelperOrServer("nav", {}, () =>
      proxyFetch("/api/bili/nav", { method: "GET", headers: biliHeaders(cookie) }));
  }

  async function biliSearch(keyword, opts) {
    const o = opts || {};
    const params = new URLSearchParams();
    params.set("keyword", String(keyword || ""));
    if (o.page) params.set("page", String(o.page));
    if (o.pageSize) params.set("page_size", String(o.pageSize));
    if (o.order) params.set("order", String(o.order));
    return biliViaHelperOrServer("search", {
      keyword: String(keyword || ""),
      page: o.page || 1,
      page_size: o.pageSize || 10,
      order: o.order || "totalrank",
    }, () => proxyFetch(`/api/bili/search?${params.toString()}`, {
      method: "GET",
      headers: biliHeaders(o.cookie),
    }));
  }

  async function biliView(bvid, opts) {
    const o = opts || {};
    const params = new URLSearchParams();
    params.set("bvid", String(bvid || ""));
    return biliViaHelperOrServer("view", { bvid: String(bvid || "") }, () =>
      proxyFetch(`/api/bili/view?${params.toString()}`, {
        method: "GET",
        headers: biliHeaders(o.cookie),
      }));
  }

  async function ytRadar(opts) {
    const o = opts || {};
    const params = new URLSearchParams();
    if (o.q || o.query) params.set("q", String(o.q || o.query));
    if (o.max_duration_sec) params.set("max_duration_sec", String(Math.min(MAX_DURATION_SEC, Number(o.max_duration_sec))));
    if (o.window_days) params.set("window_days", String(o.window_days));
    if (o.include_shorts !== undefined) params.set("include_shorts", o.include_shorts ? "1" : "0");
    if (o.limit) params.set("limit", String(o.limit));
    const data = await proxyFetch(`/api/yt/radar?${params.toString()}`, { method: "GET" });
    return sanitizeRadarPayload(data);
  }

  function sanitizeRadarPayload(data) {
    if (!data || typeof data !== "object") return data;
    if (Array.isArray(data.candidates)) data.candidates = filterDuration(data.candidates, MAX_DURATION_SEC);
    if (Array.isArray(data.gta_hot_candidates)) data.gta_hot_candidates = filterDuration(data.gta_hot_candidates, MAX_DURATION_SEC);
    if (!data.max_duration_sec || Number(data.max_duration_sec) > MAX_DURATION_SEC) data.max_duration_sec = MAX_DURATION_SEC;
    return data;
  }

  async function ytResolve(urlOrId) {
    const params = new URLSearchParams();
    params.set("url", String(urlOrId || ""));
    return proxyFetch(`/api/yt/resolve?${params.toString()}`, { method: "GET" });
  }

  function filterDuration(candidates, maxSec) {
    const limit = Math.min(MAX_DURATION_SEC, Number(maxSec) || MAX_DURATION_SEC);
    return (candidates || []).filter((c) => {
      if (!c || typeof c !== "object") return false;
      const d = Number(c.duration_sec);
      if (!isFinite(d)) return true;
      return d <= limit;
    });
  }

  // Local download helper bridge
  const DOWNLOAD_HELPER_BASE = "http://127.0.0.1:8766";
  async function downloadHelperPing(timeoutMs) {
    const init = { method: "GET", cache: "no-store" };
    let timer = null;
    if (typeof AbortController !== "undefined") {
      const ctrl = new AbortController();
      init.signal = ctrl.signal;
      timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, Number(timeoutMs || 2500));
    }
    try {
      const res = await fetch(`${DOWNLOAD_HELPER_BASE}/ping`, init);
      if (!res.ok) return { ok: false };
      return res.json();
    } catch (_) {
      return { ok: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async function downloadHelperGetConfig() {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/config`, { method: "GET" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || `读取目录配置失败 (${res.status})`);
    return data;
  }
  async function downloadHelperSetConfig(downloadDir) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ download_dir: String(downloadDir || "").trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || `保存目录设置失败 (${res.status})`);
    return data;
  }
  async function downloadViaHelper(url, title, downloadDir) {
    const body = { url: String(url || ""), title: String(title || "") };
    if (downloadDir && String(downloadDir).trim()) body.download_dir = String(downloadDir).trim();
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || `发起下载失败 (${res.status})`);
    return data;
  }
  async function compressUpload(file, kind) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/compress/upload?kind=${kind}&name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || "文件交给助手失败");
    return data.path;
  }

  async function compressStart(videoPath, assPath, outputDir) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/compress/start`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video: videoPath, ass: assPath, output_dir: outputDir || "" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || "压制启动失败");
    return data;
  }

  async function compressStatus(jobId) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/compress/status?id=${encodeURIComponent(jobId)}`, { cache: "no-store" });
    if (!res.ok) throw new Error("status " + res.status);
    return res.json();
  }

  async function openLocalFolder(path) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/reveal`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    return res.json().catch(() => ({}));
  }

  function compressDownloadUrl(jobId) {
    return `${DOWNLOAD_HELPER_BASE}/compress/download?id=${encodeURIComponent(jobId)}`;
  }

  async function downloadHelperStatus(jobId) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/status?id=${encodeURIComponent(jobId)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || `查询进度失败 (${res.status})`);
    return data;
  }
  async function downloadHelperFetchFile(jobId, fallbackName) {
    const res = await fetch(`${DOWNLOAD_HELPER_BASE}/file?id=${encodeURIComponent(jobId)}`, { method: "GET" });
    if (!res.ok) {
      let msg = `读取已下载视频失败 (${res.status})`;
      try {
        const j = await res.json();
        if (j && j.message) msg = j.message;
      } catch (_) {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const rawHeader = res.headers.get("X-File-Name") || "";
    let filename = fallbackName || "video.mp4";
    if (rawHeader) {
      try { filename = decodeURIComponent(rawHeader); } catch (_) { filename = rawHeader; }
    }
    const mime = blob.type || res.headers.get("Content-Type") || "video/mp4";
    let fileObj;
    if (typeof File !== "undefined") {
      fileObj = new File([blob], filename, { type: mime });
    } else {
      blob.name = filename;
      fileObj = blob;
    }
    return { file: fileObj, filename, size: fileObj.size || blob.size || 0, type: mime };
  }

  const Proxy = {
    MAX_DURATION_SEC,
    URL_SHORTCUTS,
    normalizeBaseUrl,
    getProxyBase,
    buildProxyUrl,
    getBiliCookie,
    proxyFetch,
    health,
    aiChatRaw,
    aiChat,
    fetchModels,
    aiTranscribe,
    biliNav,
    biliSearch,
    biliView,
    ytRadar,
    ytResolve,
    filterDuration,
    sanitizeRadarPayload,
    downloadHelperPing,
    downloadHelperGetConfig,
    downloadHelperSetConfig,
    downloadViaHelper,
    downloadHelperStatus,
    compressUpload,
    compressStart,
    compressStatus,
    compressDownloadUrl,
    openLocalFolder,
    downloadHelperFetchFile,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Proxy;
  global.VCSProxy = Proxy;
})(typeof window !== "undefined" ? window : globalThis);
