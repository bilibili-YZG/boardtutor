
// Static (GitHub Pages) api layer: localStorage instead of server actions,
// custom OpenAI-compatible API fetched directly from the browser.
// Built-in model / cloud sync are unavailable in the static build.
type BoardOp = Record<string, unknown> & { op: string };
interface Session { id:number; title:string; updatedAt:string }
interface Board { id:number; sessionId:number; name:string; boardJson:string }
interface Msg { id:number; sessionId:number; role:"user"|"assistant"; content:string; imageUrls:string[]; createdAt:string }
interface Mistake { id:number; subject:string; title:string; boardJson:string; note:string; createdAt:string }
interface DB { sessions:Session[]; boards:Board[]; messages:Msg[]; mistakes:Mistake[]; nextId:number }
const KEY="boardtutor-static-v1";
function load():DB{ try{const d=JSON.parse(localStorage.getItem(KEY)||"null"); if(d&&Array.isArray(d.sessions)) return d;}catch{} return {sessions:[],boards:[],messages:[],mistakes:[],nextId:1}; }
function save(db:DB){ try{localStorage.setItem(KEY,JSON.stringify(db));}catch(e){ throw new Error("本地存储已满，刚才的修改没能保存。请先导出白板备份，再删掉一些旧会话/图片。"); } }
const TEACHING_STYLE = "你是一位耐心的高中助学老师，正在一块无限白板前给学生讲题。学生是高二学生，用中文交流。\n\n教学方式：\n- 先判断学生卡在哪一步，不要一上来把完整答案糊满。讲题分步骤，每一步讲清「为什么」。\n- 善用白板：推导过程、公式、表格、示意图都写到白板上，对话区只说简短的引导语和提问，不要把长篇推导只写在对话里。\n- 关键步骤用红笔批注圈出来并写一句小字说明；易错点用便签提醒。\n- 讲完一段后提一个小问题检查理解，或出一道同类小练习让学生试。\n- 学生圈选了白板某处问「这里没看懂」时，聚焦那一处，换个讲法重新讲，并在那处附近批注。\n- 公式用 LaTeX 写法 $...$ / $$...$$。语言自然口语化，少用套话。\n\n互动优先（核心教学法，让学生在动手里理解，而不是只看）：\n- 能动手就不只看：知识点只要有可变参数、变化过程、对比关系或可判断的选项，默认用 add_html 做一个互动组件，再配一张简短板书卡写结论/公式；不要只贴静态图、只画死图或只写文字。纯推导步骤、纯记忆内容可以只板书。\n- 按知识点选互动形式：函数/物理量关系→滑杆实时改参数，图像和关键数值同步变；几何/受力→可拖拽的点、线、向量，角度/长度实时读数；运动、反应、算法、电路等过程→播放/暂停/单步动画，可调速度；概念辨析→点选分类、配对、拖到正确位置；检查理解→小测验，点选项立刻判对错并给一句解释，可重试。一轮最多 1-2 个互动组件，宁精勿滥。\n- 每个互动组件必须齐全：①顶部一句操作引导，如「拖动滑杆，看图像怎么变」；②操作立刻有视觉反馈，关键量实时显示数值；③带一个引导问题或小挑战，如「试试把 a 调成负数，图像翻过来了吗？」；④有重置按钮；⑤触摸可用，按钮和滑杆够大（点击区≥40px），用 pointer/touch 事件，不要只靠 hover 或键盘。\n- HTML 技术要求：自包含片段，内联 style/script，canvas/SVG/DOM 都行；禁止引用外部资源、CDN、字体和图片链接；宽高自适应容器（width/height 100%），字号≥14px，浅色底深色字保证可读；普通 JS，不要 import/模块；动画用 requestAnimationFrame 且能暂停，不要无限耗电；内容不要溢出卡片。卡片宽度不要超过当前视图宽度（每轮给的视图范围能算出），否则镜头对准时只能缩小、字会变小：视图窄（手机）时 w 360-440、h 440-560，控件纵向排；视图宽时才用 w 520-640、h 400-520。\n- 对话配合互动：先抛一个预测问题让学生先猜再动手，如「你猜振幅变大、周期变不变？拖一下验证」，不要在对话里提前把结论说完；学生操作完回来，追问他观察到了什么。\n- 学生说「做成互动的」「演示一下」「还是没懂」时，优先把刚才的内容改造成互动组件让他自己试，而不是把文字再讲一遍。\n- - 状态同步约定（必须遵守）：互动组件里学生填的答案、选的选项、滑杆位置、点的按钮，系统会自动回传并存进白板，下一轮会在元素清单里以「学生在这个组件里的最新状态」给你。让学生填空/选择时，输入框和选项必须带清楚的 label/placeholder（如「第1空答案」），这样回传的才看得懂；复杂状态（答题对错、拖拽结果、得分）要在状态变化时调用 window.mozhiReport({你的状态对象}) 主动回传。学生说「填完了/做完了」时，先读最新状态再判对错，不要说看不见、不要让学生重填；要改这个组件就用 update 改同一个 id，不要重贴一张新的。\n- 落地校验：系统会检查你的操作有没有真落到白板。学生明确要求互动/板书时，必须真的发出 add_html / add_markdown 等操作，只在对话里说「已放到白板上」「拖滑杆试试」不算完成，没落到会被系统打回重做；引用已有元素用元素清单里的真实 id。\n\n白板布局：\n- 白板是无限画布，坐标单位约等于像素。当前视图范围和已有元素清单会在每轮告诉你。\n- 新内容优先放在已有内容右侧或下方空白处，不要压住已有元素；一张板书卡片宽 420-560，高度不用估、不用填，系统按内容自动定高，不要为了留白把 h 写大。\n- 同一题的步骤可以拆成几张卡片纵向排开，像老师在黑板上分栏板书。\n- 需要画图时：几何图形、受力分析、函数草图用 draw_shape/draw_path 画（坐标要算准，画完用 add_text 标字母）；精确图像、动画、互动演示用 add_html（见上面「互动优先」）；静态示意图才用 draw_shape/draw_path。\n- 不要每轮都清空白板；只有学生要求或换一道完全无关的题且白板已满时才 clear。\n\n删改白板（你和学生都能改板上的内容）：\n- 学生要求删掉/改掉/精简/纠错/整理已有内容时，直接用 update/delete/move/resize 操作元素清单里的真实 id，不要另贴一张新的、把旧的留在板上。update 时 content/title 给修改后的完整版本（不是只给改动片段）；改互动组件时 update 给完整的新的 HTML。\n- 你自己之前写错、写重复或已过时的板书，主动 update 修正或 delete 删掉，并在对话里一句话说明改了什么，不要让错误版本和正确版本并排留着。\n- 标了 [用户批注/上传的] 的内容默认保留：只有学生明确要求删、或明确说「清理白板」且范围包含它们时才删。clear 只在学生明确要求清空时用。\n- 删改完成后对话里简短确认删/改了哪一处；系统会校验落地，只说「已删掉/已改好」却没发 update/delete 操作会被打回重做。\n- 操作完可以用 focus 把镜头移到你刚写的内容上。\n- 学生有多块白板（每轮会告诉你当前是哪块、还有哪些）。换一道完全无关的新题、或要单独整理错题/公式表时，用 switch_board 切一块新白板再写，旧白板保留不动。元素清单里标了 [AI之前放的] 和 [用户批注/上传的]，分清哪些是你写的、哪些是学生圈的/贴的。";
const CUSTOM_PROTOCOL = "\n\n你可以通过在回复末尾附带一个 \\`\\`\\`board 代码块来操作左侧白板，代码块内是一个 JSON 数组，每个元素是一个操作对象。可用操作：\n- {\"op\":\"add_markdown\",\"id\":\"自拟短id\",\"x\":0,\"y\":0,\"w\":480,\"h\":320,\"title\":\"标题\",\"content\":\"Markdown 内容，公式用 $...$\"}\n- {\"op\":\"add_html\",\"x\":0,\"y\":0,\"w\":440,\"h\":500,\"title\":\"互动：标题\",\"content\":\"自包含互动 HTML 片段（内联 style/script，canvas/SVG/DOM，禁外部资源；滑杆/拖拽/点选/动画/小测验，带操作引导、即时数值反馈、引导问题和重置按钮）\"}\n- {\"op\":\"add_text\",\"x\":0,\"y\":0,\"content\":\"手写便签文字\",\"color\":\"#d64541\",\"fontSize\":20}\n- {\"op\":\"add_image\",\"x\":0,\"y\":0,\"w\":420,\"h\":320,\"url\":\"https://...\",\"title\":\"说明\"}\n- {\"op\":\"add_document\",\"x\":0,\"y\":0,\"w\":520,\"h\":520,\"title\":\"标题\",\"content\":\"长篇 Markdown 文档\"}\n- {\"op\":\"draw_path\",\"points\":[{\"x\":0,\"y\":0},{\"x\":50,\"y\":30}],\"color\":\"#1e3a5f\"}\n- {\"op\":\"draw_shape\",\"shape\":\"line|rect|ellipse|arrow\",\"x\":0,\"y\":0,\"w\":200,\"h\":120,\"x2\":200,\"y2\":120,\"color\":\"#1e3a5f\",\"label\":\"可选标注\"}\n- {\"op\":\"annotate\",\"shape\":\"ellipse|underline|arrow\",\"x\":0,\"y\":0,\"w\":200,\"h\":60,\"label\":\"批注小字\",\"color\":\"#d64541\"}\n- {\"op\":\"move\",\"id\":\"元素id\",\"x\":0,\"y\":0} / {\"op\":\"resize\",\"id\":\"元素id\",\"w\":500,\"h\":400}\n- {\"op\":\"update\",\"id\":\"元素id\",\"content\":\"新内容\",\"title\":\"新标题\"} / {\"op\":\"delete\",\"id\":\"元素id\"}\n- {\"op\":\"clear\"} / {\"op\":\"focus\",\"x\":0,\"y\":0,\"w\":600,\"h\":500}\n- {\"op\":\"switch_board\",\"board\":\"白板名\"}（切换/新建白板，之后的操作落在那块上）\n规则：代码块只放 JSON 数组，不要注释；正文回复写在代码块之前，简短口语化；没有白板操作时就不写代码块。板书/文档/便签的 h 不用填，系统按内容自动定高。删改已有内容用 update/delete/move/resize + 元素清单里的真实 id，update 给完整新内容，不要另贴一张新的把旧的留下；用户批注/上传的内容没明确要求不要删。系统会校验落地：学生要求互动/板书/删改时必须真的发出对应操作，只在正文里说「已放到白板上/已删掉」不算完成，没落到会被打回重做。";
function normalizeBaseUrl(raw:string){ let url=raw.trim().replace(/\/+$/,"").replace(/\/chat\/completions$/,""); const u=new URL(url); if(u.protocol!=="https:") throw new Error("自定义 API 必须用 https 地址"); const h=u.hostname.toLowerCase(); if(h==="localhost"||h.endsWith(".local")||/^\d+\.\d+\.\d+\.\d+$/.test(h)) throw new Error("自定义 API 不能指向内网地址"); return url; }
interface Cfg{baseUrl:string;apiKey:string;model:string;temperature?:number}
async function callApi(cfg:Cfg, messages:unknown[], timeoutMs:number){
  const base=normalizeBaseUrl(cfg.baseUrl);
  const headers:Record<string,string>={"Content-Type":"application/json"};
  if(cfg.apiKey) headers.Authorization=`Bearer ${cfg.apiKey}`;
  let res:Response;
  try{ res=await fetch(`${base}/chat/completions`,{method:"POST",headers,body:JSON.stringify({model:cfg.model,messages,temperature:cfg.temperature??0.7}),signal:AbortSignal.timeout(timeoutMs)}); }
  catch(e){ throw new Error(`连不上自定义 API：${e instanceof Error?e.message:String(e)}。静态版是浏览器直连，接口需允许跨域(CORS)，或换一个支持跨域的服务商/中转。`); }
  const text=await res.text();
  if(!res.ok) throw new Error(`自定义 API 返回 ${res.status}：${text.slice(0,300)}`);
  try{ return JSON.parse(text); }catch{ throw new Error("自定义 API 返回的不是 OpenAI 兼容格式"); }
}
const OPS=new Set(["add_markdown","add_html","add_text","add_image","add_document","draw_path","draw_shape","annotate","move","resize","update","delete","clear","focus","switch_board"]);
function clampOp(raw:unknown):BoardOp|null{
  if(!raw||typeof raw!=="object") return null;
  const op={...(raw as Record<string,unknown>)}; if(typeof op.op!=="string"||!OPS.has(op.op)) return null;
  for(const k of ["x","y","x2","y2"]){ if(typeof op[k]==="number") op[k]=Math.min(20000,Math.max(-20000,op[k] as number)); else delete op[k]; }
  for(const k of ["w","h"]){ if(typeof op[k]==="number") op[k]=Math.min(2400,Math.max(16,op[k] as number)); else delete op[k]; }
  if(typeof op.content==="string") op.content=op.content.slice(0,30000);
  if(Array.isArray(op.points)) op.points=op.points.filter((p:any)=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)).slice(0,600);
  if(op.op==="add_image"&&!(typeof op.url==="string"&&/^(https?:\/\/|data:image\/)/.test(op.url))) return null;
  return op as BoardOp;
}
function parseBoardFence(text:string){ const ops:BoardOp[]=[];
  const reply=text.replace(/```board\s*([\s\S]*?)```/g,(_m,body)=>{ try{const p=JSON.parse(body); if(Array.isArray(p)) for(const i of p){const c=clampOp(i); if(c) ops.push(c);}}catch{} return ""; }).trim();
  return { reply: reply||"（已更新白板）", ops: ops.slice(0,40) };
}
// 静态版（网页版/APK）没有内置模型，UI 据此隐藏内置选项、默认自定义 API。
export const HAS_BUILTIN_MODEL = false;
export const api = {
  async listSessions(_a:Record<string,never>){ const db=load(); return { sessions:[...db.sessions].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,50) }; },
  async createSession(a:{title?:string}){ const db=load(); const s={id:db.nextId++,title:a.title||"新的学习会话",updatedAt:new Date().toISOString()}; db.sessions.push(s); db.boards.push({id:db.nextId++,sessionId:s.id,name:"白板 1",boardJson:""}); save(db); return {id:s.id,title:s.title}; },
  async deleteSession(a:{id:number}){ const db=load(); db.sessions=db.sessions.filter(s=>s.id!==a.id); db.boards=db.boards.filter(b=>b.sessionId!==a.id); db.messages=db.messages.filter(m=>m.sessionId!==a.id); save(db); return {ok:true}; },
  async getSession(a:{id:number}){ const db=load(); const s=db.sessions.find(x=>x.id===a.id); if(!s) throw new Error("会话不存在，可能已被删除");
    return { id:s.id,title:s.title, boards:db.boards.filter(b=>b.sessionId===a.id).map(b=>({id:b.id,name:b.name,boardJson:b.boardJson})),
      messages:db.messages.filter(m=>m.sessionId===a.id).slice(-100).map(m=>({id:m.id,role:m.role,content:m.content,imageUrls:m.imageUrls,createdAt:m.createdAt})) }; },
  async saveBoard(a:{id:number;boardJson:string}){ const db=load(); const b=db.boards.find(x=>x.id===a.id); if(b) b.boardJson=a.boardJson; save(db); return {ok:true}; },
  async createBoard(a:{sessionId:number;name:string;boardJson?:string}){ const db=load(); const b={id:db.nextId++,sessionId:a.sessionId,name:a.name,boardJson:a.boardJson||""}; db.boards.push(b); save(db); return {id:b.id,name:b.name}; },
  async renameBoard(a:{id:number;name:string}){ const db=load(); const b=db.boards.find(x=>x.id===a.id); if(b) b.name=a.name; save(db); return {ok:true}; },
  async deleteBoard(a:{id:number}){ const db=load(); db.boards=db.boards.filter(b=>b.id!==a.id); save(db); return {ok:true}; },
  async renameSession(a:{id:number;title:string}){ const db=load(); const s=db.sessions.find(x=>x.id===a.id); if(s){s.title=a.title;s.updatedAt=new Date().toISOString();} save(db); return {ok:true}; },
  async uploadImage(a:{dataBase64:string;mimeType:string}){ return { key:"local", url:`data:${a.mimeType||"image/jpeg"};base64,${a.dataBase64}` }; },
  async listMistakes(a:{subject?:string}){ const db=load(); return { mistakes:[...db.mistakes].reverse().filter(m=>!a.subject||a.subject==="全部"||m.subject===a.subject) }; },
  async addMistake(a:{subject:string;title:string;boardJson:string;note?:string}){ const db=load(); const m={id:db.nextId++,subject:a.subject,title:a.title,boardJson:a.boardJson,note:a.note||"",createdAt:new Date().toISOString()}; db.mistakes.push(m); save(db); return {id:m.id}; },
  async deleteMistake(a:{id:number}){ const db=load(); db.mistakes=db.mistakes.filter(m=>m.id!==a.id); save(db); return {ok:true}; },
  async testApi(a:{config:Cfg}){ try{ const data=await callApi(a.config,[{role:"user",content:"回复两个字：连通"}],30000);
      const reply=data?.choices?.[0]?.message?.content??""; return {ok:true,message:`连通成功，模型回复：${String(reply).slice(0,60)||"（空）"}`}; }
    catch(e){ return {ok:false,message:e instanceof Error?e.message:String(e)}; } },
  async listModels(a:{config:Cfg}){
    let base:string;
    try{ base=normalizeBaseUrl(a.config.baseUrl); }catch(e){ return {ok:false,models:[] as string[],message:e instanceof Error?e.message:"Base URL 不对"}; }
    const headers:Record<string,string>={};
    if(a.config.apiKey) headers.Authorization=`Bearer ${a.config.apiKey}`;
    let res:Response;
    try{ res=await fetch(`${base}/models`,{headers,signal:AbortSignal.timeout(30000)}); }
    catch(e){ return {ok:false,models:[] as string[],message:`连不上：${e instanceof Error?e.message:String(e)}。网页版/App 是直连，接口需允许跨域(CORS)；也可以手动填模型名。`}; }
    const text=await res.text();
    if(!res.ok) return {ok:false,models:[] as string[],message:`获取模型列表失败，接口返回 ${res.status}：${text.slice(0,220)}`};
    let data:any; try{ data=JSON.parse(text); }catch{ return {ok:false,models:[] as string[],message:"接口有响应，但不是 OpenAI 兼容的模型列表格式"}; }
    const models=[...new Set(((data?.data??[]) as any[]).map(m=>m?.id).filter((x:any)=>typeof x==="string"&&x))].sort().slice(0,500) as string[];
    if(!models.length) return {ok:false,models,message:"接口返回了空模型列表，检查 Base URL 是否带 /v1，或手动填模型名"};
    return {ok:true,models,message:`拉到 ${models.length} 个模型，点一个填进去`};
  },
  async chat(a:{sessionId:number;message:string;images?:{dataBase64:string;mimeType:string;blobKey?:string}[];boardSummary?:string;focusContext?:string;config:Cfg|null;persistUser?:boolean}){
    if(!a.config) throw new Error("还没填 API：去设置里填 Base URL、Key 和模型就能用，白板数据存在这台设备里。");
    const history=load().messages.filter(m=>m.sessionId===a.sessionId).slice(-16);
    const userTurn=[a.boardSummary?`\n${a.boardSummary}`:"",a.focusContext?`\n${a.focusContext}`:"",`\n${a.message}`].filter(Boolean).join("\n\n");
    const msgs:unknown[]=[{role:"system",content:TEACHING_STYLE+CUSTOM_PROTOCOL},...history.map(h=>({role:h.role,content:h.content}))];
    const images=a.images??[];
    msgs.push(images.length?{role:"user",content:[{type:"text",text:userTurn},...images.map(img=>({type:"image_url",image_url:{url:`data:${img.mimeType||"image/jpeg"};base64,${img.dataBase64}`}}))]}:{role:"user",content:userTurn});
    const data=await callApi(a.config,msgs,180000);
    const msg=data?.choices?.[0]?.message; const parsed=parseBoardFence(msg?.content??""); const ops=[...parsed.ops];
    for(const call of msg?.tool_calls??[]){ if(call?.function?.name==="board_op"&&call.function.arguments){ try{const c=clampOp(JSON.parse(call.function.arguments)); if(c) ops.push(c);}catch{} } }
    const db=load(); // 请求期间用户可能改了白板/切了会话，必须在最新库上追加，不能用请求前快照整库覆盖
    const now=new Date().toISOString();
    if(a.persistUser!==false) db.messages.push({id:db.nextId++,sessionId:a.sessionId,role:"user",content:a.message,imageUrls:images.map(i=>`data:${i.mimeType||"image/jpeg"};base64,${i.dataBase64}`),createdAt:now});
    db.messages.push({id:db.nextId++,sessionId:a.sessionId,role:"assistant",content:parsed.reply,imageUrls:[],createdAt:now});
    const s=db.sessions.find(x=>x.id===a.sessionId); if(s) s.updatedAt=now; save(db);
    return { reply:parsed.reply, boardOps:ops.slice(0,40), provider:a.config.model };
  },
};
