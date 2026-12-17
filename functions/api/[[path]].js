// Cloudflare Pages Functions 入口：/api/* -> 共享 ESM 代理核心
import { handleRequest } from "../../worker/proxy-core.js";

export async function onRequest(context) {
  const { request, env, waitUntil } = context;
  const allowLocal = env && env.ALLOW_LOCAL_AI === "1";
  return handleRequest(request, env || {}, { runtime: "cloudflare-pages", allow_local: allowLocal, waitUntil });
}
