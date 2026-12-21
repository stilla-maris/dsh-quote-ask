/**
 * dsh-quote-ask — Host half.
 *
 * The browser half owns the right-sidebar tab, the selection menu and the
 * conversation surface. This half does the things a browser page cannot:
 *
 *   1. Prepare a side chat before its session exists. `prepare` creates the
 *      side chat's folder `<main cwd>/side_chat/<sideChatId>/` (still cleaned on
 *      close, but no longer a write target since 1.2.9) and writes a marker
 *      under `$DSH_HOME/quote-ask/<id>/marker.json`; the session itself is a
 *      `sessions.fork` of the main conversation, so its `cwd` stays on the main
 *      workspace and the provider prefix cache can be reused.
 *
 *   2. Bind the forked child and tell it its boundaries. After the fork the
 *      Host waits for the child agent, compares its model with the main agent
 *      (a mismatch would break the prefix cache), locks the child to read-only
 *      (`permissionPresets.set(session, 'read-only')` + `approval/policy=never`,
 *      so a `sandbox_permissions` escalation is rejected before any prompt) and
 *      appends hidden context user messages *after* the fork prefix: the
 *      read-only boundary and, when there are any, the quotes with a minimal
 *      locating context (the stored anchor itself stays Host-side). No
 *      `context.md`, no system-prompt injection. Old open side chats are locked
 *      at startup / on `agent/created`; permission-knob events are pulled back
 *      to read-only and `agent/pre-step` rejects a side-chat step whose lock
 *      is not in force. The main conversation is never touched.
 *
 *   3. Delete the durable artifacts of a side chat. DSH 0.2.1-rc.2 has no
 *      session-deletion API (session-persistence and workspace both say so
 *      explicitly), so the only way to honour "files are removed when the side
 *      chat is closed" is to delete the exact, bounded artifacts of the
 *      sessions this plugin created:
 *        - `<main cwd>/side_chat/<sideChatId>/`
 *        - `$DSH_HOME/quote-ask/<sideChatId>/` (marker, journal)
 *        - `$DSH_HOME/sessions/--<projectKey(cwd)>--/<encodeSegment(id)>/`
 *        - `$DSH_HOME/storages/session_projcache/sessions/<id>.json`
 *        - `%TEMP%/dsh-spill-<root>/session-<sha256(id)[0:12]>`
 *
 * Ownership rules (the host runs with the user's own privileges, so every
 * deletion path must prove it is ours):
 *
 *   - all targets live under the four fixed roots above;
 *   - ids and every path segment are validated before use, and containment is
 *     re-checked immediately before each deletion;
 *   - a session's files are deleted only when its ownership is proven:
 *       a) `bind` compared the live session's cwd with the marker, or
 *       b) the session log exists in the bucket derived from that cwd, or
 *       c) the projection-cache record's `identity.cwd` equals the marker cwd;
 *   - the main conversation, the main workspace and the main session files are
 *     never deleted (the main session id is rejected before any delete);
 *   - symbol links / junctions are never followed (final component is unlinked);
 *   - a cleanup obligation is journaled before deletion and only retired after
 *     a boot-time verification pass, so a live session that rewrites its
 *     projection cache after our delete cannot leave a permanent orphan.
 *
 *   4. Archive cascade: when DSH archives a main conversation (single or
 *      archive-all), `workspace/session-archived` deletes every fork side chat
 *      whose marker `mainSessionId` is that archived id; startup reconciles
 *      the whole `workspaceRegistry.archivedSessionIds` set (old/offline
 *      archives). Before the first delete the live side Agent is cancelled
 *      (`cancel({ kind: 'user' })`) and awaited to idle (`whenIdle()`), then the
 *      same cleanup path runs on the existing 5s/20s journal rhythm. Archiving
 *      is irreversible for the side chats: unarchiving the main brings the
 *      main back, never its side chats.
 *
 * Routes (absolute paths; reachable through the Desktop preload bridge and from
 * the same-origin Web page; every route is admitted by the WebServer `auth`
 * policy, which defaults to `required` and needs a live Peer):
 *   POST /dsh-quote-ask/prepare           { sideChatId, mainSessionId, quote?, anchor? }
 *   POST /dsh-quote-ask/bind              { sideChatId, sessionId }      -> { dir }
 *   POST /dsh-quote-ask/append-quote      { sideChatId, quote, anchor? }
 *   POST /dsh-quote-ask/remove-quote      { sideChatId, quote, anchor? }
 *   POST /dsh-quote-ask/attach-main-quote { mainSessionId, quote, anchor? }
 *   POST /dsh-quote-ask/remove-main-quote { mainSessionId, quote, anchor? }
 *   POST /dsh-quote-ask/end-main-quotes   { mainSessionId }
 *   POST /dsh-quote-ask/main-quotes-list  { mainSessionId }   -> { quotes }
 *   POST /dsh-quote-ask/side-title        { sideChatId }      -> { title, questionFound }
 *   POST /dsh-quote-ask/touch             { sideChatId }      -> { ok }
 *   POST /dsh-quote-ask/cleanup           { sideChatId?, sessionId? } -> { removed, failed }
 *   GET  /dsh-quote-ask/ping                                   -> status
 *   POST /dsh-quote-ask/side-status       { sessionIds }        -> { alive }
 *
 * Main-conversation quotes are delivered by the host `agent/pre-step` hook: the
 * pending attachments are appended to the model-visible messages of the first
 * step of the next turn, and only then moved into `active`. No route injects.
 * Pending attachments survive a DSH restart; the startup/shutdown normalisation
 * keeps `pending` and drops the previous turn's `active` state. The injected
 * message is a plugin-sourced `user/message` event, which the client renders as
 * an opaque context row — never as a quote block.
 *
 * @module dsh-quote-ask
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** Package/row name; also the client module id and the right-sidebar tab id. */
export const name = 'dsh-quote-ask'

/** Absolute route prefix (works both over HTTP and through the Electron bridge). */
const ROUTE = '/dsh-quote-ask'
/** DSH home; the same resolution the shipped plugins use. */
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
/** Plugin-private root. Everything the plugin writes lives below it. */
const SIDE_ROOT = join(DSH_HOME, 'quote-ask')
/** Legacy per-side-chat folder (still created and cleaned, no longer a write target), under the forked conversation's cwd. */
const SIDE_WORKSPACE_DIR = 'side_chat'
/** Durable session logs root (`session-persistence-jsonl.root` in the desktop profile). */
const SESSIONS_ROOT = join(DSH_HOME, 'sessions')
/** Projection cache root (`storage-json.root` + `session-projcache`). */
const PROJCACHE_DIR = join(DSH_HOME, 'storages', 'session_projcache', 'sessions')
/** Pending cleanup journal; an entry survives until a boot-time verification pass. */
const JOURNAL_PATH = join(SIDE_ROOT, 'journal.json')
/** Upper bound for one quoted selection. */
const MAX_QUOTE_CHARS = 12000
/** Max characters kept on each side of a selection in the model-visible snippet. */
const QUOTE_CONTEXT_CHARS = 80
/** Upper bound for the number of quotes one side chat keeps. */
const MAX_QUOTES = 50
/** Pending "添加至对话" quote states, one JSON file per main session. Never a quote-ask directory. */
const MAIN_QUOTES_DIR = join(SIDE_ROOT, 'main-quotes')
/** Upper bound for one main-conversation attachment list. */
const MAX_MAIN_QUOTES = 20
/** Ids this plugin mints are uuids; this is the deletion-target whitelist. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
/** Names reserved by the plugin's own root (never a quote-ask directory). */
const RESERVED_SIDE_IDS = new Set(['journal.json', 'main-quotes'])
/** Largest request body accepted by a route. Anchor data can include a full quoted message. */
const MAX_BODY_BYTES = 1024 * 1024
/** A prepared-but-never-bound side chat older than this is a crash leftover. */
const ORPHAN_AGE_MS = 60 * 60 * 1000
/** A quote-ask directory without a marker file older than this is a crash leftover. */
const MARKERLESS_AGE_MS = 24 * 60 * 60 * 1000
/** UUID shape of a quote-ask id (used to gate markerless-directory reaping). */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/* ------------------------------------------------------------------------- *
 * Small filesystem helpers. All of them either prove a path is one of ours or
 * refuse to touch it.
 * ------------------------------------------------------------------------- */

/** @param {unknown} error @returns {string} */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** @param {any} ctx @param {string} text */
function warn(ctx, text) {
  try {
    ctx?.logger?.warn?.(`[dsh-quote-ask] ${text}`)
  } catch {
    /* logging must never break a cleanup */
  }
}

/** Ids accepted from the browser half / marker files. */
function isSafeId(value) {
  return typeof value === 'string'
    && SAFE_ID.test(value)
    && !/[ .]$/.test(value)
    && !RESERVED_SIDE_IDS.has(value)
}

/** Strict containment: `target` must be a descendant of `root`, never `root`. */
function inside(root, target) {
  const r = resolve(root)
  const t = resolve(target)
  if (r === t) return false
  const prefix = r.endsWith(sep) ? r : r + sep
  return process.platform === 'win32'
    ? t.toLowerCase().startsWith(prefix.toLowerCase())
    : t.startsWith(prefix)
}

/** Compare two paths the way the host filesystem compares them. */
function samePath(left, right) {
  try {
    const a = resolve(String(left))
    const b = resolve(String(right))
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  } catch {
    return false
  }
}

/** True for a real directory on disk that is not a symlink/junction. */
function isRealDirectory(path) {
  try {
    const stat = lstatSync(path)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Remove one path that has already been proven to belong to this plugin.
 * @param {string} path absolute path.
 * @returns {true | 'failed'} true when gone (removed or already absent).
 */
function removeOwnedPath(path) {
  let stat
  try {
    stat = lstatSync(path)
  } catch {
    return true
  }
  try {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      unlinkSync(path)
      return true
    }
    rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    return true
  } catch {
    return 'failed'
  }
}

/** Read a JSON object, or null for anything else (absent/corrupt/array). */
function readJsonObject(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Atomic JSON write: temp file in the same directory, then rename. */
function writeJsonObject(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(temporary, JSON.stringify(value), 'utf8')
  renameSync(temporary, path)
}

/** Read the first bytes of a text file without loading the whole file. */
function readFilePrefix(path, byteCount) {
  let descriptor
  try {
    descriptor = openSync(path, 'r')
    const buffer = Buffer.alloc(byteCount)
    const read = readSync(descriptor, buffer, 0, byteCount, 0)
    return buffer.subarray(0, read).toString('utf8')
  } catch {
    return null
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor)
      } catch {
        /* already closed */
      }
    }
  }
}

/* ------------------------------------------------------------------------- *
 * Path encoding, ported from the official session-persistence-jsonl format:
 * projectKey() builds the readable cwd directory, encodeSegment() builds one
 * safe path segment. Safe ASCII is kept, separator runs collapse to one dash,
 * every other UTF-16 code unit is escaped as `~XXXX`.
 * ------------------------------------------------------------------------- */

/** @param {string} ch one UTF-16 code unit. */
function isSlugSafeChar(ch) {
  return /[A-Za-z0-9._-]/.test(ch)
}

