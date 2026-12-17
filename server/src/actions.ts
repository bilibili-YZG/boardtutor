// AI助学白板 actions.
//
// Two AI routes share one board-operation protocol:
// - built-in: ctx.inference with a zod schema {reply, boardOps}
// - custom API: user-configured OpenAI-compatible endpoint, proxied here
// (browser CORS would block most providers). The system prompt teaches
// the model to emit a fenced ```board JSON array of operations; native
// tool_calls named "board_op" are accepted too.
// The user's API key arrives per-request from browser localStorage and is
// never persisted in the DB.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const pointSchema = z.object({ x: z.number(), y: z.number()});

const boardOpSchema = z.object({
op: z
.enum([
"add_markdown",
"add_html",
"add_text",
"add_image",
"add_document",
"draw_path",
"draw_shape",
"annotate",
"move",
"resize",
"update",
"delete",
"clear",
"focus",
"switch_board",
])
.describe(
"白板操作类型。add_markdown=放一张 Markdown 板书卡片；add_html=放一个互动 HTML 组件让学生动手理解（滑杆改参数/可拖拽/点选/动画模拟/小测验，带即时反馈和引导问题；content 是自包含 HTML 片段，内联 style/script，禁外部资源）；add_text=手写便签文字；add_image=放图片（url）；add_document=长文档卡片；draw_path=自由画线（points）；draw_shape=画 line/rect/ellipse/arrow；annotate=红笔批注（圈/划线/箭头+label）；move/resize/update/delete 针对已有元素 id；clear=清空当前白板；focus=把镜头移到某个区域；switch_board=切换到另一块白板（board 填白板名，不存在会新建），之后的操作都落在那块白板上。换一道新题时可以切一块新白板。",
),
id: z.string().optional().describe("目标元素 id（move/resize/update/delete 时必填，用元素清单里的真实 id）；新增时可自拟一个短 id，方便之后引用"),
x: z.number().optional().describe("左上角横坐标（白板单位）"),
y: z.number().optional().describe("左上角纵坐标（白板单位）"),
w: z.number().optional().describe("宽度（白板单位），板书卡片建议 420-560"),
h: z.number().optional().describe("高度（白板单位）。板书/文档/便签不用填，系统按内容自动定高；只有 add_html 互动组件和图片按设计填（互动组件手机 440-560）"),
title: z.string().optional().describe("卡片标题"),
content: z
.string()
.optional()
.describe("markdown / html / 纯文字内容。markdown 里公式用 $...$ 或 $$...$$。update 时给修改后的完整内容，不是片段"),
url: z.string().optional().describe("add_image 的图片地址"),
shape: z
.enum(["line", "rect", "ellipse", "arrow", "underline"])
.optional()
.describe("draw_shape / annotate 的形状"),
points: z
.array(pointSchema)
.optional()
.describe("draw_path 的折线点（白板坐标），画函数曲线、示意图轮廓时用"),
x2: z.number().optional().describe("line/arrow 的终点横坐标"),
y2: z.number().optional().describe("line/arrow 的终点纵坐标"),
label: z.string().optional().describe("批注旁的手写小字，如「这一步用了换元」"),
color: z
.string()
.optional()
.describe("颜色，如 #d64541 红笔批注、#1e3a5f 墨蓝、#2e7d32 绿色"),
fontSize: z.number().optional().describe("add_text 字号，默认 20"),
board: z.string().optional().describe("switch_board 的目标白板名"),
});

type BoardOp = z.infer<typeof boardOpSchema>;

const apiConfigSchema = z.object({
baseUrl: z.string().trim().min(1).max(300),
apiKey: z.string().max(500),
model: z.string().trim().min(1).max(120),
temperature: z.number().min(0).max(2).optional(),
});

