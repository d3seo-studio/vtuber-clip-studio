# VTuber Clip Studio 开发文档

> 用途：每次推送更新时，在「更新记录」顶部追加一条，记清改了什么、为什么改、怎么验证。
> 规矩：只记录，不凭本文档擅自改代码。代码修改以用户当次要求 / Gemini 给的 patch 为准。

## 项目结构（网页版仓库）

- `public/index.html` / `public/style.css`：页面结构与样式。脚本/样式带缓存版本号 `?v=...`，每次改 JS/CSS 推送时递增。
- `public/js/app.js`：主界面逻辑（雷达、工作台、微调栏、压制弹窗、字体 UI、下载导入跳转）。
- `public/js/scanner-canvas.js`：抽帧扫描、文字 mask、横带 bbox、切段、合并去重、时间轴边界细化、拼图。
- `public/js/ai-pipeline.js`：视觉 OCR 提示词/解析、翻译润色、漏读重试、首尾空行清理。
- `public/js/ass-builder.js`：ASS 生成、色板（白字彩边）、颜色聚类统一、贴合原字幕上方、字号/描边缩放。
- `public/js/catalog.js`：管人图鉴、译名/外号隐藏词表。
- `public/js/proxy.js`：接口代理、B 站油猴桥、本地下载压制助手通信。
- `public/js/storage.js`：浏览器本地保存（配置、项目）。
- `public/bili-helper.user.js`：油猴 B 站防撞车助手（免填 SESSDATA，网页看不到 Cookie）。
- `public/download-helper.py`：下载压制助手（打包为 exe，127.0.0.1:8766，下载 + 压制）。
- `functions/` + `worker/`：Cloudflare Pages 同域 `/api/*` 与独立 Worker。
- `tests/verify_web_app.py`：验收脚本。VM 基线 261/272，11 项为已知环境问题（本地部署手册不在干净仓库、ren 头像缺失），不算回归。

## 发布方式

- 网页版：推送 `main` 后 Cloudflare Pages 自动部署（输出目录 `public`），约 1–2 分钟；用首页缓存版本号确认新版上线。
- 本地完整版：GitHub Release 附件 zip，版本号用 0.x 系列，用户首肯可用才叫 1.0。
- 公开推送前去掉本地电脑路径；不上传私人部署手册。

## 更新记录

### v0.2.0 本地版懒人安装包（2026-12-19）
- 本地版修改为懒人安装包：新增 开始.bat、1_install.bat、2_start.bat、launcher.pyw、build_portable_zip.bat，删除旧 一键安装依赖.bat 与 启动_ClipStudio.pyw。Release 附件 VTuberClipStudio_Portable_Windows.zip 为真免安装整合包：内含 runtime/python（便携 Python 3.11.9 + 全部依赖，含 onnxruntime-directml）与 runtime/ffmpeg（ffmpeg/ffprobe），解压双击 开始.bat 即用、无需联网装依赖；包内不含 config.json、radar_latest.json、日志与 data/projects 等个人数据。
- 网页版未改动。来源：用户提供的本地版 patch。

### v0.1.9 查重机制修复（2026-12-18，缓存 20261218g）
- 双包修复 B 站防撞车查重机制：引入更多对比数据（源流/来源信息参与比对），更不容易漏撞车。
- 网页版：local_dev_server.py、public/js/ai-pipeline.js、public/js/app.js、worker/proxy-core.js。
- 本地版：engine/llm.py、engine/radar.py、static/app.js。版本号升 v0.1.9。
- 来源：用户提供的 Gemini 双包 patch。

### 本地版雷达时间筛选+管理话题路由修复（2026-12-18，不改版本号 v0.1.8）
- engine/radar.py、static/app.js 同步网页版同款修复。来源：Gemini patch。

### 网页版雷达时间筛选+管理话题路由修复（2026-12-18，缓存 20261218f，不改版本号）
- 修复切片雷达时间筛选功能与管理话题路由（public/js/app.js、worker/proxy-core.js、local_dev_server.py）。来源：Gemini patch。

### v0.1.8 双包更新（2026-12-18，缓存 20261218e）

# VTuber Clip Studio 更新日志（v0.1.8 完整合集）

基线版本：复核控件隐藏更新之后（本地 GPU 版 `45cadc3` → `ce8a08a`；纯网页版 `4a9c857` → `2620abc`）

---