/** @param {string} ch one UTF-16 code unit. */
function escapeSlugChar(ch) {
  return `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
}

/** Encode one id as the official single path segment (truncated to 251 chars). */
function encodeSegment(value) {
  const text = String(value)
  let out = ''
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    out += isSlugSafeChar(ch) ? ch : escapeSlugChar(ch)
  }
  if (out.length === 0) out = 'root'
  return out.length > 251 ? out.slice(0, 251) : out
}

/** Turn an absolute cwd into the official readable session bucket name. */
function projectKey(cwd) {
  const text = String(cwd)
  let out = ''
  let separators = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separators) {
        out += '-'
        separators = true
      }
      continue
    }
    separators = false
    out += isSlugSafeChar(ch) ? ch : escapeSlugChar(ch)
  }
  out = out.replace(/^-+/, '')
  if (out.length === 0) out = 'root'
  if (out.length > 251) out = out.slice(0, 251)
  return `--${out}--`
}

/* ------------------------------------------------------------------------- *
 * Side-chat state: one directory per side chat, a marker inside it, and one
 * journal for cleanup obligations that still need the boot-time verification.
 * ------------------------------------------------------------------------- */

function sideDirectory(sideChatId) {
  return join(SIDE_ROOT, String(sideChatId))
}

/** The one workspace path a side chat can ever own. */
function workspaceOf(sideChatId) {
  return join(sideDirectory(sideChatId), 'workspace')
}

function markerPath(sideChatId) {
  return join(sideDirectory(sideChatId), 'marker.json')
}

/** Read one side chat's marker, validating that both ids are well-formed. */
function readMarker(sideChatId) {
  if (!isSafeId(sideChatId)) return null
  return readJsonObject(markerPath(sideChatId))
}

function writeMarker(sideChatId, marker) {
  writeJsonObject(markerPath(sideChatId), marker)
}

function readJournal() {
  const stored = readJsonObject(JOURNAL_PATH)
  const raw = stored === null ? null : stored.pending
  const pending = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return { version: 1, pending }
}

function writeJournal(journal) {
  writeJsonObject(JOURNAL_PATH, journal)
}

/**
 * Record a cleanup obligation BEFORE touching anything, so a crash can retry
 * it. Proof bookkeeping is persisted too: the log/cache that proved ownership
 * may already be deleted when a later boot retries, and the retry must still be
 * allowed to finish (and only then retire the entry).
 *
 * @param {string} sideChatId
 * @param {{ sessionId?: string|null, cwd?: string|null, proofKind?: 'live'|'cache'|'log'|null, provenSessionId?: string|null, candidateSessionId?: string|null, phase?: 'closing'|'verify', markerObserved?: boolean }} [state]
 */
function journalPending(sideChatId, state) {
  if (!isSafeId(sideChatId)) return
  const journal = readJournal()
  const previous = journal.pending[sideChatId] !== null && typeof journal.pending[sideChatId] === 'object'
    ? journal.pending[sideChatId]
    : {}
  const source = state === undefined ? {} : state
  const sessionId = isSafeId(source.sessionId) ? source.sessionId : isSafeId(previous.sessionId) ? previous.sessionId : null
  const cwd = typeof source.cwd === 'string' ? source.cwd : typeof previous.cwd === 'string' ? previous.cwd : null
  const proofKind = source.proofKind === 'live' || source.proofKind === 'cache' || source.proofKind === 'log'
    ? source.proofKind
    : previous.proofKind === 'live' || previous.proofKind === 'cache' || previous.proofKind === 'log'
      ? previous.proofKind
      : null
  const provenSessionId = isSafeId(source.provenSessionId)
    ? source.provenSessionId
    : isSafeId(previous.provenSessionId)
      ? previous.provenSessionId
      : null
  const candidateSessionId = source.candidateSessionId === null
    ? null
    : isSafeId(source.candidateSessionId)
      ? source.candidateSessionId
      : isSafeId(previous.candidateSessionId)
        ? previous.candidateSessionId
        : null
  journal.pending[sideChatId] = {
    sideChatId,
    sessionId,
    cwd,
    phase: source.phase === 'verify' ? 'verify' : 'closing',
    proofKind,
    provenSessionId,
    candidateSessionId,
    markerObserved: source.markerObserved === true || previous.markerObserved === true,
    updatedAt: new Date().toISOString(),
  }
  writeJournal(journal)
}

function clearJournalEntry(sideChatId) {
  const journal = readJournal()
  if (Object.prototype.hasOwnProperty.call(journal.pending, sideChatId)) {
    delete journal.pending[sideChatId]
    writeJournal(journal)
  }
}

/* ------------------------------------------------------------------------- *
 * Ownership proofs.
 * ------------------------------------------------------------------------- */

/** Collect the one session id a side chat can provably own. */
function ownedSessionId(marker) {
  if (marker === null || typeof marker !== 'object') return null
  return isSafeId(marker.sessionId) ? marker.sessionId : null
}

/**
 * The trusted working directory of a side chat. A new fork side chat records the
 * main conversation's cwd in `marker.cwd`, and its side_chat folder must sit under
 * `<cwd>/side_chat/`. Two update-compat shapes are accepted for older markers:
 * a v0.2 fork marker records the main conversation's cwd in `sourceCwd`, and a
 * journal entry written by this plugin's own Host half records a proven absolute
 * cwd. A forged marker cannot point the deletion bucket at an arbitrary directory
 * because only these plugin-written absolute paths are accepted.
 */
function trustedWorkspace(sideChatId, marker) {
  if (marker === null || typeof marker !== 'object') return null
  if (marker.fork === true) {
    if (typeof marker.cwd !== 'string' || !isAbsolute(marker.cwd)) return null
    if (typeof marker.sideDir !== 'string' || !isAbsolute(marker.sideDir)) return null
    const root = join(resolve(marker.cwd), SIDE_WORKSPACE_DIR)
    return inside(root, resolve(marker.sideDir)) ? resolve(marker.cwd) : null
  }
  const expected = workspaceOf(sideChatId)
  if (typeof marker.cwd === 'string' && samePath(marker.cwd, expected)) return expected
  if (typeof marker.sourceCwd === 'string' && isAbsolute(marker.sourceCwd)) return resolve(marker.sourceCwd)
  const persistedProof = marker.proofKind === 'live' || marker.proofKind === 'cache' || marker.proofKind === 'log'
    || marker.proofKind === 'fork' || marker.proofKind === 'cache-fork'
  if (persistedProof && typeof marker.cwd === 'string' && isAbsolute(marker.cwd)) return resolve(marker.cwd)
  return null
}

/**
 * Read `record.identity.cwd` from a session's projection cache. The identity
 * block is at the head of the document, so a bounded prefix read is enough
 * (caches can be large); the fallback parses the whole file only when it is
 * small. `PROJCACHE_DIR` assumes the desktop profile's default storage-json
 * root — a custom root only produces a false negative (journal retained), never
 * a false positive deletion.
 */
function projectionCacheCwd(sessionId) {
  if (!isSafeId(sessionId)) return null
  const cachePath = join(PROJCACHE_DIR, `${sessionId}.json`)
  if (!inside(PROJCACHE_DIR, cachePath)) return null
  let text = readFilePrefix(cachePath, 64 * 1024)
  if (text === null) return null
  let identityIndex = text.indexOf('"identity"')
  if (identityIndex < 0) {
    // The prefix may have ended before the identity block only for unusually
    // large headers; retry with the whole file when it stays bounded.
    try {
      if (statSync(cachePath).size > 512 * 1024) return null
      text = readFileSync(cachePath, 'utf8')
    } catch {
      return null
    }
    identityIndex = text.indexOf('"identity"')
    if (identityIndex < 0) return null
  }
  const identityBlock = text.slice(identityIndex, identityIndex + 8 * 1024)
  const match = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(identityBlock)
  if (match === null) return null
  try {
    const cwd = JSON.parse(match[1])
    return typeof cwd === 'string' ? cwd : null
  } catch {
    return null
  }
}

/** Second ownership proof: the projection cache says this session ran in our workspace. */
function projectionCacheProvesOwnership(sessionId, expectedCwd) {
  if (!expectedCwd) return false
  const cwd = projectionCacheCwd(sessionId)
  return typeof cwd === 'string' && samePath(cwd, expectedCwd)
}

/**
 * Last-resort adoption for a crash between `sessions.create` and `bind`: the
 * side chat's workspace path is unique, so the projection cache that names it
 * identifies the session unambiguously. Only run for side chats that never
 * recorded a session id.
 */
function findSessionIdByCacheCwd(expectedCwd) {
  if (typeof expectedCwd !== 'string' || expectedCwd.length === 0) return null
  let entries
  try {
    entries = readdirSync(PROJCACHE_DIR)
  } catch {
    return null
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue
    const sessionId = name.slice(0, -'.json'.length)
    if (!isSafeId(sessionId)) continue
    if (projectionCacheProvesOwnership(sessionId, expectedCwd)) return sessionId
  }
  return null
}

/**
 * Best-effort proof via the live host Session service: the session's header cwd
 * really is the trusted cwd of this side chat. Never activates anything.
 * @returns {'ok' | 'mismatch' | 'unknown'}
 */
function verifySessionOwnership(scoped, sessionId, expectedCwd) {
  try {
    const sessions = scoped && typeof scoped.get === 'function' ? scoped.get('sessions') : undefined
    if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') return 'unknown'
    const session = sessions.get(sessionId)
    if (session === undefined || session === null) return 'unknown'
    const cwd = session.header !== undefined && session.header !== null ? session.header.cwd : undefined
    if (typeof cwd !== 'string' || cwd.length === 0) return 'unknown'
    return samePath(cwd, expectedCwd) ? 'ok' : 'mismatch'
  } catch {
    return 'unknown'
  }
}

/* ------------------------------------------------------------------------- *
 * The exact artifact set a side chat owns.
 * ------------------------------------------------------------------------- */

/**
 * The event-log directory (bucket + encoded session segment) a side chat owns.
 * A fork side chat keeps the main conversation's cwd, so it shares the main
 * project bucket and is identified by its own child segment; only that exact
 * segment is ever a deletion target.
 */
function ownedLogDirectory(sessionId, cwd) {
  if (!isSafeId(sessionId) || typeof cwd !== 'string' || cwd.length === 0) return null
  if (!isAbsolute(cwd)) return null
  const bucket = join(SESSIONS_ROOT, projectKey(cwd))
  if (!inside(SESSIONS_ROOT, bucket)) return null
  const directory = join(bucket, encodeSegment(sessionId))
  if (!inside(bucket, directory)) return null
  return { bucket, directory }
}

/** Whether the side chat's own session log directory exists right now. */
function hasOwnedSessionLog(sessionId, cwd) {
  const owned = ownedLogDirectory(sessionId, cwd)
  return owned !== null && isRealDirectory(owned.directory)
}

/** Delete the event-log directory of one quote-ask session (only its own bucket). */
function removeSessionLog(sessionId, cwd, removed, failed) {
  const owned = ownedLogDirectory(sessionId, cwd)
  if (owned === null) return
  const names = new Set([encodeSegment(sessionId), sessionId])
  for (const childName of names) {
    const target = join(owned.bucket, childName)
    if (!inside(SESSIONS_ROOT, target)) continue
    const outcome = removeOwnedPath(target)
    if (outcome === 'failed') failed.push(target)
    else if (lstatExists(target) === false) removed.push(target)
  }
  // Leave no empty per-cwd bucket behind when this was its only session.
  try {
    if (isRealDirectory(owned.bucket) && readdirSync(owned.bucket).length === 0) {
      rmdirSync(owned.bucket)
      removed.push(owned.bucket)
    }
  } catch {
    /* a non-empty or busy bucket is not an error */
  }
}

/** Whether a path exists (lstat semantics). */
function lstatExists(path) {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/** Delete the projection-cache file for one quote-ask session. */
function removeProjectionCache(sessionId, removed, failed) {
  if (!isSafeId(sessionId)) return
  const target = join(PROJCACHE_DIR, `${sessionId}.json`)
  if (!inside(PROJCACHE_DIR, target)) return
  const existed = lstatExists(target)
  const outcome = removeOwnedPath(target)
  if (outcome === 'failed') failed.push(target)
  else if (existed) removed.push(target)
}

/** Delete spill directories belonging to one quote-ask session (all spill roots). */
function removeSpillDirectories(sessionId, removed, failed) {
  if (!isSafeId(sessionId)) return
  const hash = createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
  const directoryName = `session-${hash}`
  let entries
  try {
    entries = readdirSync(tmpdir(), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('dsh-spill-')) continue
    const target = join(tmpdir(), entry.name, directoryName)
    if (!inside(tmpdir(), target)) continue
    const existed = lstatExists(target)
    const outcome = removeOwnedPath(target)
    if (outcome === 'failed') failed.push(target)
    else if (existed) removed.push(target)
  }
}

/** Remove the plugin-private directory of a side chat (marker + journal proof). */
function removeSideChatDirectory(sideChatId, removed, failed) {
  if (!isSafeId(sideChatId)) return
  const target = sideDirectory(sideChatId)
  if (!inside(SIDE_ROOT, target)) return
  const outcome = removeOwnedPath(target)
  if (outcome === 'failed') failed.push(target)
  else removed.push(target)
}

/** Delete the side-chat folder under the main workspace, never the workspace itself. */
function removeForkSideWorkspace(marker, removed, failed) {
  if (marker === null || typeof marker !== 'object' || marker.fork !== true) return
  const mainCwd = typeof marker.cwd === 'string' && isAbsolute(marker.cwd) ? resolve(marker.cwd) : null
  const sideDir = typeof marker.sideDir === 'string' && isAbsolute(marker.sideDir)
    ? resolve(marker.sideDir)
    : mainCwd === null || !isSafeId(marker.sideChatId) ? null : sideWorkspaceDirectory(mainCwd, marker.sideChatId)
  if (mainCwd === null || sideDir === null) return
  const root = join(mainCwd, SIDE_WORKSPACE_DIR)
  if (samePath(sideDir, mainCwd) || !inside(root, sideDir)) {
    failed.push(`unsafe-side-workspace:${sideDir}`)
    return
  }
  const outcome = removeOwnedPath(sideDir)
  if (outcome === 'failed') failed.push(sideDir)
  else removed.push(sideDir)
}

/* ------------------------------------------------------------------------- *
 * Model-only quote-ask context.
 *
 * A side chat is a fork of the main conversation, so the model inherits the
 * transcript through the fork prefix (reusing the provider prefix cache). This
 * half only appends the read-only boundary and the quotes with a minimal locating
 * context as hidden context user messages after that prefix — never a
 * system-prompt section, never a separate context file. The stored anchor still
 * records the exact position, but only the excerpt and a short before/after
 * snippet reach the model. The injected rows are model-visible but are hidden in
 * the visible transcript by the browser half.
 * ------------------------------------------------------------------------- */

/** Host service lookup that never throws. */
function serviceOf(scoped, serviceName) {
  try {
    return scoped && typeof scoped.get === 'function' ? scoped.get(serviceName) : undefined
  } catch {
    return undefined
  }
}

/** Bound and clean one browser-supplied quote. */
function normalizeQuoteText(raw) {
  if (typeof raw !== 'string') return ''
  var text = raw.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim()
  if (text.length > MAX_QUOTE_CHARS) text = text.slice(0, MAX_QUOTE_CHARS) + '\n…（引用过长，已截断）'
  return text
}

/** Sanitise the browser-captured exact-location facts of one quote. */
function normalizeQuoteAnchor(raw) {
  if (raw === null || typeof raw !== 'object') return null
  var anchor = {
    nodeKey: typeof raw.nodeKey === 'string' ? raw.nodeKey.slice(0, 300) : null,
    flowKey: typeof raw.flowKey === 'string' ? raw.flowKey.slice(0, 300) : null,
    flowKind: typeof raw.flowKind === 'string' ? raw.flowKind.slice(0, 80) : null,
    turn: Number.isSafeInteger(raw.turn) ? raw.turn : null,
    charStart: Number.isSafeInteger(raw.charStart) && raw.charStart >= 0 ? raw.charStart : null,
    charEnd: Number.isSafeInteger(raw.charEnd) && raw.charEnd >= 0 ? raw.charEnd : null,
    messageLength: Number.isSafeInteger(raw.messageLength) && raw.messageLength >= 0 ? raw.messageLength : null,
    before: typeof raw.before === 'string' ? raw.before.slice(0, 1200) : '',
    after: typeof raw.after === 'string' ? raw.after.slice(0, 1200) : '',
    messageText: typeof raw.messageText === 'string' ? raw.messageText.slice(0, 12000) : '',
  }
  if (anchor.nodeKey === null && anchor.charStart === null && anchor.messageText.length === 0) return null
  return anchor
}

/** One quote as stored in the marker and injected into the fork prefix tail. */
function normalizeQuoteItem(item) {
  if (typeof item === 'string') {
    var textOnly = normalizeQuoteText(item)
    return textOnly.length === 0 ? null : { text: textOnly, anchor: null }
  }
  if (item === null || typeof item !== 'object') return null
  var text = normalizeQuoteText(item.text)
  if (text.length === 0) return null
  return { text, anchor: normalizeQuoteAnchor(item.anchor) }
}

/** Normalise a quote list, dropping duplicates (same text at the same spot). */
function normalizeQuoteList(raw) {
  if (!Array.isArray(raw)) return []
  var out = []
  for (const item of raw) {
    var quote = normalizeQuoteItem(item)
    if (quote === null) continue
    var duplicate = out.some((existing) => {
      if (existing.text !== quote.text) return false
      var left = existing.anchor
      var right = quote.anchor
      if (left === null || right === null) return left === right
      return left.nodeKey === right.nodeKey && left.charStart === right.charStart && left.charEnd === right.charEnd
    })
    if (!duplicate) out.push(quote)
    if (out.length >= MAX_QUOTES) break
  }
  return out
}

/* ------------------------------------------------------------------------- *
 * Side-chat titles.
 *
 * Until the first round ends a side chat keeps the default `侧聊·<main title>`.
 * After the first real question and its answer the Host asks the side chat's
 * own model route for a short title in DSH's main session-title style (no
 * `侧聊·` prefix here). `buildSideChatTitle` is only the deterministic fallback
 * when that call fails or yields no text.
 * ------------------------------------------------------------------------- */

/** DSH's main-title policy, mirrored for a side chat's first round. */
const SIDE_TITLE_SYSTEM = [
  'Create a concise title for a side conversation in an AI coding assistant from the quoted excerpt, the human question, and the assistant answer for one round.',
  'Return only the title on one line, **in plain text of natural language**, with no quotes, prefix, explanation, Markdown, XML, or terminal control codes. No code is allowed.',
  'Use the language of the messages.',
  'Aim for about 5 words in non-CJK languages or 10 CJK characters.',
  'If the messages give little to name, still return a short best-effort title, such as Greeting, instead of explaining.',
].join('\n')
const SIDE_TITLE_MAX_INPUT_BYTES = 4096
const SIDE_TITLE_MAX_OUTPUT_TOKENS = 4096
const SIDE_TITLE_TIMEOUT_MS = 60000
const SIDE_TITLE_MAX_BYTES = 80
const SIDE_TITLE_OSC = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu
const SIDE_TITLE_CSI = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu
const SIDE_TITLE_ESC = /\u001B[@-_]/gu
const SIDE_TITLE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu

/** One terminal-safe line; the same cleanup as DSH's normalizeSessionTitle. */
function cleanSideTitle(input) {
  return String(input ?? '')
    .replace(SIDE_TITLE_OSC, '').replace(SIDE_TITLE_CSI, '').replace(SIDE_TITLE_ESC, '')
    .replace(SIDE_TITLE_CONTROL, '').replace(/\s+/gu, ' ').trim()
}

/** DSH titleFromOutput: first non-empty line, whole-line asterisk emphasis stripped. */
function sideTitleFromOutput(text) {
  const line = String(text ?? '').split(/\r?\n/u).map(item => item.trim()).find(item => item.length > 0) ?? ''
  const match = /^(\*{1,3})(\S(?:.*\S)?)\1$/u.exec(line)
  return match === null || match[2].includes(match[1]) ? line : match[2]
}

/** Normalise a model title: one line, no controls, at most 80 UTF-8 bytes. */
function normalizeSideTitle(raw) {
  const text = cleanSideTitle(raw)
  if (Buffer.byteLength(text, 'utf8') <= SIDE_TITLE_MAX_BYTES) return text
  let used = 0
  let out = ''
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (used + size > SIDE_TITLE_MAX_BYTES) break
    out += character
    used += size
  }
  return out.trimEnd()
}

/** UTF-8-safe clip used to keep the title input inside DSH's 4096-byte cap. */
function clipTitleInput(raw, maxBytes) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let used = 0
  let out = ''
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (used + size > maxBytes - 3) break
    out += character
    used += size
  }
  return out + '…'
}

/** JSON-framed title input: this round's quotes, question and assistant text only. */
function sideChatTitleInput(quotes, question, answer) {
  const head = 'Generate the side-chat title from this JSON object (quoted excerpt, human question, assistant answer):\n'
  const budget = SIDE_TITLE_MAX_INPUT_BYTES - Buffer.byteLength(head, 'utf8') - 128
  const quoteText = clipTitleInput(quotes, Math.min(900, Math.floor(budget * 0.25)))
  const questionText = clipTitleInput(question, Math.min(1000, Math.floor(budget * 0.3)))
  const answerBudget = Math.max(0, budget - Buffer.byteLength(quoteText, 'utf8') - Buffer.byteLength(questionText, 'utf8') - 64)
  let text = head + JSON.stringify({ quote: quoteText, question: questionText, answer: clipTitleInput(answer, answerBudget) })
  if (Buffer.byteLength(text, 'utf8') > SIDE_TITLE_MAX_INPUT_BYTES) text = clipTitleInput(text, SIDE_TITLE_MAX_INPUT_BYTES)
  return text
}

/** Polite lead-ins a question often starts with; not part of its topic. */
const QUESTION_LEAD_IN = /^(?:请你|请帮我|帮我|请|能不能|可不可以|可以|麻烦|请问|我想问一下|我想问|我想知道|解释一下|说明一下|讲讲|说说|告诉我)[\s,，。.:：]*/

/**
 * Cut one quote/question down to a short, natural title fragment.
 * @param {unknown} raw source text.
 * @param {number} limit target character budget.
 * @returns {string} fragment without surrounding punctuation.
 */
function titleFragmentOf(raw, limit) {
  let text = typeof raw === 'string' ? raw : ''
  // Code fences and inline code read poorly in a tab; keep their text only.
  text = text.replace(/```[\s\S]*?```/g, ' ')
  text = text.replace(/`([^`]*)`/g, '$1')
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/[#>*_]+/g, ' ')
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length === 0) return ''
  // Prefer the first sentence so the fragment reads like a topic.
  const sentence = text.split(/[。！？!?；;\n]/)[0].trim()
  if (sentence.length > 0) text = sentence
  if (text.length > limit) {
    const head = text.slice(0, limit + 1)
    const cut = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf(','), head.lastIndexOf(' '))
    text = (cut >= Math.floor(limit * 0.6) ? head.slice(0, cut) : text.slice(0, limit)).trim()
  }
  return text.replace(/^[\s,，、;；:：]+|[\s,，、;；:：]+$/g, '')
}

