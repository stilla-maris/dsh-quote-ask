# Changelog

All notable changes to this project are documented here. The project follows
[Semantic Versioning](https://semver.org/) while DSH itself is pre-1.0.

## [1.2.5] - 2026-12-16

### Added

- Right-sidebar start page (guide) gets a 「侧聊」 entry: our own `sidebar.right.tab.guide.entry` card creates a blank side chat for the current conversation (the same path as right-click 「创建侧边聊天」) and opens it in the guide tab's place with `replaceTab: true`, so no empty tab is left. A click while a creation is in flight is ignored, a failure keeps the guide and shows the reason, and rendering creates nothing — switching tabs or reloading never forks. DSH's default-page rule is unaffected: the three builtin guide entries (files, terminal, browser) plus this one at order 40 make four, so the guide stays the default seed.

### Changed

- Side chats no longer show in the left conversation list or its search: the fork now passes DSH 0.3's `origin: 'side'`, so the workspace tree hides the row and the main view's current row resolves to the parent conversation. This is display-only — the session, its `side_chat/` folder, marker and right-sidebar tab stay, and closing the tab still runs the existing cancel-and-cleanup path. Side chats created before 1.2.5 have no `origin` and still appear in the list (no migration: DSH has no public API to rewrite a session header); the stored session name still carries the `侧聊·` prefix.
- Change size: **net +148 lines**, measured against the 1.2.2 working tree with docs and tests included (two consecutive commits: hide +28, guide +120).

## [1.2.2] - 2026-12-13

### Fixed

- DSH 0.3 compatibility: the Host half no longer mounts a fence of its own. Every route used to open with a guard that asked `connection.requestRejection` whether to admit the request and answered `503` when that API was missing. DSH 0.3.0-rc.1 removed the method, so the guard rejected every request: the right-click menu still rendered, but 「添加至对话」 and 「在侧边聊天中提问」 both came back `503 Service Unavailable`. Routes now rely on DSH's own admission — a route registered without `auth` defaults to `required` (a live Peer), decided by `connection` through the synchronous `webserver/authorize` event before the handler is called, so the plugin keeps no second fence.
- `engines.dsh` is now `>=0.3.0-rc.1 <0.5.0-0` (the `-0` component keeps a 0.5.0 prerelease out too): 1.2.2 depends on DSH's own route admission (0.3+), so 0.2.x is no longer supported; 0.4.x sits inside the declared range but is not verified release by release.
- Side-chat tab white screen: DSH 0.2.2-rc.3 onward runs Conversation assembly only for a reference that retains the `conversation` facet. The `quoteask` resource's `sessions.retain` reference did not pass `facets: { conversation: true }`, so `SessionProvider` received an empty snapshot: the side chat rendered blank in the right-hand tab (the same session still displayed when opened from the left conversation list). The retain now passes the facet and the tab renders normally.
- Change size: **net -8 lines**, measured against 1.2.1 with docs and tests included; the guard block and its twelve call sites are deleted, and the additions are the version/engines bump, the architecture note, the README and installation range statements, the AGENTS.md engines rule and one Host comment, and this entry.

## [1.2.1] - 2026-11-29

### Fixed

- Main-conversation quotes now actually reach the model. In 1.2.0 the `turn/start` listener moved `pending` attachments into the active turn and emptied the queue, but it ran before anything was injected; the front end then called `start-main-quotes`, read the empty queue, skipped the injection and still answered `200 ok`. Every attached quote was dropped silently while the chip kept showing it.
- Delivery moved to the Host's `agent/pre-step` hook: pending quotes are appended to the first step's model-visible message list and only then moved into the active turn. This is the same hook DSH's own `time-context` and `agent-instructions` use, so a quote arrives in the same provider request as the question. The injected message is a plugin-sourced `user/message` event that the client renders as an opaque context row, not a quote block.
- `POST /dsh-quote-ask/start-main-quotes` is gone: the client stopped posting it, and once nothing called it the route itself was deleted instead of being kept as a second read-only path. `pending` has exactly one consumer.
- Injection failures are logged through `ctx.logger` instead of being swallowed, and a rejected or aborted step leaves the queue untouched.
- Change size: **net +95 lines**, measured against the 1.2.0 working tree with docs and tests included (only the net is quoted: rewriting this very line moves the added/deleted split by one each time); removing the dead `start-main-quotes` route on its own was net −38. 1.2.0 was never committed, so this number is not derivable from git history — the first commit after v1.0.0 squashes 1.2.0 + 1.2.1 and additionally records the new `AGENTS.md` / `START.md` / acceptance docs, so its totals describe the whole v1.0.0 → 1.2.1 span.
- Pending quotes are only consumed by a step that carries a direct human prompt (`source.kind === 'user'`): a background wake (scheduled task, subagent settlement, goal continuation) starting in the window between attaching a quote and asking the question no longer swallows it — the quote stays pending for the real question.

## [1.2.0] - 2026-11-11

### Added

- Side chats now name themselves from their purpose, with the two title surfaces split: the side-panel tab shows the unprefixed title (the main conversation title until the first question, then a compact `<keyword>相关<intent>` topic such as `getline相关举例`), while the row in the left conversation overview always carries the `侧聊·` prefix (`侧聊·getline相关举例`) so it is never mistaken for a main conversation. Existing side chats with the old `侧聊·<main title> · <snippet>` name are upgraded once at startup, and the tab label updates live.
- The overflowing tab strip that holds the 引问 tab gets its own thin scrollbar at the **top** of the strip: drag the thumb (1:1 with the pointer, smooth), click the track to jump, or `Shift`+wheel to scroll sideways.

### Changed

- Side chats are now forked child conversations of the main conversation instead of blank scratch sessions with a full transcript injected into the system prompt.
- Side-chat outputs live under <main cwd>/side_chat/<sideChatId>/; fork cwd stays on the main conversation so the provider prefix cache can be reused.
- Quotes are injected after the fork prefix as context user messages with the full anchor; the model is told not to ask for the location again.
- Closing a side chat deletes its side_chat folder plus the child session log, projection cache and spill artifacts. The main workspace is never deleted; the closed list row is hidden immediately.
- Open fork side chats survive a DSH restart (title, quotes and tab included) and are removed only when their tab is closed. Old 1.1 side chats are cleaned up instead of keeping a second implementation.

## [1.1.0]

### Added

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