## 一、本地 GPU 版（`local_gpu_v0.1.8_full.patch.txt`）

### 1. 版本号与混合模式自动查错升级（v0.1.8）
- **版本号升级**：`APP_VERSION` 升级至 `0.1.8`（`app.py`）。
- **无语义 OCR 噪声自动标红 + 一键删除**（`engine/llm.py`、`app.py`、`static/index.html`、`static/style.css`、`static/app.js`）：
  - 新增本地规则 `_is_pure_ocr_noise()` 与模型端 `[NOISE:...]` 解析，Stage 3.5 自动区分互斥的 `noise_ids`（纯界面杂字/乱码/无语义噪声，红色 `.noise-row` / `.noise-badge`，最多 40 条）与 `warnings`（含噪声但仍有语义、建议视觉复核，黄色，最多 15 条）。
  - 工作台与总览卡片新增「一键删除红色噪声」按钮（`#btnDeleteNoiseSubs`、`#btnWbDeleteNoise`），支持撤销（复用 `deleteSubsByIds`）；`/api/projects` 新增 `noise_count` 统计。
  - 修复 `isHybrid` 判定包含 `local_ocr`，编辑 `.ja-input` 或应用视觉复核后自动清除对应行的 `noise` 与 `warning` 标记。

### 2. 60fps / 奇数 ROI 错位与 AV1 边界精修修复（`engine/scanner.py`）
- 修复 FFmpeg 裁剪偶数对齐（`_scale_roi_box`）与 `format=bgr24,crop=...` 像素对齐问题，解决 `full_frame` / `wide_bottom` 高帧率下偶发 0 条或画面错位。
- 修复 `_refine_event_boundaries` 在 AV1 解码失败时误收缩时间戳的问题。

### 3. 跨帧率稳定分段 + 粗扫环状缓存边界精修（Coarse-to-Fine）
- **锁定锚点防串段**：移除容易在 15/30/60fps 下把相邻字幕串成一条的 `prev_mask` 链式比较；改为仅在字幕出现前 `0.10s` 渐入期更新锁定锚点，统一 `eff_iou_thr`（默认 `0.38`）、`flicker_tol = 0.15s` 与物理时长门槛 `min_sub_dur`。
- **单遍零 Seek 粗扫 + 环状缓存二分精修**：高精度模式下流式解码期间保持 `5fps` 稳定分段，仅在字幕出现 / 消失 / 切换边界对短期环状缓存（`~0.45s` ROI 帧）做二分精修（`±0.03s`），严格在粗扫阶段做 `min_sub_dur` 过滤（防止 1 帧闪动在精修后复活），并带相邻事件中点防重叠保护。
- **扫描精度 UI 精简为 2 档**（`static/index.html`、`static/app.js`）：
  - **默认档（5fps 标准快扫）**
  - **高精度档（5fps 稳定分段 + 逐帧边界精修）**
  - 自动兼容旧配置保存的任意 `scan_fps`（`> 5.5` 自动归入高精度档，`<= 5.5` 归入默认档）。

---

## 二、纯网页版（`pure_web_v0.1.8_full.patch.txt`）

### 1. 浏览器端锁定锚点分段 + 5fps 粗扫边界精修（`public/js/scanner-canvas.js`）
- 与本地 GPU 版完全对齐锁定锚点分段逻辑（移除 `prevMask` 链式吞并，`effIouThr = clamp(iouThr - 0.32, 0.28, 0.58)`，`anchorLockSec = 0.10`，`flickerTol = 0.15`，统一 `keepFloor = minSubDur`）。
- **两档条数 1:1 锁定**：默认档（`5fps` 极速扫描，不做额外 seek 精修）与高精度档（`5fps` 稳定分段 + 仅在字幕起止边界做 4 步二分精修，误差 `±0.02s`）切出的字幕条数完全一致，彻底消除高低档条数跳动。

### 2. 扫描精度 UI 精简为 2 档（`public/index.html`、`public/js/app.js`）
- 顶部快捷下拉框 `#wbScanFps` 与高级抽帧设置面板统一精简为 **默认档（5fps 快速）** 与 **高精度档（5fps 分段 + 边界精修）** 2 档，旧配置自动兼容映射。

---

## 三、上传 Shorts 视频（28.13s, 30fps AV1）端到端实测数据