/** Words that are code-token shaped but say nothing about the topic. */
const TITLE_NOISE_WORDS = new Set([
  'the', 'and', 'for', 'this', 'that', 'with', 'from', 'into', 'return', 'void', 'int', 'char', 'bool',
  'auto', 'const', 'static', 'public', 'private', 'class', 'struct', 'true', 'false', 'null', 'nullptr',
  'main', 'std', 'cout', 'cin', 'endl', 'using', 'namespace', 'include', 'while',
  'break', 'continue', 'else', 'case', 'switch', 'double', 'float', 'long', 'short', 'unsigned', 'sizeof',
  'constexpr', 'template', 'typename', 'define', 'printf', 'scanf', 'gets', 'puts',
])

/** Question-intent suffixes used after the code keyword (most specific first). */
const TITLE_INTENT_RULES = [
  [/举例|例子|示例|示范|举个|案例|演示/u, '举例'],
  [/报错|错误|错在|不对|失败|异常|崩溃|越界/u, '报错'],
  [/优化|性能|更快|效率|复杂度/u, '优化'],
  [/原理|机制|源码|底层|实现/u, '原理'],
  [/区别|不同|差别|差异/u, '区别'],
  [/对比|比较|哪个更好|哪个好/u, '对比'],
  [/怎么用|如何用|怎样用|用法|使用|调用/u, '用法'],
  [/为什么|为啥|原因|怎么会|为啥会/u, '原因'],
  [/详细|深入|展开|再讲|多说|细说/u, '详解'],
  [/是什么|什么意思|含义|干啥|干嘛|作用/u, '说明'],
]

/**
 * The most topic-like identifier in a text: a code-shaped word that is not a
 * language keyword. `getline(cin, s)` yields `getline`.
 * @param {unknown} raw source text.
 * @returns {string} identifier, or ''.
 */
function codeKeywordOf(raw) {
  const text = typeof raw === 'string' ? raw : ''
  if (text.length === 0) return ''
  const pattern = /[A-Za-z_][A-Za-z0-9_]{2,}/g
  let match
  while ((match = pattern.exec(text)) !== null) {
    const word = match[0]
    if (TITLE_NOISE_WORDS.has(word.toLowerCase())) continue
    return word
  }
  return ''
}

/** One short intent word for the question, or '' when it is not a common shape. */
function titleIntentOf(question) {
  const text = typeof question === 'string' ? question : ''
  for (const rule of TITLE_INTENT_RULES) {
    if (rule[0].test(text)) return rule[1]
  }
  return ''
}

/**
 * Build the post-question side-chat title as `<keyword>相关<intent>` — e.g.
 * `getline相关举例` for a quoted `getline(cin, s)` question plus "举个例子".
 * @param {unknown} quotes stored quote list.
 * @param {string} question first user question.
 * @returns {string} title, or '' when there is nothing to name yet.
 */
function buildSideChatTitle(quotes, question) {
  const items = normalizeQuoteList(quotes)
  let quoteText = ''
  for (const item of items) {
    const text = typeof item.text === 'string' ? item.text : ''
    if (text.trim().length > 0) {
      quoteText = text
      break
    }
  }
  const plainQuestion = typeof question === 'string' ? question.replace(QUESTION_LEAD_IN, '').trim() : ''
  let keyword = codeKeywordOf(quoteText) || codeKeywordOf(plainQuestion)
  if (keyword.length === 0) {
    // No code keyword: fall back to the quoted topic itself, then the question.
    keyword = titleFragmentOf(quoteText, 12) || titleFragmentOf(plainQuestion, 12)
  }
  if (keyword.length === 0) return ''
  keyword = keyword.replace(/[\s,，、.。:：;；'"'"]+$/u, '').trim()
  if (keyword.length === 0) return ''
  const intent = titleIntentOf(plainQuestion) || titleFragmentOf(plainQuestion, 10)
  let title = intent.length > 0 ? `${keyword}相关${intent}` : `${keyword}相关`
  if (title.length > 24) title = title.slice(0, 24).trim()
  return title
}

/** Plain text of one message content payload. */
function contentTextOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (part === null || part === undefined) continue
    if (typeof part === 'string') {
      parts.push(part)
      continue
    }
    // Reasoning/tool blocks are never part of a title's source text or a question.
    if (part.type !== undefined && part.type !== 'text') continue
    if (typeof part.text === 'string') {
      parts.push(part.text)
      continue
    }
    if (typeof part.content === 'string') parts.push(part.content)
  }
  return parts.join('\n')
}

/**
 * First side-chat round from its own events: the first real human question and
 * the assistant text up to that turn's `turn/end`. Inherited main-conversation
 * events and injected context never count; a later human message (a steering
 * prompt inside the turn, or the next round) never replaces the question.
 * `complete` means the turn ended.
 */
function sideChatRoundOfEvents(events, inheritedEventCount) {
  if (!Array.isArray(events)) return { question: '', answer: '', complete: false }
  const inherited = Number.isFinite(inheritedEventCount) ? inheritedEventCount : 0
  let question = ''
  let complete = false
  const answer = []
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    if (inherited > 0 && typeof event.seq === 'number' && event.seq < inherited) continue
    if (event.type === 'user/message') {
      const data = event.data
      if (data === null || typeof data !== 'object') continue
      const source = data.source
      if (source !== null && typeof source === 'object') {
        const kind = source.kind
        // Injected context messages are ours, not the user's question.
        if (kind !== undefined && kind !== 'user') continue
      }
      const text = contentTextOf(data.content).replace(/\s+/g, ' ').trim()
      if (text.length === 0 || question.length > 0) continue
      question = text
      continue
    }
    if (question.length === 0) continue
    if (event.type === 'turn/end') {
      complete = true
      break
    }
    if (event.type === 'assistant/message') {
      const message = event.data !== null && typeof event.data === 'object' ? event.data.message : null
      const text = message !== null && typeof message === 'object' ? contentTextOf(message.content).replace(/\s+/g, ' ').trim() : ''
      if (text.length > 0) answer.push(text)
    }
  }
  return { question, answer: answer.join('\n\n'), complete }
}

/** First real human question in a side chat's own event log, or ''. */
function firstQuestionOfEvents(events, inheritedEventCount) {
  return sideChatRoundOfEvents(events, inheritedEventCount).question
}

/** Read a side chat's first round from its live/logged session events. */
async function readSideChatRound(scoped, sessionId) {
  const empty = { question: '', answer: '', complete: false, session: null }
  if (!isSafeId(sessionId)) return empty
  const sessions = serviceOf(scoped, 'sessions')
  let live = null
  try {
    live = sessions !== null && sessions !== undefined && typeof sessions.get === 'function' ? sessions.get(sessionId) : null
  } catch {
    live = null
  }
  try {
    if (live !== null && typeof live.snapshotEvents === 'function') {
      const round = sideChatRoundOfEvents(live.snapshotEvents(), live.inheritedEventCount)
      if (round.question.length > 0) return { ...round, session: live }
    }
  } catch {
    /* fall through to the read-only query */
  }
  const query = serviceOf(scoped, 'sessionQuery')
  if (query === null || query === undefined || typeof query.observeSession !== 'function') return empty
  let observed = null
  try {
    observed = await query.observeSession(sessionId)
    if (observed === null || observed === undefined) return empty
    const header = observed.header !== null && typeof observed.header === 'object' ? observed.header : null
    const inherited = observed.inheritedEventCount !== undefined
      ? observed.inheritedEventCount
      : (header !== null && header.inheritedEventCount !== undefined ? header.inheritedEventCount : 0)
    return { ...sideChatRoundOfEvents(observed.events, inherited), session: live }
  } catch {
    return empty
  } finally {
    try {
      if (observed !== null && typeof observed === 'object') {
        if (typeof observed[Symbol.dispose] === 'function') observed[Symbol.dispose]()
        else if (typeof observed.dispose === 'function') observed.dispose()
      }
    } catch {
      /* observation disposal is best effort */
    }
  }
}

/**
 * One side-title model call on the side chat's own logged route, following
 * DSH's session-title provider: prepareCall + lowest reasoning effort + stream;
 * only a `stop` finish with text is a title. Returns '' on any failure.
 */
