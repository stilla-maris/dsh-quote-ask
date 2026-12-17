# AGENTS.md — dsh-quote-ask（引问）

给接手这个仓库的编码代理：先读这份，再动代码。

## 这是什么

DSH Desktop 插件。主对话里选中文字 → 右键 →「在侧边聊天中提问」或「添加至对话」。
宿主 + 客户端两个单文件模块，**没有构建步骤**；改完源码必须重启 DSH 才生效。

## 开工顺序

1. 读本文件。
2. 读工作区根的 `引问插件-交接.md`（现状、待办、踩坑、用户偏好）。
3. `node scripts/check.mjs` 确认基线全绿，再动手。
4. 读 `lib/client/index.js` 顶部模块头注释（产品形态说明）。
5. 说清楚「改哪个函数、为什么、怎么验证」，等用户确认后再写代码。

## 代码地图

| 文件 | 职责 |
|---|---|
| `lib/index.js` (~102KB) | 宿主：`/dsh-quote-ask/*` 路由、fork、清理、侧聊标题（LLM 生成 + 确定性兜底） |
| `lib/client/index.js` (~205KB / 4591 行) | 浏览器端：模块工厂、右侧栏 tab、右键菜单、引用 chip、标签栏滚动条、可拖标签分隔线（双击按标题宽度自适应）、主对话宽度变化滚动锚定 |
| `test/verify.mjs` | 契约测试：假 DOM、标题规则/LLM 标题契约、清理断言 |
| `scripts/check.mjs` | 语法 + 契约测试总入口（交付前必跑） |
| `docs/architecture.md` | 设计说明 |
| `docs/cleanup-and-compatibility.md` | 清理与兼容性 |
| `START.md` | **已过期**（1.2.0 开工计划），只作历史参考 |
| `CHANGELOG.md` | 发布记录，改行为必须加条目 |

## 硬规则

- **改动必须是 patch，不是重写文件。** 手写模块、没有构建/压缩兜底，禁止大段替换或整文件重排。
  **替换实现时必须删除被替代的旧路径**——禁止「新旧两套做同一件事」（1.2.0 的 bug 就是两处消费同一队列）。
  单次改动净增 ≤ 120 行；在 CHANGELOG 里写清「净增/净删 N 行」。
- 改完必须 `node scripts/check.mjs` 全绿；不过不许交付。
- 客户端或宿主任一改动，都要真重启 DSH 后在 UI 里点一遍（`Ctrl+R` 不够）。
- 改行为时同步：`README.md`、`README.en.md`、`CHANGELOG.md`、`docs/architecture.md`、`lib/client/index.js` 头注释。
- 不引入依赖、不加构建步骤；`engines` 只在用户明确要求时改，改完同步两份 README 与 `docs/installation.md`。
- 不碰运行时的 `side_chat/` 产物目录和 `~/.dsh/quote-ask/` 数据。
- 删除引用必须同时重写 marker 与待发送列表（不能只改 UI）。

## DOM 契约（别靠文字猜）

- 面板根 `[data-sidebar-right-session]`，展开态 `[data-sidebar-right-open]`
- 标签栏 `[data-dockkit-strip]`，横向滚动容器 `[data-dockkit-strip-tabs]`，标签标题 `[data-dockkit-tab-title]`
- 本插件的 tab 标题 seat 渲染 `[data-dsh-quote-ask-tab-title]` 标记（只靠它认 strip，不靠标题文字）；可拖的 tab 间分隔线标 `[data-dsh-quote-ask-tab-gap]`，改过宽度的 tab 标 `[data-dsh-quote-ask-tab-resized]`；宽度存 `localStorage` 的 `dsh-quote-ask.tab-widths.v1`（tab id → px；下限 80，上限 = 该 tab 完整显示标题所需宽度 = 标题文本实测 + tab 左右 padding 20 + DSH mask/close 余量 30，双击 tab 直接设到上限）
- 标签文字必须走 `sidebar.right.pane.tab.title` seat 实时渲染；只在打开 tab 时读一次会永远不更新。
- 主对话滚动容器是 `[data-conversation-content][data-conversation-region="chat"]` 下的 `[data-conversation-scroll]`（侧聊 tab 在 `[data-sidebar-right-session]` / `.dsh-quote-ask-conversation` 里，锚定排除它们）；锚定看 `[data-chat-following-tail]`、`[data-composer-seat]`、`[data-chat-flow]`、`[data-chat-anchor-key]`，阈值 24px / 一屏 / settle 220ms。1.2.14 起同一个 observer 也观察 `[data-chat-flow]` 消息列：锁定期内列宽变了（DSH 宽度变量造成的同帧二次重排）再用同一锚点补一次，纯高度变化仍不补。

## 重启 DSH

后台脚本重启容易失败（`SUBPROCESS_RUNNER_FAILED`、WMI 引号转义、prepare-workspace 钩子）。
可靠做法：直接启动 `DeepSeek Harness.exe`（脱离当前进程树），或让用户手动退出重开。

## 发布

GitHub `stilla-maris/dsh-quote-ask`；线上最新 v1.0.0，本地 1.1.0 待发布（已推 main，待打 tag / 建 Release；1.2.1 起适配 DSH 0.3.0-rc.1）。流程见 `RELEASING.md`。
