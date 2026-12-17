// Board model: elements, camera, AI operation application, AI-facing summary.

export type ElType = "markdown" | "html" | "text" | "image" | "document" | "path" | "shape";
export type ShapeKind = "line" | "rect" | "ellipse" | "arrow" | "underline";

export interface Pt {
  x: number;
  y: number;
}

export interface BoardEl {
  id: string;
  type: ElType;
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  content?: string;
  url?: string;
  shape?: ShapeKind;
  points?: Pt[];
  x2?: number;
  y2?: number;
  label?: string;
  color?: string;
  fontSize?: number;
  blobKey?: string;
  /** Latest user state inside an interactive HTML card (filled answers,
   * choices, slider values, button actions), reported by the component
   * and persisted with the board so the AI sees it next turn. */
  state?: string;
  author: "ai" | "user";
  /** Height follows the content (estimated on landing, then measured in
   * the DOM and corrected). Cleared when the user drags the resize
   * handle or the AI explicitly sets a height. Undefined on boards
   * saved before this existed — treated as auto so old cards with a
   * guessed, mostly-blank height refit themselves on open. */
  autoH?: boolean;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface BoardOp {
  op: string;
  id?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  title?: string;
  content?: string;
  url?: string;
  shape?: ShapeKind;
  points?: Pt[];
  x2?: number;
  y2?: number;
  label?: string;
  color?: string;
  fontSize?: number;
  board?: string;
}

let seq = 0;
export function newId(prefix = "el"): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export const INK = "#1e3a5f";
export const RED = "#d64541";

function bboxOfPoints(points: Pt[]): { x: number; y: number; w: number; h: number } {
  let x = Infinity, y = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of points) {
    x = Math.min(x, p.x); y = Math.min(y, p.y);
    x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y);
  }
  return { x, y, w: Math.max(8, x2 - x), h: Math.max(8, y2 - y) };
}

export function getElementBounds(e: BoardEl): { x: number; y: number; w: number; h: number } {
  const xs = [e.x, e.x + e.w, e.x2 ?? e.x];
  const ys = [e.y, e.y + e.h, e.y2 ?? e.y];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(6, Math.max(...xs) - x), h: Math.max(6, Math.max(...ys) - y) };
}

// ---- content-based card height ----
// The AI's guessed `h` routinely left a mostly-blank card (or clipped
// content into an inner scroll). Height now comes from the content:
// estimated here at landing time (so placement, camera focus and the
// AI-facing summary are already sane), then measured in the DOM and
// corrected exactly (see App's ResizeObserver). Caps keep a very long
// card scrollable instead of swallowing the board.
export const CARD_HEADER_H = 38;
export const MAX_AUTO_H: Partial<Record<ElType, number>> = {
  markdown: 980,
  document: 1240,
  text: 420,
};

function approxTextWidth(s: string, font: number): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === " ") w += font * 0.28;
    else if (c >= 0x1100) w += font; // CJK / fullwidth
    else if ("iljtf.,:;|'!".includes(ch)) w += font * 0.32;
    else if ("mwMW".includes(ch)) w += font * 0.85;
    else w += font * 0.52;
  }
  return w;
}