async function generateSideChatTitle(scoped, sessionId, session, quotes, round) {
  try {
    const llm = serviceOf(scoped, 'llm')
    if (llm === null || llm === undefined || typeof llm.prepareCall !== 'function') return ''
    let header = null
    try {
      header = session !== null && session !== undefined && typeof session.requestHeader === 'function' ? session.requestHeader() : null
    } catch {
      header = null
    }
    const route = header !== null && typeof header === 'object' ? header.config : null
    if (route === null || route === undefined || typeof route.provider !== 'string' || route.provider.length === 0 || typeof route.model !== 'string' || route.model.length === 0) return ''
    const controller = new AbortController()
    const timer = setTimeout(() => {
      try { controller.abort() } catch { /* already aborted */ }
    }, SIDE_TITLE_TIMEOUT_MS)
    if (typeof timer.unref === 'function') timer.unref()
    try {
      const signal = controller.signal
      const call = await llm.prepareCall(
        { provider: route.provider, model: route.model, maxTokens: SIDE_TITLE_MAX_OUTPUT_TOKENS },
        signal,
        (controls, model) => {
          const effort = model !== null && model !== undefined ? model.reasoning?.efforts?.[0]?.id : undefined
          return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
        },
      )
      const options = {
        ...call.config,
        messages: [{ role: 'user', content: [{ type: 'text', text: sideChatTitleInput(normalizeQuoteList(quotes).map((item) => item.text).join('\n\n'), round.question, round.answer) }] }],
        system: SIDE_TITLE_SYSTEM,
        sessionId,
        purpose: 'session-title',
        signal,
      }
      const parts = new Map()
      const closed = new Set()
      let finish = null
      let sawToolCall = false
      for await (const chunk of call.stream(options)) {
        if (signal.aborted) return ''
        if (chunk.type === 'text-delta') {
          if (!closed.has(chunk.index)) parts.set(chunk.index, (parts.get(chunk.index) ?? '') + chunk.text)
        } else if (chunk.type === 'block-end') {
          if (chunk.block.type === 'tool-call') sawToolCall = true
          if (!closed.has(chunk.index) && chunk.block.type === 'text') parts.set(chunk.index, chunk.block.text)
          closed.add(chunk.index)
        } else if (chunk.type === 'finish') {
          finish = chunk.reason
        }
      }
      if (signal.aborted || sawToolCall || finish === null || finish.kind !== 'stop') return ''
      const text = [...parts.keys()].sort((a, b) => a - b).map((index) => parts.get(index)).join('')
      return normalizeSideTitle(sideTitleFromOutput(text))
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------------- *
 * Public state operations.
 * ------------------------------------------------------------------------- */

async function readMainSessionCwd(scoped, mainSessionId) {
  if (!isSafeId(mainSessionId)) return null
  const sessions = serviceOf(scoped, 'sessions')
  if (sessions !== undefined && sessions !== null && typeof sessions.get === 'function') {
    try {
      const live = sessions.get(mainSessionId)
      const cwd = live !== null && live !== undefined && live.header !== null && typeof live.header === 'object'
        ? live.header.cwd
        : null
      if (typeof cwd === 'string' && isAbsolute(cwd)) return resolve(cwd)
    } catch {
      /* fall through to the read-only query */
    }
  }
  const query = serviceOf(scoped, 'sessionQuery')
  if (query === undefined || query === null || typeof query.observeSession !== 'function') return null
  let observed = null
  try {
    observed = await query.observeSession(mainSessionId)
    const cwd = observed !== null && observed !== undefined && observed.header !== null && typeof observed.header === 'object'
      ? observed.header.cwd
      : null
    return typeof cwd === 'string' && isAbsolute(cwd) ? resolve(cwd) : null
  } catch {
    return null
  } finally {
    try {
      if (observed !== null && typeof observed === 'object') {
        if (typeof observed[Symbol.dispose] === 'function') observed[Symbol.dispose]()
        else if (typeof observed.dispose === 'function') observed.dispose()
      }
    } catch {
      /* observation disposal is best effort */
    }
  }
}

/** The side-chat folder under the forked conversation's cwd. */
function sideWorkspaceDirectory(mainCwd, sideChatId) {
  if (!isSafeId(sideChatId) || typeof mainCwd !== 'string' || !isAbsolute(mainCwd)) return null
  const target = join(resolve(mainCwd), SIDE_WORKSPACE_DIR, sideChatId)
  return inside(resolve(mainCwd), target) ? target : null
}

/** One side of the minimal locating context: the part nearest the selection, clipped. */
function quoteContextSnippet(raw, side) {
  if (typeof raw !== 'string' || raw.length === 0) return ''
  const chars = Array.from(raw)
  if (chars.length <= QUOTE_CONTEXT_CHARS) return raw
  return side === 'before'
    ? '…' + chars.slice(-QUOTE_CONTEXT_CHARS).join('')
    : chars.slice(0, QUOTE_CONTEXT_CHARS).join('') + '…'
}

/** 1.2.12 wording shared by the main and side-chat round-priority instruction. */
const ROUND_QUOTE_PRIORITY = '[dsh-quote-ask] 本轮新增引用是本轮回答的主要依据；此前所有引用块、对话与回答都只是普通上下文（冲突时以本轮引用为准）。'

/** The turn that owns a round-priority instruction; keeps old '本轮' notes from outliving their turn. */
function roundQuoteScope(turn) {
  return Number.isSafeInteger(turn) ? `第 ${turn} 轮` : '紧邻的这一次提问'
}

/**
 * Compact quote payload appended as a context user message after the fork prefix.
 * The stored anchor is deliberately not echoed: the model sees the quoted text,
 * an optional source line (flow kind / turn) and at most 80 characters of before/
 * after text nearest the selection. Offsets, message identifiers and the full
 * message text stay Host-side. With `round` (1.2.12) the same payload is framed
 * as this round's new quotes, the primary basis for the answer, valid only for
 * that round; without it the message is plain context (side-chat append).
 */
function buildQuoteInjectionText(quotes, round) {
  const items = normalizeQuoteList(quotes)
  if (items.length === 0) return ''
  const scoped = round !== null && typeof round === 'object'
  const lines = scoped
    ? [ROUND_QUOTE_PRIORITY, `本轮新增引用共 ${items.length} 条，原文与少量定位片段如下：`]
    : ['[dsh-quote-ask] 以下是用户引用的原文片段，每段附来源与紧邻选区的短前后文（仅用于定位，不是整条消息）。']
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const anchor = item.anchor
    lines.push('', `## 引用 ${index + 1}`, '', item.text)
    if (anchor === null) {
      lines.push('', '（客户端没有捕获定位信息，请以引用文字为准。）')
      continue
    }
    const source = []
    if (anchor.flowKind !== null) source.push(anchor.flowKind)
    if (anchor.turn !== null) source.push(`第 ${anchor.turn} 轮`)
    if (source.length > 0) lines.push('', `来源: ${source.join(' · ')}`)
    const before = quoteContextSnippet(anchor.before, 'before')
    const after = quoteContextSnippet(anchor.after, 'after')
    if (before.length > 0 || after.length > 0) {
      lines.push('', '紧邻选区的节选前后文:', '```text', `${before}【引用片段】${after}`, '```')
    }
  }
  lines.push('', '以上仅为引用原文与少量定位片段；不要反问用户“具体在哪”。')
  if (scoped) {
    lines.push(`以上「本轮新增」只对${roundQuoteScope(round.turn)}有效；之后的轮次里若没有新的本轮引用，这些引用与其它历史内容一样只是普通上下文。`)
  }
  return lines.join('\n')
}

/** Whether this message is a direct human prompt from the composer. */
function isHumanPromptMessage(message) {
  if (message === null || typeof message !== 'object') return false
  const source = message.source
  return source !== null && typeof source === 'object' && source.kind === 'user'
}

/** One plugin-sourced model-visible context user message. */
function buildQuoteContextMessage(text) {
  if (text.length === 0) return null
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'dsh-quote-ask' },
  }
}

/** The model-visible user message that carries main-conversation quotes (all pending = this round's new). */
function buildMainQuoteContextMessage(quotes, turn) {
  return buildQuoteContextMessage(buildQuoteInjectionText(quotes, { turn }))
}

/** A side-chat question's round instruction: the fresh quotes, or an explicit no-new-quote note (1.2.12). */
function buildSideRoundContextMessage(quotes, turn) {
  const items = normalizeQuoteList(quotes)
  if (items.length > 0) return buildQuoteInjectionText(items, { turn })
  return [
    '[dsh-quote-ask] 本轮没有新增引用：此前所有引用块、对话与回答都只是普通上下文，不要把旧引用当作本轮回答的主要依据（若旧引用与当前问题相关，可作参考）。',
    `这条说明只对${roundQuoteScope(turn)}有效。`,
  ].join('\n')
}

/** Wait briefly for the forked child's Agent to become available. */
async function waitForSideAgent(scoped, sessionId, timeoutMs) {
  const agents = serviceOf(scoped, 'agents')
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return null
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let agent = null
    try {
      agent = agents.get(sessionId)
    } catch {
      agent = null
    }
    if (agent !== null && agent !== undefined) return agent
    if (Date.now() >= deadline) return null
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}

/* ------------------------------------------------------------------------- *
 * Side-chat read-only lock (1.2.9).
 *
 * A side chat exists to ask about the main conversation, not to change files.
 * The Host pins every side-chat session to sandbox read-only AND approval
 * policy never: DSH's escalation path (a write call carrying
 * `sandbox_permissions` + `justification`) resolves `'rejected'` inside
 * ApprovalService.request before any answerer or approval UI is consulted, so
 * the model cannot widen the sandbox. The three permission-knob events are
 * watched: if anything switches a side-chat session away (for example the
 * `/permission` command), the lock is re-applied in a microtask. The main
 * conversation never matches a side-chat marker and is never touched.
 * ------------------------------------------------------------------------- */

/** Permission-knob session events whose last value must stay read-only for a side chat. */
const SIDE_CHAT_PERMISSION_EVENTS = new Set(['permission/preset', 'sandbox/mode', 'approval/policy'])
/** Sessions whose read-only lock is being applied; their own events must not schedule another pass. */
const readOnlyLockInFlight = new Set()
/** Side-chat sessions with a deferred permission correction already queued. */
const readOnlyLockQueued = new Set()

/** The side chat that owns fork session `sessionId`, or null (the main session never matches). */
function sideChatMarkerForSession(sessionId) {
  if (!isSafeId(sessionId)) return null
  let entries
  try {
    entries = readdirSync(SIDE_ROOT, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeId(entry.name)) continue
    const marker = readMarker(entry.name)
    if (marker === null || marker.fork !== true) continue
    if (marker.sessionId !== sessionId || marker.mainSessionId === sessionId) continue
    if (marker.status !== 'open' && marker.status !== 'prepared') continue
    return marker
  }
  return null
}

/**
 * Lock one live side-chat session to read-only through DSH's own permission
 * services. `permissionPresets.set()` records permission/preset=read-only and
 * sandbox/mode=read-only; `approval/policy` is then pinned to never (which is
 * what makes a `sandbox_permissions` escalation fail deterministically). The
 * official setter is skipped when the sandbox override is already read-only,
 * so calling this repeatedly never appends a duplicate approval=ask switch.
 */
function lockSideChatSessionObject(scoped, session) {
  if (session === null || typeof session !== 'object' || typeof session.append !== 'function') return false
  const presets = serviceOf(scoped, 'permissionPresets')
  const sandboxPolicy = serviceOf(scoped, 'sandboxPolicy')
  const approval = serviceOf(scoped, 'approval')
  if (presets === null || presets === undefined || typeof presets.set !== 'function') return false
  if (sandboxPolicy === null || sandboxPolicy === undefined || typeof sandboxPolicy.overrideOf !== 'function') return false
  if (approval === null || approval === undefined || typeof approval.overrideOf !== 'function') return false
  try {
    if (sandboxPolicy.overrideOf(session) !== 'read-only') presets.set(session, 'read-only')
    if (sandboxPolicy.overrideOf(session) !== 'read-only') return false
    if (approval.overrideOf(session) !== 'never') session.append('approval/policy', { policy: 'never' })
    return approval.overrideOf(session) === 'never'
  } catch {
    return false
  }
}

/** Resolve a live side-chat session by id (or use the known object) and lock it. */
function lockSideChatSession(scoped, sessionId, knownSession) {
  if (!isSafeId(sessionId)) return false
  let session = knownSession
  if (session === null || session === undefined || typeof session.append !== 'function') {
    const sessions = serviceOf(scoped, 'sessions')
    if (sessions === null || sessions === undefined || typeof sessions.get !== 'function') return false
    try {
      session = sessions.get(sessionId)
    } catch {
      session = null
    }
  }
  if (session === null || session === undefined) return false
  return lockSideChatSessionObject(scoped, session)
}

/** Re-lock every open fork side chat that already has a live session (startup / delayed sweep). */
function lockOpenSideChats(scoped) {
  let entries
  try {
    entries = readdirSync(SIDE_ROOT, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeId(entry.name)) continue
    const marker = readMarker(entry.name)
    if (marker === null || marker.fork !== true || marker.status !== 'open') continue
    const sessionId = ownedSessionId(marker)
    if (sessionId === null || marker.mainSessionId === sessionId) continue
    try {
      lockSideChatSession(scoped, sessionId)
    } catch (error) {
      warn(scoped, `cannot lock side chat ${entry.name} to read-only: ${messageOf(error)}`)
    }
  }
}

/**
 * A permission-knob event fired for a side-chat session: schedule one
 * corrective pass. DSH rejects an append re-entered while a session event is
 * being published, so the pass runs in a microtask; the in-flight guard keeps
 * the correction's own events from scheduling another pass, and a queued flag
 * collapses the three knob events of one `/permission` switch into one pass.
 * The main conversation is never matched by a marker and keeps its own mode.
 */
function handleSideChatPermissionEvent(scoped, session, event) {
  try {
    if (event === null || typeof event !== 'object' || !SIDE_CHAT_PERMISSION_EVENTS.has(event.type)) return
    if (session === null || typeof session !== 'object' || !isSafeId(session.id)) return
    const sessionId = session.id
    if (readOnlyLockInFlight.has(sessionId) || readOnlyLockQueued.has(sessionId)) return
    if (sideChatMarkerForSession(sessionId) === null) return
    readOnlyLockQueued.add(sessionId)
    queueMicrotask(() => {
      readOnlyLockQueued.delete(sessionId)
      if (readOnlyLockInFlight.has(sessionId)) return
      if (sideChatMarkerForSession(sessionId) === null) return
      readOnlyLockInFlight.add(sessionId)
      try {
        if (!lockSideChatSessionObject(scoped, session)) {
          warn(scoped, `side chat ${sessionId} permission could not be restored to read-only`)
        }
      } catch (error) {
        warn(scoped, `side chat ${sessionId} read-only lock failed: ${messageOf(error)}`)
      } finally {
        readOnlyLockInFlight.delete(sessionId)
      }
    })
  } catch {
    /* never break a session event */
  }
}

/** Lock a restored side chat when its agent materialises (lazy resume); ignore other agents. */
function handleSideChatAgentCreated(scoped, payload) {
  try {
    const agent = payload !== null && typeof payload === 'object' ? payload.agent : null
    const session = agent !== null && typeof agent === 'object' ? agent.session : null
    const sessionId = session !== null && typeof session === 'object' && isSafeId(session.id) ? session.id : null
    if (sessionId === null || sideChatMarkerForSession(sessionId) === null) return
    readOnlyLockInFlight.add(sessionId)
    try {
      if (!lockSideChatSessionObject(scoped, session)) {
        warn(scoped, `restored side chat ${sessionId} could not be locked to read-only`)
      }
    } finally {
      readOnlyLockInFlight.delete(sessionId)
    }
  } catch (error) {
    warn(scoped, `restored side chat lock failed: ${messageOf(error)}`)
  }
}

