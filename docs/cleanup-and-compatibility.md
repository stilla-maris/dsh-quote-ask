# 清理与兼容性说明

> 面向使用者和二次开发者：关闭侧聊到底删了什么、为什么没走 archive、会和哪些插件产生交集。
> 本文件描述 **1.2.9（fork 侧聊 + 只读锁定）** 以来（含 Unreleased 归档级联清理）的实际行为；删除路径都以 `lib/index.js` 为准。

## 一、关闭侧聊时删除什么

侧聊的删除由「浏览器半区关闭处理 + 宿主半区校验后删除」组成。宿主只接受本插件生成的 uuid，
并校验 marker、journal 凭证或 fork 子会话的归属；**不会按通配符删除其他会话，也绝不会删主对话
和主工作区**。

### 立即删除

| 产物 | 位置 |
|---|---|
| 侧聊输出目录（1.2.9 起侧聊只读、不再写入；该目录仍由 prepare 创建并随关闭删除，也兼容旧版遗留文件） | `<主对话 cwd>/side_chat/<sideChatId>/` |
| 插件私有目录（marker、journal 凭证） | `$DSH_HOME/quote-ask/<sideChatId>/` |
| fork 子会话日志 | `$DSH_HOME/sessions/--<主工作区 projectKey>--/<sessionId>/`；bucket 为空时一并 rmdir |
| projection cache | `$DSH_HOME/storages/session_projcache/sessions/<sessionId>.json` |
| spill 目录 | `%TEMP%/dsh-spill-*/session-<sha256(sessionId)[0:12]>/` |
| 浏览器会话映射 | `localStorage` 键 `dsh-quote-ask.sessions.v1` 中的该会话（为空时删除整个 key） |
| 浏览器重试队列 | `dsh-quote-ask.pending.v1` 中的该会话（为空时删除整个 key） |
| 已关闭会话 tombstone | `dsh-quote-ask.closed-sessions.v1` 中的该会话 |
| 浏览器草稿/视图缓存 | `dsh.conversation.<sideSessionId>` 及其子 key（关闭后 1.5s / 6s 再补删一次，处理 DSH 在 tab unmount 时的晚写） |
| 删除重试记录 | `dsh-quote-ask.graveyard.v1` 中的该 id；无重试项时删除整个 key |

### 延迟清理

宿主的 `cleanupSideChat` 使用两阶段 journal：关闭时先删产物、保留一条**只含 id/path/时间戳的清理凭证**，
防止会话还活着时又晚写一次 projcache。正常关闭后：

- 第 5 秒：再删一次晚写的 projcache/spill；
- 第 20 秒：再删一次并移除 journal 凭证；
- 如果 DSH 在 20 秒内被强杀，下次启动的 sweep 会完成同样的收尾。
- 归档主对话触发的级联清理沿用完全相同的节奏（见本节末尾「归档主对话」）。

正常关闭并保持 DSH 运行 20 秒后，`quote-ask` 根目录只剩状态文件 `journal.json`，`pending` 为空对象
（`main-quotes/` 可能因当前主对话的待发送附件而存在，那属于主对话功能，不属于侧聊）。
**侧聊的聊天内容、日志、缓存、草稿、映射、凭证都不再存在。**

### 归档主对话（Unreleased：归档即焚）

