/**
 * dsh-quote-ask — browser half.
 *
 * Hand-written client module in the DSH client-module form: this file only
 * registers a lazy factory (`window.__ModuleLoader__.load`); everything else
 * runs when the factory materialises. No bundler is involved.
 *
 * Product shape (1.2.14):
 *   - A side chat is a `sessions.fork` of the main conversation with
 *     `origin: 'side'`, so the model inherits the main history and the provider
 *     prefix cache while DSH itself hides the side chat from the left
 *     conversation list and search (the session stays alive; closing its tab
 *     deletes it). This half hides the inherited rows (visual only) and DSH's
 *     inherited-history divider (flow kind `inherited-history`, 1.2.8), hides
 *     "加载更早", and never offers a side-chat-in-side-chat: a selection inside
 *     a side chat only appends to that same side chat.
 *   - Since 1.2.9 a side chat is read-only: the Host pins its session to sandbox
 *     `read-only` + approval policy `never` (so a `sandbox_permissions`
 *     escalation is rejected before any prompt), pulls `/permission` switches
 *     back, and locks old/restored side chats. This half hides the composer's
 *     permission preset picker inside `.dsh-quote-ask-conversation` only (the
 *     localized aria-label prefixes); the main conversation keeps its own
 *     picker and its own permission mode.
 *   - The right-sidebar guide («开始界面») carries a 「侧聊」 entry: its custom
 *     card creates a blank side chat for the current conversation and opens it
 *     in the guide's place. Nothing is created on render, so switching tabs or
 *     reloading never forks another side chat.
 *   - Selected excerpts are kept as a compact "已选文本片段" chip inside the
 *     composer card; clicking it opens a panel that shows every quote on its own
 *     line. Right-clicking another selection in the main conversation offers
 *     "添加到侧边聊天引用" to append to the newest open side chat.
 *   - Quotes and the read-only boundary are appended by the Host as hidden
 *     context user messages after the fork prefix. There is no `context.md` and
 *     no system-prompt injection; the main conversation is never appended to.
 *     Since 1.2.9 the old `side_chat/<sideChatId>/` folder is still created and
 *     cleaned but is no longer a write target. Since 1.2.7 the quote payload is slim: the excerpt plus
 *     an optional source line and at most 80 characters before/after the
 *     selection. The stored anchor still records offsets, node key and the full
 *     message, but those stay Host-side. The whole context-injection flow row
 *     (`[data-chat-flow-kind="context"]`) is hidden because DSH 0.3 renders
 *     `[data-context-injection-body]` only while the row is expanded.
 *   - Since 1.2.12 the Host tells the model, once per round, that this round's
 *     new quotes are the primary basis and everything earlier is ordinary
 *     context: main-conversation pending quotes, and side-chat quotes added
 *     since the last human question (initial quotes included). A side-chat
 *     round with no new quote gets an explicit no-new-quote note. The side-chat
 *     success toast is 「已添加到侧聊引用（共N条）」 with N = roundAddedCount
 *     (this round's new count, not the total); the selection-menu items no
 *     longer show a count. The quote chip/panel still shows the total list.
 *   - Since 1.2.13 the main conversation keeps its reading position across
 *     content-width changes (any right-sidebar tab open/close, sidebar width
 *     drags, window resize): the text line at the vertical middle of the
 *     visible transcript is locked by text node + character index and kept at
 *     the same screen height; in the bottom screen (< one viewport above the
 *     floor) the distance to the floor is kept, and following the tail stays
 *     pinned to the floor. One anchor per drag, scrollTop only.
 *   - Since 1.2.14 that anchoring is smooth during the animated width change:
 *     DSH publishes its width CSS variables from its own ResizeObserver
 *     callbacks, which can run after ours in the same frame, so the column
 *     reflows once more after the first compensation. The plugin also observes
 *     the `[data-chat-flow]` message column and compensates again when its
 *     width changes while an episode is locked (same locked anchor, before
 *     paint); the final centre/bottom/tail targets are unchanged and a
 *     height-only change still never compensates.
 *   - Since 1.2.7, pending "add to conversation" quotes survive a full DSH
 *     restart: the Host keeps normalized `pending` and clears the previous
 *     turn's `active` state and `turnActive` at startup/shutdown.
 *   - Side-chat titles are written by the model after the first round's answer
 *     ends — the Host calls this side chat's own provider/model route with the
 *     round's quote, question and assistant answer, using DSH's main-title
 *     prompt style and bounds. This half subscribes to the session snapshot's
 *     `running` flag and asks the Host once when it goes idle; reload/resume
 *     probes once as well. The `titleAutoDone` latch keeps it one-shot. The tab
 *     shows the unprefixed title, the stored session name still carries the
 *     `侧聊·` prefix. A failed or empty model result falls back on the Host to
 *     the deterministic `关键词相关意图` title (`getline相关举例`). Since 1.2.5
 *     the left list no longer shows side chats (forked with `origin: 'side'`);
 *     older side chats have no origin and remain listed until closed.
 *   - Closing the tab cancels work and deletes every durable artifact of the
 *     forked side chat (side_chat folder, session log, projection cache, spill,
 *     client draft) through the Host half.
 *   - Since the archive-cascade change (Unreleased), archiving a main conversation
 *     (single or archive all) also deletes all its fork side chats: the Host
 *     listens for `workspace/session-archived`, cancels the live side Agent,
 *     cleans through the same safe path (5s/20s journal) and reconciles
 *     `workspaceRegistry.archivedSessionIds` at startup. This half subscribes to
 *     the workspace client model's archive set and removes each archived-main
 *     side chat's browser state (sessions.v1 entry, quote-history key, draft,
 *     its own sidebar state, saved quoteask tabs) and closes its live tab
 *     without going through /cleanup (which would unarchive its session id).
 *     Unarchiving the main never brings its side chats back.
 *   - A thin top-of-strip scrollbar makes an overflowing right-sidebar tab strip
 *     (the one holding this plugin's tab) scrollable.
 *     Since 1.2.10 the vertical gaps between the tabs of that strip are
 *     draggable splitters too: dragging a gap widens/shrinks its two
 *     neighbouring tabs (80px floor, ceiling = the width that fits the tab's
 *     own title in full, incl. DSH's 30px mask/close reserve, since 1.2.11;
 *     width kept inline and persisted per
 *     tab id), so the model-generated titles show more or fewer
 *     characters. Since 1.2.11 a double-click on a tab snaps it to that
 *     title-fit width and a hovered gap only thickens a neutral hairline.
 *
 * What it registers (all official extension points):
 *   - a `quoteask` resource protocol (address:
 *     `dsh-resource://quoteask/session/<sessionId>`), which retains a
 *     `SessionReference` for the side conversation;
 *   - a right-sidebar tab type (`kind: quoteask`), its body, and a custom
 *     `sidebar.right.tab.guide.entry` card for the guide's 「侧聊」 entry;
 *   - a quote chip in the composer tool row (`conversation.input.left`);
 *   - a close handler that asks the Host half to delete the side chat;
 *   - a workspace archive-set subscription that reaps archived-main side chats;
 *   - a selection menu host in `shell.overlay`: right-clicking a text
 *     selection inside the main transcript offers "在侧边聊天中提问" and, while
 *     a side chat is open, "添加到侧边聊天引用".
 *
 * @module dsh-quote-ask/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-quote-ask',
  factory(require) {
    'use strict'

    var React = require('react')
    var ReactDOM = require('react-dom')
    var h = React.createElement

    /** Package name; must equal package.json name and the Host row id. */
    var TAB_ID = 'dsh-quote-ask'
    /** Right-sidebar tab kind; unique, never a builtin kind. */
    var TAB_KIND = 'quoteask'
    /** Slot identity of the side conversation body (declared by the tab registration). */
    var CONVERSATION_SLOT = 'dsh-quote-ask.conversation'
    /** Resource protocol scheme. */
    var PROTOCOL = 'quoteask'
    /** Resource address prefix for one quote-ask session. */
    var ADDRESS_PREFIX = 'dsh-resource://' + PROTOCOL + '/session/'
    /** Selection-menu host identity inside `shell.overlay`. */
    var MENU_ID = 'dsh-quote-ask.selection-menu'
    /** Absolute Host route prefix. */
    var ROUTE = '/dsh-quote-ask'
    /** localStorage keys owned by this plugin. */
    var SESSIONS_KEY = 'dsh-quote-ask.sessions.v1'
    var PENDING_KEY = 'dsh-quote-ask.pending.v1'
    /** localStorage map: main session id -> quote attachments for the next turn. */
    var MAIN_QUOTES_KEY = 'dsh-quote-ask.main-quotes.v1'
    /** localStorage map: main session id -> quote batches already sent with a question. */
    var MAIN_HISTORY_KEY = 'dsh-quote-ask.quote-history.v1'
    /** Side-chat session ids hidden from the left session list while cleanup drains. */
    var CLOSED_SESSIONS_KEY = 'dsh-quote-ask.closed-sessions.v1'
    /** Maximum retained sent-quote batches per main conversation. */
    var MAX_HISTORY_ENTRIES = 60
    /** localStorage flag: whether DSH's own "引用文本" selection button is enabled. */
    var NATIVE_QUOTE_KEY = 'dsh-quote-ask.native-quote.v1'
    /** Window event fired when the native-quote switch changes. */
    var NATIVE_QUOTE_EVENT = 'dsh-quote-ask:native-quote-changed'
    /** Ids are uuids; this mirrors the Host-side deletion whitelist. */
    var SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
    /** Longest excerpt kept in one quote entry and the hidden context file. */
    var MAX_QUOTE_CHARS = 12000
    /** Window event fired after the local quote-ask entry map changes. */
    var ENTRIES_CHANGED_EVENT = 'dsh-quote-ask:entries-changed'
    /** localStorage map: right-sidebar tab id -> dragged tab width in px (1.2.10). */
    var TAB_WIDTHS_KEY = 'dsh-quote-ask.tab-widths.v1'
    /** Floor of a tab widened by dragging a gap; DSH keeps its own 80-170 default. */
    var TAB_RESIZE_MIN = 80
    /** dockkit's .tab horizontal padding (0 10px), added to the title text width. */
    var TAB_TITLE_PADDING = 20
    /**
     * DSH's .tabTitle mask fades the title from 30px before its right edge and
     * the 20px close button sits in the last 24px while active/hovered; a
     * title-fit tab reserves that much so the whole title stays readable.
     */
    var TAB_TITLE_RESERVE = 30
    /** Data markers for draggable gaps, resized tabs and our own tab-title span. */
    var TAB_GAP_ATTR = 'data-dsh-quote-ask-tab-gap'
    var TAB_RESIZED_ATTR = 'data-dsh-quote-ask-tab-resized'

    /* --------------------------------------------------------------------- *
     * Tiny utilities (no DSH imports: the module table only guarantees react
     * and the platform base modules).
     * --------------------------------------------------------------------- */

    /** @param {unknown} error @returns {string} */
    function messageOf(error) {
      if (error && typeof error === 'object' && typeof error.message === 'string') return error.message
      return String(error)
    }

    function sleep(milliseconds) {
      return new Promise(function (resolve) {
        window.setTimeout(resolve, milliseconds)
      })
    }

    function createId() {
      try {
        if (typeof window.crypto === 'object' && window.crypto !== null && typeof window.crypto.randomUUID === 'function') {
          return window.crypto.randomUUID()
        }
      } catch {
        /* fall through to the timestamp form */
      }
      return 'sc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
    }

    function addressOf(sessionId) {
      return ADDRESS_PREFIX + encodeURIComponent(String(sessionId))
    }

    /** @param {unknown} address @returns {string | null} */
    function parseAddress(address) {
      if (typeof address !== 'string' || address.indexOf(ADDRESS_PREFIX) !== 0) return null
      var tail = address.slice(ADDRESS_PREFIX.length)
      var cut = tail.search(/[/?#]/)
      var id = cut === -1 ? tail : tail.slice(0, cut)
      try {
        id = decodeURIComponent(id)
      } catch {
        return null
      }
      return SAFE_ID.test(id) ? id : null
    }

    /** Normalise one selected excerpt for display and for the Host context file. */
    function normalizeQuote(raw) {
      var text = typeof raw === 'string' ? raw : ''
      text = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim()
      if (text.length > MAX_QUOTE_CHARS) {
        text = text.slice(0, MAX_QUOTE_CHARS) + '\n…（选中内容过长，已截断）'
      }
      return text
    }

    /* --------------------------------------------------------------------- *
     * localStorage state: one entry per side chat (maps a closed tab back to
     * its cleanup id), plus the retry queue for cleanups that could not reach
     * the Host and the graveyard of deleted session ids whose client-side
     * draft keys still need to be removed.
     * --------------------------------------------------------------------- */

    function readJsonStore(key) {
      try {
        var raw = window.localStorage.getItem(key)
        if (!raw) return null
        var parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : null
      } catch {
        return null
      }
    }

    function writeJsonStore(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        /* a full or disabled storage must not break the feature */
      }
    }

    function readClosedSessions() {
      var value = readJsonStore(CLOSED_SESSIONS_KEY)
      return value && Array.isArray(value.ids) ? value.ids.filter(function (id) { return typeof id === 'string' && SAFE_ID.test(id) }) : []
    }

    function installClosedSessionStyle() {
      if (typeof document === 'undefined' || document.head === null) return
      var ids = readClosedSessions()
      var style = document.getElementById('dsh-quote-ask-closed-sessions')
      if (style === null) {
        style = document.createElement('style')
        style.id = 'dsh-quote-ask-closed-sessions'
        document.head.appendChild(style)
      }
      style.textContent = ids.map(function (id) {
        return '[data-row-key="session:' + id + '"]{display:none !important}'
      }).join('\n')
    }

    function rememberClosedSession(sessionId) {
      if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) return
      var ids = readClosedSessions()
      if (ids.indexOf(sessionId) === -1) ids.push(sessionId)
      if (ids.length > 100) ids = ids.slice(ids.length - 100)
      writeJsonStore(CLOSED_SESSIONS_KEY, { ids: ids })
      installClosedSessionStyle()
    }

    function readSessionEntries() {
      var value = readJsonStore(SESSIONS_KEY)
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }

    function getSessionEntry(sessionId) {
      if (typeof sessionId !== 'string') return null
      var entries = readSessionEntries()
      return Object.prototype.hasOwnProperty.call(entries, sessionId) ? entries[sessionId] : null
    }

    function putSessionEntry(sessionId, entry) {
      var entries = readSessionEntries()
      entries[sessionId] = entry
      writeJsonStore(SESSIONS_KEY, entries)
      notifyEntriesChanged()
    }

    function removeSessionEntry(sessionId) {
      var entries = readSessionEntries()
      if (!Object.prototype.hasOwnProperty.call(entries, sessionId)) return
      delete entries[sessionId]
      if (Object.keys(entries).length === 0) {
        try {
          window.localStorage.removeItem(SESSIONS_KEY)
        } catch {
          /* storage unavailable */
        }
      } else {
        writeJsonStore(SESSIONS_KEY, entries)
      }
      notifyEntriesChanged()
    }

    /** Quotes stored on one quote-ask entry, with their optional exact anchors. */
    function quoteItemsOfEntry(entry) {
      if (entry === null || typeof entry !== 'object') return []
      var items = []
      if (Array.isArray(entry.quotes)) {
        for (var item of entry.quotes) {
          if (typeof item === 'string') {
            if (item.trim().length > 0) items.push({ text: item, anchor: null })
          } else if (item !== null && typeof item === 'object' && typeof item.text === 'string' && item.text.trim().length > 0) {
            items.push({ text: item.text, anchor: item.anchor !== undefined ? item.anchor : null })
          }
        }
      } else if (typeof entry.quote === 'string' && entry.quote.trim().length > 0) {
        items.push({ text: entry.quote, anchor: null })
      }
      return items
    }

    /* --------------------------------------------------------------------- *
     * "添加至对话": quote attachments for the MAIN conversation's next turn.
     * The Host owns the model-injection state; this map only drives the chip.
     * --------------------------------------------------------------------- */

    function normalizeMainQuoteItems(rawItems) {
      var items = []
      if (!Array.isArray(rawItems)) return items
      for (var item of rawItems) {
        var text = ''
        var anchor = null
        if (typeof item === 'string') {
          text = normalizeQuote(item)
        } else if (item !== null && typeof item === 'object') {
          text = normalizeQuote(item.text)
          anchor = item.anchor !== undefined ? item.anchor : null
        }
        if (text.length > 0) items.push({ text: text, anchor: anchor })
      }
      return items
    }

    function readMainQuoteMap() {
      var value = readJsonStore(MAIN_QUOTES_KEY)
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
      return value
    }

    function mainQuoteItemsForSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return []
      var map = readMainQuoteMap()
      return normalizeMainQuoteItems(map[sessionId])
    }

    function setMainQuoteItemsForSession(sessionId, items) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      var map = readMainQuoteMap()
      if (items.length === 0) delete map[sessionId]
      else map[sessionId] = items
      if (Object.keys(map).length === 0) {
        try {
          window.localStorage.removeItem(MAIN_QUOTES_KEY)
        } catch {
          /* storage unavailable */
        }
      } else {
        writeJsonStore(MAIN_QUOTES_KEY, map)
      }
      notifyEntriesChanged()
    }

    function clearMainQuotesLocal() {
      try {
        window.localStorage.removeItem(MAIN_QUOTES_KEY)
      } catch {
        /* storage unavailable */
      }
      notifyEntriesChanged()
    }

    /** Newest open side chat opened from one main conversation, or null. */
    function findEntryForMainSession(mainSessionId) {
      if (typeof mainSessionId !== 'string' || mainSessionId.length === 0) return null
      var entries = readSessionEntries()
      var best = null
      var bestCreatedAt = -1
      for (var sessionId of Object.keys(entries)) {
        var entry = entries[sessionId]
        if (entry === null || typeof entry !== 'object') continue
        if (entry.mainSessionId !== mainSessionId) continue
        var createdAt = Number(entry.createdAt)
        if (!Number.isFinite(createdAt)) createdAt = 0
        if (createdAt < bestCreatedAt) continue
        bestCreatedAt = createdAt
        best = { sessionId: sessionId, entry: entry }
      }
      return best
    }

    function notifyEntriesChanged() {
      try {
        if (typeof window.dispatchEvent === 'function' && typeof window.CustomEvent === 'function') {
          window.dispatchEvent(new window.CustomEvent(ENTRIES_CHANGED_EVENT))
        }
      } catch {
        /* a missing CustomEvent only means the chip refreshes on its next mount */
      }
    }

    function subscribeEntriesChanged(listener) {
      try {
        window.addEventListener(ENTRIES_CHANGED_EVENT, listener)
        return function () {
          window.removeEventListener(ENTRIES_CHANGED_EVENT, listener)
        }
      } catch {
        return function () {}
      }
    }

    function readPendingList() {
      var value = readJsonStore(PENDING_KEY)
      if (!Array.isArray(value)) return []
      return value.filter(function (item) {
        return item !== null && typeof item === 'object'
      })
    }

    function writePendingList(list) {
      if (list.length === 0) {
        try {
          window.localStorage.removeItem(PENDING_KEY)
        } catch {
          /* storage unavailable */
        }
        return
      }
      writeJsonStore(PENDING_KEY, list)
    }

    function addPendingItem(item) {
      var list = readPendingList().filter(function (existing) {
        if (item.sideChatId && existing.sideChatId === item.sideChatId) return false
        if (!item.sideChatId && existing.sessionId === item.sessionId) return false
        return true
      })
      list.push(item)
      writePendingList(list)
    }

    function removePendingItem(sideChatId, sessionId) {
      writePendingList(
        readPendingList().filter(function (existing) {
          if (sideChatId && existing.sideChatId === sideChatId) return false
          if (!sideChatId && sessionId && existing.sessionId === sessionId) return false
          return true
        }),
      )
    }

    /* --------------------------------------------------------------------- *
     * DSH's own per-session client state.
     *
     * The shared Conversation UI persists its composer draft at
     * `dsh.conversation.<sessionId>` in localStorage. Our prefill puts the
     * quoted excerpt there, so deleting only the Host-side session would leave
     * that draft (and the excerpt) behind on disk. The quote-ask close path
     * therefore also removes every `dsh.conversation.<sessionId>[...]` key and
     * remembers recently deleted ids so a failed retry can finish the scrub.
     * --------------------------------------------------------------------- */

    var GRAVEYARD_KEY = 'dsh-quote-ask.graveyard.v1'
    /** Header of the composer prefill; only this plugin writes it. */
    var LEGACY_DRAFT_MARKER = '我在 DSH 主对话中选中'

    function readGraveyard() {
      var value = readJsonStore(GRAVEYARD_KEY)
      if (!Array.isArray(value)) return []
      return value.filter(function (item) {
        return typeof item === 'string' && item.length > 0
      })
    }

    function rememberDeletedSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      var list = readGraveyard()
      if (list.indexOf(sessionId) !== -1) return
      list.push(sessionId)
      writeJsonStore(GRAVEYARD_KEY, list.slice(-100))
    }

    /** Drop the retry record once the session's drafts and Host artifacts are gone. */
    function forgetDeletedSessionRecord(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      var list = readGraveyard()
      var next = list.filter(function (item) {
        return item !== sessionId
      })
      if (next.length === list.length) return
      if (next.length === 0) {
        try {
          window.localStorage.removeItem(GRAVEYARD_KEY)
        } catch {
          /* storage unavailable */
        }
        return
      }
      writeJsonStore(GRAVEYARD_KEY, next)
    }

    /** Remove DSH's draft/view cache for one deleted quote-ask session. */
    function removeConversationDraftKeys(sessionId) {
      try {
        var storage = window.localStorage
        if (!storage || typeof storage.length !== 'number') return
        var prefix = 'dsh.conversation.' + sessionId
        var doomed = []
        for (var index = 0; index < storage.length; index += 1) {
          var key = storage.key(index)
          if (typeof key === 'string' && (key === prefix || key.indexOf(prefix + '.') === 0)) doomed.push(key)
        }
        for (var removeIndex = 0; removeIndex < doomed.length; removeIndex += 1) {
          storage.removeItem(doomed[removeIndex])
        }
      } catch {
        /* storage unavailable; the host cleanup still removes the session */
      }
    }

    /** Whether DSH still keeps any draft/view key for one session. */
    function hasConversationDraftKeys(sessionId) {
      try {
        var storage = window.localStorage
        if (!storage || typeof storage.length !== 'number') return false
        var prefix = 'dsh.conversation.' + sessionId
        for (var index = 0; index < storage.length; index += 1) {
          var key = storage.key(index)
          if (typeof key === 'string' && (key === prefix || key.indexOf(prefix + '.') === 0)) return true
        }
        return false
      } catch {
        return false
      }
    }

    /**
     * DSH can rewrite the composer draft during tab unmount, after our close
     * handler already scrubbed it. Remove the keys once more shortly after
     * cleanup, and only then retire the graveyard record.
     */
    function scheduleDraftKeyScrub(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      removeConversationDraftKeys(sessionId)
      if (!hasConversationDraftKeys(sessionId)) forgetDeletedSessionRecord(sessionId)
      var delays = [1500, 6000]
      for (var index = 0; index < delays.length; index += 1) {
        window.setTimeout(function () {
          try {
            removeConversationDraftKeys(sessionId)
            if (!hasConversationDraftKeys(sessionId)) forgetDeletedSessionRecord(sessionId)
          } catch {
            /* storage unavailable */
          }
        }, delays[index])
      }
    }

    /** Keep only graveyard ids whose draft keys still exist (late-write retries). */
    function pruneGraveyardRecords() {
      var list = readGraveyard()
      var kept = list.filter(function (sessionId) {
        return hasConversationDraftKeys(sessionId)
      })
      if (kept.length !== list.length) {
        if (kept.length === 0) {
          try {
            window.localStorage.removeItem(GRAVEYARD_KEY)
          } catch {
            /* storage unavailable */
          }
        } else {
          writeJsonStore(GRAVEYARD_KEY, kept)
        }
      }
    }

    function forgetLocalSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      rememberDeletedSession(sessionId)
      removeConversationDraftKeys(sessionId)
    }

    /**
     * One-time scrub for drafts written by this plugin before the close path
     * cleared DSH's own draft keys. The prompt header is unique to this plugin,
     * so only our own leftover drafts are removed.
     */
    function scrubLegacySideChatLocalState() {
      try {
        var storage = window.localStorage
        if (!storage || typeof storage.length !== 'number') return
        var graveyard = readGraveyard()
        for (var id = 0; id < graveyard.length; id += 1) removeConversationDraftKeys(graveyard[id])
        var doomed = []
        for (var index = 0; index < storage.length; index += 1) {
          var key = storage.key(index)
          if (typeof key !== 'string' || key.indexOf('dsh.conversation.') !== 0) continue
          var value = storage.getItem(key)
          if (typeof value === 'string' && value.indexOf(LEGACY_DRAFT_MARKER) !== -1) doomed.push(key)
        }
        for (var removeIndex = 0; removeIndex < doomed.length; removeIndex += 1) {
          storage.removeItem(doomed[removeIndex])
        }
        pruneGraveyardRecords()
      } catch {
        /* a broken storage must not stop plugin activation */
      }
    }

    /* --------------------------------------------------------------------- *
     * Startup purge: fork side chats persist across a DSH restart, so their
     * localStorage entries and saved tabs are kept. Only the pre-fork (v1.1)
     * entries are session-scoped: when DSH is quit and reopened, remove those
     * entries, drafts and restored sidebar tabs so no "未分组" leftovers or
     * broken tabs survive. A page reload (Ctrl+R) keeps everything either way,
     * because the Host process and quote-ask sessions are still alive.
     * --------------------------------------------------------------------- */

    var BOOT_MARKER_KEY = 'dsh-quote-ask.booted.v1'

    /** Side chats cleaned because their main was archived; closing their tab must not call /cleanup (it unarchives ids). */
    var archiveSuppressClose = Object.create(null)

    function shouldPurgeSideChatState() {
      try {
        var session = window.sessionStorage
        if (session && typeof session.getItem === 'function') {
          if (session.getItem(BOOT_MARKER_KEY) === '1') return false
          session.setItem(BOOT_MARKER_KEY, '1')
          return true
        }
      } catch {
        /* fall through to navigation timing */
      }
      try {
        var navigation = window.performance !== undefined && typeof window.performance.getEntriesByType === 'function'
          ? window.performance.getEntriesByType('navigation')[0]
          : null
        return !(navigation !== null && navigation !== undefined && navigation.type === 'reload')
      } catch {
        return true
      }
    }

    /**
     * Remove quoteask tabs from DSH's saved right-sidebar layouts, leaving other
     * plugins' tabs intact. Returns the removed {sessionId, tabId} pairs so any
     * already-restored tabs can be closed through the sidebar API.
     */
    function scrubSideChatTabsFromSavedLayouts() {
      var pairs = []
      try {
        var storage = window.localStorage
        if (!storage || typeof storage.length !== 'number') return pairs
        var keys = []
        for (var index = 0; index < storage.length; index += 1) {
          var key = storage.key(index)
          if (typeof key === 'string' && key.indexOf('dsh.sidebar-right.') === 0) keys.push(key)
        }
        for (var keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
          var storageKey = keys[keyIndex]
          var parsed = null
          try {
            parsed = JSON.parse(storage.getItem(storageKey))
          } catch {
            continue
          }
          var bySession = parsed !== null && typeof parsed === 'object' ? parsed.bySession : null
          if (bySession === null || typeof bySession !== 'object') continue
          var changed = false
          for (var sessionId of Object.keys(bySession)) {
            var surface = bySession[sessionId]
            var layout = surface !== null && typeof surface === 'object' ? surface.layout : null
            if (layout === null || typeof layout !== 'object') continue
            var removed = {}
            if (layout.tabs !== null && typeof layout.tabs === 'object') {
              for (var tabId of Object.keys(layout.tabs)) {
                var tab = layout.tabs[tabId]
                if (tab === null || typeof tab !== 'object') continue
                var contentId = typeof tab.contentId === 'string' ? tab.contentId : ''
                if (tab.kind === 'quoteask' || contentId.indexOf('dsh-resource://quoteask/') === 0
                  || tab.kind === 'sidechat' || contentId.indexOf('dsh-resource://sidechat/') === 0) {
                  var ownerSessionId = parseAddress(contentId)
                  var ownerEntry = ownerSessionId === null ? null : getSessionEntry(ownerSessionId)
                  if (ownerEntry !== null && ownerEntry.fork === true) continue
                  delete layout.tabs[tabId]
                  removed[tabId] = true
                  changed = true
                }
              }
            }
            var removedIds = Object.keys(removed)
            if (removedIds.length === 0) continue
            pairs.push({ sessionId: sessionId, tabIds: removedIds })
            if (layout.nodes !== null && typeof layout.nodes === 'object') {
              for (var paneId of Object.keys(layout.nodes)) {
                var pane = layout.nodes[paneId]
                if (pane === null || typeof pane !== 'object' || !Array.isArray(pane.tabs)) continue
                pane.tabs = pane.tabs.filter(function (id) {
                  return removed[id] !== true
                })
                if (typeof pane.activeTabId === 'string' && removed[pane.activeTabId] === true) {
                  if (pane.tabs.length > 0) pane.activeTabId = pane.tabs[0]
                  else delete pane.activeTabId
                }
              }
            }
          }
          if (changed) {
            try {
              storage.setItem(storageKey, JSON.stringify(parsed))
            } catch {
              /* storage unavailable */
            }
          }
        }
      } catch {
        /* layout scrub is best effort */
      }
      return pairs
    }

    /**
     * One-time cleanup for the pre-rename plugin. The old localStorage keys and
     * restored ``sidechat`` tabs must not survive the rebrand; the new Host also
     * uses a different data directory.
     */
    function purgeLegacyQuoteAskState() {
      try {
        var storage = window.localStorage
        if (!storage) return
        var legacySessionsKey = 'dsh-side-chat.sessions.v1'
        try {
          var oldEntries = JSON.parse(storage.getItem(legacySessionsKey) || '{}')
          for (var oldSessionId of Object.keys(oldEntries)) removeConversationDraftKeys(oldSessionId)
        } catch {
          /* ignore malformed legacy state */
        }
        var legacyKeys = [
          legacySessionsKey,
          'dsh-side-chat.pending.v1',
          'dsh-side-chat.graveyard.v1',
          'dsh-side-chat.main-quotes.v1',
        ]
        for (var key of legacyKeys) storage.removeItem(key)
      } catch {
        /* storage unavailable */
      }
    }

    function purgeSideChatStateOnBoot(scope) {
      if (!shouldPurgeSideChatState()) return
      try {
        var entries = readSessionEntries()
        var kept = {}
        for (var sessionId of Object.keys(entries)) {
          var entry = entries[sessionId]
          if (entry !== null && typeof entry === 'object' && entry.fork === true) {
            kept[sessionId] = entry
            continue
          }
          removeConversationDraftKeys(sessionId)
        }
        var storage = window.localStorage
        if (storage) {
          if (Object.keys(kept).length > 0) writeJsonStore(SESSIONS_KEY, kept)
          else storage.removeItem(SESSIONS_KEY)
          storage.removeItem(MAIN_QUOTES_KEY)
        }
      } catch {
        /* storage unavailable */
      }
      var staleTabs = scrubSideChatTabsFromSavedLayouts()
      notifyEntriesChanged()
      closeStaleQuoteAskTabs(scope, staleTabs)
    }

    /** Close saved quoteask tabs whose owner is gone; retried while the sidebar adopts them. */
    function closeStaleQuoteAskTabs(scope, pairs) {
      if (pairs.length === 0) return
      var delays = [300, 1200, 2600]
      for (var delayIndex = 0; delayIndex < delays.length; delayIndex += 1) {
        window.setTimeout(function () {
          try {
            var sidebar = scope.sidebarRight
            if (sidebar === null || sidebar === undefined || typeof sidebar.closeIn !== 'function') return
            for (var pairIndex = 0; pairIndex < pairs.length; pairIndex += 1) {
              var pair = pairs[pairIndex]
              for (var tabIndex = 0; tabIndex < pair.tabIds.length; tabIndex += 1) {
                try {
                  sidebar.closeIn(pair.sessionId, pair.tabIds[tabIndex])
                } catch {
                  /* tab may not be adopted yet */
                }
              }
            }
          } catch {
            /* best effort */
          }
        }, delays[delayIndex])
      }
    }

    /* --------------------------------------------------------------------- *
     * Archived main conversations take their side chats with them. The
     * workspace client model carries DSH's authoritative archive set; when a
     * main joins it, every side chat whose `mainSessionId` is archived loses
     * its client state and its tab. The Host archive listener deletes the
     * durable artifacts; closing a tab here must not go through /cleanup (that
     * route unarchives the side's session id).
     * --------------------------------------------------------------------- */

    /**
     * Remove the browser-side state of the listed side-chat sessions:
     * sessions.v1 entry, quote-history key, DSH draft, the side's own sidebar
     * state, its quoteask tab in saved layouts, and a live tab.
     * Main-conversation keys and other plugins' tabs are untouched.
     * @returns number of side chats cleaned.
     */
    function reapSideChatSessions(scope, sideSessionIds) {
      if (!Array.isArray(sideSessionIds) || sideSessionIds.length === 0) return 0
      var doomed = []
      for (var index = 0; index < sideSessionIds.length; index += 1) {
        var sessionId = sideSessionIds[index]
        if (typeof sessionId === 'string' && sessionId.length > 0 && getSessionEntry(sessionId) !== null) doomed.push(sessionId)
      }
      if (doomed.length === 0) return 0
      for (var item of doomed) {
        archiveSuppressClose[item] = true
        stopSideChatAutoTitle(item)
        forgetLocalSession(item)
        removeSessionEntry(item)
        removeQuoteHistoryForSession(item)
        try {
          window.localStorage.removeItem('dsh.sidebar-right.v1.' + item)
        } catch {
          /* storage unavailable */
        }
      }
      notifyEntriesChanged()
      closeStaleQuoteAskTabs(scope, scrubSideChatTabsFromSavedLayouts())
      for (var cleaned of doomed) scheduleDraftKeyScrub(cleaned)
      return doomed.length
    }

    /**
     * Reap every side chat whose main conversation is in `archivedIds` (DSH's
     * authoritative archive set from the workspace client model).
     * @returns number of side chats cleaned.
     */
    function reapArchivedSideChats(scope, archivedIds) {
      if (!Array.isArray(archivedIds) || archivedIds.length === 0) return 0
      var archived = Object.create(null)
      for (var index = 0; index < archivedIds.length; index += 1) {
        if (typeof archivedIds[index] === 'string' && archivedIds[index].length > 0) archived[archivedIds[index]] = true
      }
      var entries = readSessionEntries()
      var doomed = []
      for (var sessionId of Object.keys(entries)) {
        var entry = entries[sessionId]
        if (entry === null || typeof entry !== 'object') continue
        var mainSessionId = typeof entry.mainSessionId === 'string' ? entry.mainSessionId : ''
        if (mainSessionId.length === 0 || mainSessionId === sessionId) continue
        if (archived[mainSessionId] === true) doomed.push(sessionId)
      }
      return reapSideChatSessions(scope, doomed)
    }

    /**
     * Boot self-heal for dead fork entries: ask the Host which candidate side
     * sessions still have a fork marker, then clean the entries the Host no
     * longer knows (an old cleanup that the browser missed, a marker deleted
     * before this feature, ...). A live marker is always kept; an unavailable
     * Host (failed query) changes nothing.
     */
    async function pruneDeadSideChatEntries(scope) {
      var entries = readSessionEntries()
      var candidates = []
      for (var sessionId of Object.keys(entries)) {
        var entry = entries[sessionId]
        if (entry === null || typeof entry !== 'object' || entry.fork !== true) continue
        if (typeof entry.mainSessionId !== 'string' || entry.mainSessionId.length === 0 || entry.mainSessionId === sessionId) continue
        candidates.push(sessionId)
      }
      if (candidates.length === 0) return 0
      var data = null
      try {
        data = await hostPost('side-status', { sessionIds: candidates })
      } catch {
        return 0
      }
      if (data === null || typeof data !== 'object' || !Array.isArray(data.alive)) return 0
      var alive = Object.create(null)
      for (var index = 0; index < data.alive.length; index += 1) alive[data.alive[index]] = true
      var dead = candidates.filter(function (id) { return alive[id] !== true })
      return reapSideChatSessions(scope, dead)
    }

    /**
     * Subscribe to DSH's authoritative archive set (the workspace client model).
     * Runs on the current snapshot and every change: archived-main side chats
     * are reaped. `ctx.inject(['workspaces'])` supplies the service when present.
     */
    function installArchivedSideChatReaper(scope) {
      var workspaces = scope.workspaces
      var list = workspaces !== null && workspaces !== undefined ? workspaces.list : null
      if (list === null || list === undefined || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') return
      var lastKey = null
      var run = function () {
        try {
          var snapshot = list.getSnapshot()
          var ids = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds : []
          var key = ids.join('\n')
          if (key === lastKey) return
          lastKey = key
          reapArchivedSideChats(scope, ids)
        } catch {
          /* archive cleanup must never break the workspace UI */
        }
      }
      var unsubscribe = list.subscribe(run)
      scope.effect(function () {
        return function () {
          if (typeof unsubscribe === 'function') unsubscribe()
        }
      }, 'quote-ask: archive reaper subscription')
      run()
      // Old cleanup paths could leave a fork entry behind without an archive
      // event; ask the Host once whether each fork entry's marker still exists.
      void pruneDeadSideChatEntries(scope)
    }

    /* --------------------------------------------------------------------- *
     * Host RPC (plain same-origin POST; absolute path, which the Desktop
     * preload bridge forwards and the Web page resolves relative to its own
     * origin).
     * --------------------------------------------------------------------- */

    async function hostPost(endpoint, payload) {
      var response = await fetch(ROUTE + '/' + endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload || {}),
      })
      var data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || data === null || data.ok !== true) {
        var detail = data && typeof data.error === 'string' ? data.error : 'HTTP ' + String(response.status)
        throw new Error(detail)
      }
      return data
    }

    /* --------------------------------------------------------------------- *
     * Right-sidebar tab: title, body and the embedded conversation.
     * --------------------------------------------------------------------- */

    /** Tab/panel title of one side chat: never carries the `侧聊·` prefix. */
    function displayTitleOf(entry) {
      if (entry === null || typeof entry !== 'object') return '侧聊'
      var title = typeof entry.title === 'string' ? entry.title.trim() : ''
      if (title.indexOf('侧聊·') === 0) title = title.slice('侧聊·'.length).trim()
      if (title.length > 0) return title
      var mainTitle = typeof entry.mainTitle === 'string' ? entry.mainTitle.trim() : ''
      return mainTitle.length > 0 ? mainTitle : '侧聊'
    }

    /**
     * Left conversation-overview title of one side chat: always carries the
     * `侧聊·` prefix so it is never mistaken for a main conversation.
     */
    function sessionTitleOf(entry) {
      var display = displayTitleOf(entry)
      return display.indexOf('侧聊·') === 0 ? display : '侧聊·' + display
    }

    /**
     * Rename the actual session (the row in the left conversation overview) to
     * the prefixed title. The tab label comes from `displayTitleOf`, so the two
     * surfaces intentionally differ.
     */
    async function applySideChatSessionTitle(scope, sessionId, entry) {
      var desired = sessionTitleOf(entry)
      if (entry !== null && typeof entry === 'object') {
        if (typeof entry.sessionTitle === 'string' && entry.sessionTitle === desired) return
        var latest = getSessionEntry(sessionId)
        if (latest !== null) {
          latest.sessionTitle = desired
          putSessionEntry(sessionId, latest)
        }
      }
      await renameSideSession(scope, sessionId, desired)
    }

    function titleForAddress(address) {
      try {
        var sessionId = parseAddress(address)
        var entry = sessionId === null ? null : getSessionEntry(sessionId)
        if (entry !== null) return displayTitleOf(entry)
      } catch {
        /* fall back to the fixed title */
      }
      return '侧聊'
    }

    /** Read one conversation's display title from the client list snapshot. */
    function readMainTitle(scope, sessionId) {
      try {
        var state = scope.sessions.list && typeof scope.sessions.list.getSnapshot === 'function'
          ? scope.sessions.list.getSnapshot()
          : null
        var summary = state && state.byId ? state.byId[sessionId] : null
        var title = summary && typeof summary.title === 'string' ? summary.title.trim() : ''
        return title.length > 0 ? title.slice(0, 80) : ''
      } catch {
        return ''
      }
    }

    /** Force the shared conversation occurrence to its Chat view (official ui-subagent pattern). */
    function SideChatViews(props) {
      return props.renderSlot('conversation.session', { view: 'chat' })
    }

    /** Hide fork-only chrome that makes sense only in the main transcript. */
    var SIDE_CHAT_HIDDEN_LABELS = ['加载更早', 'Load earlier', '以前を読み込む', 'Cargar antes', 'Charger plus tôt', 'Früher laden', 'Загрузить раньше', 'Carregar mais cedo']
    function maskSideChatChrome(root) {
      if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return
      var buttons = root.querySelectorAll('button')
      for (var index = 0; index < buttons.length; index += 1) {
        var button = buttons[index]
        var text = typeof button.textContent === 'string' ? button.textContent.trim() : ''
        if (SIDE_CHAT_HIDDEN_LABELS.indexOf(text) === -1) continue
        var row = button.parentElement
        if (row !== null && row !== undefined) row.classList.add('dsh-quote-ask-hidden-chrome')
      }
    }

    /** Form-only mask: inherited fork history stays in the model, not the UI. */
    function maskInheritedSideChatRows(root, sessionId) {
      if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return
      var entry = getSessionEntry(sessionId)
      if (entry === null || entry.fork !== true) return
      var rows = root.querySelectorAll('[data-chat-turn]')
      if (rows.length === 0) return
      var cutoff = typeof entry.inheritedTurn === 'number' ? entry.inheritedTurn : null
      if (cutoff === null) {
        var max = -1
        for (var index = 0; index < rows.length; index += 1) {
          var value = Number(rows[index].getAttribute('data-chat-turn'))
          if (Number.isFinite(value) && value > max) max = value
        }
        if (max < 0) return
        cutoff = max
        entry.inheritedTurn = cutoff
        putSessionEntry(sessionId, entry)
      }
      for (var rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        var turn = Number(rows[rowIndex].getAttribute('data-chat-turn'))
        if (Number.isFinite(turn) && turn <= cutoff) rows[rowIndex].classList.add('dsh-quote-ask-inherited-row')
      }
    }

    function makeConversationPanel() {
      return function SideChatConversation(props) {
        var sessionId = typeof props.sessionId === 'string' ? props.sessionId : null
        var rootRef = React.useRef(null)
        React.useEffect(
          function () {
            if (sessionId === null) return undefined
            var root = rootRef.current
            maskInheritedSideChatRows(root, sessionId)
            maskSideChatChrome(root)
            if (root === null || typeof MutationObserver !== 'function') return undefined
            var observer = new MutationObserver(function () {
              maskInheritedSideChatRows(rootRef.current, sessionId)
              maskSideChatChrome(rootRef.current)
            })
            try {
              observer.observe(root, { childList: true, subtree: true })
            } catch {
              return undefined
            }
            return function () {
              observer.disconnect()
            }
          },
          [sessionId],
        )
        var body = null
        try {
          body = props.renderFactorySlot(
            'conversation.content',
            {
              variant: 'embedded',
              phase: 'active',
              hero: false,
            },
            { slots: { views: SideChatViews } },
          )
        } catch (error) {
          body = h('div', { className: 'dsh-quote-ask-message' }, 'side chat view failed: ' + messageOf(error))
        }
        return h(
          'div',
          { ref: rootRef, className: 'dsh-quote-ask-conversation', 'data-dsh-quote-ask-conversation': sessionId || '' },
          body,
        )
      }
    }

    function makeTabBody() {
      return function SideChatTabBody(props) {
        var info = props.useTabInfo()
        var tab = info && info.tab ? info.tab : null
        var address = tab && typeof tab.contentId === 'string' ? tab.contentId : ''
        var resource = props.useResource(address)
        var rootRef = React.useRef(null)
        React.useEffect(
          function () {
            // Fill the pane body down to the window bottom regardless of what
            // height its slot wrapper establishes: the conversation then has a
            // definite height and its sticky composer sits at the bottom.
            try {
              var root = rootRef.current
              if (root === null || root === undefined) return undefined
              var apply = function () {
                try {
                  var rect = root.getBoundingClientRect()
                  if (rect.width === 0 && rect.height === 0) return
                  var available = Math.max(240, Math.floor(window.innerHeight - rect.top - 8))
                  root.style.height = available + 'px'
                  root.style.minHeight = available + 'px'
                } catch {
                  /* keep the CSS fallback */
                }
              }
              apply()
              window.addEventListener('resize', apply)
              return function () {
                window.removeEventListener('resize', apply)
              }
            } catch {
              return undefined
            }
          },
          [address, resource.status],
        )
        if (!address) return null
        if (resource.status === 'failed') {
          return h('div', { className: 'dsh-quote-ask-message' }, '这条侧边聊天已经结束：会话不存在或已被清理。')
        }
        var value = resource.value
        if (!value || !value.reference) {
          return h('div', { className: 'dsh-quote-ask-message' }, '正在打开侧边聊天…')
        }
        var Provider = props.SessionProvider
        if (!Provider) {
          return h('div', { className: 'dsh-quote-ask-message' }, '侧边聊天无法渲染：缺少会话上下文。')
        }
        var inner = props.renderSlot ? props.renderSlot(CONVERSATION_SLOT, {}) : null
        // The pane body gives this root no definite height in some layouts, so
        // the tab root and its conversation wrapper both participate in the
        // flex chain: the wrapper stretches horizontally (column flex) and grows
        // vertically, which keeps the composer at the bottom.
        return h(
          'div',
          { ref: rootRef, className: 'dsh-quote-ask-tab', 'data-dsh-quote-ask-tab': address },
          h('div', { className: 'dsh-quote-ask-conversation' }, h(Provider, { session: value.reference }, inner)),
        )
      }
    }

    /* --------------------------------------------------------------------- *
     * Quote chip inside the composer tool row. The excerpts themselves are a
     * model-side concern; the chip is the only visible representation and its
     * panel lists every quote on its own line.
     * --------------------------------------------------------------------- */

    function makeQuoteChip(scope) {
      return function SideChatQuoteChip(props) {
        var version = React.useState(0)
        var setVersion = version[1]
        var openState = React.useState(false)
        var open = openState[0]
        var setOpen = openState[1]
        var rectState = React.useState(null)
        var rect = rectState[0]
        var setRect = rectState[1]
        var deletingState = React.useState(null)
        var deletingIndex = deletingState[0]
        var setDeletingIndex = deletingState[1]
        var errorState = React.useState(null)
        var deleteError = errorState[0]
        var setDeleteError = errorState[1]
        var buttonRef = React.useRef(null)
        var hoverOpenTimerRef = React.useRef(null)
        var hoverCloseTimerRef = React.useRef(null)
        var sessionId = typeof props.sessionId === 'string' ? props.sessionId : null
        var sideEntry = sessionId === null ? null : getSessionEntry(sessionId)
        var isSide = sideEntry !== null
        var quoteItems = isSide ? quoteItemsOfEntry(sideEntry) : mainQuoteItemsForSession(sessionId)
        var quotes = quoteItems.map(function (item) {
          return item.text
        })
        React.useEffect(function () {
          var off = subscribeEntriesChanged(function () {
            setVersion(function (value) {
              return value + 1
            })
          })
          return function () {
            off()
            if (hoverOpenTimerRef.current !== null) window.clearTimeout(hoverOpenTimerRef.current)
            if (hoverCloseTimerRef.current !== null) window.clearTimeout(hoverCloseTimerRef.current)
          }
        }, [])
        React.useEffect(
          function () {
            if (!open) return undefined
            function onPointerDown(event) {
              var target = event.target
              if (target !== null && typeof target.closest === 'function'
                && (target.closest('.dsh-quote-ask-quotes-panel') !== null || target.closest('.dsh-quote-ask-quote-chip') !== null)) {
                return
              }
              setOpen(false)
            }
            function onKeyDown(event) {
              if (event.key === 'Escape') setOpen(false)
            }
            document.addEventListener('pointerdown', onPointerDown, true)
            document.addEventListener('keydown', onKeyDown, true)
            return function () {
              document.removeEventListener('pointerdown', onPointerDown, true)
              document.removeEventListener('keydown', onKeyDown, true)
            }
          },
          [open],
        )
        // The panel is fixed-positioned from the chip's measured rect. Re-measure
        // on resize/scroll so it never overflows after the window or sidebar
        // changes size (including fullscreen).
        React.useEffect(
          function () {
            if (!open) return undefined
            function syncRect() {
              var button = buttonRef.current
              if (button === null || button === undefined || typeof button.getBoundingClientRect !== 'function') return
              var next = button.getBoundingClientRect()
              if (next.width === 0 && next.height === 0) {
                setOpen(false)
                return
              }
              setRect(next)
            }
            syncRect()
            var container = null
            try {
              var button = buttonRef.current
              if (button !== null && button !== undefined && typeof button.closest === 'function') {
                container = button.closest('.dsh-quote-ask-conversation')
                  || button.closest('[data-conversation-content]')
                  || button.closest('[data-sidebar-right-session]')
              }
            } catch {
              container = null
            }
            var resizeObserver = null
            if (container !== null && container !== undefined && typeof ResizeObserver === 'function') {
              try {
                resizeObserver = new ResizeObserver(syncRect)
                resizeObserver.observe(container)
              } catch {
                resizeObserver = null
              }
            }
            window.addEventListener('resize', syncRect)
            window.addEventListener('scroll', syncRect, true)
            return function () {
              window.removeEventListener('resize', syncRect)
              window.removeEventListener('scroll', syncRect, true)
              if (resizeObserver !== null) resizeObserver.disconnect()
            }
          },
          [open],
        )
        // Main-conversation attachments live in the Host; after the awaiting turn
        // ends the Host clears them, so refresh the chip when the session goes
        // from running to idle (and once on mount).
        React.useEffect(
          function () {
            if (sessionId === null || quoteItems.length === 0) return undefined
            var cancelled = false
            var reference = null
            var off = null
            var wasRunning = false
            var initialized = false
            var baseline = null
            try {
              var baselineRow = latestUserRow(sessionId)
              if (baselineRow !== null) baseline = rowIdentity(baselineRow)
            } catch {
              /* the conversation may not be mounted yet */
            }
            function check() {
              try {
                var snapshot = reference !== null ? reference.binding.session.getSnapshot() : null
                var running = snapshot !== null && typeof snapshot === 'object' && snapshot.running === true
                if (!initialized) {
                  // Do not treat an already-running turn as a fresh turn when the
                  // chip mounts mid-answer: attachments belong to the NEXT turn.
                  initialized = true
                  wasRunning = running
                  return
                }
                if (running && !wasRunning) {
                  scheduleRecordSentMainQuotes(
                    sessionId,
                    quoteItems,
                    baseline,
                    isSide
                      ? function () {
                          clearSideChatQuoteEntry(sessionId, quoteItems)
                        }
                      : null,
                  )
                  // Delivery is the Host's `agent/pre-step` hook; the client no
                  // longer asks the Host to start the turn.
                }
                if (!running && wasRunning && !isSide) {
                  hostPost('end-main-quotes', { mainSessionId: sessionId }).catch(function () {
                    /* Host turn events are the primary path */
                  }).then(function () {
                    window.setTimeout(function () {
                      if (!cancelled) refreshMainQuotesFromHost(scope, sessionId)
                    }, 200)
                  })
                }
                wasRunning = running
              } catch {
                /* session reference may be closing */
              }
            }
            try {
              reference = scope.sessions.retain(sessionId, { source: 'mainQuotesChip' })
            } catch {
              return undefined
            }
            Promise.resolve(reference.ready).then(function () {
              if (cancelled) return
              try {
                off = reference.binding.session.subscribe(check)
                check()
              } catch {
                /* best effort */
              }
            }).catch(function () {
              /* the main session may already be gone */
            })
            if (!isSide) refreshMainQuotesFromHost(scope, sessionId)
            return function () {
              cancelled = true
              if (typeof off === 'function') {
                try {
                  off()
                } catch {
                  /* already detached */
                }
              }
              try {
                reference.release()
              } catch {
                /* already released */
              }
            }
          },
          [isSide, sessionId, quoteItems.length],
        )
        if (quotes.length === 0) return null
        function toggle() {
          var button = buttonRef.current
          if (button !== null && typeof button.getBoundingClientRect === 'function') {
            setRect(button.getBoundingClientRect())
          }
          setOpen(!open)
        }
        function clearHoverOpenTimer() {
          if (hoverOpenTimerRef.current !== null) {
            window.clearTimeout(hoverOpenTimerRef.current)
            hoverOpenTimerRef.current = null
          }
        }
        function clearHoverCloseTimer() {
          if (hoverCloseTimerRef.current !== null) {
            window.clearTimeout(hoverCloseTimerRef.current)
            hoverCloseTimerRef.current = null
          }
        }
        function scheduleHoverClose() {
          clearHoverCloseTimer()
          hoverCloseTimerRef.current = window.setTimeout(function () {
            hoverCloseTimerRef.current = null
            setOpen(false)
          }, 280)
        }
        function onChipEnter() {
          clearHoverCloseTimer()
          if (open) return
          clearHoverOpenTimer()
          hoverOpenTimerRef.current = window.setTimeout(function () {
            hoverOpenTimerRef.current = null
            var button = buttonRef.current
            if (button !== null && typeof button.getBoundingClientRect === 'function') {
              setRect(button.getBoundingClientRect())
            }
            setOpen(true)
          }, 320)
        }
        function deleteQuote(index) {
          var item = quoteItems[index]
          if (item === undefined) return
          setDeletingIndex(index)
          setDeleteError(null)
          if (isSide) {
            var sideChatId = sideEntry !== null && typeof sideEntry.sideChatId === 'string' ? sideEntry.sideChatId : null
            if (sideChatId === null) {
              setDeletingIndex(null)
              setDeleteError('侧边聊天不存在或已关闭')
              return
            }
            removeQuoteFromSideChat(scope, sessionId, sideChatId, item.text, item.anchor).then(
              function () {
                setDeletingIndex(null)
              },
              function (error) {
                setDeletingIndex(null)
                setDeleteError(messageOf(error))
              },
            )
            return
          }
          removeMainQuoteFromConversation(scope, sessionId, item.text, item.anchor).then(
            function () {
              setDeletingIndex(null)
            },
            function (error) {
              setDeletingIndex(null)
              setDeleteError(messageOf(error))
            },
          )
        }
        var chip = h(
          'button',
          {
            ref: buttonRef,
            type: 'button',
            className: 'dsh-quote-ask-quote-chip' + (open ? ' dsh-quote-ask-quote-chip-open' : ''),
            'aria-expanded': open ? 'true' : 'false',
            title: isSide ? '查看或删除引用片段' : '查看或删除本次提问附加的引用',
            onClick: toggle,
            onMouseEnter: onChipEnter,
            onMouseLeave: function () {
              clearHoverOpenTimer()
              scheduleHoverClose()
            },
          },
          h('span', null, '已选文本片段 · ' + quotes.length),
        )
        var panel = null
        if (open && rect !== null) {
          var viewportWidth = window.innerWidth || 1280
          var viewportHeight = window.innerHeight || 800
          // Fit the conversation/side-panel, not only the screen: the fixed
          // panel must shrink with the window and with a narrow side chat.
          var container = null
          try {
            var button = buttonRef.current
            if (button !== null && button !== undefined && typeof button.closest === 'function') {
              container = button.closest('.dsh-quote-ask-conversation')
                || button.closest('[data-conversation-content]')
                || button.closest('[data-sidebar-right-session]')
            }
          } catch {
            container = null
          }
          var containerRect = container !== null && container !== undefined && typeof container.getBoundingClientRect === 'function'
            ? container.getBoundingClientRect()
            : null
          var availableWidth = viewportWidth - 24
          if (containerRect !== null && containerRect.width > 0) availableWidth = Math.min(availableWidth, containerRect.width - 24)
          var width = Math.min(420, Math.max(80, availableWidth))
          var anchorRight = rect.right !== undefined ? rect.right : rect.left + rect.width
          var minLeft = 12
          var maxLeft = viewportWidth - width - 12
          if (containerRect !== null && containerRect.width > 0) {
            minLeft = Math.max(12, containerRect.left + 12)
            maxLeft = Math.min(maxLeft, containerRect.right - width - 12)
          }
          var left = Math.max(minLeft, Math.min(anchorRight - width, maxLeft))
          var maxHeight = Math.max(160, Math.min(420, rect.top - 24, viewportHeight - 24))
          panel = ReactDOM.createPortal(
            h(
              'div',
              {
                className: 'dsh-quote-ask-quotes-panel',
                style: { left: left + 'px', bottom: Math.max(12, viewportHeight - rect.top + 8) + 'px', width: width + 'px', maxWidth: 'calc(100vw - 24px)', maxHeight: maxHeight + 'px' },
                onMouseEnter: clearHoverCloseTimer,
                onMouseLeave: scheduleHoverClose,
              },
              h(
                'div',
                { className: 'dsh-quote-ask-quotes-head' },
                h('span', null, '已选文本片段（' + quotes.length + '）'),
                h(
                  'button',
                  { type: 'button', className: 'dsh-quote-ask-quotes-close', title: '关闭', onClick: function () { setOpen(false) } },
                  '×',
                ),
              ),
              h(
                'div',
                { className: 'dsh-quote-ask-quotes-list' },
                quoteItems.map(function (item, index) {
                  return h(
                    'div',
                    { className: 'dsh-quote-ask-quotes-item' },
                    h('span', { className: 'dsh-quote-ask-quotes-index' }, String(index + 1)),
                    h('div', { className: 'dsh-quote-ask-quotes-text' }, item.text),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-quote-ask-quotes-remove',
                        title: isSide ? '删除这条引用（侧聊上下文同步移除）' : '删除这条引用（下一次提问不再关联）',
                        disabled: deletingIndex === index,
                        onClick: function () { deleteQuote(index) },
                      },
                      deletingIndex === index ? '…' : '×',
                    ),
                  )
                }),
              ),
              deleteError === null ? null : h('div', { className: 'dsh-quote-ask-quotes-error' }, deleteError),
              h('div', { className: 'dsh-quote-ask-quotes-hint' }, '右键选中新文字可继续添加，点 × 删除该条'),
            ),
            document.body,
          )
        }
        return h(React.Fragment, null, chip, panel)
      }
    }

    /* --------------------------------------------------------------------- *
     * Selection menu (no official context-menu slot exists in 0.2.1-rc.2, so
     * the menu is a DOM extension anchored by the product's own DOM contract:
     * `[data-chat-flow]`, `[data-conversation-content]`,
     * `[data-conversation-session]`, `[data-sidebar-right-session]`).
     * --------------------------------------------------------------------- */

    /**
     * Capture which transcript row the selection belongs to and where exactly
     * the selected characters sit inside that row's rendered text. The Host
     * stores these facts in the anchor; the model only receives the excerpt and
     * a short before/after snippet (1.2.7), never offsets or the full message.
     */
    function captureQuoteAnchor(element, range) {
      try {
        var flow = element.closest('[data-chat-flow]')
        if (flow === null) return null
        var preRange = document.createRange()
        preRange.selectNodeContents(flow)
        preRange.setEnd(range.startContainer, range.startOffset)
        var charStart = preRange.toString().length
        var selected = range.toString()
        var charEnd = charStart + selected.length
        var messageText = typeof flow.textContent === 'string' ? flow.textContent : ''
        var turn = Number(flow.getAttribute('data-chat-turn'))
        return {
          nodeKey: flow.getAttribute('data-chat-node-key') || null,
          flowKey: flow.getAttribute('data-chat-flow-key') || null,
          flowKind: flow.getAttribute('data-chat-flow-kind') || null,
          turn: Number.isSafeInteger(turn) ? turn : null,
          charStart: charStart,
          charEnd: charEnd,
          messageLength: messageText.length,
          before: messageText.slice(Math.max(0, charStart - 600), charStart),
          after: messageText.slice(charEnd, charEnd + 600),
          messageText: messageText.slice(0, 12000),
        }
      } catch {
        return null
      }
    }

    function isOwnSideChatContent(element) {
      return typeof element.closest === 'function' && element.closest('[data-dsh-quote-ask-conversation]') !== null
    }

    function readSelectionTarget() {
      var selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
      var quote = normalizeQuote(selection.toString())
      if (quote.length === 0) return null
      var anchorNode = selection.anchorNode
      var element = anchorNode === null ? null : anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement
      if (element === null || typeof element.closest !== 'function') return null
      var flow = element.closest('[data-chat-flow]')
      if (flow === null) return null
      var content = element.closest('[data-conversation-content]')
      if (content === null || !content.contains(flow)) return null
      if (content.getAttribute('data-conversation-region') !== 'chat') return null
      if (element.closest('[contenteditable="true"], input, textarea') !== null) return null
      var mainSessionId = content.getAttribute('data-conversation-session')
      if (!mainSessionId) return null
      var owner = element.closest('[data-sidebar-right-session]')
      if (owner !== null && owner.getAttribute('data-sidebar-right-session') !== mainSessionId && !isOwnSideChatContent(element)) return null
      var ownSide = isOwnSideChatContent(element)
      var sideEntry = ownSide ? getSessionEntry(mainSessionId) : null
      if (ownSide && (sideEntry === null || sideEntry.fork !== true || typeof sideEntry.sideChatId !== 'string')) return null
      var anchor = captureQuoteAnchor(element, selection.getRangeAt(0))
      return {
        quote: quote,
        anchor: anchor,
        mainSessionId: mainSessionId,
        sideChatId: ownSide ? sideEntry.sideChatId : null,
        sideSessionId: ownSide ? mainSessionId : null,
      }
    }

    /**
     * Right-clicking blank main-conversation areas opens a fresh side chat with
     * no excerpt. User rows are included too, except for their actual content
     * surfaces: the text bubble, attachment/image windows, the quote-history
     * chip/panel, and action buttons. Dates and gaps inside the same user row
     * stay eligible. Assistant answers remain fully eligible.
     */
    var USER_CONTENT_BLOCK_SELECTOR = '[data-message-bubble], .dsh-quote-ask-history, button, img'
    function isBlockedUserContent(element) {
      if (element.closest(USER_CONTENT_BLOCK_SELECTOR) !== null) return true
      var attachments = element.closest('[data-message-attachments]')
      return attachments !== null && element.parentElement !== attachments
    }

    function readBlankTarget(event) {
      var target = event.target
      var element = target === null || target === undefined
        ? null
        : target.nodeType === 1
          ? target
          : target.parentElement
      if (element === null || typeof element.closest !== 'function') return null
      if (element.closest('[data-conversation-region="composer"]') !== null) return null
      var userRow = element.closest('[data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]')
      if (userRow !== null && isBlockedUserContent(element)) return null
      var content = element.closest('[data-conversation-content]')
      if (content === null) return null
      if (content.getAttribute('data-conversation-region') !== 'chat') return null
      var mainSessionId = content.getAttribute('data-conversation-session')
      if (!mainSessionId) return null
      var owner = element.closest('[data-sidebar-right-session]')
      if (owner !== null && owner.getAttribute('data-sidebar-right-session') !== mainSessionId) return null
      if (isOwnSideChatContent(element)) return null
      return { mainSessionId: mainSessionId }
    }

    function makeSelectionMenu(scope) {
      return function SelectionMenuHost() {
        var menuState = React.useState(null)
        var menu = menuState[0]
        var setMenu = menuState[1]
        var toastState = React.useState(null)
        var toast = toastState[0]
        var setToast = toastState[1]

        React.useEffect(function () {
          function onContextMenu(event) {
            try {
              var target = readSelectionTarget()
              var blank = target === null ? readBlankTarget(event) : null
              if (target === null && blank === null) return
              event.preventDefault()
              if (blank !== null) {
                setMenu({
                  kind: 'blank',
                  x: event.clientX,
                  y: event.clientY,
                  mainSessionId: blank.mainSessionId,
                })
                return
              }
              var directSide = target.sideChatId !== null && target.sideChatId !== undefined
              var appendSideChat = directSide
                ? { sessionId: target.sideSessionId, entry: getSessionEntry(target.sideSessionId) }
                : findEntryForMainSession(target.mainSessionId)
              setMenu({
                kind: 'selection',
                x: event.clientX,
                y: event.clientY,
                quote: target.quote,
                anchor: target.anchor,
                mainSessionId: target.mainSessionId,
                sideTarget: directSide,
                appendSessionId: appendSideChat === null ? null : appendSideChat.sessionId,
                appendSideChatId: appendSideChat === null || appendSideChat.entry === null || typeof appendSideChat.entry.sideChatId !== 'string'
                  ? null
                  : appendSideChat.entry.sideChatId,
              })
            } catch {
              /* never let a DOM probe break the page's own context menu */
            }
          }
          document.addEventListener('contextmenu', onContextMenu, true)
          return function () {
            document.removeEventListener('contextmenu', onContextMenu, true)
          }
        }, [])

        React.useEffect(
          function () {
            if (menu === null) return undefined
            function close() {
              setMenu(null)
            }
            function onPointerDown(event) {
              // The menu is portalled to <body>, so a pointerdown on one of its
              // own buttons must NOT count as an outside click: closing here
              // would unmount the button before its click ever fires.
              var target = event.target
              if (target !== null && typeof target.closest === 'function' && target.closest('.dsh-quote-ask-menu') !== null) {
                return
              }
              close()
            }
            function onKeyDown(event) {
              if (event.key === 'Escape') close()
            }
            document.addEventListener('pointerdown', onPointerDown, true)
            document.addEventListener('scroll', close, true)
            document.addEventListener('keydown', onKeyDown, true)
            window.addEventListener('blur', close)
            window.addEventListener('resize', close)
            return function () {
              document.removeEventListener('pointerdown', onPointerDown, true)
              document.removeEventListener('scroll', close, true)
              document.removeEventListener('keydown', onKeyDown, true)
              window.removeEventListener('blur', close)
              window.removeEventListener('resize', close)
            }
          },
          [menu],
        )

        React.useEffect(
          function () {
            if (toast === null) return undefined
            var timer = window.setTimeout(function () {
              setToast(null)
            }, 6000)
            return function () {
              window.clearTimeout(timer)
            }
          },
          [toast],
        )

        function onAsk() {
          var current = menu
          setMenu(null)
          if (current === null) return
          setToast('正在创建侧边聊天…')
          openSideChat(scope, current.quote, current.anchor, current.mainSessionId).then(
            function () {
              setToast(null)
            },
            function (error) {
              setToast('侧边聊天创建失败：' + messageOf(error))
            },
          )
        }

        function onCreateBlank() {
          var current = menu
          setMenu(null)
          if (current === null) return
          setToast('正在创建侧边聊天…')
          openSideChat(scope, '', null, current.mainSessionId).then(
            function () {
              setToast(null)
            },
            function (error) {
              setToast('侧边聊天创建失败：' + messageOf(error))
            },
          )
        }

        function onAppend() {
          var current = menu
          setMenu(null)
          if (current === null || current.appendSideChatId === null || current.appendSessionId === null) return
          setToast('正在添加引用片段…')
          appendQuoteToSideChat(scope, current.appendSessionId, current.appendSideChatId, current.quote, current.anchor).then(
            function (result) {
              setToast(sideQuoteAddedToast(result.roundAddedCount))
            },
            function (error) {
              setToast('添加引用片段失败：' + messageOf(error))
            },
          )
        }

        function onAddToConversation() {
          var current = menu
          setMenu(null)
          if (current === null) return
          // No success toast: the resulting quote chip is the feedback.
          addQuoteToMainConversation(scope, current.mainSessionId, current.quote, current.anchor).then(
            function () {
              /* the chip appears in the composer */
            },
            function (error) {
              setToast('添加至对话失败：' + messageOf(error))
            },
          )
        }

        var nodes = []
        if (menu !== null) {
          var blank = menu.kind === 'blank'
          var sideTarget = !blank && menu.sideTarget === true
          var hasAppend = !blank && menu.appendSideChatId !== null && menu.appendSessionId !== null
          var width = 250
          var itemCount = blank || sideTarget ? 1 : hasAppend ? 3 : 2
          var height = 52 + (itemCount - 1) * 44
          var viewportWidth = window.innerWidth || 1280
          var viewportHeight = window.innerHeight || 800
          var left = Math.max(8, Math.min(menu.x, viewportWidth - width - 8))
          var top = Math.max(8, Math.min(menu.y, viewportHeight - height - 8))
          nodes.push(
            ReactDOM.createPortal(
              h(
                'div',
                {
                  className: 'dsh-quote-ask-menu',
                  role: 'menu',
                  style: { left: left + 'px', top: top + 'px' },
                },
                blank
                  ? h(
                      'button',
                      {
                        type: 'button',
                        role: 'menuitem',
                        className: 'dsh-quote-ask-menu-item',
                        onClick: onCreateBlank,
                      },
                      h('span', { className: 'dsh-quote-ask-menu-icon', 'aria-hidden': 'true' }, '💬'),
                      h('span', null, '创建侧边聊天'),
                    )
                  : sideTarget
                    ? h(
                        'button',
                        {
                          type: 'button',
                          role: 'menuitem',
                          className: 'dsh-quote-ask-menu-item',
                          onClick: onAppend,
                        },
                        h('span', { className: 'dsh-quote-ask-menu-icon', 'aria-hidden': 'true' }, '🔗'),
                        h('span', null, '添加到当前侧聊引用'),
                      )
                    : h(
                      React.Fragment,
                      null,
                      h(
                        'button',
                        {
                          type: 'button',
                          role: 'menuitem',
                          className: 'dsh-quote-ask-menu-item',
                          onClick: onAsk,
                        },
                        h('span', { className: 'dsh-quote-ask-menu-icon', 'aria-hidden': 'true' }, '💬'),
                        h('span', null, '在侧边聊天中提问'),
                      ),
                      hasAppend
                        ? h(
                            'button',
                            {
                              type: 'button',
                              role: 'menuitem',
                              className: 'dsh-quote-ask-menu-item',
                              onClick: onAppend,
                            },
                            h('span', { className: 'dsh-quote-ask-menu-icon', 'aria-hidden': 'true' }, '❝'),
                            h('span', null, '添加到侧边聊天引用'),
                          )
                        : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          role: 'menuitem',
                          className: 'dsh-quote-ask-menu-item',
                          onClick: onAddToConversation,
                        },
                        h('span', { className: 'dsh-quote-ask-menu-icon', 'aria-hidden': 'true' }, '➕'),
                        h('span', null, '添加至对话'),
                      ),
                    ),
              ),
              document.body,
            ),
          )
        }
        if (toast !== null) {
          nodes.push(
            ReactDOM.createPortal(
              h('div', { className: 'dsh-quote-ask-toast', role: 'status' }, toast),
              document.body,
            ),
          )
        }
        return h.apply(null, [React.Fragment, null].concat(nodes))
      }
    }

    /* --------------------------------------------------------------------- *
     * Create / open / close one side chat.
     * --------------------------------------------------------------------- */

    async function renameSideSession(scope, sessionId, title) {
      try {
        await scope.sessions.using(sessionId, { source: 'sideChat' }, async function (reference) {
          try {
            await reference.ready
          } catch {
            /* history open failed: rename is still attempted */
          }
          try {
            await reference.binding.session.rename(title)
          } catch {
            /* rename is cosmetic */
          }
        })
      } catch {
        /* the session may have been removed concurrently */
      }
    }

    async function cleanupOrQueue(scope, sideChatId, sessionId) {
      if (sideChatId || sessionId) {
        addPendingItem({ sideChatId: sideChatId || null, sessionId: sessionId || null, createdAt: Date.now() })
      }
      if (sessionId) forgetLocalSession(sessionId)
      var cleaned = await runCleanup(scope, sideChatId, sessionId)
      if (cleaned) {
        if (sessionId) {
          removeSessionEntry(sessionId)
          scheduleDraftKeyScrub(sessionId)
        }
        removePendingItem(sideChatId, sessionId)
      }
      return cleaned
    }

    var sideChatTitleWatchers = new Map()

    function stopSideChatAutoTitle(sessionId) {
      var stop = sideChatTitleWatchers.get(sessionId)
      if (stop === undefined) return
      sideChatTitleWatchers.delete(sessionId)
      try {
        stop()
      } catch {
        /* already stopped */
      }
    }

    /**
     * Ask the Host for a title. `mode: 'llm'` is the round-complete flow (the
     * Host calls the model and falls back to its deterministic builder); without
     * a mode the Host stays deterministic and spends no tokens (old-title
     * migration uses that path).
     * @returns the Host response, or null when the route is unavailable.
     */
    async function requestSideChatTitle(sideChatId, mode) {
      if (typeof sideChatId !== 'string' || sideChatId.length === 0) return null
      try {
        var payload = { sideChatId: sideChatId }
        if (mode === 'llm') payload.mode = 'llm'
        return await hostPost('side-title', payload)
      } catch {
        return null
      }
    }

    /**
     * Apply the first completed round's title. The Host has already run the
     * model (with its deterministic fallback); an empty title means "not ready".
     */
    async function applySideChatPurposeTitle(scope, sessionId, entry) {
      var sideChatId = typeof entry.sideChatId === 'string' ? entry.sideChatId : ''
      var data = await requestSideChatTitle(sideChatId, 'llm')
      var title = data !== null && data !== undefined && typeof data.title === 'string' ? data.title : ''
      if (title.length === 0) return data
      var latest = getSessionEntry(sessionId)
      if (latest === null) return data
      latest.title = title
      latest.titleAutoDone = true
      putSessionEntry(sessionId, latest)
      // The tab shows `title`; the left overview shows `侧聊·` + title.
      void applySideChatSessionTitle(scope, sessionId, latest)
      return data
    }

    /**
     * Wait for the first round's answer to finish, then ask the Host for the
     * LLM title once. "Finished" is the session snapshot going idle after the
     * question, or (on reload/resume) the Host reporting the first turn ended.
     * `titleAutoDone` is the one-shot latch: later rounds never rewrite it.
     */
    function startSideChatAutoTitle(scope, sessionId, pendingRename) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      stopSideChatAutoTitle(sessionId)
      if (scope.sessions === null || scope.sessions === undefined || typeof scope.sessions.retain !== 'function') return
      var cancelled = false
      var stopped = false
      var reference = null
      var off = null
      var inFlight = false
      var wasRunning = null
      var retryTimer = null
      var retries = 0
      function clearRetry() {
        if (retryTimer === null) return
        ;(typeof window.clearTimeout === 'function' ? window.clearTimeout : clearTimeout)(retryTimer)
        retryTimer = null
      }
      function probe() {
        if (cancelled || inFlight) return
        clearRetry()
        var entry = getSessionEntry(sessionId)
        if (entry === null || entry.titleAutoDone === true) {
          stopSideChatAutoTitle(sessionId)
          return
        }
        inFlight = true
        // Wait for the default rename first, so a slow default title cannot
        // land on top of the round title.
        var run = function () { return applySideChatPurposeTitle(scope, sessionId, entry) }
        var pending = pendingRename !== undefined && pendingRename !== null && typeof pendingRename.then === 'function'
          ? pendingRename.then(run, run)
          : run()
        Promise.resolve(pending).then(function (data) {
          inFlight = false
          if (cancelled) return
          var latest = getSessionEntry(sessionId)
          if (latest === null || latest.titleAutoDone === true) {
            stopSideChatAutoTitle(sessionId)
            return
          }
          if (data !== null && data !== undefined && data.questionFound === true && data.complete === true) {
            // The round is finished: one attempt is all this title gets (the
            // Host already returned its fallback when the model failed).
            latest.titleAutoDone = true
            putSessionEntry(sessionId, latest)
            stopSideChatAutoTitle(sessionId)
            return
          }
          if (data === null || data === undefined || data.questionFound !== true) {
            retries = 0
            return
          }
          // The snapshot can go idle a beat before the Host log exposes the
          // answer/turn end: retry a bounded number of times, then wait again.
          retries += 1
          if (retries > 20) return
          retryTimer = (typeof window.setTimeout === 'function' ? window.setTimeout : setTimeout)(function () {
            retryTimer = null
            probe()
          }, 900)
        }, function () {
          inFlight = false
        })
      }
      function check() {
        try {
          var snapshot = reference !== null ? reference.binding.session.getSnapshot() : null
          var running = snapshot !== null && typeof snapshot === 'object' && snapshot.running === true
          if (wasRunning === null) {
            wasRunning = running
            if (!running) probe()
            return
          }
          if (running === wasRunning) return
          wasRunning = running
          retries = 0
          if (!running) probe()
        } catch {
          /* the session reference may be closing */
        }
      }
      try {
        reference = scope.sessions.retain(sessionId, { source: 'sideChatTitle' })
      } catch {
        return
      }
      if (reference === null || reference === undefined) return
      var stop = function () {
        if (stopped) return
        stopped = true
        cancelled = true
        clearRetry()
        if (typeof off === 'function') {
          try {
            off()
          } catch {
            /* already detached */
          }
        }
        off = null
        if (reference !== null) {
          try {
            reference.release()
          } catch {
            /* already released */
          }
        }
        reference = null
      }
      sideChatTitleWatchers.set(sessionId, stop)
      Promise.resolve(reference.ready).then(function () {
        if (cancelled) return
        try {
          off = reference.binding.session.subscribe(check)
          check()
        } catch {
          stopSideChatAutoTitle(sessionId)
        }
      }, function () {
        stopSideChatAutoTitle(sessionId)
      })
    }

    function resumeSideChatTitles(scope) {
      var entries = readSessionEntries()
      for (var sessionId of Object.keys(entries)) {
        var entry = entries[sessionId]
        if (entry === null || typeof entry !== 'object' || entry.fork !== true) continue
        if (entry.titleAutoDone === true) continue
        startSideChatAutoTitle(scope, sessionId)
      }
    }

    /**
     * Startup normalization for restored fork side chats:
     *   - tab titles lose the `侧聊·` prefix (that prefix belongs to the left
     *     conversation overview, not the side panel header);
     *   - the left-overview session title gains the prefix;
     *   - titles in an older scheme — the original
     *     `侧聊·<main title> · <snippet>` or the short-lived
     *     `<quote> · <question>` — are re-derived through the Host, which reads
     *     the marker quotes and the child session events (so unmounted tabs are
     *     covered too).
     */
    async function upgradeLegacySideChatTitles(scope) {
      var entries = readSessionEntries()
      for (var sessionId of Object.keys(entries)) {
        var entry = entries[sessionId]
        if (entry === null || typeof entry !== 'object' || entry.fork !== true) continue
        var current = typeof entry.title === 'string' ? entry.title : ''
        // 1. Strip the prefix from the stored display title.
        if (current.indexOf('侧聊·') === 0) {
          entry.title = current.slice('侧聊·'.length).trim() || entry.mainTitle || '未命名'
          current = entry.title
          putSessionEntry(sessionId, entry)
        }
        // 2. Re-derive titles that came from an older naming scheme.
        if (entry.titleAutoDone === true && current.indexOf(' · ') !== -1) {
          var sideChatId = typeof entry.sideChatId === 'string' ? entry.sideChatId : ''
          // No `mode`: migration stays on the Host's deterministic, zero-token path.
          var data = await requestSideChatTitle(sideChatId)
          var title = data !== null && data !== undefined && typeof data.title === 'string' ? data.title : ''
          if (title.length > 0) {
            var latest = getSessionEntry(sessionId)
            if (latest !== null) {
              latest.title = title
              putSessionEntry(sessionId, latest)
              current = title
            }
          }
        }
        // 3. Make the left conversation overview carry the 侧聊· prefix.
        var finalEntry = getSessionEntry(sessionId)
        if (finalEntry !== null) await applySideChatSessionTitle(scope, sessionId, finalEntry)
      }
    }

    async function openSideChat(scope, rawQuote, rawAnchor, mainSessionId, openWith) {
      var quote = normalizeQuote(rawQuote)
      var sideChatId = createId()
      var prepared = await hostPost('prepare', {
        sideChatId: sideChatId,
        mainSessionId: mainSessionId,
        quote: quote,
        anchor: rawAnchor || null,
      })
      if (!prepared || typeof prepared.dir !== 'string') throw new Error('Host 没有返回侧边聊天目录')
      var sessionId = null
      var modelVerified = false
      try {
        // `origin: 'side'`: DSH's workspace tree hides side conversations from
        // the left list and search. Display only — the session, its marker and
        // its side_chat folder stay until the tab is closed.
        sessionId = String(await scope.sessions.fork({ sessionId: mainSessionId, origin: 'side' }))
        // A crash between `fork` and `bind` would otherwise leave a session
        // behind with no tab: remember it now so a later page load can finish
        // the cleanup. It is removed as soon as binding succeeded.
        addPendingItem({ sideChatId: sideChatId, sessionId: sessionId, phase: 'bind', createdAt: Date.now() })
        var bound = await hostPost('bind', { sideChatId: sideChatId, sessionId: sessionId })
        modelVerified = !(bound && bound.modelUnverified === true)
        if (bound && bound.modelUnverified === true) {
          try {
            console.warn('[dsh-quote-ask] fork model could not be verified; prefix cache may miss')
          } catch {
            /* console unavailable */
          }
        }
        removePendingItem(sideChatId, null)
      } catch (error) {
        await cleanupOrQueue(scope, sideChatId, sessionId)
        throw error
      }
      var mainTitle = readMainTitle(scope, mainSessionId)
      // The tab title stays unprefixed; the session (left overview) gets 侧聊·.
      var defaultDisplayTitle = mainTitle.length > 0 ? mainTitle : '未命名'
      var entry = {
        sideChatId: sideChatId,
        sessionId: sessionId,
        mainSessionId: mainSessionId,
        mainTitle: mainTitle,
        fork: true,
        modelVerified: modelVerified,
        title: defaultDisplayTitle,
        titleAutoDone: false,
        quotes: quote.length > 0 ? [{ text: quote, anchor: rawAnchor || null }] : [],
        createdAt: Date.now(),
      }
      putSessionEntry(sessionId, entry)
      try {
        if (typeof openWith === 'function') openWith(addressOf(sessionId))
        else scope.sidebarRight.openResource(addressOf(sessionId), {})
      } catch (error) {
        // The session exists but its tab could not open; delete it instead of
        // leaving an orphan behind.
        removeSessionEntry(sessionId)
        await cleanupOrQueue(scope, sideChatId, sessionId)
        throw error
      }
      var defaultRename = applySideChatSessionTitle(scope, sessionId, entry)
      startSideChatAutoTitle(scope, sessionId, defaultRename)
    }

    /** Main sessions whose guide-card creation is already running (no double fork). */
    var guideCreations = Object.create(null)

    /** Guide 「侧聊」 click: blank side chat, handed to `openWith` (the guide tab's openResource). */
    async function openSideChatFromGuide(scope, mainSessionId, openWith) {
      if (guideCreations[mainSessionId] === true) return false
      guideCreations[mainSessionId] = true
      try {
        await openSideChat(scope, '', null, mainSessionId, openWith)
        return true
      } finally {
        delete guideCreations[mainSessionId]
      }
    }

    // Guide card (开始界面): our own `sidebar.right.tab.guide.entry`. A click creates a
    // blank side chat and replaces the guide tab; no render-time work, so reload never forks.
    function makeGuideEntry(scope) {
      return function SideChatGuideEntry(props) {
        var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        var info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
        var actions = info !== null && info !== undefined && info.tab ? info.tab.actions : null
        var errorState = React.useState('')
        var error = typeof errorState[0] === 'string' ? errorState[0] : ''
        function onClick() {
          if (actions === null || actions === undefined) return errorState[1]('侧聊创建失败：找不到右侧栏标签页')
          errorState[1]('')
          openSideChatFromGuide(scope, sessionId, function (address) {
            actions.openResource(address, { replaceTab: true })
          }).catch(function (failure) {
            errorState[1]('侧聊创建失败：' + messageOf(failure))
          })
        }
        return h('button', { type: 'button', className: 'dsh-quote-ask-guide-entry', 'data-sidebar-right-guide-entry': TAB_KIND, onClick: onClick },
          h('span', { className: 'dsh-quote-ask-guide-icon', 'aria-hidden': 'true' }, '💬'),
          h('span', { className: 'dsh-quote-ask-guide-text' },
            h('span', { className: 'dsh-quote-ask-guide-title' }, props.title || '侧聊'),
            h('span', { className: 'dsh-quote-ask-guide-desc' }, props.description || '在当前对话旁开一个侧边聊天'),
            error.length > 0 ? h('span', { className: 'dsh-quote-ask-guide-error', role: 'alert' }, error) : null))
      }
    }

    /**
     * Append one main-conversation selection to the newest open side chat of
     * that conversation. The Host regenerates the model-only context file, so
     * the next turn already sees the new quote.
     * @returns {Promise<{ quoteCount: number, roundAddedCount: number }>} total
     *   stored quotes and the number added since the last question (1.2.12).
     */
    async function appendQuoteToSideChat(scope, sessionId, sideChatId, rawQuote, rawAnchor) {
      var quote = normalizeQuote(rawQuote)
      if (quote.length === 0) throw new Error('选中内容为空')
      if (typeof sessionId !== 'string' || sessionId.length === 0) throw new Error('找不到对应的侧边聊天')
      var entry = getSessionEntry(sessionId)
      if (entry === null) throw new Error('侧边聊天不存在或已关闭')
      var items = quoteItemsOfEntry(entry)
      var alreadyQuoted = items.some(function (item) {
        if (item.text !== quote) return false
        var left = item.anchor
        var right = rawAnchor || null
        if (left === null || left === undefined || right === null) return left === right
        return left.nodeKey === right.nodeKey && left.charStart === right.charStart && left.charEnd === right.charEnd
      })
      var nextItem = { text: quote, anchor: rawAnchor || null }
      if (!alreadyQuoted) items.push(nextItem)
      // Send only the new excerpt: repeating every stored anchor here made the
      // request outgrow the Host body limit once one quoted message was long.
      var data = await hostPost('append-quote', { sideChatId: sideChatId, quote: quote, anchor: rawAnchor || null })
      entry.quotes = items
      delete entry.quote
      putSessionEntry(sessionId, entry)
      return {
        quoteCount: typeof data.quoteCount === 'number' ? data.quoteCount : items.length,
        // A host from before 1.2.12 only has quoteCount; keep the old total.
        roundAddedCount: typeof data.roundAddedCount === 'number' ? data.roundAddedCount : items.length,
      }
    }

    /** 1.2.12 success toast: N is this round's new quote count, never the total. */
    function sideQuoteAddedToast(roundAddedCount) {
      return '已添加到侧聊引用（共' + roundAddedCount + '条）'
    }

    /**
     * Remove one quote from the side chat. The Host updates the marker (the
     * authoritative list) before returning, so the next turn cannot see it. A
     * quote that was already injected into the fork history stays in that
     * history; it is simply no longer part of the marker's list.
     * @returns {Promise<number>} total quote count after removing.
     */
    async function removeQuoteFromSideChat(scope, sessionId, sideChatId, rawQuote, rawAnchor) {
      var quote = normalizeQuote(rawQuote)
      if (quote.length === 0) throw new Error('引用内容为空')
      if (typeof sessionId !== 'string' || sessionId.length === 0) throw new Error('找不到对应的侧边聊天')
      var entry = getSessionEntry(sessionId)
      if (entry === null) throw new Error('侧边聊天不存在或已关闭')
      var items = quoteItemsOfEntry(entry)
      var index = items.findIndex(function (item) {
        if (item.text !== quote) return false
        var left = item.anchor
        var right = rawAnchor || null
        if (left === null || left === undefined || right === null) return left === right
        return left.nodeKey === right.nodeKey && left.charStart === right.charStart && left.charEnd === right.charEnd
      })
      if (index < 0) throw new Error('找不到该引用片段')
      var data = await hostPost('remove-quote', {
        sideChatId: sideChatId,
        quote: quote,
        anchor: rawAnchor || null,
      })
      items.splice(index, 1)
      entry.quotes = items
      delete entry.quote
      putSessionEntry(sessionId, entry)
      return typeof data.quoteCount === 'number' ? data.quoteCount : items.length
    }

    /**
     * Attach one main-conversation selection to the next turn ("添加至对话").
     * The Host stores the hidden quote state; the chip reads this local copy.
     * @returns {Promise<number>} total attached quote count.
     */
    async function addQuoteToMainConversation(scope, mainSessionId, rawQuote, rawAnchor) {
      var quote = normalizeQuote(rawQuote)
      if (quote.length === 0) throw new Error('选中内容为空')
      if (typeof mainSessionId !== 'string' || mainSessionId.length === 0) throw new Error('找不到主对话')
      var items = mainQuoteItemsForSession(mainSessionId)
      var anchor = rawAnchor || null
      var already = items.some(function (item) {
        if (item.text !== quote) return false
        if (item.anchor === null || anchor === null) return item.anchor === anchor
        return item.anchor.nodeKey === anchor.nodeKey
          && item.anchor.charStart === anchor.charStart
          && item.anchor.charEnd === anchor.charEnd
      })
      var data = await hostPost('attach-main-quote', {
        mainSessionId: mainSessionId,
        quote: quote,
        anchor: anchor,
      })
      if (!already) items.push({ text: quote, anchor: anchor })
      setMainQuoteItemsForSession(mainSessionId, items)
      return typeof data.quoteCount === 'number' ? data.quoteCount : items.length
    }

    /** Remove one attached quote from the main conversation and its next-turn context. */
    async function removeMainQuoteFromConversation(scope, mainSessionId, rawQuote, rawAnchor) {
      var quote = normalizeQuote(rawQuote)
      if (quote.length === 0) throw new Error('引用内容为空')
      if (typeof mainSessionId !== 'string' || mainSessionId.length === 0) throw new Error('找不到主对话')
      var items = mainQuoteItemsForSession(mainSessionId)
      var anchor = rawAnchor || null
      var index = items.findIndex(function (item) {
        if (item.text !== quote) return false
        if (item.anchor === null || anchor === null) return item.anchor === anchor
        return item.anchor.nodeKey === anchor.nodeKey
          && item.anchor.charStart === anchor.charStart
          && item.anchor.charEnd === anchor.charEnd
      })
      if (index < 0) throw new Error('找不到该引用片段')
      var data = await hostPost('remove-main-quote', {
        mainSessionId: mainSessionId,
        quote: quote,
        anchor: anchor,
      })
      items.splice(index, 1)
      setMainQuoteItemsForSession(mainSessionId, items)
      return typeof data.quoteCount === 'number' ? data.quoteCount : items.length
    }

    /** Host is authoritative after a turn consumes/clears attached quotes. */
    async function refreshMainQuotesFromHost(scope, mainSessionId) {
      if (typeof mainSessionId !== 'string' || mainSessionId.length === 0) return
      try {
        var data = await hostPost('main-quotes-list', { mainSessionId: mainSessionId })
        if (data === null || typeof data !== 'object' || !Array.isArray(data.quotes)) return
        setMainQuoteItemsForSession(mainSessionId, normalizeMainQuoteItems(data.quotes))
      } catch {
        /* chip sync is best effort */
      }
    }

    async function cancelSideSession(scope, sessionId) {
      try {
        await scope.sessions.using(sessionId, { source: 'sideChat' }, async function (reference) {
          try {
            await reference.ready
          } catch {
            /* no live generation: nothing to cancel */
          }
          try {
            await reference.binding.session.cancel()
          } catch {
            /* already idle */
          }
        })
      } catch {
        /* session already gone */
      }
    }

    async function runCleanup(scope, sideChatId, sessionId) {
      var data = null
      try {
        data = await hostPost('cleanup', {
          sideChatId: sideChatId || undefined,
          sessionId: sessionId || undefined,
        })
      } catch {
        return false
      }
      try {
        await scope.sessions.refresh()
      } catch {
        /* the deleted session disappearing from the list is cosmetic */
      }
      // The Host reports artifacts it could not prove/remove in `failed`; keep
      // the retry entry until a pass has nothing left to do.
      var failed = data !== null && Array.isArray(data.failed) ? data.failed : []
      return failed.length === 0
    }

    async function cancelAndCleanup(scope, sessionId, sideChatId) {
      stopSideChatAutoTitle(sessionId)
      rememberClosedSession(sessionId)
      await cancelSideSession(scope, sessionId)
      // Let the Host finish the cancellation and any persistence drain before
      // deleting the session's files. A failure at this point is retried by the
      // Host startup sweep and by the client retry queue.
      await sleep(800)
      addPendingItem({ sideChatId: sideChatId, sessionId: sessionId, createdAt: Date.now() })
      // The session is gone from the user's point of view; do not leave DSH's
      // per-session draft (which holds the quoted excerpt) in localStorage.
      forgetLocalSession(sessionId)
      var cleaned = await runCleanup(scope, sideChatId, sessionId)
      if (cleaned) {
        removeSessionEntry(sessionId)
        removePendingItem(sideChatId, sessionId)
        scheduleDraftKeyScrub(sessionId)
      }
    }

    async function retryPendingCleanups(scope) {
      var list = readPendingList()
      for (var index = 0; index < list.length; index += 1) {
        var item = list[index]
        var sideChatId = typeof item.sideChatId === 'string' ? item.sideChatId : null
        var sessionId = typeof item.sessionId === 'string' ? item.sessionId : null
        if (sideChatId === null && sessionId === null) continue
        // These side chats were already closed; scrub their client-side draft
        // state even when the Host cleanup still has retries to do.
        if (sessionId !== null) forgetLocalSession(sessionId)
        var cleaned = await runCleanup(scope, sideChatId, sessionId)
        if (cleaned) {
          if (sessionId !== null) {
            removeSessionEntry(sessionId)
            scheduleDraftKeyScrub(sessionId)
          }
          removePendingItem(sideChatId, sessionId)
        }
      }
    }

    /* --------------------------------------------------------------------- *
     * Styles. Only DSH theme tokens, never literals for surfaces/text, so the
     * menu follows the active light/dark theme.
     * --------------------------------------------------------------------- */

    var CSS = [
      '.dsh-quote-ask-tab{display:flex;flex-direction:column;align-items:stretch;flex:1 1 auto;width:100%;min-width:0;height:100%;min-height:calc(100vh - 112px);overflow:hidden}',
      '.dsh-quote-ask-conversation{display:flex;flex-direction:column;align-items:stretch;flex:1 1 auto;width:100%;min-width:0;min-height:0;overflow:hidden}',
      '.dsh-quote-ask-conversation > *{display:flex;flex-direction:column;align-items:stretch;flex:1 1 auto;width:100%;min-width:0;min-height:0}',
      // DSH 0.3's ContextInjectionRow is collapsed by default and renders
      // data-context-injection-body only while open, so hide the whole flow row.
      '.dsh-quote-ask-conversation [data-chat-flow-kind="context"]{display:none !important}',
      // DSH 0.3 draws the inherited-history divider as its own flow item; hide
      // the whole item so neither its hairline nor the caption remains.
      '.dsh-quote-ask-conversation [data-chat-flow-kind="inherited-history"]{display:none !important}',
      // 1.2.9 — a side chat is read-only, so its permission preset picker (composer
      // slot conversation.input.permission) is hidden by its localized aria-label
      // prefix, scoped to our own container; the main conversation's picker stays.
      '.dsh-quote-ask-conversation button[aria-label^="访问模式，当前："],.dsh-quote-ask-conversation button[aria-label^="Access mode, current: "],.dsh-quote-ask-conversation button[aria-label^="アクセスモード、現在: "],.dsh-quote-ask-conversation button[aria-label^="Modo de acceso, actual: "],.dsh-quote-ask-conversation button[aria-label^="Mode d\'accès, actuel"],.dsh-quote-ask-conversation button[aria-label^="Zugriffsmodus, aktuell: "],.dsh-quote-ask-conversation button[aria-label^="Режим доступа, текущий: "],.dsh-quote-ask-conversation button[aria-label^="Modo de acesso, atual: "]{display:none !important}',
      '.dsh-quote-ask-inherited-row{display:none !important}',
      '.dsh-quote-ask-conversation .V4vHZW_older,.dsh-quote-ask-hidden-chrome{display:none !important}',
      '.dsh-quote-ask-tab [data-content-phase="hero"] [data-conversation-scroll],.dsh-quote-ask-tab [data-content-phase="blank"] [data-conversation-scroll]{justify-content:flex-end}',
      '.dsh-quote-ask-tab [data-composer-seat]{margin-top:auto !important;flex:none}',
      '.dsh-quote-ask-message{padding:16px;font-size:13px;line-height:1.7;color:var(--dsw-alias-label-secondary,#6b6f76)}',
      '.dsh-quote-ask-tab-scrollbar{position:fixed;z-index:2147483000;height:9px;pointer-events:auto;touch-action:none;display:none;border-radius:999px;transition:background .12s ease}',
      '.dsh-quote-ask-tab-scrollbar:hover{background:var(--dsw-alias-bg-module-platform,rgba(127,127,127,.14))}',
      '.dsh-quote-ask-tab-scrollbar-thumb{position:absolute;top:1px;left:0;height:7px;border-radius:999px;background:var(--dsw-alias-scrollbar-bg-l2,rgba(127,127,127,.62));cursor:grab;transition:background .12s ease;will-change:transform}',
      '.dsh-quote-ask-tab-scrollbar-thumb:hover,.dsh-quote-ask-tab-scrollbar-thumb:active{background:var(--dsw-alias-scrollbar-hover-l2,rgba(127,127,127,.9))}',
      // 1.2.11 — the gaps stay draggable splitters, but hover only thickens the
      // neutral hairline: no brand-blue line and no hover background pad.
      '[data-dsh-quote-ask-tab-gap]{cursor:col-resize;touch-action:none;user-select:none}',
      '[data-dsh-quote-ask-tab-gap]:hover::before,[data-dsh-quote-ask-tab-gap]:active::before{width:2px!important;height:18px!important;border-radius:1px;background:var(--dsw-alias-label-secondary,rgba(127,127,127,.6))!important}',
      '.dsh-quote-ask-tab-title{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:none}',
      '.dsh-quote-ask-guide-entry{box-sizing:border-box;display:flex;align-items:center;gap:14px;width:100%;min-height:56px;padding:14px 20px;border:0.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.24));border-radius:var(--dsl-guide-entry-radius,20px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;text-align:left;cursor:pointer}',
      '.dsh-quote-ask-guide-entry:hover,.dsh-quote-ask-guide-entry:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1));outline:none}',
      '.dsh-quote-ask-guide-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;font-size:20px;line-height:1}.dsh-quote-ask-guide-text{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1 1 auto}',
      '.dsh-quote-ask-guide-title{font-size:14px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-quote-ask-guide-desc{color:var(--dsw-alias-label-tertiary,#8b9096);font-size:11px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-quote-ask-guide-error{color:var(--dsw-alias-state-danger-primary,#f5484d);font-size:11px;line-height:1.4;white-space:normal}',
      '.dsh-quote-ask-quote-chip{display:inline-flex;align-items:center;gap:5px;max-width:230px;height:28px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(127,127,127,.08));color:var(--dsw-alias-label-secondary,#5f6368);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dsh-quote-ask-quote-chip:hover,.dsh-quote-ask-quote-chip-open{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#1f2328)}',
      '.dsh-quote-ask-quotes-panel{position:fixed;z-index:2147483000;display:flex;flex-direction:column;min-height:0;padding:10px 12px;border-radius:14px;background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay,#232326));border:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));box-shadow:var(--dsw-elevation-panel,0 8px 24px rgba(0,0,0,.28));color:var(--dsw-alias-label-primary,#f5f5f5);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:12.5px;line-height:1.6;-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,none);backdrop-filter:var(--dsw-menu-backdrop-filter,none);box-sizing:border-box;max-width:calc(100vw - 24px)}',
      '.dsh-quote-ask-quotes-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;font-size:12.5px;padding-bottom:6px;border-bottom:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2))}',
      '.dsh-quote-ask-quotes-close{border:0;background:none;color:var(--dsw-alias-label-secondary,#8b9096);font-size:18px;line-height:18px;cursor:pointer;padding:0 2px}',
      '.dsh-quote-ask-quotes-list{display:flex;flex-direction:column;gap:8px;overflow-y:auto;min-height:0;padding:8px 14px 4px 2px}',
      '.dsh-quote-ask-quotes-item{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-module-platform,rgba(127,127,127,.08))}',
      '.dsh-quote-ask-quotes-index{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#3b82f6);color:#fff;font-size:11px;line-height:1;margin-top:2px}',
      '.dsh-quote-ask-quotes-text{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary,#c9cdd3);max-height:9em;overflow:auto}',
      '.dsh-quote-ask-quotes-remove{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b9096);font:inherit;font-size:16px;line-height:1;cursor:pointer;padding:0 2px;border-radius:6px}',
      '.dsh-quote-ask-quotes-remove:hover,.dsh-quote-ask-quotes-remove:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16));color:var(--dsw-alias-label-primary,#f5f5f5);outline:none}',
      '.dsh-quote-ask-quotes-remove:disabled{opacity:.5;cursor:default}',
      '.dsh-quote-ask-quotes-error{font-size:11.5px;color:var(--dsw-alias-state-danger-primary,#f87171);padding-top:4px}',
      '.dsh-quote-ask-quotes-hint{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8b9096);padding-top:6px}',
      '.dsh-quote-ask-menu{position:fixed;z-index:2147483000;min-width:200px;padding:4px;border-radius:12px;background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay,#232326));-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,none);backdrop-filter:var(--dsw-menu-backdrop-filter,none);box-shadow:var(--dsw-elevation-panel,0 8px 24px rgba(0,0,0,.28));border:0.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.10));font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:13px;line-height:20px}',
      '.dsh-quote-ask-menu-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary,#f5f5f5);font:inherit;text-align:left;cursor:pointer;line-height:20px}',
      '.dsh-quote-ask-menu-item:hover,.dsh-quote-ask-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));outline:none}',
      '.dsh-quote-ask-menu-icon{display:inline-flex;width:16px;justify-content:center;align-items:center;opacity:.9}',
      '.dsh-quote-ask-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483000;max-width:min(520px,calc(100vw - 48px));padding:9px 14px;border-radius:10px;background:var(--dsw-alias-bg-overlay,#2a2a2e);color:var(--dsw-alias-label-primary,#f5f5f5);box-shadow:var(--dsw-elevation-panel,0 6px 20px rgba(0,0,0,.3));font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:13px;line-height:20px}',
      'html[data-dsh-quote-ask-native-quote="off"] [data-slot="conversation.chat.text-interaction"] button{display:none !important}',
      'html[data-dsh-quote-ask-native-quote="off"] button[aria-label="引用文本"],html[data-dsh-quote-ask-native-quote="off"] button[aria-label="Quote text"]{display:none !important}',
      '[data-width-handle]{display:none !important;pointer-events:none !important}',
      '.dsh-quote-ask-native-setting{display:flex;flex-direction:column;gap:8px;width:100%;padding:14px 0;border-top:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));color:var(--dsw-alias-label-primary,#1f2328);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif)}',
      '.dsh-quote-ask-native-setting-row{display:flex;align-items:center;justify-content:space-between;gap:20px;width:100%}',
      '.dsh-quote-ask-native-setting-copy{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.dsh-quote-ask-native-setting-title{font-size:14px;font-weight:600;line-height:20px}',
      '.dsh-quote-ask-native-setting-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b6f76)}',
      '.dsh-quote-ask-native-setting-switch{flex:none;position:relative;width:40px;height:24px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(127,127,127,.3));cursor:pointer;transition:background .16s ease}',
      '.dsh-quote-ask-native-setting-switch[data-on="true"]{background:var(--dsw-alias-state-business-primary,#4d6bfe)}',
      '.dsh-quote-ask-native-setting-switch:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d6bfe));outline-offset:2px}',
      '.dsh-quote-ask-native-setting-thumb{position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .16s ease}',
      '.dsh-quote-ask-native-setting-switch[data-on="true"] .dsh-quote-ask-native-setting-thumb{transform:translateX(16px)}',
      '.dsh-quote-ask-history{position:relative;display:flex;flex-direction:column;align-items:flex-end;gap:6px;width:100%;margin-top:6px}',
      '.dsh-quote-ask-history-chip{max-width:100%}',
      '.dsh-quote-ask-history-panel{position:absolute;top:calc(100% + 6px);right:0;z-index:5;box-sizing:border-box;width:min(420px,100%,calc(100vw - 48px));max-height:260px;overflow:auto;overscroll-behavior:contain;padding:10px 12px;border-radius:14px;background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-2,#ffffff));border:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));box-shadow:var(--dsw-elevation-panel,0 8px 24px rgba(0,0,0,.28));color:var(--dsw-alias-label-primary,#1f2328);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:12.5px;line-height:1.6;opacity:1;backdrop-filter:none;-webkit-backdrop-filter:none}',
      '.dsh-quote-ask-history-panel[data-pinned="true"]{position:static;right:auto;top:auto;z-index:auto;align-self:flex-end;width:min(420px,100%,calc(100vw - 48px));max-height:none;overflow:visible;margin-top:2px;transition:border-color .16s ease,box-shadow .16s ease}',
      '.dsh-quote-ask-history-panel[data-pinned="true"]:hover{border-color:var(--dsw-alias-border-l1,rgba(127,127,127,.55));box-shadow:0 0 0 1px var(--dsw-alias-border-l2,rgba(127,127,127,.24)),var(--dsw-elevation-panel,0 10px 28px rgba(0,0,0,.18))}',
      '.dsh-quote-ask-history-panel[hidden]{display:none !important}',
      '.dsh-quote-ask-history-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;padding-bottom:6px;border-bottom:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2))}',
      '.dsh-quote-ask-history-list{display:flex;flex-direction:column;gap:8px;padding-top:8px}',
      '.dsh-quote-ask-history-item{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-module-platform,rgba(127,127,127,.08))}',
      '.dsh-quote-ask-history-index{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#3b82f6);color:#fff;font-size:11px;line-height:1;margin-top:2px}',
      '.dsh-quote-ask-history-text{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary,#c9cdd3);max-height:9em;overflow:auto}',
    ].join('\n')

    function installStyles(scope) {
      scope.effect(
        function () {
          var style = document.createElement('style')
          style.dataset.plugin = TAB_ID
          style.textContent = CSS
          document.head.appendChild(style)
          return function () {
            try {
              style.remove()
            } catch {
              /* the document may be tearing down */
            }
          }
        },
        'quote-ask: styles',
      )
    }

    /* --------------------------------------------------------------------- *
     * Native "引用文本" switch.
     *
     * DSH 0.2.2 registers its own selection interaction (`quote`) and renders
     * its button through `conversation.chat.text-interaction`. We do not own
     * that registration, so the switch hides that slot while disabled and
     * installs a capture-phase guard for the case CSS cannot reach the button.
     * The preference lives in localStorage because it is a pure client-side
     * presentation choice.
     * --------------------------------------------------------------------- */

    function readNativeQuoteEnabled() {
      try {
        return window.localStorage.getItem(NATIVE_QUOTE_KEY) === '1'
      } catch {
        return false
      }
    }

    function applyNativeQuoteState(enabled) {
      try {
        if (typeof document !== 'undefined' && document.documentElement) {
          document.documentElement.setAttribute('data-dsh-quote-ask-native-quote', enabled ? 'on' : 'off')
        }
      } catch {
        /* document unavailable during teardown */
      }
    }

    function setNativeQuoteEnabled(enabled) {
      try {
        window.localStorage.setItem(NATIVE_QUOTE_KEY, enabled ? '1' : '0')
      } catch {
        /* keep the switch usable when storage is unavailable */
      }
      applyNativeQuoteState(enabled)
      try {
        if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event(NATIVE_QUOTE_EVENT))
      } catch {
        /* an old browser without Event construction */
      }
    }

    function installNativeQuoteGuard(scope) {
      scope.effect(
        function () {
          applyNativeQuoteState(readNativeQuoteEnabled())
          function onChange() {
            applyNativeQuoteState(readNativeQuoteEnabled())
          }
          function blockNativeQuote(event) {
            if (readNativeQuoteEnabled()) return
            var target = event.target
            if (!target || typeof target.closest !== 'function') return
            if (
              target.closest('[data-slot="conversation.chat.text-interaction"]') !== null
              || target.closest('button[aria-label="引用文本"]') !== null
              || target.closest('button[aria-label="Quote text"]') !== null
            ) {
              event.preventDefault()
              event.stopPropagation()
            }
          }
          window.addEventListener(NATIVE_QUOTE_EVENT, onChange)
          document.addEventListener('pointerdown', blockNativeQuote, true)
          document.addEventListener('click', blockNativeQuote, true)
          return function () {
            window.removeEventListener(NATIVE_QUOTE_EVENT, onChange)
            document.removeEventListener('pointerdown', blockNativeQuote, true)
            document.removeEventListener('click', blockNativeQuote, true)
            // Disabling the plugin must restore DSH's own feature.
            applyNativeQuoteState(true)
          }
        },
        'quote-ask: native quote switch',
      )
    }

    function NativeQuoteSetting(props) {
      var state = React.useState(readNativeQuoteEnabled)
      var enabled = state[0]
      var setEnabled = state[1]
      React.useEffect(function () {
        function refresh() {
          setEnabled(readNativeQuoteEnabled())
        }
        window.addEventListener(NATIVE_QUOTE_EVENT, refresh)
        return function () {
          window.removeEventListener(NATIVE_QUOTE_EVENT, refresh)
        }
      }, [])
      var subject = props !== null && typeof props === 'object' ? props.subject : null
      if (
        subject === null
        || subject.kind !== 'bundle'
        || subject.pkg === null
        || typeof subject.pkg !== 'object'
        || subject.pkg.name !== TAB_ID
      ) {
        return null
      }
      return h(
        'section',
        { className: 'dsh-quote-ask-native-setting', 'data-plugin-config': 'native-quote' },
        h(
          'div',
          { className: 'dsh-quote-ask-native-setting-row' },
          h(
            'div',
            { className: 'dsh-quote-ask-native-setting-copy' },
            h('div', { className: 'dsh-quote-ask-native-setting-title' }, '系统「引用文本」'),
            h(
              'div',
              { className: 'dsh-quote-ask-native-setting-desc' },
              enabled
                ? '已开启：选中文字时显示 DSH 自带的「引用文本」按钮。'
                : '已关闭：选中文字时不再显示 DSH 自带的「引用文本」按钮，仍可使用引问右键菜单。',
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'switch',
              'aria-checked': enabled,
              'aria-label': enabled ? '关闭系统引用文本' : '开启系统引用文本',
              className: 'dsh-quote-ask-native-setting-switch',
              'data-on': enabled ? 'true' : 'false',
              onClick: function () {
                var next = !enabled
                setEnabled(next)
                setNativeQuoteEnabled(next)
              },
            },
            h('span', { className: 'dsh-quote-ask-native-setting-thumb' }),
          ),
        ),
      )
    }

    function installNativeQuoteSetting(scope) {
      scope.slots.inject('plugins.detail.section', function () {
        return scope.slots.register(
          {
            name: 'plugins.detail.section',
            id: 'dsh-quote-ask-native-quote',
            order: 100,
          },
          NativeQuoteSetting,
        )
      })
    }

    /* --------------------------------------------------------------------- *
     * Sent-quote history under the user's question.
     *
     * DSH's user-message row exposes no "after bubble" slot, so the chip is a
     * DOM companion inserted after `[data-message-bubble]`. The quote batch is
     * captured when the main session starts its next turn; it is therefore
     * available after the Host clears the composer attachment.
     * --------------------------------------------------------------------- */

    function readMainHistoryMap() {
      var value = readJsonStore(MAIN_HISTORY_KEY)
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
      return value
    }

    function writeMainHistoryMap(map) {
      try {
        if (Object.keys(map).length === 0) window.localStorage.removeItem(MAIN_HISTORY_KEY)
        else writeJsonStore(MAIN_HISTORY_KEY, map)
      } catch {
        /* storage unavailable */
      }
    }

    /** Drop one side session's quote-history key; the main conversation's own key stays. */
    function removeQuoteHistoryForSession(sessionId) {
      var map = readMainHistoryMap()
      if (!Object.prototype.hasOwnProperty.call(map, sessionId)) return false
      delete map[sessionId]
      writeMainHistoryMap(map)
      return true
    }

    function historyEntriesForSession(sessionId) {
      var map = readMainHistoryMap()
      var entries = map[sessionId]
      return Array.isArray(entries) ? entries : []
    }

    function mainContentForSession(sessionId) {
      var contents = document.querySelectorAll('[data-conversation-content]')
      for (var index = 0; index < contents.length; index += 1) {
        var content = contents[index]
        if (typeof content.getAttribute !== 'function') continue
        if (content.getAttribute('data-conversation-region') !== 'chat') continue
        if (content.getAttribute('data-conversation-session') !== sessionId) continue
        var owner = typeof content.closest === 'function' ? content.closest('[data-sidebar-right-session]') : null
        if (owner !== null && owner.getAttribute('data-sidebar-right-session') !== sessionId && !isOwnSideChatContent(content)) continue
        return content
      }
      return null
    }

    function userRowText(row) {
      var bubble = row.querySelector('[data-message-bubble]')
      var text = bubble !== null ? bubble.textContent : row.textContent
      return typeof text === 'string' ? text.trim() : ''
    }

    function latestUserRow(sessionId) {
      var content = mainContentForSession(sessionId)
      if (content === null) return null
      var rows = content.querySelectorAll('[data-chat-flow-kind="user"]')
      return rows.length === 0 ? null : rows[rows.length - 1]
    }

    function rowIdentity(row) {
      return {
        nodeKey: row.getAttribute('data-chat-node-key') || row.getAttribute('data-chat-flow-key') || null,
        turn: Number.isSafeInteger(Number(row.getAttribute('data-chat-turn'))) ? Number(row.getAttribute('data-chat-turn')) : null,
        text: userRowText(row),
      }
    }

    function sameUserRow(row, baseline) {
      if (baseline === null || typeof baseline !== 'object') return false
      var current = rowIdentity(row)
      if (current.nodeKey !== null && baseline.nodeKey !== null) return current.nodeKey === baseline.nodeKey
      if (current.turn !== null && baseline.turn !== null) return current.turn === baseline.turn && current.text === baseline.text
      return current.text === baseline.text
    }

    function historyEntryOfRow(row, entries) {
      var nodeKey = row.getAttribute('data-chat-node-key') || row.getAttribute('data-chat-flow-key') || ''
      var turn = Number(row.getAttribute('data-chat-turn'))
      var text = userRowText(row)
      for (var index = entries.length - 1; index >= 0; index -= 1) {
        var entry = entries[index]
        if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.quotes)) continue
        if (nodeKey.length > 0 && entry.nodeKey === nodeKey) return entry
        if (entry.text === text && (!Number.isSafeInteger(turn) || entry.turn === null || entry.turn === turn)) return entry
      }
      return null
    }

    function renderHistoryIntoRow(row, entry) {
      if (row.querySelector('.dsh-quote-ask-history') !== null) return
      var bubble = row.querySelector('[data-message-bubble]')
      if (bubble === null) return
      var quotes = entry.quotes.filter(function (item) { return typeof item === 'string' && item.length > 0 })
      if (quotes.length === 0) return
      var wrap = document.createElement('div')
      wrap.className = 'dsh-quote-ask-history'
      wrap.setAttribute('data-dsh-quote-ask-history', 'true')
      var chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'dsh-quote-ask-quote-chip dsh-quote-ask-history-chip'
      chip.setAttribute('aria-expanded', 'false')
      chip.textContent = '已选文本片段 · ' + quotes.length
      var panel = document.createElement('div')
      panel.className = 'dsh-quote-ask-history-panel'
      panel.hidden = true
      var head = document.createElement('div')
      head.className = 'dsh-quote-ask-history-head'
      head.textContent = '已选文本片段（' + quotes.length + '）'
      var list = document.createElement('div')
      list.className = 'dsh-quote-ask-history-list'
      for (var index = 0; index < quotes.length; index += 1) {
        var item = document.createElement('div')
        item.className = 'dsh-quote-ask-history-item'
        var badge = document.createElement('span')
        badge.className = 'dsh-quote-ask-history-index'
        badge.textContent = String(index + 1)
        var text = document.createElement('span')
        text.className = 'dsh-quote-ask-history-text'
        text.textContent = quotes[index]
        item.appendChild(badge)
        item.appendChild(text)
        list.appendChild(item)
      }
      panel.appendChild(head)
      panel.appendChild(list)
      var pinned = false
      var openTimer = null
      var closeTimer = null
      function clearOpenTimer() {
        if (openTimer !== null) {
          window.clearTimeout(openTimer)
          openTimer = null
        }
      }
      function clearCloseTimer() {
        if (closeTimer !== null) {
          window.clearTimeout(closeTimer)
          closeTimer = null
        }
      }
      function setPanelVisible(visible) {
        panel.hidden = !visible
        panel.setAttribute('data-pinned', pinned && visible ? 'true' : 'false')
        chip.setAttribute('aria-expanded', visible ? 'true' : 'false')
      }
      function schedulePreview() {
        clearOpenTimer()
        openTimer = window.setTimeout(function () {
          openTimer = null
          if (!pinned && panel.hidden) setPanelVisible(true)
        }, 320)
      }
      function schedulePreviewClose() {
        clearCloseTimer()
        if (pinned) return
        closeTimer = window.setTimeout(function () {
          closeTimer = null
          if (!pinned) setPanelVisible(false)
        }, 280)
      }
      chip.addEventListener('mouseenter', function () {
        clearCloseTimer()
        if (!pinned && panel.hidden) schedulePreview()
      })
      chip.addEventListener('mouseleave', function () {
        clearOpenTimer()
        schedulePreviewClose()
      })
      panel.addEventListener('mouseenter', function () {
        clearCloseTimer()
        clearOpenTimer()
      })
      panel.addEventListener('mouseleave', function () {
        schedulePreviewClose()
      })
      var dismissBound = false
      function unbindDismiss() {
        if (!dismissBound) return
        dismissBound = false
        document.removeEventListener('pointerdown', onOutsidePointer, true)
        document.removeEventListener('keydown', onEscape, true)
      }
      function dismissPinned() {
        pinned = false
        setPanelVisible(false)
        unbindDismiss()
      }
      function onOutsidePointer(event) {
        var target = event.target
        if (target !== null && typeof target.closest === 'function' && target.closest('.dsh-quote-ask-history') !== null) return
        dismissPinned()
      }
      function onEscape(event) {
        if (event.key === 'Escape') dismissPinned()
      }
      function bindDismiss() {
        if (dismissBound) return
        dismissBound = true
        document.addEventListener('pointerdown', onOutsidePointer, true)
        document.addEventListener('keydown', onEscape, true)
      }
      chip.addEventListener('click', function (event) {
        event.preventDefault()
        event.stopPropagation()
        clearOpenTimer()
        clearCloseTimer()
        if (pinned) {
          pinned = false
          setPanelVisible(false)
          unbindDismiss()
        } else {
          pinned = true
          setPanelVisible(true)
          bindDismiss()
        }
      })
      wrap.appendChild(chip)
      wrap.appendChild(panel)
      bubble.insertAdjacentElement('afterend', wrap)
    }

    function scanMainQuoteHistory() {
      if (typeof document.querySelectorAll !== 'function') return
      var contents = document.querySelectorAll('[data-conversation-content]')
      for (var index = 0; index < contents.length; index += 1) {
        var content = contents[index]
        if (typeof content.getAttribute !== 'function') continue
        if (content.getAttribute('data-conversation-region') !== 'chat') continue
        var sessionId = content.getAttribute('data-conversation-session')
        if (!sessionId) continue
        var owner = typeof content.closest === 'function' ? content.closest('[data-sidebar-right-session]') : null
        if (owner !== null && owner.getAttribute('data-sidebar-right-session') !== sessionId && !isOwnSideChatContent(content)) continue
        var entries = historyEntriesForSession(sessionId)
        if (entries.length === 0) continue
        var rows = content.querySelectorAll('[data-chat-flow-kind="user"]')
        for (var rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
          var entry = historyEntryOfRow(rows[rowIndex], entries)
          if (entry !== null) renderHistoryIntoRow(rows[rowIndex], entry)
        }
      }
    }

    function recordSentMainQuotes(sessionId, rawItems, baseline) {
      var quotes = normalizeMainQuoteItems(rawItems).map(function (item) { return item.text })
      if (quotes.length === 0) return false
      var row = latestUserRow(sessionId)
      if (row === null || sameUserRow(row, baseline)) return false
      var identity = rowIdentity(row)
      var entry = {
        nodeKey: identity.nodeKey,
        turn: identity.turn,
        text: identity.text,
        quotes: quotes,
        createdAt: Date.now(),
      }
      var map = readMainHistoryMap()
      var entries = Array.isArray(map[sessionId]) ? map[sessionId] : []
      var duplicate = entries.some(function (existing) {
        if (existing === null || typeof existing !== 'object') return false
        var sameRow = entry.nodeKey !== null && existing.nodeKey === entry.nodeKey
        var sameText = entry.text.length > 0 && existing.text === entry.text && existing.turn === entry.turn
        return (sameRow || sameText) && JSON.stringify(existing.quotes) === JSON.stringify(quotes)
      })
      if (!duplicate) {
        entries.push(entry)
        if (entries.length > MAX_HISTORY_ENTRIES) entries = entries.slice(entries.length - MAX_HISTORY_ENTRIES)
        map[sessionId] = entries
        writeMainHistoryMap(map)
      }
      renderHistoryIntoRow(row, entry)
      return true
    }

    function scheduleRecordSentMainQuotes(sessionId, quoteItems, baseline, onRecorded) {
      var attempts = [120, 320, 700, 1400]
      var index = 0
      function attempt() {
        if (recordSentMainQuotes(sessionId, quoteItems, baseline)) {
          if (typeof onRecorded === 'function') {
            try {
              onRecorded()
            } catch {
              /* the history entry is already written */
            }
          }
          return
        }
        index += 1
        if (index < attempts.length) window.setTimeout(attempt, attempts[index])
      }
      window.setTimeout(attempt, attempts[0])
    }

    function clearSideChatQuoteEntry(sessionId, recordedItems) {
      var entry = getSessionEntry(sessionId)
      if (entry === null) return
      var recorded = normalizeMainQuoteItems(recordedItems)
      var remaining = quoteItemsOfEntry(entry).filter(function (item) {
        return !recorded.some(function (candidate) {
          return candidate.text === item.text
        })
      })
      entry.quotes = remaining
      delete entry.quote
      putSessionEntry(sessionId, entry)
    }

    function installQuoteHistory(scope) {
      scope.effect(
        function () {
          var observer = null
          var timer = null
          function scheduleScan() {
            if (timer !== null) return
            timer = window.setTimeout(function () {
              timer = null
              scanMainQuoteHistory()
            }, 80)
          }
          try {
            observer = new MutationObserver(scheduleScan)
            observer.observe(document.body, { childList: true, subtree: true })
          } catch {
            observer = null
          }
          scanMainQuoteHistory()
          return function () {
            if (observer !== null) observer.disconnect()
            if (timer !== null) window.clearTimeout(timer)
            if (typeof document.querySelectorAll !== 'function') return
            var wraps = document.querySelectorAll('[data-dsh-quote-ask-history="true"]')
            for (var index = 0; index < wraps.length; index += 1) {
              try {
                wraps[index].remove()
              } catch {
                /* document teardown */
              }
            }
          }
        },
        'quote-ask: sent quote history',
      )
    }

    /* --------------------------------------------------------------------- *
     * Registration.
     * --------------------------------------------------------------------- */

    function installResourceProvider(scope) {
      scope.effect(
        function () {
          return scope.resources.register({
            protocol: PROTOCOL,
            open: async function* openResource(address, openContext) {
              var sessionId = parseAddress(address)
              if (sessionId === null) {
                yield { ok: false, error: { code: 'invalid-address', message: 'dsh-quote-ask: invalid resource address' } }
                return
              }
              if (openContext.signal.aborted) return
              var reference = null
              try {
                reference = scope.sessions.retain(sessionId, { source: 'sideChat', signal: openContext.signal, facets: { conversation: true } })
              } catch (error) {
                yield { ok: false, error: { code: 'retain-failed', message: messageOf(error) } }
                return
              }
              try {
                // Wait for the retained generation's initial open before handing
                // it to SessionProvider. A side chat whose session has already
                // been cleaned up must surface as a resource failure instead of a
                // half-open reference, and the recovery path for a restored tab
                // needs the failure frame to be reachable.
                var ready = await Promise.race([
                  Promise.resolve(reference.ready).then(
                    function () { return { ok: true } },
                    function (error) { return { ok: false, error: error } },
                  ),
                  new Promise(function (resolve) {
                    if (openContext.signal.aborted) {
                      resolve({ ok: false, aborted: true })
                      return
                    }
                    openContext.signal.addEventListener('abort', function () { resolve({ ok: false, aborted: true }) }, { once: true })
                  }),
                ])
                if (ready.ok !== true) {
                  if (ready.aborted !== true) {
                    yield {
                      ok: false,
                      error: { code: 'session-unavailable', message: messageOf(ready.error) },
                    }
                  }
                  return
                }
                // Activity heartbeat: an open side chat whose layout was lost
                // (crash, cleared localStorage) is reaped by the Host only after
                // a long idle window.
                try {
                  var entry = getSessionEntry(sessionId)
                  if (entry !== null && typeof entry.sideChatId === 'string') {
                    hostPost('touch', { sideChatId: entry.sideChatId }).catch(function () {})
                  }
                } catch {
                  /* the heartbeat is best-effort */
                }
                yield {
                  ok: true,
                  value: { sessionId: sessionId, reference: reference },
                }
                await new Promise(function (resolve) {
                  if (openContext.signal.aborted) {
                    resolve()
                    return
                  }
                  openContext.signal.addEventListener('abort', function () { resolve() }, { once: true })
                })
              } finally {
                try {
                  reference.release()
                } catch {
                  /* already released */
                }
              }
            },
          })
        },
        'quote-ask: resource provider',
      )
    }

    function installTabType(scope) {
      scope.effect(
        function () {
          return scope.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            patterns: [ADDRESS_PREFIX + '**'],
            priority: 'extension',
            keepMounted: true,
            title: titleForAddress,
            guide: [{
              id: 'side-chat',
              order: 40,
              title: function () { return '侧聊' },
              description: function () { return '在当前对话旁开一个侧边聊天' },
            }],
          })
        },
        'quote-ask: tab type',
      )
    }

    function installTabBody(scope) {
      scope.slots.inject('sidebar.right.pane.tab', function () {
        return scope.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            children: { [CONVERSATION_SLOT]: { kind: 'single', scope: 'session' } },
          },
          makeTabBody(),
        )
      })
    }

    function installGuideEntry(scope) {
      scope.slots.inject('sidebar.right.tab.guide.entry', function () {
        return scope.slots.register({ name: 'sidebar.right.tab.guide.entry', key: TAB_ID }, makeGuideEntry(scope))
      })
    }

    /**
     * The tab's own title. Registering this seat (instead of relying only on the
     * tab type's `title(address)`, which is read once when the tab opens) makes
     * the strip label follow the stored side-chat title, so the auto title shows
     * up immediately and updates again after the legacy migration.
     */
    function makeTabTitle() {
      return function SideChatTabTitle(props) {
        var useTabInfo = props !== null && props !== undefined ? props.useTabInfo : null
        var info = typeof useTabInfo === 'function' ? useTabInfo() : null
        var tab = info !== null && info !== undefined && info.tab !== null && typeof info.tab === 'object' ? info.tab : null
        var contentId = tab !== null && typeof tab.contentId === 'string' ? tab.contentId : ''
        var versionState = React.useState(0)
        var setVersion = versionState[1]
        React.useEffect(function () {
          return subscribeEntriesChanged(function () {
            setVersion(function (value) {
              return value + 1
            })
          })
        }, [])
        var title = contentId.length > 0 ? titleForAddress(contentId) : '侧聊'
        return h('span', { className: 'dsh-quote-ask-tab-title', 'data-dsh-quote-ask-tab-title': '', title: title }, title)
      }
    }

    function installTabTitle(scope) {
      scope.slots.inject('sidebar.right.pane.tab.title', function () {
        return scope.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, makeTabTitle())
      })
    }

    function installConversationSlot(scope) {
      scope.slots.inject(CONVERSATION_SLOT, function () {
        return scope.slots.register({ name: CONVERSATION_SLOT }, makeConversationPanel())
      })
    }

    function installCloseHandler(scope) {
      scope.effect(
        function () {
          return scope.sidebarRight.registerCloseHandler(TAB_KIND, function (mainSessionId, tab) {
            try {
              if (!tab || tab.kind !== TAB_KIND) return
              var sessionId = parseAddress(tab.contentId)
              if (sessionId === null) return
              // Archived-main cleanup already owns this side chat: closing its
              // tab must not reach /cleanup (that route unarchives the id).
              if (archiveSuppressClose[sessionId] === true) return
              var entry = getSessionEntry(sessionId)
              var sideChatId = entry !== null && typeof entry.sideChatId === 'string' ? entry.sideChatId : null
              void cancelAndCleanup(scope, sessionId, sideChatId)
            } catch {
              /* a malformed tab must never break the sidebar */
            }
          })
        },
        'quote-ask: close handler',
      )
    }

    function installQuoteChip(scope) {
      scope.slots.inject('conversation.input.left', function () {
        return scope.slots.register(
          {
            name: 'conversation.input.left',
            id: 'dsh-quote-ask-quotes',
            order: 10,
            inject: function (sessionId) {
              return { sessionId: sessionId }
            },
          },
          makeQuoteChip(scope),
        )
      })
    }

    function installSelectionMenu(scope) {
      scope.slots.inject('shell.overlay', function () {
        return scope.slots.register({ name: 'shell.overlay', id: MENU_ID, order: 950 }, makeSelectionMenu(scope))
      })
    }

    /** Test-only handles into the tab-strip scrollbar (set by its own effect). */
    var tabScrollbarTestHooks = null
    /** Test-only handles into the main-conversation scroll anchor (set by its own effect). */
    var scrollAnchorTestHooks = null

    /**
     * Clamp a dragged tab width to [80, its title-fit max]; a non-finite value
     * falls back to the minimum. No max (undefined/null) means no ceiling.
     */
    function clampTabWidth(value, max) {
      var number = typeof value === 'number' ? value : Number(value)
      if (!isFinite(number)) return TAB_RESIZE_MIN
      var limit = typeof max === 'number' && isFinite(max) ? Math.max(TAB_RESIZE_MIN, Math.ceil(max)) : Number.POSITIVE_INFINITY
      return Math.max(TAB_RESIZE_MIN, Math.min(limit, Math.round(number)))
    }

    /**
     * Border-box width that shows a title of `titleWidth` px in full: the
     * measured text + dockkit's .tab horizontal padding (0 10px) + the 30px
     * DSH reserves for its title mask/close button (see TAB_TITLE_RESERVE).
     * Titles narrower than the 80px floor still get 80, so min <= max holds.
     */
    function fitTabWidth(titleWidth) {
      var text = typeof titleWidth === 'number' ? titleWidth : Number(titleWidth)
      if (!isFinite(text) || text < 0) text = 0
      return Math.max(TAB_RESIZE_MIN, Math.ceil(text) + TAB_TITLE_PADDING + TAB_TITLE_RESERVE)
    }

    /**
     * Text width of a title, independent of the tab's current width: a Range
     * reports the text's own box while the title is clipped and does not
     * stretch when the tab was widened (scrollWidth alone would); scrollWidth
     * is the fallback where Range geometry is unavailable.
     */
    function measureTitleTextWidth(title) {
      if (title === null || title === undefined) return 0
      try {
        if (typeof document.createRange === 'function') {
          var range = document.createRange()
          range.selectNodeContents(title)
          if (typeof range.getBoundingClientRect === 'function') {
            var rect = range.getBoundingClientRect()
            if (rect !== null && rect !== undefined && typeof rect.width === 'number' && rect.width > 0) return rect.width
          }
        }
      } catch {
        /* fall through to scrollWidth */
      }
      if (typeof title.scrollWidth === 'number' && title.scrollWidth > 0) return title.scrollWidth
      return 0
    }

    /**
     * The title span of a tab: our own seat marker first (quote-ask tabs), then
     * dockkit's generic title span (other tabs of the same strip).
     */
    function titleInTab(tab) {
      if (tab === null || tab === undefined || typeof tab.querySelector !== 'function') return null
      var mine = tab.querySelector('[data-dsh-quote-ask-tab-title]')
      if (mine !== null) return mine
      return tab.querySelector('[data-dockkit-tab-title]')
    }

    /** The border-box width that fits a tab's title, or null when unmeasurable. */
    function tabMaxWidth(tab) {
      var text = measureTitleTextWidth(titleInTab(tab))
      if (!(text > 0)) return null
      return fitTabWidth(text)
    }

    /**
     * Splitter widths for one gap drag: the left tab follows the pointer by
     * `dx`, the right tab gives/takes the same delta. Each is clamped to
     * [80, its own title-fit max] (no max = unbounded); once one tab reaches
     * its limit the other keeps the actual delta (the strip then overflows).
     */
    function resolveTabResize(startLeft, startRight, dx, leftMax, rightMax) {
      var left = clampTabWidth(startLeft + dx, leftMax)
      var right = clampTabWidth(startRight - (left - startLeft), rightMax)
      return { left: left, right: right }
    }

    /** Read the persisted tab widths, dropping anything malformed. */
    function readStoredTabWidths() {
      var raw = null
      try {
        raw = JSON.parse(window.localStorage.getItem(TAB_WIDTHS_KEY) || 'null')
      } catch {
        raw = null
      }
      var widths = {}
      if (raw === null || typeof raw !== 'object') return widths
      var keys = Object.keys(raw)
      for (var index = 0; index < keys.length; index += 1) {
        var key = keys[index]
        if (key.length === 0 || key === '__proto__' || key === 'constructor' || key === 'prototype') continue
        widths[key] = clampTabWidth(raw[key])
      }
      return widths
    }

    function storeTabWidths(widths) {
      try {
        window.localStorage.setItem(TAB_WIDTHS_KEY, JSON.stringify(widths))
      } catch {
        /* storage unavailable: the widths still hold for this page */
      }
    }

    /**
     * A visible draggable horizontal scrollbar for the right-sidebar tab strip
     * (the strip that holds the 引问 side-chat tabs). DSH hides the native strip
     * scrollbar (`scrollbar-width:none`), so later tabs become unreachable once
     * enough side chats are open. The rail is a small fixed overlay pinned to the
     * *top* of the strip:
     *
     *   - the strip is found through the dockkit DOM contract, not through a
     *     hashed class or a tab label: `[data-sidebar-right-session]` is the
     *     right-panel root and `[data-dockkit-strip-tabs]` is its horizontal
     *     scroller (the element with `overflow-x:auto`);
     *   - the strip owned by this plugin is preferred (a tab whose
     *     `[data-dockkit-tab]` contains our own title marker
     *     `[data-dsh-quote-ask-tab-title]` — the label text is model-generated and
     *     never decides this), then an overflowing strip, then the first visible
     *     one;
     *   - the rail sits in the strip's 10px top padding, above the tab labels, so
     *     it never covers a clickable tab;
     *   - scrolling is disabled from smooth while dragging so the thumb tracks
     *     the pointer 1:1 instead of easing behind it.
     *   - since 1.2.10 the gaps between the tabs of that same strip are
     *     draggable splitters: dragging one moves the left tab and the right
     *     tab in opposite directions (80px floor; each tab's ceiling is the
     *     width that fits its own title incl. DSH's mask/close reserve, measured since 1.2.11), with the
     *     width kept inline on the tab and persisted per tab id. Since 1.2.11
     *     a double-click on a tab snaps it to that title-fit width, and the
     *     gap hover cue is only a thicker neutral hairline (no blue, no pad).
     */
    function installTopTabScrollbar(scope) {
      scope.effect(
        function () {
          var rail = null
          var thumb = null
          var strip = null
          var drag = null
          var scanTimer = null
          var rafId = null
          var wheelBound = null
          var resizeStrip = null
          var resizeEventStrip = null
          var resizeTabs = []
          var resizeGaps = []
          var resizeDrag = null
          var tabWidths = readStoredTabWidths()
          var disposed = false
          var debug = false
          try {
            debug = window.__DSH_QUOTE_ASK_SCROLLBAR_DEBUG__ === true
          } catch {
            debug = false
          }

          function ourTabIn(scroller) {
            if (scroller === null || scroller === undefined || typeof scroller.querySelectorAll !== 'function') return null
            var tabs = scroller.querySelectorAll('[data-dockkit-tab]')
            for (var index = 0; index < tabs.length; index += 1) {
              var tab = tabs[index]
              // Our sidebar.right.pane.tab.title seat renders this marker. The
              // label text is generated by the model since 1.2.6, so it must
              // never decide which strip is ours.
              if (typeof tab.querySelector === 'function' && tab.querySelector('[data-dsh-quote-ask-tab-title]') !== null) return tab
            }
            return null
          }

          function overflowOf(scroller) {
            if (scroller === null || scroller === undefined) return 0
            var scrollWidth = typeof scroller.scrollWidth === 'number' ? scroller.scrollWidth : 0
            var clientWidth = typeof scroller.clientWidth === 'number' ? scroller.clientWidth : 0
            return Math.max(0, scrollWidth - clientWidth)
          }

          function isVisible(scroller) {
            if (scroller === null || scroller === undefined || typeof scroller.getBoundingClientRect !== 'function') return false
            var rect = scroller.getBoundingClientRect()
            return rect.width > 40 && rect.height > 0
          }

          function pushAll(target, list) {
            if (list === null || list === undefined) return
            for (var index = 0; index < list.length; index += 1) target.push(list[index])
          }

          function isOpenRoot(root) {
            if (root === null || root === undefined) return false
            try {
              if (typeof root.getAttribute === 'function') {
                // The panel root marks itself open only while the right sidebar is
                // expanded; a collapsed panel is slid off screen, so its rail must
                // stay hidden.
                if (root.getAttribute('data-sidebar-right-open') === null) return false
              }
              if (typeof root.getBoundingClientRect === 'function') {
                var rect = root.getBoundingClientRect()
                if (rect.width <= 40) return false
                var viewportWidth = typeof window.innerWidth === 'number' ? window.innerWidth : 0
                if (viewportWidth > 0 && rect.left > viewportWidth - 40) return false
              }
              return true
            } catch {
              return true
            }
          }

          function findStrip() {
            if (typeof document.querySelectorAll !== 'function') return null
            var candidates = []
            var roots = document.querySelectorAll('[data-sidebar-right-session]')
            for (var rootIndex = 0; rootIndex < roots.length; rootIndex += 1) {
              var root = roots[rootIndex]
              if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') continue
              if (!isOpenRoot(root)) continue
              pushAll(candidates, root.querySelectorAll('[data-dockkit-strip-tabs]'))
            }
            if (candidates.length === 0 && roots.length === 0) {
              // No right panel at all: fall back to any dockkit strip that holds
              // our tabs (a floated side-chat pane, or a DSH build where the
              // panel root attribute is missing). A *collapsed* panel keeps its
              // root in the DOM and must keep the rail hidden, so it does not
              // take this fallback.
              pushAll(candidates, document.querySelectorAll('[data-dockkit-strip-tabs]'))
            }
            var firstVisible = null
            var overflowing = null
            var ours = null
            for (var index = 0; index < candidates.length; index += 1) {
              var candidate = candidates[index]
              if (!isVisible(candidate)) continue
              if (firstVisible === null) firstVisible = candidate
              if (overflowing === null && overflowOf(candidate) > 2) overflowing = candidate
              if (ours === null && ourTabIn(candidate) !== null) ours = candidate
            }
            // Our own strip wins even when another strip overflows more; the
            // first overflowing / first visible strip is only the fallback.
            var chosen = ours !== null ? ours : (overflowing !== null ? overflowing : firstVisible)
            if (debug) {
              try {
                console.log('[dsh-quote-ask] tab strip candidates', candidates.length, 'chosen', chosen, 'overflow', overflowOf(chosen))
              } catch {
                /* console unavailable */
              }
            }
            return chosen
          }

          function resizeKey(tab) {
            var key = typeof tab.getAttribute === 'function' ? tab.getAttribute('data-dockkit-tab') : null
            return typeof key === 'string' ? key : ''
          }

          /** The tab's current outer width; the minimum is a safe fallback. */
          function tabWidthOf(tab) {
            try {
              var rect = tab.getBoundingClientRect()
              if (rect !== null && rect !== undefined && typeof rect.width === 'number' && rect.width > 0) return Math.round(rect.width)
            } catch {
              /* ignore */
            }
            var offset = typeof tab.offsetWidth === 'number' ? tab.offsetWidth : 0
            return offset > 0 ? Math.round(offset) : TAB_RESIZE_MIN
          }

          /**
           * Width is set inline on the tab, never in DSH's stylesheet: the flex
           * shorthand beats dockkit's `flex:0 1 auto; max-width:170px`, and
           * border-box makes the inline px match the outer box the pointer measured.
           */
          function paintTabWidth(tab, width) {
            var style = tab.style
            if (style === undefined || style === null) return
            if (typeof width === 'number' && isFinite(width)) {
              var px = Math.round(width) + 'px'
              // Already painted with this exact width (e.g. a scroll/resize
              // resync): leave the attribute/style untouched so DSH attribute
              // observers do not see needless writes.
              if (tab.getAttribute(TAB_RESIZED_ATTR) !== null && style.width === px) return
              style.width = px
              style.minWidth = px
              style.maxWidth = px
              style.flex = '0 0 auto'
              style.boxSizing = 'border-box'
              tab.setAttribute(TAB_RESIZED_ATTR, '')
              return
            }
            if (tab.getAttribute(TAB_RESIZED_ATTR) === null) return
            style.width = ''
            style.minWidth = ''
            style.maxWidth = ''
            style.flex = ''
            style.boxSizing = ''
            tab.removeAttribute(TAB_RESIZED_ATTR)
          }

          function releaseResizeGaps() {
            for (var index = 0; index < resizeGaps.length; index += 1) {
              try {
                resizeGaps[index].removeAttribute(TAB_GAP_ATTR)
                resizeGaps[index].removeAttribute('title')
              } catch {
                /* document teardown */
              }
            }
            resizeGaps = []
          }

          function clearResizedTabs() {
            for (var index = 0; index < resizeTabs.length; index += 1) paintTabWidth(resizeTabs[index], null)
            resizeTabs = []
          }

          /**
           * A gap is the non-tab element child sitting directly between two tab
           * children of the scroller (dockkit renders an unlabelled 10px .slot
           * before every tab after the first); hashed class names are not used.
           */
          function findResizeGaps(scroller, tabs) {
            var gaps = []
            var children = scroller !== null && scroller !== undefined ? scroller.children : null
            if (tabs.length < 2 || children === null || children === undefined || typeof children.length !== 'number') return gaps
            for (var index = 1; index < children.length - 1; index += 1) {
              var gap = children[index]
              var left = children[index - 1]
              var right = children[index + 1]
              if (gap === null || gap === undefined || left === null || left === undefined || right === null || right === undefined) continue
              if (typeof gap.getAttribute !== 'function' || typeof left.getAttribute !== 'function' || typeof right.getAttribute !== 'function') continue
              if (gap.getAttribute('data-dockkit-tab') !== null) continue
              if (left.getAttribute('data-dockkit-tab') === null || right.getAttribute('data-dockkit-tab') === null) continue
              gaps.push(gap)
            }
            return gaps
          }

          /**
           * Re-attach the inline widths and the gap markers after every React
           * commit / strip remount. Widths live in tabWidths (persisted under
           * TAB_WIDTHS_KEY) so a remounted tab gets its width back by tab id;
           * only strips holding our title marker are touched.
           */
          function syncTabResize(next) {
            if (next === null || next === undefined) return
            var wanted = ourTabIn(next) !== null ? next : null
            if (wanted !== resizeStrip) {
              releaseResizeGaps()
              clearResizedTabs()
              resizeStrip = wanted
            }
            if (wanted !== resizeEventStrip) {
              if (resizeEventStrip !== null) {
                resizeEventStrip.removeEventListener('pointerdown', onResizePointerDown, true)
                resizeEventStrip.removeEventListener('mousedown', onResizeMouseDown, true)
                resizeEventStrip.removeEventListener('dblclick', onResizeDoubleClick, true)
              }
              resizeEventStrip = wanted
              if (wanted !== null) {
                wanted.addEventListener('pointerdown', onResizePointerDown, true)
                wanted.addEventListener('mousedown', onResizeMouseDown, true)
                wanted.addEventListener('dblclick', onResizeDoubleClick, true)
              }
            }
            if (wanted === null) return
            var tabs = wanted.querySelectorAll('[data-dockkit-tab]')
            var liveTabs = []
            var shrunk = false
            for (var index = 0; index < tabs.length; index += 1) {
              var tab = tabs[index]
              liveTabs.push(tab)
              var key = resizeKey(tab)
              var width = key.length > 0 && Object.prototype.hasOwnProperty.call(tabWidths, key) ? tabWidths[key] : null
              // 1.2.11: the ceiling is the tab's own title. A stored width from
              // an older, longer title (or from before this release) is clamped
              // back to the fresh measurement and persisted that way.
              if (width !== null) {
                var max = tabMaxWidth(tab)
                if (max !== null) {
                  var limited = clampTabWidth(width, max)
                  if (limited !== width) {
                    tabWidths[key] = limited
                    width = limited
                    shrunk = true
                  }
                }
              }
              paintTabWidth(tab, width)
            }
            resizeTabs = liveTabs
            if (shrunk) storeTabWidths(tabWidths)
            var gaps = findResizeGaps(wanted, tabs)
            var previous = resizeGaps
            var keep = []
            for (index = 0; index < gaps.length; index += 1) {
              var gap = gaps[index]
              if (gap.getAttribute(TAB_GAP_ATTR) === null) {
                gap.setAttribute(TAB_GAP_ATTR, '')
                gap.setAttribute('title', '拖动调整两侧标签宽度')
              }
              keep.push(gap)
            }
            for (index = 0; index < previous.length; index += 1) {
              if (keep.indexOf(previous[index]) !== -1) continue
              previous[index].removeAttribute(TAB_GAP_ATTR)
              previous[index].removeAttribute('title')
            }
            resizeGaps = keep
          }

          /** Both tab neighbours of a gap, or null when it is not between two tabs. */
          function tabsAround(gap) {
            var parent = gap !== null && gap !== undefined ? gap.parentElement : null
            var kids = parent !== null && parent !== undefined ? parent.children : null
            if (kids === null || kids === undefined || typeof kids.length !== 'number') return null
            for (var index = 1; index < kids.length - 1; index += 1) {
              if (kids[index] !== gap) continue
              if (kids[index - 1].getAttribute('data-dockkit-tab') === null) return null
              if (kids[index + 1].getAttribute('data-dockkit-tab') === null) return null
              return { left: kids[index - 1], right: kids[index + 1] }
            }
            return null
          }

          function gapAt(target) {
            var node = target
            while (node !== null && node !== undefined && node !== strip) {
              if (typeof node.getAttribute === 'function' && node.getAttribute(TAB_GAP_ATTR) !== null) return node
              node = node.parentElement
            }
            return null
          }

          /** The tab containing `target`, or null when the press is on a gap/outside. */
          function tabAt(target) {
            var node = target
            while (node !== null && node !== undefined && node !== strip) {
              if (typeof node.getAttribute === 'function' && node.getAttribute('data-dockkit-tab') !== null) return node
              node = node.parentElement
            }
            return null
          }

          /** A nested control (close button) keeps its own click behaviour. */
          function isTabControl(target, tab) {
            var node = target
            while (node !== null && node !== undefined && node !== tab) {
              var tag = typeof node.tagName === 'string' ? node.tagName : node.tag
              if (typeof tag === 'string' && tag.toLowerCase() === 'button') return true
              if (typeof node.getAttribute === 'function' && node.getAttribute('data-dockkit-tab-close') !== null) return true
              node = node.parentElement
            }
            return false
          }

          function onResizePointerDown(event) {
            if (event === null || event === undefined || resizeDrag !== null) return
            if (event.button !== undefined && event.button !== 0) return
            var gap = gapAt(event.target)
            if (gap === null) return
            var sides = tabsAround(gap)
            if (sides === null) return
            // The gap is not a tab: stop the press here so it never reaches a
            // tab-drag gesture, and prevent the browser from selecting text.
            try { event.stopPropagation() } catch { /* ignore */ }
            try { event.preventDefault() } catch { /* ignore */ }
            resizeDrag = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startLeft: tabWidthOf(sides.left),
              startRight: tabWidthOf(sides.right),
              leftMax: tabMaxWidth(sides.left),
              rightMax: tabMaxWidth(sides.right),
              left: sides.left,
              right: sides.right,
              gap: gap,
              moved: false,
            }
            try { gap.setPointerCapture(event.pointerId) } catch { /* ignore */ }
            try { document.body.style.userSelect = 'none' } catch { /* ignore */ }
            try { document.body.style.cursor = 'col-resize' } catch { /* ignore */ }
            window.addEventListener('pointermove', onResizePointerMove, true)
            window.addEventListener('pointerup', stopResize, true)
            window.addEventListener('pointercancel', stopResize, true)
            window.addEventListener('blur', stopResize)
          }

          function onResizePointerMove(event) {
            if (resizeDrag === null || event === null || event === undefined) return
            if (resizeDrag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== resizeDrag.pointerId) return
            var next = resolveTabResize(resizeDrag.startLeft, resizeDrag.startRight, event.clientX - resizeDrag.startX, resizeDrag.leftMax, resizeDrag.rightMax)
            resizeDrag.moved = true
            var leftKey = resizeKey(resizeDrag.left)
            var rightKey = resizeKey(resizeDrag.right)
            if (leftKey.length > 0) tabWidths[leftKey] = next.left
            if (rightKey.length > 0) tabWidths[rightKey] = next.right
            paintTabWidth(resizeDrag.left, next.left)
            paintTabWidth(resizeDrag.right, next.right)
            // scrollWidth just changed: let the rail/thumb resync from sync().
            scheduleSync()
            try { event.preventDefault() } catch { /* ignore */ }
          }

          /**
           * 1.2.11 — double-clicking a tab snaps its width to the natural width
           * of its title (the same fit a gap drag clamps to), persists it and
           * lets the scrollbar resync. DSH's click activation stays untouched:
           * no click handler is registered or stopped here.
           */
          function onResizeDoubleClick(event) {
            if (event === null || event === undefined) return
            if (event.button !== undefined && event.button !== 0) return
            var tab = tabAt(event.target)
            if (tab === null || isTabControl(event.target, tab)) return
            var max = tabMaxWidth(tab)
            if (max === null) return
            var key = resizeKey(tab)
            if (key.length > 0) tabWidths[key] = max
            paintTabWidth(tab, max)
            storeTabWidths(tabWidths)
            try { event.preventDefault() } catch { /* ignore */ }
            scheduleSync()
          }

          /**
           * The second mousedown of a double-click would start a word selection:
           * cancel its default only (never the first press, never a nested
           * control). pointerdown / click stay untouched so DSH still activates.
           */
          function onResizeMouseDown(event) {
            if (event === null || event === undefined) return
            if (event.button !== undefined && event.button !== 0) return
            if (typeof event.detail !== 'number' || event.detail < 2) return
            var tab = tabAt(event.target)
            if (tab === null || isTabControl(event.target, tab)) return
            try { event.preventDefault() } catch { /* ignore */ }
          }

          function stopResize(event) {
            if (resizeDrag === null) return
            if (event !== null && event !== undefined && resizeDrag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== resizeDrag.pointerId) return
            var ended = resizeDrag
            resizeDrag = null
            try { if (ended.gap !== null && ended.gap !== undefined) ended.gap.releasePointerCapture(ended.pointerId) } catch { /* ignore */ }
            try { document.body.style.userSelect = '' } catch { /* ignore */ }
            try { document.body.style.cursor = '' } catch { /* ignore */ }
            window.removeEventListener('pointermove', onResizePointerMove, true)
            window.removeEventListener('pointerup', stopResize, true)
            window.removeEventListener('pointercancel', stopResize, true)
            window.removeEventListener('blur', stopResize)
            if (ended.moved) {
              storeTabWidths(tabWidths)
              scheduleSync()
            }
          }

          function hide() {
            if (rail !== null) rail.style.display = 'none'
          }

          /**
           * Assign `scrollLeft` with smooth scrolling temporarily off: dockkit
           * styles the strip with `scroll-behavior:smooth`, which would make a
           * click or wheel step glide instead of landing where the pointer
           * asked.
           */
          function scrollToInstant(left) {
            if (strip === null) return
            var previous = ''
            try {
              previous = strip.style !== undefined && typeof strip.style.scrollBehavior === 'string' ? strip.style.scrollBehavior : ''
              if (strip.style !== undefined) strip.style.scrollBehavior = 'auto'
            } catch {
              previous = ''
            }
            strip.scrollLeft = left
            try {
              if (strip.style !== undefined) strip.style.scrollBehavior = previous
            } catch {
              /* ignore */
            }
            applyThumb(strip.scrollLeft)
          }

          function stripBoxOf(scroller) {
            if (scroller === null || scroller === undefined) return null
            try {
              if (typeof scroller.closest === 'function') {
                var box = scroller.closest('[data-dockkit-strip]')
                if (box !== null && box !== undefined) return box
              }
            } catch {
              /* fall through to the parent element */
            }
            return scroller.parentElement !== null && scroller.parentElement !== undefined ? scroller.parentElement : scroller
          }

          function applyThumb(scrollLeft, metrics) {
            if (rail === null || thumb === null || strip === null) return
            var trackWidth = metrics !== undefined && metrics !== null ? metrics.trackWidth : Math.max(80, rail.clientWidth)
            var thumbWidth = metrics !== undefined && metrics !== null ? metrics.thumbWidth : thumb.offsetWidth
            var maxScroll = Math.max(1, strip.scrollWidth - strip.clientWidth)
            var ratio = Math.max(0, Math.min(1, scrollLeft / maxScroll))
            var x = ratio * Math.max(0, trackWidth - thumbWidth)
            thumb.style.transform = 'translateX(' + x + 'px)'
          }

          function stopDrag(event) {
            if (drag === null) return
            if (event !== undefined && event !== null && drag.pointerId !== undefined && event.pointerId !== undefined) {
              if (event.pointerId !== drag.pointerId) return
            }
            var pointerId = drag.pointerId
            var previousBehavior = drag.previousBehavior
            drag = null
            try { if (pointerId !== undefined && thumb !== null) thumb.releasePointerCapture(pointerId) } catch { /* ignore */ }
            try { document.body.style.userSelect = '' } catch { /* ignore */ }
            try { document.body.style.cursor = '' } catch { /* ignore */ }
            try { if (strip !== null && strip.style !== undefined) strip.style.scrollBehavior = previousBehavior } catch { /* ignore */ }
            window.removeEventListener('pointermove', onDragMove, true)
            window.removeEventListener('pointerup', stopDrag, true)
            window.removeEventListener('pointercancel', stopDrag, true)
            window.removeEventListener('blur', stopDrag)
            if (!disposed) scheduleSync()
          }

          function onDragMove(event) {
            if (drag === null || strip === null) return
            if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return
            var usable = Math.max(1, drag.trackWidth - drag.thumbWidth)
            var delta = (event.clientX - drag.startX) / usable * drag.maxScroll
            var next = Math.max(0, Math.min(drag.maxScroll, drag.startScroll + delta))
            strip.scrollLeft = next
            applyThumb(next, drag)
            event.preventDefault()
          }

          function startDrag(event) {
            if (strip === null || drag !== null) return
            var trackWidth = Math.max(1, rail.clientWidth)
            var maxScroll = Math.max(1, strip.scrollWidth - strip.clientWidth)
            var previousBehavior = ''
            try {
              previousBehavior = strip.style !== undefined && typeof strip.style.scrollBehavior === 'string' ? strip.style.scrollBehavior : ''
              // Dockkit sets `scroll-behavior:smooth`; a smooth programmatic
              // scroll would ease behind the pointer and feel laggy, so the drag
              // forces auto and puts the original value back on release.
              if (strip.style !== undefined) strip.style.scrollBehavior = 'auto'
            } catch {
              previousBehavior = ''
            }
            drag = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startScroll: strip.scrollLeft,
              maxScroll: maxScroll,
              trackWidth: trackWidth,
              thumbWidth: thumb.offsetWidth,
              previousBehavior: previousBehavior,
            }
            try { thumb.setPointerCapture(event.pointerId) } catch { /* ignore */ }
            try { document.body.style.userSelect = 'none' } catch { /* ignore */ }
            try { document.body.style.cursor = 'grabbing' } catch { /* ignore */ }
            window.addEventListener('pointermove', onDragMove, true)
            window.addEventListener('pointerup', stopDrag, true)
            window.addEventListener('pointercancel', stopDrag, true)
            window.addEventListener('blur', stopDrag)
            event.preventDefault()
          }

          function ensureUi() {
            if (rail !== null) return
            rail = document.createElement('div')
            rail.className = 'dsh-quote-ask-tab-scrollbar'
            rail.setAttribute('aria-hidden', 'true')
            rail.setAttribute('data-dsh-quote-ask-scrollbar', '')
            rail.setAttribute('title', '拖动以滚动侧聊标签')
            thumb = document.createElement('div')
            thumb.className = 'dsh-quote-ask-tab-scrollbar-thumb'
            rail.appendChild(thumb)
            document.body.appendChild(rail)
            rail.addEventListener('pointerdown', function (event) {
              if (strip === null) return
              // Keep the press away from the window-drag / tab-drag listeners
              // that live on the strip ancestors.
              try { event.stopPropagation() } catch { /* ignore */ }
              if (event.target === thumb) {
                startDrag(event)
                return
              }
              var rect = rail.getBoundingClientRect()
              var ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)))
              scrollToInstant(ratio * Math.max(0, strip.scrollWidth - strip.clientWidth))
              event.preventDefault()
            })
          }

          function sync() {
            rafId = null
            if (drag !== null) return
            var next = findStrip()
            if (next === null) {
              strip = null
              hide()
              return
            }
            strip = next
            ensureUi()
            syncTabResize(strip)
            var overflow = overflowOf(strip)
            if (overflow <= 2) {
              hide()
              return
            }
            var scrollerRect = strip.getBoundingClientRect()
            if (scrollerRect.width <= 40 || scrollerRect.height <= 0) {
              hide()
              return
            }
            var box = stripBoxOf(strip)
            var boxRect = box !== null && typeof box.getBoundingClientRect === 'function' ? box.getBoundingClientRect() : scrollerRect
            var trackWidth = Math.max(60, scrollerRect.width - 4)
            var thumbWidth = Math.max(32, Math.min(trackWidth, trackWidth * strip.clientWidth / Math.max(1, strip.scrollWidth)))
            rail.style.display = 'block'
            rail.style.left = (scrollerRect.left + 2) + 'px'
            rail.style.width = trackWidth + 'px'
            // The tab strip reserves 10px of top padding above the tab labels;
            // the rail lives there so it reads as "the strip's scrollbar" and
            // never swallows a click aimed at a tab.
            rail.style.top = Math.max(0, boxRect.top + 1) + 'px'
            thumb.style.width = thumbWidth + 'px'
            applyThumb(strip.scrollLeft)
            if (wheelBound !== strip) {
              if (wheelBound !== null) wheelBound.removeEventListener('wheel', onWheel)
              wheelBound = strip
              strip.addEventListener('wheel', onWheel, { passive: false })
            }
          }

          function onWheel(event) {
            if (strip === null || overflowOf(strip) <= 2) return
            if (!event.shiftKey && Math.abs(event.deltaX) < Math.abs(event.deltaY)) return
            scrollToInstant(strip.scrollLeft + (event.deltaX || event.deltaY) * (event.deltaMode === 1 ? 24 : 1))
            event.preventDefault()
          }

          function scheduleSync() {
            if (disposed || rafId !== null) return
            rafId = window.requestAnimationFrame(sync)
          }

          var observer = null
          try {
            observer = new MutationObserver(scheduleSync)
            observer.observe(document.body, { childList: true, subtree: true })
          } catch {
            observer = null
          }
          window.addEventListener('resize', scheduleSync)
          window.addEventListener('scroll', scheduleSync, true)
          var off = subscribeEntriesChanged(scheduleSync)
          sync()
          if (window.__DSH_SIDE_CHAT_CONTRACT_TEST__ === true) {
            tabScrollbarTestHooks = {
              findStrip: findStrip,
              sync: sync,
              strip: function () { return strip },
              rail: function () { return rail },
              thumb: function () { return thumb },
              gaps: function () { return resizeGaps.slice() },
              tabs: function () { return resizeTabs.slice() },
              resize: {
                clampWidth: clampTabWidth,
                fit: fitTabWidth,
                maxWidth: tabMaxWidth,
                resolve: resolveTabResize,
                read: readStoredTabWidths,
                reload: function () { tabWidths = readStoredTabWidths(); sync() },
                widths: function () { return tabWidths },
                storageKey: TAB_WIDTHS_KEY,
              },
            }
          }
          return function () {
            disposed = true
            if (observer !== null) observer.disconnect()
            if (scanTimer !== null) window.clearTimeout(scanTimer)
            if (rafId !== null) window.cancelAnimationFrame(rafId)
            window.removeEventListener('resize', scheduleSync)
            window.removeEventListener('scroll', scheduleSync, true)
            if (wheelBound !== null) wheelBound.removeEventListener('wheel', onWheel)
            stopDrag()
            stopResize()
            if (resizeEventStrip !== null) {
              resizeEventStrip.removeEventListener('pointerdown', onResizePointerDown, true)
              resizeEventStrip.removeEventListener('mousedown', onResizeMouseDown, true)
              resizeEventStrip.removeEventListener('dblclick', onResizeDoubleClick, true)
            }
            resizeEventStrip = null
            releaseResizeGaps()
            clearResizedTabs()
            resizeStrip = null
            off()
            if (rail !== null) rail.remove()
            rail = null
            thumb = null
            strip = null
            drag = null
          }
        },
        'quote-ask: top tab scrollbar',
      )
    }

    /* --------------------------------------------------------------------- *
     * Main-conversation scroll anchoring across width changes (1.2.13;
     * same-frame reflow smoothness since 1.2.14).
     * --------------------------------------------------------------------- */

    /** DSH's own floor tolerance for following the latest answer (use-chat-reading.ts). */
    var SCROLL_ANCHOR_TAIL_GAP = 24
    /** Quiet time after the last width change before the locked anchor is verified and released. */
    var SCROLL_ANCHOR_SETTLE_MS = 220

    /**
     * Which edge a width change should hold still.
     *   'tail'   — DSH is following the latest answer ([data-chat-following-tail])
     *              or the reader is no more than SCROLL_ANCHOR_TAIL_GAP px above the floor;
     *   'bottom' — the reader is in the bottom screen: the distance to the floor is
     *              below one viewport height, so that distance is kept;
     *   'center' — otherwise anchor the text line at the vertical middle of the
     *              transcript viewport (the area above the sticky composer).
     */
    function scrollAnchorMode(state) {
      if (state.followingTail === true) return 'tail'
      var gap = state.bottomGap
      if (typeof gap !== 'number' || !isFinite(gap)) {
        gap = Math.max(0, (Number(state.floor) || 0) - (Number(state.scrollTop) || 0))
      }
      if (gap <= SCROLL_ANCHOR_TAIL_GAP) return 'tail'
      var height = Number(state.clientHeight) || 0
      return height > 0 && gap < height ? 'bottom' : 'center'
    }

    /** Clamp a scroll offset to [0, floor]; anything non-finite becomes 0. */
    function clampScrollTop(value, floor) {
      var max = typeof floor === 'number' && isFinite(floor) ? Math.max(0, floor) : 0
      var number = typeof value === 'number' ? value : Number(value)
      if (!isFinite(number)) return 0
      return Math.max(0, Math.min(max, number))
    }

    /**
     * Scroll offset after one width-driven reflow step. lock is the snapshot
     * taken before the width change ({ anchorTop, bottomGap }); measured is the
     * current geometry ({ scrollTop, floor, anchorTop }). A centre anchor that
     * cannot be measured returns null (leave the natural layout alone).
     */
    function resolveAnchoredScrollTop(mode, lock, measured) {
      var floor = Number(measured.floor) || 0
      var target
      if (mode === 'tail') {
        target = floor
      } else if (mode === 'bottom') {
        target = floor - (Number(lock.bottomGap) || 0)
      } else {
        if (typeof lock.anchorTop !== 'number' || !isFinite(lock.anchorTop)) return null
        if (typeof measured.anchorTop !== 'number' || !isFinite(measured.anchorTop)) return null
        target = (Number(measured.scrollTop) || 0) + (measured.anchorTop - lock.anchorTop)
      }
      return clampScrollTop(target, floor)
    }

    /** Main transcript scroll metrics; bottomGap is the distance from the floor. */
    function readScrollMetrics(scroller) {
      var height = scroller.clientHeight
      var floor = Math.max(0, scroller.scrollHeight - height)
      var top = scroller.scrollTop
      return { scrollTop: top, floor: floor, clientHeight: height, bottomGap: Math.max(0, floor - top) }
    }

    /** A chat content node of the main area: not our side-chat tab, not a right-sidebar panel. */
    function isMainChatContent(content) {
      if (content === null || content === undefined || typeof content.getAttribute !== 'function') return false
      if (content.getAttribute('data-conversation-region') !== 'chat') return false
      if (isOwnSideChatContent(content)) return false
      if (typeof content.closest === 'function' && content.closest('[data-sidebar-right-session]') !== null) return false
      return true
    }

    /** The visible main conversation scroller (the largest visible main chat content). */
    function findMainScrollScroller() {
      var contents = document.querySelectorAll('[data-conversation-content]')
      var best = null
      var bestArea = 0
      for (var index = 0; index < contents.length; index += 1) {
        var content = contents[index]
        if (!isMainChatContent(content)) continue
        var scroller = typeof content.querySelector === 'function' ? content.querySelector('[data-conversation-scroll]') : null
        if (scroller === null || scroller === undefined) continue
        if (!(scroller.clientWidth > 0) || !(scroller.clientHeight > 0)) continue
        var area = scroller.clientWidth * scroller.clientHeight
        if (area > bestArea) { best = scroller; bestArea = area }
      }
      return best
    }

    /** The vertical band the reader can see: below the top, above the sticky composer seat. */
    function transcriptViewport(scroller) {
      var rect = scroller.getBoundingClientRect()
      var top = rect.top
      var bottom = rect.bottom
      var composer = scroller.querySelector('[data-composer-seat]')
      if (composer !== null && composer !== undefined && typeof composer.getBoundingClientRect === 'function') {
        var composerTop = composer.getBoundingClientRect().top
        if (composerTop > top + 1 && composerTop < bottom) bottom = composerTop
      }
      return { top: top, bottom: bottom, left: rect.left, right: rect.right }
    }

    /** Rendered inline width of the transcript message column: the box text wraps in. */
    function flowColumnWidth(column) {
      if (column === null || column === undefined || typeof column.getBoundingClientRect !== 'function') return 0
      return column.getBoundingClientRect().width
    }

    /** Screen top of the character at start, or null when it has no line box. */
    function charRangeTop(node, start) {
      try {
        var range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + 1)
        var rects = typeof range.getClientRects === 'function' ? range.getClientRects() : null
        var rect = rects !== null && rects !== undefined && rects.length > 0 ? rects[0] : range.getBoundingClientRect()
        if (rect !== null && rect !== undefined && rect.height > 0) return rect.top
      } catch {
        /* unmeasurable node */
      }
      return null
    }

    /**
     * A text character a caret position refers to. The stored anchor is the
     * surviving text node plus that character index, so reflow can measure the
     * same line again without re-reading the screen.
     */
    function textAnchorAt(node, offset) {
      if (node === null || node === undefined || node.nodeType !== 3) return null
      var data = typeof node.data === 'string' ? node.data : ''
      if (data.length === 0) return null
      var index = typeof offset === 'number' && isFinite(offset) ? Math.max(0, Math.min(data.length - 1, Math.floor(offset))) : 0
      var candidates = [index, index - 1, index + 1, index - 2, index + 2]
      for (var i = 0; i < candidates.length; i += 1) {
        var start = candidates[i]
        if (start < 0 || start >= data.length) continue
        var top = charRangeTop(node, start)
        if (top !== null) return { kind: 'text', node: node, start: start, top: top }
      }
      return null
    }

    /** Measure the anchored text character again after a reflow (never re-picks from the screen). */
    function measureAnchorTop(anchor, scroller) {
      if (anchor === null || anchor === undefined) return null
      if (anchor.kind === 'text') return charRangeTop(anchor.node, anchor.start)
      var rows = typeof scroller.querySelectorAll === 'function' ? scroller.querySelectorAll('[data-chat-anchor-key]') : []
      for (var index = 0; index < rows.length; index += 1) {
        if (rows[index].getAttribute('data-chat-anchor-key') !== anchor.key) continue
        var rowRect = rows[index].getBoundingClientRect()
        return rowRect.height > 0 ? rowRect.top : null
      }
      return null
    }

    /**
     * The text line at the middle of the visible transcript: a caret probe
     * (text node + character index, re-measurable after reflow), or the
     * nearest [data-chat-anchor-key] row when the middle is not text.
     */
    function pickCenterAnchor(scroller, view) {
      var left = view.left
      var right = view.right
      var column = scroller.querySelector('[data-chat-flow]')
      if (column !== null && column !== undefined && typeof column.getBoundingClientRect === 'function') {
        var columnRect = column.getBoundingClientRect()
        var columnLeft = Math.max(left, columnRect.left)
        var columnRight = Math.min(right, columnRect.right)
        if (columnRight > columnLeft) { left = columnLeft; right = columnRight }
      }
      var x = (left + right) / 2
      var y = view.top + (view.bottom - view.top) / 2
      try {
        var caret = null
        if (typeof document.caretRangeFromPoint === 'function') {
          caret = document.caretRangeFromPoint(x, y)
        } else if (typeof document.caretPositionFromPoint === 'function') {
          var position = document.caretPositionFromPoint(x, y)
          if (position !== null && position !== undefined) caret = { startContainer: position.offsetNode, startOffset: position.offset }
        }
        if (caret !== null && caret !== undefined) {
          var node = caret.startContainer
          if (node !== null && node !== undefined && node.nodeType === 3) {
            var textAnchor = textAnchorAt(node, caret.startOffset)
            if (textAnchor !== null && textAnchor.top >= view.top - 1 && textAnchor.top < view.bottom) return textAnchor
          }
        }
      } catch {
        /* caret probing unavailable: fall back to the row anchor */
      }
      var rows = scroller.querySelectorAll('[data-chat-anchor-key]')
      var best = null
      var bestDistance = Number.POSITIVE_INFINITY
      for (var index = 0; index < rows.length; index += 1) {
        var row = rows[index]
        if (row.getAttribute('hidden') !== null || typeof row.getBoundingClientRect !== 'function') continue
        var rowRect = row.getBoundingClientRect()
        if (!(rowRect.height > 0) || rowRect.bottom <= view.top || rowRect.top >= view.bottom) continue
        var distance = y < rowRect.top ? rowRect.top - y : y > rowRect.bottom ? y - rowRect.bottom : 0
        if (distance < bestDistance) {
          best = { kind: 'row', key: row.getAttribute('data-chat-anchor-key'), top: rowRect.top }
          bestDistance = distance
        }
      }
      return best
    }

    /** Snapshot the current reading position before any width change. */
    function captureScrollAnchorState(scroller) {
      var metrics = readScrollMetrics(scroller)
      var following = scroller.querySelector('[data-chat-following-tail]') !== null
      var state = {
        mode: scrollAnchorMode({ followingTail: following, bottomGap: metrics.bottomGap, clientHeight: metrics.clientHeight }),
        scrollTop: metrics.scrollTop,
        floor: metrics.floor,
        bottomGap: metrics.bottomGap,
        anchor: null,
        anchorTop: null,
      }
      if (state.mode !== 'center') return state
      var view = transcriptViewport(scroller)
      if (view.bottom > view.top + 4) {
        var picked = pickCenterAnchor(scroller, view)
        if (picked !== null) {
          state.anchor = picked.kind === 'text'
            ? { kind: 'text', node: picked.node, start: picked.start }
            : { kind: 'row', key: picked.key }
          state.anchorTop = picked.top
        }
      }
      return state
    }

    /**
     * Keep the main conversation's reading position while its content width
     * changes (right sidebar open/close, sidebar width drag, window resize).
     * The centre text line stays at the same screen height, or the bottom gap
     * stays put near the end, or the transcript keeps following the tail. Only
     * scrollTop is written; fonts, line height and layout rules are untouched.
     */
    function installMainScrollAnchor(scope) {
      scope.effect(
        function () {
          var scroller = null
          var width = 0
          var flow = null
          var flowWidth = 0
          var snapshot = null
          var locked = null
          var expectedTop = null
          var settleTimer = null
          var rafId = null
          var observer = null
          var mutationObserver = null
          var disposed = false

          function scheduleSync() {
            if (disposed || rafId !== null) return
            rafId = window.requestAnimationFrame(function () {
              rafId = null
              if (disposed) return
              syncScroller()
              if (locked === null && scroller !== null) snapshot = captureScrollAnchorState(scroller)
            })
          }

          function onScroll() {
            if (disposed || scroller === null) return
            if (locked !== null && (expectedTop === null || Math.abs(scroller.scrollTop - expectedTop) > 1.5)) cancelLock()
            scheduleSync()
          }

          function syncScroller() {
            var next = findMainScrollScroller()
            if (next !== scroller) {
              if (scroller !== null) {
                scroller.removeEventListener('scroll', onScroll)
                if (observer !== null) observer.unobserve(scroller)
              }
              cancelLock()
              scroller = next
              snapshot = null
              expectedTop = null
              if (flow !== null && observer !== null) observer.unobserve(flow)
              flow = null
              flowWidth = 0
              if (scroller === null) { width = 0; return }
              width = scroller.clientWidth
              scroller.addEventListener('scroll', onScroll, { passive: true })
              if (observer !== null) observer.observe(scroller)
              snapshot = captureScrollAnchorState(scroller)
            }
            // DSH publishes its width variables from its own ResizeObserver
            // callbacks, so after our first compensation the message column can
            // reflow once more in the same frame. Observing that column makes the
            // second pass land in this callback, before the frame is painted.
            var nextFlow = scroller === null ? null : scroller.querySelector('[data-chat-flow]')
            if (nextFlow !== flow) {
              if (flow !== null && observer !== null) observer.unobserve(flow)
              flow = nextFlow
              flowWidth = flowColumnWidth(flow)
              if (flow !== null && observer !== null) observer.observe(flow)
            }
          }

          function cancelLock() {
            if (settleTimer !== null) window.clearTimeout(settleTimer)
            settleTimer = null
            locked = null
            expectedTop = null
            // Do not let a stale pre-scroll snapshot anchor the next frame:
            // the scheduled sync re-captures the line the reader moved to.
            snapshot = null
          }

          function compensate() {
            if (scroller === null || locked === null) return
            var metrics = readScrollMetrics(scroller)
            var anchorTop = null
            if (locked.mode === 'center') {
              anchorTop = measureAnchorTop(locked.anchor, scroller)
              if (anchorTop === null) {
                // The anchored text node was remounted: adopt the current middle
                // line once, for the rest of this drag, instead of re-picking every frame.
                var reanchor = captureScrollAnchorState(scroller)
                if (reanchor.mode !== 'center' || reanchor.anchor === null) {
                  locked = null
                  snapshot = reanchor
                  return
                }
                locked.anchor = reanchor.anchor
                locked.anchorTop = reanchor.anchorTop
                anchorTop = reanchor.anchorTop
              }
            }
            var target = resolveAnchoredScrollTop(locked.mode, locked, {
              scrollTop: metrics.scrollTop,
              floor: metrics.floor,
              anchorTop: anchorTop,
            })
            if (target === null) return
            if (Math.abs(target - metrics.scrollTop) > 0.5) scroller.scrollTop = target
            expectedTop = scroller.scrollTop
          }

          function settleAnchor() {
            settleTimer = null
            if (disposed || scroller === null || locked === null) return
            compensate()
            locked = null
            expectedTop = null
            snapshot = captureScrollAnchorState(scroller)
            width = scroller.clientWidth
          }

          function scheduleSettle() {
            if (settleTimer !== null) window.clearTimeout(settleTimer)
            settleTimer = window.setTimeout(settleAnchor, SCROLL_ANCHOR_SETTLE_MS)
          }

          function handleResize() {
            if (disposed || scroller === null) return
            var nextWidth = scroller.clientWidth
            var nextFlowWidth = flowColumnWidth(flow)
            var reflowed = nextFlowWidth !== flowWidth
            flowWidth = nextFlowWidth
            if (nextWidth === width) {
              if (locked === null) scheduleSync()
              // A same-frame width-variable reflow: only the message column's
              // width changed (height-only growth keeps the 1.2.13 no-op).
              else if (reflowed) compensate()
              return
            }
            width = nextWidth
            if (locked === null) {
              if (snapshot === null || (snapshot.mode === 'center' && snapshot.anchor === null)) {
                scheduleSync()
                return
              }
              locked = { mode: snapshot.mode, anchor: snapshot.anchor, anchorTop: snapshot.anchorTop, bottomGap: snapshot.bottomGap }
              expectedTop = scroller.scrollTop
            }
            compensate()
            scheduleSettle()
          }

          function insideScroller(target) {
            if (scroller === null || target === null || target === undefined) return false
            var node = target
            while (node !== null && node !== undefined) {
              if (node === scroller) return true
              node = node.parentElement
            }
            return false
          }

          function isScrollIntentKey(event) {
            var key = event && event.key
            return key === 'ArrowUp' || key === 'ArrowDown' || key === 'PageUp' || key === 'PageDown' || key === 'Home' || key === 'End' || key === ' '
          }

          function onPointerDown(event) {
            if (disposed || scroller === null) return
            if (insideScroller(event && event.target)) {
              // A press inside the transcript is a reading gesture: never yank it
              // back to an earlier anchor.
              cancelLock()
              scheduleSync()
              return
            }
            // Before a sidebar toggle/resize press, remember the line the reader sees.
            if (locked === null) snapshot = captureScrollAnchorState(scroller)
          }

          function onKeyDown(event) {
            if (disposed || scroller === null || !isScrollIntentKey(event)) return
            if (!insideScroller(event && event.target)) return
            cancelLock()
            scheduleSync()
          }

          function onReadingIntent(event) {
            if (disposed || scroller === null) return
            if (!insideScroller(event && event.target)) return
            cancelLock()
            scheduleSync()
          }

          function onWindowResize() {
            if (disposed) return
            if (scroller !== null) handleResize()
            scheduleSync()
          }

          try {
            if (typeof ResizeObserver === 'function') observer = new ResizeObserver(function () { handleResize() })
          } catch {
            observer = null
          }
          try {
            if (typeof MutationObserver === 'function') {
              mutationObserver = new MutationObserver(function () { scheduleSync() })
              mutationObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
            }
          } catch {
            mutationObserver = null
          }

          window.addEventListener('pointerdown', onPointerDown, true)
          window.addEventListener('keydown', onKeyDown, true)
          window.addEventListener('wheel', onReadingIntent, { capture: true, passive: true })
          window.addEventListener('touchstart', onReadingIntent, { capture: true, passive: true })
          window.addEventListener('resize', onWindowResize)
          syncScroller()

          if (window.__DSH_SIDE_CHAT_CONTRACT_TEST__ === true) {
            scrollAnchorTestHooks = {
              mode: scrollAnchorMode,
              clamp: clampScrollTop,
              next: resolveAnchoredScrollTop,
              tailGap: SCROLL_ANCHOR_TAIL_GAP,
              settleMs: SCROLL_ANCHOR_SETTLE_MS,
              sync: syncScroller,
              settle: settleAnchor,
              state: function () {
                return { scroller: scroller, snapshot: snapshot, locked: locked, width: width, expectedTop: expectedTop }
              },
            }
          }

          return function () {
            disposed = true
            if (observer !== null) observer.disconnect()
            if (mutationObserver !== null) mutationObserver.disconnect()
            cancelLock()
            if (rafId !== null) window.cancelAnimationFrame(rafId)
            if (scroller !== null) scroller.removeEventListener('scroll', onScroll)
            window.removeEventListener('pointerdown', onPointerDown, true)
            window.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('wheel', onReadingIntent, true)
            window.removeEventListener('touchstart', onReadingIntent, true)
            window.removeEventListener('resize', onWindowResize)
            scroller = null
            snapshot = null
          }
        },
        'quote-ask: main conversation scroll anchor',
      )
    }

    if (window.__DSH_SIDE_CHAT_CONTRACT_TEST__ === true) {
      window.__dshSideChatTest = {
        openSideChat: openSideChat,
        archive: function () {
          return {
            reap: reapArchivedSideChats,
            prune: pruneDeadSideChatEntries,
            isSuppressed: function (sessionId) { return archiveSuppressClose[sessionId] === true },
          }
        },
        openSideChatFromGuide: openSideChatFromGuide,
        appendQuoteToSideChat: appendQuoteToSideChat,
        sideQuoteAddedToast: sideQuoteAddedToast,
        removeQuoteFromSideChat: removeQuoteFromSideChat,
        addQuoteToMainConversation: addQuoteToMainConversation,
        removeMainQuoteFromConversation: removeMainQuoteFromConversation,
        normalizeQuote: normalizeQuote,
        scrollbar: function () { return tabScrollbarTestHooks },
        scrollAnchor: function () { return scrollAnchorTestHooks },
        sideChatTitles: function () {
          return {
            display: displayTitleOf,
            session: sessionTitleOf,
            resume: resumeSideChatTitles,
            upgradeLegacy: upgradeLegacySideChatTitles,
            stop: stopSideChatAutoTitle,
          }
        },
      }
    }

    return {
      // Hard client dependencies: the right-sidebar tab, the conversation
      // factory, resource model, and the session controller. The Desktop profile
      // always provides all five; a missing one is a wiring error, not a state
      // the plugin should silently idle in.
      inject: ['slots', 'sessions', 'resources', 'sidebarRight', 'sidebarRightTabs'],
      apply: function apply(ctx) {
        // Remove drafts this plugin left in DSH's per-session localStorage
        // before serving new side chats (one-time migration for earlier builds).
        scrubLegacySideChatLocalState()
        purgeLegacyQuoteAskState()
        purgeSideChatStateOnBoot(ctx)
        installClosedSessionStyle()
        installStyles(ctx)
        installNativeQuoteGuard(ctx)
        installNativeQuoteSetting(ctx)
        installQuoteHistory(ctx)
        installResourceProvider(ctx)
        installTabType(ctx)
        installTabBody(ctx)
        installTabTitle(ctx)
        installGuideEntry(ctx)
        installConversationSlot(ctx)
        installCloseHandler(ctx)
        installQuoteChip(ctx)
        installSelectionMenu(ctx)
        installTopTabScrollbar(ctx)
        installMainScrollAnchor(ctx)
        resumeSideChatTitles(ctx)
        void upgradeLegacySideChatTitles(ctx)
        void retryPendingCleanups(ctx)
        // The workspace client model owns DSH's authoritative archive set;
        // wait for it through Cordis injection so the startup baseline and every
        // later archive change reach the reaper.
        ctx.inject(['workspaces'], function (scope) {
          installArchivedSideChatReaper(scope)
        })
      },
    }
  },
})
