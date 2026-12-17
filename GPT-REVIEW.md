## 一、功能补漏与修正

- [ ] **P0｜竖屏新增三种白板与对话共存布局，取消强制二选一。**  
  **位置：** `App.tsx` 约 105 行 `tab` 状态、约 1200 行 `board-pane`、约 1450 行 `chat-pane`、约 1650 行 `mobile-tabs`，`theme.css` 约 90 行响应式布局。  
  **改法：** 新增以下状态，保留现有两个面板实例，避免切换布局时重新挂载。
  ```tsx
  type PortraitLayout = "drawer" | "split" | "floating";
  const [portraitLayout, setPortraitLayout] =
    useState<PortraitLayout>("drawer");
  const [chatOpen, setChatOpen] = useState(true);
  const [chatRatio, setChatRatio] = useState(0.42);
  ```
  将底部导航改为「白板｜对话 ⌃｜布局」，点击布局弹出二级菜单，提供三张带示意图的选项。
  - **底部抽屉（默认）**：上方白板始终可见，抽屉默认占 42%，拖动吸附至 28%、42%、65%，支持收起。
  - **上下分屏**：默认白板 60%、对话 40%，中间分隔条可拖动，限制在 30%～70%。
  - **悬浮对话**：白板占满屏幕，对话小窗可拖动、最小化、恢复。
  
  将原来全部 `setTab("chat")` 调用统一替换为 `openChat()`，只展开对话，不隐藏白板。布局偏好写入独立的 `localStorage` 配置。

- [ ] **P0｜重做镜头策略，解决首次打开太远、AI 一写板书就缩成全景。**  
  **位置：** `App.tsx` 约 58 行 `parseBoardJson`、约 230 行 `fitCamera`、约 330 行 `applyAiOps`，`board.ts` 约 190 行 `added.length` 自动聚焦。  
  **改法：** 将镜头分为初始化、阅读、全览三种模式，共用常量。
  ```ts
  const DEFAULT_CAMERA = { x: 24, y: 24, zoom: 1.15 };
  const MIN_ZOOM = 0.12;
  const MAX_ZOOM = 3;
  const READ_MIN_ZOOM = 0.85;
  ```
  - 空白板、首次新建默认 115%，统一替换分散的 `{ x:60,y:40,zoom:1 }`。
  - AI 落板采用阅读模式，优先聚焦第一张新增正文卡片或明确指定的局部区域。
  - 阅读模式限定缩放 85%～135%，内容过长时顶部对齐，允许向下拖动阅读。
  - 仅用户主动点击「查看全部」时允许缩小至 12%。
  - 已保存的用户手动镜头正常恢复，旧数据首次加载时提供「恢复阅读视图」按钮。
  
  当前反馈的关键原因之一是 `applyOps` 将本轮所有新增元素合并为大包围盒，再由 `fitCamera` 完整塞入视口。仅修改初始 `zoom` 无法彻底解决。

- [ ] **P0｜白板建立真实可用视口，适配旋转屏幕、抽屉拖动和软键盘。**  
  **位置：** `App.tsx` 约 230～270 行 `fitCamera/viewRect`、`boardWrapRef`、`applyAiOps` 中的 `setTimeout(...,60)`。  
  **改法：** 新增 `getBoardViewport()`，统一返回 `{left,top,width,height}`。上下分屏直接读取容器尺寸，覆盖式抽屉扣掉遮挡高度，悬浮模式避开小窗所在区域。使用 `ResizeObserver` 监听白板容器，配合 `visualViewport.resize` 处理软键盘，删除固定 60ms 延时。尺寸变化时保持原阅读中心。
  ```ts
  const bx = (oldWidth / 2 - cam.x) / cam.zoom;
  const by = (oldHeight / 2 - cam.y) / cam.zoom;
  const x = newWidth / 2 - bx * cam.zoom;
  const y = newHeight / 2 - by * cam.zoom;
  ```
  有效宽高小于 80px 时推迟聚焦，防止隐藏面板测量为零。`viewRect()`、贴图定位、AI 聚焦、居中缩放全部走这一套计算。