/** Strip inline markdown/math syntax down to roughly its rendered width. */
function plainForMeasure(s: string): string {
  return s
    .replace(/\$\$?([^$]+)\$\$?/g, (_m, math: string) => "数".repeat(Math.max(1, Math.ceil(math.length * 0.72))))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|~~|`)/g, "");
}

function wrappedLines(s: string, innerW: number, font: number): number {
  const w = approxTextWidth(plainForMeasure(s), font) * 1.04;
  return Math.max(1, Math.ceil(w / Math.max(60, innerW)));
}

/** Estimate the board-unit height a card needs for its content. */
export function estimateContentHeight(
  type: ElType,
  content: string,
  w: number,
  fontSize = 20,
): number {
  if (type === "text") {
    const innerW = Math.max(60, w - 26); // badge + gap
    let lines = 0;
    for (const line of content.split("\n")) lines += wrappedLines(line, innerW, fontSize);
    return Math.min(MAX_AUTO_H.text ?? 420, Math.max(36, Math.ceil(lines * fontSize * 1.35) + 6));
  }
  // markdown / document: mirror markdown.tsx block layout at 15px base.
  const font = 15;
  const innerW = Math.max(80, w - 32);
  const lineH = font * 1.625; // leading-relaxed
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let h = 24; // vertical padding
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) { i++; continue; }
    if (line.trim().startsWith("```")) {
      let n = 0;
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) { n++; i++; }
      i++;
      h += 16 + 24 + Math.max(1, n) * font * 0.85 * 1.625;
      continue;
    }
    if (line.trim().startsWith("$$")) {
      const buf = [line];
      if (!line.trim().endsWith("$$") || line.trim() === "$$") {
        i++;
        while (i < lines.length && !(lines[i] ?? "").includes("$$")) { buf.push(lines[i] ?? ""); i++; }
      }
      i++;
      const tex = buf.join(" ");
      h += 16 + 46 + (/\\d?frac/.test(tex) ? 22 : 0) + (/\\\\/.test(tex) ? 30 : 0);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const sizes = [1.35, 1.18, 1.05, 1];
      const f = font * (sizes[(heading[1] ?? "#").length - 1] ?? 1);
      h += 18 + wrappedLines(heading[2] ?? "", innerW, f) * f * 1.4;
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { h += 25; i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? "")) {
      const cellW = Math.max(50, innerW / Math.max(1, line.split("|").length - 2) - 16);
      const rowH = (r: string) =>
        Math.max(...r.trim().replace(/^\||\|$/g, "").split("|").map((c) => wrappedLines(c.trim(), cellW, font * 0.92)), 1) *
          font * 0.92 * 1.5 + 9;
      h += 16 + rowH(line);
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? "")) { h += rowH(lines[i] ?? ""); i++; }
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.、)]\s+/.test(line)) {
      h += 12;
      while (i < lines.length && (/^\s*[-*+]\s+/.test(lines[i] ?? "") || /^\s*\d+[.、)]\s+/.test(lines[i] ?? ""))) {
        const item = (lines[i] ?? "").replace(/^\s*(?:[-*+]|\d+[.、)])\s+/, "");
        h += wrappedLines(item, innerW - 20, font) * lineH + 4;
        i++;
      }
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? "")) { buf.push((lines[i] ?? "").replace(/^\s*>\s?/, "")); i++; }
      h += 16 + wrappedLines(buf.join(" "), innerW - 14, font) * lineH;
      continue;
    }
    // paragraph: each source line is a hard break in the renderer
    h += 12;
    while (
      i < lines.length && (lines[i] ?? "").trim() &&
      !/^(#{1,4}\s|\s*[-*+]\s|\s*\d+[.、)]\s|\s*>|```|\$\$)/.test(lines[i] ?? "")
    ) {
      h += wrappedLines(lines[i] ?? "", innerW, font) * lineH;
      i++;
    }
  }
  const cap = MAX_AUTO_H[type] ?? 980;
  return Math.round(Math.min(cap, Math.max(110, CARD_HEADER_H + h)));
}

// ---- landing validation ----
// What the student asked for vs what actually landed on the board.
// A turn that was asked for an interactive component / board work but
// landed nothing (or a static HTML card, or ops pointing at elements
// that don't exist) is retried once automatically by the caller.
export interface LandingReport {
  added: BoardEl[];
  touched: BoardEl[];
  /** ids actually removed by delete/clear */
  deleted: string[];
  /** ids that move/resize/update/delete pointed at but don't exist */
  missedIds: string[];
  cleared: boolean;
}

export function wantsInteractive(message: string): boolean {
  if (/不要.{0,4}(互动|交互)|不用(互动|交互)|别做互动/.test(message)) return false;
  return /互动|交互|滑杆|拖动|拖拽|能拖|模拟|演示一下|小测验|html/i.test(message);
}

/** Student asked to delete / modify / tidy existing board content. */
export function wantsEdit(message: string): boolean {
  return /删掉|删除|删减|去掉|移除|清空|改掉|修改|改成|修正|纠正|精简|简化|整理一下白板|清理白板|挪开|移开|移动到|放大这|缩小这|换掉这/.test(message);
}

export function wantsBoard(message: string): boolean {
  return /白板|板书|画出来|画个|画一|放到|写到|写在|整理成|思维导图/.test(message);
}

