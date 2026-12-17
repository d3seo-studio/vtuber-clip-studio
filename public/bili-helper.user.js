// ==UserScript==
// @name         VTuber Clip Studio · B站防撞车助手
// @namespace    https://vtuber-clip-studio.pages.dev
// @version      1.0.2
// @description  让 VTuber Clip Studio 网页版通过你自己的浏览器 IP 与 B 站登录态做防撞车查重。网页看不到你的 Cookie，本脚本只回传搜索结果，绝不回传 Cookie。
// @match        https://vtuber-clip-studio.pages.dev/*
// @match        http://127.0.0.1/*
// @match        http://localhost/*
// @grant        GM_xmlhttpRequest
// @connect      api.bilibili.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  var API = "https://api.bilibili.com";
  var ALLOWED = {
    nav: "/x/web-interface/nav",
    search: "/x/web-interface/wbi/search/type",
    search_plain: "/x/web-interface/search/type",
    view: "/x/web-interface/view",
  };

  function md5Hex(input) {
    var K = [];
    for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
    var S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    var bytes = new TextEncoder().encode(input);
    var bitLen = bytes.length * 8;
    var padded = new Uint8Array(Math.floor((bytes.length + 9 + 63) / 64) * 64);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    var dv = new DataView(padded.buffer);
    dv.setUint32(padded.length - 8, bitLen >>> 0, true);
    dv.setUint32(padded.length - 4, Math.floor(bitLen / 4294967296), true);
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    function rot(x, c) { return (x << c) | (x >>> (32 - c)); }
    for (var off = 0; off < padded.length; off += 64) {
      var M = [];
      for (var j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
      var A = a0, B = b0, C = c0, D = d0;
      for (var n = 0; n < 64; n++) {
        var F, g;
        if (n < 16) { F = (B & C) | (~B & D); g = n; }
        else if (n < 32) { F = (D & B) | (~D & C); g = (5 * n + 1) % 16; }
        else if (n < 48) { F = B ^ C ^ D; g = (3 * n + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * n) % 16; }
        F = (F + A + K[n] + M[g]) | 0;
        A = D; D = C; C = B;
        B = (B + rot(F, S[n])) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    return [a0, b0, c0, d0].map(function (x) {
      var s = "";
      for (var i = 0; i < 4; i++) s += ((x >> (i * 8)) & 255).toString(16).padStart(2, "0");
      return s;
    }).join("");
  }

  function gmGet(url, referer) {
    return new Promise(function (resolve, reject) {
      GM_xmlhttpRequest({
        method: "GET",
        url: url,
        headers: {
          Referer: referer || "https://www.bilibili.com/",
          Accept: "application/json, text/plain, */*",
        },
        anonymous: false, // 携带浏览器已有的 B 站登录 Cookie（网页看不到）
        timeout: 15000,
        onload: function (res) {
          try { resolve(JSON.parse(res.responseText)); }
          catch (e) { reject(new Error("B站返回非 JSON")); }
        },
        onerror: function () { reject(new Error("B站请求失败")); },
        ontimeout: function () { reject(new Error("B站请求超时")); },
      });
    });
  }

  var wbiCache = { mixinKey: "", expiresAt: 0 };
  function getMixinKey() {
    if (wbiCache.mixinKey && Date.now() < wbiCache.expiresAt) return Promise.resolve(wbiCache.mixinKey);
    return gmGet(API + ALLOWED.nav).then(function (data) {
      var img = data && data.data && data.data.wbi_img;
      if (!img) return "";
      var imgKey = String(img.img_url || "").split("/").pop().split(".")[0];
      var subKey = String(img.sub_url || "").split("/").pop().split(".")[0];
      var table = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
      var raw = imgKey + subKey;
      var mixinKey = table.map(function (i) { return raw[i]; }).join("").slice(0, 32);
      wbiCache = { mixinKey: mixinKey, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
      return mixinKey;
    }).catch(function () { return ""; });
  }

  function stripTags(s) { return String(s || "").replace(/<[^>]*>/g, ""); }

  function handleNav() {
    return gmGet(API + ALLOWED.nav).then(function (data) {
      var d = (data && data.data) || {};
      return {
        ok: true,
        code: data && data.code !== undefined ? data.code : -1,
        message: (data && data.message) || "",
        isLogin: Number(data && data.code) === 0 && Boolean(d.isLogin),
        uname: d.uname || "",
        mid: d.mid || 0,
        face: d.face || "",
        via: "helper",
      };
    });
  }

  function handleSearch(msg) {
    var keyword = String(msg.keyword || "").trim();
    if (!keyword) return Promise.resolve({ ok: false, code: -400, message: "缺少 keyword", count: 0, results: [] });
    var page = Math.max(1, Number(msg.page || 1));
    var pageSize = Math.max(1, Math.min(50, Number(msg.page_size || 10)));
    var order = String(msg.order || "totalrank");
    function buildUrl(mixinKey, withDm) {
      var params = { search_type: "video", keyword: keyword, order: order, page: String(page), page_size: String(pageSize) };
      if (withDm) {
        params.dm_img_list = "[]";
        params.dm_img_str = "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ";
        params.dm_cover_img_str = "QU5HTEUgKEludGVsLCBJbnRlbChSKSBVSEQgR3JhcGhpY3MgNjMwKQ";
        params.dm_img_inter = '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}';
      }
      if (mixinKey) {
        params.wts = String(Math.floor(Date.now() / 1000));
        var query = Object.keys(params).sort().map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); }).join("&");
        return API + ALLOWED.search + "?" + query + "&w_rid=" + md5Hex(query + mixinKey);
      }
      var q2 = Object.keys(params).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); }).join("&");
      return API + ALLOWED.search_plain + "?" + q2;
    }
    function attempt(urls) {
      if (!urls.length) return Promise.resolve({ code: -412, message: "request was banned" });
      return gmGet(urls[0], "https://search.bilibili.com/").then(function (data) {
        if (Number(data && data.code) === -412 && urls.length > 1) return attempt(urls.slice(1));
        return data;
      });
    }
    return getMixinKey().then(function (mixinKey) {
      return attempt([
        buildUrl(mixinKey, true),
        buildUrl("", true),
        buildUrl(mixinKey, false),
        buildUrl("", false),
      ]);
    }).then(function (data) {
      var result = [];
      if (Number(data && data.code) === 0) {
        ((data.data || {}).result || []).forEach(function (it) {
          var bvid = it.bvid || "";
          var pubTs = Number(it.pubdate || 0);
          result.push({
            bvid: bvid,
            url: bvid ? "https://www.bilibili.com/video/" + bvid + "/" : "",
            title: stripTags(it.title || ""),
            author: it.author || "",
            duration: it.duration || "",
            pubdate: pubTs ? new Date(pubTs * 1000).toISOString().slice(0, 10) : "",
            play: it.play || 0,
            mid: it.mid || 0,
            pic: it.pic ? (String(it.pic).indexOf("//") === 0 ? "https:" + it.pic : it.pic) : "",
          });
        });
      }
      return {
        ok: Number(data && data.code) === 0,
        code: data && data.code !== undefined ? data.code : -1,
        message: (data && data.message) || "",
        cookie_used: true,
        via: "helper",
        count: result.length,
        results: result,
      };
    });
  }

  function handleView(msg) {
    var bvid = String(msg.bvid || "").trim();
    if (!bvid) return Promise.resolve({ ok: false, code: -400, message: "缺少 bvid" });
    return gmGet(API + ALLOWED.view + "?bvid=" + encodeURIComponent(bvid)).then(function (data) {
      if (Number(data && data.code) === 0 && data.data) {
        var v = data.data;
        var text = (v.title || "") + " " + (v.desc || "");
        var ytIds = [];
        var re = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/g;
        var m;
        while ((m = re.exec(text)) !== null) ytIds.push(m[1]);
        return {
          ok: true, code: 0, bvid: v.bvid || bvid,
          title: stripTags(v.title || ""), desc: v.desc || "",
          author: (v.owner && v.owner.name) || "",
          duration_sec: Number(v.duration || 0),
          pubdate: v.pubdate || 0,
          youtube_ids: ytIds,
          view: v.stat ? v.stat.view : 0,
          via: "helper",
        };
      }
      return { ok: false, code: data && data.code !== undefined ? data.code : -1, message: (data && data.message) || "", via: "helper" };
    });
  }

  window.addEventListener("message", function (event) {
    if (event.origin && event.origin !== window.location.origin) return;
    var msg = event.data;
    if (!msg || msg.type !== "vcs-bili-request" || !msg.id) return;
    var reply = function (payload) {
      window.postMessage({ type: "vcs-bili-response", id: msg.id, payload: payload }, window.location.origin);
    };
    if (msg.action === "ping") { reply({ ok: true, helper: true, version: "1.0.2" }); return; }
    var work = msg.action === "nav" ? handleNav()
      : msg.action === "search" ? handleSearch(msg)
      : msg.action === "view" ? handleView(msg)
      : Promise.resolve({ ok: false, code: -404, message: "未知 action" });
    work.then(reply).catch(function (err) {
      reply({ ok: false, code: -1, message: String((err && err.message) || err), via: "helper" });
    });
  });

  window.postMessage({ type: "vcs-bili-helper-ready", version: "1.0.2" }, window.location.origin);
})();
