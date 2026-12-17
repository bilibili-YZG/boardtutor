# Data Plan

## Context provenance
- `右边为ai对话区，可以上传图片或与ai对话，左侧为一片白板（可以自由拖动放大缩小），ai可以自由在上面展示html markdown 文字 图片 文档等等，也可以在上面自由画图批注（你写ai工具调用提示词），用户也可以在白板上批注（比如圈一块告诉ai这里这里我没看懂），可以自定义api` (verbatim build request; defines the whole layout and feature set)
- User is a Grade-11 student in Beijing communicating in Chinese (standing context); UI copy is Chinese, teaching prompt targets 高中学科讲解, formulas and step-by-step board work matter.

## Tested sources
### Built-in inference (ctx.inference.complete) — default AI when no custom API is configured
**Used by**: `chat` action (structured reply + board operations)
**Test command**: `bun /opt/muse/assets/spaces/ts-runtime/dist/probe-ctx.js < /tmp/probe-inference.ts` with schema `{reply: string, boardOps: [{op, x, y, content}]}` and a 勾股定理 prompt
**Sample output**: `{"reply":"勾股定理指出直角三角形两直角边的平方和等于斜边的平方，已在白板上写出公式。","boardOps":[{"op":"add_markdown","x":0,"y":0,"content":"# 勾股定理\n\n...$$a^2 + b^2 = c^2$$"}]}` in ~2s
**Processing**: zod schema enforces `{reply, boardOps[]}`; ops are validated/clamped server-side before returning to client. Vision: uploaded images passed via `images: [{dataBase64, mimeType}]`.

### User-configured custom API (OpenAI-compatible chat completions)
**Used by**: `chat` action when the user fills Base URL + API Key + model in 设置; `testApi` action for the 测试连接 button
**Test command**: none possible at build time — endpoint/key are user-supplied at runtime. Server action POSTs `{baseUrl}/chat/completions` (normalizing trailing `/v1`), OpenAI-style messages with `image_url` data URIs for uploads.
**Processing**: The system prompt defines the board tool protocol: model replies in text plus a fenced ```board JSON array of operations; server parses/validates ops, strips the fence from the visible reply. Native `tool_calls` named `board_op` are also accepted if the provider returns them. API key lives only in browser localStorage, is sent per-request to the server action for proxying (avoids CORS), and is never persisted in the artifact DB.
**Declared hosts**: none fixed — the host is whatever the user configures at runtime, so no build-time host can be declared.

## Board operation protocol (the AI tool-calling prompt)
Ops: `add_markdown`, `add_html` (sandboxed iframe, allow-scripts, no same-origin), `add_text` (sticky note), `add_image` (URL), `add_document` (long-form markdown card), `draw_path` (polyline points), `draw_shape` (line/rect/ellipse/arrow), `annotate` (circle/underline/arrow + label pointing at existing content), `move`, `resize`, `update`, `delete`, `clear`, `focus` (pan/zoom camera to a region). Prompt gives coordinate system (board units, origin top-left of current view info included per turn), current board element summary (id/type/position/text excerpt), layout guidance (don't overlap, place new work right/below, annotate in red like a teacher), and teaching style (step-by-step, ask checking questions, circle key steps).

## User annotation → AI
Board tools: 选择/移动, 拖动画布, 画笔, 圈选 (ellipse), 矩形, 箭头, 文字, 橡皮 (delete element/stroke). User strokes/shapes are board elements in red ink by default. Selecting an annotation (or any element) shows 「问 AI 这里」: sends the annotation geometry + nearby/overlapped element contents + user question to the AI, which answers in chat and can annotate back on the board.

## Long-term data behavior
- **Refresh policy**: none; no external feed. Board + chat persist per session in ctx.db (`sessions`, `messages` tables); uploaded images stored as blobs with only keys in DB.
- **Growth**: multiple sessions (新建/切换/删除会话), each with its own board JSON and message history.
- **Ordering**: messages chronological; board elements z-ordered by creation, selectable/movable/resizable/deletable by user.
- **Time semantics**: created/updated instants rendered viewer-local; no event-time logic.

## Rejected approaches
- **Tried**: client-direct fetch to custom API
  **Why rejected**: CORS blocks most providers from an iframe origin; server-action proxy is required.
- **Tried**: relying solely on native function-calling for custom APIs
  **Why rejected**: many OpenAI-compatible relays/models lack reliable tool support; fenced-JSON protocol works everywhere, native tool_calls accepted as a bonus.
- **Tried**: raw HTML injection for markdown
  **Why rejected**: AI/user content must be inert; own mini markdown+TeX-subset renderer escapes everything, AI HTML goes in a sandboxed iframe only.
Synced from local repo `~/workspace/your_files/aizhu-xue-bai-ban/` main 988d44e (GPT directly edited code): theme.css full replacement (2390 lines), App.tsx with 6 layouts （底部抽屉常驻入口/上下分屏/悬浮小窗可拖可缩放可最小化/左右分栏/沉浸白板/对话全屏）, fullscreen button in dock, 下载 App entry inside 设置. Muse-runtime adaptations only: index.html icon path `./public/icon-192.png` (bundler resolves it), manifest link + service-worker registration dropped (sw.js/manifest icons are not bundled by the space builder and would 404; PWA install lives on the static board.slpd.club build, linked from 设置 when no install prompt), safe-area vars read the shell's `--twsa-safe-area-inset-*` first, fullscreen failure shows a notice instead of failing silently. Server actions kept at the newer online version (stricter custom-API host validation).

## Interactive-first teaching (2026-12-17)
User asked: 让 AI 写互动性的 HTML，让用户在互动中理解知识. TEACHING_STYLE (server chat + static custom-API prompt, kept in sync) now defaults to an `add_html` interactive component whenever a topic has variable parameters/process/comparison/judgment: sliders with live readouts, draggable points/vectors, play/pause/step animations, tap-to-classify, or instant-feedback quizzes — each with an operation hint, live numeric feedback, a guiding question/challenge, a reset button, and ≥40px touch targets; chat poses a prediction question before the student operates. Client: HTML cards are interactive by default （锁定 button lets board-drag pass through), camera focus lands on the new interactive component first, composer gained 做成互动演示 / 互动小测验 chips, empty-state examples are interactive-first. Also: toolbar overflow fade/chevron shows only while tools are actually hidden; API Key label now says memory-only, re-enter after refresh.