/**
 * Fail-closed gate before every model step: a side-chat step runs only while
 * its session is actually read-only with approval never. If the lock cannot be
 * applied or verified the step is rejected rather than run with wider rights.
 */
function enforceSideChatPreStep(scoped, payload, decision) {
  if (decision === null || typeof decision !== 'object' || decision.kind === 'reject') return decision
  let session = null
  try {
    const agent = payload !== null && typeof payload === 'object' ? payload.agent : null
    session = agent !== null && typeof agent === 'object' ? agent.session : null
  } catch {
    return decision
  }
  if (session === null || typeof session !== 'object' || !isSafeId(session.id)) return decision
  let isSideChat = false
  try {
    isSideChat = sideChatMarkerForSession(session.id) !== null
  } catch {
    isSideChat = false
  }
  if (!isSideChat) return decision
  // A matched side chat fails closed: a failed lock, or the gate itself
  // throwing, rejects this step rather than returning it to run wider.
  try {
    let locked = false
    if (!readOnlyLockInFlight.has(session.id)) {
      readOnlyLockInFlight.add(session.id)
      try {
        locked = lockSideChatSessionObject(scoped, session)
      } finally {
        readOnlyLockInFlight.delete(session.id)
      }
    }
    if (locked) return decision
    warn(scoped, `side chat ${session.id} step rejected: the read-only lock is not in effect`)
    return { kind: 'reject' }
  } catch (error) {
    warn(scoped, `side chat ${session.id} step rejected: the read-only gate failed: ${messageOf(error)}`)
    return { kind: 'reject' }
  }
}

/** Inject the side-chat read-only boundary as a context user message after the fork prefix. */
function injectWorkspaceContext(scoped, sessionId) {
  if (!isSafeId(sessionId)) return false
  const agents = serviceOf(scoped, 'agents')
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return false
  let agent = null
  try {
    agent = agents.get(sessionId)
  } catch {
    agent = null
  }
  if (agent === null || agent === undefined || typeof agent.inject !== 'function') return false
  try {
    agent.inject({
      id: randomUUID(),
      role: 'user',
      content: [{
        type: 'text',
        text: [
          '[dsh-quote-ask] 本侧聊是「仅可查看」（read-only）权限：可以查看、读取文件，不能新建、修改、删除或移动文件。',
          '不要尝试写文件，也不要申请 sandbox 升级（sandbox_permissions）；这类请求会被拒绝。',
          '请直接用文字回答；这个侧聊不会产生文件输出。',
        ].join('\n'),
      }],
      source: { kind: 'dsh-quote-ask' },
    })
    return true
  } catch {
    return false
  }
}

/** Inject the quote as a context user message after the fork prefix. */
function injectQuoteContext(scoped, sessionId, quotes) {
  const text = buildQuoteInjectionText(quotes)
  if (text.length === 0) return false
  const agents = serviceOf(scoped, 'agents')
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return false
  let agent = null
  try {
    agent = agents.get(sessionId)
  } catch {
    agent = null
  }
  if (agent === null || agent === undefined || typeof agent.inject !== 'function') return false
  try {
    agent.inject({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'dsh-quote-ask' },
    })
    return true
  } catch {
    return false
  }
}

/**
 * Create the per-side-chat folder and marker for one fork.
 * No context file: the fork prefix is the model context.
 */
