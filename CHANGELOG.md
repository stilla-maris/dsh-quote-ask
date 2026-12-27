# Changelog

All notable changes to this project are documented here. The project follows
[Semantic Versioning](https://semver.org/) while DSH itself is pre-1.0.

## [1.1.1] - 2026-12-28

### Added

- **归档主对话会把它的侧聊一起删干净（新版自动清理）。** 把主对话归档（单个，或「归档全部」）时，宿主监听 DSH 的 `workspace/session-archived`（在 `workspaceRegistry` 的写队列里派发；监听器只排后台任务并立即返回）：只匹配 `fork:true` 且 marker 的 `mainSessionId` 等于被归档 id 的侧聊（侧聊自己的 session 被归档不算，archive all 会对每个主各触发一次）。清理前先用 `agents.get(sideId).cancel({ kind: 'user' })` 取消仍在跑的侧聊 turn（与 DSH 自己的 archive-stop 同一 API，不保留 inbox），`whenIdle()` 最多等 4 秒，再走现有 `cleanupSideChat` 安全路径并沿用 `scheduleCloseFinalize` 的 5s/20s 重删与 journal finalize。启动时用 `workspaceRegistry.archivedSessionIds` 对账历史/离线归档：普通 sweep 跳过的 `fork:true && status:'open'` 旧侧聊只要主已归档也会被清（含 archive all 多主、只剩 marker 缺日志/缓存的旧残留），幂等；`sweepSideChats` 继续消费崩溃遗留的 journal verify。浏览器端通过 `ctx.inject(['workspaces'])` 订阅 `workspaces.list` 的归档集合（`getSnapshot()/subscribe()`）：对 `sessions.v1` 中 `mainSessionId ∈ archivedSessionIds` 的侧聊删 `sessions.v1` 条目、`quote-history` 的该侧聊 session key（主对话 key 保留）、`dsh.conversation.<side>` 草稿、`dsh.sidebar-right.v1.<side>` 与已保存布局里指向它的 quoteask tab（其它插件 tab 不动），并 `closeIn` 关掉 live 标签（关标签处理器被抑制，避免走会 `unarchiveSession` 的 `/cleanup` 路由）。旧残留（Host 已删 marker、浏览器仍留 fork entry）在启动连上归档 baseline 时自愈；浏览器启动时还会向只读宿主查询 `POST /dsh-quote-ask/side-status`，把 `sessions.v1` 中 marker 已不存在的 fork entry（旧清理漏掉的，主未归档也一样）用同一套客户端清理丢掉，marker 仍在的条目保留（`side-status` 只把 `SIDE_ROOT` 不存在当空，其它读取错误回 500，候选列表不截断）；未归档主对话的侧聊、主对话日志/projcache、没有 marker 的孤儿 projection cache（含只有推断父关系的）均不动，不按标题/首句推断。**归档对侧聊不可逆：取消归档只恢复主对话，侧聊不会回来。**
- Change size: **net +723 lines** across 12 commits (each ≤120 net): +85, +39, +45, +100, +25, +99, +37, +89, +48, +46, +89, +21. (Measured with `git diff --numstat` against `13f5648`; docs + changelog in the last commit.)

### Fixed

- **Switching between side-chat tabs no longer rebuilds the whole side-chat conversation.** The `quoteask` tab type now passes DSH's `keepMounted: true` in its `sidebarRightTabs.register` definition. DSH's dockkit keeps a visited side-chat body mounted while its tab is inactive and only hides it (`hidden` + `inert`) instead of unmounting it; switching back reads the still-live resource/session state and shows the existing DOM, so the entire conversation tree (Markdown parsing, DSH scroll restoration and the plugin's DOM observers) is not rebuilt on every switch. A side chat still mounts on first visit and is released when its tab closes as before.
- Change size: **net +9 lines**, measured with `git diff --numstat` (client +1, test +1, changelog +7).

## [1.1.0] - 2026-12-17

v1.0.0 之后的首个大版本：把此前全部更新合并为一个 1.1.0 发布。
下面保留内部迭代（1.1.0 → 1.2.14）的逐项记录；原编号仅用于追溯，不单独发版。

### [1.2.14] - 2026-12-17

#### Fixed

- **Smooth main-conversation width anchoring during the sidebar animation (1.2.13 follow-up).** 1.2.13 landed on the right final anchor, but the text jumped while the 300 ms `grid-template-columns` transition ran: DSH publishes `--dsh-conversation-column-width` from its own `ResizeObserver` callbacks, which can run after ours in the same frame, so the message column reflowed once more after that frame's compensation and the frame painted one reflow behind (24–72 px on the anchored line in a headless Chromium reproduction; the next frame snapped it back). The anchor `ResizeObserver` now also observes the `[data-chat-flow]` message column and tracks its rendered width. While an episode is locked, a resize observation whose column width changed (the width-variable reflow) compensates the same locked anchor again before the frame is painted — same `locked.anchorTop`, no new centre probe, still `scrollTop` only. Only the column's width triggers this second pass: a height-only change during a locked episode still never writes `scrollTop`. Centre / bottom / tail targets, the 24 px / one-screen thresholds, one anchor per episode and the 220 ms settle verification are unchanged, and the final positions match 1.2.13 exactly (fake-DOM tests: same-frame second pass moves 800 → 920 → 1050, settle stays 1050; bottom gap 100 px stays put; height-only no-op during a lock). Covered by two new fake-DOM blocks simulating the same-frame ResizeObserver second pass.
- Change size: **net +276 lines**, measured against the 1.2.13 working tree with docs and tests included (4 consecutive commits, each ≤ 120: +38 client same-frame reflow fix, +108 centre same-frame tests, +91 bottom/height-only and remount tests, +39 docs/changelog/version).

### [1.2.13] - 2026-12-17

#### Added

- **Main-conversation scroll anchoring across sidebar open/close and width drags.** The client half now observes the main transcript scroller (`[data-conversation-content][data-conversation-region="chat"] [data-conversation-scroll]`, excluding our side-chat tab and every right-sidebar/side-panel conversation) and compensates only when its content width changes — opening or closing any right-sidebar tab (not just the side-chat one), dragging a sidebar edge, a left-sidebar toggle or a window resize all go through the same path. It records one reading anchor before the change and writes only `scrollTop` (no font, line-height or layout change):
  - **Centre line (default):** a caret probe at the vertical middle of the visible transcript (above the sticky composer, inside the message column) stores the text node + character index; after each reflow step the same character line top is measured again and `scrollTop += newTop - oldTop`, so the line near the middle stays at the same screen height while content above/below stretches or compresses. When the middle is not text, the nearest `[data-chat-anchor-key]` row top is the fallback anchor.
  - **Bottom screen:** when the reader is less than one viewport above the floor (`bottomGap < clientHeight`, e.g. reading the last message), the old distance to the floor is kept (`scrollTop = newFloor - bottomGap`), so widening cannot lift the ending up. A gap of 24px or less (DSH follow tolerance) or DSH `[data-chat-following-tail]` is tail mode.
  - **Following the tail:** while DSH marks `[data-chat-following-tail]` (or the gap is within the 24px follow tolerance) the transcript stays pinned to the new floor.
  - **One anchor per drag:** a width-change episode locks the anchor (text node + character index + old screen top) and reuses it for every resize frame until 220 ms after the last width change; the centre is re-probed only after the drag settles, and a settle pass verifies the anchor once more. Targets clamp to `[0, floor]`; when the anchor cannot be measured the natural layout is left alone.
  - Content growth/streaming, loading earlier, turn navigation and user scrolling never trigger compensation: only a change of the scroller `clientWidth` does. Wheel/pointer/keyboard reading gestures inside the transcript cancel the lock and re-capture the new reading position; a height-only resize is ignored; DSH follow-tail/history/turn-jump writes are not replaced. Covered by pure-helper tests, a fake-ResizeObserver fake-DOM drag (600→520→480, same anchor object, one centre probe), bottom/tail modes and a height-only no-op.
- Change size: **net +778 lines**, measured against the 1.2.12 working tree with docs and tests included (10 consecutive commits, each ≤ 120: +95 mode thresholds/delta/main-scroller lookup, +48 text-line anchor measurement, +90 row fallback/centre pick/snapshot, +69 anchor effect core, +65 resize handler/settle, +102 events/wiring/hooks, +47 threshold/clamp/delta tests, +102 centre-drag fake-DOM tests, +94 bottom/tail/height fake-DOM tests, +66 docs/changelog/version).

### [1.2.12] - 2026-12-17

#### Changed

- **This round's new quotes take priority (main + side chat).** `buildQuoteInjectionText(quotes, round)` (shared by both halves) now frames a round's new quotes as the primary basis for that answer and everything before it as ordinary context: the message starts with 「本轮新增引用是本轮回答的主要依据；此前所有引用块、对话与回答都只是普通上下文（冲突时以本轮引用为准）。」 and 「本轮新增引用共 N 条」, keeps the 1.2.7 excerpt + short source + ≤80-char locating context unchanged, and ends by scoping the instruction to its `payload.turn` (「只对第 X 轮有效」) so it stops applying on later rounds. Main-conversation pending quotes are delivered as before on step 1 of a human turn; a turn with no pending quote adds no message, so old quotes never become the new round's basis. Side-chat markers now keep `roundConsumed` (sha256 ids of quotes already used by an earlier question; identity = text + nodeKey/charStart/charEnd, mirroring `sameQuoteItem`): `prepare` writes `[]`, so initial quotes and pre-first-question additions are the first round's new quotes; the first human `agent/pre-step` of each round appends a fresh 「本轮新增引用」 message with those quotes and their locating context, then consumes them. A side-chat question with no new quotes gets an explicit 「本轮没有新增引用」 note (old quotes are ordinary context only). Deleting a this-round quote removes it from the count, re-adding after deleting makes it new, several adds in one round accumulate, and a question resets the count. Pre-1.2.12 markers without `roundConsumed` treat their stored quotes as old context (only quotes added after the upgrade are new).
- **Side-chat add toast and round count.** `append-quote` / `remove-quote` keep `quoteCount` (total) and add `roundAddedCount` (this round's new count). The success toast is now 「已添加到侧聊引用（共N条）」 with N = `roundAddedCount`, never the total (1 initial quote + 1 append before the first question → 共2条; after a question the next append starts at 共1条; deleting a this-round quote lowers it). The selection-menu items 「添加到当前侧聊引用」「添加到侧边聊天引用」 no longer show a count at all (the old `（N）` was the total and misled); the quote chip 「已选文本片段 · N」 and panel 「已选文本片段（N）」 still show the total active list. Main-conversation chip semantics (`active + pending`) are unchanged, and all other toasts/errors stay as they were.
- Change size: **net +323 lines**, measured against the 1.2.11 working tree with docs and tests included (seven consecutive commits, each ≤ 120: +74 host round tracking + round-priority injection + roundAddedCount, +25 main-round tests, +68 side-chat round tests, +55 client toast/menu + client & multi-quote tests, +61 docs + changelog + version, +40 main-delete + legacy-marker tests, +0 README/architecture nit fixes).

### [1.2.11] - 2026-12-17

#### Changed

- Hovering a tab gap no longer paints it blue or gives it a background: the 1.2.10 brand-blue `--dsw-alias-brand-primary-new-colorprimary-new-color` hairline and the `--dsw-alias-interactive-bg-hover` pad are gone. Hover/active only thicken the neutral hairline (2px × 18px, `--dsw-alias-label-secondary`, `!important` over DSH's 0.5px `.slot::before`); `cursor:col-resize` and drag feedback stay, and the gap plus the title span carry `user-select:none`.
- A tab's maximum width is no longer the fixed 420px: it is the width that shows that tab's own title in full — `max(80, ceil(titleTextWidth) + 20 + 30)` (20px dockkit `.tab` horizontal padding, plus 30px reserved for DSH's `.tabTitle` mask — which starts fading 30px before the right edge while active/hovered — and its 20px close button sitting in the last 24px; border-box outer width). `measureTitleTextWidth` prefers a `Range` over the title contents (stable when the tab is clipped or already widened) and falls back to the title span's `scrollWidth`; quote-ask tabs measure `[data-dsh-quote-ask-tab-title]`, other tabs of the strip fall back to `[data-dockkit-tab-title]`, and an unmeasurable title has no ceiling. `resolveTabResize(startLeft, startRight, dx, leftMax, rightMax)` clamps each side to its own title fit; `sync()` re-measures every stored tab and clamps a width that exceeds a now-shorter title (or an old 1.2.10 width) back and persists the clamp. `TAB_RESIZE_MAX` is removed; the `dsh-quote-ask.tab-widths.v1` format (tab id → px) is unchanged.
- Double-clicking a tab snaps its width to that title-fit width, persists it and resyncs the scrollbar on the next frame (a double-click on a gap or the close button does nothing). No `click` handler is added and the press is never stopped; only the second `mousedown`'s and the `dblclick`'s default are cancelled so the double-click cannot select the title text. Single-click activation, drag-sort and close keep working.
- Change size: **net +338 lines**, measured against the 1.2.10 working tree with docs and tests included (six consecutive commits, each ≤ 120: +60 title-fit helpers + measurement + neutral hover CSS, +92 sync clamp + per-title drag maxima + double-click fit, +45 existing tests updated to title-fit maxima, +95 title-fit + double-click + CSS tests, +23 docs + changelog + version, +23 acceptance fix: 30px mask/close reserve in the fit + non-vacuous close/gap double-click tests + docs).

### [1.2.10] - 2026-12-17

#### Added

- Draggable gaps in the right-sidebar tab strip. When the strip that holds the 引问 tabs has two or more tabs, the vertical gap dockkit renders between two tabs can be dragged left/right: the left tab follows the pointer and the right tab gives or takes the same delta, so the model-generated titles show more or fewer characters. Both widths clamp to 80–420px (border-box outer width; DSH's own 80–170 is content-box, about 100–190 outer); once the right tab hits its own limit the left tab keeps following the pointer and the strip overflows (the top scrollbar takes over). The gap shows a `col-resize` cursor and a highlighted hairline on hover.
- Widths are written inline on the tab (`width` / `min-width` / `max-width` in px, `flex:0 0 auto`, `box-sizing:border-box`) so dockkit's `max-width:170px` cannot cap them and no DSH stylesheet is edited. They are stored per tab id in `localStorage` (`dsh-quote-ask.tab-widths.v1`) and re-applied by the existing MutationObserver-driven `sync()` after tab switches, remounts and opening/closing other tabs; a drag resyncs the scrollbar rail/thumb from the new `scrollWidth`. A single tab, untouched tabs and non-quote-ask strips are unchanged.
- The strip is now recognised by our own `data-dsh-quote-ask-tab-title` marker (rendered by the `sidebar.right.pane.tab.title` seat) instead of the old 侧聊/引问 label words — titles are model-generated since 1.2.6 — and the old text match plus its `tagOf` helper are removed.
- Change size: **net +572 lines**, measured against the 1.2.9 working tree with docs and tests included (eight consecutive commits, each ≤ 120: +64 marker lookup + width helpers + gap CSS, +116 gap discovery + width painting, +58 remount re-sync + test hooks, +72 gap drag handlers, +89 gap/splitter/clamp tests, +48 drag + persistence + scrollbar resync tests, +87 remount/reload/single-tab tests, +38 docs + changelog + version).

### [1.2.9] - 2026-12-16

#### Changed

- Side chats are now read-only（仅可查看）. `bindSideChat` pins the forked child session to sandbox `read-only` + approval policy `never` — `permissionPresets.set(session, 'read-only')` records `permission/preset=read-only` and `sandbox/mode=read-only`, then `approval/policy=never` is appended — before any context is injected or any question can be sent. `never` closes the escalation path: under read-only DSH lets a write tool call request a one-shot `sandbox_permissions` escalation through `approval/request` (the read-only preset bundles approval=ask), while `ApprovalService.decide()` returns `'rejected'` for `never` before any waterfall answerer or prompt runs, so a side chat cannot widen its sandbox. If the lock cannot be applied, bind fails closed.
- Old open fork side chats are locked too. `lockOpenSideChats()` runs with the startup sweep (and the delayed sweep) and locks any open marker whose session is already live; an `agent/created` listener locks lazily resumed ones. A `session/event` watcher on `permission/preset`, `sandbox/mode` and `approval/policy` re-applies the lock from a microtask — DSH forbids appending re-entrantly while a session event is being published, and in-flight/queued flags collapse the three events of one `/permission` switch into one pass — so `/permission` in a side chat is pulled back. `agent/pre-step` verifies the lock before every side-chat step and rejects the step when it cannot be applied. The main conversation never matches a side-chat marker and keeps its own permission mode. A locked side chat's permission projection reports `custom` (read-only + never is not a preset bundle); the only reader is the permission picker, which is hidden in side chats.
- The composer's permission preset picker (`conversation.input.permission`) is hidden inside `.dsh-quote-ask-conversation` only, by its localized `aria-label` prefix (zh / en / ja / es / fr / de / ru / pt); the main conversation's picker stays. This is visual only — the Host lock is the boundary.
- The hidden side-chat boundary message is now a read-only notice: the model may view/read files but cannot create, modify, delete or move them, and is told not to try writing or request a sandbox escalation. The old “write everything under `side_chat/<id>/`” instruction is gone; the `side_chat/<id>/` folder is still created and cleaned by the existing machinery but is no longer a write target. Old side chats keep the previously injected write-boundary text in their history; the enforced read-only policy and lock cover them.

#### Fixed

- Acceptance follow-up: the French permission-picker selector matches up to `Mode d'accès, actuel` because DSH's French aria-label has a non-breaking space (U+00A0) before the colon — the previous full prefix did not match, so the picker could still show in French. The read-only pre-step gate now runs before every other step early-return and rejects a matched side chat if the gate itself throws; a failed bind lock is covered by a fail-closed test; the package description no longer calls `side_chat/<id>/` an output folder.
- Change size: **net +613 lines**, measured against the 1.2.8 working tree with docs and tests included (nine consecutive commits, each ≤ 120: +73 test harness, +108 bind lock + prompt, +65 old-side-chat lock, +74 lock tests, +65 `/permission` revert + pre-step gate, +57 revert/gate tests, +31 permission-picker CSS + tests, +78 docs and release notes, +62 acceptance fixes and tests).
### [1.2.8] - 2026-12-16

#### Fixed

- Side chats no longer show DSH 0.3's inherited-history divider（「以上为继承的历史消息」）. DSH renders the `inherited-history` conversation node — the `session/end-seed` marker with `inherited: true` — as its own flow item (`data-chat-flow-kind="inherited-history"`). A new rule, `.dsh-quote-ask-conversation [data-chat-flow-kind="inherited-history"]{display:none !important}`, sits beside the context-row rule and hides the whole flow item, scoped to the side-chat conversation only; the main conversation's divider is untouched. The older `[data-chat-turn]` row mask could not cover it: the marker carries no turn of its own, so at an ordinary closed-turn cut its location is session-level and `data-chat-turn` is absent.
- Change size: **net +28 lines**, measured against the 1.2.7 working tree with docs and tests included.

### [1.2.7] - 2026-12-16

#### Changed

- Quote placement text sent to the model is now slim: `buildQuoteInjectionText` (shared by main-conversation and side-chat quotes) sends the quoted excerpt as-is, plus an optional one-line source (`flowKind` / turn) and at most 80 characters of before/after context nearest the selection (before = tail, after = head, clipped with `…`). The stored anchor is unchanged (node key, turn, character offsets, 600-character context, up to 12k message text), but `messageText`, `charStart`/`charEnd`/`messageLength`, `nodeKey`/`flowKey` and the old full-text blocks no longer reach the model; the null-anchor hint and the closing instruction no longer point at anchor details.
- Pending 「添加至对话」 quotes now survive a full DSH restart: startup and shutdown no longer delete `main-quotes/`. A new `normalizeMainQuoteStore()` walks the state files, keeps only normalized `pending`, clears `active`, sets `turnActive` to false and deletes states with no pending quotes. The next human `agent/pre-step` after a restart still consumes pending; an `active` quote from the previous process is never delivered again. Page reload already kept them.
- DSH 0.3 context-injection rows are now hidden as a whole flow row: `.dsh-quote-ask-conversation [data-chat-flow-kind="context"]{display:none !important}` replaces the two old `[data-context-injection-body]` body/parent rules (0.3 renders that body only while its collapsed-by-default row is expanded, so the old selectors missed the collapsed title row). Scoped to the side-chat conversation only.
- The main-quote idle fallback now accepts DSH 0.3's string `agent/status` value `'idle'` as well as the legacy boolean `false`; `'running'` and other values return early. Before, `status !== false` was always true on 0.3, so the fallback never cleared `active`/`turnActive` when the turn/end clear was missed.
- Change size: **net +252 lines**, measured against the 1.2.6 working tree with docs and tests included (four consecutive commits, each ≤ 120: +58 quote slimming, +40 context-row CSS + idle status, +100 pending persistence, +54 docs and release notes).

### [1.2.6] - 2026-12-16

#### Changed

- Side-chat titles are now generated by the model after the first round's answer ends, in the same style as DSH's main conversation title. The client no longer polls the DOM for the first user message: it retains the side chat, subscribes to the session snapshot's `running`, and calls `POST /dsh-quote-ask/side-title` with `mode: 'llm'` only when `running` goes `true -> false` (`resumeSideChatTitles` does one idle probe after reload; a bounded 20 × 900 ms retry covers the snapshot/log race). The Host builds the first round from the child session's own events — first real human question, the assistant text before that turn's `turn/end`, and the marker quotes — with no inherited history or injected context, JSON-framed within 4096 UTF-8 bytes. The system prompt mirrors DSH's `dsh-session-title-first-prompt-llm` (same language, about 5 words / 10 CJK characters, one plain-text line, no code, best-effort when little to name). The call uses `ctx.llm.prepareCall` + `call.stream` on the side chat's own `session.requestHeader()?.config` route, lowest reasoning effort, `maxTokens: 4096`, `purpose: 'session-title'`, a 60 s abort timeout, and accepts only a `stop` finish with text; output takes the first non-empty line, strips whole-line `**…**` emphasis, cleans controls and truncates to 80 UTF-8 bytes. On any failure or empty output the route falls back to the existing deterministic `buildSideChatTitle` (`source: 'fallback'`); success runs only the model path. `/side-title` without `mode` (old callers, old-title migration) stays deterministic and spends no tokens. `ok` / `title` / `questionFound` stay; `answerFound`, `complete`, `source` are added. `titleAutoDone` still makes the title one-shot, later rounds never rewrite it, and the stored session name / `侧聊·` prefix / tab title seat are unchanged.
- Change size: **net +559 lines**, measured against the 1.2.5 working tree with docs and tests included (six consecutive commits, each ≤ 120: +83 helpers, +118 host LLM call, +120 host tests, +118 client trigger, +113 client tests + docs, +7 release notes).

### [1.2.5] - 2026-12-16

#### Added

- Right-sidebar start page (guide) gets a 「侧聊」 entry: our own `sidebar.right.tab.guide.entry` card creates a blank side chat for the current conversation (the same path as right-click 「创建侧边聊天」) and opens it in the guide tab's place with `replaceTab: true`, so no empty tab is left. A click while a creation is in flight is ignored, a failure keeps the guide and shows the reason, and rendering creates nothing — switching tabs or reloading never forks. DSH's default-page rule is unaffected: the three builtin guide entries (files, terminal, browser) plus this one at order 40 make four, so the guide stays the default seed.

#### Changed

- Side chats no longer show in the left conversation list or its search: the fork now passes DSH 0.3's `origin: 'side'`, so the workspace tree hides the row and the main view's current row resolves to the parent conversation. This is display-only — the session, its `side_chat/` folder, marker and right-sidebar tab stay, and closing the tab still runs the existing cancel-and-cleanup path. Side chats created before 1.2.5 have no `origin` and still appear in the list (no migration: DSH has no public API to rewrite a session header); the stored session name still carries the `侧聊·` prefix.
- Change size: **net +148 lines**, measured against the 1.2.2 working tree with docs and tests included (two consecutive commits: hide +28, guide +120).

### [1.2.2] - 2026-12-13

#### Fixed

- DSH 0.3 compatibility: the Host half no longer mounts a fence of its own. Every route used to open with a guard that asked `connection.requestRejection` whether to admit the request and answered `503` when that API was missing. DSH 0.3.0-rc.1 removed the method, so the guard rejected every request: the right-click menu still rendered, but 「添加至对话」 and 「在侧边聊天中提问」 both came back `503 Service Unavailable`. Routes now rely on DSH's own admission — a route registered without `auth` defaults to `required` (a live Peer), decided by `connection` through the synchronous `webserver/authorize` event before the handler is called, so the plugin keeps no second fence.
- `engines.dsh` is now `>=0.3.0-rc.1 <0.5.0-0` (the `-0` component keeps a 0.5.0 prerelease out too): 1.2.2 depends on DSH's own route admission (0.3+), so 0.2.x is no longer supported; 0.4.x sits inside the declared range but is not verified release by release.
- Side-chat tab white screen: DSH 0.2.2-rc.3 onward runs Conversation assembly only for a reference that retains the `conversation` facet. The `quoteask` resource's `sessions.retain` reference did not pass `facets: { conversation: true }`, so `SessionProvider` received an empty snapshot: the side chat rendered blank in the right-hand tab (the same session still displayed when opened from the left conversation list). The retain now passes the facet and the tab renders normally.
- Change size: **net -8 lines**, measured against 1.2.1 with docs and tests included; the guard block and its twelve call sites are deleted, and the additions are the version/engines bump, the architecture note, the README and installation range statements, the AGENTS.md engines rule and one Host comment, and this entry.

### [1.2.1] - 2026-11-29

#### Fixed

- Main-conversation quotes now actually reach the model. In 1.2.0 the `turn/start` listener moved `pending` attachments into the active turn and emptied the queue, but it ran before anything was injected; the front end then called `start-main-quotes`, read the empty queue, skipped the injection and still answered `200 ok`. Every attached quote was dropped silently while the chip kept showing it.
- Delivery moved to the Host's `agent/pre-step` hook: pending quotes are appended to the first step's model-visible message list and only then moved into the active turn. This is the same hook DSH's own `time-context` and `agent-instructions` use, so a quote arrives in the same provider request as the question. The injected message is a plugin-sourced `user/message` event that the client renders as an opaque context row, not a quote block.
- `POST /dsh-quote-ask/start-main-quotes` is gone: the client stopped posting it, and once nothing called it the route itself was deleted instead of being kept as a second read-only path. `pending` has exactly one consumer.
- Injection failures are logged through `ctx.logger` instead of being swallowed, and a rejected or aborted step leaves the queue untouched.
- Change size: **net +95 lines**, measured against the 1.2.0 working tree with docs and tests included (only the net is quoted: rewriting this very line moves the added/deleted split by one each time); removing the dead `start-main-quotes` route on its own was net −38. 1.2.0 was never committed, so this number is not derivable from git history — the first commit after v1.0.0 squashes 1.2.0 + 1.2.1 and additionally records the new `AGENTS.md` / `START.md` / acceptance docs, so its totals describe the whole v1.0.0 → 1.2.1 span.
- Pending quotes are only consumed by a step that carries a direct human prompt (`source.kind === 'user'`): a background wake (scheduled task, subagent settlement, goal continuation) starting in the window between attaching a quote and asking the question no longer swallows it — the quote stays pending for the real question.

### [1.2.0] - 2026-11-11

#### Added

- Side chats now name themselves from their purpose, with the two title surfaces split: the side-panel tab shows the unprefixed title (the main conversation title until the first question, then a compact `<keyword>相关<intent>` topic such as `getline相关举例`), while the row in the left conversation overview always carries the `侧聊·` prefix (`侧聊·getline相关举例`) so it is never mistaken for a main conversation. Existing side chats with the old `侧聊·<main title> · <snippet>` name are upgraded once at startup, and the tab label updates live.
- The overflowing tab strip that holds the 引问 tab gets its own thin scrollbar at the **top** of the strip: drag the thumb (1:1 with the pointer, smooth), click the track to jump, or `Shift`+wheel to scroll sideways.

#### Changed

- Side chats are now forked child conversations of the main conversation instead of blank scratch sessions with a full transcript injected into the system prompt.
- Side-chat outputs live under <main cwd>/side_chat/<sideChatId>/; fork cwd stays on the main conversation so the provider prefix cache can be reused.
- Quotes are injected after the fork prefix as context user messages with the full anchor; the model is told not to ask for the location again.
- Closing a side chat deletes its side_chat folder plus the child session log, projection cache and spill artifacts. The main workspace is never deleted; the closed list row is hidden immediately.
- Open fork side chats survive a DSH restart (title, quotes and tab included) and are removed only when their tab is closed. Old 1.1 side chats are cleaned up instead of keeping a second implementation.

### [1.1.0]（最早条目）

#### Added

- A switch on the plugin detail page controls DSH's own **「引用文本」**
  selection button.
- DSH's native quote button is disabled by default so selection no longer shows
  two competing quote entries; enable it again from the plugin page when needed.
- Right-clicking anywhere in the main conversation except the user's own
  question bubbles and the composer offers **「创建侧边聊天」**: a side chat with
  no quoted excerpt, still backed by the main conversation history.
- Sent quoted questions now retain a collapsed “已选文本片段 · N” chip under the
  user bubble; hovering shows an opaque floating preview, while clicking expands
  the full list inline in the message flow. Each overlong excerpt scrolls within
  a 9em cap; the expanded list shows all quotes, and the hover preview scrolls
  when it grows too tall. Questions without quotes show no chip.
- Hidden DSH's conversation-width drag handles, so the main conversation no
  longer exposes a resizable blank gutter on either side.

## [1.0.0] — 2026-11-02

### Added

- First public release of **Quote Ask / 引问**.

### Changed

- Renamed the project to **Quote Ask / 引问**; package and repository are now
  `dsh-quote-ask`.
- Internal identifiers moved to the new namespace: HTTP routes
  `/dsh-quote-ask/*`, resource protocol and tab kind `quoteask`, module id
  `dsh-quote-ask`, localStorage keys `dsh-quote-ask.*`, and data directory
  `$DSH_HOME/quote-ask/`.
- One-time client cleanup removes legacy `dsh-side-chat` storage keys, drafts,
  and restored `sidechat` tabs.

## [0.6.3] — 2026-11-02

### Changed

- Quote-panel hint now separates its two clauses with a comma instead of a dot:
  `右键选中新文字可继续添加，点 × 删除该条`.

## [0.6.2] — 2026-11-02

### Changed

- Unified the quote-panel hint for side chats and main-conversation
  attachments: `右键选中新文字可继续添加 · 点 × 删除该条`.

## [0.6.1] — 2026-11-02

### Changed

- “添加至对话” no longer shows a success toast; the quote chip appearing in the
  composer is the feedback.
- Removed the leading quote glyph from the “已选文本片段” chip.

## [0.6.0] — 2026-11-02

### Added

- **“添加至对话”**: the selection context menu now attaches a quote to the next
  turn of the main conversation. The main composer shows the same “已选文本片段”
  chip as a side chat, supports multiple attachments, opens the quote panel on
  hover/click, and lets each quote be removed.
- The Host attaches the quoted context through the model-only system prompt for
  exactly one turn; quotes attached while a turn is already running wait for the
  next turn. Missing turn-end signals are covered by an agent-idle and a
  route-side fallback.
- Main-conversation attachments are cleared on a full DSH restart; a page reload
  keeps them.

## [0.5.4] — 2026-10-24

### Fixed

- Side chats left open when DSH quits are now cleaned up. The Host deletes every
  open side chat on plugin disposal and the startup sweep removes anything left
  by a previous process, so their sessions no longer appear under the ungrouped
  conversation list after a restart.
- The client now purges quote-ask entries, drafts, cleanup records and saved
  right-sidebar `quoteask` tabs when the app starts; restored tabs are closed
  through the sidebar API. A page reload (`Ctrl+R`) keeps them because the Host
  process and sessions are still alive.

## [0.5.3] — 2026-10-20

First public release.

### Added

- Side chat opened from a text selection in the main conversation.
- A new blank scratch session per side chat; no inherited history in the UI.
- Model-only context injection: main-conversation text messages, tool-result
  summaries, and all quotes are written to `context.md` and inserted through a
  system-prompt section scoped to the quote-ask scratch cwd.
- Exact quote anchors: DOM node key, turn, character offsets inside the rendered
  message, surrounding text, and full message text.
- Composer quote chip with a panel listing every quote; the panel clamps to the
  viewport and repositions on resize/scroll.
- Per-quote deletion. The Host regenerates `context.md` and redacts the matching
  occurrence from the main transcript; re-adding the quote restores it.
- Close-time cleanup of the scratch directory, context file, session log,
  projection cache, spill directory, browser draft, and cleanup journal.
- Client-side hiding of the quote-ask row in the conversation list without using
  DSH's archive feature (which blocks model steps).
- In-process finalization of the cleanup journal after 5s/20s, with a boot-time
  sweep as a crash safety net.
- Windows install/uninstall scripts for the DSH Desktop profile.
- Contract tests (`test/verify.mjs`) that run without a live DSH installation.

### Fixed during pre-release testing

- Composer stayed at the top in blank/hero state; it now sits at the bottom.
- Archiving the quote-ask session blocked every model step; replaced with
  client-side list-row hiding.
- A UTF-8 byte-size cap silently discarded Chinese quote-ask context; the reader
  now accepts large context files and the transcript cap is 600k characters.
- Appending a quote could exceed the Host request-body cap and return
  `invalid-body`; the append request now sends only the new quote.
- Panel overflow in fullscreen/resized windows.
