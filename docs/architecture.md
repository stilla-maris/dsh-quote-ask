# 架构说明

> 给想改代码的人。产品行为见 README；清理边界见 [cleanup-and-compatibility.md](./cleanup-and-compatibility.md)。

## 两个半区

DSH 插件可以同时注册宿主（Node）与浏览器（Web）代码：

| 文件 | 运行环境 | 职责 |
|---|---|---|
| `lib/index.js` | DSH 宿主 | 准备 `side_chat/<id>/` 与 marker、绑定 fork 子会话并锁定只读、注入只读边界与引用、注册 HTTP 路由、清理侧聊产物、启动清扫、归档主对话的侧聊级联清理 |
| `lib/client/index.js` | DSH 渲染进程 | 右侧栏 tab、fork 子会话渲染、隐藏继承历史、引用 chip、选中文字右键菜单、侧聊标题（模型生成）、顶部标签栏滚动条与可拖标签分隔线、主对话宽度变化时的滚动锚定、关闭标签页、归档主对话后的侧聊状态清理 |

`cordis.patch.yml` 只插入一条 Host row，并把这个 row 限制在 `profileContext.name === 'desktop'` 时启用；Web profile 即使误装也不会挂载。

## 一次侧聊的生命周期

1. **选中文字 → 右键（或空白处右键）**
   客户端从选区读取 DOM 锚点：
   - `[data-chat-flow]` 消息行 / `data-chat-node-key` / `data-chat-turn`
   - 用 `Range` 计算选中文字在该消息 `textContent` 中的字符偏移
   - 前后各 600 字、整条消息文本（上限 12k 字符）——这些事实保存在 anchor 里；发给模型的是精简后的文本（见第 4 步）

2. **准备侧聊** `POST /dsh-quote-ask/prepare`
   宿主在主对话 cwd 下创建 `<main cwd>/side_chat/<sideChatId>/`，并在
   `$DSH_HOME/quote-ask/<sideChatId>/marker.json` 写入 marker（主对话 id、quotes、anchor、
   `fork: true`、状态 `prepared`）。1.2.9 起侧聊是只读的，这个目录不再是写入目标：目录仍按
   原机制创建、随关闭清理（也兼容旧侧聊的清理路径），但模型收到的边界提示是「仅可查看」，
   不再被要求写文件。

3. **fork 主对话（`origin: 'side'`）**
   客户端调用 `scope.sessions.fork({ sessionId: mainSessionId, origin: 'side' })`，得到子 session id；
   随后 `POST /bind` 写入 marker。fork 子会话的 **cwd 保持主工作区**（这样前缀缓存可复用）；
   `side_chat/<id>/` 仍会创建、清理，但不再是输出目录，也不是 cwd。`origin: 'side'` 让 DSH 的 workspace tree 把侧聊从
   左侧列表和搜索里隐藏，并让主视图的当前会话行回溯到父对话；它只影响可见性，会话、目录、
   marker 和标签页都还在，关闭标签页仍走原来的清理；主对话归档会把它的侧聊级联清理（见第 10 步）。
   1.2.5 之前建的侧聊没有 `origin`，仍会
   出现在左侧列表（不迁移：DSH 没有公开接口改 session header）。

4. **绑定与注入**
   宿主等待子 agent 就绪（最多 3 秒），比较主/子 agent 的 model（不一致会让前缀缓存失效，
   直接拒绝绑定），接着把子 session 锁为只读（见下文「侧聊只读锁定」），然后用
   `agent.inject({ role: 'user', source: { kind: 'dsh-quote-ask' } })`
   在 **fork 前缀之后** 追加两条隐藏上下文消息：
   - 只读边界（1.2.9）：本侧聊是「仅可查看」（read-only）权限，可以查看、读取文件，不能
     新建、修改、删除或移动文件；不要尝试写文件，也不要申请 sandbox 升级；这个侧聊不会
     产生文件输出。
   - 引用原文 + 最小定位上下文（1.2.7）：`item.text` 原样给出；可选一行来源（`flowKind` +
     `turn`），以及紧邻选区的前/后文节选，各最多 80 个字符（before 取靠近选区的尾部、after
     取靠近选区的开头，截断加 `…`）。`anchor` 仍完整记录在 marker / 主对话状态文件里
     （`nodeKey`/`flowKey`/`charStart`/`charEnd`/`messageLength`/前后文/整条消息原文
     12k），但**不再发给模型**：字符偏移、消息标识、整条消息原文都不进入注入文本。末尾只
     请模型按引用原文理解、不要反问“具体在哪”。

   没有 `context.md`，没有 `system prompt` section，主对话 prompt 完全不变。这些注入行
   在界面里按 0.3 的流项整行隐藏：`.dsh-quote-ask-conversation [data-chat-flow-kind="context"]`。
   原因：0.3 的 `ContextInjectionRow` 默认折叠，`[data-context-injection-body]` 只在展开时
   才渲染，旧的两条 body 规则（以及 `div:has(> ...)`）折叠时匹配不到；按 flow item 根上的
   `data-chat-flow-kind="context"` 隐藏整行，折叠与展开都不会露出标题行。规则只在
   `.dsh-quote-ask-conversation` 内生效，不影响主对话。主对话与侧聊共用
   `buildQuoteInjectionText`，所以同一套精简注入对两边都生效。

   继承历史的「以上为继承的历史消息」分隔线（1.2.8）是 DSH 0.3 的 `inherited-history`
   节点：`session/end-seed` 且 `inherited: true` 的标记渲染成独立 flow item
   （`data-chat-flow-kind="inherited-history"`），不是聊天消息行。`session/end-seed` 自己
   不带 turn：切点在已闭合的 turn 之后（常规侧聊 fork）时 location 为 session，
   `ChatNodeSeat` 的 `turnOf()` 取不到 turn、不输出 `data-chat-turn`，所以旧的按
   `[data-chat-turn]` 的 `maskInheritedSideChatRows` 选不到它。现在用
   `.dsh-quote-ask-conversation [data-chat-flow-kind="inherited-history"]{display:none !important}`
   隐藏整个 flow item（只作用侧聊容器内，主对话的同名分隔线不受影响）。

   **侧聊只读锁定（1.2.9）**
   侧聊不是写文件的场所。绑定 fork 之后、注入任何上下文之前，宿主对子 session 调用 DSH 的
   `permissionPresets.set(session, 'read-only')`（在日志里写入 `permission/preset=read-only` 与
   `sandbox/mode=read-only`），再写入 `approval/policy=never`。`never` 是必须的：read-only 下
   模型仍可在写工具调用里带 `sandbox_permissions` + `justification` 申请同轮升级，经
   `approval/request` 弹审批（read-only 预设自带的 approval 是 `ask`）；而
   `ApprovalService.decide()` 对 `never` 在 waterfall 分发前就返回 `'rejected'`，所以侧聊里
   的升级请求拿不到任何审批通道。绑定锁不上时 bind 失败（fail closed）。锁定后
   `permissionPresets.current()` 会报 `'custom'`（read-only 预设要求 approval=ask，而侧聊固定
   never）；读这个投影的只有权限选择器，而它在侧聊里已隐藏，主对话不受影响。
   宿主还监听 `session/event` 的 `permission/preset`、`sandbox/mode`、`approval/policy`：侧聊被
   `/permission` 等方式改走后，在微任务里重新锁定（DSH 不允许在 session/event 发布期间重入
   append，所以不能同步写回）；重入标志与排队标志避免自激和重复。启动时
   `lockOpenSideChats()` 扫 marker 锁定已存活的旧 open 侧聊；`agent/created` 在懒加载恢复
   侧聊 agent 时再锁一次；`agent/pre-step` 在每一步前验证锁定，锁不上就 reject 这一步。
   主对话永远不匹配侧聊 marker，权限不受影响。`side_chat/<id>/` 目录仍由 prepare 创建并按
   原机制清理，但不再要求模型写入。