- 在左侧归档一个主对话（单个，或 workspace 的「归档全部」）时，宿主监听 DSH 的 `workspace/session-archived`（在 `workspaceRegistry` 的写队列里派发，监听器只登记后台任务并立即返回）。凡是 marker 的 `mainSessionId` 等于被归档主对话 id 的 fork 侧聊，都走与关闭相同的 `cleanupSideChat` 安全路径；**侧聊自己被归档（archive all 也会把它列进归档集合）不匹配这个条件**，不会把侧聊当主对话删。
- 清理前先取消仍在跑的侧聊 turn：`agents.get(sideSessionId).cancel({ kind: 'user' })`（与 DSH 自己的 archive-stop 同一 API，不 `keepInbox`，排队输入一并丢弃），再 `whenIdle()` 等它 settle（最多 4 秒）；随后立即清理一次（journal 进入 `verify`），沿用 5 秒再删、20 秒再删并移除 journal 凭证的节奏。
- 启动对账：`ctx.inject(['workspaceRegistry'])` 就绪后，用 `archivedSessionIds` 再扫一遍 marker。`fork:true` 且 `status:'open'` 的旧侧聊即使被普通 sweep 跳过，只要 `mainSessionId ∈ archivedSessionIds` 也会被清理；这覆盖升级前、离线期间和崩溃留下的历史归档。重复归档、重复对账都是幂等的；缺日志/缺 cache（只剩 marker）也能凭 marker 的 `ownershipVerified` 证明走完清理。
- 浏览器半区：订阅工作区客户端模型（`workspaces.list` 的 `getSnapshot()/subscribe()`；归档集合来自 DSH 的权威 `archivedSessionIds`）。对 `dsh-quote-ask.sessions.v1` 中 `mainSessionId ∈ archivedSessionIds` 的侧聊清掉：sessions.v1 entry、`dsh-quote-ask.quote-history.v1` 的该侧聊 session key（主对话自己的 key 保留）、`dsh.conversation.<side>` 草稿、`dsh.sidebar-right.v1.<side>`、已保存布局里指向它的 quoteask 标签（别的插件标签保留），并 `sidebarRight.closeIn` 关掉还开着的该侧聊标签（关标签处理器被抑制，不走会 `unarchiveSession` 的 `/cleanup` 路由）。主已归档的旧残留（Host 已删 marker 但浏览器仍留着 fork entry）在启动/连上工作区 baseline 时由归档对账清掉；主未归档但 marker 已失的旧残留由下一条 side-status 自愈清掉。
- 旧残留自愈：浏览器启动时还用只读宿主路由 `POST /dsh-quote-ask/side-status` 核对 `sessions.v1` 里的 fork entry——marker 已不存在的条目（旧清理漏掉的、主未归档的也算）走同一套客户端清理丢掉；marker 仍在的条目保留，查询失败则什么都不动。
- **不可逆**：归档可在 DSH 里取消归档（主对话日志/主工作区不动，主对话能回来），但已删的侧聊不会回来。
- 明确不做：不按标题/首句推测归属，不删没有 marker 的孤儿 projection cache（包括只有推断父关系的旧孤儿）；只按 marker 的 `mainSessionId` 硬关联。

### 明确不删除

- 主对话的会话日志、projection cache、草稿、右侧栏主对话 tab；
- 未归档主对话的所有侧聊（含正在使用的那个）；归档主对话时主对话自己的 `quote-history` key 也保留；
- 其他会话、其他插件的数据；
- 你自己的主工作区文件——只删 `side_chat/<sideChatId>/` 这一个目录；
- `$DSH_HOME/quote-ask/journal.json` 本身（插件状态文件；正常关闭后为空）。

### 极端情况

- DSH 崩溃或被强杀在关闭过程中：journal 凭证或客户端 pending 重试项会保留到下次启动/刷新，
  由 sweep 或客户端完成清理；期间不会有聊天内容残留。
- 清理无法证明会话归属（例如缓存和日志都已被外部删除）：宿主会保留 journal 并重试，而不是冒险
  删除；这是防止误删主对话/其他会话的安全边界。
- 1.2.9 起侧聊被宿主锁定为「仅可查看」：子 session 沙箱 `read-only` + 审批策略 `never`，
  `sandbox_permissions` 升级被 DSH 的 `ApprovalService` 直接 `rejected`，`/permission` 的改动
  也会被拉回只读。侧聊不再产生文件输出；旧版本留在 `side_chat/<sideChatId>/` 的文件仍随关闭
  清理。若在 `side_chat/<sideChatId>/` 之外还有旧版遗留文件，插件只能删除自己证明归属的产物，
  不会去猜哪些外部文件是侧聊写的——删除始终是保守的。

### DSH 退出 / 重启