- [ ] **P0｜修正 AI 固定宽度板书，手机端自动采用单列阅读布局。**  
  **位置：** `actions.ts` 约 75 行 `TEACHING_STYLE`、约 100 行 `CUSTOM_PROTOCOL`，`board.ts` 约 130 行 `add_markdown`、约 230 行 `boardSummary`，`App.tsx` 的 `placeFilesOnBoard`。  
  **改法：** 在 `boardSummary` 增加设备可读宽度、建议卡片宽度和布局方向。
  ```ts
  const preferredW = Math.round(
    Math.min(560, Math.max(240, (viewportWidth - 32) / 1.05))
  );
  ```
  竖屏提示 AI 采用单列纵向排版，卡片间距 24，优先向下续写。桌面宽度足够时允许双列。新增普通 Markdown、文档卡片的缺省宽度使用 `preferredW`，图片根据原始宽高比计算高度。同步更新两条模型协议中的固定宽度示例。已有批注和精确坐标绘图保持原始坐标，避免单独压缩卡片造成标注错位。

- [ ] **P1｜补全圈选问 AI 的视觉上下文，解决贴图后 AI 实际看不到图片内容。**  
  **位置：** `App.tsx` 约 480 行 `placeFilesOnBoard`、约 800 行 `askAboutSelected`、约 390 行 `sendMessage`，`board.ts` 的 `focusContext`。  
  **改法：** 当前普通圈选主要传文字摘要。选择图片、图形、手写路径或与图片重叠的批注时，调用已有 `captureBoardImage(visibleElements, rect)`，向四周扩展 24～40 个白板单位，同时传截图及白板坐标。发送前在输入框上方展示「圈选区域缩略图＋取消」，提示 AI 按原坐标批注。`focusContext` 限制最多 5 个重叠元素、2 个附近元素，最终控制在 5800 字以内。无法截图时明确提示仅发送文字上下文。

- [ ] **P1｜补齐文档处理和图片历史记录，避免附件发送后消失。**  
  **位置：** `App.tsx` 约 380～530 行 `sendMessage/addChatFiles/placeFilesOnBoard`，`actions.ts` 的 `chat.request`、`getSession`。  
  **改法：** 两个上传入口共用 `parseAttachment(file)`。TXT、Markdown、CSV、JSON 直接读取，PDF 用 `pdfjs-dist` 提取文字，DOCX 用 `mammoth.extractRawText`，暂未接入解析器的格式明确拒绝。全部文档合计字符预算控制在 `12000 - message.length - 200` 内，超限标明截取范围。图片增加 `uploading/ready/error` 状态，发送前等待上传完成，截图附件也走同一上传流程。服务端保存附件名称和引用，历史消息按附件卡片展示，避免刷新后出现整段文档原文。

- [ ] **P1｜出题、交卷、错题本形成最小闭环。**  
  **位置：** `App.tsx` 约 900～970 行 `startQuiz/submitQuiz/saveMistake/openMistake`，`actions.ts` 的 `addMistake/listMistakes`。  
  **改法：** 将 `quizAnswering:boolean` 改为 `{boardId,questionIds,answerRect,status}`。出题成功后记录题目元素与答题区域，交卷只截题目和作答区，避免整张无限白板缩成低分辨率图片。成功收到批改结果后再退出答题状态，失败保留重试。批改回复增加「存入错题本」，复用现有 `note` 字段保存错因；错题面板补标题编辑、错因输入框、打开后「再练一道」。

- [ ] **P1｜补撤销、重做及 AI 操作保护。**  
  **位置：** `App.tsx` 约 210 行 `updateBoard/setElements`、约 720 行 `onBoardPointerUp`、`applyAiOps`，`board.ts` 的 `applyOps`。  
  **改法：** 按白板 ID 保存最近 30 次元素快照，移动和缩放只在手势结束时记录一次，一次 AI 返回的操作合并为一次历史。镜头移动不入历史。增加 `Ctrl/Cmd+Z`、`Ctrl/Cmd+Shift+Z` 和工具栏按钮。AI 请求 `clear` 或删除用户上传、手写内容时先确认，提供「保留原板并新建」选项。

## 二、使用体验

