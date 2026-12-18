import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight, BookmarkPlus, BookOpenCheck, Camera as CameraIcon, Check, Circle, CircleStop,
  ClipboardCheck, Copy, Crop, Download, Eraser, FileUp, GraduationCap, Hand, History,
  ImagePlus, Layers, Maximize, Mic, MicOff, MousePointer2, Paperclip, PenLine,
  Pencil, Play, Plus, Send, Settings, Sparkles, Square, Trash2, Type, Upload,
  Volume2, VolumeX, X, ZoomIn, ZoomOut, Minimize, LayoutGrid, MessageSquareText, Smartphone, ChevronRight, ChevronUp, MousePointerClick, MoreHorizontal, Scan,
} from "lucide-react";
import { api, HAS_BUILTIN_MODEL } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import {
  applyOps, boardSummary, focusContext, newId, shiftEl, INK, RED,
  validateLanding, wantsInteractive, wantsBoard, wantsEdit, estimateContentHeight, CARD_HEADER_H, MAX_AUTO_H,
  type BoardEl, type BoardOp, type Camera, type Pt, type LandingReport,
} from "./board";
import { Markdown } from "./markdown";
import { captureBoardImage, downloadBlob, exportBoardPng } from "./exportPng";
import { extractDocText } from "./extractDoc";

interface BoardState { id: number; name: string; elements: BoardEl[]; camera: Camera }
interface ChatMsg { id: string; role: "user" | "assistant"; content: string; imageUrls: string[] }
interface Settings {
  mode: "builtin" | "custom"; baseUrl: string; apiKey: string; model: string;
  temperature: number; autoSpeak: boolean; voiceRate: number;
  theme: "system" | "light" | "dark";
}
type Attachment =
  | { kind: "image"; name: string; dataBase64: string; mimeType: string; previewUrl: string; blobKey?: string }
  | { kind: "doc"; name: string; text: string };
interface StagedFile { id: string; sessionId?: number; name: string; kind: "image" | "doc"; status: "parsing" | "ready" | "error"; error?: string; truncated?: boolean; selected: boolean; att?: Attachment }
type Tool = "select" | "pan" | "pen" | "ellipse" | "rect" | "arrow" | "text" | "eraser" | "crop";
type Layer = "all" | "ai" | "user";
type Panel = null | "settings" | "mistakes" | "history" | "transfer" | "saveMistake";
type PortraitLayout = "drawer" | "split" | "floating" | "columns" | "focus" | "conversation";
const LAYOUTS: [PortraitLayout,string,string][] = [["drawer","底部抽屉","白板全屏，对话从底部展开，可拖高低"],["split","上下分屏","上白板下对话，互不遮挡同时看"],["floating","悬浮小窗","对话小窗可拖动、缩放、最小化"],["columns","左右分栏","左白板右对话，适合大屏"],["focus","沉浸白板","只留悬浮输入框，专注看板书"],["conversation","对话全屏","专注阅读和提问，白板先收起"]];
const DEFAULT_CAMERA: Camera = { x: 24, y: 24, zoom: 1.15 };
const MIN_ZOOM = 0.3, MAX_ZOOM = 3, READ_MAX_ZOOM = 1.35;

const SUBJECTS = ["数学", "物理", "化学", "语文", "英语", "生物", "其他"];
const PRESETS = [
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  { name: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
];
const COLORS = [RED, INK, "#2e7d32", "#7b1fa2", "#e65100", "#37474f"];
const DEFAULT_SETTINGS: Settings = {
  mode: HAS_BUILTIN_MODEL ? "builtin" : "custom", baseUrl: "", apiKey: "", model: "", temperature: 0.7,
  autoSpeak: false, voiceRate: 1, theme: "system",
};

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem("aizhu-settings");
    if (raw) { const p=JSON.parse(raw) as Partial<Settings>; const merged = { ...DEFAULT_SETTINGS, ...p }; if (!HAS_BUILTIN_MODEL) merged.mode = "custom"; return merged; }
  } catch { /* ignore */ }
  return DEFAULT_SETTINGS;
}

function parseBoardJson(json: string): { elements: BoardEl[]; camera: Camera } {
  try {
    const data = JSON.parse(json) as { elements?: BoardEl[]; camera?: Camera };
    const finite=(v:unknown,d:number)=>typeof v==="number"&&Number.isFinite(v)?v:d;
    const seen=new Set<string>();
    const elements=(Array.isArray(data.elements)?data.elements:[]).filter((e)=>e&&typeof e.id==="string"&&!seen.has(e.id)&&seen.add(e.id)).map((e)=>({...e,x:finite(e.x,0),y:finite(e.y,0),w:Math.min(4000,Math.max(6,finite(e.w,300))),h:Math.min(4000,Math.max(6,finite(e.h,200))),content:typeof e.content==="string"?e.content.slice(0,30000):undefined,points:Array.isArray(e.points)?e.points.slice(0,5000).filter((p)=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)):undefined,author:e.author==="user"?"user" as const:"ai" as const}));
    const cam=data.camera;
    return { elements, camera:{x:finite(cam?.x,24),y:finite(cam?.y,24),zoom:Math.min(MAX_ZOOM,Math.max(MIN_ZOOM,finite(cam?.zoom,1.15)))} };
  } catch {
    return { elements: [], camera: { ...DEFAULT_CAMERA } };
  }
}

async function processImageFile(file: File): Promise<{ dataBase64: string; mimeType: string; previewUrl: string }> {
  const bitmap = await createImageBitmap(file);
  try {
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("图片处理失败");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const keepPng = file.type === "image/png" && file.size < 1_500_000 && scale === 1;
  const previewUrl = keepPng ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.86);
  return {
    dataBase64: previewUrl.split(",")[1] ?? "",
    mimeType: keepPng ? "image/png" : "image/jpeg",
    previewUrl,
  };
  } finally { bitmap.close(); }
}

// AI-generated interactive HTML runs sandboxed with no network: CSP blocks
// fetch/beacon/external images so a component can only compute locally.
// Cards live in board coordinates and the whole board layer carries
// translate(camera) scale(zoom), so card text and interactive content
// grow/shrink exactly with the canvas (50% zoom = half-size text).
// Chromium re-rasterizes DOM/iframe text at the settled scale, so it
// stays sharp; layout never reflows, so cards never deform on zoom.
// The iframe document itself is unzoomed (zoom:1) — the layer scales it.
function wrapInteractiveHtml(content: string, zoom: number, savedState?: string): string {
  const z = Math.round(zoom * 100) / 100;
  // State sync: the component reports its latest user state (filled
  // answers, choices, slider positions, button clicks) to the host,
  // which persists it on the board element and feeds it to the AI next
  // turn. Form fields are collected automatically (old components
  // included); components can also call window.mozhiReport(obj) or set
  // window.__mozhiState. Saved state is restored on load so a refresh
  // does not lose what the student filled in.
  const reporter = "<script>(function(){"
    + "var actions=[];var timer=null;"
    + "function labelOf(el){var t=el.getAttribute('aria-label')||'';"
    + "if(!t&&el.id){var l=document.querySelector('label[for=\"'+el.id+'\"]');if(l)t=l.textContent.trim();}"
    + "if(!t)t=el.getAttribute('placeholder')||el.getAttribute('name')||el.id||'';"
    + "if(!t){var p=el.closest('label');if(p)t=p.textContent.replace(/\s+/g,' ').trim().slice(0,40);}"
    + "return t||el.type||el.tagName.toLowerCase();}"
    + "function collect(){var fields=[];var els=document.querySelectorAll('input:not([type=file]),textarea,select');"
    + "for(var i=0;i<els.length;i++){var el=els[i];var f={k:i,label:labelOf(el),type:el.type||el.tagName.toLowerCase()};"
    + "if(el.type==='checkbox'||el.type==='radio'){f.value=el.value||'已选';f.checked=!!el.checked;}"
    + "else f.value=el.value;"
    + "fields.push(f);}"
    + "var out={fields:fields,actions:actions.slice(-12)};"
    + "try{if(window.__mozhiState!==undefined)out.custom=typeof window.__mozhiState==='string'?window.__mozhiState:JSON.stringify(window.__mozhiState);}catch(e){}"
    + "return out;}"
    + "function report(){clearTimeout(timer);timer=setTimeout(function(){try{parent.postMessage({type:'aizhu-state',state:collect()},'*');}catch(e){}},120);}"
    + "window.mozhiReport=function(st){window.__mozhiState=st;report();};"
    + "document.addEventListener('input',report,true);"
    + "document.addEventListener('change',report,true);"
    + "document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('button,[role=button]');"
    + "if(b){actions.push('点了「'+(b.textContent||'').replace(/\s+/g,' ').trim().slice(0,30)+'」');if(actions.length>30)actions=actions.slice(-30);report();}},true);"
    + "window.addEventListener('message',function(e){var d=e.data;if(!d)return;"
    + "if(d.type==='aizhu-zoom'&&typeof d.zoom==='number'&&d.zoom>0){document.documentElement.style.zoom=d.zoom;window.dispatchEvent(new Event('resize'));}"
    + "if(d.type==='aizhu-request-state'){try{parent.postMessage({type:'aizhu-state',state:collect(),requestId:d.requestId},'*');}catch(err){}}});"
    + "var saved=" + JSON.stringify(savedState ?? "").replace(/</g, "\\u003c") + ";"
    + "function restore(){if(!saved)return;try{var st=JSON.parse(saved);"
    + "if(st.custom!==undefined){try{window.__mozhiState=JSON.parse(st.custom);}catch(e){window.__mozhiState=st.custom;}}"
    + "if(st.actions)actions=st.actions.slice(-12);"
    + "var els=document.querySelectorAll('input:not([type=file]),textarea,select');"
    + "var byKey={};var byLabel={};(st.fields||[]).forEach(function(f){if(typeof f==='string'){var i=f.indexOf(' = ');if(i>0)byLabel[f.slice(0,i)]=f.slice(i+3);}else if(f&&typeof f.k==='number')byKey[f.k]=f;});"
    + "for(var i=0;i<els.length;i++){try{var el=els[i];var f=byKey[i];"
    + "if(f){if(el.type==='checkbox'||el.type==='radio')el.checked=!!f.checked;else el.value=f.value==null?'':f.value;}"
    + "else{var v=byLabel[labelOf(el)];if(v===undefined||v==='（空）')continue;if(el.type==='checkbox'||el.type==='radio')el.checked=(el.value===v||v==='已选');else el.value=v;}"
    + "el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}catch(err){}}"
    + "}catch(e){}}"
    + "if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){restore();setTimeout(report,350);});"
    + "else{restore();setTimeout(report,350);}"
    + "})();</" + "script>";
  return "<!doctype html><html><head><meta charset=\"utf-8\">"
    + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'\">"
    + "<style>html{zoom:" + z + "}html,body{margin:0;height:100%;box-sizing:border-box}*,*::before,*::after{box-sizing:inherit}</style>"
    + reporter
    + "</head><body>" + content + "</body></html>";
}

function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, "代码略")
    .replace(/\$\$?([^$]+)\$\$?/g, "$1")
    .replace(/[#>*`_~|]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .slice(0, 1200);
}

interface RecognitionLike {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null;
  start: () => void; stop: () => void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { /* ignore */ }
    ta.remove();
    return ok;
  }
}