/** Reply claims board work happened ("已放到白板上", "拖动滑杆试试"). */
export function claimsBoardWork(reply: string): boolean {
  return /(已|已经|我给|我把|我).{0,8}(放到|写到|画到|放在|写在|画在|补到).{0,4}白板|看白板|白板上(看|试|拖)|拖(动|一拖)?.{0,4}滑杆|点一点试试|(已|已经).{0,6}(删掉|删除|改好|修改|精简|清理)/.test(reply);
}

/** An add_html card only counts as interactive if it can actually be
 * operated: script plus a control / listener / animation loop. */
export function isOperableHtml(content: string | undefined): boolean {
  if (!content || content.trim().length < 120) return false;
  if (!/<script/i.test(content)) return false;
  return /<input|<button|<select|<textarea|addEventListener|on(click|input|change|pointer\w*|touch\w*|mouse\w*)\s*=|requestAnimationFrame/i.test(content);
}

export function validateLanding(
  report: LandingReport,
  opts: { wantInteractive: boolean; wantBoard: boolean; wantEdit?: boolean; reply: string },
): string[] {
  const problems: string[] = [];
  const htmlAdded = report.added.filter((e) => e.type === "html");
  if (opts.wantInteractive) {
    if (!htmlAdded.length) {
      problems.push("学生明确要求了互动组件，但白板上没有收到任何 add_html 互动组件");
    } else if (!htmlAdded.some((e) => isOperableHtml(e.content))) {
      problems.push("放上白板的 HTML 组件是静态的：没有可操作的控件（滑杆/按钮/拖拽/点选）或脚本，学生没法动手");
    }
  }
  const landed = report.added.length + report.touched.length + report.deleted.length + (report.cleared ? 1 : 0);
  if (opts.wantEdit && report.touched.length + report.deleted.length === 0 && !report.cleared) {
    // Replacing with a fresh interactive component also satisfies an
    // edit request ("把这张改成互动的"); merely adding another card
    // while leaving the old one untouched does not.
    if (!(opts.wantInteractive && htmlAdded.some((e) => isOperableHtml(e.content)))) {
      problems.push("学生要求删改白板上已有的内容，但这一轮没有真正 update/delete/move/resize 任何已有元素（只新增不算改好，旧内容还留在板上）");
    }
  }
  if (!opts.wantInteractive && landed === 0 && (opts.wantBoard || claimsBoardWork(opts.reply))) {
    problems.push(
      opts.wantBoard
        ? "学生要求把内容放到白板上，但这一轮没有任何板书/画图操作真正落到白板"
        : "回复里说内容已经放到白板上了，但实际上没有任何操作落到白板",
    );
  }
  if (report.missedIds.length && landed === 0) {
    problems.push(`操作引用的元素 id 不存在（${[...new Set(report.missedIds)].slice(0, 4).join("、")}），所以什么都没改成`);
  }
  return problems;
}

/** Apply AI board ops. Returns new elements, an optional camera focus
 * rect, and a landing report for validation. */