- [ ] **P0｜解决卡片内滚动和无限画布缩放抢手势。**  
  **位置：** `App.tsx` 约 555 行 `onWheel`、约 585 行 `onBoardPointerDown`、`renderCard` 的 `.board-card-scroll`。  
  **改法：** 滚轮监听开头判断事件目标，普通滚轮在卡片正文内优先滚动，`Ctrl/Cmd+滚轮` 才强制缩放白板。
  ```ts
  const target = e.target as HTMLElement;
  if (target.closest(".board-card-scroll") &&
      !e.ctrlKey && !e.metaKey) return;
  ```
  选择工具下，正文区域允许选中文字和滚动，标题栏负责拖卡片。鼠标中键、按住空格临时进入平移，松开恢复原工具。触屏选择模式允许单指拖空白、双指缩放，画笔模式下第二指落下立即取消未完成笔迹。

- [ ] **P0｜缩放按钮围绕当前阅读中心，增加一键回到正常阅读比例。**  
  **位置：** `App.tsx` 工具栏 `ZoomOut/ZoomIn/Maximize`，约 1300 行。  
  **改法：** 现有加减按钮仅修改 `zoom`，导致内容向左上角偏移。抽取 `zoomAt(sx,sy,nextZoom)`，滚轮传鼠标位置，按钮传有效视口中心。
  ```ts
  const ratio = nextZoom / camera.zoom;
  setCamera({
    zoom: nextZoom,
    x: sx - (sx - camera.x) * ratio,
    y: sy - (sy - camera.y) * ratio,
  });
  ```
  将百分比改成按钮，点击恢复 100%，长按或展开提供 75%、100%、125%、150%、适合宽度、查看全部。双击正文卡片标题空白处可聚焦阅读该卡片。

- [ ] **P0｜竖屏工具栏收成一行，优先把高度还给白板。**  
  **位置：** `App.tsx` 约 1250 行 `{/* toolbar */}`、`toolBtn`、`COLORS.map`。  
  **改法：** 竖屏常驻「选择、平移、画笔、圈选、截图问 AI、撤销、更多」七项。颜色、矩形、箭头、文字、橡皮放画笔二级菜单；图层、错题、导入导出、清空放更多菜单。缩放移至画布右下角独立控件。桌面继续显示完整工具，宽度不足时优先收起文字标签。竖屏顶部白板标签栏加工具栏合计控制在约 92px。

- [ ] **P1｜AI 返回时避免抢镜头、抢滚动位置。**  
  **位置：** `App.tsx` 的 `applyAiOps` 末尾、`useEffect([messages,thinking,tab])`、`chatScrollRef`。  
  **改法：** 新增 `lastBoardInteractionRef` 和 `isNearBottomRef`。用户最近 3 秒正在平移、绘画、编辑文字时，AI 写入内容但不自动移动镜头，显示「AI 新增板书 · 点击定位」。聊天距底部小于 80px 才自动滚到底部，用户向上翻阅时展示「↓ 新回复」。用户主动发送消息时仍自动定位到最新消息。

- [ ] **P1｜发送失败保留附件、圈选和草稿，提供原地重试。**  
  **位置：** `App.tsx` 约 390～470 行 `sendMessage`、`ChatMsg`、消息列表。  
  **改法：** 给用户消息增加 `status:"sending"|"sent"|"failed"`，发送时保存本次 `message/attachments/focus/boardId` 快照。失败消息下显示「重新发送」「恢复到输入框」，避免把错误信息伪装成 AI 回复。发送期间用户新输入的文字保持不动。快捷指令「出同类题、换个讲法」默认传 `extraAttachments:[]`、`focus:null`，避免误带未发草稿附件。

- [ ] **P1｜白板切换时清理跨板状态，并补齐误删保护。**  
  **位置：** `App.tsx` 的白板标签 `onClick`、`addBoard/removeBoard/openMistake`、`confirmClear`、历史会话删除按钮。  
  **改法：** 抽取 `activateBoard(id)`，统一清理 `selectedId/focusEl/draft/cropRect/editingText/htmlInteractiveId/confirmClear`，终止当前手势。重命名状态改为 `{id,value}`，避免切板后改错名字。删除白板或会话展示包含具体名称的确认框，删除失败恢复原列表。新白板名称按已有编号查找空闲值，避免删除后产生同名板。