### 本地 GPU 版
| 扫描区预设 | 默认档 (5fps) | 高精度档 (5fps分段+逐帧精修) | 重叠数 |
| :--- | :--- | :--- | :--- |
| `shorts_center` | 22 条（1.71s） | 23 条（2.76s，边界 ±0.03s） | 0 |
| `full_frame` | 30 条（2.39s） | 29 条（5.32s，边界 ±0.03s） | 0 |
| `wide_bottom` | 27 条（1.72s） | 24 条（2.63s，边界 ±0.03s） | 0 |

### 纯网页版
| 扫描区预设 | 默认档 (5fps 快速) | 高精度档 (5fps分段+4步精修) | 重叠数 |
| :--- | :--- | :--- | :--- |
| `shorts_center` | 25 条（140 seeks · 2.97s） | 25 条（296 seeks · 4.39s，边界 ±0.02s） | 0 |
| `full_frame` | 32 条（140 seeks · 3.60s） | 32 条（352 seeks · 8.49s，边界 ±0.02s） | 0 |
| `wide_bottom` | 23 条（140 seeks · 1.34s） | 23 条（284 seeks · 2.57s，边界 ±0.02s） | 0 |

---

## 四、应用补丁命令

在对应仓库根目录执行（已通过 `git apply --check` 基线验证）：

```bash
# 本地 GPU 版
git apply --check local_gpu_v0.1.8_full.patch.txt && git apply local_gpu_v0.1.8_full.patch.txt

# 纯网页版
git apply --check pure_web_v0.1.8_full.patch.txt && git apply pure_web_v0.1.8_full.patch.txt
```


### 网页版隐藏复核控件（2026-12-18，缓存 20261218d）
- 纯网页版隐藏视觉复核/仅看警告控件；编辑日语自动清除该行警告。来源：Gemini diff。

### 本地版 patch（2026-12-18）
- APP_VERSION 改为 0.1.7；默认模型 deepseek-v4.1-flash，听译默认模型清空；模型提示顺序调整。
- scanner 高帧率防闪烁切段：真实帧步长、flicker 容忍、IoU 阈值放宽、ffmpeg fps round=down。
- 纯 AI 模式无标黄时隐藏视觉复核按钮/筛选；日语编辑清警告；追踪名单/设置自动保存。来源：用户贴来的 Gemini diff。

### 网页版删字幕行（2026-12-18，缓存 20261218c）
- 每行左侧 × 删单行、工具栏「删选中」批量删勾选行；删除自动缓存，「撤回删除」可恢复。来源：用户贴来的 Gemini diff。

### 本地完整版 v0.1.7 更新说明（Gemini 日志，2026-12-18）
新增与优化：
- 字幕边界时间细化（engine/scanner.py）：粗扫切段后 OpenCV 3 步二分探帧 `_refine_event_boundaries()`，起止时间从 0.5s 网格细化至约 0.08s，耗时上限、防重叠/倒置、资源兜底释放。
- 同句字幕智能合并（engine/scanner.py）：增强 `_norm_merge_text()`，新增 `_text_dice_sim()`；`_dedup_adjacent_events()` 与 `merge_duplicate_events()` 支持 0.85s 内精确合并及 gapLimit 内包含 + Dice >= 0.72 模糊合并。
- 工作台实时字号滑块与基准字号（static/index.html、static/app.js、engine/renderer.py）：新增基准字号（#wbFontSize，16–200），字号缩放改为 30%~500% 滑块，预览/ASS/压制同步。
- 本机字体工作台一键切换（static/index.html、static/app.js）：/api/system/fonts 注入 #wbFontSelect、#wbFontName 与规则页 #cfgFontPreset「本机已安装字体」分组，点选即更新预览并自动保存。
Bug 修复：
- 竖屏压制字号缩成 1/3 与预览错位（engine/renderer.py、static/app.js）：ASS 字号/描边/custom_size 按画布高度缩放；预览与拖拽接入 getVideoRenderRect() 扣黑边。
- 自定义输出目录后播放成品 404（app.py）：新增 `_resolve_output_video()`，列表/详情/成品流优先查 hardcore.output_dir/{pid}_zh.mp4。
改动文件：app.py、engine/renderer.py、engine/scanner.py、static/index.html、static/app.js。

### 2026-12-18 凌晨（缓存 20261218b）
- 字号缩放改为滑杆（30%–500%）并显示百分比；缩放上限 3.0 → 5.0。
- 预览字号/描边改按渲染高度比例（scale）计算；ASS 字号/描边改按高度（playResY/1080）缩放，竖屏 100% 不再过小；自定义字号也乘缩放。
- 来源：用户贴来的 Gemini diff，Muse 应用部署。