fork 侧聊**跨重启保留**：

- `open` 状态的 fork 侧聊在完全退出/重启 DSH 后仍会恢复：右侧栏 tab、标题、引用、marker 一起回来；
  Host 销毁阶段不会删它们，启动 sweep 也会跳过 `open` 的 fork 侧聊。1.2.9 起，旧 open 侧聊在
  启动时（session 已存活）或 `agent/created` 懒恢复时被重新锁为只读 + never；这一步只 append
  权限事件，不改 marker / 历史消息。
- 只有当你关掉标签页、或把主对话归档时，才会清理该侧聊（见上表「归档主对话」）。
- 启动 sweep 负责的是另一类残留：`prepared`（fork 了但没绑定成功）、`closing`、没有 marker 的
  旧目录、以及 v1.1 的空白会话侧聊（旧实现不再维护，首次启动即清理）。
- `Ctrl+R` 页面刷新不影响侧聊：Host 进程和子会话仍然存活。
- 「添加至对话」的主对话附件保存在 `$DSH_HOME/quote-ask/main-quotes/<mainSessionId>.json`，
  在下一轮开始时作为隐藏上下文 user 消息注入（不是 system prompt）；一轮回答结束后 Host 清空
  该轮的 `active`。**`pending`（已附加、尚未发问）跨重启保留**：1.2.7 起启动和退出都不再删除
  `main-quotes/`，而是做「重启归一化」——逐文件只保留归一化后的 `pending`，`active` 置空、
  `turnActive` 置 false，`pending` 为空则删文件。已消费的 `active` 不会重新投递；重启后下一次
  真人提问的 `agent/pre-step` 仍照常消费 `pending`。页面刷新同样保留。
- 主对话、其他插件的数据不受影响。

## 二、如何让侧聊不出现在左侧列表（为什么不用 archive）

DSH 的 `archived-session-gate` 会对归档会话的每一个 `agent/pre-step` 返回 reject。实测表现是：

```
turn/start → turn/end { reason: { kind: "blocked" } }
```

模型永远不会被调用，侧聊无法回答。因此本插件**不归档侧聊**。1.2.5 起 fork 带 DSH 0.3 的
`origin: 'side'`：workspace tree（含搜索）直接过滤 `origin === 'side'` 的会话，主视图的当前
会话行回溯到父对话，不需要 DOM 隐藏。它只影响列表可见性，session 文件、`side_chat/` 目录、
marker、右侧栏 tab 都还在；关闭标签页仍走原有 cleanup。

旧侧聊没有 `origin`，不会被自动隐藏（DSH 没有公开接口改 header）。浏览器端按 session id 的
`[data-row-key="session:<id>"] { display: none !important; }` 规则只剩兜底：关闭时客户端把该
会话记入 `dsh-quote-ask.closed-sessions.v1`，在清理完成前继续隐藏（也覆盖没有 origin 的老侧聊）。

## 三、和别的插件会不会冲突

### 占用的扩展点（均带命名空间）

| 类型 | 标识 |
|---|---|
| Host HTTP 路由 | `/dsh-quote-ask/*` |
| 右侧栏 tab | `id=dsh-quote-ask`，`kind=quoteask` |
| 开始界面入口 | `sidebarRightTabs.register` 的 `guide` 条目（`id=side-chat`, `order=40`）+ `sidebar.right.tab.guide.entry` 自定义卡片（key `dsh-quote-ask`） |
| 资源协议 | `quoteask`（`dsh-resource://quoteask/session/<id>`） |
| 子 slot | `dsh-quote-ask.conversation` |
| 输入框工具位 | `conversation.input.left` 里的一个 chip（`dsh-quote-ask-quotes`） |
| 浮层 | `dsh-quote-ask.selection-menu`、引用面板、顶部标签栏滚动条 |
| 模型上下文 | `agent.inject` 的隐藏上下文 user 消息（`source.kind = 'dsh-quote-ask'`），不用 system prompt |
| localStorage | `dsh-quote-ask.*` |
| CSS | `.dsh-quote-ask-*` + 仅限 `.dsh-quote-ask-conversation` 的 `[data-chat-flow-kind="context"]` / `[data-chat-flow-kind="inherited-history"]` 整行隐藏 + 权限按钮（`conversation.input.permission`，按本地化 `aria-label` 前缀）隐藏 + 仅针对自己 session id 的行隐藏规则 |

