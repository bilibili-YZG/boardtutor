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
import { TEACHING_STYLE, CUSTOM_PROTOCOL } from "./prompts";
import { runSearches, type SearchReq } from "./research";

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
"白板操作类型。add_markdown=放一张 Markdown 板书卡片；add_html=放一个互动 HTML 组件让学生动手理解（滑杆改参数/可拖拽/点选/动画模拟/小测验，也可做带播放键和进度条的分镜讲解动画（视频式），带即时反馈和引导问题；content 是自包含 HTML 片段，内联 style/script，禁外部资源）；add_text=手写便签文字；add_image=放图片（url 只能用联网检索结果里给的地址或学生上传的图，title 写图名和来源/许可）；add_document=长文档卡片；draw_path=自由画线（points）；draw_shape=画 line/rect/ellipse/arrow；annotate=红笔批注（圈/划线/箭头+label）；move/resize/update/delete 针对已有元素 id；clear=清空当前白板；focus=把镜头移到某个区域；switch_board=切换到另一块白板（board 填白板名，不存在会新建），之后的操作都落在那块白板上。换一道新题时可以切一块新白板。",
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

const searchReqSchema = z.object({
kind: z.enum(["web", "image"]),
q: z.string().trim().min(1).max(100),
});

/** Pull a \`\`\`search fence (联网检索请求) out of a custom-API reply. */
function parseSearchFence(text: string): { rest: string; searches: SearchReq[] } {
const searches: SearchReq[] = [];
const rest = text
.replace(/```search\s*([\s\S]*?)```/g, (_m, body: string) => {
try {
const parsed: unknown = JSON.parse(body);
if (Array.isArray(parsed)) {
for (const item of parsed) {
const c = searchReqSchema.safeParse(item);
if (c.success) searches.push(c.data);
}
}
} catch {
// malformed search fence: ignore
}
return "";
})
.trim();
return { rest, searches: searches.slice(0, 3) };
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
type ApiMsg = {
content?: string | null;
tool_calls?: { function?: { name?: string; arguments?: string}}[];
};
const callModel = async (messages: ChatMsg[]): Promise<ApiMsg | undefined> => {
let res: Response;
try {
res = await fetch(`${base}/chat/completions`, {
method: "POST",
headers,
body: JSON.stringify({
model: args.config!.model,
messages,
temperature: args.config!.temperature?? 0.7,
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
let data: { choices?: { message?: ApiMsg }[] };
try {
data = JSON.parse(text) as typeof data;
} catch {
throw new Error("自定义 API 返回的不是 OpenAI 兼容格式");
}
return data.choices?.[0]?.message;
};
let msg = await callModel(msgs);
// 联网检索：模型本轮若只发了 search 代码块，就替它查，再让它基于结果正式回复（最多一轮）。
const firstSearch = parseSearchFence(msg?.content ?? "");
if (firstSearch.searches.length) {
const found = await runSearches(firstSearch.searches);
msgs.push({ role: "assistant", content: msg?.content ?? "" });
msgs.push({
role: "user",
content: `【联网检索结果·系统自动附上，不是学生的话】\n${found}\n\n现在请基于这些结果正式回复学生（对话 + 需要的白板操作）。这一轮不要再发 search 代码块。`,
});
msg = await callModel(msgs);
}
const parsed = parseBoardFence(parseSearchFence(msg?.content?? "").rest);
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
"请像老师一样回复学生。只有这一轮确实需要时才操作白板（见系统提示里「先判断」一节），不需要就让 boardOps 为空数组，正常对话，不必刻意写短。",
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
const replySchema = z.object({
reply: z.string().describe("对话区回复，像老师站在白板边说话；闲聊/简单问答正常写完整，不必硬压短"),
boardOps: z
.array(boardOpSchema)
.describe("要在白板上执行的操作列表，按顺序执行；这一轮不需要动白板时给空数组（大多数闲聊、简短问答都应如此）"),
});
const searchableSchema = replySchema.extend({
searches: z
.array(searchReqSchema)
.max(3)
.optional()
.describe("需要联网查资料（kind=web）或找真实图片（kind=image，检索词优先英文）时填这里：此时 reply 写一句过渡语、boardOps 给空数组，系统检索后会再请你正式回复。不需要联网就不填。"),
});
const completeOpts = {
system: TEACHING_STYLE,
images: images.length? images: undefined,
timeout_secs: 240,
};
const out: z.infer<typeof replySchema> = await (async () => {
const first = await ctx.inference.complete(prompt, { schema: searchableSchema, ...completeOpts });
if (!first.searches?.length) return first;
const found = await runSearches(first.searches);
return ctx.inference.complete(
`${prompt}\n\n【联网检索结果·系统自动附上，不是学生的话】\n${found}\n\n现在请基于这些结果正式回复学生（对话 + 需要的白板操作）。`,
{ schema: replySchema, ...completeOpts },
);
})();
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