### 2026-12-18 00:30（缓存 20261218a，提交 39e9dbb）
- 工作台字体改为下拉选择：读取本地字体后填入下拉、点选即生效，仍可手动输入；配置页字体下拉增加「已读取的本机/常用字体」分组。
- 字号缩放改为可填百分比（30%–300%），解析兼容百分比与倍率两种写法。
- `scanner-canvas.js` 合并相邻近似字幕判定放宽：文本归一化、包含关系、Dice 相似度 ≥0.72，精确相同可跨更大间隔合并。
- 来源：用户贴来的 Gemini diff。

### 2026-12-18 00:12 前后（缓存 20261217zk，提交 7796b7c）
- 时间轴细化卡死修复：细化前不再销毁视频元素；探帧二分查找、单次 1.5 秒超时、连续失败熔断、总时长预算，失败保留粗扫时间；改写防重叠/倒置。
- 下载压制助手：压制 `output_dir` 未传参必崩修复、异常写错误状态、上传文件名消毒、来源正则允许 pages.dev 子域。
- 压缩弹窗：自动带入的视频/字幕随项目与最新字幕刷新，手动拖入不被覆盖；轮询定时器防重复。
- 来源：Gemini 完整 patch（下载卡片点不开，改贴 diff 文本应用）。

### 2026-12-17 深夜（缓存 20261217zj，提交 7307f04）
- 字体自定义：微调栏新增基准字号、字体名、「读取本地字体」（queryLocalFonts，失败给常用字体兜底）；用户选的字体不再被静默换掉。
- 下载后自动跳转工作台修复：取文件函数返回值与调用方对接统一为 `{file, filename}`，此前取到空值导致导入失败、不跳转。
- 来源：Gemini 修复包。

### 2026-12-17 晚（v0.1.7，缓存 20261217ze–zh）
- 字幕样式：白字彩边（禁止彩字白框）；颜色全片聚类吸附固定色板，紫/蓝/粉色相边界修正；单句分段多色；贴合原字幕正上方、字号小一号。
- 横带 bbox：密度横带 + 笔画跳变识别真文字，避免把人物立绘当字幕带；预览按实际渲染矩形换算（扣竖屏黑边）。13 秒测试条两遍确认白字蓝边贴合上方。
- 幻影字幕：漏读重试提示词软化（无字幕行允许跳过、严禁编造）；首尾空行清理。前 3 秒幻影台词消失。
- 来源：Muse 定位原因 + Gemini 协作修复。

### 2026-12-17（v0.1.5–v0.1.6）
- v0.1.5：统一粗黑体（默认）/仿原字体、原字色与分段多色、贴合上方；本地包仅纯 AI 模式启用。
- v0.1.6：字色乱飘与不贴合修复（聚类吸附、bbox 密度横带、间距 16px），Release 发布。

### 2026-12-17 白天
- 上线：仓库公开、网页版 Cloudflare Pages 自动部署、本地完整版 Release。
- 油猴 B 站防撞车助手 + 手动搜同名兜底；取消 SESSDATA 填写入口。
- 语义查重分批/全覆盖/重试/诚实徽章（没返回结果不许标「没人做」）。
- 日语 OCR 可编辑；竖屏拼图自适应、漏识别重试、大图弹窗；取消预置追踪（每浏览器自记）。
- 图鉴 93 人译名 + 外号隐藏词表（外号保持外号形式，不展开本名、不直译）。
- 下载压制助手合并为一个 exe（免装 Python），小窗口 GUI；压制成品存本地并显示路径，可指定输出文件夹。
- 全站去掉「绝不自动投稿」字样（功能上仍无自动投稿）。

## 待验证 / 待办（记录用，不自行动手）

- 时间细化：刷新后重新提取，确认不卡、时间脱离整数/半秒点。
- 字体下拉、字号滑杆、合并去重效果：以用户实测为准。
- 本地 v0.1.7 zip 为深夜网页修复前所打，未发布；发布前按最新逻辑重打并确认同步范围。
- 助手 exe 在压制 output_dir 修复后需重新打包验证；一键开烤导入、指定输出文件夹压制、预览与成品一致性、全覆盖查重实跑待实测。
