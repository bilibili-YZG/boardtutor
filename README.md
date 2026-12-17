# AI助学白板 · 静态版（GitHub Pages）

由 main 分支 client 代码构建的纯静态版，相对路径引用，适配 /boardtutor/ 子路径。

- 白板/批注/多白板/错题本/历史会话/导入导出：本地可用，数据存浏览器 localStorage
- AI 对话：设置里填自定义 API（OpenAI 兼容），浏览器直连，接口需允许跨域 CORS
- 内置模型/云存档：静态版不可用，选了会提示切自定义 API

static-src/ 是静态 api 层与构建脚本（构建时替换 client/src/api.ts，并去掉 space-sdk macro、默认模式改自定义）。
