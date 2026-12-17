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
  author: "ai" | "user";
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
  let x=Infinity,y=Infinity,x2=-Infinity,y2=-Infinity;
  for(const p of points){x=Math.min(x,p.x);y=Math.min(y,p.y);x2=Math.max(x2,p.x);y2=Math.max(y2,p.y);}
  return { x, y, w: Math.max(8, x2-x), h: Math.max(8, y2-y) };
}
export function getElementBounds(e: BoardEl){const xs=[e.x,e.x+e.w,e.x2??e.x],ys=[e.y,e.y+e.h,e.y2??e.y];const x=Math.min(...xs),y=Math.min(...ys);return{x,y,w:Math.max(6,Math.max(...xs)-x),h:Math.max(6,Math.max(...ys)-y)};}

/** Apply AI board ops. Returns new elements plus an optional camera focus rect. */
export function applyOps(
  elements: BoardEl[],
  ops: BoardOp[],
): { elements: BoardEl[]; focus: { x: number; y: number; w: number; h: number } | null } {
  let els = [...elements];
  let focus: { x: number; y: number; w: number; h: number } | null = null;
  const added: BoardEl[] = [];

  for (const op of ops) {
    switch (op.op) {
      case "clear":
        els = [];
        break;
      case "focus":
        if (op.x !== undefined && op.y !== undefined) {
          focus = { x: op.x, y: op.y, w: op.w ?? 640, h: op.h ?? 480 };
        }
        break;
      case "delete":
        els = els.filter((e) => e.id !== op.id);
        break;
      case "move":
        els = els.map((e) => {
          if (e.id !== op.id || op.x === undefined || op.y === undefined) return e;
          const dx = op.x - e.x;
          const dy = op.y - e.y;
          return shiftEl(e, dx, dy);
        });
        break;
      case "resize":
        els = els.map((e) =>
          e.id === op.id ? { ...e, w: op.w ?? e.w, h: op.h ?? e.h } : e,
        );
        break;
      case "update":
        els = els.map((e) =>
          e.id === op.id
            ? {
                ...e,
                content: op.content ?? e.content,
                title: op.title ?? e.title,
                label: op.label ?? e.label,
                color: op.color ?? e.color,
              }
            : e,
        );
        break;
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
        const el: BoardEl = {
          id: op.id && !els.some((e) => e.id === op.id) ? op.id : newId(type),
          type,
          x: op.x ?? 0,
          y: op.y ?? 0,
          w: op.w ?? (type === "text" ? 300 : 480),
          h: op.h ?? (type === "text" ? 60 : 340),
          title: op.title,
          content: op.content,
          url: op.url,
          color: op.color,
          fontSize: op.fontSize,
          author: "ai",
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

  if (!focus && added.length) { const f=added.find(e=>e.type==="html")??added.find(e=>e.type==="markdown"||e.type==="document")??added[0]!; focus={x:f.x-24,y:f.y-24,w:f.w+48,h:Math.min(f.h+48,720)}; }
  return { elements: els, focus };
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
export function boardSummary(elements: BoardEl[], view: { x: number; y: number; w: number; h: number }): string {
  const lines = [
    `当前视图范围：x ${Math.round(view.x)}~${Math.round(view.x + view.w)}，y ${Math.round(view.y)}~${Math.round(view.y + view.h)}（白板坐标）`,
  ];
  if (!elements.length) {
    lines.push("白板是空的，第一份板书建议放在 x=40,y=40 附近。");
    return lines.join("\n");
  }
  lines.push(`已有 ${elements.length} 个元素：`);
  for (const e of elements.slice(-60)) {
    const excerpt = (e.title ? `《${e.title}》` : "") + (e.content ?? e.label ?? "").replace(/\s+/g, " ").slice(0, 140);
    lines.push(
      `- id=${e.id} ${TYPE_LABEL[e.type]}${e.shape ? `(${e.shape})` : ""} 位置(${Math.round(e.x)},${Math.round(e.y)}) 大小${Math.round(e.w)}x${Math.round(e.h)} ${e.author === "user" ? "[用户批注/上传的]" : "[AI之前放的]"} ${excerpt}`,
    );
  }
  const right = Math.max(...elements.map((e) => e.x + e.w));
  const bottom = Math.max(...elements.map((e) => e.y + e.h));
  lines.push(`已有内容最右到 x=${Math.round(right)}，最下到 y=${Math.round(bottom)}，新内容避开重叠。`);
  return lines.join("\n").slice(0, 18000);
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
    `学生${el.author === "user" ? "亲手" : ""}圈选/指向了白板上的一个${TYPE_LABEL[el.type]}${el.shape ? `(${el.shape})` : ""}，位置(${Math.round(el.x)},${Math.round(el.y)})，大小${Math.round(el.w)}x${Math.round(el.h)}${el.label ? `，标注文字：「${el.label}」` : ""}${el.content ? `，内容：「${el.content.slice(0, 600)}」` : ""}。`,
  ];
  if (overlapped.length) parts.push(`被圈住/重叠的内容有：\n${overlapped.map(describe).join("\n")}`);
  if (near.length) parts.push(`附近的内容有：\n${near.map(describe).join("\n")}`);
  parts.push("请聚焦学生圈的这一处讲解，并在这一处附近用 annotate 批注。");
  return parts.join("\n");
}
