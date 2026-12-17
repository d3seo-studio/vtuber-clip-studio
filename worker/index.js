// 独立 Cloudflare Worker 入口：所有 /api/* 请求交给共享 ESM 代理核心
import { handleRequest } from "./proxy-core.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // 独立 Worker 模式下（绑定自定义域名或 workers.dev）只接管 /api/*，其余给静态说明
    if (url.pathname === "/" || url.pathname === "") {
      return new Response(JSON.stringify({
        ok: true,
        service: "vtuber-clip-studio-pure-web-worker",
        hint: "请在前端「🔌 AI 与 B 站配置 → 代理 Base URL」填入本 Worker 地址；前端页面请用 Cloudflare Pages 托管 public/",
        endpoints: ["/api/health", "/api/proxy/ai", "/api/bili/nav", "/api/bili/search", "/api/bili/view", "/api/yt/radar", "/api/yt/resolve"],
      }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    const allowLocal = env && env.ALLOW_LOCAL_AI === "1";
    return handleRequest(request, env || {}, { runtime: "cloudflare-worker", allow_local: allowLocal });
  },
};