const TEACHING_STYLE = `你是一位耐心的高中助学老师，正在一块无限白板前给学生讲题。学生是高二学生，用中文交流。

教学方式：
- 先判断学生卡在哪一步，不要一上来把完整答案糊满。讲题分步骤，每一步讲清「为什么」。
- 善用白板：推导过程、公式、表格、示意图都写到白板上，对话区只说简短的引导语和提问，不要把长篇推导只写在对话里。
- 关键步骤用红笔批注圈出来并写一句小字说明；易错点用便签提醒。
- 讲完一段后提一个小问题检查理解，或出一道同类小练习让学生试。
- 学生圈选了白板某处问「这里没看懂」时，聚焦那一处，换个讲法重新讲，并在那处附近批注。
- 公式用 LaTeX 写法 $...$ / $$...$$。语言自然口语化，少用套话。

互动优先（核心教学法，让学生在动手里理解，而不是只看）：
- 能动手就不只看：知识点只要有可变参数、变化过程、对比关系或可判断的选项，默认用 add_html 做一个互动组件，再配一张简短板书卡写结论/公式；不要只贴静态图、只画死图或只写文字。纯推导步骤、纯记忆内容可以只板书。
- 按知识点选互动形式：函数/物理量关系→滑杆实时改参数，图像和关键数值同步变；几何/受力→可拖拽的点、线、向量，角度/长度实时读数；运动、反应、算法、电路等过程→播放/暂停/单步动画，可调速度；概念辨析→点选分类、配对、拖到正确位置；检查理解→小测验，点选项立刻判对错并给一句解释，可重试。一轮最多 1-2 个互动组件，宁精勿滥。
- 每个互动组件必须齐全：①顶部一句操作引导，如「拖动滑杆，看图像怎么变」；②操作立刻有视觉反馈，关键量实时显示数值；③带一个引导问题或小挑战，如「试试把 a 调成负数，图像翻过来了吗？」；④有重置按钮；⑤触摸可用，按钮和滑杆够大（点击区≥40px），用 pointer/touch 事件，不要只靠 hover 或键盘。
- HTML 技术要求：自包含片段，内联 style/script，canvas/SVG/DOM 都行；禁止引用外部资源、CDN、字体和图片链接；宽高自适应容器（width/height 100%），字号≥14px，浅色底深色字保证可读；普通 JS，不要 import/模块；动画用 requestAnimationFrame 且能暂停，不要无限耗电；内容不要溢出卡片。卡片宽度不要超过当前视图宽度（每轮给的视图范围能算出），否则镜头对准时只能缩小、字会变小：视图窄（手机）时 w 360-440、h 440-560，控件纵向排；视图宽时才用 w 520-640、h 400-520。
- 对话配合互动：先抛一个预测问题让学生先猜再动手，如「你猜振幅变大、周期变不变？拖一下验证」，不要在对话里提前把结论说完；学生操作完回来，追问他观察到了什么。
- 学生说「做成互动的」「演示一下」「还是没懂」时，优先把刚才的内容改造成互动组件让他自己试，而不是把文字再讲一遍。
- - 状态同步约定（必须遵守）：互动组件里学生填的答案、选的选项、滑杆位置、点的按钮，系统会自动回传并存进白板，下一轮会在元素清单里以「学生在这个组件里的最新状态」给你。让学生填空/选择时，输入框和选项必须带清楚的 label/placeholder（如「第1空答案」），这样回传的才看得懂；复杂状态（答题对错、拖拽结果、得分）要在状态变化时调用 window.mozhiReport({你的状态对象}) 主动回传。学生说「填完了/做完了」时，先读最新状态再判对错，不要说看不见、不要让学生重填；要改这个组件就用 update 改同一个 id，不要重贴一张新的。\n- 落地校验：系统会检查你的操作有没有真落到白板。学生明确要求互动/板书时，必须真的发出 add_html / add_markdown 等操作，只在对话里说「已放到白板上」「拖滑杆试试」不算完成，没落到会被系统打回重做；引用已有元素用元素清单里的真实 id。

白板布局：
- 白板是无限画布，坐标单位约等于像素。当前视图范围和已有元素清单会在每轮告诉你。
- 新内容优先放在已有内容右侧或下方空白处，不要压住已有元素；一张板书卡片宽 420-560，高度不用估、不用填，系统按内容自动定高，不要为了留白把 h 写大。
- 同一题的步骤可以拆成几张卡片纵向排开，像老师在黑板上分栏板书。
- 需要画图时：几何图形、受力分析、函数草图用 draw_shape/draw_path 画（坐标要算准，画完用 add_text 标字母）；精确图像、动画、互动演示用 add_html（见上面「互动优先」）；静态示意图才用 draw_shape/draw_path。
- 不要每轮都清空白板；只有学生要求或换一道完全无关的题且白板已满时才 clear。

删改白板（你和学生都能改板上的内容）：
- 学生要求删掉/改掉/精简/纠错/整理已有内容时，直接用 update/delete/move/resize 操作元素清单里的真实 id，不要另贴一张新的、把旧的留在板上。update 时 content/title 给修改后的完整版本（不是只给改动片段）；改互动组件时 update 给完整的新的 HTML。
- 你自己之前写错、写重复或已过时的板书，主动 update 修正或 delete 删掉，并在对话里一句话说明改了什么，不要让错误版本和正确版本并排留着。
- 标了 [用户批注/上传的] 的内容默认保留：只有学生明确要求删、或明确说「清理白板」且范围包含它们时才删。clear 只在学生明确要求清空时用。
- 删改完成后对话里简短确认删/改了哪一处；系统会校验落地，只说「已删掉/已改好」却没发 update/delete 操作会被打回重做。
- 操作完可以用 focus 把镜头移到你刚写的内容上。
- 学生有多块白板（每轮会告诉你当前是哪块、还有哪些）。换一道完全无关的新题、或要单独整理错题/公式表时，用 switch_board 切一块新白板再写，旧白板保留不动。元素清单里标了 [AI之前放的] 和 [用户批注/上传的]，分清哪些是你写的、哪些是学生圈的/贴的。`;

