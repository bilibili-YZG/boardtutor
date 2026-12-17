# GPT 排版设计（gpt-6.3-astra 直接改代码）
- 6 种排版：底部抽屉 / 上下分屏 / 悬浮小窗（拖动·缩放·最小化气泡·记住位置尺寸）/ 左右分栏 / 沉浸白板（悬浮输入）/ 对话全屏，底栏「排版」入口常驻，偏好 localStorage 记住。
- theme.css 全量替换（GPT 产出 2390 行），App.tsx 76 条 className 精确替换全应用。
- 全屏按钮在底栏，状态同步图标，尝试锁横屏。
- 下载 App 入口在设置里，PWA manifest+sw+192/512 图标，beforeinstallprompt 安装，iOS 给添加到主屏幕指引。