5. **界面**
   右侧栏 tab 的 body 内再放一个 `SessionProvider`（fork 子 session），渲染共享的
   `conversation.content` factory；输入框、流式回答、工具卡片都复用官方实现。
   客户端按 `data-chat-flow-key`/`data-chat-turn` 隐藏 fork 继承来的历史行（纯视觉），
   并按 `data-chat-flow-kind="inherited-history"` 隐藏继承历史分隔线（1.2.8），
   隐藏「加载更早」，并把右键菜单限制为只追加到当前侧聊（不能侧聊里再开侧聊）。
   输入框里的权限预设按钮（DSH 的 `conversation.input.permission` 槽）按本地化 aria-label
   前缀在 `.dsh-quote-ask-conversation` 内隐藏（zh/en/ja/es/fr/de/ru/pt 八种文案），主对话的
   权限按钮保留；这是视觉隐藏，真正的边界是上面的宿主锁定。法语文案在冒号前是 NBSP
   （U+00A0），选择器只取到 `Mode d'accès, actuel`，不依赖冒号前的空白；其余七种用完整的
   「当前：」前缀。

6. **侧聊标题（标签页与会话名分开）**
   - **右侧栏标签页**（侧聊面板上方的标题）显示**不带 `侧聊·` 前缀**的标题：新侧聊默认显示主对话标题；
     第一轮回答结束后改成模型生成的短标题（如 `getline 输入示例`）。
   - 会话的**真实 session 名**仍带 `侧聊·` 前缀（`侧聊·getline 输入示例`），但 1.2.5 起侧聊带
     `origin: 'side'`，左侧列表不再显示它；两处标题分开维护：本地 entry 的 `title` 是标签页标题，
     `sessionTitle` 是已应用的会话名，`displayTitleOf` / `sessionTitleOf` / `applySideChatSessionTitle` 负责换算与改名。
   - **何时生成（1.2.6）**：客户端不再轮询 DOM 的第一条用户消息，而是 `sessions.retain` 这条侧聊并订阅
     session 快照：`running` 由 `true -> false`（回答结束）才调 `POST /dsh-quote-ask/side-title` 且带
     `mode: 'llm'`。`titleAutoDone` 仍是一次性闩，后续轮次不重写。reload 后 `resumeSideChatTitles` 对未完成的
     entry 先做一次 idle 探测；宿主只在首轮有 `turn/end` 且有助手文本时生成。快照比日志先转 idle 时，客户端
     最多重试 20 次（900ms 间隔），再等 `running` 变化。
   - **本轮素材**：宿主读 marker 的 quotes + 该 fork 子会话自己的事件——第一条真人 `user/message`（跳过继承
     事件与插件注入上下文；同一 turn 的插话追问不改变第一问），以及它之后、该 turn 的 `turn/end` 之前的
     `assistant/message` 文本（只取 text block，不含 reasoning）。不用主对话历史/继承历史；引用、提问、回答
     JSON 框住后总字节 ≤ 4096。
   - **模型调用**（对齐 DSH `dsh-session-title-first-prompt-llm` / `dsh-session-title-llm`）：route 取
     `session.requestHeader()?.config` 的 provider/model；`ctx.llm.prepareCall({provider, model, maxTokens:
     4096}, signal, configure)`，configure 选 `model.reasoning?.efforts[0]?.id`；`call.stream({...call.config,
     messages, system, sessionId, purpose: 'session-title', signal})`；只有 `finish.kind === 'stop'`（且无
     tool-call）才算成功；60s 超时用 AbortController 中断，finally 清定时器。system prompt 同主标题风格：同语言、
     约 5 words / 10 CJK chars、只返回一行纯文本、无引号/markdown/解释/代码、信息少也给 best-effort。
     输出取首个非空行、剥整行 `**…**` 强调、清控制字符并截断到 80 UTF-8 字节。
   - **失败兜底**：llm 服务缺失、取不到 route、prepareCall/stream 失败、finish 非 `stop`、空输出，都返回
     `buildSideChatTitle(quotes, question)` 的确定性标题（`关键词相关意图`，`source: 'fallback'`）；成功时只走
     LLM 路径，不再跑确定性拼接。缺省 `mode`（旧调用方与旧标题迁移）只走确定性路径，不花 token。
   - 标签栏文字由插件注册的 `sidebar.right.pane.tab.title` seat 实时渲染，跟着 localStorage 里 entry 的标题变化走，
     所以改名会立刻反映在 tab 上（tab 记录本身的 title 只在打开时读一次，靠 seat 才能实时更新）；
   - 旧格式 `侧聊·<主对话标题> · <首问>` 的侧聊在启动时自动升级一次（走不带 `mode` 的确定性路径）。

