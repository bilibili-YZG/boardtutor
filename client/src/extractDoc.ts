// PDF / DOCX 客户端文本提取（动态加载解析库，不撑首屏包）。
// 扫描版 PDF 没文本层时明确报错，建议拍照发图。
export const DOC_TEXT_CAP = 30000;
export const DOC_FILE_CAP = 25 * 1024 * 1024;
const PDF_PAGE_CAP = 80;
function checkSize(file: File) {
  if (file.size > DOC_FILE_CAP) throw new Error(`文件太大了（${(file.size / 1048576).toFixed(1)}MB），上限 25MB。拆开或截图发图片试试。`);
}

export interface ExtractResult { text: string; truncated: boolean; pages?: number }

function cap(text: string): ExtractResult {
  const t = text.replace(/\n{3,}/g, "\n\n").trim();
  return { text: t.slice(0, DOC_TEXT_CAP), truncated: t.length > DOC_TEXT_CAP };
}

export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}
export function isDocxFile(file: File): boolean {
  return file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || /\.docx$/i.test(file.name);
}

export async function extractPdfText(file: File): Promise<ExtractResult> {
  checkSize(file);
  const pdfjs = await import("pdfjs-dist");
  if (typeof location !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs/pdf.worker.min.mjs", location.href).href;
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const base = typeof location !== "undefined" ? new URL("pdfjs/", location.href).href : undefined;
  const doc = await pdfjs.getDocument({ data, cMapUrl: base ? `${base}cmaps/` : undefined, cMapPacked: true, standardFontDataUrl: base ? `${base}standard_fonts/` : undefined }).promise;
  const parts: string[] = [];
  let total = 0;
  let stoppedEarly = false;
  try {
    const lastPage = Math.min(doc.numPages, PDF_PAGE_CAP);
    if (doc.numPages > PDF_PAGE_CAP) stoppedEarly = true;
    for (let p = 1; p <= lastPage; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      let line = "";
      for (const item of tc.items as { str?: string; hasEOL?: boolean }[]) {
        line += item.str ?? "";
        if (item.hasEOL) { parts.push(line); total += line.length + 1; line = ""; }
      }
      if (line) { parts.push(line); total += line.length + 1; }
      parts.push("");
      page.cleanup();
      if (total > DOC_TEXT_CAP * 1.5) { stoppedEarly = true; break; }
    }
  } finally {
    await doc.destroy().catch(() => undefined);
  }
  const capped = cap(parts.join("\n"));
  const result = { ...capped, truncated: capped.truncated || stoppedEarly };
  if (!result.text) {
    throw new Error("这个 PDF 提取不到文字，可能是扫描版/图片版。建议拍照或截图发图片，我能看图讲题。");
  }
  return { ...result, pages: doc.numPages };
}

export async function extractDocxText(file: File): Promise<ExtractResult> {
  checkSize(file);
  const mammoth = (await import("mammoth/mammoth.browser")).default;
  const arrayBuffer = await file.arrayBuffer();
  const { value } = await mammoth.extractRawText({ arrayBuffer });
  const result = cap(value ?? "");
  if (!result.text) throw new Error("这个 DOCX 里没提取到文字，检查一下文件内容，或截图发图片。");
  return result;
}

export async function extractDocText(file: File): Promise<ExtractResult> {
  checkSize(file);
  if (isPdfFile(file)) return extractPdfText(file);
  if (isDocxFile(file)) return extractDocxText(file);
  const text = await file.text();
  return cap(text);
}