export function applyOps(
  elements: BoardEl[],
  ops: BoardOp[],
): { elements: BoardEl[]; focus: { x: number; y: number; w: number; h: number } | null; report: LandingReport } {
  let els = [...elements];
  let focus: { x: number; y: number; w: number; h: number } | null = null;
  const added: BoardEl[] = [];
  const touched: BoardEl[] = [];
  const missedIds: string[] = [];
  const deleted: string[] = [];
  let cleared = false;

  for (const op of ops) {
    switch (op.op) {
      case "clear":
        deleted.push(...els.map((e) => e.id));
        els = [];
        cleared = true;
        break;
      case "focus":
        if (op.x !== undefined && op.y !== undefined) {
          focus = { x: op.x, y: op.y, w: op.w ?? 640, h: op.h ?? 480 };
        }
        break;
      case "delete":
        if (op.id && !els.some((e) => e.id === op.id)) missedIds.push(op.id);
        else if (op.id) deleted.push(op.id);
        els = els.filter((e) => e.id !== op.id);
        break;
      case "move": {
        if (op.id && !els.some((e) => e.id === op.id)) missedIds.push(op.id);
        els = els.map((e) => {
          if (e.id !== op.id || op.x === undefined || op.y === undefined) return e;
          const dx = op.x - e.x;
          const dy = op.y - e.y;
          const moved = shiftEl(e, dx, dy);
          touched.push(moved);
          return moved;
        });
        break;
      }
      case "resize": {
        if (op.id && !els.some((e) => e.id === op.id)) missedIds.push(op.id);
        els = els.map((e) => {
          if (e.id !== op.id) return e;
          const w = Math.min(1100, Math.max(90, op.w ?? e.w));
          // Width-only resize keeps content-fitted height (refit for the
          // new width); an explicit height is a deliberate size.
          const auto = op.h === undefined && (e.type === "markdown" || e.type === "document" || e.type === "text");
          const resized = {
            ...e,
            w,
            h: auto ? estimateContentHeight(e.type, e.content ?? "", w, e.fontSize) : Math.min(900, Math.max(50, op.h ?? e.h)),
            autoH: auto ? true : false,
          };
          touched.push(resized);
          return resized;
        });
        break;
      }
      case "update": {
        if (op.id && !els.some((e) => e.id === op.id)) missedIds.push(op.id);
        els = els.map((e) => {
          if (e.id !== op.id) return e;
          const content = op.content ?? e.content;
          const refit =
            op.content !== undefined &&
            (e.type === "markdown" || e.type === "document" || e.type === "text");
          const moved =
            op.x !== undefined || op.y !== undefined
              ? shiftEl(e, (op.x ?? e.x) - e.x, (op.y ?? e.y) - e.y)
              : e;
          const updated = {
            ...moved,
            content,
            title: op.title ?? e.title,
            label: op.label ?? e.label,
            color: op.color ?? e.color,
            url: op.url ?? e.url,
            fontSize: op.fontSize ?? e.fontSize,
            w: Math.min(1100, Math.max(90, op.w ?? e.w)),
            ...(refit
              ? { h: estimateContentHeight(e.type, content ?? "", op.w ?? e.w, op.fontSize ?? e.fontSize), autoH: true }
              : op.h !== undefined
                ? { h: op.h, autoH: false }
                : {}),
          };
          touched.push(updated);
          return updated;
        });
        break;
      }
      case "add_markdown":
      case "add_html":
      case "add_document":
      case "add_text":
      case "add_image": {
        const type: ElType =
          op.op === "add_markdown"
            ? "markdown"
            : op.op === "add_html"
              ? "html"
              : op.op === "add_document"
                ? "document"
                : op.op === "add_text"
                  ? "text"
                  : "image";
        const w = Math.min(1100, Math.max(120, op.w ?? (type === "text" ? 300 : 480))); // 落卡上限：再大也不能占满画布困住学生
        // Height follows content, not the AI's guess: markdown/document/
        // text are estimated from the content (DOM measurement refines
        // it after render). HTML keeps the designed height, clamped to
        // a usable range; images keep theirs.
        const autoH = type === "markdown" || type === "document" || type === "text";
        const h = autoH
          ? estimateContentHeight(type, op.content ?? "", w, op.fontSize)
          : type === "html"
            ? Math.min(880, Math.max(320, op.h ?? 500))
            : Math.min(900, Math.max(60, op.h ?? 340));
        const el: BoardEl = {
          id: op.id && !els.some((e) => e.id === op.id) ? op.id : newId(type),
          type,
          x: op.x ?? 0,
          y: op.y ?? 0,
          w,
          h,
          title: op.title,
          content: op.content,
          url: op.url,
          color: op.color,
          fontSize: op.fontSize,
          author: "ai",
          ...(autoH ? { autoH: true } : {}),
        };
        els.push(el);
        added.push(el);
        break;
      }
      case "draw_path": {
        if (!op.points || op.points.length < 2) break;
        const bb = bboxOfPoints(op.points);
        const el: BoardEl = {
          id: op.id && !els.some((e) => e.id === op.id) ? op.id : newId("path"),
          type: "path",
          ...bb,
          points: op.points,
          color: op.color ?? INK,
          label: op.label,
          author: "ai",
        };
        els.push(el);
        added.push(el);
        break;
      }
      case "draw_shape":
      case "annotate": {
        const shape: ShapeKind = op.shape ?? (op.op === "annotate" ? "ellipse" : "rect");
        const x = op.x ?? 0;
        const y = op.y ?? 0;
        const w = op.w ?? Math.abs((op.x2 ?? x + 160) - x);
        const h = op.h ?? Math.abs((op.y2 ?? y + 100) - y);
        const el: BoardEl = {
          id: op.id && !els.some((e) => e.id === op.id) ? op.id : newId("shape"),
          type: "shape",
          x,
          y,
          w: Math.max(6, w),
          h: Math.max(6, h),
          x2: op.x2,
          y2: op.y2,
          shape,
          label: op.label,
          color: op.color ?? (op.op === "annotate" ? RED : INK),
          author: "ai",
        };
        els.push(el);
        added.push(el);
        break;
      }
      default:
        break;
    }
  }

  if (!focus && (added.length || touched.length)) {
    // Reading focus: land on the interactive component first (so the
    // student can start dragging right away), else the first body card;
    // annotate/update-only turns land on what changed, so the camera
    // always ends up on the new content.
    const f =
      added.find((e) => e.type === "html") ??
      added.find((e) => e.type === "markdown" || e.type === "document") ??
      added.find((e) => e.type === "image" || e.type === "text") ??
      touched[0] ??
      added[0];
    if (f) {
      const b = getElementBounds(f);
      focus = { x: b.x - 10, y: b.y - 10, w: b.w + 20, h: Math.min(b.h + 20, 760) };
    }
  }
  return { elements: els, focus, report: { added, touched, deleted, missedIds, cleared } };
}