7. **引用增删**
   - `append-quote` / `remove-quote` 改 marker，并对新追加的引用补一条注入消息；
   - 已经注入进 fork 历史的引用无法改历史，marker 是后续增删的权威列表；
   - 重新添加同一引用会从 `retiredQuotes` 移除。

8. **关闭**
   浏览器先取消生成，`POST /cleanup`；宿主删除 `side_chat/<id>/`、marker/journal 和该 fork
   子 session 的日志、projection cache、spill 产物，主对话与主工作区永远不动。客户端删除本地
   entry（`closed-sessions` 的 DOM 隐藏仍保留，用于没有 `origin` 的老侧聊）；晚写草稿在 1.5s / 6s 补删。

9. **重启**
   `open` 状态的 fork 侧聊 **跨重启保留**（标题、引用、tab 一起恢复）；宿主只在用户关闭
   tab 或主对话归档时清理。启动清扫只处理 `prepared`/`closing` 残留、旧版 markerless 目录和 v1.1 侧聊。
   1.2.9 起，旧 open 侧聊的 session 若已在运行，`lockOpenSideChats()` 在启动时直接锁为只读；
   懒加载的会在 `agent/created` 时锁定（旧历史里已有的旧写入提示不能改，权限由新策略覆盖）。
   「添加至对话」的 `pending` 也跨重启保留（1.2.7）：启动与退出时 `normalizeMainQuoteStore()`
   逐文件只留归一化后的 `pending`，`active` 清空、`turnActive` 置 false，空状态删文件。

10. **归档主对话 → 级联清理侧聊（Unreleased）**
    - 触发：宿主 `ctx.inject(['workspaceRegistry'])` 后注册 `scoped.on('workspace/session-archived', ({ sessionId }) => queueMicrotask(...))`，监听器本身不 await（该事件在 registry 的写队列 `admitArchiveFollowUp` 里 `ctx.parallel` 派发，必须立即返回）。`cleanupArchivedSideChats(scoped, { mainSessionId })` 只匹配 `marker.fork === true` 且 `marker.mainSessionId === sessionId` 的侧聊（`mainSessionId === sessionId` 的损坏 marker 跳过）；侧聊自己的 session 被归档不会命中。
    - 启动对账：同一个 inject 回调里再调一次 `cleanupArchivedSideChats(scoped)`：`workspaceRegistry.archivedSessionIds` 是权威归档集合，扫描全部 fork marker 中 `mainSessionId ∈ archivedSessionIds` 的侧聊。`sweepSideChats` 照旧跳过 `fork && open`；归档对账是独立于它的另一条路径，因此升级前/离线期间/崩溃遗留的 open 侧聊也会被清。`sweepSideChats` 还负责消费上次崩溃留下的 journal `verify` 条目。
    - live 安全：清理前 `stopSideChatForArchive` 用 `agents.get(sessionId)` 找 live Agent，`cancel({ kind: 'user' })`（与 DSH archive-stop 同一 API，不保留 inbox）后 `Promise.race(whenIdle(), 4s)` 等 turn settle；再调 `cleanupSideChat({ sideChatId }, { scoped, finalize: false })`，由 `runArchivedSideChatCleanup` 对 outcome 调 `scheduleCloseFinalize`（5s 再删 `finalize:false`、20s 再删 `finalize:true` 并清 journal）。
    - 防重复：模块级 `archiveCleanupInFlight` Set 按 sideChatId 去重；marker 已删后再次触发时 `archivedSideChatTargets` 扫不到目标（幂等）。
    - 客户端：`ctx.inject(['workspaces'], ...)` 后 `installArchivedSideChatReaper` 订阅 `workspaces.list` 的 `getSnapshot()/subscribe()`；归档集合变化时 `reapArchivedSideChats` 找 `dsh-quote-ask.sessions.v1` 中 `entry.mainSessionId ∈ archived` 的条目，逐个 `archiveSuppressClose[id]=true`、`stopSideChatAutoTitle`、`forgetLocalSession`（草稿 + graveyard）、`removeSessionEntry`、`removeQuoteHistoryForSession`（只删该侧聊 key）、删 `dsh.sidebar-right.v1.<side>`，再 `scrubSideChatTabsFromSavedLayouts()` 并 `closeStaleQuoteAskTabs`（300/1200/2600ms 重试 `sidebarRight.closeIn`）。`installCloseHandler` 遇到 `archiveSuppressClose` 的会话直接 return，避免走 `/cleanup`（那条路由会 `unarchiveSession`、动归档集合）。
    - 旧残留自愈：浏览器启动时还调 `POST /dsh-quote-ask/side-status`（只读，宿主只看 `SIDE_ROOT` 的 fork marker 列出仍存在的 side session id）；`pruneDeadSideChatEntries` 把 `sessions.v1` 中 fork 条目里 marker 已不存在的 id 交给 `reapSideChatSessions`（与归档清理相同的客户端清理），marker 仍在的保留。查询失败（宿主未就绪/旧版没有该路由）不改任何状态。路由只把 `SIDE_ROOT` 的 ENOENT 当空列表，其它读取错误回 500；候选列表不截断。
    - 白名单：只看 marker 的 `mainSessionId` 和 `sessions.v1` 的 `mainSessionId`；未归档主对话的侧聊不动，主对话日志/projcache/quote-history 主 key、其他插件 tab 不动；不推断没有 marker 的孤儿 cache。