- [ ] **P1｜语音输入支持追加，适配移动端键盘和输入法。**  
  **位置：** `App.tsx` 约 285 行 `toggleListening`、`speak`、底部提问 `textarea`。  
  **改法：** 开始识别时保存原草稿，`onresult` 使用 `原草稿 + 本轮识别结果`，避免覆盖已输入内容。录音时显示「正在听 · 点击结束」，权限拒绝单独提示。输入框从 1 行自动增长到最多 5 行，超过后内部滚动。桌面 Enter 发送、Shift+Enter 换行，手机默认 Enter 换行，发送使用右侧按钮。键盘弹起时临时收起快捷指令行和非必要操作。

## 三、UI 设计与 CSS

- [ ] **P0｜重构响应式外壳，覆盖竖屏平板、窄电脑窗口及横屏手机。**  
  **位置：** `theme.css` 约 89～102 行 `Responsive shell` 整段，`App.tsx` 的 `.app-shell`。  
  **改法：** 去掉原竖屏 `.pane-hidden { display:none!important }` 逻辑。外壳添加 `data-layout={portraitLayout}`，通过 CSS 变量传入 `--chat-size`。
  ```css
  .app-shell {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    isolation: isolate;
  }
  .board-pane, .chat-pane {
    min-width: 0;
    min-height: 0;
  }
  .board-pane { flex: 1 1 0; }
  .chat-pane { width: clamp(320px, 29vw, 440px); }

  @media (orientation: portrait), (max-width: 700px) {
    .app-shell { flex-direction: column; }
    .chat-pane {
      width: 100%;
      border-left: 0;
      border-top: 1px solid var(--border);
    }
    .mobile-tabs { display: flex; }
    .app-shell[data-layout="split"] .chat-pane {
      flex: 0 0 var(--chat-size, 40%);
    }
  }
  @media (orientation: landscape) and (max-height: 520px) {
    .app-shell { flex-direction: row; }
    .app-shell .chat-pane {
      width: clamp(264px, 38vw, 340px);
      flex: 0 0 auto;
    }
    .mobile-tabs { display: none; }
  }
  ```
  抽屉和小窗的绝对定位规则也限定在竖屏媒体查询内，横屏旋转后自动恢复左右布局。

- [ ] **P0｜抽屉、分屏和小窗采用统一的浮层设计。**  
  **位置：** `theme.css` 响应式外壳之后，`App.tsx` 对话面板顶部。  
  **改法：** 抽屉顶部增加 28px 高拖动热区、44×5px 把手；小窗加拖动标题栏及最小化按钮。
  ```css
  @media (orientation: portrait) {
    [data-layout="drawer"] .chat-pane {
      position: absolute;
      inset: auto 0 0;
      height: var(--chat-size, 42%);
      z-index: 20;
      border-radius: 22px 22px 0 0;
      overflow: hidden;
      box-shadow: 0 -8px 32px rgb(15 23 42 / 10%);
    }
    [data-layout="floating"] .chat-pane {
      position: absolute;
      right: 12px;
      bottom: 12px;
      width: min(350px, calc(100% - 24px));
      height: min(46%, 420px);
      z-index: 20;
      border: 1px solid var(--border);
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 12px 40px rgb(15 23 42 / 16%);
    }
    .chat-grip {
      height: 28px;
      flex-shrink: 0;
      display: grid;
      place-items: center;
      touch-action: none;
      cursor: ns-resize;
    }
    .chat-grip::before {
      content: "";
      width: 44px;
      height: 5px;
      border-radius: 99px;
      background: var(--border);
    }
  }
  ```
  分屏分隔条视觉高度 5px、实际可拖区域 24px。拖动过程中禁用过渡，松手吸附使用 `height .2s cubic-bezier(.2,.8,.2,1)`。