function prepareSideChat(sideChatId, mainSessionId, mainCwd, quotes) {
  if (!isSafeId(sideChatId)) throw new Error('invalid sideChatId')
  if (mainSessionId !== null && mainSessionId !== undefined && !isSafeId(mainSessionId)) {
    throw new Error('invalid mainSessionId')
  }
  if (typeof mainCwd !== 'string' || !isAbsolute(mainCwd)) throw new Error('invalid main cwd')
  if (readMarker(sideChatId) !== null) throw new Error('side chat already exists')
  const effectiveQuotes = normalizeQuoteList(quotes)
  const workspace = sideWorkspaceDirectory(mainCwd, sideChatId)
  if (workspace === null) throw new Error('invalid side chat workspace')
  mkdirSync(workspace, { recursive: true })
  const marker = {
    version: 5,
    fork: true,
    sideChatId,
    mainSessionId: isSafeId(mainSessionId) ? mainSessionId : null,
    sessionId: null,
    cwd: resolve(mainCwd),
    sourceCwd: resolve(mainCwd),
    sideDir: workspace,
    quotes: effectiveQuotes,
    // 1.2.12 — quote ids already used by an earlier question; [] = first round.
    roundConsumed: [],
    retiredQuotes: [],
    status: 'prepared',
    ownershipVerified: false,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  writeMarker(sideChatId, marker)
  return marker
}

/**
 * Bind the created session to its side chat and mark it open. Before recording
 * the identity, check (when the live session service can answer) that the
 * session's cwd really is this side chat's own workspace; a projection-cache
 * cwd match is accepted as the fallback proof.
 */
/** Best-effort model identity for a fork route comparison. */
function agentModelKey(agent) {
  try {
    const model = agent !== null && agent !== undefined ? agent.model : null
    if (model !== null && model !== undefined) {
      if (typeof model.id === 'string') return model.id
      if (typeof model.name === 'string') return model.name
    }
    const options = agent !== null && agent !== undefined ? agent.options : null
    if (options !== null && options !== undefined && typeof options.model === 'string') return options.model
  } catch {
    /* unknown shape */
  }
  return null
}

async function bindSideChat(sideChatId, sessionId, scoped) {
  if (!isSafeId(sideChatId)) throw new Error('invalid sideChatId')
  if (!isSafeId(sessionId)) throw new Error('invalid sessionId')
  const marker = readMarker(sideChatId)
  if (marker === null) throw new Error('unknown side chat')
  if (marker.mainSessionId === sessionId) throw new Error('a side chat cannot bind the main conversation itself')
  const expectedCwd = trustedWorkspace(sideChatId, marker)
  if (expectedCwd === null) throw new Error('side chat workspace is inconsistent')
  if (marker.status === 'open' && marker.sessionId === sessionId) return marker
  if (marker.status !== 'prepared') throw new Error('side chat is not bindable')
  const ownership = verifySessionOwnership(scoped, sessionId, expectedCwd)
  if (ownership === 'mismatch') throw new Error('session cwd does not belong to this side chat')
  const proven = ownership === 'ok' || projectionCacheProvesOwnership(sessionId, expectedCwd)
  marker.sessionId = sessionId
  marker.status = 'prepared'
  marker.ownershipVerified = proven
  marker.lastSeenAt = new Date().toISOString()
  marker.updatedAt = new Date().toISOString()
  if (marker.fork === true) {
    const agent = await waitForSideAgent(scoped, sessionId, 3000)
    if (agent === null) {
      marker.status = 'prepared'
      marker.ownershipVerified = proven
      writeMarker(sideChatId, marker)
      throw new Error('fork child agent is not ready; side chat was not bound')
    }
    const agents = serviceOf(scoped, 'agents')
    let mainAgent = null
    try {
      mainAgent = agents !== null && agents !== undefined && typeof agents.get === 'function'
        ? agents.get(marker.mainSessionId)
        : null
    } catch {
      mainAgent = null
    }
    const mainModel = agentModelKey(mainAgent)
    const childModel = agentModelKey(agent)
    marker.modelVerified = mainModel !== null && childModel !== null && mainModel === childModel
    marker.mainModel = mainModel
    marker.childModel = childModel
    if (mainModel !== null && childModel !== null && mainModel !== childModel) {
      marker.status = 'prepared'
      marker.ownershipVerified = proven
      writeMarker(sideChatId, marker)
      throw new Error(`fork model mismatch (${mainModel} != ${childModel})`)
    }
    // 1.2.9 — pin the child to read-only + approval never BEFORE anything is
    // injected and before the first user question. The bind fails closed when
    // the lock cannot be applied, so no writable side chat is ever announced.
    readOnlyLockInFlight.add(sessionId)
    let locked = false
    try {
      locked = lockSideChatSession(scoped, sessionId, agent.session)
    } finally {
      readOnlyLockInFlight.delete(sessionId)
    }
    if (!locked) {
      marker.status = 'prepared'
      marker.ownershipVerified = proven
      writeMarker(sideChatId, marker)
      throw new Error('fork child could not be locked to read-only; side chat was not bound')
    }
    if (!injectWorkspaceContext(scoped, sessionId)
      || (marker.quotes.length > 0 && !injectQuoteContext(scoped, sessionId, marker.quotes))) {
      marker.status = 'prepared'
      marker.ownershipVerified = proven
      writeMarker(sideChatId, marker)
      throw new Error('fork child context could not be injected; side chat was not bound')
    }
  }
  marker.status = 'open'
  marker.lastSeenAt = new Date().toISOString()
  marker.updatedAt = new Date().toISOString()
  writeMarker(sideChatId, marker)
  return marker
}

/**
 * Append one selected excerpt to an open side chat and regenerate its
 * model-only context file. Repeating the exact same excerpt is a no-op.
 * @param {string} sideChatId
 * @param {string} rawQuote
 * @param {{ get?: (name: string) => any } | undefined} scoped
 * @param {readonly string[] | undefined} providedQuotes full quote list from the
 *   client, used so a v0.3 side chat (whose marker has no quotes) keeps its
 *   original quote when a new one is appended.
 * @returns {Promise<{ quoteCount: number, roundAddedCount: number }>} total stored
 *   quotes and how many of them were added since the last human question (1.2.12).
 */
async function appendSideChatQuote(sideChatId, rawQuote, rawAnchor, scoped, providedQuotes) {
  if (!isSafeId(sideChatId)) throw new Error('invalid sideChatId')
  const quote = normalizeQuoteText(rawQuote)
  if (quote.length === 0) throw new Error('empty quote')
  const quoteItem = { text: quote, anchor: normalizeQuoteAnchor(rawAnchor) }
  const marker = readMarker(sideChatId)
  if (marker === null) throw new Error('unknown side chat')
  if (marker.status !== 'open') throw new Error('side chat is not open')
  let quotes
  let alreadyQuoted = false
  // Snapshot before marker.quotes changes: a legacy marker (no roundConsumed)
  // treats all its stored quotes as old context, so only the new one counts.
  const consumed = new Set(sideChatRoundConsumed(marker))
  if (Array.isArray(providedQuotes)) {
    quotes = normalizeQuoteList(providedQuotes)
    alreadyQuoted = quotes.some((existing) => sameQuoteItem(existing, quoteItem))
    if (!alreadyQuoted) quotes.push(quoteItem)
  } else {
    quotes = normalizeQuoteList(marker.quotes)
    alreadyQuoted = quotes.some((existing) => sameQuoteItem(existing, quoteItem))
    if (alreadyQuoted) return { quoteCount: quotes.length, roundAddedCount: sideChatRoundNewQuotes(marker).length }
    quotes.push(quoteItem)
  }
  if (quotes.length > MAX_QUOTES) throw new Error('引用片段数量已达上限')
  // A re-added quote must stop being redacted from the main transcript.
  const retiredQuotes = normalizeQuoteList(marker.retiredQuotes).filter((existing) => !sameQuoteItem(existing, quoteItem))
  marker.quotes = quotes
  // Keep only still-present old ids: dropping a quote and re-adding it later
  // makes it fresh for that round again.
  marker.roundConsumed = quotes.map(quoteIdentity).filter((id) => consumed.has(id))
  marker.retiredQuotes = retiredQuotes
  marker.updatedAt = new Date().toISOString()
  writeMarker(sideChatId, marker)
  if (marker.fork === true && !alreadyQuoted && isSafeId(marker.sessionId)) {
    injectQuoteContext(scoped, marker.sessionId, [quoteItem])
  }
  return { quoteCount: quotes.length, roundAddedCount: sideChatRoundNewQuotes(marker).length }
}

/**
 * Remove one quote from a side chat. The marker is the authoritative list, so
 * the next turn no longer sees the removed excerpt; a quote that was already
 * injected into the fork history cannot be edited out of that history.
 */
async function removeSideChatQuote(sideChatId, rawQuote, rawAnchor, scoped) {
  if (!isSafeId(sideChatId)) throw new Error('invalid sideChatId')
  const quote = normalizeQuoteText(rawQuote)
  if (quote.length === 0) throw new Error('empty quote')
  const quoteItem = { text: quote, anchor: normalizeQuoteAnchor(rawAnchor) }
  const marker = readMarker(sideChatId)
  if (marker === null) throw new Error('unknown side chat')
  if (marker.status !== 'open') throw new Error('side chat is not open')
  const quotes = normalizeQuoteList(marker.quotes)
  const consumed = new Set(sideChatRoundConsumed(marker))
  const index = quotes.findIndex((existing) => sameQuoteItem(existing, quoteItem))
  if (index < 0) throw new Error('找不到该引用片段')
  quotes.splice(index, 1)
  const retiredQuotes = normalizeQuoteList(marker.retiredQuotes)
  if (!retiredQuotes.some((existing) => sameQuoteItem(existing, quoteItem))) retiredQuotes.push(quoteItem)
  if (retiredQuotes.length > MAX_QUOTES) retiredQuotes.splice(0, retiredQuotes.length - MAX_QUOTES)
  // New fork side chats inject the quote as a context message. A quote already
  // injected before the user removes it cannot be edited out of history; the
  // marker is authoritative for future additions.
  marker.quotes = quotes
  // A removed quote is no longer part of this round (and a later re-add is new).
  marker.roundConsumed = quotes.map(quoteIdentity).filter((id) => consumed.has(id))
  marker.retiredQuotes = retiredQuotes
  marker.updatedAt = new Date().toISOString()
  writeMarker(sideChatId, marker)
  return { quoteCount: quotes.length, roundAddedCount: quotes.map(quoteIdentity).filter((id) => !consumed.has(id)).length }
}

/** Whether two quote items mean the same text selected at the same spot. */
function sameQuoteItem(left, right) {
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (left.text !== right.text) return false
  var leftAnchor = left.anchor
  var rightAnchor = right.anchor
  if (leftAnchor === null || leftAnchor === undefined || rightAnchor === null || rightAnchor === undefined) {
    return leftAnchor === rightAnchor
  }
  return leftAnchor.nodeKey === rightAnchor.nodeKey
    && leftAnchor.charStart === rightAnchor.charStart
    && leftAnchor.charEnd === rightAnchor.charEnd
}

/** Stable identity of one quote for round bookkeeping (mirrors sameQuoteItem). */
function quoteIdentity(item) {
  const anchor = item.anchor === null || item.anchor === undefined ? null : [item.anchor.nodeKey, item.anchor.charStart, item.anchor.charEnd]
  return createHash('sha256').update(JSON.stringify([item.text, anchor])).digest('hex')
}

/** Ids already consumed by an earlier question; a pre-1.2.12 marker's quotes are all old context. */
function sideChatRoundConsumed(marker) {
  if (Array.isArray(marker.roundConsumed)) return marker.roundConsumed.filter((id) => typeof id === 'string')
  return normalizeQuoteList(marker.quotes).map(quoteIdentity)
}

/** Quotes added since the last human question: this round's new quotes (1.2.12). */
function sideChatRoundNewQuotes(marker) {
  const consumed = new Set(sideChatRoundConsumed(marker))
  return normalizeQuoteList(marker.quotes).filter((item) => !consumed.has(quoteIdentity(item)))
}

/* ------------------------------------------------------------------------- *
 * "添加至对话": quotes attached to the next turn of the MAIN conversation.
 *
 * These are different from side chats: there is no new session. The Host keeps
 * a per-main-session state file and, on the first step of the next turn, appends
 * the pending quotes to that step's model-visible messages (never a system-prompt
 * section) through `agent/pre-step`; they stay listed for that turn's chip. A
 * page reload and a full DSH restart both keep pending quotes; startup/shutdown
 * normalisation only drops the previous turn's active state.
 * ------------------------------------------------------------------------- */

function mainQuotesPath(sessionId) {
  if (!isSafeId(sessionId)) return null
  return join(MAIN_QUOTES_DIR, `${sessionId}.json`)
}

function emptyMainQuoteState() {
  return { active: [], pending: [], turnActive: false }
}

function readMainQuoteState(sessionId) {
  const path = mainQuotesPath(sessionId)
  if (path === null) return emptyMainQuoteState()
  const raw = readJsonObject(path)
  if (raw === null || typeof raw !== 'object') return emptyMainQuoteState()
  return {
    active: normalizeQuoteList(raw.active),
    pending: normalizeQuoteList(raw.pending),
    turnActive: raw.turnActive === true,
  }
}

function writeMainQuoteState(sessionId, state) {
  const path = mainQuotesPath(sessionId)
  if (path === null) return
  const active = normalizeQuoteList(state.active)
  const pending = normalizeQuoteList(state.pending)
  if (active.length === 0 && pending.length === 0) {
    try {
      unlinkSync(path)
    } catch {
      /* already gone */
    }
    return
  }
  writeJsonObject(path, {
    version: 1,
    active,
    pending,
    turnActive: state.turnActive === true,
    updatedAt: new Date().toISOString(),
  })
}

/** All currently attached quotes, active turn quotes first. */
function listMainQuotes(sessionId) {
  const state = readMainQuoteState(sessionId)
  return state.active.concat(state.pending)
}

function attachMainQuote(mainSessionId, rawQuote, rawAnchor) {
  if (!isSafeId(mainSessionId)) throw new Error('invalid mainSessionId')
  const quote = normalizeQuoteText(rawQuote)
  if (quote.length === 0) throw new Error('empty quote')
  const quoteItem = { text: quote, anchor: normalizeQuoteAnchor(rawAnchor) }
  const state = readMainQuoteState(mainSessionId)
  const all = listMainQuotes(mainSessionId)
  if (all.some((existing) => sameQuoteItem(existing, quoteItem))) return all.length
  if (all.length >= MAX_MAIN_QUOTES) throw new Error('附加引用数量已达上限')
  state.pending.push(quoteItem)
  writeMainQuoteState(mainSessionId, state)
  return all.length + 1
}

function removeMainQuote(mainSessionId, rawQuote, rawAnchor) {
  if (!isSafeId(mainSessionId)) throw new Error('invalid mainSessionId')
  const quote = normalizeQuoteText(rawQuote)
  if (quote.length === 0) throw new Error('empty quote')
  const quoteItem = { text: quote, anchor: normalizeQuoteAnchor(rawAnchor) }
  const state = readMainQuoteState(mainSessionId)
  const active = state.active.filter((existing) => !sameQuoteItem(existing, quoteItem))
  const pending = state.pending.filter((existing) => !sameQuoteItem(existing, quoteItem))
  if (active.length === state.active.length && pending.length === state.pending.length) {
    throw new Error('找不到该引用片段')
  }
  state.active = active
  state.pending = pending
  writeMainQuoteState(mainSessionId, state)
  return active.length + pending.length
}

/**
 * Turn bookkeeping only: `turn/start` opens the turn and `turn/end` consumes
 * the active quotes. Delivery belongs to handleMainQuotePreStep — this
 * listener runs before the step's model-visible messages exist, so moving
 * `pending` here (the 1.2.0 behaviour) delivered nothing and still drained the
 * queue.
 */
function handleMainQuoteTurnEvent(session, event) {
  try {
    if (session === null || typeof session !== 'object' || !isSafeId(session.id)) return
    if (event === null || typeof event !== 'object' || (event.type !== 'turn/start' && event.type !== 'turn/end')) return
    const path = mainQuotesPath(session.id)
    if (path === null || !lstatExists(path)) return
    const state = readMainQuoteState(session.id)
    if (event.type === 'turn/start') {
      if (state.turnActive === true) return
      state.turnActive = true
    } else {
      state.active = []
      state.turnActive = false
    }
    writeMainQuoteState(session.id, state)
  } catch {
    /* never break a session event */
  }
}

/**
 * Deliver pending main-conversation quotes to a step's model-visible messages.
 *
 * `agent/pre-step` hands out the exact message list a provider request carries,
 * which is how DSH's own `time-context` and `agent-instructions` add their
 * per-turn context; the quotes therefore land in the very request that reads
 * the question. The queue is consumed only after the new list is built, and a
 * rejected, aborted, or wake-only step leaves `pending` untouched.
 */
function handleMainQuotePreStep(ctx, payload, decision) {
  try {
    if (decision === null || typeof decision !== 'object' || decision.kind === 'reject') return decision
    // 1.2.9 — a side-chat step never runs without the read-only lock in force.
    // Run this before every other early return (decision shape, signal, step
    // number); a matched side chat fails closed when the gate cannot verify it.
    const guarded = enforceSideChatPreStep(ctx, payload, decision)
    if (guarded !== decision) return guarded
    if (!Array.isArray(decision.messages)) return decision
    const signal = payload !== null && typeof payload === 'object' ? payload.signal : null
    if (signal !== null && typeof signal === 'object' && signal.aborted === true) return decision
    if (payload === null || typeof payload !== 'object' || payload.step !== 1) return decision
    // Only a step carrying a direct human prompt may consume the queue. A
    // background wake (cron, subagent settlement, goal continuation) must not
    // swallow the quotes the user attached for their next question.
    const claimed = (Array.isArray(payload.messages) ? payload.messages : []).concat(decision.messages)
    if (!claimed.some(isHumanPromptMessage)) return decision
    const agent = payload.agent
    const session = agent !== null && typeof agent === 'object' ? agent.session : null
    if (session === null || typeof session !== 'object' || !isSafeId(session.id)) return decision
    // 1.2.12 — a side-chat question gets its own round instruction. Quotes added
    // since the previous question (initial quotes included) are this round's
    // new quotes and the primary basis; the question consumes them, so a later
    // round without additions is told explicitly that there are no new quotes.
    const sideMarker = sideChatMarkerForSession(session.id)
    if (sideMarker !== null) {
      const sideChatId = isSafeId(sideMarker.sideChatId) ? sideMarker.sideChatId : null
      if (sideChatId === null) return decision
      const fresh = sideChatRoundNewQuotes(sideMarker)
      const message = buildQuoteContextMessage(buildSideRoundContextMessage(fresh, payload.turn))
      if (message === null) return decision
      sideMarker.roundConsumed = normalizeQuoteList(sideMarker.quotes).map(quoteIdentity)
      sideMarker.updatedAt = new Date().toISOString()
      writeMarker(sideChatId, sideMarker)
      return { ...decision, messages: decision.messages.concat([message]) }
    }
    const path = mainQuotesPath(session.id)
    if (path === null || !lstatExists(path)) return decision
    const state = readMainQuoteState(session.id)
    if (state.pending.length === 0) return decision
    const message = buildMainQuoteContextMessage(state.pending, payload.turn)
    if (message === null) return decision
    state.active = state.active.concat(state.pending)
    state.pending = []
    state.turnActive = true
    writeMainQuoteState(session.id, state)
    return { ...decision, messages: decision.messages.concat([message]) }
  } catch (error) {
    warn(ctx, 'main quote injection failed: ' + messageOf(error))
    return decision
  }
}

/** Agent idle fallback for the turn/end clear (DSH 0.3 emits 'idle', older hosts false). */
function handleMainQuoteAgentStatus(agent, status) {
  try {
    if ((status !== 'idle' && status !== false) || agent === null || typeof agent !== 'object') return
    const session = agent.session
    if (session === null || typeof session !== 'object' || !isSafeId(session.id)) return
    const path = mainQuotesPath(session.id)
    if (path === null || !lstatExists(path)) return
    const state = readMainQuoteState(session.id)
    if (state.active.length === 0 && state.turnActive !== true) return
    state.active = []
    state.turnActive = false
    writeMainQuoteState(session.id, state)
  } catch {
    /* never break an agent status event */
  }
}


/** End a main-conversation turn: active attachments are consumed. */
function endMainQuoteTurn(mainSessionId) {
  const state = readMainQuoteState(mainSessionId)
  state.active = []
  state.turnActive = false
  writeMainQuoteState(mainSessionId, state)
  return state.pending.length
}

/**
 * Route-side fallback: if a live session's last durable event is turn/end, an
 * active attachment has already been consumed. This keeps the chip honest even
 * if a session-event shape changes between DSH versions.
 */
function settleMainQuoteTurn(mainSessionId, scoped) {
  try {
    const state = readMainQuoteState(mainSessionId)
    if (state.turnActive !== true || state.active.length === 0) return
    const sessions = serviceOf(scoped, 'sessions')
    const live = sessions !== undefined && sessions !== null && typeof sessions.get === 'function' ? sessions.get(mainSessionId) : undefined
    const events = live !== undefined && live !== null && typeof live.snapshotEvents === 'function' ? live.snapshotEvents() : []
    const last = events.length > 0 ? events[events.length - 1] : null
    if (last !== null && last.type === 'turn/end') {
      state.active = []
      state.turnActive = false
      writeMainQuoteState(mainSessionId, state)
    }
  } catch {
    /* fallback only */
  }
}

/**
 * Restart normalisation for "添加至对话": every state file keeps its pending
 * quotes (normalised) and loses the turn that was active in the previous
 * process. Pending therefore survives a full DSH restart, while an already
 * consumed active quote can never be delivered twice. Empty states are removed.
 */
function normalizeMainQuoteStore() {
  let entries = []
  try {
    entries = readdirSync(MAIN_QUOTES_DIR, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const sessionId = entry.name.slice(0, -5)
    if (!isSafeId(sessionId)) continue
    try {
      const state = readMainQuoteState(sessionId)
      state.active = []
      state.turnActive = false
      writeMainQuoteState(sessionId, state)
    } catch {
      /* one unreadable state never blocks the rest of the store */
    }
  }
}

/** Refresh an open side chat's activity timestamp (called when its tab mounts). */
function touchSideChat(sideChatId) {
  if (!isSafeId(sideChatId)) return false
  const marker = readMarker(sideChatId)
  if (marker === null || marker.status !== 'open') return false
  marker.lastSeenAt = new Date().toISOString()
  marker.updatedAt = marker.lastSeenAt
  // A live tab cancels any pending idle-reap notice.
  delete marker.idleNoticeAt
  writeMarker(sideChatId, marker)
  return true
}

/** Find a side chat by id, falling back to a scan keyed by session id. */
function resolveSideChat(sideChatId, sessionId) {
  if (isSafeId(sideChatId)) return { sideChatId, marker: readMarker(sideChatId) }
  if (isSafeId(sessionId)) {
    try {
      for (const entry of readdirSync(SIDE_ROOT, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isSafeId(entry.name)) continue
        const marker = readMarker(entry.name)
        if (marker !== null && marker.sessionId === sessionId) return { sideChatId: entry.name, marker }
      }
    } catch {
      /* no side root: nothing to resolve */
    }
  }
  return null
}

/**
 * A directory without a marker is only ever reaped when its name, contents and
 * age all say "interrupted side chat": one of the two id shapes this plugin
 * mints, a `workspace/` child, and 24h of age. The startup sweep applies the
 * same gate, so a journal entry cannot bypass it.
 */
function markerlessDirectoryGuard(sideChatId) {
  if (!isSafeId(sideChatId)) return false
  const claimed = UUID_SHAPE.test(sideChatId) || /^sc-/.test(sideChatId)
  if (!claimed || !isRealDirectory(workspaceOf(sideChatId))) return false
  try {
    return Date.now() - statSync(sideDirectory(sideChatId)).mtimeMs > MARKERLESS_AGE_MS
  } catch {
    return false
  }
}

/**
 * Delete every artifact of one side chat. Idempotent and safe to call for a
 * half-created side chat (prepare succeeded but bind never did).
 *
 * Close-time calls keep a journal entry in the `verify` phase: the session may
 * still be alive, and its disposal can rewrite the projection cache after our
 * delete. A later boot-time sweep re-runs the cleanup and only then retires the
 * journal entry.
 *
 * @param {{ sideChatId?: string, sessionId?: string }} request
 * @param {{ scoped?: any, finalize?: boolean, allowMarkerless?: boolean }} [options]
 * @returns {{ sideChatId: string | null, sessionId: string | null, removed: string[], failed: string[] }}
 */
function cleanupSideChat(request, options) {
  const settings = options === undefined ? {} : options
  const result = { sideChatId: null, sessionId: null, removed: [], failed: [] }
  const safeRequest = request === undefined ? {} : request
  const resolved = resolveSideChat(safeRequest.sideChatId, safeRequest.sessionId)
  if (resolved === null) return result
  const sideChatId = resolved.sideChatId
  result.sideChatId = sideChatId

  const journal = readJournal()
  const pending = journal.pending[sideChatId] !== null && typeof journal.pending[sideChatId] === 'object'
    ? journal.pending[sideChatId]
    : null
  let marker = resolved.marker
  const sideDirectoryPresent = lstatExists(sideDirectory(sideChatId))
  const markerObserved = marker !== null || (pending !== null && pending.markerObserved === true)
  const workspace = trustedWorkspace(sideChatId, marker) ?? trustedWorkspace(sideChatId, pending)

  let sessionId = ownedSessionId(marker) ?? ownedSessionId(pending)
  if (sessionId !== null && marker !== null && marker.mainSessionId === sessionId) {
    result.failed.push(`refusing-main-session:${sessionId}`)
    sessionId = null
  }
  // `fork`/`cache-fork` are the v0.2 journal vocabulary; a proof persisted by the
  // previous version still authorizes finishing that side chat's cleanup.
  const FORK_PROOF = { live: true, cache: true, log: true, fork: true, 'cache-fork': true }
  let liveProven = (marker !== null && marker.ownershipVerified === true)
    || (pending !== null && typeof pending.proofKind === 'string' && FORK_PROOF[pending.proofKind] === true && pending.provenSessionId === ownedSessionId(pending))
  let candidateSessionId = isSafeId(safeRequest.sessionId)
    ? safeRequest.sessionId
    : pending !== null && isSafeId(pending.candidateSessionId)
      ? pending.candidateSessionId
      : null

  const cacheProven = sessionId !== null && workspace !== null && projectionCacheProvesOwnership(sessionId, workspace)
  const logProven = sessionId !== null && workspace !== null && hasOwnedSessionLog(sessionId, workspace)
  // A proof persisted by an earlier pass (whose log/cache it already deleted)
  // still authorizes finishing the same session's artifacts.
  const persistedProven = sessionId !== null && pending !== null
    && typeof pending.proofKind === 'string'
    && FORK_PROOF[pending.proofKind] === true
    && pending.provenSessionId === sessionId
  const ownershipProven = liveProven || cacheProven || logProven || persistedProven
  const proofKind = liveProven ? 'live' : logProven ? 'log' : cacheProven ? 'cache' : null
  const shouldJournal = markerObserved || pending !== null || settings.allowMarkerless === true
  const journalState = {
    sessionId,
    cwd: workspace,
    proofKind,
    provenSessionId: proofKind === null ? undefined : sessionId,
    candidateSessionId,
    phase: settings.finalize === true ? 'verify' : 'closing',
    markerObserved,
  }
  if (shouldJournal || sessionId !== null) journalPending(sideChatId, journalState)

  if (sessionId !== null) {
    result.sessionId = sessionId
    if (ownershipProven) {
      removeProjectionCache(sessionId, result.removed, result.failed)
      removeSpillDirectories(sessionId, result.removed, result.failed)
      removeSessionLog(sessionId, workspace, result.removed, result.failed)
    } else {
      // Never silently drop an unproven session: keep the journal entry so a
      // later pass can prove it when the cache has been flushed.
      result.failed.push(`unproven-session:${sessionId}`)
    }
  }

  let canRemoveSideDirectory = false
  if (markerObserved) canRemoveSideDirectory = true
  else if (!sideDirectoryPresent) canRemoveSideDirectory = true
  else if (settings.allowMarkerless === true || pending !== null) canRemoveSideDirectory = markerlessDirectoryGuard(sideChatId)
  if (canRemoveSideDirectory) removeSideChatDirectory(sideChatId, result.removed, result.failed)
  else result.failed.push(`unproven-side-directory:${sideChatId}`)
  removeForkSideWorkspace(marker, result.removed, result.failed)

  if (result.failed.length === 0) {
    if (settings.finalize === true || !shouldJournal) {
      clearJournalEntry(sideChatId)
    } else if (sessionId === null && candidateSessionId === null) {
      // Nothing durable can come back when no session was ever recorded.
      clearJournalEntry(sideChatId)
    } else {
      // Keep the obligation for one boot-time verification pass.
      journalPending(sideChatId, { ...journalState, phase: 'verify' })
    }
  } else {
    journalPending(sideChatId, { ...journalState, phase: 'closing' })
  }
  return result
}

/**
 * Startup sweep: finalize journaled cleanups, finish side chats that crashed
 * between prepare and bind, and delete leftovers from a previous DSH run.
 * Open fork side chats are deliberately persistent and are left alone; only
 * side chats that never reached `open`, legacy markers and crash leftovers
 * (prepared, closing, markerless, orphaned) are removed here.
 */
function sweepSideChats(ctx, options) {
  const settings = options === undefined ? {} : options
  const bootAt = Number.isFinite(settings.bootAt) ? settings.bootAt : 0
  try {
    const journal = readJournal()
    for (const sideChatId of Object.keys(journal.pending)) {
      if (!isSafeId(sideChatId)) {
        clearJournalEntry(sideChatId)
        continue
      }
      try {
        const outcome = cleanupSideChat({ sideChatId }, { finalize: true })
        if (outcome.failed.length > 0) warn(ctx, `startup cleanup incomplete for ${sideChatId}: ${outcome.failed.join(', ')}`)
      } catch (error) {
        warn(ctx, `startup cleanup failed for ${sideChatId}: ${messageOf(error)}`)
      }
    }
  } catch (error) {
    warn(ctx, `journal sweep failed: ${messageOf(error)}`)
  }

  let entries
  try {
    entries = readdirSync(SIDE_ROOT, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeId(entry.name)) continue
    const marker = readMarker(entry.name)
    if (marker === null) {
      // A directory without a marker is only reaped when its name, contents and
      // age prove it is an interrupted side chat (the same gate cleanup uses).
      if (markerlessDirectoryGuard(entry.name)) {
        try {
          cleanupSideChat({ sideChatId: entry.name }, { finalize: true, allowMarkerless: true })
        } catch (error) {
          warn(ctx, `markerless cleanup failed for ${entry.name}: ${messageOf(error)}`)
        }
      }
      continue
    }
    // Fork side chats survive a DSH restart until the user closes the tab.
    if (marker.fork === true && marker.status === 'open') continue
    // A non-open marker that already carries an absolute source cwd is either a
    // crash leftover from a prepare that never bound or a marker from an older
    // build; retire it now instead of leaving a forked tab behind.
    if (typeof marker.sourceCwd === 'string' && isAbsolute(marker.sourceCwd)) {
      try {
        cleanupSideChat({ sideChatId: entry.name }, { finalize: true })
      } catch (error) {
        warn(ctx, `prepared quote-ask cleanup failed for ${entry.name}: ${messageOf(error)}`)
      }
      continue
    }
    // Non-fork (v1.1) side chats never survive a DSH restart: delete every open
    // one from the previous process. `bootAt` guards a side chat that could have
    // been created while the delayed startup sweep was still pending.
    if (marker.status === 'open' || marker.status === 'closing') {
      const createdAt = Date.parse(marker.createdAt ?? '')
      if (marker.status === 'open' && Number.isFinite(createdAt) && Number.isFinite(settings.bootAt) && createdAt >= bootAt) continue
      try {
        cleanupSideChat({ sideChatId: entry.name }, { finalize: true })
      } catch (error) {
        warn(ctx, `open quote-ask cleanup failed for ${entry.name}: ${messageOf(error)}`)
      }
      continue
    }
    const createdAt = Date.parse(marker.createdAt ?? '')
    if (Number.isFinite(createdAt) && Date.now() - createdAt > ORPHAN_AGE_MS) {
      try {
        cleanupSideChat({ sideChatId: entry.name }, { finalize: true })
      } catch (error) {
        warn(ctx, `orphan cleanup failed for ${entry.name}: ${messageOf(error)}`)
      }
    }
  }
}

/* ------------------------------------------------------------------------- *
 * Archive cascade: archiving a main conversation deletes its fork side chats.
 *
 * DSH has no parent link in the archive set and its archive gate does not follow
 * `origin: 'side'`; the only hard association is the side-chat marker's
 * `mainSessionId`. `workspace/session-archived` fires inside the registry's
 * write queue after the archive set is durable, for newly archived ids only, so
 * the listener only queues background work and returns. Startup reconciliation
 * reads `workspaceRegistry.archivedSessionIds` to cover old archives, upgrades,
 * crashes and archives made while DSH was not running.
 * ------------------------------------------------------------------------- */

/** How long an archive cleanup waits for a cancelled side-chat turn to settle. */
const ARCHIVE_IDLE_WAIT_MS = 4000

/** The workspace registry's archive set as a Set, or null when unavailable. */
function archivedSessionIdSet(scoped) {
  const registry = serviceOf(scoped, 'workspaceRegistry')
  if (registry === null || registry === undefined) return null
  let ids
  try { ids = registry.archivedSessionIds } catch { return null }
  if (ids === null || ids === undefined || typeof ids.length !== 'number') return null
  const archived = new Set()
  for (const id of ids) if (isSafeId(id)) archived.add(id)
  return archived
}

/**
 * Fork side-chat markers whose main conversation is archived. A given
 * `mainSessionId` restricts the scan to one freshly archived main (event
 * path); otherwise the complete archive set is reconciled (startup path).
 */
function archivedSideChatTargets(archived, mainSessionId) {
  const targets = []
  let entries
  try { entries = readdirSync(SIDE_ROOT, { withFileTypes: true }) } catch { return targets }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeId(entry.name)) continue
    const marker = readMarker(entry.name)
    if (marker === null || marker.fork !== true) continue
    const owner = typeof marker.mainSessionId === 'string' ? marker.mainSessionId : ''
    if (owner.length === 0 || owner === marker.sessionId) continue
    if (mainSessionId !== null && mainSessionId !== undefined) {
      if (owner !== mainSessionId) continue
    } else if (archived === null || !archived.has(owner)) continue
    targets.push({ sideChatId: entry.name, mainSessionId: owner, sessionId: ownedSessionId(marker) })
  }
  return targets
}