export function shiftEl(e: BoardEl, dx: number, dy: number): BoardEl {
  return {
    ...e,
    x: e.x + dx,
    y: e.y + dy,
    x2: e.x2 !== undefined ? e.x2 + dx : undefined,
    y2: e.y2 !== undefined ? e.y2 + dy : undefined,
    points: e.points?.map((p) => ({ x: p.x + dx, y: p.y + dy })),
  };
}

const TYPE_LABEL: Record<ElType, string> = {
  markdown: "板书卡片",
  html: "HTML组件",
  text: "便签文字",
  image: "图片",
  document: "文档",
  path: "手绘线条",
  shape: "图形/批注",
};

/** Compact board description the AI sees each turn. */
export function boardSummary(
  elements: BoardEl[],
  view: { x: number; y: number; w: number; h: number },
  selectedId?: string | null,
): string {
  const lines = [
    `当前视图范围：x ${Math.round(view.x)}~${Math.round(view.x + view.w)}，y ${Math.round(view.y)}~${Math.round(view.y + view.h)}（白板坐标）`,
    "下面是白板当前完整状态（学生刚填/刚改/刚选的内容都在里面，以这里为准，不要凭对话记忆猜）：",
  ];
  if (!elements.length) {
    lines.push("白板是空的，第一份板书建议放在 x=40,y=40 附近。");
    return lines.join("\n");
  }
  lines.push(`已有 ${elements.length} 个元素：`);
  // 预算优先给选中元素和互动组件最新状态，正文按剩余预算分配，
  // 免得前面长卡把后面刚填的答案挤出上下文。
  const ordered = [...elements].sort((a, b) => {
    const rank = (e: BoardEl) => (selectedId === e.id ? 0 : e.type === "html" && e.state ? 1 : e.type === "html" ? 2 : 3);
    return rank(a) - rank(b);
  });
  let budget = 26000;
  const bodyLines: string[] = [];
  for (const e of ordered) {
    const head = `- id=${e.id} ${TYPE_LABEL[e.type]}${e.shape ? `(${e.shape})` : ""} 位置(${Math.round(e.x)},${Math.round(e.y)}) 大小${Math.round(e.w)}x${Math.round(e.h)} ${e.author === "user" ? "[用户批注/上传的]" : "[AI之前放的]"}${selectedId === e.id ? " [学生当前选中]" : ""}${e.title ? ` 《${e.title}》` : ""}`;
    lines.push(head);
    budget -= head.length;
    if (e.type === "html") {
      if (e.state) {
        let stateText = e.state;
        try {
          const parsed = JSON.parse(e.state) as { fields?: unknown; actions?: unknown; custom?: unknown };
          const fields = Array.isArray(parsed.fields) ? parsed.fields.map((f) =>
            f && typeof f === "object" ? `${String((f as Record<string, unknown>).label ?? "")} = ${(f as Record<string, unknown>).checked !== undefined ? ((f as Record<string, unknown>).checked ? "已选" : "未选") : String((f as Record<string, unknown>).value ?? "（空）")}` : String(f)) : [];
          stateText = [...fields, ...(Array.isArray(parsed.actions) ? parsed.actions.map(String) : []), ...(parsed.custom !== undefined ? [`custom: ${typeof parsed.custom === "string" ? parsed.custom.slice(0, 1500) : JSON.stringify(parsed.custom).slice(0, 1500)}`] : [])].join("；");
        } catch { stateText = e.state.slice(0, 3000); }
        const st = `  ★学生在这个组件里的最新状态（填的答案/选的选项/滑杆位置/点了什么）：${stateText.slice(0, 4000)}`;
        lines.push(st); budget -= st.length;
      } else lines.push("  （这个组件还没回传学生状态；学生可能还没操作，或是老组件）");
      const visible = (e.content ?? "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 700);
      if (visible) bodyLines.push(`  [${e.id}] 组件里写给学生看的文字：${visible}`);
    } else if (e.content) {
      bodyLines.push(`  [${e.id}] 内容：${e.content.slice(0, 2400)}`);
    } else if (e.label) {
      bodyLines.push(`  [${e.id}] 标注文字：${e.label.slice(0, 500)}`);
    }
    if (e.type === "image") lines.push("  （图片元素，学生发到对话或圈选时你才能看到图本身）");
  }
  for (const bl of bodyLines) {
    if (budget <= 0) { lines.push("  （其余元素正文因长度省略，元素清单和互动状态在上面）"); break; }
    lines.push(bl.slice(0, Math.max(0, budget)));
    budget -= bl.length;
  }
  const right = Math.max(...elements.map((e) => e.x + e.w));
  const bottom = Math.max(...elements.map((e) => e.y + e.h));
  lines.push(`已有内容最右到 x=${Math.round(right)}，最下到 y=${Math.round(bottom)}，新内容避开重叠。删改已有卡片用上面真实 id 的 update/delete，不要重贴一张新的。`);
  return lines.join("\n").slice(0, 30000);
}

/** Describe a user annotation + what it overlaps, for "问 AI 这里". */
export function focusContext(el: BoardEl, elements: BoardEl[]): string {
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  const overlapped = elements.filter(
    (e) =>
      e.id !== el.id &&
      e.x < el.x + el.w &&
      e.x + e.w > el.x &&
      e.y < el.y + el.h &&
      e.y + e.h > el.y,
  );
  const near = elements
    .filter((e) => e.id !== el.id && !overlapped.includes(e))
    .sort(
      (a, b) =>
        Math.hypot(a.x + a.w / 2 - cx, a.y + a.h / 2 - cy) -
        Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy),
    )
    .slice(0, 2);
  const describe = (e: BoardEl) =>
    `- id=${e.id} ${TYPE_LABEL[e.type]} 位置(${Math.round(e.x)},${Math.round(e.y)}) ${e.title ? `《${e.title}》` : ""}${(e.content ?? e.label ?? "").replace(/\s+/g, " ").slice(0, 600)}`;
  const parts = [
    `学生${el.author === "user" ? "亲手" : ""}圈选/指向了白板上的一个${TYPE_LABEL[el.type]}${el.shape ? `(${el.shape})` : ""}，位置(${Math.round(el.x)},${Math.round(el.y)})，大小${Math.round(el.w)}x${Math.round(el.h)}${el.label ? `，标注文字：「${el.label}」` : ""}${el.content ? `，内容：「${el.content.slice(0, 3000)}」` : ""}。`,
  ];
  if (overlapped.length) parts.push(`被圈住/重叠的内容有：\n${overlapped.map(describe).join("\n")}`);
  if (near.length) parts.push(`附近的内容有：\n${near.map(describe).join("\n")}`);
  parts.push("请聚焦学生圈的这一处讲解，并在这一处附近用 annotate 批注。学生要求删改这一处时，直接 update/delete 对应 id，不要另贴一张新的了事。");
  return parts.join("\n").slice(0, 5800);
}