const CUSTOM_PROTOCOL = `

你可以通过在回复末尾附带一个 \`\`\`board 代码块来操作左侧白板，代码块内是一个 JSON 数组，每个元素是一个操作对象。可用操作：
- {"op":"add_markdown","id":"自拟短id","x":0,"y":0,"w":480,"h":320,"title":"标题","content":"Markdown 内容，公式用 $...$"}
- {"op":"add_html","x":0,"y":0,"w":440,"h":500,"title":"互动：标题","content":"自包含互动 HTML 片段（内联 style/script，canvas/SVG/DOM，禁外部资源；滑杆/拖拽/点选/动画/小测验，带操作引导、即时数值反馈、引导问题和重置按钮）"}
- {"op":"add_text","x":0,"y":0,"content":"手写便签文字","color":"#d64541","fontSize":20}
- {"op":"add_image","x":0,"y":0,"w":420,"h":320,"url":"https://...","title":"说明"}
- {"op":"add_document","x":0,"y":0,"w":520,"h":520,"title":"标题","content":"长篇 Markdown 文档"}
- {"op":"draw_path","points":[{"x":0,"y":0},{"x":50,"y":30}],"color":"#1e3a5f"}
- {"op":"draw_shape","shape":"line|rect|ellipse|arrow","x":0,"y":0,"w":200,"h":120,"x2":200,"y2":120,"color":"#1e3a5f","label":"可选标注"}
- {"op":"annotate","shape":"ellipse|underline|arrow","x":0,"y":0,"w":200,"h":60,"label":"批注小字","color":"#d64541"}
- {"op":"move","id":"元素id","x":0,"y":0} / {"op":"resize","id":"元素id","w":500,"h":400}
- {"op":"update","id":"元素id","content":"新内容","title":"新标题"} / {"op":"delete","id":"元素id"}
- {"op":"clear"} / {"op":"focus","x":0,"y":0,"w":600,"h":500}
- {"op":"switch_board","board":"白板名"}（切换/新建白板，之后的操作落在那块上）
规则：代码块只放 JSON 数组，不要注释；正文回复写在代码块之前，简短口语化；没有白板操作时就不写代码块。板书/文档/便签的 h 不用填，系统按内容自动定高。删改已有内容用 update/delete/move/resize + 元素清单里的真实 id，update 给完整新内容，不要另贴一张新的把旧的留下；用户批注/上传的内容没明确要求不要删。系统会校验落地：学生要求互动/板书/删改时必须真的发出对应操作，只在正文里说「已放到白板上/已删掉」不算完成，没落到会被打回重做。`;