## 顶部标签栏滚动条

DSH 的右侧栏标签栏由 dockkit 渲染，原生横向滚动条被 `scrollbar-width:none` 藏掉了（标签一多，后面的侧聊就点不到）。
插件按 dockkit 的 DOM 契约找容器，不依赖哈希 class、也不靠标签文字：

- `[data-sidebar-right-session]` 是右侧栏面板根，`[data-dockkit-strip]` 是标签栏，`[data-dockkit-strip-tabs]` 是其中
  `overflow-x:auto` 的横向滚动容器；
- 面板根带 `data-sidebar-right-open` 才算展开（收起时面板滑出屏幕，滚动条跟着隐藏）；
- 优先选真正属于本插件的 strip：某个 `[data-dockkit-tab]` 里渲染了插件自己的标题 seat 标记
  `[data-dsh-quote-ask-tab-title]`（`sidebar.right.pane.tab.title` 的 `span.dsh-quote-ask-tab-title`）；标题文字 1.2.6 起由
  模型生成，不参与识别。找不到才退化为“第一个溢出的 strip / 第一个可见的 strip”。

滚动条是 `position:fixed` 的 9px 细条，压在标签栏顶部 10px 的内边距里（不遮标签、不挡点击），宽度跟随滚动容器：

- 拖动 thumb 用 pointer capture + 缓存的 track/thumb 宽度，`scrollLeft` 与 thumb 位移 1:1 直接跟随指针；
- dockkit 给滚动容器设了 `scroll-behavior:smooth`，拖动与点击/滚轮期间临时切成 `auto`，松手恢复，避免“追不上指针”；
- 点击轨道按比例跳转，`Shift`+滚轮 / `deltaX` 横向滚动；
- 窗口 resize、滚动、DOM 变化（MutationObserver）都会触发重算。

### 可拖的标签分隔线（1.2.10；1.2.11 改为标题宽度上限 + 双击自适应）

同一 strip 里、两个相邻 tab 之间的 gap（dockkit 在每个非首个 tab 前渲染的 10px 竖线槽，无 data 属性）自 1.2.10 起可以左右拖。
识别不靠哈希 class：在 `[data-dockkit-strip-tabs]` 的直接子元素里，**夹在两个 `[data-dockkit-tab]` 之间、自身不是 tab** 的元素就是 gap；
只有「这条 strip 含我们的标题标记」且 tab 数 ≥2 时才给它加 `data-dsh-quote-ask-tab-gap` 标记。CSS 负责 `cursor:col-resize`；
hover/active 只把竖线加粗成中性色（2px×18px，`--dsw-alias-label-secondary`），不用品牌蓝、不铺 hover 底色块（1.2.11 删掉了 1.2.10 的 brand 线与 hover pad）。

- pointerdown 在 gap 上：`stopPropagation` + `preventDefault`，不碰 tab 自己的 pointerdown（DSH 的拖 tab 排序在 tab chip 上启动），
  也不会触发 tab 激活或文本选择；拖动期间 `document.body.style.userSelect='none'`、`cursor:col-resize`，pointer capture 到 gap。
- 拖动 gap：`resolveTabResize(startLeft, startRight, dx, leftMax, rightMax)` —— 左 tab 跟指针（`startLeft + dx`），右 tab 让出/接过同样的 delta
  （`startRight - (left - startLeft)`）。两边下限 80px；**上限是各自 tab 完整显示标题所需的宽度**：`fitTabWidth(text) = max(80, ceil(text) + 20 + 30)`
  （20 = dockkit `.tab` 的左右 padding 0 10px；30 = DSH `.tabTitle` 在 active/hover 时从 `100% - 30px` 就开始渐隐、`.tabClose` 又压住右端 24px，
  所以要留 30px「mask/close 余量」标题才不会被 DSH 自己的渐隐/关闭按钮盖住；border-box 外框），短标题上限也取 80 保证 min≤max；量不到标题时不设上限。
  谁先到限，另一个只吃实际 delta（总和会变，strip 溢出就滚动）。宽度直接写 inline 到 tab：`width/min-width/max-width = Npx`、
  `flex:0 0 auto`、`box-sizing:border-box`，压过 dockkit 的 `flex:0 1 auto; min-width:80px; max-width:170px`，不改 DSH 的样式表。
- 标题文本宽度由 `measureTitleTextWidth` 量：优先 `document.createRange()` 选标题内容取 `getBoundingClientRect().width`（标题被 clip 或 tab 已被拖宽时
  都是文本自己的宽度，不会被 `scrollWidth` 随盒子膨胀带偏）；拿不到 Range 几何时退回标题 span 的 `scrollWidth`。quote-ask tab 量
  `[data-dsh-quote-ask-tab-title]`，同 strip 的其它 tab 退回 `[data-dockkit-tab-title]`。每次 `syncTabResize` 都按当前标题重算上限：
  标题变短、或旧的存储宽度超过新上限时，把宽度夹回新上限并写回 localStorage（量不到就不夹）。
- 1.2.11 **双击 tab 自适应**：strip 上捕获 `dblclick`（不是 gap、不是关闭按钮等嵌套控件）→ 把该 tab 宽度设成 `tabMaxWidth(tab)`、写 localStorage、
  `paintTabWidth` 立即生效并 `scheduleSync()` 让滚动条重算。只拦双击的第二次 `mousedown` 默认（防选字）与 `dblclick` 默认；不注册、不拦 `click`/`pointerdown`，
  DSH 的单击激活与拖排序不变；gap 双击不做任何事。
