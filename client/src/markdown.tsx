// Mini markdown + TeX-subset renderer. Everything renders as React nodes —
// no raw HTML injection from AI/user content.

import type { ReactNode } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";

function Tex({ src, display }: { src: string; display?: boolean }) {
  let html = "";
  try {
    html = katex.renderToString(src.slice(0, 4000), { displayMode: !!display, throwOnError: false, strict: false, trust: false, maxExpand: 200 });
  } catch {
    return <span className="font-serif italic">{renderTex(src)}</span>;
  }
  return (
    <span
      className={display ? "my-1 block overflow-x-auto text-center" : undefined}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

const TEX_SYMBOLS: Record<string, string> = {
  times: "×", div: "÷", cdot: "·", pm: "±", mp: "∓", le: "≤", leq: "≤",
  ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", propto: "∝",
  pi: "π", alpha: "α", beta: "β", gamma: "γ", delta: "δ", Delta: "Δ",
  theta: "θ", lambda: "λ", mu: "μ", sigma: "σ", omega: "ω", phi: "φ",
  infty: "∞", sum: "Σ", prod: "Π", int: "∫", partial: "∂", nabla: "∇",
  to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒", iff: "⇔",
  in: "∈", notin: "∉", subset: "⊂", cup: "∪", cap: "∩", emptyset: "∅",
  angle: "∠", triangle: "△", perp: "⊥", parallel: "∥", sim: "∼",
  sin: "sin", cos: "cos", tan: "tan", log: "log", ln: "ln", lim: "lim",
  max: "max", min: "min", deg: "°", circ: "∘", prime: "′",
  forall: "∀", exists: "∃", therefore: "∴", because: "∵",
  left: "", right: "", big: "", Big: "", displaystyle: "", textstyle: "",
  quad: " ", qquad: "  ", cdots: "⋯", ldots: "…", dots: "…",
};

let keySeq = 0;
const k = () => `t${keySeq++}`;

/** Render a TeX-ish string: \frac{a}{b}, \sqrt{x}, x^{2}, a_{n}, symbols. */
export function renderTex(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  let buf = "";
  const flush = () => {
    if (buf) {
      out.push(<span key={k()}>{buf}</span>);
      buf = "";
    }
  };
  const readGroup = (): string => {
    // src[i] is '{' or a single token
    if (src[i] === "{") {
      let depth = 0;
      const start = i;
      while (i < src.length) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") {
          depth--;
          if (depth === 0) {
            const inner = src.slice(start + 1, i);
            i++;
            return inner;
          }
        }
        i++;
      }
      return src.slice(start + 1);
    }
    const ch = src[i] ?? "";
    i++;
    return ch;
  };

  while (i < src.length) {
    const ch = src[i] ?? "";
    if (ch === "\\") {
      const m = /^\\([a-zA-Z]+)/.exec(src.slice(i));
      if (m) {
        const name = m[1] ?? "";
        i += m[0].length;
        if (name === "frac" || name === "dfrac" || name === "tfrac") {
          flush();
          const num = readGroup();
          const den = readGroup();
          out.push(
            <span key={k()} className="mx-0.5 inline-flex flex-col items-center align-middle leading-tight">
              <span className="border-b border-current px-1 text-[0.85em]">{renderTex(num)}</span>
              <span className="px-1 text-[0.85em]">{renderTex(den)}</span>
            </span>,
          );
        } else if (name === "sqrt") {
          flush();
          const inner = readGroup();
          out.push(
            <span key={k()}>
              √<span className="border-t border-current px-0.5">{renderTex(inner)}</span>
            </span>,
          );
        } else if (name === "text" || name === "mathrm" || name === "mathbf" || name === "vec") {
          flush();
          const inner = readGroup();
          out.push(
            <span key={k()} className={name === "mathbf" ? "font-bold" : undefined}>
              {inner}
              {name === "vec" ? "⃗" : ""}
            </span>,
          );
        } else if (name in TEX_SYMBOLS) {
          buf += TEX_SYMBOLS[name];
        } else {
          buf += name;
        }
        continue;
      }
      // escaped char like \{ \, \;
      const next = src[i + 1] ?? "";
      if (next === "," || next === ";" || next === " ") buf += " ";
      else buf += next;
      i += 2;
      continue;
    }
    if (ch === "^" || ch === "_") {
      flush();
      i++;
      const inner = readGroup();
      out.push(
        ch === "^" ? (
          <sup key={k()} className="text-[0.75em]">{renderTex(inner)}</sup>
        ) : (
          <sub key={k()} className="text-[0.75em]">{renderTex(inner)}</sub>
        ),
      );
      continue;
    }
    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

function renderInline(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  // Tokenize: $$..$$, $..$, **bold**, *italic*, `code`, ==highlight==, [text](url)
  const re =
    /\$\$([^$]+)\$\$|\$([^$\n]+)\$|\*\*([^*]+)\*\*|\*([^*\n]+)\*|`([^`]+)`|==([^=]+)==|\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) out.push(<span key={k()}>{src.slice(last, m.index)}</span>);
    if (m[1] !== undefined || m[2] !== undefined) {
      out.push(<Tex key={k()} src={m[1] ?? m[2] ?? ""} display={m[1] !== undefined} />);
    } else if (m[3] !== undefined) {
      out.push(<strong key={k()}>{renderInline(m[3])}</strong>);
    } else if (m[4] !== undefined) {
      out.push(<em key={k()}>{renderInline(m[4])}</em>);
    } else if (m[5] !== undefined) {
      out.push(
        <code key={k()} className="rounded bg-black/8 px-1 py-0.5 font-mono text-[0.88em] dark:bg-white/12">
          {m[5]}
        </code>,
      );
    } else if (m[6] !== undefined) {
      out.push(
        <mark key={k()} className="rounded-sm bg-[#ffe58a] px-0.5 text-inherit">
          {renderInline(m[6])}
        </mark>,
      );
    } else if (m[7] !== undefined && m[8] !== undefined) {
      out.push(
        <a key={k()} href={m[8]} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
          {m[7]}
        </a>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(<span key={k()}>{src.slice(last)}</span>);
  return out;
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trim().startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        buf.push(lines[i] ?? "");
        i++;
      }
      i++;
      blocks.push(
        <pre key={k()} className="my-2 overflow-x-auto rounded-lg bg-black/6 p-3 font-mono text-[0.85em] leading-relaxed dark:bg-white/8">
          {buf.join("\n")}
        </pre>,
      );
      continue;
    }
    if (line.trim().startsWith("$$")) {
      const buf: string[] = [line.trim().replace(/^\$\$/, "")];
      if (!line.trim().endsWith("$$") || line.trim() === "$$") {
        i++;
        while (i < lines.length && !(lines[i] ?? "").includes("$$")) {
          buf.push(lines[i] ?? "");
          i++;
        }
        if (i < lines.length) buf.push((lines[i] ?? "").replace(/\$\$.*$/, ""));
      }
      i++;
      blocks.push(
        <div key={k()} className="my-2">
          <Tex src={buf.join(" ").replace(/\$\$$/, "").trim()} display />
        </div>,
      );
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = (heading[1] ?? "#").length;
      const sizes = ["text-[1.35em] font-bold", "text-[1.18em] font-bold", "text-[1.05em] font-semibold", "font-semibold"];
      blocks.push(
        <div key={k()} className={`mt-3 mb-1.5 first:mt-0 ${sizes[level - 1] ?? sizes[3]}`}>
          {renderInline(heading[2] ?? "")}
        </div>,
      );
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push(<hr key={k()} className="my-3 border-[var(--border)]" />);
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? "")) {
      const splitRow = (r: string) =>
        r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? "")) {
        rows.push(splitRow(lines[i] ?? ""));
        i++;
      }
      blocks.push(
        <div key={k()} className="my-2 overflow-x-auto">
          <table className="border-collapse text-[0.92em]">
            <thead>
              <tr>
                {head.map((c, ci) => (
                  <th key={ci} className="border border-[var(--border)] bg-black/4 px-2 py-1 text-left dark:bg-white/6">
                    {renderInline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci} className="border border-[var(--border)] px-2 py-1">
                      {renderInline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.、)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.、)]\s+/.test(line);
      const items: string[] = [];
      while (
        i < lines.length &&
        (/^\s*[-*+]\s+/.test(lines[i] ?? "") || /^\s*\d+[.、)]\s+/.test(lines[i] ?? ""))
      ) {
        items.push((lines[i] ?? "").replace(/^\s*(?:[-*+]|\d+[.、)])\s+/, ""));
        i++;
      }
      const ListTag = ordered ? "ol" : "ul";
      blocks.push(
        <ListTag key={k()} className={`my-1.5 space-y-1 pl-5 ${ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((item, ii) => (
            <li key={ii}>{renderInline(item)}</li>
          ))}
        </ListTag>,
      );
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? "")) {
        buf.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={k()} className="my-2 border-l-3 border-[var(--accent)] pl-3 opacity-85">
          {renderInline(buf.join(" "))}
        </blockquote>,
      );
      continue;
    }
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() &&
      !/^(#{1,4}\s|\s*[-*+]\s|\s*\d+[.、)]\s|\s*>|```|\$\$)/.test(lines[i] ?? "")
    ) {
      buf.push(lines[i] ?? "");
      i++;
    }
    blocks.push(
      <p key={k()} className="my-1.5 leading-relaxed first:mt-0">
        {buf.map((l, li) => (
          <span key={li}>
            {li > 0 && <br />}
            {renderInline(l)}
          </span>
        ))}
      </p>,
    );
  }
  return <div className={className}>{blocks}</div>;
}