/**
 * Cancel a live side-chat Agent (the same cancel DSH's own archive stop uses;
 * no `keepInbox`, so queued input can never wake it again) and wait, bounded,
 * for its turn to settle before the first delete.
 */
async function stopSideChatForArchive(scoped, sessionId) {
  if (!isSafeId(sessionId)) return false
  const agents = serviceOf(scoped, 'agents')
  if (agents === null || agents === undefined || typeof agents.get !== 'function') return false
  let agent = null
  try { agent = agents.get(sessionId) } catch { agent = null }
  if (agent === null || agent === undefined) return false
  try {
    if (typeof agent.cancel === 'function') agent.cancel({ kind: 'user' })
  } catch (error) {
    warn(scoped, `cannot cancel archived side chat ${sessionId}: ${messageOf(error)}`)
  }
  if (typeof agent.whenIdle !== 'function') return true
  let timer = null
  try {
    await Promise.race([
      Promise.resolve(agent.whenIdle()).catch(() => {}),
      new Promise((resolveWait) => {
        timer = setTimeout(resolveWait, ARCHIVE_IDLE_WAIT_MS)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
  } catch {
    /* the 5s/20s re-delete and the boot sweep remain the fallback */
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
  return true
}

/** Side chats whose archive cleanup is already being prepared (event + reconciliation dedupe). */
const archiveCleanupInFlight = new Set()

/**
 * Clean archived main conversations' fork side chats: cancel each live side
 * Agent and wait for idle (bounded), then run the existing safe cleanup path
 * with `finalize: false` so its journal verify phase is kept. The caller
 * schedules the existing 5s/20s re-delete + finalize on the returned outcomes.
 * `options.mainSessionId` is the archive-event path; otherwise the registry's
 * archive set is reconciled (startup path).
 */
async function cleanupArchivedSideChats(scoped, options) {
  const settings = options === undefined ? {} : options
  const mainSessionId = isSafeId(settings.mainSessionId) ? settings.mainSessionId : null
  const archived = mainSessionId === null ? archivedSessionIdSet(scoped) : null
  if (mainSessionId === null && archived === null) return []
  const targets = archivedSideChatTargets(archived, mainSessionId)
  const outcomes = []
  await Promise.all(targets.map(async (target) => {
    if (archiveCleanupInFlight.has(target.sideChatId)) return
    archiveCleanupInFlight.add(target.sideChatId)
    try {
      await stopSideChatForArchive(scoped, target.sessionId)
      const outcome = cleanupSideChat({ sideChatId: target.sideChatId }, { scoped, finalize: false })
      if (outcome.failed.length > 0) {
        warn(scoped, `archived side chat cleanup incomplete for ${target.sideChatId}: ${outcome.failed.join(', ')}`)
      }
      outcomes.push(outcome)
    } catch (error) {
      warn(scoped, `archived side chat cleanup failed for ${target.sideChatId}: ${messageOf(error)}`)
    } finally {
      archiveCleanupInFlight.delete(target.sideChatId)
    }
  }))
  return outcomes
}

/**
 * Best-effort shutdown cleanup: when the Host plugin is disposed (DSH quitting
 * or reloading plugins), delete every still-open side chat synchronously. The
 * startup sweep is the crash-safe fallback if the process exits before this.
 */
function cleanupOpenSideChatsForShutdown() {
  let entries
  try {
    entries = readdirSync(SIDE_ROOT, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeId(entry.name)) continue
    const marker = readMarker(entry.name)
    if (marker === null || (marker.status !== 'open' && marker.status !== 'closing')) continue
    // New fork side chats are deliberately persistent across DSH restarts.
    if (marker.fork === true && marker.status === 'open') continue
    try {
      cleanupSideChat({ sideChatId: entry.name }, { finalize: true })
    } catch {
      /* the startup sweep remains the fallback */
    }
  }
}

/* ------------------------------------------------------------------------- *
 * HTTP routes.
 * ------------------------------------------------------------------------- */

/** Read one JSON object request body, or undefined. */
function readJsonBody(request, limitBytes) {
  return new Promise((resolveBody) => {
    const chunks = []
    let total = 0
    let finished = false
    const finish = (value) => {
      if (finished) return
      finished = true
      resolveBody(value)
    }
    request.on('data', (chunk) => {
      if (finished) return
      total += chunk.length
      if (total > limitBytes) {
        // Refuse the oversized body but keep draining the request so the
        // response can still be written on the same socket.
        finish(undefined)
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        finish(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined)
      } catch {
        finish(undefined)
      }
    })
    request.on('error', () => finish(undefined))
    request.on('close', () => finish(undefined))
  })
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

/**
 * Host half: register the routes and the startup sweep.
 * @param {any} ctx host context.
 */
export function apply(ctx) {
  try {
    mkdirSync(SIDE_ROOT, { recursive: true })
  } catch (error) {
    warn(ctx, `cannot create ${SIDE_ROOT}: ${messageOf(error)}`)
  }

  // Run the sweep synchronously before the main window loads its conversation
  // list, so sessions left open by a previous DSH run cannot flash under
  // "未分组". The delayed pass below is a safety net for transient FS errors.
  const bootAt = Date.now()
  try {
    normalizeMainQuoteStore()
    sweepSideChats(ctx, { bootAt })
    lockOpenSideChats(ctx)
  } catch (error) {
    warn(ctx, `synchronous startup sweep failed: ${messageOf(error)}`)
  }
  ctx.effect(
    () => {
      const timer = setTimeout(() => {
        try {
          sweepSideChats(ctx, { bootAt })
          lockOpenSideChats(ctx)
        } catch (error) {
          warn(ctx, `startup sweep failed: ${messageOf(error)}`)
        }
      }, 1500)
      return () => clearTimeout(timer)
    },
    'quote-ask: startup sweep',
  )

  // DSH quitting/reloading disposes this plugin; delete open side chats before
  // their sessions become "未分组" leftovers in the next process. Pending main
  // quotes stay on disk; the normalisation only drops the consumed active turn.
  ctx.effect(
    () => () => {
      cleanupOpenSideChatsForShutdown()
      normalizeMainQuoteStore()
    },
    'quote-ask: shutdown cleanup',
  )

  // A closed side chat is deleted immediately, but the Host keeps a journal
  // proof for one boot pass because a still-live session can rewrite its
  // projection cache after the first delete. Retire that proof in-process:
  // the first pass re-deletes late artifacts, the second pass clears the
  // journal entry so no record of the side chat survives a normal close.
  const closeFinalizeTimers = new Set()
  function scheduleCloseFinalize(scope, outcome) {
    if (outcome === null || typeof outcome !== 'object' || !isSafeId(outcome.sideChatId)) return
    const sideChatId = outcome.sideChatId
    const sessionId = isSafeId(outcome.sessionId) ? outcome.sessionId : null
    const retry = (delay, finalize) => {
      const timer = setTimeout(() => {
        closeFinalizeTimers.delete(timer)
        try {
          cleanupSideChat(
            { sideChatId, sessionId: sessionId === null ? undefined : sessionId },
            { scoped: scope, finalize },
          )
        } catch {
          /* the startup sweep remains the final safety net */
        }
      }, delay)
      if (typeof timer.unref === 'function') timer.unref()
      closeFinalizeTimers.add(timer)
    }
    retry(5000, false)
    retry(20000, true)
  }
  ctx.effect(
    () => () => {
      for (const timer of closeFinalizeTimers) clearTimeout(timer)
      closeFinalizeTimers.clear()
    },
    'quote-ask: close cleanup finalizers',
  )

  // Archived main conversations take their fork side chats with them. The
  // workspace archive event is dispatched inside the registry write queue: the
  // listener queues background work and returns. The event only covers newly
  // archived ids, so startup reconciles the registry's complete archive set
  // (old archives, upgrades, crash leftovers, archives made while DSH was off).
  function runArchivedSideChatCleanup(scope, mainSessionId) {
    return cleanupArchivedSideChats(scope, mainSessionId === undefined ? {} : { mainSessionId })
      .then((outcomes) => {
        for (const outcome of outcomes) scheduleCloseFinalize(scope, outcome)
      })
      .catch((error) => warn(scope, `archived side chat cleanup failed: ${messageOf(error)}`))
  }
  ctx.inject(['workspaceRegistry'], (scoped) => {
    scoped.effect(
      () => {
        let disposeArchived = null
        try {
          disposeArchived = scoped.on('workspace/session-archived', (request) => {
            const sessionId = request !== null && typeof request === 'object' ? request.sessionId : null
            if (typeof sessionId !== 'string' || sessionId.length === 0) return
            // Never await inside the registry write queue: queue the work and return.
            queueMicrotask(() => { void runArchivedSideChatCleanup(scoped, sessionId) })
          })
        } catch {
          disposeArchived = null
        }
        return () => {
          if (typeof disposeArchived === 'function') disposeArchived()
        }
      },
      'quote-ask: archive side chat listener',
    )
    void runArchivedSideChatCleanup(scoped)
  })

  // Main-conversation quote attachments are injected as context user messages
  // after the cached prefix, never as a system-prompt section. Moving attached
  // main-conversation quotes into the active turn and clearing them after the
  // turn remains a UI state concern only.
  if (typeof ctx.on === 'function') {
    ctx.effect(
      () => {
        let disposeSession = null
        let disposeStatus = null
        try {
          disposeSession = ctx.on('session/event', (session, event) => {
            handleMainQuoteTurnEvent(session, event)
            handleSideChatPermissionEvent(ctx, session, event)
          })
        } catch {
          disposeSession = null
        }
        try {
          disposeStatus = ctx.on('agent/status', (payload) => {
            const agent = payload !== null && typeof payload === 'object' ? payload.agent : null
            const status = payload !== null && typeof payload === 'object' ? payload.status : undefined
            handleMainQuoteAgentStatus(agent, status)
          })
        } catch {
          disposeStatus = null
        }
        return () => {
          if (typeof disposeSession === 'function') disposeSession()
          if (typeof disposeStatus === 'function') disposeStatus()
        }
      },
      'quote-ask: main quote turn lifecycle',
    )

    // 1.2.9 — restored (lazy) side chats are locked as soon as their agent
    // materialises; the main conversation and every other agent are ignored.
    ctx.effect(
      () => {
        let disposeCreated = null
        try {
          disposeCreated = ctx.on('agent/created', (payload) => {
            handleSideChatAgentCreated(ctx, payload)
          })
        } catch {
          disposeCreated = null
        }
        return () => {
          if (typeof disposeCreated === 'function') disposeCreated()
        }
      },
      'quote-ask: side chat read-only lock',
    )

    // The only consumer of `pending`: append the quotes to the step's message
    // list, so the model sees them in the same request that reads the question.
    ctx.effect(
      () => {
        let disposePreStep = null
        try {
          disposePreStep = ctx.on('agent/pre-step', async (payload, next) => {
            const decision = await next()
            return handleMainQuotePreStep(ctx, payload, decision)
          })
        } catch {
          disposePreStep = null
        }
        return () => {
          if (typeof disposePreStep === 'function') disposePreStep()
        }
      },
      'quote-ask: main quote pre-step injection',
    )
  }

  // DSH owns admission: a route registered without an explicit `auth` defaults to
  // `required`, which needs a live Peer, and the handler only runs after that
  // decision. DSH 0.3 removed `connection.requestRejection`, so the plugin keeps
  // no second fence of its own — a missing API used to answer 503 for everything.
  ctx.inject(['webServer'], (scoped) => {

    /** Destructive routes only accept JSON request bodies. */
    const requireJson = (request, response) => {
      const mediaType = String(request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase()
      if (mediaType === 'application/json') return true
      response.writeHead(415)
      response.end()
      return false
    }

    const route = (endpoint, handler) =>
      scoped.effect(
        () =>
          scoped.webServer.register({
            kind: 'exact',
            path: `${ROUTE}/${endpoint}`,
            handler: (request, response) => {
              try {
                Promise.resolve(handler(request, response)).catch((error) => {
                  try {
                    sendJson(response, 500, { ok: false, error: messageOf(error) })
                  } catch {
                    /* socket already gone */
                  }
                })
              } catch (error) {
                try {
                  sendJson(response, 500, { ok: false, error: messageOf(error) })
                } catch {
                  /* socket already gone */
                }
              }
            },
          }),
        `quote-ask: route ${endpoint}`,
      )

    route('ping', (request, response) => {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' })
        response.end()
        return
      }
      const journal = readJournal()
      sendJson(response, 200, { ok: true, version: 4, pending: Object.keys(journal.pending).length })
    })

    // Which of the browser's side-session candidates still have a fork marker?
    // The client asks once at startup so a fork entry whose marker is gone
    // (cleaned by an earlier build, missed archive event, ...) cannot linger.
    // Read-only: this route never deletes or changes anything.
    route('side-status', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const known = new Set()
        let entries = []
        try {
          entries = readdirSync(SIDE_ROOT, { withFileTypes: true })
        } catch (error) {
          // Only a missing side root means "nothing is alive". An unreadable
          // root must be an error: a 200 with an empty alive list would let the
          // client prune every fork entry as dead.
          if (error === null || typeof error !== 'object' || error.code !== 'ENOENT') throw error
        }
        for (const entry of entries) {
          if (!entry.isDirectory() || !isSafeId(entry.name)) continue
          const marker = readMarker(entry.name)
          if (marker === null || marker.fork !== true) continue
          const owned = ownedSessionId(marker)
          if (owned !== null) known.add(owned)
        }
        const requested = Array.isArray(body.sessionIds) ? body.sessionIds : []
        const alive = requested.filter((sessionId) => isSafeId(sessionId) && known.has(sessionId))
        sendJson(response, 200, { ok: true, alive })
      } catch (error) {
        sendJson(response, 500, { ok: false, error: messageOf(error) })
      }
    })

    route('prepare', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const mainCwd = await readMainSessionCwd(scoped, body.mainSessionId)
        if (mainCwd === null) throw new Error('main conversation workspace is unavailable')
        const quote = normalizeQuoteText(body.quote)
        const quotes = quote.length > 0 ? [{ text: quote, anchor: normalizeQuoteAnchor(body.anchor) }] : []
        const marker = prepareSideChat(body.sideChatId, body.mainSessionId, mainCwd, quotes)
        sendJson(response, 200, { ok: true, sideChatId: marker.sideChatId, dir: marker.sideDir })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('bind', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const marker = await bindSideChat(body.sideChatId, body.sessionId, scoped)
        sendJson(response, 200, { ok: true, sideChatId: marker.sideChatId, dir: marker.cwd, modelUnverified: marker.modelVerified === false })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('append-quote', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const counts = await appendSideChatQuote(body.sideChatId, body.quote, body.anchor, scoped, body.quotes)
        sendJson(response, 200, { ok: true, quoteCount: counts.quoteCount, roundAddedCount: counts.roundAddedCount })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('remove-quote', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const counts = await removeSideChatQuote(body.sideChatId, body.quote, body.anchor, scoped)
        sendJson(response, 200, { ok: true, quoteCount: counts.quoteCount, roundAddedCount: counts.roundAddedCount })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('attach-main-quote', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const before = listMainQuotes(body.mainSessionId)
        const quoteCount = attachMainQuote(body.mainSessionId, body.quote, body.anchor)
        sendJson(response, 200, { ok: true, quoteCount, attached: quoteCount > before.length })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('remove-main-quote', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const quoteCount = removeMainQuote(body.mainSessionId, body.quote, body.anchor)
        sendJson(response, 200, { ok: true, quoteCount })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })


    route('end-main-quotes', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        if (!isSafeId(body.mainSessionId)) throw new Error('invalid mainSessionId')
        sendJson(response, 200, { ok: true, quoteCount: endMainQuoteTurn(body.mainSessionId) })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('main-quotes-list', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        if (!isSafeId(body.mainSessionId)) throw new Error('invalid mainSessionId')
        settleMainQuoteTurn(body.mainSessionId, scoped)
        const items = listMainQuotes(body.mainSessionId)
        sendJson(response, 200, { ok: true, quotes: items, quoteCount: items.length })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('side-title', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        if (!isSafeId(body.sideChatId)) throw new Error('invalid sideChatId')
        const marker = readMarker(body.sideChatId)
        if (marker === null) throw new Error('unknown side chat')
        if (marker.fork !== true) throw new Error('side chat is not a fork')
        // `mode: 'llm'` is the round-complete flow. Without it (legacy callers,
        // old-title migration) the route stays deterministic and spends no tokens.
        const mode = body.mode === 'llm' ? 'llm' : 'deterministic'
        const round = await readSideChatRound(scoped, marker.sessionId)
        const questionFound = round.question.length > 0
        const answerFound = round.answer.length > 0
        const complete = round.complete === true
        let title = ''
        let source = 'none'
        if (questionFound) {
          if (mode === 'llm' && complete) {
            if (answerFound) {
              title = await generateSideChatTitle(scoped, marker.sessionId, round.session, marker.quotes, round)
              source = title.length > 0 ? 'llm' : 'fallback'
            } else {
              source = 'fallback'
            }
            if (title.length === 0) title = buildSideChatTitle(marker.quotes, round.question)
          } else if (mode === 'llm') {
            // The answer / turn end is not in the log yet: do not title a half round.
            source = 'pending'
          } else {
            title = buildSideChatTitle(marker.quotes, round.question)
            source = title.length > 0 ? 'deterministic' : 'none'
          }
        }
        sendJson(response, 200, { ok: true, title, questionFound, answerFound, complete, source })
      } catch (error) {
        sendJson(response, 400, { ok: false, error: messageOf(error) })
      }
    })

    route('touch', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      sendJson(response, 200, { ok: true, touched: touchSideChat(body.sideChatId) })
    })

    route('cleanup', async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' })
        response.end()
        return
      }
      if (!requireJson(request, response)) return
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (body === undefined) {
        sendJson(response, 400, { ok: false, error: 'invalid-body' })
        return
      }
      try {
        const outcome = cleanupSideChat(
          { sideChatId: body.sideChatId, sessionId: body.sessionId },
          { scoped, finalize: false },
        )
        // Best-effort list hygiene: drop a legacy archived id once its session is
        // deleted. Failing here never affects the cleanup result.
        if (outcome.sessionId !== null) {
          try {
            const registry = serviceOf(scoped, 'workspaceRegistry')
            if (registry !== undefined && registry !== null && typeof registry.unarchiveSession === 'function') {
              await registry.unarchiveSession(outcome.sessionId)
            }
          } catch {
            /* the archive set tolerates ids whose session is gone */
          }
        }
        scheduleCloseFinalize(scoped, outcome)
        sendJson(response, 200, {
          ok: true,
          sideChatId: outcome.sideChatId,
          sessionId: outcome.sessionId,
          removed: outcome.removed,
          failed: outcome.failed,
        })
      } catch (error) {
        sendJson(response, 500, { ok: false, error: messageOf(error) })
      }
    })
  })
}

/** Exposed for a future contract test without enabling the plugin. */
export const __testHooks = {
  inside,
  projectKey,
  encodeSegment,
  removeOwnedPath,
  cleanupSideChat,
  cleanupArchivedSideChats,
  archivedSideChatTargets,
  cleanupOpenSideChatsForShutdown,
  sweepSideChats,
  prepareSideChat,
  bindSideChat,
  touchSideChat,
  normalizeQuoteText,
  appendSideChatQuote,
  attachMainQuote,
  removeMainQuote,
  listMainQuotes,
  readMainQuoteState,
  handleMainQuoteTurnEvent,
  normalizeMainQuoteStore,
  buildSideChatTitle,
  sideChatRoundOfEvents,
  sideChatTitleInput,
  normalizeSideTitle,
  sideTitleFromOutput,
  firstQuestionOfEvents,
}