- 宽度存在 `localStorage` 的 `dsh-quote-ask.tab-widths.v1`（tab id → px，存储格式不变）。每次 `sync()`（resize / 滚动 / MutationObserver /
  entries changed）都调用 `syncTabResize` 重新贴 width 与 gap 标记：切 tab（DSH 会重挂 strip）、开关别的 tab、重渲染后都按
  `data-dockkit-tab` 恢复；拖动中/拖完用 `scheduleSync()` 让顶部滚动条的 rail/thumb 按新的 `scrollWidth` 重算。
- 单 tab 没有 gap，不会多出任何标记；没拖过的 tab 不写 inline style，保持 DSH 默认；只在含我们标题标记的 strip 上生效。

## 主对话宽度变化时的滚动锚定（1.2.13）

DSH 0.3 主对话的滚动容器是 `[data-conversation-content][data-conversation-region="chat"]` 里的
`[data-conversation-scroll]`。右侧栏开合 / 拖宽、左侧栏开合、窗口 resize 都会让这个 scrollport 的 `clientWidth` 变、
正文重新折行；DSH 自己的 `ResizeObserver` 只在 `followingTail` 时 `followTail()`，普通阅读位置不做补偿。插件用
`installMainScrollAnchor` 补上这一层（只写 `scrollTop`，不碰字号、行距、排版）：

- **作用域**：只认主区域的 chat content（`isMainChatContent`：`data-conversation-region="chat"`、不在
  `[data-sidebar-right-session]` 里、不在 `[data-dsh-quote-ask-conversation]`（侧聊根同时带 `.dsh-quote-ask-conversation` class）里；可见的取最大者）。侧聊 tab 与侧栏滚动区不监听。
- **模式**（`scrollAnchorMode`）：`[data-chat-following-tail]` 存在，或距底 `floor - scrollTop ≤ 24`（DSH 的 follow 容差
  `FOLLOW_THRESHOLD`）→ `tail`；否则距底 `< clientHeight`（底部一屏以内）→ `bottom`；否则 `center`。
- **锚点**（`pickCenterAnchor` / `captureScrollAnchorState`）：在 `[data-composer-seat]` 之上的可见正文区（scroller 顶到
  composer 顶）取垂直中点，在 `[data-chat-flow]` 消息列内取水平中点，`document.caretRangeFromPoint`（或
  `caretPositionFromPoint`）拿文字节点 + 字符下标，记该字符 Range 的屏幕 `top`；中点不是文字时退回最近的
  `[data-chat-anchor-key]` 行（`key` + 行 `top`）。锚点身份在整次拖动中不变，之后只 `measureAnchorTop` 重测，不再重选。
- **补偿**（`resolveAnchoredScrollTop`）：`center` → `scrollTop += newTop - oldTop`；`bottom` → `newFloor - 旧 bottomGap`；
  `tail` → `newFloor`；最后 `clampScrollTop` 到 `[0, floor]`。量不到锚点就留自然布局。
- **锁定与释放**：`ResizeObserver` 盯 scroller，只有 `clientWidth` 变了才进入一次宽度变化 episode（纯高度变化、内容增高、
  scroll 事件都不补）。episode 开始从最近快照锁住锚点，每帧用同一锚点算目标；最后一次宽度变化 220ms 后 `settleAnchor`
  再校验一次并释放，之后才重新采中线。`MutationObserver` 与 `scroll` 的 rAF 快照让下一次开合从当前阅读行出发；
  window `pointerdown`（capture，scroller 外）在侧栏按钮 / 拖柄按下前同步采一次快照；滚轮 / 触摸 / 正文内按下 / 正文内滚动键
  会 `cancelLock` 并重采（不把读者拉回旧锚点）；`expectedTop` 用来区分自己的写入与别的滚动来源。
- **与 DSH 自身行为的关系**：`tail` 模式落到同一 `newFloor`（与 DSH 的 `followTail` 一致）；普通 `center` / `bottom`
  只在 DSH 的 resize 路径不写 `scrollTop` 时生效；history prepend 与 turn jump 的 `preserve` 仍由 DSH 的回调执行，本插件
  不接管这些路径（同帧两边都写时，以实际 `scrollTop` 为基准继续对齐）；`loadingOlder`、流式增长、turn 导航产生的滚动
  只会刷新快照，不会触发补偿。
- **测试**：`scrollAnchor` 测试钩子暴露纯函数 `mode` / `clamp` / `next` 以及 `sync` / `settle` / `state`；`test/verify.mjs`
  用假 `ResizeObserver` + 可改 `layout` 的假 DOM 模拟 600→520→480 的连续拖宽（同一锚点对象、`caretRangeFromPoint`
  只调 1 次、settle 后才重选）、底部 100px、`following-tail`、24px 回退、侧栏内容排除和纯高度变化不写 `scrollTop`。

## 宽度动画期间的同帧二次重排（1.2.14）

1.2.13 的最终锚定是对的，但 300ms 的 `grid-template-columns` 过渡期间文字会上下跳。原因是 DSH 的宽度变量
（`--dsh-conversation-column-width`，`ConversationWidthControls.tsx:191-201` 的 `ResizeObserver` 回调里发布）
与插件的 observer 在**同一帧**的投递顺序：插件的 observer 在插件 `apply()` 时就创建了（早于会话挂载），回调先跑；
它先按当前（还没换新变量的）排版补一次，接着 DSH 的回调才写宽度变量，正文按新列宽**再重排一次**，然后才绘制——
这一帧画出来仍是旧锚点（无头 Chromium 复现：中线偏移 24–72px，随折叠/展开方向变），下一帧的第一次 `compensate()`
才把它拉回锁定位置，于是就跳。DSH 的变量更新来自它自己的 RO 回调，不是新的 `clientWidth` 变化，1.2.13 的
`handleResize` 在 `nextWidth === width` 时直接 return，所以没有接住这第二次重排。