### 现实中的交集

- **多个往输入框加控件的插件**：`conversation.input.left` 是列表 slot，各自注册，不互相覆盖。
- **另一个也接管「聊天区选中文本右键菜单」的插件**：可能出现两个菜单叠加；本插件只 `preventDefault`，
  不阻塞其他监听者。若遇到，二选一或给本插件提交 issue 增加开关。
- **另一个插件「归档全部会话」**：会把侧聊也归档，触发 DSH 的 archive gate；从 Unreleased 起，
  归档主对话（含归档全部）还会触发本插件的级联清理：主对话的 fork 侧聊会被不可逆地删除，
  主对话本身与日志保持归档（可取消归档）。
- **DSH 大版本升级**：`package.json` 的 `engines.dsh` 是 `>=0.3.0-rc.1 <0.5.0-0`。0.2.x 不再支持
  （1.2.2 起路由鉴权交给框架，需要 0.3+）；0.4.x 已声明在范围内但未逐版验证；0.5 及以上（含
  预览版）会让插件拒绝加载（功能消失但不会拖垮 DSH），需要重新适配。1.2.9 的只读锁使用 DSH
  0.3 的 `permissionPresets.set` / `sandboxPolicy.overrideOf` / `approval.overrideOf` 与
  `approval/policy`、`permission/preset`、`sandbox/mode` 事件（在 0.3.0-rc.3 上核对）；这些
  服务或事件改名时锁会失败：新侧聊 bind 直接失败（fail closed），恢复的旧侧聊由
  `agent/pre-step` 拒绝该步。客户端隐藏权限按钮依赖权限按钮的 `aria-label` 文案前缀，文案
  改动只会让按钮重新露出，不会放宽宿主只读锁。
- **权限投影显示**：锁定后的侧聊由 `read-only` + `never` 组成，不是任何预设组合，
  `permissionPresets.current()` 返回 `custom`；侧聊内权限选择器已隐藏，不影响主对话。
- **另一个也改权限的插件**：若它直接向侧聊 session 写权限事件，1.2.9 的监听会在微任务里把它
  拉回只读 + never；主对话不受影响。

## 四、安全边界

- 删除函数按 uuid 白名单 + 路径包含关系 + marker/journal/会话归属证明执行。
- 主对话与主工作区不会被写入或删除；侧聊只删自己的 `side_chat/<sideChatId>/` 与它证明归属的
  session 产物，绝不触碰主对话的会话文件。
- 侧聊只读是宿主强制的：绑定即写 `permission/preset=read-only`、`sandbox/mode=read-only`、
  `approval/policy=never`；`sandbox_permissions` 升级在 `ApprovalService.request` 里对 `never`
  直接返回 `rejected`（不弹审批）；`/permission` 对侧聊的改动会被 `session/event` 监听拉回；
  旧侧聊在启动或恢复时同样锁定；锁不上时新侧聊 bind 失败、旧侧聊的 `agent/pre-step` 被 reject。
  主对话的权限设置始终不受影响。
- 1.2.9 之前打开的旧侧聊，历史里旧的「写入目录」提示文本仍在（日志只追加、不改历史）；
  实际权限由只读系统策略与上述锁定覆盖，新侧聊收到的是新的只读提示。
- 插件的注入内容是隐藏上下文 user 消息，不改 system prompt、不改缓存前缀。
- 除侧聊标题那一次模型调用（首轮回答结束后经该侧聊的 provider/model 发出）外，插件不发起网络请求；其余模型请求由 DSH 自身发出。
- 所有宿主代码在 `lib/index.js`，浏览器代码在 `lib/client/index.js`，可审计。
