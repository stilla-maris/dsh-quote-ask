# Quote Ask · dsh-quote-ask

> **Since 1.2.0**: side chats are forks of the main conversation, so the provider prefix cache is reused. **Since 1.2.9 a side chat is read-only**: the Host pins its session to sandbox `read-only` + approval policy `never`, so it cannot write files or request a sandbox escalation; the legacy `side_chat/<id>/` folder is still created and cleaned but no longer receives output. Quotes are appended as compact context messages — the quoted text plus a minimal locating snippet — after the fork prefix; the full anchor stays Host-side. No `system prompt`, no `context.md`. Closing a side chat deletes that folder and the child session artifacts; old 1.1 side chats are cleaned up.

> Quote Ask (引问) for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Desktop.
> Select text in the main conversation → right-click → attach it to the next main-chat question or ask a temporary side chat that **sees the main conversation context** but **shows no inherited history**. Close its tab, or archive the main conversation (single or archive all), and every side-chat artifact is deleted — archiving is irreversible for side chats.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![DSH Desktop](https://img.shields.io/badge/DeepSeek%20Harness%20Desktop-0.3.0--rc.1-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)
[![Platform](https://img.shields.io/badge/tested-Windows%2011-blue)](#compatibility)

![dsh-quote-ask workflow](docs/assets/workflow.svg)

## Why

When a conversation gets long, a quick question about one sentence usually
forces a bad trade-off: asking in the main thread pollutes it, and starting a
new conversation makes the model lose all context. This plugin gives you a
third option: a clean temporary side chat that still knows the main conversation
and the exact excerpt you selected.

## Features

- **Selection → side chat**: select text in the main conversation, right-click,
  and open a side chat.
- **Conversation-wide side chat**: right-click anywhere in the main conversation
  except your own question bubbles and the composer, including assistant answer
  areas, and choose “Create side chat” to open one with no quoted excerpt.
- **Start-page entry**: the right-sidebar start page (“开始界面”) has a 「侧聊」
  card that opens a blank side chat for the current conversation in place of the guide.
- **Native quote switch**: DSH's own “Quote text” selection button is off by
  default to avoid duplicate quote entries; re-enable it from the switch on the
  plugin's detail page.
- **Add to conversation**: the same context menu attaches the selection to the
  next turn of the main conversation. The main composer shows the same quote
  chip, accepts multiple attachments, opens the quote panel on hover/click, and
  clears them after the answered turn.
- **Sent-quote history**: after a quoted main-chat question is answered, a
  rounded “已选文本片段 · N” chip remains under that question; hover shows an
  opaque floating preview, while clicking expands the full list inline in the
  message flow. Each overlong excerpt scrolls inside a 9em cap; the expanded
  list shows every quote, while the hover preview scrolls when it grows too
  tall. Questions without quotes show no chip.
- **Clean UI**: the side chat starts blank; the composer sits at the bottom like
  a normal conversation. No side-chat-in-side-chat: selecting inside a side chat
  only appends to that same side chat.
- **Model-generated side-chat titles**: the side-panel tab shows an unprefixed
  title — the main conversation's title for a brand-new side chat; after the
  first round's answer ends, the Host asks the side chat's own model route for a
  short title in the main-title style (about 5 words / 10 CJK characters) from
  this round's quote, question and assistant answer (capped at 4 KB). The
  stored session name carries the `侧聊·` prefix and the left list still hides
  side chats (1.2.5). A failed or empty model result falls back to the old
  deterministic title; later rounds never rewrite it, and titles recovered from
  old side chats are upgraded once at startup.
- **Minimal locating context**: the DOM node key, turn, character offsets,
  surrounding text and full message text are still recorded in the stored anchor
  (the quote's identity for later add/remove), but the model only receives the
  quoted text, an optional source line (message kind/turn), and at most 80
  characters immediately before and after the selection — no offsets, node key
  or full message text. Repeated words are still pinned by that snippet.
- **Side chats are forks of the main conversation**: the model inherits the main
  conversation history and reuses the provider prefix cache. The read-only
  boundary and quotes are appended after the fork prefix as hidden model-only
  context messages — no `system prompt` injection, no `context.md` — and the
  inherited history — including DSH 0.3's inherited-history divider — is never
  rendered in the side-chat UI (1.2.8).
- **Read-only side chats (1.2.9)**: when a fork is bound the Host locks its
  session to sandbox `read-only` + approval policy `never`; a
  `sandbox_permissions` escalation is rejected deterministically and
  `/permission` changes are pulled back to read-only. Old open side chats are
  locked at startup or when their agent resumes, while the main conversation
  keeps its own permission mode. The composer permission picker is hidden in
  side chats only, and the boundary message now tells the model it is
  read-only: read and view files, never create/modify/delete/move them and never
  request a sandbox escalation. The legacy `side_chat/<id>/` folder is still
  created/cleaned but no longer receives output.
- **Quote chip in the composer**: view, append, and delete individual quotes;
  the panel adapts to fullscreen and window resizing.
- **Deletion is real**: removing a quote updates the marker and the pending list
  immediately, so the next turn no longer sees it (quotes already injected into
  a fork history cannot be edited out; re-adding restores them).
- **This round's quotes come first (1.2.12)**: before every question the Host
   tells the model which quotes are new for this round — the main conversation's
   pending quotes, or the side-chat quotes added since the previous human
   question (initial quotes and pre-question additions count for the first
   round). This round's new quotes are the primary basis for the answer; every
   earlier quote block, message and answer is ordinary context, and conflicts
   go to this round's quotes. The instruction is valid only for its
   `payload.turn`: on a later round with no new quotes the side chat explicitly
   says there are no new quotes, the main conversation adds no instruction, and
   old quotes are not passed off as the new round's basis. Deleting a quote from
   this round drops it from the count; several additions in one round accumulate.
- **Side-chat quote count (1.2.12)**: after appending a quote to a side chat the
   toast reads “已添加到侧聊引用（共N条）”, where N is the number of **new quotes
   in this round** (added since the last question; it restarts at 1 after the
   question is sent, and initial quotes plus pre-first-question additions count
   for the first round — so 1 initial quote + 1 append shows 共2条). Deleting a
   quote from this round lowers N immediately. The “添加到当前侧聊引用” and
   “添加到侧边聊天引用” menu items no longer show a count (the old number was the
   total and misled); the “已选文本片段 · N” chip/panel still shows the total
   active quote list. The `append-quote` response keeps `quoteCount` (total) and
   adds `roundAddedCount`.
- **Main-conversation scroll anchoring (1.2.13)**: opening/closing any
   right-sidebar tab (not just the side chat), dragging a sidebar edge or a
   window resize changes the main content width; only `scrollTop` is adjusted so
   the text line near the vertical middle of the visible transcript stays at
   the same screen height (content above and below stretches or compresses
   around it; fonts, line-height and layout are untouched). Near the bottom —
   less than one viewport above the floor — the distance to the floor is kept
   instead, so the ending is not lifted up; while following the latest answer
   (DSH's `data-chat-following-tail`, or within 24px of the floor) the
   transcript stays pinned to the floor. The anchor is locked for the whole
   drag and verified 220ms after the last width change; streaming growth,
   loading earlier, turn navigation and wheel/click scrolling never trigger
   compensation — only a content-width change does. Main conversation only;
   side-chat inner scrolling and other sidebar scroll areas are untouched.
   Since 1.2.14 the transition itself is smooth too: DSH publishes its width
   variables from its own ResizeObserver callbacks, which can reflow the message
   column again in the same frame after our compensation. The plugin also
   observes the `[data-chat-flow]` column and re-compensates the same locked
   anchor before that frame is painted; final positions are unchanged and a
   height-only change still never compensates.
- **Top tab scrollbar**: when the tab strip holding the 引问 tab overflows, a thin
  scrollbar appears at the **top** of the strip; drag it, click the track to jump,
  or `Shift`+wheel to scroll sideways. The thumb tracks the pointer 1:1 while
  dragging.
- **Draggable tab gaps (1.2.10; title-fit ceiling and double-click fit in 1.2.11)**:
  the vertical gaps between tabs of the right-sidebar strip can be dragged
  left/right. The tab on the left follows the pointer and the tab on the right
  gives or takes the same delta, so their titles reveal more or fewer characters.
  Both widths have an 80px floor and a per-tab ceiling equal to the width that
  shows that tab's title in full: the measured title text + the 20px tab
  horizontal padding + the 30px DSH reserves for its title mask and close
  button (rounded up; short titles stay at 80px); once one tab hits its limit
  the other keeps the actual delta and the strip overflows. Gaps show a
  `col-resize` cursor and only thicken a neutral hairline on hover (no brand
  blue, no background pad). Double-clicking a tab snaps its width to that
  title-fit width; a shorter title (or an older stored width above the new
  ceiling) is clamped back. Widths are saved per tab id in `localStorage` and
  restored after tab switches, remounts and opening/closing other tabs; untouched
  tabs, a single tab and non-quote-ask strips stay exactly as DSH renders them.
- **No conversation-list pollution**: since 1.2.5 the fork passes DSH 0.3's
  `origin: 'side'`, so DSH itself hides the side chat from the left list and its
  search and points the main view's row back at the parent conversation. This is
  display only — the session, `side_chat/` folder, marker and right-sidebar tab
  remain; closing the tab — or archiving the main conversation — is what cleans
  up. Side chats created before 1.2.5 have no origin and still show in the list
  (no migration). DSH's archive feature is not used for a side chat itself (it
  would block model steps); archiving a main conversation deletes its side chats
  (see the archive cascade bullet).
- **Delete on close**: the side chat's `side_chat/<id>/` directory, child session
  log, projection cache, spill data, and cleanup proof are removed; the main
  conversation and main workspace are never touched.
- **Archiving a main conversation deletes all its side chats (Unreleased)**:
  archiving a main conversation (single or archive all) makes the Host listen to
  DSH's `workspace/session-archived`. Every fork side chat whose marker
  `mainSessionId` is that archived id has its live turn cancelled
  (`agent.cancel({ kind: 'user' })`, queued input discarded), is awaited to idle,
  then goes through the same safe cleanup as closing a tab (marker, child session
  log, projection cache, `side_chat/<id>/`, spill, the 5s/20s re-delete and the
  journal finalize). Startup reconciles `workspaceRegistry.archivedSessionIds`
  for archives made before this feature or while DSH was not running. The client
  subscribes to the workspace client model's archive set: it removes the
  `dsh-quote-ask.sessions.v1` entry, the side's `quote-history` session key (the
  main's own key stays), the draft, the side's own sidebar state and quoteask tabs
  in saved layouts, and closes a live side-chat tab. At startup the client also
  asks the read-only Host `POST /dsh-quote-ask/side-status` and drops any
  `sessions.v1` fork entry whose marker is gone (an old cleanup the browser
  missed; the main need not be archived) through the same client cleanup; entries
  with a live marker stay. Unarchived mains' side chats, the main conversation's
  log/cache/quote history and other plugins' tabs are never touched. **Archiving
  is irreversible for side chats: unarchiving the main brings back the main
  conversation, never its side chats.**
- **Side chats survive restarts**: open fork side chats (and their titles/quotes)
  are restored after a DSH restart; they are cleaned up when you close the tab or
  archive the main conversation (side chats of an archived main do not come back
  on unarchive). A page reload (`Ctrl+R`) also keeps them.
- **Pending quotes survive restarts**: quotes attached with “Add to conversation”
  but not yet asked stay in `main-quotes/<session>.json` across a full DSH
  restart and are still delivered to the next human question. On startup and
  shutdown the Host keeps normalized `pending`, clears the previous turn's
  `active` state and resets `turnActive`, so a consumed quote is never delivered
  twice.
- **Only the conversation's own model route**: apart from one extra title
  request via the side chat's provider/model after the first round, the plugin
  makes no network requests; no telemetry, no extra account.

## Requirements

- DeepSeek Harness **Desktop**, currently tested with `0.3.0-rc.1` on Windows 11.
- The Desktop profile (the plugin is disabled for web profiles).
- No separate Node install is required; DSH ships its own runtime.

## Install on Windows

```powershell
git clone https://github.com/stilla-maris/dsh-quote-ask.git
cd dsh-quote-ask
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
```

If DSH is not in the default location:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -DshRoot "D:\path\to\DeepSeek Harness"
```

Detailed install and troubleshooting: [docs/installation.md](docs/installation.md).

Then **fully quit and relaunch DSH Desktop** (a page refresh is not enough).
The script calls the bundled DSH CLI, which is equivalent to:

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh plugin --profile desktop add "<absolute path to this repository>"
```

Usage: open a conversation, select text, right-click → “在侧边聊天中提问”
(Ask in side chat), and use the right-sidebar tab; the start page also has 「侧聊」.
After the first answer ends, the tab title is replaced by a model-generated
short title. Close the tab to clean up.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows.ps1
```

Then fully quit and relaunch DSH. Your main conversations are untouched.

## Compatibility

| Environment | Status |
|---|---|
| DSH Desktop 0.3.0-rc.1, Windows 11 | ✅ tested |
| Other DSH 0.3.x / 0.4.x builds | ⚠️ declared, not version-by-version tested |
| DSH 0.2.x | ❌ unsupported (1.2.2 relies on framework admission) |
| DSH 0.5 and newer (prereleases included) | ❌ blocked by `engines`, adaptation needed |
| macOS / Linux | ⚠️ untested; issues/PRs welcome |
| Web / CLI-only DSH | ❌ not applicable |

## Data & privacy

Quotes (the excerpt plus at most 80 characters of before/after context) and the
read-only boundary are appended locally as hidden context user messages after the
fork prefix (no `context.md`, no system-prompt injection), so the model inherits
the main conversation exactly as a normal forked DSH conversation would. Its
only extra request is the side-chat title call: after
the first round ends it sends that round's quote, question and assistant answer
(bounded to 4096 bytes, never inherited history) through the side chat's own
provider/model. There is no telemetry. On close — or when the main conversation
is archived — it deletes the `side_chat/<id>/` folder, plugin marker/journal, the
child session log, projection cache, spill data, browser draft, and the cleanup
proof. Open side chats survive a DSH restart and are removed when their tab is
closed or their main conversation is archived; unarchiving the main never brings
its side chats back.
The main conversation and main workspace are never modified. Side-chat
sessions are pinned to sandbox `read-only` + approval `never` (1.2.9); the
permission picker is hidden in side chats only and the main conversation's
permission mode is untouched. `/permission` changes in a side chat are pulled
back to read-only (the command may briefly report success). Old side-chat
histories keep the write-boundary message injected before 1.2.9; the enforced
system policy and lock override it. See
[docs/cleanup-and-compatibility.md](docs/cleanup-and-compatibility.md) for the
exact list and crash-recovery behavior.

## Development

No build step; the directory is the package.

```bash
node scripts/check.mjs
node test/verify.mjs
```

The contract test uses a temporary `DSH_HOME` and does not need a running DSH.

## License

MIT. This is an independent community project and is not affiliated with
DeepSeek. DeepSeek Harness itself is governed by its own license.