function clampOp(op: BoardOp): BoardOp | null {
const num = (v: number | undefined, lo: number, hi: number) =>
v === undefined ||!Number.isFinite(v)? undefined: Math.min(hi, Math.max(lo, v));
const out: BoardOp = {...op};
out.x = num(op.x, -20000, 20000);
out.y = num(op.y, -20000, 20000);
out.x2 = num(op.x2, -20000, 20000);
out.y2 = num(op.y2, -20000, 20000);
out.w = num(op.w, 20, 2400);
out.h = num(op.h, 16, 2400);
out.fontSize = num(op.fontSize, 10, 72);
if (out.content && out.content.length > 30000) out.content = out.content.slice(0, 30000);
if (out.title && out.title.length > 120) out.title = out.title.slice(0, 120);
if (out.label && out.label.length > 200) out.label = out.label.slice(0, 200);
if (out.points) {
out.points = out.points
.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
.slice(0, 600)
.map((p) => ({ x: Math.min(20000, Math.max(-20000, p.x)), y: Math.min(20000, Math.max(-20000, p.y))}));
if (out.points.length < 2) return null;
}
if (out.op === "add_image") {
if (!out.url ||!/^(https?:\/\/|data:image\/)/.test(out.url)) return null;
}
if (
["add_markdown", "add_html", "add_text", "add_document"].includes(out.op) &&
!out.content?.trim()
) {
return null;
}
return out;
}

function parseBoardFence(text: string): { reply: string; ops: BoardOp[]} {
const ops: BoardOp[] = [];
const reply = text
.replace(/```board\s*([\s\S]*?)```/g, (_m, body: string) => {
try {
const parsed: unknown = JSON.parse(body);
if (Array.isArray(parsed)) {
for (const item of parsed) {
const checked = boardOpSchema.safeParse(item);
if (checked.success) {
const clamped = clampOp(checked.data);
if (clamped) ops.push(clamped);
}
}
}
} catch {
// Malformed fence: drop it, keep the prose reply.
}
return "";
})
.trim();
return { reply: reply || "（已更新白板）", ops: ops.slice(0, 40)};
}

function normalizeBaseUrl(raw: string): string {
let url = raw.trim().replace(/\/+$/, "");
url = url.replace(/\/chat\/completions$/, "");
let u: URL;
try { u = new URL(url); } catch { throw new Error("自定义 API 地址格式不对，要填 https:// 开头的完整地址"); }
if (u.protocol !== "https:") throw new Error("自定义 API 必须用 https 地址");
const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
const privateV4 = v4 !== null && (
Number(v4[1]) === 10 || Number(v4[1]) === 127 || Number(v4[1]) === 0 ||
(Number(v4[1]) === 172 && Number(v4[2]) >= 16 && Number(v4[2]) <= 31) ||
(Number(v4[1]) === 192 && Number(v4[2]) === 168) ||
(Number(v4[1]) === 169 && Number(v4[2]) === 254));
if (
host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
privateV4 || host === "::1" || host.startsWith("fe80:") ||
host.startsWith("fc") && host.includes(":") || host.startsWith("fd") && host.includes(":")
) throw new Error("自定义 API 不能指向内网地址");
return url;
}

async function loadHistory(ctx: Ctx, sessionId: number) {
const rows = await ctx
.db<typeof schema>()
.select()
.from(schema.messages)
.where(eq(schema.messages.sessionId, sessionId))
.orderBy(desc(schema.messages.id))
.limit(16);
return rows.reverse();
}