export function App() {
  const queryClient = useQueryClient();
  const [settings, setSettings] = useState<Settings>(loadSettings);
  // 外观：跟随系统/浅色/暗夜。data-theme 写解析后的实际值，
  // 手动档时 CSS 变量由 [data-theme] 决定，不被系统深色覆盖。
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = settings.theme === "system" ? (mq.matches ? "dark" : "light") : settings.theme;
      (window as unknown as { MozhiAndroid?: { setTheme?: (d: boolean) => void } }).MozhiAndroid?.setTheme?.(resolved === "dark");
      document.documentElement.dataset.theme = resolved;
      document.documentElement.dataset.themePref = settings.theme;
    };
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, [settings.theme]);
  const [tab, setTab] = useState<"board" | "chat">("board");
  const [portraitLayout, setPortraitLayout] = useState<PortraitLayout>(()=>{try{const v=localStorage.getItem("aizhu-layout");return LAYOUTS.some(l=>l[0]===v)?(v as PortraitLayout):(window.innerWidth>=1100||(window.innerWidth>=700&&window.innerWidth>window.innerHeight)?"columns":"drawer");}catch{return "drawer";}});
  const [chatRatio, setChatRatio] = useState(()=>{const d=window.innerWidth<=700?(window.innerHeight<700?0.56:0.48):0.42;try{const v=localStorage.getItem("aizhu-chat-ratio");return v===null?d:Math.min(.97,Math.max(0,Number(v)||0));}catch{return d;}});
  const [chatOpen, setChatOpen] = useState(true);
  const [gripDragging, setGripDragging] = useState(false);
  // 左右分栏时对话宽度可拖：null = 用 CSS 默认 clamp，拖过后记住像素宽
  const [chatWidth, setChatWidth] = useState<number | null>(() => { try { const v = Number(localStorage.getItem("aizhu-chat-width")); return v >= 200 ? v : null; } catch { return null; } });
  const [colDragging, setColDragging] = useState(false);
  const [chatMin, setChatMin] = useState(() => { try { return localStorage.getItem("aizhu-chat-min") === "1"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("aizhu-chat-min", chatMin ? "1" : "0"); } catch { /* ignore */ } }, [chatMin]);
  const [winW, setWinW] = useState(() => window.innerWidth);
  useEffect(() => { const f = () => setWinW(window.innerWidth); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  useEffect(() => { try { if (chatWidth == null) localStorage.removeItem("aizhu-chat-width"); else localStorage.setItem("aizhu-chat-width", String(chatWidth)); } catch { /* ignore */ } }, [chatWidth]);
  // 上限：能拖宽到接近全屏，只留一条白板边和分隔条能拖回来；
  // 默认宽仍是 CSS clamp，不拖就不会挡白板
  const chatWidthMax = Math.round(Math.max(300, winW - 56));
  const chatWidthEff = chatWidth == null ? null : Math.min(chatWidthMax, Math.max(120, chatWidth));
  const [layoutMenu, setLayoutMenu] = useState(false);
  const [toolMenu, setToolMenu] = useState(false);
  const [chatOcclusion, setChatOcclusion] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Set<BoardEl["id"]>>(() => new Set());
const eraserPendingRef = useRef<Set<string>>(new Set());
  const [deleteTimers] = useState(() => new Map<BoardEl["id"], number>());

  useEffect(() => {
    return () => {
      deleteTimers.forEach((timer) => window.clearTimeout(timer));
      deleteTimers.clear();
    };
  }, [deleteTimers]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("--wb-viewport-height");
    const syncViewport = () => {
      if (viewport.scale !== 1) return;
      root.style.setProperty("--wb-viewport-height", `${Math.round(viewport.height)}px`);
    };
    syncViewport();
    viewport.addEventListener("resize", syncViewport);
    return () => {
      viewport.removeEventListener("resize", syncViewport);
      if (previous) root.style.setProperty("--wb-viewport-height", previous);
      else root.style.removeProperty("--wb-viewport-height");
    };
  }, []);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const isApp = typeof location !== "undefined" && (location.hostname === "appassets.androidplatform.net" || !!(window as unknown as { __MOZHI_APP__?: boolean }).__MOZHI_APP__ || !!(window as unknown as { MozhiAndroid?: unknown }).MozhiAndroid);
  const appVersion = (window as unknown as { MozhiAndroid?: { getVersion?: () => string } }).MozhiAndroid?.getVersion?.() ?? "";
  const [floatRect, setFloatRect] = useState(()=>{try{return JSON.parse(localStorage.getItem("aizhu-float")||"null")||{x:24,y:90,w:340,h:440};}catch{return{x:24,y:90,w:340,h:440};}});
  const [floatMin, setFloatMin] = useState(false);
  useEffect(()=>{try{localStorage.setItem("aizhu-layout",portraitLayout);}catch{}},[portraitLayout]);
  useEffect(()=>{try{localStorage.setItem("aizhu-chat-ratio",String(chatRatio));localStorage.setItem("aizhu-float",JSON.stringify(floatRect));}catch{}},[chatRatio,floatRect]);
  useEffect(()=>{const f=()=>setIsFullscreen(!!document.fullscreenElement);document.addEventListener("fullscreenchange",f);const b=(e:any)=>{e.preventDefault();setInstallPrompt(e);};window.addEventListener("beforeinstallprompt",b);return()=>{document.removeEventListener("fullscreenchange",f);window.removeEventListener("beforeinstallprompt",b);};},[]);
  useEffect(()=>{if(!immersive)return;const k=(e:KeyboardEvent)=>{if(e.key==="Escape")setImmersive(false);};window.addEventListener("keydown",k);return()=>window.removeEventListener("keydown",k);},[immersive]);
  // 安卓返回键分层：关弹窗/菜单 → 退出全屏 → 收抽屉 → 才退出 App（壳调用）
  const backStateRef = useRef({ panel: null as Panel, layoutMenu: false, toolMenu: false, immersive: false, chatRatio: 0.42, staged: 0 });
  useEffect(() => {
    (window as unknown as { __mozhiBack?: () => boolean }).__mozhiBack = () => {
      const st = backStateRef.current;
      if (st.panel) { setPanel(null); return true; }
      if (st.layoutMenu || st.toolMenu) { setLayoutMenu(false); setToolMenu(false); return true; }
      if (st.immersive) { setImmersive(false); return true; }
      if (st.chatRatio > 0.02) { setChatRatio(0); return true; }
      return false;
    };
  }, []);
  // 空间 iframe 里调原生全屏会在安卓 WebView 挂住像卡死：嵌入时走沉浸
  // 全屏（收底栏、白板占满）；网页版真全屏，超时/失败自动回退沉浸。
  const toggleFullscreen=useCallback(async()=>{
    if(immersive){setImmersive(false);return;}
    if(document.fullscreenElement){try{await document.exitFullscreen();}catch{/* ignore */}return;}
    let embedded=false;try{embedded=window.self!==window.top;}catch{embedded=true;}
    if(embedded){setImmersive(true);setNotice("沉浸全屏中，右上角可退出；真全屏去网页版 board.slpd.club");window.setTimeout(()=>setNotice(""),3600);return;}
    try{
      await Promise.race([
        document.documentElement.requestFullscreen(),
        new Promise((_,rej)=>window.setTimeout(()=>rej(new Error("fullscreen timeout")),1200)),
      ]);
    }catch{setImmersive(true);}
  },[immersive]);
  const chatCollapsed = chatRatio <= 0.02;
  const openChat=useCallback(()=>{setChatOpen(true);setFloatMin(false);setChatMin(false);setTab("chat");setChatRatio((r)=>(r<0.2?(window.innerWidth<=700?(window.innerHeight<700?0.56:0.48):0.42):r));},[]);
  const effectiveLayout = portraitLayout;
  const visibleChat = chatOpen && !(portraitLayout==="floating" && floatMin);
  const dragFloat=(mode:"move"|"resize")=>(e:React.PointerEvent)=>{e.preventDefault();const x0=e.clientX,y0=e.clientY,r0={...floatRect};const mv=(ev:PointerEvent)=>{if(mode==="move")setFloatRect({x:Math.max(0,Math.min(innerWidth-80,r0.x+ev.clientX-x0)),y:Math.max(0,Math.min(innerHeight-80,r0.y+ev.clientY-y0)),w:r0.w,h:r0.h});else setFloatRect({x:r0.x,y:r0.y,w:Math.max(260,Math.min(innerWidth-r0.x,r0.w+ev.clientX-x0)),h:Math.max(300,Math.min(innerHeight-r0.y,r0.h+ev.clientY-y0))});};const up=()=>{removeEventListener("pointermove",mv);removeEventListener("pointerup",up);};addEventListener("pointermove",mv);addEventListener("pointerup",up);};
  // 左右分栏分隔条：对话在右，往左拖变宽（可接近全屏）、
  // 往右拖变窄，拖到很窄松手收成一条，点窄条恢复
  const dividerTapRef = useRef(0);
  const gripTapRef = useRef(0);
  const dragChatWidth = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = chatPaneRef.current?.getBoundingClientRect().width ?? chatWidthEff ?? 360;
    let lastW = w0;
    setColDragging(true);
    const mv = (ev: PointerEvent) => { lastW = Math.round(Math.min(chatWidthMax, Math.max(120, w0 + (x0 - ev.clientX)))); setChatWidth(lastW); };
    const up = () => {
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      setColDragging(false);
      if (Math.abs(lastW - w0) < 4) {
        const now = Date.now();
        if (now - dividerTapRef.current < 400) { dividerTapRef.current = 0; setChatWidth(null); setChatMin(false); return; }
        dividerTapRef.current = now;
      }
      if (lastW < 175) { setChatWidth(Math.round(Math.min(Math.max(300, w0), Math.max(360, window.innerWidth * 0.55)))); setChatMin(true); }
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  // 悬浮小窗一键展开接近全屏 / 还原
  const floatPrevRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const [floatFull, setFloatFull] = useState(false);
  const toggleFloatFull = () => {
    const shell = chatPaneRef.current?.parentElement;
    const sw = shell?.clientWidth ?? window.innerWidth;
    const sh = shell?.clientHeight ?? window.innerHeight;
    if (floatFull && floatPrevRef.current) { setFloatRect(floatPrevRef.current); setFloatFull(false); }
    else { floatPrevRef.current = { ...floatRect }; setFloatRect({ x: 8, y: 8, w: sw - 16, h: sh - 16 }); setFloatFull(true); }
  };
  const [panel, setPanel] = useState<Panel>(null);
  const [notice, setNotice] = useState("");

  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [sessionTitle, setSessionTitle] = useState("新的学习会话");
  const [boards, setBoards] = useState<BoardState[]>([]);
  const [activeBoardId, setActiveBoardId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const loadedSessionRef = useRef<number | null>(null);
  const savedBoardRef = useRef<Map<number, string>>(new Map());
  const boardsRef = useRef<BoardState[]>([]);
  boardsRef.current = boards;

  const [tool, setTool] = useState<Tool>("select");
  const [penColor, setPenColor] = useState(RED);
  const [layer, setLayer] = useState<Layer>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<BoardEl | null>(null);
  const [cropRect, setCropRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [editingText, setEditingText] = useState<{ id: string; value: string } | null>(null);
  const [editDraft, setEditDraft] = useState<{
    id: string; type: BoardEl["type"]; title: string; content: string; label: string; color: string;
  } | null>(null);
  // One-step undo for destructive board changes (user delete/clear/edit
  // and AI delete/update/clear), so 删改 is never a one-way door.
  const [undoSnapshot, setUndoSnapshot] = useState<{ boardId: number; elements: BoardEl[]; label: string; extra?: { boardId: number; elements: BoardEl[] }[] } | null>(null);
  useEffect(() => {
    if (!undoSnapshot) return;
    const t = window.setTimeout(() => setUndoSnapshot(null), 12000);
    return () => window.clearTimeout(t);
  }, [undoSnapshot]);
  const [htmlLockedId, setHtmlLockedId] = useState<string | null>(null); // HTML 组件默认可直接操作，锁定后才能拖动画布穿过它
  // srcDoc is cached per element so camera zoom never reloads a component;
  // the board layer transform scales the iframe with everything else.
  const htmlSrcRef = useRef(new Map<string, { content: string; src: string }>());
  const htmlFrameRefs = useRef(new Map<string, HTMLIFrameElement>());
  // 卡片被删/换白板后再清 srcDoc 缓存，避免无限增长。
  useEffect(() => {
    const live = new Set<string>();
    for (const b of boards) for (const e of b.elements) if (e.type === "html") live.add(`${b.id}:${e.id}`);
    for (const k of [...htmlSrcRef.current.keys()]) if (!live.has(k)) htmlSrcRef.current.delete(k);
  }, [boards]);
  const stateAckRef = useRef(new Map<string, () => void>());
  // Card height follows content, measured exactly: markdown/document
  // card bodies are observed in board units (offsetWidth/Height ignore
  // the layer transform), so natural height + header is the board-unit
  // height the card should have, independent of camera zoom. Cards the
  // user resized by hand (autoH=false) are left alone. The estimate in
  // board.ts covers the first paint.
  const cameraRef = useRef<Camera>({ ...DEFAULT_CAMERA });
  const measureObserverRef = useRef<ResizeObserver | null>(null);
  const measureCardBody = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    if (!measureObserverRef.current) {
      measureObserverRef.current = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const id = el.dataset.measureId;
          if (!id || !el.isConnected || el.offsetHeight === 0) continue;
          // Zoom alone must never change card height (no deformation/jump):
          // only refit when the board-unit width actually changed.
          const bw = Math.round(el.offsetWidth);
          const sig = bw + ":" + (el.dataset.measureLen ?? "");
          if (el.dataset.measureSig === sig && el.dataset.measuredOnce) continue;
          el.dataset.measureSig = sig;
          el.dataset.measuredOnce = "1";
          const measured = Math.round(CARD_HEADER_H + el.offsetHeight);
          setBoards((prev) => {
            let changed = false;
            const next = prev.map((b) => {
              const target = b.elements.find((e) => e.id === id);
              if (!target || target.autoH === false) return b;
              if (target.type !== "markdown" && target.type !== "document") return b;
              const fitted = Math.min(MAX_AUTO_H[target.type] ?? 980, Math.max(110, measured));
              if (Math.abs(fitted - target.h) <= 6) return b;
              changed = true;
              return {
                ...b,
                elements: b.elements.map((e) => (e.id === id ? { ...e, h: fitted, autoH: true } : e)),
              };
            });
            return changed ? next : prev;
          });
        }
      });
    }
    measureObserverRef.current.observe(node);
  }, []);
  const [confirmClear, setConfirmClear] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarFade, setToolbarFade] = useState({ left: false, right: false });
  const updateToolbarFade = useCallback(() => {
    const el = toolbarRef.current;
    if (!el) return;
    setToolbarFade({
      left: el.scrollLeft > 4,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    });
  }, []);
  useEffect(() => {
    updateToolbarFade();
    window.addEventListener("resize", updateToolbarFade);
    const t = window.setTimeout(updateToolbarFade, 300);
    return () => { window.removeEventListener("resize", updateToolbarFade); window.clearTimeout(t); };
  }, [updateToolbarFade]);
  const [renamingBoard, setRenamingBoard] = useState<string | null>(null);

  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const stageUploadRef = useRef(new Map<string, Promise<{ key: string; url: string }>>());
  const transferLockRef = useRef(false);
  const stagedSessionRef = useRef<number | null>(null);
  useEffect(() => {
    if (stagedSessionRef.current !== null && stagedSessionRef.current !== activeSessionId) setStaged([]);
    stagedSessionRef.current = activeSessionId;
  }, [activeSessionId]);
  const [dropChatHot, setDropChatHot] = useState(false);
  useEffect(() => { backStateRef.current = { panel, layoutMenu, toolMenu, immersive, chatRatio, staged: staged.length }; });
  const [focusEl, setFocusEl] = useState<BoardEl | null>(null);
  const [thinking, setThinking] = useState(false);
  const [thinkingLabel, setThinkingLabel] = useState("老师在白板上写");
  const [quizAnswering, setQuizAnswering] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);

  const boardWrapRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatPaneRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const boardFileRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<RecognitionLike | null>(null);

  const board = boards.find((b) => b.id === activeBoardId) ?? boards[0];
  const elements = board?.elements ?? [];
  const camera = board?.camera ?? { ...DEFAULT_CAMERA };
  const boardLayerRef = useRef<HTMLDivElement | null>(null);
  const transientCamRef = useRef<{ cam: Camera; base: Camera } | null>(null);
  const wheelCommitRef = useRef<number | null>(null);
  const setCameraRef = useRef<(cam: Camera) => void>(() => undefined);
  // During pan/pinch/wheel, move the board layer with a compositor
  // transform only (no React re-render of cards/chat per move); commit
  // the real camera once the gesture ends. Cards are in board units,
  // so translate+scale(zoom) is the whole camera — text scales with it.
  const applyTransientCam = useCallback((cam: Camera, base: Camera) => {
    transientCamRef.current = { cam, base };
    const layer = boardLayerRef.current;
    if (layer) {
      layer.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
    }
    const wrap = boardWrapRef.current;
    if (wrap) wrap.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
  }, []);
  const commitTransientCam = useCallback(() => {
    const t = transientCamRef.current;
    transientCamRef.current = null;
    if (wheelCommitRef.current) { window.clearTimeout(wheelCommitRef.current); wheelCommitRef.current = null; }
    if (t) setCameraRef.current(t.cam);
  }, []);
  cameraRef.current = camera;
  // 手势提交后显式复原 layer transform 到提交后的镜头，避免残留
  useEffect(() => {
    if (!transientCamRef.current && boardLayerRef.current) {
      boardLayerRef.current.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
    }
  }, [camera.x, camera.y, camera.zoom]);
  const visibleElements = useMemo(
    () => elements.filter((e) => layer === "all" || e.author === layer),
    [elements, layer],
  );
  const selected = elements.find((e) => e.id === selectedId) ?? null;

  // Interactive cards report their latest user state; persist it on the
  // element so refresh keeps it and the next AI turn can see it.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; state?: unknown; requestId?: string } | null;
      if (!d || d.type !== "aizhu-state" || !d.state) return;
      let frameKey: string | null = null;
      for (const [key, frame] of htmlFrameRefs.current) {
        if (frame.contentWindow === e.source) { frameKey = key; break; }
      }
      if (!frameKey) return;
      const ack = d.requestId ? stateAckRef.current.get(d.requestId) : undefined;
      if (d.requestId) stateAckRef.current.delete(d.requestId);
      const sep = frameKey.indexOf(":");
      const boardId = Number(frameKey.slice(0, sep));
      const elId = frameKey.slice(sep + 1);
      const raw = d.state as { fields?: unknown; actions?: unknown; custom?: unknown };
      const trimmed = {
        fields: Array.isArray(raw.fields) ? raw.fields.slice(0, 200).map((f) =>
          typeof f === "string" ? f.slice(0, 500)
          : f && typeof f === "object" ? { ...(f as Record<string, unknown>), label: String((f as Record<string, unknown>).label ?? "").slice(0, 80), value: String((f as Record<string, unknown>).value ?? "").slice(0, 4000) }
          : f) : [],
        actions: Array.isArray(raw.actions) ? raw.actions.slice(-12).map((a) => String(a).slice(0, 80)) : [],
        ...(raw.custom !== undefined ? { custom: typeof raw.custom === "string" && raw.custom.length > 8000 ? JSON.stringify({ __truncated: true, preview: raw.custom.slice(0, 2000) }) : raw.custom } : {}),
      };
      const state = JSON.stringify(trimmed);
      const nextBoards = boardsRef.current.map((b) => {
        if (b.id !== boardId) return b;
        const target = b.elements.find((x) => x.id === elId);
        if (!target || target.state === state) return b;
        return { ...b, elements: b.elements.map((x) => (x.id === elId ? { ...x, state } : x)) };
      });
      boardsRef.current = nextBoards;
      setBoards(nextBoards);
      ack?.();
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // Floating board controls (zoom / selection bar) sit above whatever
  // chat surface covers the board's bottom edge, instead of hiding
  // underneath the drawer or the focus-mode composer.
  useEffect(() => {
    const pane = chatPaneRef.current;
    if (!pane || (portraitLayout !== "drawer" && portraitLayout !== "focus")) {
      setChatOcclusion(0);
      return;
    }
    const update = () => {
      const h = visibleChat || portraitLayout === "focus" ? pane.clientHeight + (portraitLayout === "focus" ? 16 : 0) : 0;
      setChatOcclusion((prev) => (Math.abs(prev - h) > 1 ? h : prev));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(pane);
    return () => ro.disconnect();
  }, [portraitLayout, visibleChat]);

  // Composer grows with the draft (1 line idle, up to ~5 lines) instead
  // of permanently reserving a tall two-line box.
  useEffect(() => {
    const ta = composerRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(132, Math.max(40, ta.scrollHeight))}px`;
  }, [input]);

  const noticeTimer=useRef(0);
  const showNotice = useCallback((msg: string) => {
    setNotice(msg); window.clearTimeout(noticeTimer.current);
    noticeTimer.current=window.setTimeout(() => setNotice(""), 3600);
  }, []);

  useEffect(() => {
    try { localStorage.setItem("aizhu-settings", JSON.stringify(settings)); } catch { /* 存储不可用时忽略 */ }
  }, [settings]);

  // ---- sessions / boards loading ----
  const sessionsQuery = useQuery({ queryKey: ["sessions"], queryFn: () => api.listSessions({}) });
  const createSession = useMutation({
    mutationFn: () => api.createSession({}),
    onSuccess: (s) => {
      loadedSessionRef.current = null;
      setActiveSessionId(s.id);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
    onError: () => showNotice("新建会话失败，检查一下网络"),
  });

  useEffect(() => {
    const list = sessionsQuery.data?.sessions;
    if (!list || activeSessionId !== null) return;
    if (list.length) setActiveSessionId(list[0]?.id ?? null);
    else if (!createSession.isPending) createSession.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsQuery.data, activeSessionId]);

  const sessionQuery = useQuery({
    queryKey: ["session", activeSessionId],
    queryFn: () => api.getSession({ id: activeSessionId ?? 0 }),
    enabled: activeSessionId !== null,
  });

  useEffect(() => {
    const data = sessionQuery.data;
    if (!data || loadedSessionRef.current === data.id) return;
    if (loadedSessionRef.current !== null) flushBoardSaves(boardsRef.current);
    loadedSessionRef.current = data.id;
    setSessionTitle(data.title);
    const loaded = data.boards.map((b) => ({ id: b.id, name: b.name, ...parseBoardJson(b.boardJson) }));
    savedBoardRef.current = new Map(
      loaded.map((b) => [b.id, JSON.stringify({ elements: b.elements, camera: b.camera })]),
    );
    setBoards(loaded);
    setActiveBoardId(loaded[0]?.id ?? null);
    setMessages(
      data.messages.map((m) => ({
        id: `m${m.id}`, role: m.role, content: m.content, imageUrls: m.imageUrls,
      })),
    );
    setSelectedId(null);
    setFocusEl(null);
    setAttachments([]);
  }, [sessionQuery.data]);

  // ---- board persistence (debounced, per changed board) ----
  // 待保存快照按白板独立维护：切会话/退出前强制 flush，连续编辑最多等 3 秒，
  // 保存失败明确提示（不再假装保存成功）。
  const saveFailNoticeRef = useRef(0);
  const flushBoardSaves = useCallback((boardsToSave?: BoardState[]) => {
    for (const b of boardsToSave ?? boardsRef.current) {
      const json = JSON.stringify({ elements: b.elements, camera: b.camera });
      if (savedBoardRef.current.get(b.id) === json) continue;
      if (json.length > 1_900_000) {
        if (Date.now() - saveFailNoticeRef.current > 15000) {
          saveFailNoticeRef.current = Date.now();
          showNotice("这块白板太大了（图片太多），保存不了。导出备份后拆一块新白板继续。");
        }
        continue;
      }
      savedBoardRef.current.set(b.id, json);
      void api.saveBoard({ id: b.id, boardJson: json }).catch(() => {
        savedBoardRef.current.delete(b.id);
        if (Date.now() - saveFailNoticeRef.current > 15000) {
          saveFailNoticeRef.current = Date.now();
          showNotice("白板保存失败，修改还在当前页面，先别关。检查网络/存储后随便动一下白板会重试。");
        }
      });
    }
  }, [showNotice]);
  const dirtySinceRef = useRef(0);
  useEffect(() => {
    if (loadedSessionRef.current === null) return;
    if (!dirtySinceRef.current) dirtySinceRef.current = Date.now();
    const wait = Math.max(50, Math.min(800, 3000 - (Date.now() - dirtySinceRef.current)));
    const timer = window.setTimeout(() => { dirtySinceRef.current = 0; flushBoardSaves(); }, wait);
    return () => window.clearTimeout(timer);
  }, [boards, flushBoardSaves]);
  useEffect(() => {
    const flush = () => flushBoardSaves();
    const onVis = () => { if (document.visibilityState === "hidden") flushBoardSaves(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => { window.removeEventListener("pagehide", flush); document.removeEventListener("visibilitychange", onVis); };
  }, [flushBoardSaves]);

  const updateBoard = useCallback((boardId: number, fn: (b: BoardState) => BoardState) => {
    setBoards((prev) => prev.map((b) => (b.id === boardId ? fn(b) : b)));
  }, []);

  const setElements = useCallback(
    (fn: (els: BoardEl[]) => BoardEl[]) => {
      if (!board) return;
      updateBoard(board.id, (b) => ({ ...b, elements: fn(b.elements) }));
    },
    [board, updateBoard],
  );

  const setCamera = useCallback(
    (cam: Camera) => {
      if (!board) return;
      updateBoard(board.id, (b) => ({ ...b, camera: cam }));
    },
    [board, updateBoard],
  );
  setCameraRef.current = setCamera;

  // ---- user-side board editing (delete / modify / duplicate, undoable) ----
  const snapshotForUndo = useCallback((label: string, boardId?: number, els?: BoardEl[]) => {
    const b = boardId !== undefined ? boardsRef.current.find((x) => x.id === boardId) : board;
    if (!b) return;
    setUndoSnapshot({ boardId: b.id, elements: els ?? b.elements, label });
  }, [board]);

  const deleteElement = useCallback((el: BoardEl) => {
    const id = el.id;
    if (deleteTimers.has(id)) return;
    snapshotForUndo(`已删除${el.title ? `《${el.title}》` : "选中的内容"}`);
    setDeletingIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setSelectedId((cur) => (cur === id ? null : cur));
    setEditDraft((cur) => (cur?.id === id ? null : cur));
    const timer = window.setTimeout(() => {
      deleteTimers.delete(id);
      eraserPendingRef.current.delete(id);
      setElements((els) => els.filter((x) => x.id !== id));
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, 180);
    deleteTimers.set(id, timer);
  }, [deleteTimers, setElements, snapshotForUndo]);

  const duplicateElement = useCallback((el: BoardEl) => {
    const copy: BoardEl = {
      ...shiftEl(el, 28, 28),
      id: newId(el.type),
      title: el.title ? `${el.title}（副本）` : el.title,
      author: "user",
    };
    setElements((els) => [...els, copy]);
    setSelectedId(copy.id);
    showNotice("已复制一份，拖动标题栏可以挪开");
  }, [setElements, showNotice]);

  const openEditor = useCallback((el: BoardEl) => {
    setSelectedId(el.id);
    setEditDraft({
      id: el.id, type: el.type,
      title: el.title ?? "", content: el.content ?? "",
      label: el.label ?? "", color: el.color ?? RED,
    });
  }, []);

  const saveEditor = useCallback(() => {
    if (!editDraft) return;
    const target = elements.find((e) => e.id === editDraft.id);
    if (!target) { setEditDraft(null); return; }
    snapshotForUndo(`已修改${target.title ? `《${target.title}》` : "选中的内容"}`);
    setElements((els) => els.map((e) => {
      if (e.id !== editDraft.id) return e;
      const content = editDraft.content;
      const refit = e.type === "markdown" || e.type === "document" || e.type === "text";
      return {
        ...e,
        title: editDraft.title.trim() || undefined,
        content: e.type === "image" || e.type === "shape" || e.type === "path" ? e.content : content,
        label: editDraft.label.trim() || undefined,
        color: e.type === "text" || e.type === "shape" || e.type === "path" ? editDraft.color : e.color,
        ...(refit ? { h: estimateContentHeight(e.type, content, e.w, e.fontSize), autoH: true } : {}),
      };
    }));
    setEditDraft(null);
    showNotice("修改已应用，正在保存");
  }, [editDraft, elements, setElements, showNotice, snapshotForUndo]);

  const fitCamera = useCallback(
    (rect: { x: number; y: number; w: number; h: number }, boardId?: number, reading=false) => {
      const wrap = boardWrapRef.current;
      const vw = Math.max(80, wrap?.clientWidth ?? 800);
      const vh = Math.max(80, wrap?.clientHeight ?? 600);
      // 抽屉/悬浮输入框盖住白板底部，镜头只对准没被盖住的那块区域，
      // 新内容不会落到抽屉后面。
      const paneH = chatPaneRef.current?.clientHeight ?? 0;
      const occluded =
        portraitLayout === "drawer" && chatOpen
          ? Math.min(vh, paneH)
          : portraitLayout === "focus"
            ? chatOpen
              ? Math.min(vh, paneH + 16)
              : 110
            : 0;
      const visH = Math.max(120, vh - occluded);
      let zoom: number;
      let camY: number;
      if (reading) {
        // 按宽度定阅读缩放（不再用下限把卡片撑出屏幕）；高卡片顶对齐，
        // 标题和开头先露出来，矮内容在可见区居中。
        zoom = Math.min(READ_MAX_ZOOM, Math.max(0.8, (vw - 16) / Math.max(rect.w, 1)));
        camY =
          rect.h * zoom <= visH - 16
            ? visH / 2 - (rect.y + rect.h / 2) * zoom
            : 12 - rect.y * zoom;
      } else {
        const fit = Math.min(vw / Math.max(rect.w, 1), visH / Math.max(rect.h, 1));
        zoom = Math.min(1.4, Math.max(0.45, fit)); // fit-all 也不许缩到看不见字
        camY = visH / 2 - (rect.y + rect.h / 2) * zoom;
      }
      // 内容比屏幕宽（缩放已到阅读下限）时左对齐，不要居中把左半边裁掉。
      const camX = reading && rect.w * zoom > vw - 16
        ? 8 - rect.x * zoom
        : vw / 2 - (rect.x + rect.w / 2) * zoom;
      const cam: Camera = {
        zoom,
        x: camX,
        y: camY,
      };
      const targetId = boardId ?? board?.id;
      if (targetId !== undefined) updateBoard(targetId, (b) => ({ ...b, camera: cam }));
    },
    [board, updateBoard, portraitLayout, chatOpen, chatRatio],
  );

  // A board built on desktop can open on a phone with its cards
  // spilling off the right edge (saved camera). Once per board per
  // session, if the content doesn't fit the visible board width,
  // refit the camera to it instead of leaving it clipped.
  const fittedBoardsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!board || !board.elements.length || loadedSessionRef.current === null || gripDragging) return;
    const key = `${loadedSessionRef.current}:${board.id}`;
    if (fittedBoardsRef.current.has(key)) return;
    const wrap = boardWrapRef.current;
    if (!wrap || wrap.clientWidth < 80) return;
    const vw = wrap.clientWidth;
    const cam = board.camera;
    const minX = Math.min(...board.elements.map((e) => e.x));
    const maxX = Math.max(...board.elements.map((e) => e.x + e.w));
    const screenLeft = cam.x + minX * cam.zoom;
    const screenRight = cam.x + maxX * cam.zoom;
    if (screenLeft < -24 || screenRight > vw + 24) {
      const minY = Math.min(...board.elements.map((e) => e.y));
      const maxY = Math.max(...board.elements.map((e) => e.y + e.h));
      // No cleanup-cancel: board identity changes as card heights are
      // measured right after load, and cancelling here would lose the
      // fit. Mark fitted only once it actually applies.
      window.setTimeout(() => {
        fittedBoardsRef.current.add(key);
        fitCamera({ x: minX - 12, y: minY - 12, w: maxX - minX + 24, h: maxY - minY + 24 }, board.id, true);
      }, 80);
    } else {
      fittedBoardsRef.current.add(key);
    }
  }, [board, fitCamera]);

  const viewRect = useCallback(() => {
    const wrap = boardWrapRef.current;
    const vw = wrap?.clientWidth ?? 800;
    const vh = wrap?.clientHeight ?? 600;
    return {
      x: -camera.x / camera.zoom,
      y: -camera.y / camera.zoom,
      w: vw / camera.zoom,
      h: vh / camera.zoom,
    };
  }, [camera]);

  // ---- voice ----
  const speak = useCallback(
    (text: string) => {
      if (!("speechSynthesis" in window)) {
        showNotice("这个浏览器不支持语音朗读");
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(stripForSpeech(text));
      utter.lang = "zh-CN";
      utter.rate = settings.voiceRate;
      const zh = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith("zh"));
      if (zh) utter.voice = zh;
      utter.onend = () => setSpeaking(false);
      utter.onerror = () => setSpeaking(false);
      setSpeaking(true);
      window.speechSynthesis.speak(utter);
    },
    [settings.voiceRate, showNotice],
  );

  const stopSpeak = useCallback(() => {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  }, []);

  const toggleListening = useCallback(() => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => RecognitionLike;
      webkitSpeechRecognition?: new () => RecognitionLike;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      showNotice("这个浏览器不支持语音识别，换 Chrome 试试");
      return;
    }
    const rec = new Ctor();
    rec.lang = "zh-CN";
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i]?.[0]?.transcript ?? "";
      if (text) setInput((prev)=>prev?prev+text:text);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => {
      setListening(false);
      showNotice("语音识别没成功，再试一次");
    };
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }, [listening, showNotice]);

// ---- AI ops application (with multi-board switching) ----
const applyAiOps = useCallback(
async (ops: BoardOp[], opts?: { targetBoardId?: number; sessionId?: number }): Promise<LandingReport> => {
const report: LandingReport = { added: [], touched: [], deleted: [], missedIds: [], cleared: false };
const sessionId = opts?.sessionId ?? activeSessionId;
if (!sessionId) return report;
let currentBoards = boardsRef.current;
let targetId: number | null = opts?.targetBoardId ?? activeBoardId ?? currentBoards[0]?.id ?? null;
if (targetId === null) return report;
let segment: BoardOp[] = [];
let lastFocus: { x: number; y: number; w: number; h: number} | null = null;
let focusBoardId = targetId;
// 跨板删改：每块实际被改的板在首次修改前各存一份快照，撤销一次全恢复
const undoBoards = new Map<number, BoardEl[]>();
const flush = () => {
if (!segment.length) return;
if (targetId === null) { segment = []; return; } // 切板失败段：整段丢弃，绝不回退原板执行 clear/delete
const tid = targetId;
const destructive = segment.some((o) => o.op === "delete" || o.op === "clear" || o.op === "update");
currentBoards = currentBoards.map((b) => {
if (b.id !== tid) return b;
if (destructive && !undoBoards.has(tid)) undoBoards.set(tid, b.elements);
const result = applyOps(b.elements, segment);
if (result.focus) { lastFocus = result.focus; focusBoardId = tid; }
report.added.push(...result.report.added);
report.touched.push(...result.report.touched);
report.deleted.push(...result.report.deleted);
report.missedIds.push(...result.report.missedIds);
report.cleared = report.cleared || result.report.cleared;
return {...b, elements: result.elements};
});
segment = [];
};
for (const op of ops) {
const switchName = op.op === "switch_board" ? (op.board ?? "").trim() : "";
if (switchName) {
flush();
const name = switchName.slice(0, 60);
const existing = currentBoards.find((b) => b.name === name);
if (existing) {
targetId = existing.id;
} else {
try {
const created = await api.createBoard({ sessionId, name});
const nb: BoardState = { id: created.id, name: created.name, elements: [], camera: { x: 60, y: 40, zoom: 1} };
currentBoards = [...currentBoards, nb];
savedBoardRef.current.set(nb.id, JSON.stringify({ elements: [], camera: nb.camera}));
targetId = nb.id;
} catch {
targetId = null;
showNotice(`新建白板「${name}」失败，这段内容没往原白板上写`);
}
}
} else {
segment.push(op);
}
}
flush();
if (undoBoards.size) {
const entries = [...undoBoards.entries()].map(([boardId, elements]) => ({ boardId, elements }));
const [first, ...rest] = entries;
if (first) setUndoSnapshot({ boardId: first.boardId, elements: first.elements, label: "AI 删改了白板内容", extra: rest });
}
setBoards(currentBoards);
boardsRef.current = currentBoards;
if (targetId !== null) setActiveBoardId(targetId);
if (lastFocus) {
const rect = lastFocus;
window.setTimeout(() => fitCamera(rect, focusBoardId, true), 60);
}
return report;
},
[activeBoardId, activeSessionId, fitCamera, showNotice],
);

// ---- sending ----
const sendMessage = useCallback(
async (
text: string,
opts?: { extraAttachments?: Attachment[]; focus?: BoardEl | null; keepInput?: boolean},
) => {
const message = text.trim();
const atts = opts?.extraAttachments?? attachments;
if ((!message &&!atts.length) || thinking ||!activeSessionId ||!board) return;
if (settings.mode === "custom" && (!settings.baseUrl.trim() ||!settings.model.trim())) {
showNotice("还没填 API，先去设置里填 Base URL、Key 和模型");
setPanel("settings");
return;
}
const sendSessionId = activeSessionId;
const sendBoardId = board.id;
const stillHere = () => loadedSessionRef.current === sendSessionId;
const focus = opts?.focus!== undefined? opts.focus: focusEl;
const docText = atts
.filter((a): a is Extract<Attachment, { kind: "doc"}> => a.kind === "doc")
.map((a) => `\n\n\n${a.text.slice(0, 8000)}`)
.join("");
const fullMessage = (message || "看一下我发的图片/文档，讲讲这道题") + docText;
const imageAtts = atts.filter(
(a): a is Extract<Attachment, { kind: "image"}> => a.kind === "image",
);
const userMsg: ChatMsg = {
id: newId("msg"), role: "user", content: message || "（发了一张图片/文档）",
imageUrls: imageAtts.map((a) => a.previewUrl),
};
setMessages((prev) => [...prev, userMsg]);
if (!opts?.keepInput) setInput("");
setAttachments([]);
setFocusEl(null);
setThinking(true);
if (sessionTitle === "新的学习会话" && message) {
const title = message.slice(0, 24);
setSessionTitle(title);
void api.renameSession({ id: activeSessionId, title}).catch(() => undefined);
void queryClient.invalidateQueries({ queryKey: ["sessions"]});
}
const summaryOf = (b: BoardState) => {
const fresh = boardsRef.current.find((x) => x.id === b.id) ?? b;
return `当前白板：「${fresh.name}」（共 ${boardsRef.current.length} 块白板：${boardsRef.current.map((x) => `「${x.name}」`).join("、")}）\n` +
boardSummary(fresh.elements, viewRect(), selectedId);
};
const chatConfig =
settings.mode === "custom"
? {
baseUrl: settings.baseUrl, apiKey: settings.apiKey,
model: settings.model, temperature: settings.temperature,
}
: null;
// 先向所有互动组件要最新状态（学生刚填的答案/滑杆位置），等回传落盘再组上下文
if (htmlFrameRefs.current.size) {
const waits: Promise<void>[] = [];
for (const frame of htmlFrameRefs.current.values()) {
const requestId = newId("state");
waits.push(new Promise<void>((resolve) => {
stateAckRef.current.set(requestId, resolve);
window.setTimeout(() => { stateAckRef.current.delete(requestId); resolve(); }, 700);
}));
try { frame.contentWindow?.postMessage({ type: "aizhu-request-state", requestId }, "*"); } catch { /* ignore */ }
}
await Promise.all(waits);
await new Promise((r) => window.setTimeout(r, 60));
}
try {
const result = await api.chat({
sessionId: activeSessionId,
message: fullMessage,
images: imageAtts.map((a) => ({
dataBase64: a.dataBase64, mimeType: a.mimeType, blobKey: a.blobKey,
})),
boardSummary: summaryOf(board),
focusContext: focus ? focusContext(boardsRef.current.find((b) => b.id === board.id)?.elements.find((e) => e.id === focus.id) ?? focus, boardsRef.current.find((b) => b.id === board.id)?.elements ?? board.elements) : undefined,
config: chatConfig,
});
if (!stillHere()) { showNotice("刚才那轮回复已存进原来的会话，切回去能看到"); return; }
setMessages((prev) => [
...prev,
{ id: newId("msg"), role: "assistant", content: result.reply, imageUrls: []},
]);
const report = await applyAiOps(result.boardOps as BoardOp[], { targetBoardId: sendBoardId, sessionId: sendSessionId });
// 板书落地校验：要求了互动/板书却没真落到白板（或回复声称落了其实没有、
// 操作指向不存在的元素）时，自动追问一轮让 AI 补上，不用学生再催。
const wantInteractive = wantsInteractive(message);
const wantEdit = wantsEdit(message);
const problems = validateLanding(report, {
wantInteractive,
wantBoard: wantsBoard(message),
wantEdit,
reply: result.reply,
});
let spoken = result.reply;
if (problems.length) {
setThinkingLabel(wantInteractive ? "互动组件没落到白板，正在重新做" : wantEdit ? "删改没落到白板，正在重新改" : "板书没落到白板，正在重新写");
const landedBoard =
boardsRef.current.find((b) => report.added.some((e) => b.elements.some((x) => x.id === e.id))) ??
boardsRef.current.find((b) => b.id === board.id) ??
board;
const correction =
`【系统校验·不是学生的话】上一轮没有真正落到白板上：${problems.join("；")}。\n` +
`学生原话：「${message.slice(0, 300)}」\n` +
`现在直接补上，不要重复已经放好的卡片，不要只用文字描述、不要声称已放好却不发操作：\n` +
(wantInteractive
? `- 必须用 add_html 放一个真能操作的互动组件（滑杆/拖拽/点选，带即时数值反馈、一个引导问题和重置按钮），放在已有内容旁边不重叠处，卡片宽度不要超过当前视图宽度。\n`
: wantEdit
? `- 必须用 update/delete/move/resize 操作元素清单里的真实 id 真正删改已有内容：update 给修改后的完整 content/title，删掉就发 delete。只新增一张新卡、把旧内容留在板上不算改好。\n`
: `- 必须用 add_markdown / draw_shape / draw_path / annotate 等操作把内容真正写到白板上；引用已有元素时用元素清单里的真实 id。\n`) +
`对话回复只用一句话引导学生看白板/动手操作。`;
try {
const retry = await api.chat({
sessionId: activeSessionId,
message: correction,
images: [],
boardSummary: summaryOf(landedBoard),
config: chatConfig,
persistUser: false,
});
if (!stillHere()) return;
const retryReport = await applyAiOps(retry.boardOps as BoardOp[], { targetBoardId: landedBoard.id, sessionId: sendSessionId });
const stillBad = validateLanding(retryReport, {
wantInteractive,
wantBoard: wantsBoard(message),
wantEdit,
reply: retry.reply,
});
setMessages((prev) => [
...prev,
{ id: newId("msg"), role: "assistant", content: retry.reply, imageUrls: []},
...(stillBad.length
? [{
id: newId("msg"), role: "assistant" as const, imageUrls: [],
content: wantInteractive
? "⚠️ 校验了两次，互动组件还是没能落到白板上。点下面的「互动演示」再让我做一次，或换个说法。"
: wantEdit
? "⚠️ 校验了两次，删改还是没能落到白板上。你也可以先选中那张卡片，点「编辑」或删除自己改；或再发一次让我改。"
: "⚠️ 校验了两次，板书还是没能落到白板上。再发一次，我重新写。",
}]
: []),
]);
if (stillBad.length) showNotice(wantInteractive ? "互动组件没落到白板，已提醒重做" : "板书没落到白板，已提醒重发");
spoken = retry.reply;
} catch {
setMessages((prev) => [
...prev,
{
id: newId("msg"), role: "assistant", imageUrls: [],
content: "⚠️ 刚才那轮没落到白板上，自动重试也失败了。再发一次试试。",
},
]);
}
}
if (settings.autoSpeak) speak(spoken);
void queryClient.invalidateQueries({ queryKey: ["sessions"]});
} catch (e) {
if (!stillHere()) return;
const errText = e instanceof Error? e.message: "发送失败，再试一次";
setMessages((prev) => [
...prev,
{ id: newId("msg"), role: "assistant", content: `⚠️ ${errText}`, imageUrls: []},
]);
if (!opts?.keepInput) setInput(message);
} finally {
setThinking(false);
setThinkingLabel("老师在白板上写");
}
},
[
activeSessionId, attachments, board, boards, focusEl, queryClient, sessionTitle,
settings, showNotice, speak, thinking, viewRect, applyAiOps,
],
);

useEffect(() => {
const el = chatScrollRef.current;
if (el && messages.length) el.scrollTop = el.scrollHeight;
}, [messages, thinking, tab]);

// ---- attachments / uploads ----
// 上传先进入备选区：解析状态可见，可多选，选放到白板/发到对话/删除，不直接塞
const stageFiles = useCallback(async (files: FileList | File[]) => {
const forSession = loadedSessionRef.current;
for (const file of Array.from(files).slice(0, 8)) {
if (loadedSessionRef.current !== forSession) return;
const id = newId("stage");
const kind = file.type.startsWith("image/") ? "image" as const : "doc" as const;
setStaged((prev) => [...prev, { id, sessionId: forSession ?? undefined, name: file.name, kind, status: "parsing" as const, selected: true }]);
try {
let att: Attachment; let truncated = false;
if (kind === "image") {
const processed = await processImageFile(file);
att = { kind: "image", name: file.name, ...processed };
const upPromise = api.uploadImage({ dataBase64: processed.dataBase64, mimeType: processed.mimeType });
stageUploadRef.current.set(id, upPromise);
void upPromise.then((up) => setStaged((prev) => prev.map((x) => x.id === id && x.att?.kind === "image" ? { ...x, att: { ...x.att, blobKey: up.key, previewUrl: up.url || x.att.previewUrl } } : x)))
.catch(() => undefined);
} else {
const r = await extractDocText(file);
att = { kind: "doc", name: file.name, text: r.text };
truncated = r.truncated;
}
if (loadedSessionRef.current !== forSession) { setStaged((prev) => prev.filter((x) => x.id !== id)); return; }
setStaged((prev) => prev.map((x) => x.id === id ? { ...x, status: "ready" as const, att, truncated } : x));
} catch (e) {
const msg = e instanceof Error ? e.message : `文件「${file.name}」解析失败`;
setStaged((prev) => prev.map((x) => x.id === id ? { ...x, status: "error" as const, error: msg } : x));
showNotice(msg);
}
}
}, [showNotice]);
const addChatFiles = stageFiles;
const placeFilesOnBoard = useCallback(async (files: FileList | File[], _at?: Pt) => { await stageFiles(files); }, [stageFiles]);

const stagedToChat = useCallback(async (ids: string[]) => {
if (transferLockRef.current) { showNotice("正在处理上一批附件，稍等一下"); return; }
transferLockRef.current = true;
try {
const forSession = loadedSessionRef.current;
const items = staged.filter((x) => ids.includes(x.id) && x.status === "ready" && x.att && (x.sessionId === undefined || x.sessionId === loadedSessionRef.current));
if (!items.length) { showNotice("备选区里还没有解析好的文件"); return; }
const room = 4 - attachments.length;
if (room <= 0) { showNotice("对话附件最多 4 个，先发掉或删掉一些"); return; }
const take = await Promise.all(items.slice(0, room).map(async (x) => {
const up = stageUploadRef.current.get(x.id);
if (up && x.att?.kind === "image" && !x.att.blobKey) { try { const r = await up; return { ...x, att: { ...x.att, blobKey: r.key, previewUrl: r.url || x.att.previewUrl } }; } catch { /* keep local */ } }
return x;
}));
if (loadedSessionRef.current !== forSession) { showNotice("已切换会话，这批附件没发过去"); return; }
setAttachments((prev) => [...prev, ...take.map((x) => x.att as Attachment)].slice(0, 4));
setStaged((prev) => prev.filter((x) => !take.some((t) => t.id === x.id)));
openChat();
showNotice(items.length > room ? `已发 ${room} 个到对话，附件上限 4 个，剩下的还在备选区` : "已发到对话，发送时 AI 能看到");
} finally { transferLockRef.current = false; }
}, [staged, attachments.length, openChat, showNotice]);

const stagedToBoard = useCallback(async (ids: string[]) => {
if (transferLockRef.current) { showNotice("正在处理上一批附件，稍等一下"); return; }
transferLockRef.current = true;
try {
const forSession = loadedSessionRef.current;
const items = staged.filter((x) => ids.includes(x.id) && x.status === "ready" && x.att && (x.sessionId === undefined || x.sessionId === loadedSessionRef.current));
if (!items.length || !board) { showNotice("备选区里还没有解析好的文件"); return; }
const view = viewRect();
const readyItems = await Promise.all(items.map(async (x) => {
const up = stageUploadRef.current.get(x.id);
if (up && x.att?.kind === "image" && !x.att.blobKey) { try { const r = await up; return { ...x, att: { ...x.att, blobKey: r.key, previewUrl: r.url || x.att.previewUrl } }; } catch { /* keep local */ } }
return x;
}));
if (loadedSessionRef.current !== forSession) { showNotice("已切换会话，这批文件没放到白板"); return; }
const els: BoardEl[] = readyItems.map((x, i) => x.att?.kind === "image"
? { id: newId("img"), type: "image" as const, x: view.x + 40 + i * 36, y: view.y + 40 + i * 36, w: 440, h: 340, title: x.name, url: x.att.previewUrl, blobKey: x.att.blobKey, author: "user" as const }
: { id: newId("doc"), type: "document" as const, x: view.x + 40 + i * 36, y: view.y + 40 + i * 36, w: 500, h: 460, title: x.name, content: x.att?.kind === "doc" ? x.att.text : "", author: "user" as const });
setElements((prev) => [...prev, ...els]);
setStaged((prev) => prev.filter((x) => !items.some((t) => t.id === x.id)));
setTab("board");
window.setTimeout(() => fitCamera({ x: els[0]?.x ?? view.x, y: els[0]?.y ?? view.y, w: 520, h: 480 }, board.id, true), 60);
showNotice("已放到白板上（标了「我」），问 AI 时它能看到");
} finally { transferLockRef.current = false; }
}, [staged, board, setElements, viewRect, fitCamera, showNotice]);

// 白板元素 → 备选区（拖到对话/选中点发到对话），元素留在白板
const elementToStaging = useCallback(async (el: BoardEl) => {
const forSession = loadedSessionRef.current;
let att: Attachment | null = null;
if (el.type === "image" && el.url) {
const m = /^data:([^;]+);base64,(.*)$/.exec(el.url);
if (m) {
att = { kind: "image", name: el.title ?? "白板图片", previewUrl: el.url, mimeType: m[1] ?? "image/png", dataBase64: m[2] ?? "", blobKey: el.blobKey };
} else {
try {
const resp = await fetch(el.url);
if (!resp.ok) throw new Error(String(resp.status));
const blob = await resp.blob();
const processed = await processImageFile(new File([blob], el.title ?? "白板图片", { type: blob.type || "image/png" }));
att = { kind: "image", name: el.title ?? "白板图片", ...processed, blobKey: el.blobKey };
} catch {
showNotice("这张网络图片读不出来，没法发给 AI，截图发图试试");
return;
}
}
} else {
const text = [el.title, el.label, el.content].filter(Boolean).join("\n");
if (!text) { showNotice("这个元素没有可发送的文字内容"); return; }
att = { kind: "doc", name: el.title ?? "白板内容", text: text.slice(0, 30000) };
}
if (loadedSessionRef.current !== forSession) return;
const finalAtt: Attachment = att;
setStaged((prev) => [...prev, { id: newId("stage"), sessionId: forSession ?? undefined, name: finalAtt.name, kind: finalAtt.kind, status: "ready" as const, selected: true, att: finalAtt }]);
showNotice("已加入备选区，点「发到对话」就能发给 AI");
}, [showNotice]);

// 对话消息 → 白板卡片，落在镜头可见区并对准
const messageToBoard = useCallback((m: ChatMsg) => {
if (!board) return;
const view = viewRect();
const els: BoardEl[] = [];
if (m.content.trim()) els.push({ id: newId("card"), type: "markdown", x: view.x + 40, y: view.y + 40, w: 480, h: estimateContentHeight("markdown", m.content, 480), title: m.role === "assistant" ? "老师说的" : "我问的", content: m.content, author: m.role === "assistant" ? "ai" : "user" });
m.imageUrls.forEach((url, i) => els.push({ id: newId("img"), type: "image", x: view.x + 60 + i * 36, y: view.y + 80 + i * 36, w: 440, h: 340, title: "对话图片", url, author: "user" }));
if (!els.length) return;
setElements((prev) => [...prev, ...els]);
setTab("board");
window.setTimeout(() => fitCamera({ x: els[0]?.x ?? view.x, y: els[0]?.y ?? view.y, w: 520, h: 480 }, board.id, true), 60);
showNotice("已放到白板上");
}, [board, setElements, viewRect, fitCamera, showNotice]);

useEffect(() => {
const onPaste = (e: ClipboardEvent) => {
const files = Array.from(e.clipboardData?.files?? []).filter((f) =>
f.type.startsWith("image/"),
);
if (files.length) {
e.preventDefault();
void addChatFiles(files);
openChat();
showNotice("图片已粘贴到对话附件");
}
};
window.addEventListener("paste", onPaste);
return () => window.removeEventListener("paste", onPaste);
}, [addChatFiles, showNotice]);

// ---- board pointer interactions ----
const pointersRef = useRef(new Map<number, Pt>());
const dragRef = useRef<{
kind: "pan" | "move" | "pen" | "shape" | "crop" | "resize" | "pinch";
startScreen: Pt; startBoard: Pt; camStart: Camera;
elId?: string; orig?: BoardEl; points?: Pt[];
pinchDist?: number; pinchCenter?: Pt;
} | null>(null);

const toBoard = useCallback(
(screen: Pt): Pt => ({
x: (screen.x - camera.x) / camera.zoom,
y: (screen.y - camera.y) / camera.zoom,
}),
[camera],
);

const screenPt = (e: React.PointerEvent): Pt => {
const rect = boardWrapRef.current?.getBoundingClientRect();
return { x: e.clientX - (rect?.left?? 0), y: e.clientY - (rect?.top?? 0)};
};

useEffect(() => {
const wrap = boardWrapRef.current;
if (!wrap) return;
const onWheel = (e: WheelEvent) => {
if ((e.target as HTMLElement).closest(".board-card-scroll") && !e.ctrlKey && !e.metaKey) return;
e.preventDefault();
const rect = wrap.getBoundingClientRect();
const sx = e.clientX - rect.left;
const sy = e.clientY - rect.top;
const base = transientCamRef.current?.base ?? cameraRef.current;
const cur = transientCamRef.current?.cam ?? cameraRef.current;
const zoom = Math.min(3, Math.max(MIN_ZOOM, cur.zoom * Math.exp(-e.deltaY * 0.0016)));
const bx = (sx - cur.x) / cur.zoom;
const by = (sy - cur.y) / cur.zoom;
applyTransientCam({ zoom, x: sx - bx * zoom, y: sy - by * zoom }, base);
if (wheelCommitRef.current) window.clearTimeout(wheelCommitRef.current);
wheelCommitRef.current = window.setTimeout(() => commitTransientCam(), 180);
};
wrap.addEventListener("wheel", onWheel, { passive: false});
return () => wrap.removeEventListener("wheel", onWheel);
}, [activeBoardId, applyTransientCam, commitTransientCam]);

const onBoardPointerDown = (e: React.PointerEvent) => {
if (!board || (e.pointerType === "mouse" && e.button!== 0 && e.button!== 1)) return;
const sp = screenPt(e);
pointersRef.current.set(e.pointerId, sp);
(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

if (pointersRef.current.size === 2) {
// 双指缩放第一指可能已触发橡皮擦删除，取消这批待删除，别误删
for (const id of eraserPendingRef.current) {
const t = deleteTimers.get(id);
if (t) { window.clearTimeout(t); deleteTimers.delete(id); }
}
if (eraserPendingRef.current.size) {
const cancelIds = new Set(eraserPendingRef.current);
setDeletingIds((prev) => new Set([...prev].filter((x) => !cancelIds.has(x))));
eraserPendingRef.current.clear();
}
const pts = Array.from(pointersRef.current.values());
const [p1, p2] = pts as [Pt, Pt];
dragRef.current = {
kind: "pinch", startScreen: sp, startBoard: toBoard(sp), camStart: camera,
pinchDist: Math.hypot(p1.x - p2.x, p1.y - p2.y),
pinchCenter: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2},
};
setDraft(null);
setCropRect(null);
return;
}

const bp = toBoard(sp);
const target = e.target as HTMLElement;
const resizeEl = target.closest<HTMLElement>("[data-resize-id]");
const elNode = target.closest<HTMLElement>("[data-el-id]");
const elId = elNode?.dataset.elId;
const el = elId? elements.find((x) => x.id === elId): undefined;

if (tool === "eraser" && el) {
eraserPendingRef.current.add(el.id);
deleteElement(el);
return;
}
if (resizeEl?.dataset.resizeId) {
const orig = elements.find((x) => x.id === resizeEl.dataset.resizeId);
if (orig) {
dragRef.current = {
kind: "resize", startScreen: sp, startBoard: bp, camStart: camera,
elId: orig.id, orig,
};
return;
}
}
if (tool === "pen") {
dragRef.current = {
kind: "pen", startScreen: sp, startBoard: bp, camStart: camera, points: [bp],
};
setDraft({
id: "draft", type: "path", x: bp.x, y: bp.y, w: 1, h: 1,
points: [bp], color: penColor, author: "user",
});
return;
}
if (tool === "ellipse" || tool === "rect" || tool === "arrow") {
dragRef.current = { kind: "shape", startScreen: sp, startBoard: bp, camStart: camera};
setDraft({
id: "draft", type: "shape", x: bp.x, y: bp.y, w: 1, h: 1,
shape: tool, color: penColor, author: "user",
});
return;
}
if (tool === "crop") {
dragRef.current = { kind: "crop", startScreen: sp, startBoard: bp, camStart: camera};
setCropRect({ x: bp.x, y: bp.y, w: 0, h: 0});
return;
}
if (tool === "text" &&!el) {
const id = newId("text");
setElements((els) => [
...els,
{
id, type: "text", x: bp.x, y: bp.y, w: 320, h: 44, content: "",
color: penColor, fontSize: 20, author: "user",
},
]);
setEditingText({ id, value: ""});
setSelectedId(id);
return;
}
if (tool === "select" && el) {
setSelectedId(el.id);
const isHandle =!!target.closest("[data-drag-handle]");
const draggableBody = el.type === "text" || el.type === "shape" || el.type === "path";
if (isHandle || draggableBody) {
dragRef.current = {
kind: "move", startScreen: sp, startBoard: bp, camStart: camera,
elId: el.id, orig: el,
};
return;
}
// card body: let scroll/selection happen, don't pan
dragRef.current = null;
return;
}
if (tool === "select") setSelectedId(null);
dragRef.current = { kind: "pan", startScreen: sp, startBoard: bp, camStart: camera};
};

const onBoardPointerMove = (e: React.PointerEvent) => {
const sp = screenPt(e);
if (pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, sp);
const drag = dragRef.current;
if (!drag ||!board) return;

if (drag.kind === "pinch" && pointersRef.current.size >= 2) {
const pts = Array.from(pointersRef.current.values());
const [p1, p2] = pts as [Pt, Pt];
const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
const center = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2};
const startDist = drag.pinchDist?? dist;
const startCenter = drag.pinchCenter?? center;
const zoom = Math.min(3, Math.max(MIN_ZOOM, drag.camStart.zoom * (dist / Math.max(startDist, 1))));
const bx = (startCenter.x - drag.camStart.x) / drag.camStart.zoom;
const by = (startCenter.y - drag.camStart.y) / drag.camStart.zoom;
applyTransientCam({ zoom, x: center.x - bx * zoom, y: center.y - by * zoom }, drag.camStart);
return;
}

const bp = toBoard(sp);
switch (drag.kind) {
case "pan":
applyTransientCam({
...drag.camStart,
x: drag.camStart.x + (sp.x - drag.startScreen.x),
y: drag.camStart.y + (sp.y - drag.startScreen.y),
}, drag.camStart);
break;
case "move": {
if (!drag.orig) break;
const pane = chatPaneRef.current?.getBoundingClientRect();
const overChat = !!pane && e.clientX >= pane.left && e.clientX <= pane.right && e.clientY >= pane.top && e.clientY <= pane.bottom && window.innerWidth >= 700;
const dockChat = document.querySelector(".dock-chat")?.getBoundingClientRect();
const overDock = !!dockChat && e.clientX >= dockChat.left - 12 && e.clientX <= dockChat.right + 12 && e.clientY >= dockChat.top - 24 && e.clientY <= dockChat.bottom + 12;
setDropChatHot(overChat || overDock);
const dx = bp.x - drag.startBoard.x;
const dy = bp.y - drag.startBoard.y;
const orig = drag.orig;
setElements((els) => els.map((x) => (x.id === orig.id? shiftEl(orig, dx, dy): x)));
break;
}
case "resize": {
if (!drag.orig) break;
const orig = drag.orig;
setElements((els) =>
els.map((x) =>
x.id === orig.id
? {
...x,
w: Math.max(90, orig.w + (bp.x - drag.startBoard.x)),
h: Math.max(50, orig.h + (bp.y - drag.startBoard.y)),
autoH: false,
}
: x,
),
);
break;
}
case "pen": {
const points = [...(drag.points?? []), bp];
drag.points = points;
setDraft((d) => (d? {...d, points}: d));
break;
}
case "shape": {
const x = Math.min(drag.startBoard.x, bp.x);
const y = Math.min(drag.startBoard.y, bp.y);
setDraft((d) =>
d
? {
...d, x: d.shape === "arrow"? drag.startBoard.x: x,
y: d.shape === "arrow"? drag.startBoard.y: y,
w: Math.abs(bp.x - drag.startBoard.x),
h: Math.abs(bp.y - drag.startBoard.y),
x2: bp.x, y2: bp.y,
}
: d,
);
break;
}
case "crop": {
setCropRect({
x: Math.min(drag.startBoard.x, bp.x),
y: Math.min(drag.startBoard.y, bp.y),
w: Math.abs(bp.x - drag.startBoard.x),
h: Math.abs(bp.y - drag.startBoard.y),
});
break;
}
default:
break;
}
};

const onBoardPointerUp = (e: React.PointerEvent) => {
pointersRef.current.delete(e.pointerId);
if (dropChatHot && dragRef.current?.kind === "move" && dragRef.current.orig) {
const orig = dragRef.current.orig;
setElements((els) => els.map((x) => (x.id === orig.id ? orig : x)));
elementToStaging(orig);
setDropChatHot(false);
dragRef.current = null;
setDraft(null); setCropRect(null);
return;
}
setDropChatHot(false);
const drag = dragRef.current;
if (pointersRef.current.size > 0) return;
commitTransientCam();
dragRef.current = null;
if (!drag ||!board) return;

if (drag.kind === "pen" && draft?.points && draft.points.length > 1) {
const pts = draft.points;
const xs = pts.map((p) => p.x);
const ys = pts.map((p) => p.y);
const el: BoardEl = {
id: newId("path"), type: "path",
x: Math.min(...xs), y: Math.min(...ys),
w: Math.max(8, Math.max(...xs) - Math.min(...xs)),
h: Math.max(8, Math.max(...ys) - Math.min(...ys)),
points: pts, color: penColor, author: "user",
};
setElements((els) => [...els, el]);
setSelectedId(el.id);
}
if (drag.kind === "shape" && draft && (draft.w > 8 || draft.h > 8)) {
const el: BoardEl = {...draft, id: newId("shape")};
setElements((els) => [...els, el]);
setSelectedId(el.id);
}
if (drag.kind === "crop" && cropRect && cropRect.w > 24 && cropRect.h > 24) {
const rect = cropRect;
const cropSession = loadedSessionRef.current;
void captureBoardImage(visibleElements, rect)
.then((img) => {
if (loadedSessionRef.current !== cropSession) return;
setAttachments((prev) =>
[...prev, { kind: "image" as const, name: "白板框选截图",...img}].slice(0, 4),
);
openChat();
if (!input.trim()) setInput("这里我没看懂，讲一下");
showNotice("框选截图已附到对话，发送就能问 AI");
})
.catch(() => showNotice("截图失败，再框一次试试"));
}
setDraft(null);
setCropRect(null);
};

useEffect(() => {
const onKey = (e: KeyboardEvent) => {
if (e.key === "Escape") { setToolMenu(false); setLayoutMenu(false); }
const t = e.target as HTMLElement;
if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) return;
if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
const b = boardsRef.current.find((x) => x.elements.some((el) => el.id === selectedId));
if (b) setUndoSnapshot({ boardId: b.id, elements: b.elements, label: "已删除选中的内容" });
setElements((els) => els.filter((x) => x.id!== selectedId));
setSelectedId(null);
}
};
window.addEventListener("keydown", onKey);
return () => window.removeEventListener("keydown", onKey);
}, [selectedId, setElements]);

const askAboutSelected = () => {
if (!selected) return;
setFocusEl(selected);
openChat();
if (!input.trim()) setInput("这里我没看懂，讲一下");
};

const screenshotWholeBoard = async () => {
const shotSession = loadedSessionRef.current;
try {
const img = await captureBoardImage(visibleElements);
if (loadedSessionRef.current !== shotSession) return;
setAttachments((prev) =>
[...prev, { kind: "image" as const, name: "白板截图",...img}].slice(0, 4),
);
openChat();
showNotice("白板截图已附到对话");
} catch {
showNotice("截图失败");
}
};

  // ---- board management / transfer / mistakes ----
  const addBoard = async (name?: string, boardJson?: string) => {
    if (!activeSessionId) return null;
    const boardName = name ?? `白板 ${boards.length + 1}`;
    try {
      const created = await api.createBoard({ sessionId: activeSessionId, name: boardName, boardJson });
      const parsed = boardJson ? parseBoardJson(boardJson) : { elements: [], camera: { ...DEFAULT_CAMERA } };
      const nb: BoardState = { id: created.id, name: created.name, ...parsed };
      savedBoardRef.current.set(nb.id, JSON.stringify({ elements: nb.elements, camera: nb.camera }));
      setBoards((prev) => [...prev, nb]);
      setActiveBoardId(nb.id);
      return nb;
    } catch {
      showNotice("新建白板失败");
      return null;
    }
  };

  const removeBoard = async (id: number) => {
    if (boards.length <= 1) {
      showNotice("至少留一块白板");
      return;
    }
    const idx = boards.findIndex((b) => b.id === id);
    const next = boards.filter((b) => b.id !== id);
    setBoards(next);
    if (activeBoardId === id) setActiveBoardId(next[Math.max(0, idx - 1)]?.id ?? next[0]?.id ?? null);
    try {
      await api.deleteBoard({ id });
    } catch {
      showNotice("删除白板失败，刷新看看");
    }
  };

  const exportJson = (all: boolean) => {
    const payload = {
      app: "aizhu-xue-bai-ban", version: 1, exportedAt: new Date().toISOString(),
      boards: (all ? boards : board ? [board] : []).map((b) => ({
        name: b.name, elements: b.elements, camera: b.camera,
      })),
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
      all ? "全部白板.json" : `${board?.name ?? "白板"}.json`,
    );
    showNotice("JSON 已导出");
  };

  const importJson = async (file: File) => {
    try {
      const data = JSON.parse(await file.text()) as {
        boards?: { name?: string; elements?: BoardEl[]; camera?: Camera }[];
        elements?: BoardEl[]; camera?: Camera; name?: string;
      };
      const list = Array.isArray(data.boards)
        ? data.boards
        : Array.isArray(data.elements)
          ? [{ name: data.name ?? "导入的白板", elements: data.elements, camera: data.camera }]
          : [];
      if (!list.length) throw new Error("empty");
      for (const item of list) {
        await addBoard(
          (item.name ?? "导入的白板").slice(0, 60),
          JSON.stringify({ elements: item.elements ?? [], camera: item.camera ?? { ...DEFAULT_CAMERA } }),
        );
      }
      showNotice(`导入了 ${list.length} 块白板`);
      setPanel(null);
    } catch {
      showNotice("导入失败：不是有效的白板 JSON 文件");
    }
  };

  const mistakesQuery = useQuery({
    queryKey: ["mistakes"],
    queryFn: () => api.listMistakes({}),
    enabled: panel === "mistakes",
  });
  const [mistakeSubject, setMistakeSubject] = useState("数学");
  const [mistakeFilter, setMistakeFilter] = useState("全部");
  const saveMistake = useMutation({
    mutationFn: () =>
      api.addMistake({
        subject: mistakeSubject,
        title: board?.name ?? "白板",
        boardJson: JSON.stringify({ elements: board?.elements ?? [], camera: board?.camera }),
        note: "",
      }),
    onSuccess: () => {
      setPanel(null);
      showNotice(`已存入错题本（${mistakeSubject}）`);
      void queryClient.invalidateQueries({ queryKey: ["mistakes"] });
    },
    onError: () => showNotice("存入错题本失败"),
  });

  const openMistake = async (m: { title: string; boardJson: string }) => {
    await addBoard(`错题·${m.title}`.slice(0, 60), m.boardJson);
    setPanel(null);
    setTab("board");
    showNotice("错题已打开成一块新白板，复习吧");
  };

  const [testResult, setTestResult] = useState("");
  const [testing, setTesting] = useState(false);
  const [modelList, setModelList] = useState<string[]>([]);
  const [modelListMsg, setModelListMsg] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const fetchModelList = async () => {
    if (!settings.baseUrl.trim()) { setModelListMsg("先填 Base URL，再获取模型列表"); return; }
    setLoadingModels(true); setModelListMsg("");
    try {
      const r = await api.listModels({ config: { baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model, temperature: settings.temperature } });
      setModelList(r.models);
      setModelListMsg(r.message);
    } catch (e) {
      setModelList([]);
      setModelListMsg(`获取模型列表失败：${e instanceof Error ? e.message : String(e)}。也可以手动填模型名。`);
    } finally { setLoadingModels(false); }
  };
  const testCustomApi = async () => {
    setTesting(true);
    setTestResult("");
    try {
      const r = await api.testApi({
        config: {
          baseUrl: settings.baseUrl, apiKey: settings.apiKey,
          model: settings.model, temperature: settings.temperature,
        },
      });
      setTestResult(r.message);
    } catch (e) {
      setTestResult(e instanceof Error ? e.message : "测试失败");
    } finally {
      setTesting(false);
    }
  };

  const startQuiz = () => {
    setQuizAnswering(true);
    void sendMessage(
      "出题模式：根据刚才讲的内容，出 1 道同类题（难度相近、换数字/情境），把题目写到白板新卡片上，留出作答区，不要写答案。我在白板上作答，写完点交卷你再批改。",
      { keepInput: true },
    );
  };

  const submitQuiz = async () => {
    setQuizAnswering(false);
    try {
      const img = await captureBoardImage(visibleElements);
      await sendMessage(
        "交卷批改：图片是我白板上的作答。批改对错，圈出错的那一步并批注，讲清错因，再给正确答案的简要过程。",
        { extraAttachments: [{ kind: "image", name: "作答截图", ...img }], keepInput: true },
      );
    } catch {
      showNotice("作答截图失败");
    }
  };

  // ---- element rendering ----
  const badge = (el: BoardEl) => (
    <span
      style={{ fontSize: 11 }}
      className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-px font-semibold ${
        el.author === "user" ? "bg-red-100 text-[var(--red)] dark:bg-red-950" : "bg-[var(--accent-soft)] text-[var(--accent)]"
      }`}
    >
      {el.author === "user" ? "我" : "AI"}
    </span>
  );

  const renderShape = (el: BoardEl) => {
    const color = el.color ?? (el.author === "user" ? RED : INK);
    const common = {
      "data-el-id": el.id,
      stroke: color, strokeWidth: 2.6 / Math.max(camera.zoom, 0.35),
      fill: "none", strokeLinecap: "round" as const,
      style: { pointerEvents: "stroke" as const, cursor: tool === "select" ? "move" : undefined },
    };
    let node: React.ReactNode = null;
    if (el.type === "path" && el.points?.length) {
      node = (
        <polyline
          {...common}
          points={el.points.map((p) => `${p.x},${p.y}`).join(" ")}
          strokeLinejoin="round"
        />
      );
    } else if (el.shape === "ellipse") {
      node = <ellipse {...common} cx={el.x + el.w / 2} cy={el.y + el.h / 2} rx={el.w / 2} ry={el.h / 2} />;
    } else if (el.shape === "rect") {
      node = <rect {...common} x={el.x} y={el.y} width={el.w} height={el.h} rx={6} />;
    } else if (el.shape === "underline") {
      node = <line {...common} x1={el.x} y1={el.y + el.h} x2={el.x + el.w} y2={el.y + el.h} />;
    } else {
      const x2 = el.x2 ?? el.x + el.w;
      const y2 = el.y2 ?? el.y + el.h;
      const ang = Math.atan2(y2 - el.y, x2 - el.x);
      const ah = 15;
      node = (
        <g {...common}>
          <line x1={el.x} y1={el.y} x2={x2} y2={y2} />
          {el.shape === "arrow" && (
            <>
              <line x1={x2} y1={y2} x2={x2 - ah * Math.cos(ang - 0.42)} y2={y2 - ah * Math.sin(ang - 0.42)} />
              <line x1={x2} y1={y2} x2={x2 - ah * Math.cos(ang + 0.42)} y2={y2 - ah * Math.sin(ang + 0.42)} />
            </>
          )}
        </g>
      );
    }
    return (
      <g key={el.id}>
        {selectedId === el.id && (
          <rect
            x={el.x - 6} y={el.y - 6} width={el.w + 12} height={el.h + 12}
            fill="none" stroke="var(--red)" strokeDasharray="6 5"
            strokeWidth={1.6 / Math.max(camera.zoom, 0.35)} rx={8}
            style={{ pointerEvents: "none" }}
          />
        )}
        {node}
        {el.label && (
          <text
            x={el.x} y={el.y - 10} fill={color} fontSize={17} fontWeight={600}
            style={{ fontFamily: "'STKaiti','KaiTi',serif", pointerEvents: "none" }}
          >
            {el.label}
          </text>
        )}
      </g>
    );
  };

  const renderCard = (el: BoardEl) => {
    const isSelected = selectedId === el.id;
    // Board-unit geometry: the layer transform scales everything, so
    // text size is exactly proportional to camera zoom.
    const z = camera.zoom;
    const sx = el.x, sy = el.y;
    const sw = el.w, sh = el.h;
    const screenW = el.w * z, screenH = el.h * z;
    if (el.type === "text") {
      return (
        <div
          key={el.id}
          data-el-id={el.id}
          className={`board-el-in absolute${deletingIds.has(el.id) ? " is-deleting" : ""}`}
          style={{ left: sx, top: sy, width: sw, minHeight: sh }}
          onDoubleClick={() => setEditingText({ id: el.id, value: el.content ?? "" })}
        >
          {editingText?.id === el.id ? (
            <textarea
              aria-label="编辑批注文字"
              autoFocus
              value={editingText.value}
              onChange={(e) => setEditingText({ id: el.id, value: e.target.value })}
              onBlur={() => {
                const value = editingText.value.trim();
                setElements((els) =>
                  value
                    ? els.map((x) => (x.id === el.id ? { ...x, content: value } : x))
                    : els.filter((x) => x.id !== el.id),
                );
                setEditingText(null);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="font-hand w-full rounded-lg border-2 border-dashed border-[var(--red)] bg-[var(--card)] p-2 outline-none"
              style={{ color: el.color ?? RED, fontSize: el.fontSize ?? 20 }}
              rows={2}
            />
          ) : (
            <div
              className={`font-hand flex items-start gap-1.5 whitespace-pre-wrap ${
                isSelected ? "rounded-lg outline-2 outline-dashed outline-[var(--red)]" : ""
              }`}
              style={{ color: el.color ?? RED, fontSize: el.fontSize ?? 20, lineHeight: 1.35 }}
            >
              {el.author === "user" && badge(el)}
              <span>{el.content}</span>
            </div>
          )}
        </div>
      );
    }
    return (
      <div
        key={el.id}
        data-el-id={el.id} data-selected={isSelected}
        className={`board-el-in${deletingIds.has(el.id) ? " is-deleting" : ""} absolute flex flex-col overflow-hidden board-card rounded-2xl border bg-[var(--card)] ${
          isSelected ? "border-[var(--accent)]" : "border-[var(--border)]"
        }`}
        style={{ left: sx, top: sy, width: sw, height: sh }}
      >
        <div
          data-drag-handle
          title="拖动移动 · 双击编辑内容"
          onDoubleClick={() => openEditor(el)}
          className="flex shrink-0 cursor-move items-center gap-2 border-b border-[var(--border)] bg-black/[0.03] px-3 select-none dark:bg-white/[0.04]"
          style={{ touchAction: "none", height: 38 }}
        >
          {badge(el)}
          <span className="font-hand min-w-0 flex-1 truncate font-bold" style={{ fontSize: 15 }}>
            {el.title ?? (el.type === "html" ? "交互演示" : el.type === "image" ? "图片" : el.type === "document" ? "文档" : "板书")}
          </span>
          {el.type === "html" && (
            <>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-100 px-1.5 py-px font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" style={{ fontSize: 11 }}>
                <MousePointerClick size={12} /> 可互动
              </span>
              <button
                type="button"
                aria-label={htmlLockedId === el.id ? "解锁 HTML 组件，开始操作" : "锁定 HTML 组件，以便拖动画布"}
                title={htmlLockedId === el.id ? "解锁后可拖滑杆/点选" : "锁定后手指/鼠标可穿过它拖动画布"}
                className="rounded-md px-2 py-0.5 font-medium text-[var(--accent)] hover:bg-black/5"
                style={{ fontSize: 12, minHeight: 0, minWidth: 0 }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setHtmlLockedId(htmlLockedId === el.id || htmlLockedId === `open:${el.id}` ? (htmlLockedId === `open:${el.id}` ? el.id : `open:${el.id}`) : el.id)}
              >
                {htmlLockedId === el.id || (screenW > window.innerWidth * 0.92 && screenH > window.innerHeight * 0.8 && htmlLockedId !== `open:${el.id}`) ? "点我操作" : "锁定"}
              </button>
            </>
          )}
        </div>
        <div
          className="board-card-scroll min-h-0 flex-1"
          style={{ touchAction: "pan-y", overflow: el.type === "html" ? "hidden" : "auto" }}
        >
          {el.type === "image" && el.url ? (
            <img src={el.url} alt={el.title ?? "白板图片"} className="h-full w-full object-contain" draggable={false} />
          ) : el.type === "html" ? (
            <iframe
              ref={(node) => {
                // 注意：内联 ref 回调每次渲染都会被 React 先以 null 再以 node 调用一遍，
                // 这里只能维护 frame 引用，绝不能清 srcDoc 缓存——否则学生每操作一次（状态回传 →
                // el.state 变 → 重渲染），srcDoc 就用新状态重算、iframe 整页重载，组件里的 JS
                // 状态全部「弹回」初始。缓存由下面的 effect 在卡片真正消失后清理。
                const key = `${board?.id ?? 0}:${el.id}`;
                if (node) htmlFrameRefs.current.set(key, node);
                else htmlFrameRefs.current.delete(key);
              }}
              title={el.title ?? "HTML 演示"}
              sandbox="allow-scripts"
              srcDoc={(() => {
                const content = el.content ?? "";
                const key = `${board?.id ?? 0}:${el.id}`;
                const cached = htmlSrcRef.current.get(key);
                if (cached && cached.content === content) return cached.src;
                const src = wrapInteractiveHtml(content, 1, el.state);
                htmlSrcRef.current.set(key, { content, src });
                return src;
              })()}
              className="block h-full w-full border-0 bg-white"
              style={{ pointerEvents: htmlLockedId === el.id || (screenW > window.innerWidth * 0.92 && screenH > window.innerHeight * 0.8 && htmlLockedId !== `open:${el.id}`) ? "none" : "auto" }}
            />
          ) : (
            <div
              ref={measureCardBody}
              data-measure-id={el.id} data-measure-len={(el.content ?? "").length}
              style={{ fontSize: 15, padding: "12px 16px" }}
            >
              <Markdown text={el.content ?? ""} className="text-[var(--text)]" />
            </div>
          )}
        </div>
        {isSelected && (
          <div
            data-resize-id={el.id}
            aria-label="拖动改大小"
            className="absolute right-0 bottom-0 cursor-nwse-resize"
            style={{ touchAction: "none", width: 24 / Math.max(z, 0.5), height: 24 / Math.max(z, 0.5) }}
          >
            <div className="absolute right-1 bottom-1 h-3.5 w-3.5 rounded-sm border-2 border-[var(--red)] bg-[var(--card)]" />
          </div>
        )}
      </div>
    );
  };

  const toolBtn = (t: Tool, label: string, Icon: typeof MousePointer2, extra = "") => (
    <button
      key={t}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={tool === t}
      onClick={() => { setTool(t); setToolMenu(false); }}
      className={`ui-tool ${extra} ${
        tool === t
          ? "bg-[var(--accent)] text-[var(--on-accent)] shadow"
          : "text-[var(--dim)] hover:bg-black/5 hover:text-[var(--text)] dark:hover:bg-white/10"
      }`}
    >
      <Icon size={18} />
    </button>
  );

  const examples: [string, string, string][] = [
    ["正弦函数互动演示", "拖滑杆改 A、ω 看图像", "讲正弦函数 y=A·sin(ωx)：做个能拖滑杆改 A 和 ω 的互动演示"],
    ["导数与切线斜率", "拖切点看 f′(x₀) 正负", "导数的几何意义：做个能拖动切点的互动图，看切线斜率怎么变"],
    ["平抛运动模拟", "调初速、高度看轨迹", "平抛运动：做个能调初速度和高度、点发射看轨迹的模拟"],
    ["板书讲一道题", "f(x)=x³-3x 求单调区间", "这道题：已知 f(x)=x³-3x，求单调区间，板书步骤"],
  ];

  return (
    <div className={`app-root${immersive ? " is-immersive" : ""}`}>
      <div className="app-shell" data-layout={portraitLayout} data-chat-collapsed={chatCollapsed || undefined} data-grip-dragging={gripDragging || undefined} data-col-dragging={colDragging || undefined} data-chat-full={chatRatio >= 0.9 || undefined} data-chat-min={(portraitLayout === "columns" && chatMin) || undefined} style={{ "--chat-size": `${Math.round(chatRatio*100)}%`, "--float-x": `${floatRect.x}px`, "--float-y": `${floatRect.y}px`, "--float-w": `${floatRect.w}px`, "--float-h": `${floatRect.h}px`, "--chat-occlusion": `${chatOcclusion}px`, ...(portraitLayout === "columns" && chatMin ? { "--chat-width": "52px" } : portraitLayout === "columns" && chatWidthEff != null ? { "--chat-width": `${chatWidthEff}px` } : {}) } as React.CSSProperties}>
        {/* ---------- board pane ---------- */}
        <section className="board-pane" aria-label="白板">
          <div className="board-header">
            {/* board tabs */}
            <div className="board-sheets">
              <Layers size={15} className="ml-1 mr-1 shrink-0 text-[var(--dim)]" />
              {boards.map((b) => (
                <div
                  key={b.id}
                  className={`sheet-tab group ${
                    b.id === board?.id
                      ? "bg-[var(--board)] font-semibold shadow-[inset_0_0_0_1px_var(--border)]"
                      : "text-[var(--dim)] hover:bg-black/5 dark:hover:bg-white/10"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`切换到白板 ${b.name}`}
                    onClick={() => { setActiveBoardId(b.id); setSelectedId(null); }}
                    onDoubleClick={() => setRenamingBoard(b.name)}
                    className="sheet-name"
                  >
                    {b.name}
                  </button>
                  {b.id === board?.id && (
                    <>
                      <button
                        type="button" aria-label="重命名白板" title="重命名"
                        className="ui-icon"
                        onClick={() => setRenamingBoard(b.name)}
                      >
                        <Pencil size={13} />
                      </button>
                      {boards.length > 1 && (
                        <button
                          type="button" aria-label="删除这块白板" title="删除这块白板"
                          className="ui-icon ui-danger"
                          onClick={() => void removeBoard(b.id)}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              ))}
              <button
                type="button" aria-label="新建白板" title="新建白板"
                onClick={() => void addBoard()}
                className="sheet-add"
              >
                <Plus size={15} /> 新白板
              </button>
              {renamingBoard !== null && board && (
                <form
                  className="flex shrink-0 items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = renamingBoard.trim().slice(0, 60);
                    if (name) {
                      updateBoard(board.id, (b) => ({ ...b, name }));
                      void api.renameBoard({ id: board.id, name }).catch(() => showNotice("改名保存失败"));
                    }
                    setRenamingBoard(null);
                  }}
                >
                  <input
                    aria-label="白板新名字" autoFocus value={renamingBoard}
                    onChange={(e) => setRenamingBoard(e.target.value)}
                    className="ui-input w-36"
                  />
                  <button type="submit" aria-label="确认改名" className="ui-action ui-primary">
                    <Check size={14} />
                  </button>
                </form>
              )}
            </div>
            {/* toolbar */}
            <div className="toolbar-wrap">
            <div
              ref={toolbarRef}
              className="board-toolbar"
              data-fade-left={toolbarFade.left}
              data-fade-right={toolbarFade.right}
              onScroll={updateToolbarFade}
            >
              {toolBtn("select", "选择/拖动元素", MousePointer2)}
              {toolBtn("pan", "拖动画布", Hand)}
              {toolBtn("pen", "画笔批注", PenLine)}
              {toolBtn("ellipse", "圈一块", Circle)}
              {toolBtn("text", "写批注文字", Type)}
              {toolBtn("crop", "框选截图问 AI", Crop)}
              {toolBtn("eraser", "橡皮（点元素删除）", Eraser)}
              {toolBtn("rect", "矩形框", Square, "toolbar-secondary")}
              {toolBtn("arrow", "箭头", ArrowUpRight, "toolbar-secondary")}
              <span className="ui-separator toolbar-secondary" />
              {COLORS.map((c) => (
                <button
                  key={c} type="button" aria-label={`批注颜色 ${c}`} title="批注颜色"
                  aria-pressed={penColor === c}
                  onClick={() => setPenColor(c)}
                  className={`pen-swatch toolbar-secondary ${penColor === c ? "is-selected" : ""}`}
                  style={{ background: c, minHeight: 28 }}
                />
              ))}
              <span className="ui-separator toolbar-secondary" />
              <div className="tool-group toolbar-secondary" role="group" aria-label="图层显示">
                {([["all", "全部"], ["ai", "AI"], ["user", "我的"]] as [Layer, string][]).map(([v, label]) => (
                  <button
                    key={v} type="button" aria-label={`图层：${label}`}
                    onClick={() => setLayer(v)}
                    className={layer === v ? "bg-[var(--surface)] font-semibold text-[var(--accent)] shadow-sm" : "text-[var(--dim)]"}
aria-pressed={layer === v}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="ui-separator toolbar-secondary" />
              <button type="button" aria-label="往白板贴图片或文档" title="往白板贴图片/文档"
                className="ui-action toolbar-secondary"
                onClick={() => boardFileRef.current?.click()}>
                <ImagePlus size={17} /><span className="hidden lg:inline">贴图/文档</span>
              </button>
              <input
                ref={boardFileRef} type="file" multiple accept="image/*,.txt,.md,.csv,.json,.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden"
                aria-label="选择要贴到白板的文件"
                onChange={(e) => { if (e.target.files) void placeFilesOnBoard(e.target.files); e.target.value = ""; }}
              />
              <button type="button" aria-label="截图整块白板发给 AI" title="截图整板问 AI"
                className="ui-icon toolbar-secondary"
                onClick={() => void screenshotWholeBoard()}>
                <CameraIcon size={17} />
              </button>
              <button type="button" aria-label="存入错题本" title="存入错题本"
                className="ui-action toolbar-secondary"
                onClick={() => setPanel("saveMistake")}>
                <BookmarkPlus size={17} /><span className="hidden lg:inline">存错题</span>
              </button>
              <button type="button" aria-label="导入导出白板" title="导入/导出"
                className="ui-icon toolbar-secondary"
                onClick={() => setPanel("transfer")}>
                <Download size={17} />
              </button>
              <button
                type="button" aria-label={confirmClear ? "确认清空白板" : "清空白板"}
                title="清空白板"
                className={`ui-action toolbar-secondary ${confirmClear ? "!bg-[var(--red)] font-semibold !text-white" : "ui-danger"}`}
                onClick={() => {
                  if (confirmClear) {
                    snapshotForUndo("已清空这块白板");
                    setElements(() => []);
                    setSelectedId(null);
                    setConfirmClear(false);
                  } else {
                    setConfirmClear(true);
                    window.setTimeout(() => setConfirmClear(false), 3000);
                  }
                }}>
                <Trash2 size={16} />{confirmClear && "确认清空？"}
              </button>
              <button type="button" aria-label="更多工具：颜色、图层与白板操作" title="更多工具"
                aria-expanded={toolMenu}
                className="ui-tool toolbar-more-btn"
                onClick={() => setToolMenu((v) => !v)}>
                <MoreHorizontal size={19} />
              </button>
            </div>
            {toolbarFade.right && (
              <button
                type="button"
                aria-label="工具栏还有更多工具，点此向右滚动"
                title="还有更多工具"
                className="toolbar-more"
                onClick={() => toolbarRef.current?.scrollBy({ left: 260, behavior: "smooth" })}
              >
                <ChevronRight size={18} />
              </button>
            )}
            </div>
            {toolMenu && (
              <>
                <button type="button" aria-label="关闭更多工具" className="menu-backdrop" onClick={() => setToolMenu(false)} />
                <div className="tool-menu" role="menu" aria-label="更多工具">
                  <div className="tool-menu-section">
                    <div className="tool-menu-title">批注颜色</div>
                    <div className="tool-menu-colors">
                      {COLORS.map((c) => (
                        <button key={c} type="button" aria-label={`批注颜色 ${c}`} aria-pressed={penColor === c}
                          onClick={() => setPenColor(c)}
                          className={`pen-swatch ${penColor === c ? "is-selected" : ""}`}
                          style={{ background: c, minHeight: 28 }} />
                      ))}
                    </div>
                  </div>
                  <div className="tool-menu-section">
                    <div className="tool-menu-title">更多批注</div>
                    <div className="tool-menu-grid">
                      <button type="button" className="tool-menu-item" aria-pressed={tool === "rect"}
                        onClick={() => { setTool("rect"); setToolMenu(false); }}><Square size={17} />矩形框</button>
                      <button type="button" className="tool-menu-item" aria-pressed={tool === "arrow"}
                        onClick={() => { setTool("arrow"); setToolMenu(false); }}><ArrowUpRight size={17} />箭头</button>
                    </div>
                  </div>
                  <div className="tool-menu-section">
                    <div className="tool-menu-title">图层显示</div>
                    <div className="tool-group tool-menu-layer" role="group" aria-label="图层显示">
                      {([["all", "全部"], ["ai", "只看 AI"], ["user", "只看我的"]] as [Layer, string][]).map(([v, label]) => (
                        <button key={v} type="button" aria-label={`图层：${label}`} aria-pressed={layer === v}
                          onClick={() => setLayer(v)}
                          className={layer === v ? "bg-[var(--surface)] font-semibold text-[var(--accent)] shadow-sm" : "text-[var(--dim)]"}>
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="tool-menu-section">
                    <div className="tool-menu-title">白板操作</div>
                    <div className="tool-menu-grid">
                      <button type="button" className="tool-menu-item"
                        onClick={() => { setToolMenu(false); boardFileRef.current?.click(); }}><ImagePlus size={17} />贴图/文档</button>
                      <button type="button" className="tool-menu-item"
                        onClick={() => { setToolMenu(false); void screenshotWholeBoard(); }}><CameraIcon size={17} />截图问 AI</button>
                      <button type="button" className="tool-menu-item"
                        onClick={() => { setToolMenu(false); setPanel("saveMistake"); }}><BookmarkPlus size={17} />存错题</button>
                      <button type="button" className="tool-menu-item"
                        onClick={() => { setToolMenu(false); setPanel("mistakes"); }}><BookOpenCheck size={17} />错题本</button>
                      <button type="button" className="tool-menu-item"
                        onClick={() => { setToolMenu(false); setPanel("transfer"); }}><Download size={17} />导入/导出</button>
                      <button type="button" className={`tool-menu-item is-danger ${confirmClear ? "is-confirm" : ""}`}
                        onClick={() => {
                          if (confirmClear) {
                            snapshotForUndo("已清空这块白板");
                            setElements(() => []); setSelectedId(null); setConfirmClear(false); setToolMenu(false);
                          } else {
                            setConfirmClear(true);
                            window.setTimeout(() => setConfirmClear(false), 3000);
                          }
                        }}><Trash2 size={17} />{confirmClear ? "确认清空？" : "清空白板"}</button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* canvas */}
          <div
            ref={boardWrapRef}
            role="application"
            aria-label="无限白板，可拖动缩放批注"
            className="board-viewport"
            style={{
              backgroundColor: "var(--board)",
              backgroundImage: "radial-gradient(circle, var(--dot) 1.3px, transparent 1.3px)",
              backgroundSize: `${(()=>{let g=24*camera.zoom;while(g<18)g*=2;while(g>40)g/=2;return g;})()}px ${(()=>{let g=24*camera.zoom;while(g<18)g*=2;while(g>40)g/=2;return g;})()}px`,
              backgroundPosition: `${camera.x}px ${camera.y}px`,
              touchAction: "none",
              cursor: tool === "pan" ? "grab" : tool === "select" ? "default" : "crosshair",
            }}
            onPointerDown={onBoardPointerDown}
            onPointerMove={onBoardPointerMove}
            onPointerUp={onBoardPointerUp}
            onPointerCancel={()=>{pointersRef.current.clear();dragRef.current=null;setDraft(null);setCropRect(null);setDropChatHot(false);commitTransientCam();}}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const msgId = e.dataTransfer.getData("application/x-mozhi-msg");
              if (msgId) { e.preventDefault(); const m = messages.find((x) => x.id === msgId); if (m) messageToBoard(m); return; }
              e.preventDefault();
              if (e.dataTransfer.files.length) {
                void placeFilesOnBoard(e.dataTransfer.files, toBoard(screenPt(e as unknown as React.PointerEvent)));
              }
            }}
          >
            <div
              ref={boardLayerRef}
              className="absolute top-0 left-0 h-0 w-0"
              style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`, transformOrigin: "0 0" }}
            >
              {visibleElements.filter((e) => e.type !== "shape" && e.type !== "path").map(renderCard)}
              <svg
                className="pointer-events-none absolute top-0 left-0 z-[2] overflow-visible"
                width={1} height={1} aria-hidden
              >
                {visibleElements.filter((e) => e.type === "shape" || e.type === "path").map(renderShape)}
                {draft && renderShape(draft)}
              </svg>
              {cropRect && (
                <div
                  className="pointer-events-none absolute rounded border-2 border-dashed border-[var(--red)] bg-[var(--red)]/10"
                  style={{
                    left: cropRect.x, top: cropRect.y,
                    width: cropRect.w, height: cropRect.h,
                  }}
                />
              )}
            </div>

            {elements.length === 0 && (
              <div className="board-empty">
                <GraduationCap size={38} strokeWidth={1.6} />
                <p className="empty-title">从这里开始学习</p>
                <p className="empty-description">
                  拍题发过去，AI 在白板上板书、批注，还能做互动演示；圈住没懂处也能问。
                </p>
                <div className="empty-suggestions">
                  {examples.map(([label, desc, prompt]) => (
                    <button
                      key={label} type="button"
                      className="empty-suggestion"
                      aria-label={`试试：${label}`}
                      onClick={() => { openChat(); void sendMessage(prompt, { keepInput: true }); }}
                    >
                      <span className="empty-suggestion-label">{label}</span>
                      <span className="empty-suggestion-desc">{desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="zoom-dock" onPointerDown={(e) => e.stopPropagation()}>
              <button type="button" aria-label="缩小" className="zoom-dock-btn"
                onClick={() => { const w=boardWrapRef.current; const sx=(w?.clientWidth??800)/2, sy=(w?.clientHeight??600)/2, nz=Math.max(MIN_ZOOM,camera.zoom/1.25), r=nz/camera.zoom; setCamera({zoom:nz,x:sx-(sx-camera.x)*r,y:sy-(sy-camera.y)*r}); }}>
                <ZoomOut size={16} />
              </button>
              <button type="button" aria-label="恢复100%阅读比例" title="恢复100%" className="zoom-value"
                onClick={()=>{const w=boardWrapRef.current;const sx=(w?.clientWidth??800)/2,sy=(w?.clientHeight??600)/2,r=1/camera.zoom;setCamera({zoom:1,x:sx-(sx-camera.x)*r,y:sy-(sy-camera.y)*r});}}>
                {Math.round(camera.zoom * 100)}%
              </button>
              <button type="button" aria-label="放大" className="zoom-dock-btn"
                onClick={() => { const w=boardWrapRef.current; const sx=(w?.clientWidth??800)/2, sy=(w?.clientHeight??600)/2, nz=Math.min(MAX_ZOOM,camera.zoom*1.25), r=nz/camera.zoom; setCamera({zoom:nz,x:sx-(sx-camera.x)*r,y:sy-(sy-camera.y)*r}); }}>
                <ZoomIn size={16} />
              </button>
              <span className="zoom-dock-divider" aria-hidden="true" />
              <button type="button" aria-label="回到全部内容" title="回到全部内容" className="zoom-dock-btn"
                onClick={() => {
                  if (!elements.length) { setCamera({ ...DEFAULT_CAMERA }); return; }
                  fitCamera({
                    x: Math.min(...elements.map((e) => e.x)) - 30,
                    y: Math.min(...elements.map((e) => e.y)) - 30,
                    w: Math.max(...elements.map((e) => e.x + e.w)) - Math.min(...elements.map((e) => e.x)) + 60,
                    h: Math.max(...elements.map((e) => e.y + e.h)) - Math.min(...elements.map((e) => e.y)) + 60,
                  });
                }}>
                <Scan size={16} />
              </button>
            </div>

            {selected && (
              <div onPointerDown={(e)=>e.stopPropagation()} className="selection-bar">
                <span className="selection-label">
                  {selected.author === "user" ? "我" : "AI"}的{selected.type === "shape" || selected.type === "path" ? "批注" : "内容"}
                </span>
                <button type="button" onClick={askAboutSelected}
                  className="selection-primary">
                  <Sparkles size={14} /> 问 AI 这里
                </button>
                <button type="button" aria-label="发到对话" title="加入备选区发给 AI"
                  className="selection-action"
                  onClick={() => elementToStaging(selected)}>
                  <Send size={14} /> 发到对话
                </button>
                <button type="button" aria-label="缩小这张卡" title="把这张卡缩小一半"
                  className="selection-action"
                  onClick={() => setElements((els) => els.map((x) => x.id === selected.id ? { ...x, w: Math.max(160, x.w / 2), h: Math.max(110, x.h / 2), autoH: false } : x))}>
                  缩小
                </button>
                <button type="button" aria-label="收起这张卡" title="收成小卡，不占画布"
                  className="selection-action"
                  onClick={() => setElements((els) => els.map((x) => x.id === selected.id ? { ...x, w: Math.min(x.w, 300), h: Math.min(x.h, 200), autoH: false } : x))}>
                  收起
                </button>
                <button type="button" aria-label="编辑选中内容" title="编辑内容"
                  className="selection-action"
                  onClick={() => openEditor(selected)}>
                  <Pencil size={14} /> 编辑
                </button>
                <button type="button" aria-label="复制一份" title="复制一份"
                  className="ui-icon"
                  onClick={() => duplicateElement(selected)}>
                  <Copy size={15} />
                </button>
                <button type="button" aria-label="删除选中元素" title="删除（可撤销）"
                  className="ui-icon ui-danger"
                  onClick={() => deleteElement(selected)}>
                  <Trash2 size={15} />
                </button>
              </div>
            )}
          </div>
        </section>

        {/* 左右分栏：拖动调对话宽度，双击恢复默认 */}
        {portraitLayout === "columns" && visibleChat && !chatMin && (
          <div
            className="chat-resize-divider"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整对话宽度，拖到最窄收起，拖宽接近全屏，双击恢复默认"
            title="拖动调整对话宽度，拖到最窄收起，拖宽接近全屏，双击恢复默认"
            tabIndex={0}
            onPointerDown={dragChatWidth}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              const cur = chatPaneRef.current?.getBoundingClientRect().width ?? chatWidthEff ?? 360;
              const next = Math.round(Math.min(chatWidthMax, Math.max(120, cur + (e.key === "ArrowLeft" ? 16 : -16))));
              if (next < 175) { setChatWidth(Math.round(Math.min(Math.max(300, cur), Math.max(360, window.innerWidth * 0.55)))); setChatMin(true); }
              else setChatWidth(next);
            }}
          />
        )}

        {/* ---------- chat pane ---------- */}
        <section
          ref={chatPaneRef}
          className={`chat-pane ${visibleChat ? "" : "chat-closed"} ${dropChatHot ? "drop-hot" : ""}`}
data-layout={effectiveLayout}
          aria-label="AI 对话区"
        >
          {portraitLayout === "columns" && chatMin && (
            <button type="button" className="chat-min-expand" aria-label="展开对话" title="展开对话" onClick={() => setChatMin(false)}>
              <MessageSquareText size={19} />
              <span>对话</span>
              {thinking && <span className="activity-dot" />}
            </button>
          )}
          <div className="float-bar"><div className="float-drag" onPointerDown={dragFloat("move")}><MessageSquareText size={16}/> AI 对话小窗（拖动移动）</div><button type="button" aria-label={floatFull ? "还原小窗大小" : "展开小窗接近全屏"} title={floatFull ? "还原小窗" : "展开接近全屏"} className="ui-icon" onClick={toggleFloatFull}><Maximize size={16}/></button><button type="button" aria-label="最小化小窗" className="ui-icon" onClick={()=>setFloatMin(true)}><Minimize size={17}/></button><div className="float-resize" aria-label="拖动缩放小窗" onPointerDown={dragFloat("resize")}>↘</div></div>
          <div className="chat-grip" role="button" aria-label="拖动调整对话高度，拖满接近全屏，拖到最下收起不挡白板，双击切换大小" title="拖动调整高度，拖满接近全屏，拖到最下收起；双击切换大小" onPointerDown={(e)=>{e.preventDefault();const y0=e.clientY,r0=chatRatio;let moved=false;setGripDragging(true);let raf=0;const mv=(ev:PointerEvent)=>{if(Math.abs(ev.clientY-y0)>3)moved=true;const v=Math.min(.97,Math.max(0,r0+(y0-ev.clientY)/window.innerHeight));cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>setChatRatio(v));};const up=()=>{window.removeEventListener("pointermove",mv);window.removeEventListener("pointerup",up);window.removeEventListener("pointercancel",up);setGripDragging(false);if(!moved){const now=Date.now();if(now-gripTapRef.current<400){gripTapRef.current=0;setChatRatio((r)=>r<=0.02?0.42:r<0.53?0.65:r<0.9?0.97:0.42);}else{gripTapRef.current=now;if(r0<=0.02)setChatRatio(0.42);}}else if(moved)setChatRatio((r)=>{if(r<0.14)return 0;if(r>=0.9)return 0.97;const stop=[0.28,0.42,0.65].find((x)=>Math.abs(x-r)<0.035);return stop??r;});};window.addEventListener("pointermove",mv);window.addEventListener("pointerup",up);window.addEventListener("pointercancel",up);}}><span className="chat-grip-label">对话已收起 · 点一下展开</span></div>
          <div className="chat-header">
            <button type="button" aria-label="历史会话" title="历史会话"
              className="ui-icon"
              onClick={() => setPanel("history")}>
              <History size={18} />
            </button>
            <div className="chat-heading">
              <div className="chat-title">{sessionTitle}</div>
              <div className="chat-subtitle">
                {settings.mode === "custom" ? `自定义 API · ${settings.model || "未填模型"}` : "内置模型"}
              </div>
            </div>
            <button type="button" aria-label="新会话" title="新会话"
              className="ui-icon"
              onClick={() => { if (thinking) { showNotice("老师正在写，等这一轮回完再新建会话"); return; } createSession.mutate(); }}>
              <Plus size={18} />
            </button>
            <button
              type="button"
              aria-label={settings.autoSpeak ? "关闭 AI 自动朗读" : "开启 AI 自动朗读"}
              title={settings.autoSpeak ? "自动朗读：开" : "自动朗读：关"}
              className="ui-icon chat-header-optional"
aria-pressed={settings.autoSpeak}
              onClick={() => {
                const next = !settings.autoSpeak;
                setSettings((s) => ({ ...s, autoSpeak: next }));
                if (!next) stopSpeak();
                showNotice(next ? "AI 回复会自动朗读" : "已关闭自动朗读");
              }}>
              {settings.autoSpeak ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>
            {speaking && (
              <button type="button" aria-label="停止朗读" title="停止朗读"
                className="ui-icon is-danger"
                onClick={stopSpeak}>
                <CircleStop size={18} />
              </button>
            )}
            <button type="button" aria-label="错题本" title="错题本"
              className="ui-icon chat-header-optional"
              onClick={() => setPanel("mistakes")}>
              <BookOpenCheck size={18} />
            </button>
            <button type="button" aria-label="设置（自定义 API 与语音）" title="设置"
              className="ui-icon"
              onClick={() => setPanel("settings")}>
              <Settings size={18} />
            </button>
          </div>

          <div ref={chatScrollRef} className="chat-scroll">
            {messages.length === 0 && (
              <div className="chat-empty">
                <p className="chat-empty-title">今天想学什么？</p>
                <p className="mx-auto max-w-[280px] text-sm leading-6">
                  打字、语音、拍错题都行，讲解写到白板上，还能做互动演示；你圈哪我讲哪。
                </p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`message-in flex min-w-0 ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div
                  data-role={m.role === "user" ? "user" : "assistant"}
className={`message-bubble ${
                    m.role === "user"
                      ? "rounded-br-md bg-[var(--accent)] text-[var(--on-accent)]"
                      : "rounded-bl-md border border-[var(--border)] bg-[var(--card)]"
                  }`}
                >
                  {m.imageUrls.length > 0 && (
                    <div className="composer-actions">
                      {m.imageUrls.map((url, i) => (
                        <img key={i} src={url} alt="发送的图片" className="max-h-52 max-w-full rounded-xl border border-[var(--border)] object-contain" />
                      ))}
                    </div>
                  )}
                  {m.role === "assistant" ? (
                    <Markdown text={m.content} />
                  ) : (
                    <div className="whitespace-pre-wrap break-words">{m.content}</div>
                  )}
                  <div className={`message-actions ${m.role === "user" ? "is-user" : ""}`}>
                    <button
                      type="button" aria-label="复制这条消息"
                      className="message-action"
                      onClick={() => {
                        void copyText(m.content).then((ok) => {
                          if (ok) {
                            setCopiedId(m.id);
                            window.setTimeout(() => setCopiedId((c) => (c === m.id ? null : c)), 1600);
                          } else {
                            showNotice("复制失败，长按文字手动选一下");
                          }
                        });
                      }}>
                      {copiedId === m.id ? <Check size={12} /> : <Copy size={12} />}
                      {copiedId === m.id ? "已复制" : "复制"}
                    </button>
                    <button type="button" aria-label="放到白板" title="放到白板（也可拖到白板）" draggable
                      className="message-action"
                      onDragStart={(e) => { e.dataTransfer.setData("application/x-mozhi-msg", m.id); e.dataTransfer.effectAllowed = "copy"; }}
                      onClick={() => messageToBoard(m)}>
                      <LayoutGrid size={12} /> 放到白板
                    </button>
                    {m.role === "assistant" && (
                      <button
                        type="button" aria-label="朗读这条回复"
                        className="message-action"
                        onClick={() => speak(m.content)}>
                        <Play size={12} /> 朗读
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
            {thinking && (
              <div className="flex justify-start">
                <div className="thinking-status">
                  {thinkingLabel}
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)]" style={{ animationDelay: `${i * 0.18}s` }} />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="chat-composer">
            <div className="composer-actions">
              {!quizAnswering ? (
                <button type="button" aria-label="出同类题" onClick={startQuiz} disabled={thinking}
                  className="composer-chip">
                  <GraduationCap size={15} /> 出题
                </button>
              ) : (
                <button type="button" onClick={() => void submitQuiz()} disabled={thinking}
                  className="quiz-submit">
                  <ClipboardCheck size={15} /> 交卷批改（在白板上作答）
                </button>
              )}
              <button type="button" disabled={thinking}
                className="composer-chip"
                aria-label="整理思维导图" onClick={() => void sendMessage("把刚才讲的整理成思维导图放到白板上", { keepInput: true })}>
                思维导图
              </button>
              <button type="button" disabled={thinking} aria-label="做成互动演示"
                className="composer-chip chip-primary"
                onClick={() => void sendMessage("把刚才讲的内容做成互动 HTML 演示放到白板上：能拖滑杆/拖拽/点选，带即时反馈、数值读数和一个引导问题，让我动手试着理解，不要只贴静态图。先抛一个预测问题让我猜，再让我操作验证。", { keepInput: true })}>
                <MousePointerClick size={15} /> 互动演示
              </button>
              <button type="button" disabled={thinking} aria-label="互动小测验"
                className="composer-chip"
                onClick={() => void sendMessage("根据刚才讲的内容，出 3 道互动小测验做成 HTML 组件放到白板上：点选项立刻判对错并给一句解释，能重试，最后显示得分。", { keepInput: true })}>
                小测验
              </button>
              <button type="button" disabled={thinking}
                className="composer-chip"
                onClick={() => void sendMessage("换个更通俗的讲法，再讲一遍刚才的", { keepInput: true })}>
                换个讲法
              </button>
            </div>

            {focusEl && (
              <div className="mb-2 flex min-h-10 items-center gap-2 rounded-xl bg-[var(--red)]/10 pr-1 pl-3 text-sm text-[var(--red)]">
                <Circle size={14} />
                <span className="min-w-0 flex-1 truncate">
                  已圈选白板一处{focusEl.label ? `：「${focusEl.label}」` : focusEl.title ? `：《${focusEl.title}》` : ""}，发送时会指给 AI 看
                </span>
                <button type="button" aria-label="取消圈选" onClick={() => setFocusEl(null)} className="ui-icon ui-danger">
                  <X size={14} />
                </button>
              </div>
            )}
            {attachments.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-3 pt-2">
                {attachments.map((a, i) => (
                  <div key={i} className="relative">
                    {a.kind === "image" ? (
                      <img src={a.previewUrl} alt={a.name} className="h-[72px] w-[72px] rounded-xl border border-[var(--border)] object-cover" />
                    ) : (
                      <div className="flex h-[72px] w-[72px] flex-col items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-1.5 text-center">
                        <FileUp size={18} className="text-[var(--dim)]" />
                        <span className="w-full truncate text-[11px] text-[var(--dim)]">{a.name}</span>
                      </div>
                    )}
                    <button
                      type="button" aria-label={`移除附件 ${a.name}`}
                      className="attachment-remove"
                      onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}>
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="composer-box">
              <button type="button" aria-label="上传图片或文档" title="上传图片/文档"
                className="ui-icon"
                onClick={() => attachInputRef.current?.click()}>
                <Paperclip size={19} />
              </button>
              <input
                ref={attachInputRef} type="file" multiple accept="image/*,.txt,.md,.csv,.json,.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden"
                aria-label="选择图片或文档"
                onChange={(e) => { if (e.target.files) void addChatFiles(e.target.files); e.target.value = ""; }}
              />
              <textarea
                ref={composerRef}
                aria-label="向 AI 提问"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  // Desktop: Enter sends. Phone: Enter is a newline —
                  // sending is the button's job, no accidental submits.
                  const coarse = window.matchMedia("(pointer: coarse)").matches && window.innerWidth < 700;
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !coarse) {
                    e.preventDefault();
                    void sendMessage(input);
                  }
                }}
                placeholder="问一道题，或说哪步没懂…"
                rows={1}
                className="composer-input"
              />
              <button
                type="button" aria-label={listening ? "停止语音输入" : "语音输入"} title="语音输入"
                className={`ui-icon ${listening ? "is-danger animate-pulse" : ""}`}
                onClick={toggleListening}>
                {listening ? <MicOff size={19} /> : <Mic size={19} />}
              </button>
              <button
                type="button" aria-label="发送" title="发送"
                disabled={thinking || (!input.trim() && !attachments.length)}
                className="composer-send"
                onClick={() => void sendMessage(input)}>
                <Send size={18} />
              </button>
            </div>
          </div>
        </section>
      </div>

      {staged.length > 0 && (
        <div className="staging-bar" role="region" aria-label="附件备选区">
          <div className="staging-head">
            <span>备选区（{staged.length}）</span>
            <button type="button" onClick={() => stagedToBoard(staged.filter((x) => x.selected).map((x) => x.id))}>选中放到白板</button>
            <button type="button" onClick={() => stagedToChat(staged.filter((x) => x.selected).map((x) => x.id))}>选中发到对话</button>
            <button type="button" aria-label="清空备选区" onClick={() => setStaged([])}>清空</button>
          </div>
          <div className="staging-list">
            {staged.map((x) => (
              <div key={x.id} className="staging-item">
                <label>
                  <input type="checkbox" aria-label={`选中 ${x.name}`} checked={x.selected} disabled={x.status !== "ready"}
                    onChange={(e) => setStaged((prev) => prev.map((y) => y.id === x.id ? { ...y, selected: e.target.checked } : y))} />
                  <span className="staging-name">{x.name}</span>
                </label>
                <span className="staging-status">{x.status === "parsing" ? "解析中…" : x.status === "error" ? `失败：${x.error}` : x.truncated ? "已解析（太长已截断）" : "已解析"}</span>
                <button type="button" disabled={x.status !== "ready"} onClick={() => stagedToBoard([x.id])}>放到白板</button>
                <button type="button" disabled={x.status !== "ready"} onClick={() => stagedToChat([x.id])}>发到对话</button>
                <button type="button" aria-label={`删除备选 ${x.name}`} onClick={() => setStaged((prev) => prev.filter((y) => y.id !== x.id))}>删除</button>
              </div>
            ))}
          </div>
        </div>
      )}
      {immersive&&<button type="button" aria-label="退出全屏" title="退出全屏（Esc）" className="immersive-exit" onClick={()=>setImmersive(false)}><Minimize size={17}/>退出全屏</button>}
      {portraitLayout==="floating"&&floatMin&&<button type="button" aria-label="打开对话小窗" className="float-bubble" style={{left:floatRect.x,top:floatRect.y,display:"grid",position:"fixed"}} onClick={()=>setFloatMin(false)}><MessageSquareText size={24}/>{thinking&&<span className="activity-dot"/>}</button>}
      {/* mobile portrait tabs */}
      <nav className="mobile-tabs" aria-label="白板与对话排版"><div className="dock-inner">
        <button type="button" className="dock-button" data-active={tab==="board"&&(!chatOpen||chatCollapsed)} onClick={()=>{setChatOpen(false);setTab("board");}}>白板</button>
        <button type="button" className={`dock-button dock-chat ${dropChatHot ? "drop-hot" : ""}`} data-active={chatOpen&&!chatCollapsed} onClick={openChat}>对话{thinking&&<span className="activity-dot"/>}</button>
        <span className="dock-divider" aria-hidden="true" />
        <button type="button" className="dock-button dock-layout" aria-expanded={layoutMenu} aria-label={`排版，当前${LAYOUTS.find(l=>l[0]===portraitLayout)?.[1] ?? ""}`} title={`排版 · ${LAYOUTS.find(l=>l[0]===portraitLayout)?.[1] ?? ""}`} onClick={()=>setLayoutMenu(!layoutMenu)}><LayoutGrid size={15}/>排版<ChevronUp size={13} className="dock-chevron"/></button>
        <button type="button" className="dock-button dock-utility" aria-label={(isFullscreen||immersive)?"退出全屏":"全屏"} title={(isFullscreen||immersive)?"退出全屏":"全屏"} onClick={()=>void toggleFullscreen()}>{(isFullscreen||immersive)?<Minimize size={18}/>:<Maximize size={18}/>}</button>
        {layoutMenu&&<>
          <button type="button" aria-label="关闭排版菜单" className="menu-backdrop" onClick={()=>setLayoutMenu(false)} />
          <div className="layout-popover" role="menu" aria-label="选择排版">
            <div className="layout-popover-header"><strong>选择排版</strong><span className="layout-current">当前 · {LAYOUTS.find(l=>l[0]===portraitLayout)?.[1]}</span></div>
            <div className="layout-list">
              {LAYOUTS.map(([v,label,desc])=>(
                <button key={v} type="button" className="layout-option" data-selected={portraitLayout===v} aria-pressed={portraitLayout===v}
                  onClick={()=>{setPortraitLayout(v);setLayoutMenu(false);openChat();}}>
                  <span className="layout-preview" data-kind={v} aria-hidden="true" />
                  <span className="layout-option-text">
                    <span className="layout-label">{label}{(v==="drawer"||v==="columns")&&<span className="layout-badge">{v==="drawer"?"手机推荐":"电脑推荐"}</span>}</span>
                    <span className="layout-description">{desc}</span>
                  </span>
                  {portraitLayout===v&&<Check size={17} className="layout-check"/>}
                </button>))}
            </div>
            <div className="layout-footer">选好的排版会记住；抽屉和分屏的把手可拖动，拖到最下收起不挡白板。</div>
          </div>
        </>}
      </div></nav>

      {undoSnapshot && (
        <div role="status" className="undo-bar">
          <span className="undo-label">{undoSnapshot.label}</span>
          <button type="button" className="undo-action"
            onClick={() => {
              updateBoard(undoSnapshot.boardId, (b) => ({ ...b, elements: undoSnapshot.elements })); for (const x of undoSnapshot.extra ?? []) updateBoard(x.boardId, (b) => ({ ...b, elements: x.elements }));
              setUndoSnapshot(null);
              showNotice("已撤销");
            }}>
            撤销
          </button>
          <button type="button" aria-label="关闭撤销提示" className="undo-close" onClick={() => setUndoSnapshot(null)}>
            <X size={15} />
          </button>
        </div>
      )}

      {notice && (
        <div role="status" className="app-notice">
          {notice}
        </div>
      )}

      {editDraft && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="编辑白板内容">
          <div className="settings-dialog edit-dialog">
            <div className="settings-heading">
              <h2 className="settings-title">编辑{editDraft.type === "html" ? "互动组件" : editDraft.type === "shape" || editDraft.type === "path" ? "批注" : "内容"}</h2>
              <button type="button" aria-label="关闭编辑" className="ui-icon" onClick={() => setEditDraft(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="edit-fields">
              {editDraft.type !== "shape" && editDraft.type !== "path" && editDraft.type !== "text" && (
                <label className="edit-field">
                  <span>标题</span>
                  <input aria-label="卡片标题" value={editDraft.title} maxLength={120}
                    onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                    className="ui-input w-full" />
                </label>
              )}
              {(editDraft.type === "markdown" || editDraft.type === "document" || editDraft.type === "html" || editDraft.type === "text") && (
                <label className="edit-field">
                  <span>{editDraft.type === "html" ? "互动组件 HTML（保存后立即生效）" : editDraft.type === "text" ? "便签文字" : "内容（Markdown，公式用 $...$）"}</span>
                  <textarea aria-label="编辑内容" value={editDraft.content}
                    rows={editDraft.type === "html" ? 12 : 10}
                    onChange={(e) => setEditDraft({ ...editDraft, content: e.target.value })}
                    className={`edit-textarea ${editDraft.type === "html" ? "is-code" : ""}`} />
                </label>
              )}
              {(editDraft.type === "shape" || editDraft.type === "path") && (
                <label className="edit-field">
                  <span>批注小字</span>
                  <input aria-label="批注小字" value={editDraft.label} maxLength={200}
                    onChange={(e) => setEditDraft({ ...editDraft, label: e.target.value })}
                    className="ui-input w-full" placeholder="比如：这一步用了换元" />
                </label>
              )}
              {(editDraft.type === "text" || editDraft.type === "shape" || editDraft.type === "path") && (
                <div className="edit-field">
                  <span>颜色</span>
                  <div className="tool-menu-colors">
                    {COLORS.map((c) => (
                      <button key={c} type="button" aria-label={`颜色 ${c}`} aria-pressed={editDraft.color === c}
                        onClick={() => setEditDraft({ ...editDraft, color: c })}
                        className={`pen-swatch ${editDraft.color === c ? "is-selected" : ""}`}
                        style={{ background: c, minHeight: 28 }} />
                    ))}
                  </div>
                </div>
              )}
              {editDraft.type === "image" && (
                <p className="edit-note">图片本身不能改，可以改标题、拖动位置、拉右下角改大小，或删除后重新贴一张。</p>
              )}
            </div>
            <div className="edit-actions">
              <button type="button" className="edit-delete"
                onClick={() => {
                  const target = elements.find((e) => e.id === editDraft.id);
                  if (target) deleteElement(target);
                }}>
                <Trash2 size={15} /> 删除
              </button>
              <span className="edit-actions-spacer" />
              <button type="button" className="ui-action" onClick={() => setEditDraft(null)}>取消</button>
              <button type="button" className="ui-action ui-primary edit-save" onClick={saveEditor}>保存修改</button>
            </div>
          </div>
        </div>
      )}

      {panel && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true">
          <div className="settings-dialog">
            <div className="settings-heading">
              <h2 className="settings-title">
                {panel === "settings" && "设置"}
                {panel === "history" && "历史会话"}
                {panel === "mistakes" && "错题本"}
                {panel === "transfer" && "导入 / 导出白板"}
                {panel === "saveMistake" && "存入错题本"}
              </h2>
              <button type="button" aria-label="关闭面板" onClick={() => setPanel(null)}
                className="ui-icon">
                <X size={19} />
              </button>
            </div>

            {panel === "settings" && (
              <div className="space-y-5 text-sm leading-6">
                <div>
                  <div className="mb-2 font-semibold">外观</div>
                  <div className="flex overflow-hidden rounded-xl border border-[var(--border)]" role="group" aria-label="外观">
                    {([["system", "跟随系统"], ["light", "浅色"], ["dark", "暗夜"]] as const).map(([v, label]) => (
                      <button key={v} type="button" aria-label={`外观 ${label}`} aria-pressed={settings.theme === v}
                        onClick={() => setSettings((s) => ({ ...s, theme: v }))}
                        className={`flex-1 py-2.5 ${settings.theme === v ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]" : "text-[var(--dim)]"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {HAS_BUILTIN_MODEL ? (
                <div>
                  <div className="mb-2 font-semibold">AI 来源</div>
                  <div className="flex overflow-hidden rounded-xl border border-[var(--border)]">
                    {([["builtin", "内置模型（免填）"], ["custom", "自定义 API"]] as const).map(([v, label]) => (
                      <button key={v} type="button" aria-label={label}
                        onClick={() => setSettings((s) => ({ ...s, mode: v }))}
                        className={`flex-1 py-2.5 ${settings.mode === v ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]" : "text-[var(--dim)]"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                ) : (
                <div>
                  <div className="mb-2 font-semibold">AI 来源 · 自定义 API</div>
                  <p className="rounded-xl bg-[var(--accent-soft)] px-3 py-2.5 text-[var(--dim)]">网页版和 App 没有内置模型，填你自己的 API 就能用：选个预设或填 Base URL，再填 Key 和模型名。白板数据存在这台设备里。</p>
                </div>
                )}
                {settings.mode === "custom" && (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESETS.map((p) => (
                        <button key={p.name} type="button" aria-label={`预设 ${p.name}`}
                          className="rounded-full border border-[var(--border)] px-3 py-1.5 hover:border-[var(--accent)]"
                          onClick={() => setSettings((s) => ({ ...s, baseUrl: p.baseUrl, model: p.model }))}>
                          {p.name}
                        </button>
                      ))}
                    </div>
                    <label className="block">
                      <span className="mb-1 block text-[var(--dim)]">Base URL（OpenAI 兼容，如 https://api.deepseek.com/v1）</span>
                      <input {...FIELDS.testApi.config.baseUrl} aria-label="API Base URL" value={settings.baseUrl}
                        onChange={(e) => setSettings((s) => ({ ...s, baseUrl: e.target.value }))}
                        placeholder="https://…/v1"
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 outline-none focus:border-[var(--accent)]" />
                    </label>
                    <div className="block">
                      <span className="mb-1 block text-[var(--dim)]">API Key（保存在这台设备的浏览器/App 本地存储里，刷新和重开都在；只存在本机，不会进白板导出和会话数据）</span>
                      <div className="flex gap-2">
                        <input {...FIELDS.testApi.config.apiKey} aria-label="API Key" type="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} value={settings.apiKey}
                          onChange={(e) => setSettings((s) => ({ ...s, apiKey: e.target.value }))}
                          placeholder="sk-…（可直接粘贴）"
                          className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 outline-none focus:border-[var(--accent)]" />
                        {settings.apiKey && (
                          <button type="button" aria-label="清除 API Key"
                            onClick={() => { setSettings((s) => ({ ...s, apiKey: "" })); showNotice("API Key 已清除"); }}
                            className="shrink-0 rounded-xl border border-[var(--border)] px-3 py-2.5 font-semibold">
                            清除 Key
                          </button>
                        )}
                      </div>
                    </div>
                    <label className="block">
                      <span className="mb-1 block text-[var(--dim)]">模型名（要支持看图才能讲图片题）</span>
                      <input {...FIELDS.testApi.config.model} aria-label="模型名" value={settings.model}
                        onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))}
                        placeholder="gpt-4o-mini"
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 outline-none focus:border-[var(--accent)]" />
                    </label>
                    <div>
                      <button type="button" onClick={() => void fetchModelList()} disabled={loadingModels}
                        className="w-full rounded-xl border border-[var(--border)] py-2.5 font-semibold disabled:opacity-50">
                        {loadingModels ? "获取模型列表中…" : "获取模型列表"}
                      </button>
                      {modelListMsg && <p role="status" className="mt-2 rounded-xl bg-black/[0.04] px-3 py-2.5 dark:bg-white/[0.06]">{modelListMsg}</p>}
                      {modelList.length > 0 && (
                        <div className="mt-2 max-h-48 overflow-y-auto rounded-xl border border-[var(--border)]">
                          {modelList.map((m) => (
                            <button key={m} type="button" aria-label={`选择模型 ${m}`}
                              onClick={() => { setSettings((st) => ({ ...st, model: m })); setModelListMsg(`已选模型：${m}`); }}
                              className={`block w-full px-3 py-2 text-left ${settings.model === m ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]" : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"}`}>
                              {m}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <label className="block">
                      <span className="mb-1 block text-[var(--dim)]">温度 {settings.temperature.toFixed(1)}</span>
                      <input aria-label="温度" type="range" min={0} max={1.5} step={0.1} value={settings.temperature}
                        onChange={(e) => setSettings((s) => ({ ...s, temperature: Number(e.target.value) }))}
                        className="w-full accent-[var(--accent)]" />
                    </label>
                    <button type="button" onClick={() => void testCustomApi()} disabled={testing}
                      className="w-full rounded-xl border border-[var(--accent)] py-2.5 font-semibold text-[var(--accent)] disabled:opacity-50">
                      {testing ? "测试中…" : "测试连接"}
                    </button>
                    {testResult && <p role="status" className="rounded-xl bg-black/[0.04] px-3 py-2.5 dark:bg-white/[0.06]">{testResult}</p>}
                  </>
                )}
                <div className="border-t border-[var(--border)] pt-4">
                  <div className="mb-2 font-semibold">语音</div>
                  <label className="flex items-center justify-between py-1.5">
                    <span>AI 回复自动朗读</span>
                    <input aria-label="AI 回复自动朗读" type="checkbox" checked={settings.autoSpeak}
                      onChange={(e) => setSettings((s) => ({ ...s, autoSpeak: e.target.checked }))}
                      className="h-5 w-5 accent-[var(--accent)]" />
                  </label>
                  <label className="block py-1.5">
                    <span className="mb-1 block text-[var(--dim)]">朗读语速 {settings.voiceRate.toFixed(1)}x</span>
                    <input aria-label="朗读语速" type="range" min={0.6} max={1.6} step={0.1} value={settings.voiceRate}
                      onChange={(e) => setSettings((s) => ({ ...s, voiceRate: Number(e.target.value) }))}
                      className="w-full accent-[var(--accent)]" />
                  </label>
                  <button type="button" className="mt-1 rounded-full border border-[var(--border)] px-3 py-1.5"
                    onClick={() => speak("你好，我是你的助学老师，把不会的题发给我吧")}>
                    试听一句
                  </button>
                </div>
                {isApp ? (
                <div className="settings-install">
                  <div className="settings-install-icon"><Smartphone size={20}/></div>
                  <div className="min-w-0 flex-1"><div className="font-semibold">墨知 App</div>
                  <div className="text-[var(--dim)]">当前版本 {appVersion || "1.5"}，白板数据存在这台设备里，离线也能看已有白板</div></div>
                </div>
                ) : (
                <div className="settings-install">
                  <div className="settings-install-icon"><Smartphone size={20}/></div>
                  <div className="min-w-0 flex-1"><div className="font-semibold">下载 App / 安装到桌面</div>
                  <div className="text-[var(--dim)]">{installPrompt?"装成 App，打开更快，也能离线看白板":"iPhone/iPad：Safari 分享 → 添加到主屏幕；安卓：浏览器菜单 → 安装应用"}</div></div>
                  {installPrompt?<button type="button" className="ui-primary" onClick={async()=>{await installPrompt.prompt();setInstallPrompt(null);}}>安装</button>:<a className="ui-primary shrink-0 rounded-xl px-3 py-2.5 text-sm font-semibold whitespace-nowrap" href="https://board.slpd.club/" target="_blank" rel="noreferrer">打开网页版安装</a>}
                  <a className="shrink-0 rounded-xl border border-[var(--border)] px-3 py-2.5 text-sm font-semibold whitespace-nowrap" href="https://board.slpd.club/boardtutor.apk" download>安卓 APK 直接下载</a>
                </div>
                )}
              </div>
            )}

            {panel === "history" && (
              <div className="space-y-1.5">
                {(sessionsQuery.data?.sessions ?? []).map((s) => (
                  <div key={s.id} className={`flex items-center gap-2 rounded-xl px-3 py-2.5 ${s.id === activeSessionId ? "bg-[var(--accent)]/10" : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"}`}>
                    <button type="button" aria-label={`打开会话 ${s.title}`} className="min-w-0 flex-1 text-left"
                      onClick={() => {
                        if (thinking && s.id !== activeSessionId) { showNotice("老师正在写，等这一轮回完再切会话"); return; }
                        if (s.id !== activeSessionId) {
                          loadedSessionRef.current = null;
                          setActiveSessionId(s.id);
                        }
                        setPanel(null);
                      }}>
                      <div className="truncate font-medium">{s.title}</div>
                      <div className="text-xs text-[var(--dim)]">{new Date(s.updatedAt).toLocaleString("zh-CN")}</div>
                    </button>
                    <button type="button" aria-label={`删除会话 ${s.title}`}
                      className="rounded-lg p-2 text-[var(--dim)] hover:text-[var(--red)]"
                      onClick={() => {
                        void api.deleteSession({ id: s.id }).then(() => {
                          void queryClient.invalidateQueries({ queryKey: ["sessions"] });
                          if (s.id === activeSessionId) {
                            loadedSessionRef.current = null;
                            setActiveSessionId(null);
                            setPanel(null);
                          }
                        });
                      }}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
                {sessionsQuery.data?.sessions.length === 0 && <p className="py-6 text-center text-[var(--dim)]">还没有历史会话</p>}
                <button type="button" className="mt-2 w-full rounded-xl bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)]"
                  onClick={() => { if (thinking) { showNotice("老师正在写，等这一轮回完再新建会话"); return; } createSession.mutate(); setPanel(null); }}>
                  新建会话
                </button>
              </div>
            )}

            {panel === "saveMistake" && (
              <div className="space-y-4 text-sm">
                <p className="text-[var(--dim)]">把当前白板「{board?.name}」整块存进错题本，选个科目：</p>
                <div className="flex flex-wrap gap-1.5">
                  {SUBJECTS.map((s) => (
                    <button key={s} type="button" aria-label={`科目 ${s}`}
                      onClick={() => setMistakeSubject(s)}
                      className={`rounded-full px-4 py-2 ${mistakeSubject === s ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>
                      {s}
                    </button>
                  ))}
                </div>
                <button type="button" disabled={saveMistake.isPending}
                  className="w-full rounded-xl bg-[var(--red)] py-3 font-semibold text-white disabled:opacity-50"
                  onClick={() => saveMistake.mutate()}>
                  {saveMistake.isPending ? "存入中…" : `存入错题本（${mistakeSubject}）`}
                </button>
              </div>
            )}

            {panel === "mistakes" && (
              <div className="space-y-3 text-sm">
                <div className="flex flex-wrap gap-1.5">
                  {["全部", ...SUBJECTS].map((s) => (
                    <button key={s} type="button" aria-label={`筛选科目 ${s}`}
                      onClick={() => setMistakeFilter(s)}
                      className={`rounded-full px-3 py-1.5 ${mistakeFilter === s ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]" : "border border-[var(--border)]"}`}>
                      {s}
                    </button>
                  ))}
                </div>
                {(mistakesQuery.data?.mistakes ?? [])
                  .filter((m) => mistakeFilter === "全部" || m.subject === mistakeFilter)
                  .map((m) => (
                    <div key={m.id} className="flex items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2.5">
                      <span className="shrink-0 rounded-full bg-[var(--red)]/10 px-2 py-0.5 text-xs font-bold text-[var(--red)]">{m.subject}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{m.title}</div>
                        <div className="text-xs text-[var(--dim)]">{new Date(m.createdAt).toLocaleDateString("zh-CN")} 存入</div>
                      </div>
                      <button type="button" aria-label={`复习错题 ${m.title}`}
                        className="shrink-0 rounded-full bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--on-accent)]"
                        onClick={() => void openMistake(m)}>
                        打开复习
                      </button>
                      <button type="button" aria-label={`删除错题 ${m.title}`}
                        className="shrink-0 rounded-lg p-1.5 text-[var(--dim)] hover:text-[var(--red)]"
                        onClick={() => void api.deleteMistake({ id: m.id }).then(() => queryClient.invalidateQueries({ queryKey: ["mistakes"] }))}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                {mistakesQuery.data && mistakesQuery.data.mistakes.length === 0 && (
                  <p className="py-6 text-center text-[var(--dim)]">错题本还空着，讲完一道错题点白板工具栏的「存错题」</p>
                )}
              </div>
            )}

            {panel === "transfer" && (
              <div className="space-y-2.5 text-sm">
                <button type="button" className="flex w-full items-center gap-2 rounded-xl border border-[var(--border)] px-4 py-3 text-left hover:border-[var(--accent)]"
                  onClick={() => exportJson(false)}>
                  <Download size={17} /> 导出当前白板 JSON（{board?.name}）
                </button>
                <button type="button" className="flex w-full items-center gap-2 rounded-xl border border-[var(--border)] px-4 py-3 text-left hover:border-[var(--accent)]"
                  onClick={() => exportJson(true)}>
                  <Download size={17} /> 导出全部 {boards.length} 块白板 JSON
                </button>
                <button type="button" className="flex w-full items-center gap-2 rounded-xl border border-[var(--border)] px-4 py-3 text-left hover:border-[var(--accent)]"
                  onClick={() => {
                    if (board) {
                      void exportBoardPng(visibleElements, board.name)
                        .then(() => showNotice("PNG 已导出"))
                        .catch(() => showNotice("PNG 导出失败"));
                    }
                  }}>
                  <CameraIcon size={17} /> 导出当前白板为 PNG 图片
                </button>
                <button type="button" className="flex w-full items-center gap-2 rounded-xl border border-[var(--border)] px-4 py-3 text-left hover:border-[var(--accent)]"
                  onClick={() => importInputRef.current?.click()}>
                  <Upload size={17} /> 导入 JSON 恢复白板
                </button>
                <input
                  ref={importInputRef} type="file" accept=".json,application/json" className="hidden"
                  aria-label="选择要导入的白板 JSON"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void importJson(f);
                    e.target.value = "";
                  }}
                />
                <p className="pt-1 text-xs text-[var(--dim)]">导入会新建白板，不会覆盖现有的。</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
