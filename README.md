# VTuber Clip Studio Pure-Web（纯网页 · 纯 AI 轻量版）

> 零本地重依赖 · 100% 纯原生 HTML/CSS/JS（无 Node/npm 构建）· 雷达与工作台双重硬锁 **≤ 11 分钟（660 秒）** · **绝不包含 B 站自动投稿**

## 功能一览

- **📡 切片雷达**：纯 fetch 解析 YouTube 搜索页 `ytInitialData`（含普通切片 + Shorts），服务端与前端双重过滤 `duration_sec > 660`；B 站 14 天熟肉池交叉查重 + 一键防撞车 + 可选 AI 语义查重。
- **✂️ 熟肉工作台**：
  - 拖入/选择本地视频（`loadedmetadata` 校验 `duration > 660` 直接拦截并弹窗提示）；
  - 隐藏 `<video>` + `<canvas>` 按 1~10 fps（默认 2 fps）跳帧采样，Canvas 像素差分去重合并时间段；
  - 自动生成编号拼图 `sheet_XX.jpg`（最多 25 行、保持宽高比），存入 IndexedDB；
  - ① 纯视觉 AI 识字（4 条 Prompt 铁律 + `heavy|round|serif` 3 档字体风格） / ② AI 听译（浏览器解码 16kHz 单声道 WAV，超 18MB 按时长切片） / ③ 只打轴手打；
  - ② AI 翻译 & Stage 3.5 全片润色与 5 件套（直译标题 + 3 个防标题党标题 + 时间轴 + Tag；失败保底不丢已译台词）；
  - ④ 视觉复核可疑行（IndexedDB 裁图拼 `fix_sheet` → 暂存 `recheckPending` → 显式点「✅ 应用复核结果到字幕轴」）；
  - 实时多轨叠字预览（92px 防重叠错开、`\an2\pos` 贴原字上方 / `\an8` 贴顶、3 档字体覆写）、单行拖拽/双击重置、撤销清空；
  - 导出 `.ass`（1:1 移植 `build_ass`）与 `.srt`。
- **🎭 管人图鉴 & 追踪**：内置 93 位 VSPO! / NIJISANJI / NIJISANJI EN 成员，头像从 `public/avatars/<id>.jpg` 本地直读，零外链破图。
- **📺 喜欢 & 避雷频道**、**🎚️ 筛选规则 & 译名表**、**✨ 自定义 AI 工具**。
- **🔌 AI 与 B 站配置**：
  - 全局默认 API + 6 个分环节槽位 + OpenAI 兼容 `/models` 拉取 + 代理/直连切换 + 自定义代理 Base URL；
  - **🅱️ B 站登录 Cookie 配置（防撞车查重专用）**：支持 `SESSDATA` 或完整 Cookie（密码框小眼睛切换），**仅存浏览器 `localStorage`**，不写仓库、不打印服务端日志；内置 3 步 F12 教程；「🧪 测试 B 站登录态」通过自定义请求头 `X-Bili-Cookie` 调 `/api/bili/nav`；未填时回退基础 `buvid3` Cookie。

## 目录结构

```
vtuber-clip-studio-web/
├─ public/                    # 100% 纯原生前端（零构建）
│  ├─ index.html
│  ├─ style.css
│  ├─ avatars/                # 92 个本地头像 jpg
│  └─ js/
│     ├─ catalog.js           # 93 位图鉴 + 16 套 ASS 配色 + 默认规则/词表/字体
│     ├─ storage.js           # localStorage + IndexedDB
│     ├─ proxy.js             # 同源 / 自定义 Worker 统一代理调用
│     ├─ scanner-canvas.js    # 浏览器抽帧、像素差分、拼图、mergeDuplicateEvents
│     ├─ ai-pipeline.js       # 视觉识字 / 听译 / 翻译 / 复核 / 语义查重
│     ├─ ass-builder.js       # buildAssContent / smartWrapZh / 92px 错开 / SRT
│     └─ app.js               # 全站交互
├─ worker/
│  ├─ proxy-core.js           # 共享 ESM 代理核心（安全约束内置）
│  └─ index.js                # 独立 Cloudflare Worker 入口
├─ functions/api/[[path]].js  # Cloudflare Pages Functions 入口
├─ wrangler.toml
├─ local_dev_server.py        # Python 3.13 标准库本地一键开发/验收服务器
└─ tests/verify_web_app.py    # 自动化验收测试
```

## 一、本地启动预览（无需 Node）

```powershell
cd vtuber-clip-studio-web
python local_dev_server.py
# 浏览器打开 http://127.0.0.1:8765/
# 可选：指定端口 PORT=8790 python local_dev_server.py
```

`local_dev_server.py` 会托管 `public/` 并 1:1 镜像全部 `/api/*` 代理接口（`/api/health`、`/api/proxy/ai`、`/api/bili/nav`、`/api/bili/search`、`/api/bili/view`、`/api/yt/radar`、`/api/yt/resolve`）。

## 二、运行验收测试

```powershell
python tests/verify_web_app.py
```

## 三、Cloudflare Pages 0 元部署教程

### 1. 用默认 `*.pages.dev` 二级域名（完全 0 元，无需买域名）

1. 注册并登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)；
2. 左侧 **Workers & Pages → Create → Pages → Connect to Git**，选择本仓库；
3. 构建配置：
   - **Framework preset**：`None`
   - **Build command**：留空（纯原生前端，无需构建）
   - **Build output directory**：`public`
4. 点 **Save and Deploy**，几十秒后即可通过 `https://<项目名>.pages.dev` 访问；
5. `functions/api/[[path]].js` 会自动变成同域 `/api/*` 接口，前端「🔌 AI 与 B 站配置 → 自定义代理 Base URL」**留空即可开箱即用**。

> **需要买域名吗？** 不需要。`*.pages.dev` 自带 HTTPS，足够个人使用；只有想用自己的品牌域名（如 `clip.example.com`）时才需要购买域名并在 Cloudflare 绑定自定义域（可绑定在其他注册商购买的域名，免费接入）。

### 2. 可选：单独部署 Cloudflare Worker（给前端放在其他静态托管时）

```powershell
npm i -g wrangler
wrangler deploy
```

部署完成后，打开前端「🔌 AI 与 B 站配置」，在 **自定义代理 Base URL** 填入 `https://<你的worker>.workers.dev`，前端即可跨源调用 Worker 上的 `/api/*`。

> 安全提示：`/api/proxy/ai` 默认只允许 `https://` 目标并阻止内网/云元数据 SSRF；仅当在 Worker/Pages 环境变量显式设置 `ALLOW_LOCAL_AI=1` 时才放行 `http://127.0.0.1` / `localhost`。API Key 与 B 站 Cookie 均不落盘、不打印日志。

## 四、硬约束说明

1. **11 分钟硬锁**：雷达配置 `max_duration_sec` 强制 `<= 660`，`/api/yt/radar` 服务端过滤 `duration_sec > 660`，前端列表二次过滤，工作台导入视频在 `loadedmetadata` 校验 `video.duration > 660` 直接拦截。
2. **纯网页 + 纯 AI**：彻底移除本地 PaddleOCR / ONNX DirectML 扫描、`显卡混合` / `纯本地免费识字`、GPU/NVENC 检测与压制、`压制前验 4 帧`、`yt-dlp` 下载、本地路径导入、打开本地文件夹、`dsh://cli` 本机桥接。
3. **绝不自动投稿**：只生成字幕文件与 B 站投稿素材 5 件套，上传投稿必须由用户手动完成。