- [ ] **P1｜替换偏黄纸张与深蓝粗边框搭配，统一为清爽的学习工作台。**  
  **位置：** `theme.css` 约 23～65 行 `:root`、暗色主题。  
  **改法：** 保留现有变量名，直接调整色值。
  ```css
  :root {
    --bg: #eef1f5;
    --surface: #ffffff;
    --board: #f7f9fc;
    --card: #ffffff;
    --text: #202938;
    --dim: #637083;
    --border: #dfe5ed;
    --accent: #315fc4;
    --on-accent: #ffffff;
    --accent-soft: #edf3ff;
    --dot: #d4ddeb;
    --ink: #253d65;
    --red: #c83d50;
    --radius: 16px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #11151c;
      --surface: #191f2a;
      --board: #141a23;
      --card: #1e2633;
      --text: #e8edf5;
      --dim: #a2aec1;
      --border: #303b4c;
      --accent: #91b4ff;
      --on-accent: #10244a;
      --accent-soft: #253758;
      --dot: #2b3546;
      --ink: #b5ceff;
      --red: #ff8793;
    }
  }
  ```
  界面主操作统一蓝色，红色留给批注、错误和删除。同步将 `board.ts` 默认墨色在渲染层映射到 `var(--ink)`，解决暗色白板上的深蓝笔迹辨识度问题。

- [ ] **P1｜调整板书卡片层级，取消每张卡片左侧 4px 彩条。**  
  **位置：** `App.tsx` 约 1080 行 `renderCard`、`badge`，`theme.css` 新增 `.board-card`。  
  **改法：** 删除 `border-l-4`、原重阴影和 `ring-[var(--red)]`，改为以下样式。
  ```css
  .board-card {
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--card);
    box-shadow: 0 2px 4px rgb(15 23 42 / 3%),
                0 8px 24px rgb(15 23 42 / 5%);
  }
  .board-card[data-selected="true"] {
    border-color: var(--accent);
    outline: 3px solid color-mix(in srgb,
      var(--accent) 16%, transparent);
  }
  .board-card [data-drag-handle] {
    min-height: 40px;
    padding: 8px 14px;
    background: transparent;
  }
  .board-card-scroll {
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  ```
  AI 徽章改为浅蓝底蓝字，用户徽章改为浅红底红字，字号 11px、字重 600、圆角 6px。标题使用系统无衬线体 15px/600，手写字体仅保留在手写批注和少量板书标题。

- [ ] **P1｜控制白板网格密度，避免缩远后出现密集噪点。**  
  **位置：** `App.tsx` 的 `boardWrapRef` 背景内联样式，约 1370 行。  
  **改法：** 当前 `28 * camera.zoom` 在 12% 时点距仅约 3.4px。改成分级网格。
  ```ts
  let gridSize = 24 * camera.zoom;
  while (gridSize < 18) gridSize *= 2;
  while (gridSize > 40) gridSize /= 2;
  ```
  ```tsx
  backgroundImage:
    "radial-gradient(circle, var(--dot) 1px, transparent 1.2px)",
  backgroundSize: `${gridSize}px ${gridSize}px`,
  backgroundPosition:
    `${camera.x % gridSize}px ${camera.y % gridSize}px`,
  ```
  保持网格间距 18～40px，缩放后依然清晰。增加「显示网格」开关，关闭时只显示纯色画布，便于阅读长篇推导或展示课件。

- [ ] **P1｜工具栏、白板标签、缩放控件采用统一尺寸和选中反馈。**  
  **位置：** `App.tsx` 的 `toolBtn`、`COLORS.map`、白板标签栏、缩放按钮；`theme.css` 的 `@layer base`。  
  **改法：**
  ```css
  .board-toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 10px;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tool-button {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    flex-shrink: 0;
  }
  .tool-button[aria-pressed="true"] {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .zoom-dock {
    position: absolute;
    right: 16px;
    bottom: 16px;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--surface);
    box-shadow: 0 4px 16px rgb(15 23 42 / 8%);
  }
  @media (pointer: coarse) {
    .tool-button { width: 44px; height: 44px; }
  }
  ```
  白板标签改为高度 34px、圆角 9px，选中态用浅蓝底。颜色圆点视觉直径 20px，外层热区至少 36px。缩放浮条在抽屉模式下跟随抽屉顶部移动。