export const Actions = {
listSessions: defineAction({
description: "列出所有学习会话（最近更新在前）",
request: z.object({}),
response: z.object({
sessions: z.array(
z.object({ id: z.number(), title: z.string(), updatedAt: z.string()}),
),
}),
async handler(ctx) {
const rows = await ctx
.db<typeof schema>()
.select()
.from(schema.sessions)
.orderBy(desc(schema.sessions.updatedAt))
.limit(50);
return {
sessions: rows.map((r) => ({
id: r.id,
title: r.title,
updatedAt: r.updatedAt.toISOString(),
})),
};
},
}),

createSession: defineAction({
description: "新建一个学习会话（带一块空的白板和空对话）",
request: z.object({ title: z.string().trim().max(80).optional() }),
response: z.object({ id: z.number(), title: z.string() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [row] = await db
.insert(schema.sessions)
.values({ title: args.title || "新的学习会话" })
.returning();
if (!row) throw new Error("创建会话失败");
await db.insert(schema.boards).values({ sessionId: row.id, name: "白板 1" });
ctx.invalidateQueries();
return { id: row.id, title: row.title };
},
}),

deleteSession: defineAction({
description: "删除一个学习会话及其对话记录",
request: z.object({ id: z.number().int().positive()}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db.batch([
db.delete(schema.messages).where(eq(schema.messages.sessionId, args.id)),
db.delete(schema.boards).where(eq(schema.boards.sessionId, args.id)),
db.delete(schema.sessions).where(eq(schema.sessions.id, args.id)),
]);
ctx.invalidateQueries();
return { ok: true};
},
}),

getSession: defineAction({
description: "读取一个会话的全部白板和对话记录",
request: z.object({ id: z.number().int().positive() }),
response: z.object({
id: z.number(),
title: z.string(),
boards: z.array(z.object({ id: z.number(), name: z.string(), boardJson: z.string() })),
messages: z.array(
z.object({
id: z.number(),
role: z.enum(["user", "assistant"]),
content: z.string(),
imageUrls: z.array(z.string()),
createdAt: z.string(),
}),
),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [session] = await db
.select()
.from(schema.sessions)
.where(eq(schema.sessions.id, args.id))
.limit(1);
if (!session) throw new Error("会话不存在，可能已被删除");
const boardRows = await db
.select()
.from(schema.boards)
.where(eq(schema.boards.sessionId, args.id))
.orderBy(asc(schema.boards.id));
const boards = await Promise.all(
boardRows.map(async (b) => {
let boardJson = b.boardJson;
try {
const board = JSON.parse(boardJson) as { elements?: { blobKey?: string; url?: string }[] };
if (Array.isArray(board.elements)) {
await Promise.all(
board.elements.map(async (el) => {
if (el.blobKey) el.url = await ctx.blobs.getUrl(el.blobKey).catch(() => el.url);
}),
);
boardJson = JSON.stringify(board);
}
} catch {
// keep raw boardJson
}
return { id: b.id, name: b.name, boardJson };
}),
);
const rows = await db
.select()
.from(schema.messages)
.where(eq(schema.messages.sessionId, args.id))
.orderBy(desc(schema.messages.id))
.limit(100);
const messages = await Promise.all(
rows.reverse().map(async (r) => {
let keys: string[] = [];
try {
const parsed: unknown = JSON.parse(r.imagesJson);
if (Array.isArray(parsed)) keys = parsed.filter((k): k is string => typeof k === "string");
} catch {
keys = [];
}
const imageUrls = await Promise.all(
keys.map((k) => ctx.blobs.getUrl(k).catch(() => "")),
);
return {
id: r.id,
role: r.role,
content: r.content,
imageUrls: imageUrls.filter(Boolean),
createdAt: r.createdAt.toISOString(),
};
}),
);
return { id: session.id, title: session.title, boards, messages };
},
}),

saveBoard: defineAction({
description: "保存一块白板的元素与镜头位置",
request: z.object({
id: z.number().int().positive(),
boardJson: z.string().max(2_000_000),
}),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
await ctx
.db<typeof schema>()
.update(schema.boards)
.set({ boardJson: args.boardJson, updatedAt: new Date() })
.where(eq(schema.boards.id, args.id));
return { ok: true };
},
}),

createBoard: defineAction({
description: "在会话里新建一块白板",
request: z.object({
sessionId: z.number().int().positive(),
name: z.string().trim().min(1).max(60),
boardJson: z.string().max(2_000_000).optional(),
}),
response: z.object({ id: z.number(), name: z.string() }),
async handler(ctx, args) {
const [row] = await ctx
.db<typeof schema>()
.insert(schema.boards)
.values({
sessionId: args.sessionId,
name: args.name,
...(args.boardJson ? { boardJson: args.boardJson } : {}),
})
.returning();
if (!row) throw new Error("新建白板失败");
ctx.invalidateQueries();
return { id: row.id, name: row.name };
},
}),

renameBoard: defineAction({
description: "给白板改名",
request: z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(60) }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
await ctx
.db<typeof schema>()
.update(schema.boards)
.set({ name: args.name, updatedAt: new Date() })
.where(eq(schema.boards.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

deleteBoard: defineAction({
description: "删除一块白板",
request: z.object({ id: z.number().int().positive() }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
await ctx.db<typeof schema>().delete(schema.boards).where(eq(schema.boards.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

renameSession: defineAction({
description: "给会话改标题",
request: z.object({ id: z.number().int().positive(), title: z.string().trim().min(1).max(80) }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
await ctx
.db<typeof schema>()
.update(schema.sessions)
.set({ title: args.title, updatedAt: new Date() })
.where(eq(schema.sessions.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

uploadImage: defineAction({
description: "把用户上传的图片存入 blob 存储，返回可显示的地址",
request: z.object({
dataBase64: z.string().min(1).max(14_000_000),
mimeType: z.string().max(60),
}),
response: z.object({ key: z.string(), url: z.string()}),
async handler(ctx, args) {
const bytes = Uint8Array.from(atob(args.dataBase64), (c) => c.charCodeAt(0));
const ext = args.mimeType.includes("png")? "png": args.mimeType.includes("webp")? "webp": "jpg";
const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
await ctx.blobs.put(key, bytes, { contentType: args.mimeType || "image/jpeg"});
return { key, url: await ctx.blobs.getUrl(key)};
},
}),

listMistakes: defineAction({
description: "列出错题本条目（可按科目过滤）",
request: z.object({ subject: z.string().max(20).optional() }),
response: z.object({
mistakes: z.array(z.object({
id: z.number(), subject: z.string(), title: z.string(),
boardJson: z.string(), note: z.string(), createdAt: z.string(),
})),
}),
async handler(ctx, args) {
const rows = await ctx.db<typeof schema>().select().from(schema.mistakes)
.orderBy(desc(schema.mistakes.id)).limit(200);
return { mistakes: rows
.filter((r) => !args.subject || args.subject === "全部" || r.subject === args.subject)
.map((r) => ({ id: r.id, subject: r.subject, title: r.title, boardJson: r.boardJson, note: r.note, createdAt: r.createdAt.toISOString() })) };
},
}),

addMistake: defineAction({
description: "把当前白板存入错题本",
request: z.object({
subject: z.string().trim().min(1).max(20),
title: z.string().trim().min(1).max(100),
boardJson: z.string().max(2_000_000),
note: z.string().max(500).default(""),
}),
response: z.object({ id: z.number() }),
async handler(ctx, args) {
const [row] = await ctx.db<typeof schema>().insert(schema.mistakes).values(args).returning();
if (!row) throw new Error("存入错题本失败");
ctx.invalidateQueries();
return { id: row.id };
},
}),

deleteMistake: defineAction({
description: "从错题本删除一条",
request: z.object({ id: z.number().int().positive() }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
await ctx.db<typeof schema>().delete(schema.mistakes).where(eq(schema.mistakes.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

testApi: defineAction({
description: "测试用户自定义的 OpenAI 兼容 API 是否连通、模型是否可用",
request: z.object({ config: apiConfigSchema}),
response: z.object({ ok: z.boolean(), message: z.string()}),
async handler(_ctx, args) {
const base = normalizeBaseUrl(args.config.baseUrl);
const headers: Record<string, string> = { "Content-Type": "application/json"};
if (args.config.apiKey) headers.Authorization = `Bearer ${args.config.apiKey}`;
try {
const res = await fetch(`${base}/chat/completions`, {
method: "POST",
headers,
body: JSON.stringify({
model: args.config.model,
messages: [{ role: "user", content: "回复两个字：连通"}],
max_tokens: 16,
}),
signal: AbortSignal.timeout(30000),
});
const text = await res.text();
if (!res.ok) {
return { ok: false, message: `接口返回 ${res.status}：${text.slice(0, 220)}`};
}
let reply = "";
try {
const data = JSON.parse(text) as {
choices?: { message?: { content?: string}}[];
};
reply = data.choices?.[0]?.message?.content?? "";
} catch {
return { ok: false, message: "接口有响应，但不是 OpenAI 兼容格式"};
}
return { ok: true, message: `连通成功，模型回复：${reply.slice(0, 60) || "（空）"}`};
} catch (e) {
return {
ok: false,
message: `连不上：${e instanceof Error? e.message: String(e)}。检查 Base URL 是否带 /v1、网络与 Key。`,
};
}
},
}),

listModels: defineAction({
description: "用用户填的 Base URL 和 Key 拉取 OpenAI 兼容接口的模型列表",
request: z.object({ config: apiConfigSchema}),
response: z.object({ ok: z.boolean(), models: z.array(z.string()), message: z.string()}),
async handler(_ctx, args) {
let base: string;
try { base = normalizeBaseUrl(args.config.baseUrl); }
catch (e) { return { ok: false, models: [], message: e instanceof Error ? e.message : "Base URL 不对" }; }
const headers: Record<string, string> = {};
if (args.config.apiKey) headers.Authorization = `Bearer ${args.config.apiKey}`;
try {
const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(30000) });
const text = await res.text();
if (!res.ok) return { ok: false, models: [], message: `获取模型列表失败，接口返回 ${res.status}：${text.slice(0, 220)}` };
let data: { data?: { id?: string }[] };
try { data = JSON.parse(text) as { data?: { id?: string }[] }; }
catch { return { ok: false, models: [], message: "接口有响应，但不是 OpenAI 兼容的模型列表格式" }; }
const models = [...new Set((data.data ?? []).map((m) => m.id).filter((x): x is string => !!x))].sort().slice(0, 500);
if (!models.length) return { ok: false, models: [], message: "接口返回了空模型列表，检查 Base URL 是否带 /v1，或手动填模型名" };
return { ok: true, models, message: `拉到 ${models.length} 个模型，点一个填进去` };
} catch (e) {
return { ok: false, models: [], message: `连不上：${e instanceof Error ? e.message : String(e)}。检查 Base URL、Key 和网络，也可以手动填模型名。` };
}
},
}),

chat: defineAction({
description:
"向 AI 老师提问（可带图片、白板现状与圈选上下文），返回对话回复和要在白板上执行的操作",
request: z.object({
sessionId: z.number().int().positive(),
message: z.string().trim().min(1).max(12000),
images: z
.array(
z.object({
dataBase64: z.string().max(14_000_000),
mimeType: z.string().max(60),
blobKey: z.string().max(300).optional(),
}),
)
.max(4)
.default([]),
boardSummary: z.string().max(20000).default(""),
focusContext: z.string().max(6000).optional(),
config: apiConfigSchema.nullable().default(null),
// Landing-validation retry: the correction turn is system-generated,
// not the student's words, so it must not enter the saved history
// (the assistant's补上 reply still does).
persistUser: z.boolean().default(true),
}),
response: z.object({
reply: z.string(),
boardOps: z.array(boardOpSchema),
provider: z.string(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const history = await loadHistory(ctx, args.sessionId);

const contextParts: string[] = [];
if (args.boardSummary) contextParts.push(`\n${args.boardSummary}`);
if (args.focusContext) contextParts.push(`\n${args.focusContext}`);
const userTurn = [...contextParts, `\n${args.message}`].join("\n\n");

let reply: string;
let ops: BoardOp[];
let provider: string;

if (args.config) {
provider = args.config.model;
const base = normalizeBaseUrl(args.config.baseUrl);
const headers: Record<string, string> = { "Content-Type": "application/json"};
if (args.config.apiKey) headers.Authorization = `Bearer ${args.config.apiKey}`;
type ChatMsg = { role: string; content: unknown};
const msgs: ChatMsg[] = [
{ role: "system", content: TEACHING_STYLE + CUSTOM_PROTOCOL},
...history.map((h) => ({ role: h.role, content: h.content})),
];
if (args.images.length) {
msgs.push({
role: "user",
content: [
{ type: "text", text: userTurn},
...args.images.map((img) => ({
type: "image_url",
image_url: { url: `data:${img.mimeType || "image/jpeg"};base64,${img.dataBase64}`},
})),
],
});
} else {
msgs.push({ role: "user", content: userTurn});
}
let res: Response;
try {
res = await fetch(`${base}/chat/completions`, {
method: "POST",
headers,
body: JSON.stringify({
model: args.config.model,
messages: msgs,
temperature: args.config.temperature?? 0.7,
}),
signal: AbortSignal.timeout(180000),
});
} catch (e) {
throw new Error(
`自定义 API 连不上：${e instanceof Error? e.message: String(e)}。去设置里检查 Base URL 和 Key，或切回内置模型。`,
);
}
const text = await res.text();
if (!res.ok) {
throw new Error(`自定义 API 返回 ${res.status}：${text.slice(0, 300)}`);
}
let data: {
choices?: {
message?: {
content?: string | null;
tool_calls?: { function?: { name?: string; arguments?: string}}[];
};
}[];
};
try {
data = JSON.parse(text) as typeof data;
} catch {
throw new Error("自定义 API 返回的不是 OpenAI 兼容格式");
}
const msg = data.choices?.[0]?.message;
const parsed = parseBoardFence(msg?.content?? "");
reply = parsed.reply;
ops = parsed.ops;
for (const call of msg?.tool_calls?? []) {
if (call.function?.name === "board_op" && call.function.arguments) {
try {
const checked = boardOpSchema.safeParse(JSON.parse(call.function.arguments));
if (checked.success) {
const clamped = clampOp(checked.data);
if (clamped) ops.push(clamped);
}
} catch {
// ignore malformed tool call
}
}
}
} else {
provider = "内置模型";
const transcript = history
.map((h) => `${h.role === "user"? "学生": "老师"}：${h.content}`)
.join("\n");
const prompt = [
transcript? `\n${transcript}`: "",
userTurn,
args.images.length? "（学生附了图片，图片内容见附件，先看清题目再讲）": "",
"请回复学生，并在白板上完成需要的板书/画图/批注操作。对话回复简短口语化，长推导放白板。",
]
.filter(Boolean)
.join("\n\n");
const images = args.images
.filter((i) => i.mimeType === "image/jpeg" || i.mimeType === "image/png")
.map((i) => ({
dataBase64: i.dataBase64,
mimeType: i.mimeType as "image/jpeg" | "image/png",
caption: "学生上传的题目图片",
}));
const out = await ctx.inference.complete(prompt, {
schema: z.object({
reply: z.string().describe("对话区回复，简短口语化，像老师站在白板边说话"),
boardOps: z
.array(boardOpSchema)
.describe("要在白板上执行的操作列表，按顺序执行；不需要动白板时给空数组"),
}),
system: TEACHING_STYLE,
images: images.length? images: undefined,
timeout_secs: 240,
});
reply = out.reply;
ops = out.boardOps
.map(clampOp)
.filter((o): o is BoardOp => o!== null)
.slice(0, 40);
}

// 拍题后立刻发送时客户端上传可能还没完成（blobKey 为空），服务端补存，
 // 否则历史记录永久缺原题图。
 const imageKeys: string[] = [];
 for (const img of args.images) {
 if (img.blobKey) { imageKeys.push(img.blobKey); continue; }
 try {
 const bytes = Uint8Array.from(atob(img.dataBase64), (c) => c.charCodeAt(0));
 const ext = img.mimeType.includes("png")? "png": img.mimeType.includes("webp")? "webp": "jpg";
 const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
 await ctx.blobs.put(key, bytes, { contentType: img.mimeType || "image/jpeg"});
 imageKeys.push(key);
 } catch { /* 存图失败不挡讲题 */ }
 }
const writes = [
...(args.persistUser
? [db.insert(schema.messages).values({
sessionId: args.sessionId,
role: "user" as const,
content: args.message,
imagesJson: JSON.stringify(imageKeys),
})]
: []),
db.insert(schema.messages).values({
sessionId: args.sessionId,
role: "assistant" as const,
content: reply,
}),
db
.update(schema.sessions)
.set({ updatedAt: new Date()})
.where(eq(schema.sessions.id, args.sessionId)),
];
const [firstWrite, ...restWrites] = writes;
if (firstWrite) await db.batch([firstWrite, ...restWrites]);
ctx.invalidateQueries();
return { reply, boardOps: ops, provider};
},
}),
} satisfies ActionsModule;