修法（仍然只写 `scrollTop`，不改字号 / 行距 / 排版，不加 `overflow-anchor` 之类会与 DSH 抢着写的 style）：

- 同一个 `ResizeObserver` 还观察 `[data-chat-flow]` 消息列（`syncScroller` 在 scroller 重挂时先 `unobserve` 旧 scroller
  与旧列，再 observe 新 scroller 与新列；通过 `flowColumnWidth` 记录 `getBoundingClientRect().width`，是文字实际折行的盒子宽度）。
- `handleResize`：`clientWidth` 没变、`locked !== null` 时，只有消息列宽度变了（`reflowed`，即 DSH 宽度变量造成的
  同帧二次重排）才再调一次 `compensate()`——**同一个**锁定锚点、**同一个** `locked.anchorTop`，不重新
  `caretRangeFromPoint`、不换锚点；这次补偿落在同一帧的第二次 RO 投递里，在绘制之前。
- 列宽没变（纯高度变化、流式增长、composer 变高）时直接返回，维持 1.2.13「高度变化不补」；`clientWidth` 变了
  仍是原来的进 episode / 锁锚点 / 220ms settle 路径。最终 center / bottom / tail 目标、24px / 一屏阈值、
  一次 episode 一个锚点、只写 `scrollTop` 都不变（无头复现里 1.2.13 与 1.2.14 的最终 `scrollTop` 逐项一致；
  settle 时锚点已在锁定位置，`compensate()` 不会再写）。
- 测试：`test/verify.mjs` 新增两块假 DOM 模拟同一帧的两次 RO 投递：先宽度变化（列宽未变、不重排）→ 再列宽
  400→340、anchorTop +120 的第二次 RO——断言第一趟不写、第二趟立即把 `scrollTop` 800→920（下一帧 920→1050），
  settle 不动并释放、之后才重选中线；bottom 模式下同帧二次重排保持 100px 离底距离，锁定期内只改 `clientHeight`
  的纯高度变化不写 `scrollTop` 且保留锁；并断言 scroller 与 `[data-chat-flow]` 都被同一个 observer 观察。

## 主对话引用的投递（1.2.1 修复）

主对话的引用**不能**在 `turn/start` 里注入：`session/event` 是 append 之后的
fire-and-forget 通知，等到前端观察到 `running` 再 POST 回来，队列早已被清空——
1.2.0 就是这样把每一条主对话引用静默丢掉的（chip 正常、路由 200、模型看不到）。

现在这条链路只有一个消费者：

1. 客户端 `attach-main-quote` 把引用写进 `$DSH_HOME/quote-ask/main-quotes/<sessionId>.json` 的 `pending`；
2. 下一轮的第一个 step，宿主 `agent/pre-step` 命中：把 `buildQuoteInjectionText(pending)`
   作为一条 `source.kind = 'dsh-quote-ask'` 的 user 消息追加到本次请求的 `messages`；
3. 追加成功之后才把 `pending` 搬进 `active`；`turn/end`（或 agent 空闲兜底）清 `active`。
   `agent/status` 的空闲兜底在 1.2.7 同时接受 DSH 0.3 的字符串 `'idle'` 和旧 boolean
   `false`；`'running'` 等其他值直接返回（不再因 `status !== false` 恒真而永不触发）。

`agent/pre-step` 是 DSH 自己给 `time-context` / `agent-instructions` 注入每轮上下文的
钩子，`decision.messages` 就是这次 provider 请求要发的消息，所以引用必然与本轮问题
在同一次请求里到达模型。注入消息是 `source.kind = 'dsh-quote-ask'` 的 `user/message` 事件，
会进入会话日志，客户端按 opaque 上下文注入行渲染（不是引用块，也不显示成用户提问），
因此它在后续轮次里仍是历史的一部分。`reject` 或 `signal.aborted`
的 step 不消费队列。附带的状态路由 `start-main-quotes` 已删除：它只读、无调用方，留着就是被替代路径的残骸；状态改为由 `main-quotes-list` 与状态文件读取。

还有一个守卫：**只有携带真人提问（`source.kind === 'user'`）的 step 才能消费 pending**。
否则「附加了引用、还没发问」的间隙里若有后台唤醒（定时任务、子代理回执、goal 续轮）开了一轮，
引用会被那一轮吃掉，用户真正的问题反而没有引用。被唤醒轮跳过后，引用留到下一次真人提问。

- 1.2.7：`pending` 持久留盘。启动与退出不再删除 `main-quotes/`，改为 `normalizeMainQuoteStore()`
  逐文件归一化：只保留 `pending`（normalized），`active` 置空、`turnActive` 置 false，`pending`
  为空则删文件。上一轮已消费的 `active` 不会在重启后重新投递；下一次真人提问的 `pre-step`
  仍照常消费 `pending`。
- 1.2.7：注入文本瘦身——`buildQuoteInjectionText` 只给引用原文 + 一行来源 + 前后各 ≤80 字
  的节选（before 取尾部、after 取开头，截断加 `…`），不再给 `anchor.messageText`、字符
  偏移、`nodeKey`/`flowKey` 或完整前后文。主对话引用与侧聊引用共用它，两边同时生效；
  anchor 的存储不变。

## 本轮引用优先与「本轮新增」计数（1.2.12）