- [ ] **P1｜聊天区减少气泡堆叠，输入区适配半屏高度。**  
  **位置：** `App.tsx` 约 1480～1640 行消息列表、快捷指令、输入框。  
  **改法：** AI 消息改为宽度 100% 的无边框正文，用户消息保留最大宽度 85% 的浅蓝气泡，去掉两侧 `shadow-sm`。聊天正文 15px/1.75，消息间距 18px，公式区域保留横向滚动。输入区包成一个圆角容器。
  ```css
  .chat-composer {
    margin: 8px 12px 12px;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: 18px;
    background: var(--card);
  }
  .chat-composer:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .chat-composer textarea {
    min-width: 0;
    font-size: 16px;
    line-height: 24px;
    max-height: 120px;
    border: 0;
  }
  .chat-shortcuts {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    white-space: nowrap;
    scrollbar-width: none;
  }
  .chat-shortcuts > button { flex-shrink: 0; }
  ```
  对话高度不足 340px 时隐藏副标题、快捷指令默认折叠，顶部操作收进「更多」，保证消息列表至少能看到两三行正文。

## 四、漏洞与 Bug

*以下基于所贴源码静态审查，行号按分段估算。安全项给出防护改造要求，未提供的 `markdown.tsx`、`exportPng.ts`、SDK 权限实现及运行环境无法确认现有防护效果。*

- [ ] **P0｜统一 Markdown、KaTeX、HTML iframe 的安全渲染边界。**  
  **位置：** `App.tsx` 的 `renderCard`、聊天消息 `<Markdown>`、`iframe srcDoc`，`markdown.tsx` 渲染入口。  
  **改法：** Markdown 默认关闭原始 HTML，确需支持时使用严格白名单清洗，链接限制允许的协议，外链增加 `rel="noopener noreferrer"`。KaTeX 设置 `trust:false`、`throwOnError:false` 和合理的展开上限。HTML 演示保留独立沙箱，禁止加入 `allow-same-origin`、弹窗和顶层导航权限；使用受控文档模板配置 CSP，限制外部网络与资源访问。导入的 HTML 默认显示静态占位，用户主动启用后再挂载交互组件，锁定时卸载执行环境。

- [ ] **P0｜自定义 API 统一服务端出口策略和 API Key 生命周期。**  
  **位置：** `actions.ts` 的 `apiConfigSchema/normalizeBaseUrl/testApi/chat`，`App.tsx` 约 50 行 `loadSettings`、约 165 行设置持久化、设置页 `PRESETS`。  
  **改法：** `testApi` 与 `chat` 统一调用受控的服务端请求模块，采用 HTTPS、管理员允许的服务商或受控公网出口，执行目标地址策略、重定向限制、请求超时和响应体大小限制。API Key 默认只保留在当前页面内存，持久化设置排除密钥。
  ```ts
  const { apiKey, ...preferences } = settings;
  localStorage.setItem("aizhu-settings", JSON.stringify(preferences));
  ```
  同时清理旧配置中保存的密钥。切换服务商或 Base URL 所属域时清空原 Key。服务端日志及返回错误统一脱敏，设置页文案改成「密钥随请求经服务端转发，不保存到数据库」。

- [ ] **P0｜导入、保存、错题恢复共用严格的数据校验。**  
  **位置：** `App.tsx` 约 58 行 `parseBoardJson`、约 860 行 `importJson`，`actions.ts` 的 `saveBoard/createBoard/addMistake/uploadImage`。  
  **改法：** 抽取共享 `boardStateSchema`，使用 Zod 校验后再进入渲染与存储。建议本轮采用以下边界。
  - 导入文件最多 10MB、最多 20 块板，每块板序列化后符合服务端 200 万字符上限。
  - 每板最多 1500 个元素，ID 唯一，元素类型使用枚举，所有坐标和尺寸必须为有限数字。
  - 镜头缩放 0.12～3，尺寸按元素类型限制，路径点数和全板总点数设置上限。
  - 单元素正文最多 30000 字，图片引用采用受控资源类型，上传文件校验真实格式与解码尺寸。
  - 导入前整包预检，统计实际成功数量。`addBoard()` 返回 `null` 时计入失败，禁止继续提示全部成功。
  
  解析失败的旧白板进入只读恢复状态，保留原始 JSON，避免空板覆盖原数据。

- [ ] **P0｜修复自动保存竞态，防止切会话丢内容、旧请求覆盖新内容。**  
  **位置：** `App.tsx` 约 185～210 行 `board persistence`、`savedBoardRef`、历史会话切换，`actions.ts` 的 `saveBoard`。  
  **改法：** 当前 800ms 防抖还未触发时切会话，存在未保存变更被替换的风险。新增按 `boardId` 管理的保存队列，同一白板同时只允许一个请求在途。保存成功后再更新 `savedBoardRef`，失败保留 dirty 状态并按 1s、3s、8s 重试。切换会话、新建会话前执行 `await flushPendingSaves()`。页面隐藏时保存本地恢复草稿。服务端增加 `revision` 并按版本条件更新，冲突时保留双方内容供恢复。顶部显示「保存中／已保存／保存失败」。

