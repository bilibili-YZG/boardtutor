// Web research for the AI teacher: look up text material and find real
// images, with no API key. Runs both on the server (actions.ts) and in the
// browser (static build, inlined by static-src/sync.mjs), so it only uses
// fetch and keeps to CORS-friendly public endpoints:
// - text: Wikipedia (zh first, en as fallback) intro extracts
// - images: Wikimedia Commons (free-licensed, hotlink-safe thumbnails),
//   Openverse as a fallback
// Everything is best effort: a failing source is skipped, never thrown.

export type SearchKind = "web" | "image";
export interface SearchReq { kind: SearchKind; q: string }

const TIMEOUT_MS = 9000;
const MAX_REQS = 3;

async function getJson(url: string): Promise<any | null> {
  // Commons search intermittently answers 200 + cirrussearch-too-busy;
  // one short retry usually lands. Other failures just degrade.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      const data = await res.json();
      if (data?.error && attempt === 0) { await new Promise((r) => setTimeout(r, 1200)); continue; }
      return data?.error ? null : data;
    } catch {
      return null;
    }
  }
  return null;
}

function stripHtml(s: unknown, max = 80): string {
  return String(s ?? "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim().slice(0, max);
}

function hasCjk(s: string): boolean {
  return /[\u3400-\u9fff]/.test(s);
}

async function wikiExtracts(lang: "zh" | "en", q: string): Promise<string[]> {
  const url = `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&redirects=1&generator=search`
    + `&gsrsearch=${encodeURIComponent(q)}&gsrlimit=3&prop=extracts|info&exintro=1&explaintext=1&exchars=650&inprop=url`;
  const data = await getJson(url);
  const pages = data?.query?.pages ? (Object.values(data.query.pages) as any[]) : [];
  pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return pages
    .filter((p) => p?.extract)
    .map((p) => `《${stripHtml(p.title, 60)}》（${lang === "zh" ? "中文" : "英文"}维基百科 ${p.fullurl ?? ""}）：${String(p.extract).replace(/\s+/g, " ").trim()}`);
}

async function searchWeb(q: string): Promise<string[]> {
  let out = await wikiExtracts(hasCjk(q) ? "zh" : "en", q);
  if (!out.length) out = await wikiExtracts(hasCjk(q) ? "en" : "zh", q);
  return out;
}

interface ImageHit { title: string; url: string; w?: number; h?: number; license: string; author: string; page: string; source: string }

async function commonsImages(q: string): Promise<ImageHit[]> {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6`
    + `&gsrsearch=${encodeURIComponent(q + " filetype:bitmap|drawing")}&gsrlimit=8&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=900`;
  const data = await getJson(url);
  const pages = data?.query?.pages ? (Object.values(data.query.pages) as any[]) : [];
  pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const hits: ImageHit[] = [];
  for (const p of pages) {
    const info = p?.imageinfo?.[0];
    if (!info?.thumburl || !/^image\/(jpeg|png|gif|webp|svg)/.test(info.mime ?? "")) continue;
    if ((info.width ?? 0) < 300) continue;
    const meta = info.extmetadata ?? {};
    const scale = info.width && info.thumbwidth ? info.thumbwidth / info.width : 1;
    hits.push({
      title: stripHtml(String(p.title ?? "").replace(/^File:/, ""), 70),
      url: info.thumburl,
      w: info.thumbwidth ?? info.width,
      h: info.thumbheight ?? (info.height ? Math.round(info.height * scale) : undefined),
      license: stripHtml(meta.LicenseShortName?.value, 24) || "见来源页",
      author: stripHtml(meta.Artist?.value, 30) || "未知",
      page: info.descriptionurl ?? "",
      source: "Wikimedia Commons",
    });
    if (hits.length >= 4) break;
  }
  return hits;
}

async function openverseImages(q: string): Promise<ImageHit[]> {
  const data = await getJson(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=5&mature=false`);
  const rows: any[] = Array.isArray(data?.results) ? data.results : [];
  return rows
    .filter((r) => typeof r?.thumbnail === "string" && r.thumbnail.startsWith("https://"))
    .slice(0, 4)
    .map((r) => ({
      title: stripHtml(r.title, 70) || "（无标题）",
      url: r.thumbnail,
      w: r.width && r.height ? 600 : undefined,
      h: r.width && r.height ? Math.round((600 * r.height) / r.width) : undefined,
      license: `${String(r.license ?? "").toUpperCase()} ${r.license_version ?? ""}`.trim() || "见来源页",
      author: stripHtml(r.creator, 30) || "未知",
      page: r.foreign_landing_url ?? "",
      source: `Openverse/${stripHtml(r.source, 20)}`,
    }));
}

async function searchImages(q: string): Promise<string[]> {
  let hits = await commonsImages(q);
  if (hits.length < 2) hits = hits.concat(await openverseImages(q));
  return hits.map(
    (h) => `${h.title}｜图片地址（add_image 的 url 就填这个）：${h.url}｜尺寸 ${h.w ?? "?"}×${h.h ?? "?"}｜许可 ${h.license}｜作者 ${h.author}｜来源 ${h.source} ${h.page}`,
  );
}

/** Run up to 3 searches in parallel and format the results as a block the
 * model reads on its next turn. Never throws. */
export async function runSearches(reqs: SearchReq[]): Promise<string> {
  const list = reqs
    .map((r) => ({ kind: r.kind === "image" ? ("image" as const) : ("web" as const), q: String(r.q ?? "").trim().slice(0, 100) }))
    .filter((r) => r.q)
    .slice(0, MAX_REQS);
  if (!list.length) return "（没有有效的检索词）";
  const blocks = await Promise.all(
    list.map(async (r) => {
      let lines: string[] = [];
      try {
        lines = r.kind === "image" ? await searchImages(r.q) : await searchWeb(r.q);
      } catch { /* best effort */ }
      const head = `■ ${r.kind === "image" ? "找图" : "查资料"}「${r.q}」`;
      if (!lines.length) return `${head}\n没有检索到结果（可能是网络不通或关键词太冷门）。如实告诉学生没查到，再凭你自己的知识回答，并说明这部分不是查到的。`;
      return `${head}\n${lines.map((l, i) => `[${r.kind === "image" ? "图" : "文"}${i + 1}] ${l}`).join("\n")}`;
    }),
  );
  return blocks.join("\n\n").slice(0, 7000);
}