`buildQuoteInjectionText(quotes, round)` 仍是主对话与侧聊共用的引用正文格式（原文 + 可选来源 + 前后各 ≤80 字，1.2.7 的瘦身不变）。传了 `round` 时，同一条上下文消息改为「本轮新增引用」：开头写明
「本轮新增引用是本轮回答的主要依据；此前所有引用块、对话与回答都只是普通上下文（冲突时以本轮引用为准）。」和「本轮新增引用共 N 条」，末尾注明这条约束「只对第 X 轮有效」
（X = `payload.turn`；缺失时写「紧邻的这一次提问」），之后的轮次里这些引用与其它历史内容一样只是普通上下文。不带 `round` 的调用（侧聊 bind/append 的即时注入）仍是普通引用块，
所以历史里的旧引用块不会再被当成「本轮」。

- **主对话**：本轮新增 = `main-quotes` 状态里的 `pending`（和 1.2.1 一样）。`agent/pre-step` 只在 step 1 且带真人提问、`pending` 非空时把 `buildQuoteInjectionText(pending, { turn })` 追加到本次请求；
  无 `pending` 的轮次不追加任何消息，旧消息已按各自的 `payload.turn` 限定，因此不会被误当成新一轮的主要依据。一轮里多次「添加至对话」的引用都进同一个 `pending`，消息里的 N 是它们总数；删掉 pending 里的引用即不再计入。
- **侧聊**：marker 新增 `roundConsumed`（引用身份 sha256 数组；身份取 `text + anchor.nodeKey/charStart/charEnd`，与 `sameQuoteItem` 相同），记录上一次真人提问时已被用掉的引用。
  `sideChatRoundNewQuotes(marker)` = 当前 `marker.quotes` 减去 `roundConsumed`。`prepare` 写 `roundConsumed: []`，所以初始引用与首次提问前追加的引用都算第一轮的「本轮新增」；
  每轮第一次含真人提问的 `agent/pre-step`（step 1）把 fresh 引用作为本轮指令追加到请求里，然后把 `roundConsumed` 设为当前全部引用（用掉）；此后新追加的才进入下一轮。
- **侧聊无新增的一轮**：`agent/pre-step` 追加一条「本轮没有新增引用：此前所有引用块、对话与回答都只是普通上下文，不要把旧引用当作本轮回答的主要依据…」的说明（也只对 `payload.turn` 这一轮有效）；
  不列出旧引用、不报 N。这样多轮没有新引用时，旧引用不会因为历史里的「本轮」字样继续被当作主要依据。
- **删除 / 多次添加 / 计数**：`remove-quote` 从 `marker.quotes` 删除并把 `roundConsumed` 收缩到仍在列表里的身份；本轮新增里删掉的引用自然不再计入，删掉后重新添加算新加入。
  `append-quote` / `remove-quote` 的响应保留 `quoteCount`（总数），新增 `roundAddedCount`（当前 `sideChatRoundNewQuotes` 的条数）。同一轮多次添加累计；提问（pre-step 消费）后计数归零，下一轮新加从 1 起。
- **旧 marker**（1.2.12 前写入、没有 `roundConsumed`）：把已有 `quotes` 全部视为已消费的历史引用，只有升级后新加的才算本轮新增——避免把旧引用误报成本轮依据；若升级后没有再新加引用，这些旧侧聊的下一轮会收到无新增说明。
- **客户端**：侧聊追加成功 toast 改为「已添加到侧聊引用（共N条）」，N 取 `roundAddedCount`（不是总 `quoteCount`；旧 host 无此字段时才回退总数）。
  右键菜单的「添加到当前侧聊引用」「添加到侧边聊天引用」去掉了原来的 `（N）`（旧 N 是总数，会误导）；引用 chip「已选文本片段 · N」和面板「已选文本片段（N）」仍是当前有效引用清单的总数。
  主对话 chip 仍来自 `active + pending`（本轮），语义不变。

## 路由鉴权（1.2.2 修复）

1.2.1 及以前，每条宿主路由的 handler 开头都跑一个自带守卫：向 `connection.requestRejection`
问「这个请求要不要拒」，拿不到判定就回 `503`（fail closed）。DSH 0.3 重做了接入层，
`requestRejection` 已不存在——守卫于是对**每个**请求都回 503，主对话「添加至对话」和
「在侧边聊天中提问」全部失效（右键菜单还在，点下去只有 503）。

0.3 起鉴权归框架：`ctx.webServer.register` 注册的路由不带 `auth` 时默认 `required`，
要求一个活的 Peer，判定通过才调用 handler；`connection` 通过同步的 `webserver/authorize`
提供来源与凭据判定。所以插件不再自带第二道门——少的那道门由框架替它把着，安全强度不变。

## 开始界面的「侧聊」入口（1.2.5）

右侧栏开始界面是 DSH 的 guide tab。`sidebarRightTabs.register` 的 `guide` 条目（`id: 'side-chat'`,
`order: 40`，标题「侧聊」，描述「在当前对话旁开一个侧边聊天」）加上 `sidebar.right.tab.guide.entry`
（key = `dsh-quote-ask`）的自定义卡片 `makeGuideEntry` 就是本插件的入口：点击 →
`openSideChatFromGuide`（按主对话 id 记 in-flight 标记，重复点击忽略）→ 同一个
`openSideChat(scope, '', null, mainSessionId)` → `tab.actions.openResource(address, { replaceTab: true })`
把新侧聊 tab 放进 guide 原位（guide 随之关闭，不会多出空 tab）；失败时 guide 保留、卡片内
`role="alert"` 显示「侧聊创建失败：…」并释放标记。创建只在点击回调里发生（没有 effect），切 tab /
reload 不会新建。DSH 的 `defaultSeed` 只在**全部** guide 条目恰为一条时才直接打开那一页；内置
files/terminal/browser 三条 + 本插件这条（order 40）共四条，默认页仍是 guide。

## 涉及到的 DSH 扩展点