- [ ] **P0｜修复 AI 异步返回串会话、串白板和覆盖用户新操作。**  
  **位置：** `App.tsx` 约 330～470 行 `applyAiOps/sendMessage`，特别是 `let currentBoards = boardsRef.current` 和 `setBoards(currentBoards)`。  
  **改法：** 每次发送固定 `{requestId,sessionId,boardId}`，用 `activeSessionRef` 和请求编号检查返回结果。每次 `await api.createBoard()` 后再次检查会话。AI 操作按目标板 ID 分段，最后使用 `setBoards(prev => ...)` 对最新元素应用操作，避免把等待期间新增的笔迹覆盖掉。用户已切到其他白板时，原板接收结果并显示更新提示，不强行跳回。旧请求的 `finally` 仅允许清理自己的 `thinking` 状态。

- [ ] **P1｜修复 SVG 批注被卡片遮挡、反向箭头包围盒错误。**  
  **位置：** `App.tsx` 的画布 `<svg>`、`renderShape`、`onBoardPointerMove` 的 `shape` 分支，`board.ts` 的 `draw_shape/annotate/focusContext`。  
  **改法：** 当前 SVG 在卡片之前渲染，重叠时批注可能被不透明卡片覆盖。将普通卡片设为 `z-index:1`，批注 SVG 设为 `z-index:2;pointer-events:none`，笔迹节点保留 `pointer-events:stroke`，框选层设为 `z-index:3`。新增统一 `getElementBounds(el)`，线和箭头使用起终点的 `min/max` 计算实际边界，保留原方向坐标。选择框、圈选上下文、镜头聚焦、导出全部复用该函数。细线增加透明 12px 命中区域，方便触屏选择。

- [ ] **P1｜修正触摸取消、事件冒泡及多指切换导致的误操作。**  
  **位置：** `App.tsx` 约 580～800 行 `onBoardPointerDown/Move/Up`、画布 `onPointerCancel={onBoardPointerUp}`、选中元素底部操作条。  
  **改法：** 单独实现 `cancelBoardGesture()`，取消时清空 `pointersRef/dragRef/draft/cropRect`，不提交笔迹、不执行截图。绑定 `onPointerCancel`、`onLostPointerCapture`，窗口失焦也执行清理。两个手指缩放结束剩一个手指时重新初始化平移起点，第三指直接忽略。指针按下时先排除按钮、输入框、操作菜单，再按需要调用 `setPointerCapture`。底部「问 AI 这里」和删除操作条增加 `onPointerDown={e=>e.stopPropagation()}`，避免父画布先清除选中状态。

- [ ] **P1｜限制长时间书写、图片处理和历史加载的内存占用。**  
  **位置：** `App.tsx` 的 `processImageFile`、`onBoardPointerMove` 的 `pen` 分支、`showNotice`、语音相关 Effect，`board.ts` 的 `bboxOfPoints`，`actions.ts` 的 `getSession/listMistakes`。  
  **改法：**
  - `createImageBitmap` 处理放在 `try/finally`，结束调用 `bitmap.close()`，释放临时 Canvas。
  - 画笔采用 `drag.points.push(bp)`，屏幕距离不足 1.5px 的点跳过，使用 `requestAnimationFrame` 每帧最多更新一次预览，抬笔后简化路径。
  - `Math.min(...xs)`、`Math.max(...ys)` 改为单次循环累计包围盒，减少大数组复制。
  - 白板只渲染可见视口外扩 200px 内的元素，离屏 HTML 组件显示占位，保留当前正在编辑的元素。
  - `getSession` 当前按升序取前 300 条，改为降序取最近 100 条再 `reverse()`，向上滚动分页加载更早消息。错题列表仅返回摘要，打开时再取 `boardJson`。
  - `showNotice` 使用单个定时器 Ref，组件卸载时清理定时器、动画帧、录音识别和语音朗读。