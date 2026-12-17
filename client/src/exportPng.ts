// Export a board to a PNG by drawing elements onto a canvas.
// Cards render as paper rectangles with title + plain-text lines; shapes and
// strokes draw as vectors; images are drawn when CORS/taint allows.

import type { BoardEl } from "./board";

function stripMd(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, "[代码]")
    .replace(/[#>*`]/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\$([^$]+)\$/g, "$1")
    .trim();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    if (!para) {
      lines.push("");
      continue;
    }
    let cur = "";
    for (const ch of para) {
      if (ctx.measureText(cur + ch).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    lines.push(cur);
  }
  return lines;
}

export interface BoardRect { x: number; y: number; w: number; h: number }

async function renderCanvas(elements: BoardEl[], rect?: BoardRect): Promise<HTMLCanvasElement> {
  const pad = 60;
  const els = elements.length ? elements : [];
  const minX = rect ? rect.x : els.length ? Math.min(...els.map((e) => e.x)) - pad : 0;
  const minY = rect ? rect.y : els.length ? Math.min(...els.map((e) => e.y)) - pad : 0;
  const maxX = rect ? rect.x + rect.w : els.length ? Math.max(...els.map((e) => e.x + e.w)) + pad : 960;
  const maxY = rect ? rect.y + rect.h : els.length ? Math.max(...els.map((e) => e.y + e.h)) + pad : 640;
  const bw = Math.max(320, maxX - minX);
  const bh = Math.max(240, maxY - minY);
  const scale = Math.min(2, 2600 / bw, 2600 / bh);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bw * scale);
  canvas.height = Math.round(bh * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持画布导出");
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);

  // paper + dots
  ctx.fillStyle = "#f7f5ef";
  ctx.fillRect(minX, minY, bw, bh);
  ctx.fillStyle = "#d8d2c0";
  for (let x = Math.floor(minX / 28) * 28; x < maxX; x += 28) {
    for (let y = Math.floor(minY / 28) * 28; y < maxY; y += 28) {
      ctx.beginPath();
      ctx.arc(x, y, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const loadImage = (url: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });

  for (const el of els) {
    const color = el.color ?? (el.author === "user" ? "#d64541" : "#1e3a5f");
    if (el.type === "path" && el.points?.length) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      el.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      continue;
    }
    if (el.type === "shape") {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      if (el.shape === "ellipse") {
        ctx.ellipse(el.x + el.w / 2, el.y + el.h / 2, el.w / 2, el.h / 2, 0, 0, Math.PI * 2);
      } else if (el.shape === "rect") {
        ctx.rect(el.x, el.y, el.w, el.h);
      } else if (el.shape === "underline") {
        ctx.moveTo(el.x, el.y + el.h);
        ctx.lineTo(el.x + el.w, el.y + el.h);
      } else {
        const x2 = el.x2 ?? el.x + el.w;
        const y2 = el.y2 ?? el.y + el.h;
        ctx.moveTo(el.x, el.y);
        ctx.lineTo(x2, y2);
        if (el.shape === "arrow") {
          const ang = Math.atan2(y2 - el.y, x2 - el.x);
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - 14 * Math.cos(ang - 0.42), y2 - 14 * Math.sin(ang - 0.42));
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - 14 * Math.cos(ang + 0.42), y2 - 14 * Math.sin(ang + 0.42));
        }
      }
      ctx.stroke();
      if (el.label) {
        ctx.fillStyle = color;
        ctx.font = "600 17px KaiTi, STKaiti, serif";
        ctx.fillText(el.label, el.x, el.y - 8);
      }
      continue;
    }
    if (el.type === "text") {
      ctx.fillStyle = color;
      ctx.font = `${el.fontSize ?? 20}px KaiTi, STKaiti, serif`;
      const lines = wrapText(ctx, el.content ?? "", el.w);
      lines.forEach((l, i) => ctx.fillText(l, el.x, el.y + (el.fontSize ?? 20) * 1.25 * (i + 1)));
      continue;
    }
    // card-like: markdown / document / html / image
    ctx.fillStyle = "#fffef9";
    ctx.strokeStyle = el.author === "user" ? "#e5a09d" : "#d9d4c5";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(el.x, el.y, el.w, el.h, 12);
    ctx.fill();
    ctx.stroke();
    // source badge
    ctx.fillStyle = el.author === "user" ? "#d64541" : "#1e3a5f";
    ctx.font = "700 12px sans-serif";
    ctx.fillText(el.author === "user" ? "我" : "AI", el.x + 12, el.y + 22);
    let cursorY = el.y + 24;
    if (el.title) {
      ctx.fillStyle = "#23272e";
      ctx.font = "700 19px KaiTi, STKaiti, serif";
      ctx.fillText(el.title, el.x + 44, cursorY);
      cursorY += 12;
    }
    if (el.type === "image" && el.url) {
      const img = await loadImage(el.url);
      if (img) {
        try {
          ctx.drawImage(img, el.x + 10, cursorY + 6, el.w - 20, el.h - (cursorY - el.y) - 16);
        } catch {
          // tainted image: leave the card blank rather than failing export
        }
      }
      continue;
    }
    const body =
      el.type === "html" ? "[HTML 交互组件，导出图里不渲染]" : stripMd(el.content ?? "");
    ctx.fillStyle = "#2b2f36";
    ctx.font = "16px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    const lines = wrapText(ctx, body, el.w - 28);
    const maxLines = Math.floor((el.y + el.h - cursorY - 14) / 24);
    lines.slice(0, Math.max(0, maxLines)).forEach((l, i) => {
      ctx.fillText(l, el.x + 14, cursorY + 24 * (i + 1));
    });
  }

  return canvas;
}

export async function exportBoardPng(elements: BoardEl[], name: string): Promise<void> {
  const canvas = await renderCanvas(elements);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG 生成失败");
  downloadBlob(blob, `${name || "白板"}.png`);
}

/** Screenshot a board region (or whole board) as an image attachment for the AI. */
export async function captureBoardImage(
  elements: BoardEl[],
  rect?: BoardRect,
): Promise<{ dataBase64: string; mimeType: string; previewUrl: string }> {
  const canvas = await renderCanvas(elements, rect);
  const previewUrl = canvas.toDataURL("image/png");
  return { dataBase64: previewUrl.split(",")[1] ?? "", mimeType: "image/png", previewUrl };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