- `sidebarRightTabs.register`：右侧栏 tab 类型（1.2.5 起带 `guide` 条目：`id: 'side-chat'`、`order: 40`）
- `sidebar.right.pane.tab` slot：tab body
- `sidebar.right.tab.guide.entry` slot：开始界面自定义卡片（key `dsh-quote-ask`，点击才创建侧聊）
- `conversation.content` factory：对话渲染
- `conversation.input.left` slot：输入框工具栏里的引用 chip
- `shell.overlay` slot：右键菜单与引用面板浮层
- `plugins.detail.section`：插件详情页里的「引用文本」开关
- `resources.register({ protocol: 'quoteask' })`：把 fork 子 session 包装成 tab 可打开的资源
- `sessions.fork({ origin: 'side' })` / `sessions.using` / `sessions.retain`：fork 子会话（`origin: 'side'` 让 DSH 左侧列表隐藏它）与关闭时取消
- `sessions.retain(..., { facets: { conversation: true } })`：side chat 的 retain 带 `facets: { conversation: true }`（DSH 0.2.2-rc.3 起必须，否则不进行 Conversation 组装、侧聊 tab 白屏）
- `sessions.retain` + 快照 `running` / `subscribe`（浏览器侧）：等首轮回答结束再要标题（1.2.6）
- `ctx.llm.prepareCall` / `call.stream`（宿主侧）：首轮结束后的侧聊标题模型调用（1.2.6；route 取这条侧聊自己的 `requestHeader()`，`purpose: 'session-title'`）
- `permissionPresets.set(session, 'read-only')` / `sandboxPolicy.overrideOf(session)` / `approval.overrideOf(session)`（宿主侧，1.2.9）：侧聊只读锁定与验证；`set` 写 `permission/preset=read-only` + `sandbox/mode=read-only`，随后直接 append `approval/policy=never`（DSH 的 `ApprovalService.decide()` 对 `never` 在 waterfall 分发前返回 `'rejected'`，`sandbox_permissions` 升级因此无法弹审批）
- `agent/created`（宿主侧，1.2.9）：懒加载恢复的旧侧聊 agent 出现时锁为只读
- `session/event`（宿主侧，1.2.9）：`permission/preset` / `sandbox/mode` / `approval/policy` → 微任务里重新锁定（DSH 禁止在事件发布期间重入 append）
- `agent.inject`（宿主侧）：侧聊只读边界与侧聊引用注入
- `agent/pre-step`（宿主侧）：主对话引用的投递（追加到本次请求的 `messages`）；侧聊只读 fail-closed 门（锁不上就 `reject` 这一步，1.2.9）；1.2.12 起还负责本轮引用优先指令（主对话 pending / 侧聊 `roundConsumed` 之后的新增）与侧聊「本轮无新增」说明
- `conversation.input.permission`（客户端 CSS，1.2.9）：在 `.dsh-quote-ask-conversation` 内按权限按钮的本地化 aria-label 前缀隐藏（主对话的按钮保留）
- `ctx.webServer.register`：宿主路由（不带 `auth` 时默认 `required`，由 DSH 的接入层判定身份）

## 为什么没有构建步骤

`lib/index.js` 是 ESM 宿主模块；`lib/client/index.js` 使用 DSH 的 `window.__ModuleLoader__.load({...})` 手写模块格式。两者都不需要 bundler，目录即产物——这是为了降低用户安装门槛，也让代码可以直接审计。

## 测试

`test/verify.mjs` 不依赖运行中的 DSH：它把 `DSH_HOME` 指向临时目录，mock 掉宿主 ctx（含 `permissionPresets` / `sandboxPolicy` / `approval` 三个权限服务及可重入检查）、HTTP request/response、DSH client module loader 和 DOM，然后真实 import 两个半区并跑完整契约。1.2.9 的用例覆盖：bind 后子会话日志与状态为只读 + never、主对话 `/permission` 不受影响、`/permission` 与裸 `sandbox/mode` 事件被微任务拉回、旧侧聊启动/懒恢复锁定、锁不上时 `agent/pre-step` reject、只读提示文案、权限按钮隐藏选择器。1.2.10 的用例覆盖：分隔线发现（只看 `data-dsh-quote-ask-tab-title` 标记、不看标题文字）、拖动时双向宽度、inline width 压过 dockkit 限制、标题省略号、宽度按 tab 持久化与重挂恢复、拖动后顶部滚动条 rail/thumb 重算、单 tab 无标记无宽度、tab 自己的 pointerdown 不被拦截。1.2.11 的用例覆盖：标题自然宽度上限（`fit` / `maxWidth`、Range 优先、scrollWidth 回退、无法测量时不设上限）、拖动按各自 max 夹、标题变短后 sync 回夹并持久化、双击 fit（含 80 下限、close 按钮与 gap 不触发、第二次 mousedown 防选字、不拦 click/pointerdown）、hover 只加粗中性竖线（无 brand 蓝、无 hover 底色块）、strip 切换时监听器清理与恢复。1.2.13 的用例覆盖：锚定模式阈值（24px / 一屏 / following-tail）、`clampScrollTop` 与 `resolveAnchoredScrollTop` 的 delta/clamp、假 `ResizeObserver` + 可改 `layout` 的假 DOM 连续拖宽（同一锚点对象、不重复探测中线、settle 校验）、底部 100px 保持离底距离、`following-tail` 与 24px 回退、侧栏内对话被排除、纯高度变化不写 `scrollTop`。1.2.14 的用例覆盖：同一帧的二次 `ResizeObserver` 投递（列宽变化 → 用同一锚点再次补偿，`scrollTop` 800→920→1050）、settle 后才重选中线、bottom 模式的同帧二次重排与离底距离、锁定期内的纯高度变化不写 `scrollTop`、`[data-chat-flow]` 列被观察、scroller 重挂（换会话）后旧 scroller 与旧列被 `unobserve` 且新列被观察。适合在 CI 和提交前跑：

```bash
node test/verify.mjs
```

`scripts/check.mjs` 是更轻的提交前检查：manifest、必需文件、两个半区的语法，再跑一遍契约测试。
