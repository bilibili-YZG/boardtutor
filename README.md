# 墨知

左边无限白板、右边 AI 对话的助学应用（Muse Web Artifact，TypeScript + React）。

## 功能

- **AI 对话（右侧）**：打字、语音输入（浏览器语音识别）、上传图片/文档、粘贴图片提问；AI 回复可朗读（TTS，可开关自动朗读、调语速、逐条播放、随时停止）。
- **无限白板（左侧）**：拖动画布、滚轮/双指缩放；AI 通过工具调用协议在白板上放 Markdown 板书、HTML 交互组件（沙箱 iframe）、文字便签、图片、长文档，并能自由画图、红笔圈注批注。
- **用户批注**：画笔、圈选、矩形、箭头、文字、橡皮；选中任意元素点「问 AI 这里」，或框选截图一块发给 AI 问。
- **来源区分**：元素标 AI / 我，图层开关（全部 / 只看 AI / 只看我的）；发给 AI 的上下文也分清哪些是 AI 放的、哪些是用户批注/上传的。用户可往白板贴图片/文档（按钮、拖放）。
- **多块白板**：切换、新建、重命名、删除，每块独立保存元素和镜头；AI 能用 `switch_board` 指定切到哪块（不存在则新建）。
- **导入导出**：导出当前/全部白板 JSON、导入 JSON 恢复、导出 PNG 图片。
- **公式渲染**：KaTeX 渲染 LaTeX（`$...$` / `$$...$$`），失败时回退内置 TeX 子集渲染。
- **错题本**：一键把当前白板存入错题本，按科目（数学/物理/化学/语文/英语/生物/其他）分类，打开复习恢复成新白板。
- **AI 出题模式**：讲完出同类题到白板，用户在白板作答，点「交卷批改」截图给 AI 圈错批改。
- **历史会话**：多轮会话分开保存，可回看、切换、删除。
- **响应式**：电脑/横屏左右分栏，竖屏切换白板/对话，触摸拖动、缩放、批注可用。

## 自定义 API 用法

默认用内置模型，免填。想用自己的模型：右上角齿轮 → AI 来源选「自定义 API」：

1. 选预设（OpenAI / DeepSeek / 通义千问 / Kimi / 智谱 GLM）或手填 **Base URL**（OpenAI 兼容接口，如 `https://api.deepseek.com/v1`，带不带 `/v1` 都行，不要带 `/chat/completions`）。
2. 填 **API Key** 和**模型名**（讲图片题需要模型支持看图，如 gpt-4o-mini、qwen-vl 系列）。
3. 点「测试连接」确认连通。

说明：

- Key 只存在这台设备的浏览器 localStorage 里，每次请求经服务端代理转发到你填的接口（避开浏览器 CORS），不会存进应用数据库。
- 自定义模型通过系统提示词里的白板工具协议操作白板：回复末尾附 ```` ```board ```` JSON 数组（add_markdown / add_html / draw_shape / annotate / switch_board 等操作），服务端解析校验后执行；也兼容原生 `tool_calls`（函数名 `board_op`）。

## 结构

- `client/src/App.tsx` — 界面与白板交互
- `client/src/board.ts` — 白板元素模型、AI 操作应用、上下文摘要
- `client/src/markdown.tsx` — Markdown + KaTeX 渲染
- `client/src/exportPng.ts` — 白板 PNG 导出 / 框选截图
- `server/src/actions.ts` — 会话/白板/错题本/图片上传/AI 对话（含工具调用提示词与自定义 API 代理）
- `server/src/schema.ts` + `drizzle/` — 数据库结构与迁移

## 提示词与联网检索（2026-12 更新）

- AI 老师的提示词在 `server/src/prompts.ts`，联网检索（维基百科查资料、Wikimedia Commons / Openverse 找图，免 key）在 `server/src/research.ts`。
- 静态版（网页 / APK）用 `static-src/api.ts`，其中 `<<SYNC:BEGIN>>…<<SYNC:END>>` 之间是生成的；**改了上面两个文件后运行 `node static-src/sync.mjs`**，再构建静态版。
- AI 要检索时：自定义 API 走 ` ```search ` 代码块，内置模型走 `searches` 字段；服务端/浏览器执行检索后再让模型正式回复，每轮最多一次、至多 3 条检索词。
