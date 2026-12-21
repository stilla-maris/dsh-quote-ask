/**
 * dsh-quote-ask contract test (fork side-chat design).
 *
 * Covers the new fork-based host routes:
 *   main cwd -> prepare (side_chat/<id> folder) -> bind (fork child) ->
 *   quote context injection -> cleanup (folder + session artifacts).
 *
 * It also loads the client module with a minimal loader and checks that the
 * fork-side-chat UI extensions still register.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TMP_HOME = mkdtempSync(join(tmpdir(), 'dsh-quote-ask-test-'))
process.env.DSH_HOME = TMP_HOME
const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
const SIDE_ROOT = join(TMP_HOME, 'quote-ask')
const SESSIONS_ROOT = join(TMP_HOME, 'sessions')
const PROJCACHE_DIR = join(TMP_HOME, 'storages', 'session_projcache', 'sessions')
const MAIN_CWD = join(TMP_HOME, 'main-workspace')
const MAIN_SESSION_ID = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CHILD_SESSION_ID = 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
mkdirSync(MAIN_CWD, { recursive: true })

const liveSessions = new Map()
const injected = []
const promptSections = []
const logs = []

/* 1.2.9 — a small stand-in for DSH's permission services: events are the only
 * source of truth (as in DSH's projections) and appends are rejected while a
 * `session/event` publication is in flight, exactly like DSH's Session. */
const permissionSpecs = {
  'read-only': { sandbox: 'read-only', approval: 'ask' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
}
function permissionKnobs(session) {
  const knobs = { preset: null, sandbox: null, approval: null }
  for (const event of Array.isArray(session.events) ? session.events : []) {
    if (event.type === 'permission/preset') knobs.preset = event.data.preset
    else if (event.type === 'sandbox/mode') knobs.sandbox = event.data.mode
    else if (event.type === 'approval/policy') knobs.approval = event.data.policy
  }
  return knobs
}
function permissionDerive(knobs) {
  const sandbox = knobs.sandbox ?? 'workspace-write'
  const approval = knobs.approval ?? 'ask'
  if (knobs.preset !== null && permissionSpecs[knobs.preset] !== undefined
    && permissionSpecs[knobs.preset].sandbox === sandbox && permissionSpecs[knobs.preset].approval === approval) return knobs.preset
  for (const name of Object.keys(permissionSpecs)) {
    if (permissionSpecs[name].sandbox === sandbox && permissionSpecs[name].approval === approval) return name
  }
  return 'custom'
}
const permissionMocks = {
  permissionPresets: {
    set(session, name) {
      const spec = permissionSpecs[name]
      if (spec === undefined) throw new Error('unknown preset ' + name)
      const knobs = permissionKnobs(session)
      if (permissionDerive(knobs) !== name) session.append('permission/preset', { preset: name })
      if (spec.sandbox !== (knobs.sandbox ?? 'workspace-write')) session.append('sandbox/mode', { mode: spec.sandbox })
      if (spec.approval !== (knobs.approval ?? 'ask')) session.append('approval/policy', { policy: spec.approval })
    },
    current(session) { return permissionDerive(permissionKnobs(session)) },
  },
  sandboxPolicy: { overrideOf(session) { return permissionKnobs(session).sandbox ?? undefined } },
  approval: { overrideOf(session) { return permissionKnobs(session).approval ?? undefined } },
}
function makeSession(sessionId, cwd) {
  return {
    id: sessionId,
    header: { cwd },
    events: [],
    append(type, data) {
      if (this.publishing === true) throw new Error('session append cannot reenter while another append is being published')
      const event = { seq: this.events.length, type, data: JSON.parse(JSON.stringify(data)) }
      this.events.push(event)
      return event
    },
    ownEvents() { return this.events },
  }
}
/** Deliver newly appended events to the host's `session/event` listeners. */
function publishSessionEvents(targetListeners, session, fromIndex) {
  const callbacks = targetListeners.get('session/event') ?? []
  for (let index = fromIndex; index < session.events.length; index += 1) {
    session.publishing = true
    try {
      for (const callback of callbacks) callback(session, session.events[index])
    } finally {
      session.publishing = false
    }
  }
}

const llmState = { calls: [], chunks: [], fail: false, model: { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } } }

/** Configure the fake LLM stream for the next title call. */
function setLlmChunks(chunks) {
  llmState.calls = []
  llmState.chunks = chunks
  llmState.fail = false
}

function makeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body === undefined ? '' : String(body) },
  }
}

function makeReq(payload) {
  const listeners = { data: [], end: [] }
  const request = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    on(event, callback) {
      if (listeners[event] !== undefined) listeners[event].push(callback)
      return request
    },
  }
  setImmediate(() => {
    if (payload !== undefined) for (const callback of listeners.data) callback(Buffer.from(JSON.stringify(payload)))
    for (const callback of listeners.end) callback()
  })
  return request
}

function makeHostContext() {
  const routes = new Map()
  const listeners = new Map()
  const effects = new Map()
  const workspaceRegistry = {
    archivedSessionIds: [],
    async archiveSession() {},
    async unarchiveSession() {},
  }
  const scope = {
    on(event, callback) {
      const list = listeners.get(event) ?? []
      list.push(callback)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        const index = current.indexOf(callback)
        if (index >= 0) current.splice(index, 1)
      }
    },
    effect(callback, label) {
      if (String(label).includes('startup sweep')) return () => {}
      const disposer = callback()
      const stop = typeof disposer === 'function' ? disposer : () => {}
      effects.set(String(label), stop)
      return stop
    },
    inject(_deps, callback) { return callback(scope) },
    systemPrompt: {
      section(options) { promptSections.push(options); return () => {} },
      getSectionOrder() { throw new Error('custom sections pass a numeric order') },
    },
    get(service) {
      if (service === 'sessions') return { get: (sessionId) => liveSessions.get(sessionId) }
      if (service === 'sessionQuery') {
        return {
          async observeSession(sessionId) {
            const session = liveSessions.get(sessionId)
            if (session === undefined) throw new Error('session not found: ' + sessionId)
            return { header: session.header, events: session.events ?? [], [Symbol.dispose]() {} }
          },
        }
      }
      if (service === 'agents') {
        return {
          get(sessionId) {
            return injectedBySession.has(sessionId)
              ? injectedBySession.get(sessionId)
              : null
          },
        }
      }
      if (service === 'workspaceRegistry') {
        return workspaceRegistry
      }
      if (service === 'permissionPresets') return permissionMocks.permissionPresets
      if (service === 'sandboxPolicy') return permissionMocks.sandboxPolicy
      if (service === 'approval') return permissionMocks.approval
      if (service === 'llm') {
        return {
          async prepareCall(config, signal, configure) {
            const entry = { config }
            llmState.calls.push(entry)
            if (llmState.fail) throw new Error('llm unavailable')
            const controls = { ...config }
            delete controls.provider
            delete controls.model
            entry.controls = typeof configure === 'function' ? configure(controls, llmState.model) : controls
            entry.callConfig = { ...config, ...entry.controls }
            return {
              config: entry.callConfig,
              stream(options) {
                entry.options = options
                return (async function* () {
                  for (const chunk of llmState.chunks) yield chunk
                })()
              },
            }
          },
        }
      }
      return undefined
    },
    logger: { warn: (...args) => logs.push(args.join(' ')) },
    webServer: {
      register(options) {
        routes.set(options.path, options.handler)
        return () => {}
      },
    },
  }
  return { ctx: scope, routes, listeners, effects, workspaceRegistry }
}

const injectedBySession = new Map()
function makeAgent(sessionId) {
  const agent = {
    inject(message) {
      injected.push({ sessionId, message })
    },
    get session() { return liveSessions.get(sessionId) ?? null },
  }
  injectedBySession.set(sessionId, agent)
  return agent
}

async function callRoute(routes, endpoint, payload) {
  const handler = routes.get('/dsh-quote-ask/' + endpoint)
  assert.equal(typeof handler, 'function', 'missing route ' + endpoint)
  const response = makeRes()
  handler(makeReq(payload), response)
  const deadline = Date.now() + 3000
  while (response.status === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  let body = null
  try { body = JSON.parse(response.body) } catch { body = null }
  return { status: response.status, body }
}

function writeProjectionCache(sessionId, cwd) {
  mkdirSync(PROJCACHE_DIR, { recursive: true })
  writeFileSync(
    join(PROJCACHE_DIR, sessionId + '.json'),
    JSON.stringify({ version: 7, record: { identity: { formatVersion: 4, createdAt: 1, cwd, isSeeded: true, inheritedEventCount: 1 }, rows: {} } }, null, 2),
    'utf8',
  )
}

function sessionLogDirectory(sessionId, cwd, host) {
  const bucket = host.__testHooks.projectKey(cwd)
  const directory = join(SESSIONS_ROOT, bucket, host.__testHooks.encodeSegment(sessionId))
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'session.v4.jsonl.zstd'), 'fake', 'utf8')
  return directory
}

/** Poll a synchronous predicate while async host work (archive cleanup) settles. */
async function waitFor(predicate, message) {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(predicate(), message)
}

async function main() {
  const host = await import(pathToFileURL(join(PACKAGE_DIR, 'lib', 'index.js')).href)
  const hooks = host.__testHooks

  // Title synthesis: `<code keyword>相关<intent>`, e.g. getline相关举例.
  assert.equal(
    hooks.buildSideChatTitle([{ text: 'getline(cin, s) 这一行，一句话说清：从 cin 输入流一个字符一个字符往外拿。' }], '举个例子'),
    'getline相关举例',
    'quote code keyword + question intent',
  )
  assert.equal(
    hooks.buildSideChatTitle([{ text: 'vector 越界访问会崩' }], '为什么会报错'),
    'vector相关报错',
    'intent maps from the question',
  )
  assert.equal(
    hooks.buildSideChatTitle([], 'getline 怎么用'),
    'getline相关用法',
    'question alone can supply both keyword and intent',
  )
  assert.equal(hooks.normalizeQuoteText('  a\r\nb  '), 'a\nb')

  // 1.2.6 title helpers mirror DSH's main-title output, cleanup and bounds.
  assert.equal(hooks.sideTitleFromOutput('\n **getline 输入举例** \n这是解释'), 'getline 输入举例', 'first non-empty line, whole-line ** stripped')
  assert.equal(hooks.sideTitleFromOutput('*强调* 不是整行'), '*强调* 不是整行', 'inline emphasis is kept')
  assert.equal(hooks.normalizeSideTitle('A\u001b[31mB\u0007 C'), 'AB C', 'control sequences are cleaned')
  assert.ok(Buffer.byteLength(hooks.normalizeSideTitle('中'.repeat(100)), 'utf8') <= 80, 'title is capped at 80 UTF-8 bytes')
  assert.ok(Buffer.byteLength(hooks.sideChatTitleInput('引用'.repeat(3000), '问题'.repeat(3000), '回答'.repeat(3000)), 'utf8') <= 4096, 'title input is capped at 4096 bytes')
  const helperEvents = [
    { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '主对话里很久以前的问题' }] } },
    { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '继承回答' }] } } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'dsh-quote-ask' }, content: [{ type: 'text', text: '注入上下文' }] } },
    { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一问' }] } },
    { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '思考过程' }, { type: 'text', text: '第一段回答' }] } } },
    { seq: 5, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '插话追问' }] } },
    { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '最终回答' }] } } },
    { seq: 7, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 8, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二问' }] } },
    { seq: 9, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第二轮回答' }] } } },
  ]
  const helperRound = hooks.sideChatRoundOfEvents(helperEvents, 2)
  assert.equal(helperRound.question, '第一问', 'first own human question only')
  assert.equal(helperRound.answer, '第一段回答\n\n最终回答', 'assistant text until turn end; reasoning, steering text and round 2 excluded')
  assert.equal(helperRound.complete, true, 'turn end completes the round')
  assert.equal(hooks.sideChatRoundOfEvents(helperEvents.slice(0, 5), 2).complete, false, 'no turn end yet: incomplete')
  assert.equal(hooks.firstQuestionOfEvents(helperEvents, 2), '第一问', 'legacy question helper still works')
  assert.equal(hooks.buildSideChatTitle([], ''), '', 'no question means no fallback title')

  const { ctx, routes, listeners } = makeHostContext()
  host.apply(ctx)
  assert.equal(promptSections.length, 0, 'no system-prompt injection for side chats or main quotes')

  liveSessions.set(MAIN_SESSION_ID, makeSession(MAIN_SESSION_ID, MAIN_CWD))
  makeAgent(CHILD_SESSION_ID)

  // Main-conversation quotes travel through `agent/pre-step`, never through a
  // route: the pending queue is appended to the step's model-visible messages
  // and only then moved into the active turn.
  // 1.2.7 — the model gets the excerpt plus a short locating context; the
  // stored anchor (offsets, node key, full message) stays Host-side.
  const longBefore = 'BEFORE_FAR ' + '前'.repeat(500) + ' BEFORE_NEAR'
  const longAfter = 'AFTER_NEAR ' + '后'.repeat(500) + ' AFTER_FAR'
  const longMessageText = 'FULL_MESSAGE_HEAD ' + '整条消息原文'.repeat(1500) + ' FULL_MESSAGE_TAIL'
  const mainAttached = await callRoute(routes, 'attach-main-quote', {
    mainSessionId: MAIN_SESSION_ID,
    quote: 'csc x dx = ln|tan(x/2)| + C',
    anchor: {
      nodeKey: 'assistant-step:1:2',
      flowKind: 'assistant-step',
      turn: 1,
      charStart: 29304,
      charEnd: 29317,
      messageLength: 29893,
      before: longBefore,
      after: longAfter,
      messageText: longMessageText,
    },
  })
  assert.equal(mainAttached.status, 200, 'attach-main-quote status')
  assert.equal(mainAttached.body.quoteCount, 1, 'main quote queued as pending')

  const preStep = listeners.get('agent/pre-step') ?? []
  assert.equal(preStep.length, 1, 'exactly one pre-step consumer registered')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).pending.length, 1, 'quote sits in pending until a human turn')

  const mainAgent = { session: { id: MAIN_SESSION_ID } }
  const humanMessage = (text) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
  const question = humanMessage('这步怎么想到的')
  const stepDecision = (step) => preStep[0](
    { agent: mainAgent, turn: 1, step, signal: { aborted: false }, messages: [question] },
    async () => ({ kind: 'accept', messages: [question] }),
  )
  const firstStep = await stepDecision(1)
  assert.equal(firstStep.messages.length, 2, 'quote message appended to the request')
  const injectedQuote = firstStep.messages[1]
  assert.equal(injectedQuote.role, 'user', 'quote context is a user message')
  assert.equal(injectedQuote.source.kind, 'dsh-quote-ask', 'quote context is plugin-owned')
  const injectedText = injectedQuote.content[0].text
  assert.ok(injectedText.indexOf('csc x dx = ln|tan(x/2)| + C') >= 0, 'quote text reaches the model')
  assert.ok(injectedText.includes('BEFORE_NEAR'), 'the tail of the before context reaches the model')
  assert.ok(injectedText.includes('AFTER_NEAR'), 'the head of the after context reaches the model')
  assert.equal(injectedText.includes('BEFORE_FAR'), false, 'the far before context is clipped')
  assert.equal(injectedText.includes('AFTER_FAR'), false, 'the far after context is clipped')
  assert.ok(injectedText.includes('…'), 'clipped snippets carry an ellipsis')
  assert.ok(injectedText.includes('来源: assistant-step · 第 1 轮'), 'the short source line stays')
  assert.equal(injectedText.includes('FULL_MESSAGE_HEAD'), false, 'the full message text is not sent')
  assert.equal(injectedText.includes('整条消息原文'), false, 'the full message text is not sent')
  assert.equal(injectedText.includes('29304'), false, 'character offsets are not sent')
  assert.equal(injectedText.includes('29317'), false, 'character offsets are not sent')
  assert.equal(injectedText.includes('29893'), false, 'message length is not sent')
  assert.equal(injectedText.includes('assistant-step:1:2'), false, 'the node key is not sent')
  assert.equal(injectedText.includes('消息标识'), false, 'no message identifier block')
  assert.equal(injectedText.includes('字符偏移'), false, 'no character offset block')
  assert.equal(injectedText.includes('该消息完整文本'), false, 'no full message text block')
  assert.equal(injectedText.includes('anchor'), false, 'the footer no longer points at anchor details')
  assert.ok(injectedText.length < 800, 'the injected payload is much shorter than the stored anchor')
  assert.ok(injectedText.length < longMessageText.length / 10, 'the injected payload is far shorter than the full message text')
  // 1.2.12 — this request says this round's new quotes are the primary basis,
  // everything earlier is ordinary context, and the claim is scoped to its turn.
  assert.ok(injectedText.includes('本轮新增引用是本轮回答的主要依据'), 'main round instruction names the primary basis')
  assert.ok(injectedText.includes('此前所有引用块、对话与回答都只是普通上下文'), 'earlier quotes and answers are ordinary context')
  assert.ok(injectedText.includes('冲突时以本轮引用为准'), 'conflicts favour this round quotes')
  assert.ok(injectedText.includes('本轮新增引用共 1 条'), 'main round instruction carries the new count')
  assert.ok(injectedText.includes('只对第 1 轮有效'), 'main round instruction is scoped to payload.turn')
  const afterStepOne = await callRoute(routes, 'main-quotes-list', { mainSessionId: MAIN_SESSION_ID })
  assert.equal(afterStepOne.body.quotes.length, 1, 'quote stays listed for the active turn')

  const secondStep = await stepDecision(2)
  assert.equal(secondStep.messages.length, 1, 'later steps never inject the same quote twice')

  // The Host's own turn/end event consumes the active quotes (production path).
  const sessionEvents = listeners.get('session/event') ?? []
  assert.equal(sessionEvents.length, 1, 'turn bookkeeping listener registered')
  sessionEvents[0]({ id: MAIN_SESSION_ID }, { type: 'turn/end', data: { turn: 1 } })
  const afterTurnList = await callRoute(routes, 'main-quotes-list', { mainSessionId: MAIN_SESSION_ID })
  assert.equal(afterTurnList.body.quotes.length, 0, 'turn/end event clears the active quotes')

  const afterTurn = await callRoute(routes, 'end-main-quotes', { mainSessionId: MAIN_SESSION_ID })
  assert.equal(afterTurn.status, 200, 'end-main-quotes route stays available')

  // 1.2.12 — a human turn with no new main quote adds no priority instruction;
  // the earlier round's message was scoped to its own turn, so old quotes are
  // never passed off as this round's basis.
  const quietQuestion = humanMessage('没有新引用的追问')
  const quietStep = await preStep[0](
    { agent: mainAgent, turn: 8, step: 1, signal: { aborted: false }, messages: [quietQuestion] },
    async () => ({ kind: 'accept', messages: [quietQuestion] }),
  )
  assert.equal(quietStep.messages.length, 1, 'no new quote: no priority instruction is added')
  assert.equal(quietStep.messages[0], quietQuestion, 'no new quote: the question is delivered untouched')

  // 1.2.12 — a main quote deleted before the question no longer belongs to the round.
  const doomed = await callRoute(routes, 'attach-main-quote', { mainSessionId: MAIN_SESSION_ID, quote: '删掉就不算的主引用' })
  assert.equal(doomed.status, 200, 'doomed main quote attached')
  const doomedRemoved = await callRoute(routes, 'remove-main-quote', { mainSessionId: MAIN_SESSION_ID, quote: '删掉就不算的主引用' })
  assert.equal(doomedRemoved.status, 200, 'doomed main quote removed')
  assert.equal(doomedRemoved.body.quoteCount, 0, 'removing the pending main quote empties the round')
  const doomedQuestion = humanMessage('删完再问')
  const doomedStep = await preStep[0](
    { agent: mainAgent, turn: 10, step: 1, signal: { aborted: false }, messages: [doomedQuestion] },
    async () => ({ kind: 'accept', messages: [doomedQuestion] }),
  )
  assert.equal(doomedStep.messages.length, 1, 'a deleted main quote produces no round instruction')

  // 1.2.12 — several main quotes added in one round are one accumulated count
  // and one instruction that lists each of them.
  const multiA = await callRoute(routes, 'attach-main-quote', { mainSessionId: MAIN_SESSION_ID, quote: '多引用甲' })
  const multiB = await callRoute(routes, 'attach-main-quote', { mainSessionId: MAIN_SESSION_ID, quote: '多引用乙' })
  assert.equal(multiA.body.quoteCount, 1, 'first main quote of the round')
  assert.equal(multiB.body.quoteCount, 2, 'same-round main quotes accumulate')
  const multiQuestion = humanMessage('两条一起看')
  const multiStep = await preStep[0](
    { agent: mainAgent, turn: 9, step: 1, signal: { aborted: false }, messages: [multiQuestion] },
    async () => ({ kind: 'accept', messages: [multiQuestion] }),
  )
  const multiText = multiStep.messages[1].content[0].text
  assert.ok(multiText.includes('本轮新增引用共 2 条'), 'main round count accumulates same-round quotes')
  assert.ok(multiText.includes('多引用甲') && multiText.includes('多引用乙'), 'both same-round main quotes are in the instruction')
  sessionEvents[0]({ id: MAIN_SESSION_ID }, { type: 'turn/end', data: { turn: 9 } })

  // An aborted step must not consume the queue (R2): the quote stays pending so
  // the next real step can still deliver it.
  const abortAttached = await callRoute(routes, 'attach-main-quote', {
    mainSessionId: MAIN_SESSION_ID,
    quote: 'abort probe fragment',
  })
  assert.equal(abortAttached.status, 200, 'abort probe attached')
  const abortedStep = await preStep[0](
    { agent: mainAgent, turn: 2, step: 1, signal: { aborted: true }, messages: [question] },
    async () => ({ kind: 'accept', messages: [question] }),
  )
  assert.equal(abortedStep.messages.length, 1, 'aborted step leaves the messages untouched')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).pending.length, 1, 'aborted step keeps the queue')

  // A wake turn carries no direct human prompt, so it must not consume the
  // queue; the next real question still receives the held quote.
  const wakeMessage = { role: 'user', content: [{ type: 'text', text: 'subagent settled' }], source: { kind: 'subagent-settled' } }
  const wakeStep = await preStep[0](
    { agent: mainAgent, turn: 3, step: 1, signal: { aborted: false }, messages: [wakeMessage] },
    async () => ({ kind: 'accept', messages: [wakeMessage] }),
  )
  assert.equal(wakeStep.messages.length, 1, 'wake turn injects nothing')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).pending.length, 1, 'wake turn keeps the queue')

  const laterQuestion = humanMessage('这步怎么想到的')
  const humanStep = await preStep[0](
    { agent: mainAgent, turn: 4, step: 1, signal: { aborted: false }, messages: [laterQuestion] },
    async () => ({ kind: 'accept', messages: [laterQuestion] }),
  )
  assert.equal(humanStep.messages.length, 2, 'human turn receives the held quote')
  assert.equal(humanStep.messages[1].source.kind, 'dsh-quote-ask', 'held quote is delivered as plugin context')
  assert.ok(humanStep.messages[1].content[0].text.includes('没有捕获定位信息'), 'a null anchor gets the short fallback hint')
  const humanStepText = humanStep.messages[1].content[0].text
  assert.ok(humanStepText.includes('本轮新增引用共 1 条'), 'the next quoted turn reports only its own new quote')
  assert.ok(humanStepText.includes('abort probe fragment'), 'the held new quote reaches the model')
  assert.equal(humanStepText.includes('csc x dx'), false, 'an older quote is not re-listed as this round basis')
  assert.ok(humanStepText.includes('只对第 4 轮有效'), 'the new turn scopes its instruction to its own turn')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).pending.length, 0, 'human turn consumes the queue')

  // A payload without `messages` (or with an empty array) still delivers, because
  // the guard also reads the decision's own messages.
  const fallbackAttached = await callRoute(routes, 'attach-main-quote', {
    mainSessionId: MAIN_SESSION_ID,
    quote: 'fallback probe fragment',
  })
  assert.equal(fallbackAttached.status, 200, 'fallback probe attached')
  const fallbackQuestion = humanMessage('再问一句')
  const fallbackStep = await preStep[0](
    { agent: mainAgent, turn: 5, step: 1, signal: { aborted: false } },
    async () => ({ kind: 'accept', messages: [fallbackQuestion] }),
  )
  assert.equal(fallbackStep.messages.length, 2, 'missing payload.messages still delivers')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).pending.length, 0, 'fallback delivery consumes the queue')

  // An explicit empty `messages` array behaves exactly like a missing one.
  const emptyAttached = await callRoute(routes, 'attach-main-quote', {
    mainSessionId: MAIN_SESSION_ID,
    quote: 'empty payload probe',
  })
  assert.equal(emptyAttached.status, 200, 'empty payload probe attached')
  const emptyStep = await preStep[0](
    { agent: mainAgent, turn: 6, step: 1, signal: { aborted: false }, messages: [] },
    async () => ({ kind: 'accept', messages: [humanMessage('空数组也投递')] }),
  )
  assert.equal(emptyStep.messages.length, 2, 'empty payload.messages still delivers')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).pending.length, 0, 'empty payload delivery consumes the queue')

  // 1.2.7 — DSH 0.3 emits `agent/status` with the string `'idle' | 'running'`
  // (older hosts used boolean false). Only an idle signal clears active.
  const statusEvents = listeners.get('agent/status') ?? []
  assert.equal(statusEvents.length, 1, 'exactly one agent/status listener registered')
  const activeBeforeStatus = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.ok(activeBeforeStatus.active.length > 0, 'the earlier turn left active quotes to clear')
  assert.equal(activeBeforeStatus.turnActive, true, 'the active turn is marked before the idle signal')
  statusEvents[0]({ agent: mainAgent, status: 'running' })
  const afterRunningStatus = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.equal(afterRunningStatus.active.length, activeBeforeStatus.active.length, 'running status leaves active quotes untouched')
  assert.equal(afterRunningStatus.turnActive, true, 'running status keeps turnActive true')
  statusEvents[0]({ agent: mainAgent, status: 'idle' })
  const afterIdleStatus = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.equal(afterIdleStatus.active.length, 0, 'idle status clears the active quotes')
  assert.equal(afterIdleStatus.turnActive, false, 'idle status resets turnActive')

  // The legacy boolean false still means idle.
  const legacyIdleAttached = await callRoute(routes, 'attach-main-quote', {
    mainSessionId: MAIN_SESSION_ID,
    quote: 'legacy idle probe',
  })
  assert.equal(legacyIdleAttached.status, 200, 'legacy idle probe attached')
  const legacyIdleQuestion = humanMessage('legacy idle probe question')
  const legacyIdleStep = await preStep[0](
    { agent: mainAgent, turn: 7, step: 1, signal: { aborted: false }, messages: [legacyIdleQuestion] },
    async () => ({ kind: 'accept', messages: [legacyIdleQuestion] }),
  )
  assert.equal(legacyIdleStep.messages.length, 2, 'legacy idle probe delivered')
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).active.length, 1, 'legacy idle probe is active')
  statusEvents[0]({ agent: mainAgent, status: false })
  const afterLegacyFalse = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.equal(afterLegacyFalse.active.length, 0, 'legacy boolean false still clears active quotes')
  assert.equal(afterLegacyFalse.turnActive, false, 'legacy boolean false still resets turnActive')

  // 1.2.7 — pending main-conversation quotes survive a full DSH restart. The
  // startup normalisation keeps pending (normalised), clears active, resets
  // turnActive; the next human pre-step still consumes it, and active is never
  // delivered again.
  const mainQuoteStatePath = join(SIDE_ROOT, 'main-quotes', MAIN_SESSION_ID + '.json')
  mkdirSync(dirname(mainQuoteStatePath), { recursive: true })
  writeFileSync(mainQuoteStatePath, JSON.stringify({
    version: 1,
    active: [{ text: 'consumed in the previous process', anchor: null }],
    pending: [{
      text: 'pending survives the restart',
      anchor: { nodeKey: 'restart-node', flowKind: 'assistant-step', turn: 4, charStart: 0, charEnd: 5, before: '重启前的短上下文', after: '重启后的短上下文' },
    }],
    turnActive: true,
    updatedAt: '2026-12-16T00:00:00.000Z',
  }), 'utf8')
  const restarted = makeHostContext()
  host.apply(restarted.ctx)
  const restartedState = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.equal(restartedState.pending.length, 1, 'startup keeps pending quotes')
  assert.equal(restartedState.pending[0].text, 'pending survives the restart', 'the pending quote text is kept')
  assert.equal(restartedState.active.length, 0, 'startup clears the active turn')
  assert.equal(restartedState.turnActive, false, 'startup resets turnActive')
  const restartedRaw = JSON.parse(readFileSync(mainQuoteStatePath, 'utf8'))
  assert.equal(restartedRaw.version, 1, 'normalised state keeps the version field')
  assert.equal(typeof restartedRaw.updatedAt, 'string', 'normalised state keeps updatedAt')
  assert.equal(restartedRaw.active.length, 0, 'normalised file has no active quotes')
  assert.equal(restartedRaw.turnActive, false, 'normalised file has turnActive false')
  const restartedPreStep = restarted.listeners.get('agent/pre-step') ?? []
  assert.equal(restartedPreStep.length, 1, 'restarted host registers one pre-step consumer')
  const restartQuestion = humanMessage('重启后的真人提问')
  const restartStep = await restartedPreStep[0](
    { agent: mainAgent, turn: 1, step: 1, signal: { aborted: false }, messages: [restartQuestion] },
    async () => ({ kind: 'accept', messages: [restartQuestion] }),
  )
  assert.equal(restartStep.messages.length, 2, 'the restarted host delivers pending on the next human step')
  assert.ok(restartStep.messages[1].content[0].text.includes('pending survives the restart'), 'the restored pending quote reaches the model')
  assert.ok(restartStep.messages[1].content[0].text.includes('重启前的短上下文') && restartStep.messages[1].content[0].text.includes('重启后的短上下文'), 'the restored quote keeps its short locating context')
  const afterRestartStep = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.equal(afterRestartStep.pending.length, 0, 'the restarted consumer drains pending')
  assert.equal(afterRestartStep.active.length, 1, 'the delivered quote becomes active')
  restarted.listeners.get('session/event')[0]({ id: MAIN_SESSION_ID }, { type: 'turn/end', data: { turn: 1 } })
  assert.equal(hooks.readMainQuoteState(MAIN_SESSION_ID).active.length, 0, 'turn end clears the restarted active quote')
  assert.equal(existsSync(mainQuoteStatePath), false, 'the empty state file is removed')

  // A state file whose pending is empty is removed by the normalisation.
  writeFileSync(mainQuoteStatePath, JSON.stringify({
    version: 1,
    active: [{ text: 'stale active only', anchor: null }],
    pending: [],
    turnActive: true,
    updatedAt: '2026-12-16T00:00:00.000Z',
  }), 'utf8')
  hooks.normalizeMainQuoteStore()
  assert.equal(existsSync(mainQuoteStatePath), false, 'normalisation deletes a state file with no pending quotes')

  // Disposing the plugin at shutdown must not delete pending quotes either.
  writeFileSync(mainQuoteStatePath, JSON.stringify({
    version: 1,
    active: [{ text: 'active at shutdown', anchor: null }],
    pending: [{ text: 'pending over shutdown', anchor: null }],
    turnActive: true,
    updatedAt: '2026-12-16T00:00:00.000Z',
  }), 'utf8')
  const shutdownCleanup = restarted.effects.get('quote-ask: shutdown cleanup')
  assert.equal(typeof shutdownCleanup, 'function', 'shutdown disposer captured')
  shutdownCleanup()
  const afterShutdown = hooks.readMainQuoteState(MAIN_SESSION_ID)
  assert.deepEqual(afterShutdown.pending.map((item) => item.text), ['pending over shutdown'], 'shutdown keeps pending quotes on disk')
  assert.equal(afterShutdown.active.length, 0, 'shutdown normalisation clears the active turn')
  assert.equal(afterShutdown.turnActive, false, 'shutdown normalisation resets turnActive')
  hooks.removeMainQuote(MAIN_SESSION_ID, 'pending over shutdown', null)
  assert.equal(existsSync(mainQuoteStatePath), false, 'shutdown probe state cleaned up')


  const sideChatId = '22222222-2222-4222-8222-222222222222'
  const prepared = await callRoute(routes, 'prepare', {
    sideChatId,
    mainSessionId: MAIN_SESSION_ID,
    quote: '被引用的关键片段',
    anchor: {
      nodeKey: 'assistant-step:3:1',
      flowKind: 'assistant-step',
      turn: 2,
      charStart: 12,
      charEnd: 20,
      messageLength: 400,
      before: '引用前面的原文。',
      after: '引用后面的原文。',
      messageText: '这是被引用的完整消息文本：用户选中的关键片段出现在这里。',
    },
  })
  assert.equal(prepared.status, 200, 'prepare status')
  assert.equal(prepared.body.ok, true)
  const workspace = join(MAIN_CWD, 'side_chat', sideChatId)
  assert.equal(prepared.body.dir, workspace, 'prepare returns the side_chat folder')
  assert.equal(existsSync(workspace), true, 'side_chat folder created')
  assert.equal(existsSync(join(SIDE_ROOT, sideChatId, 'context.md')), false, 'no legacy context file')

  const marker = JSON.parse(readFileSync(join(SIDE_ROOT, sideChatId, 'marker.json'), 'utf8'))
  assert.equal(marker.version, 5, 'fork marker version')
  assert.equal(marker.fork, true, 'marker is fork')
  assert.equal(marker.cwd, MAIN_CWD, 'fork keeps the main cwd')
  assert.equal(marker.sideDir, workspace, 'marker records the output folder')
  assert.equal(marker.quotes.length, 1, 'marker keeps the initial quote')
  assert.equal(marker.quotes[0].anchor.charStart, 12, 'marker keeps the anchor')
  assert.deepEqual(marker.roundConsumed, [], 'the initial quote is new in the first round (1.2.12)')

  liveSessions.set(CHILD_SESSION_ID, makeSession(CHILD_SESSION_ID, MAIN_CWD))
  writeProjectionCache(CHILD_SESSION_ID, MAIN_CWD)
  const logDirectory = sessionLogDirectory(CHILD_SESSION_ID, MAIN_CWD, host)
  const bind = await callRoute(routes, 'bind', { sideChatId, sessionId: CHILD_SESSION_ID })
  assert.equal(bind.status, 200, 'bind status')
  assert.equal(bind.body.ok, true)
  const childInjections = injected.filter((item) => item.sessionId === CHILD_SESSION_ID)
  assert.equal(childInjections.length, 2, 'workspace + quote context injected')
  const boundaryText = childInjections[0].message.content[0].text
  assert.ok(boundaryText.includes('仅可查看') && boundaryText.includes('read-only'), '1.2.9 read-only boundary injected')
  assert.ok(boundaryText.includes('不能新建、修改、删除或移动文件'), 'the boundary forbids file mutations')
  assert.ok(boundaryText.includes('不要申请 sandbox 升级'), 'the boundary forbids escalation requests')
  assert.equal(boundaryText.includes('所有新建文件'), false, 'the old write-to-side_chat instruction is gone')
  assert.equal(boundaryText.includes(workspace), false, 'the model is no longer told to write under side_chat')
  const sideQuoteText = childInjections[1].message.content[0].text
  assert.ok(sideQuoteText.includes('紧邻选区的节选前后文'), 'minimal locating context injected')
  assert.ok(sideQuoteText.includes('被引用的关键片段'), 'quote injected')
  assert.ok(sideQuoteText.includes('引用前面的原文。'), 'short before context injected')
  assert.ok(sideQuoteText.includes('引用后面的原文。'), 'short after context injected')
  assert.equal(sideQuoteText.includes('这是被引用的完整消息文本'), false, 'the full message text is not sent')
  assert.equal(sideQuoteText.includes('assistant-step:3:1'), false, 'the node key is not sent')
  assert.equal(sideQuoteText.includes('字符偏移'), false, 'character offsets are not sent')
  assert.equal(sideQuoteText.includes('消息标识'), false, 'the message identifier is not sent')
  assert.equal(childInjections[1].message.source.kind, 'dsh-quote-ask', 'context source is plugin-owned')

  // 1.2.9 — bind pins the fork child to read-only + approval never before any
  // user question. The main conversation keeps its own permission mode.
  const childLocked = liveSessions.get(CHILD_SESSION_ID)
  const childPermissionEvents = childLocked.events
    .filter((event) => event.type === 'permission/preset' || event.type === 'sandbox/mode' || event.type === 'approval/policy')
    .map((event) => event.type + ':' + JSON.stringify(event.data))
  assert.deepEqual(childPermissionEvents, [
    'permission/preset:{"preset":"read-only"}',
    'sandbox/mode:{"mode":"read-only"}',
    'approval/policy:{"policy":"never"}',
  ], 'bind records permission/preset=read-only, sandbox/mode=read-only, approval/policy=never')
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(childLocked), 'read-only', 'child sandbox override is read-only')
  assert.equal(permissionMocks.approval.overrideOf(childLocked), 'never', 'child approval policy is never, so a sandbox_permissions escalation is rejected deterministically')
  assert.equal(permissionMocks.permissionPresets.current(childLocked), 'custom', 'read-only + never is not a preset bundle (the side chat hides the preset picker)')
  const mainSessionForLock = liveSessions.get(MAIN_SESSION_ID)
  assert.equal(mainSessionForLock.events.length, 0, 'bind never writes any permission event to the main session')

  // A /permission switch in the main conversation goes through untouched.
  permissionMocks.permissionPresets.set(mainSessionForLock, 'danger-full-access')
  publishSessionEvents(listeners, mainSessionForLock, 0)
  await Promise.resolve()
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(mainSessionForLock), 'danger-full-access', 'the main /permission switch stays in effect')
  assert.equal(permissionMocks.approval.overrideOf(mainSessionForLock), 'never', 'the main approval policy follows its own preset')
  assert.equal(mainSessionForLock.events.some((event) => event.type === 'sandbox/mode' && event.data.mode === 'read-only'), false, 'the lock never adds a read-only event to the main session')

  // /permission workspace-write inside a side chat: DSH appends its three knob
  // events; the Host reverts them from a microtask (DSH forbids re-entrant
  // appends while a session event is being published).
  const switchStart = childLocked.events.length
  permissionMocks.permissionPresets.set(childLocked, 'workspace-write')
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(childLocked), 'workspace-write', 'the simulated /permission widened the sandbox')
  publishSessionEvents(listeners, childLocked, switchStart)
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(childLocked), 'workspace-write', 'the listener did not append synchronously inside the event publication')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(childLocked), 'read-only', '/permission workspace-write is pulled back to read-only')
  assert.equal(permissionMocks.approval.overrideOf(childLocked), 'never', 'approval policy is pulled back to never')
  assert.equal(childLocked.events.at(-1).type, 'approval/policy', 'the correction ends with approval/policy=never')
  assert.equal(childLocked.events.at(-1).data.policy, 'never')

  // /permission read-only in a locked side chat would ask for approval=ask;
  // it is pulled back to never without touching the sandbox.
  const readOnlyStart = childLocked.events.length
  permissionMocks.permissionPresets.set(childLocked, 'read-only')
  publishSessionEvents(listeners, childLocked, readOnlyStart)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(childLocked), 'read-only', 'sandbox stays read-only')
  assert.equal(permissionMocks.approval.overrideOf(childLocked), 'never', '/permission read-only cannot re-enable approval prompts in a side chat')

  // A raw sandbox/mode switch (no /permission) is also pulled back.
  const rawStart = childLocked.events.length
  childLocked.append('sandbox/mode', { mode: 'danger-full-access' })
  publishSessionEvents(listeners, childLocked, rawStart)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(childLocked), 'read-only', 'a raw sandbox/mode event is pulled back to read-only')
  assert.equal(permissionMocks.approval.overrideOf(childLocked), 'never', 'approval stays never after a raw sandbox event')

  // 1.2.9 — if the read-only lock cannot be applied, bind fails closed: the
  // marker stays prepared, no context is injected and no tab is opened.
  const failedId = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'
  const failedChild = 'session-b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1'
  const failedPrepared = await callRoute(routes, 'prepare', { sideChatId: failedId, mainSessionId: MAIN_SESSION_ID, quote: '' })
  assert.equal(failedPrepared.status, 200, 'fail-closed probe prepared')
  liveSessions.set(failedChild, makeSession(failedChild, MAIN_CWD))
  makeAgent(failedChild)
  writeProjectionCache(failedChild, MAIN_CWD)
  const originalSetForBind = permissionMocks.permissionPresets.set
  permissionMocks.permissionPresets.set = () => { throw new Error('permission service unavailable') }
  let failedBind
  try {
    failedBind = await callRoute(routes, 'bind', { sideChatId: failedId, sessionId: failedChild })
  } finally {
    permissionMocks.permissionPresets.set = originalSetForBind
  }
  assert.equal(failedBind.status, 400, 'bind fails closed when the read-only lock cannot be applied')
  assert.ok(failedBind.body.error.includes('read-only'), 'the bind error names the read-only lock')
  assert.equal(JSON.parse(readFileSync(join(SIDE_ROOT, failedId, 'marker.json'), 'utf8')).status, 'prepared', 'a failed lock leaves the marker prepared, not open')
  assert.equal(injected.filter((item) => item.sessionId === failedChild).length, 0, 'no context is injected when the lock fails')

  const appended = await callRoute(routes, 'append-quote', { sideChatId, quote: '第二条引用片段' })
  assert.equal(appended.status, 200, 'append-quote status')
  assert.equal(appended.body.quoteCount, 2, 'second quote stored')
  assert.equal(appended.body.roundAddedCount, 2, 'initial quote + append before the first question are both this round new')
  assert.equal(injected.filter((item) => item.sessionId === CHILD_SESSION_ID).length, 3, 'new quote injected as context')
  assert.equal(existsSync(join(SIDE_ROOT, sideChatId, 'context.md')), false, 'append never writes context.md')

  // Side-chat title: derived from the quote plus the first real question, and
  // never from inherited main-conversation events or injected context messages.
  const childSession = liveSessions.get(CHILD_SESSION_ID)
  childSession.inheritedEventCount = 5
  childSession.snapshotEvents = () => [
    { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '主对话里很久以前的问题' }] } },
    { seq: 6, type: 'user/message', data: { source: { kind: 'dsh-quote-ask' }, content: [{ type: 'text', text: '[dsh-quote-ask] 本侧聊的文件目录是：D:/x' }] } },
    { seq: 7, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '举个例子说明一下' }] } },
  ]
  const purposeTitle = await callRoute(routes, 'side-title', { sideChatId })
  assert.equal(purposeTitle.status, 200, 'side-title status')
  assert.equal(purposeTitle.body.questionFound, true, 'side-title sees the first question')
  assert.equal(purposeTitle.body.title, '被引用的关键片段相关举例', 'title merges quote topic with the question intent')
  assert.equal(purposeTitle.body.title.indexOf('侧聊'), -1, 'purpose title drops the 侧聊· prefix')

  // 1.2.6 — the title is a model call on the side chat's own route, and only
  // after the first round's answer has ended (a question alone is not enough).
  childSession.requestHeader = () => ({ config: { provider: 'deepseek-official', model: 'deepseek-flash' } })
  const questionOnly = await callRoute(routes, 'side-title', { sideChatId, mode: 'llm' })
  assert.equal(questionOnly.body.title, '', 'no title before the round completes')
  assert.equal(questionOnly.body.questionFound, true)
  assert.equal(questionOnly.body.complete, false)
  assert.equal(questionOnly.body.source, 'pending')
  assert.equal(llmState.calls.length, 0, 'a question alone never calls the model')
  childSession.snapshotEvents = () => [
    { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '主对话里很久以前的问题' }] } },
    { seq: 6, type: 'user/message', data: { source: { kind: 'dsh-quote-ask' }, content: [{ type: 'text', text: '[dsh-quote-ask] 本侧聊的文件目录是：D:/x' }] } },
    { seq: 7, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '举个例子说明一下' }] } },
    { seq: 8, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '内部思考' }, { type: 'text', text: '这是第一轮回答。' }] } } },
    { seq: 9, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  setLlmChunks([
    { type: 'text-delta', index: 0, text: '**getline 输入举例**\n第二行解释' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const llmTitle = await callRoute(routes, 'side-title', { sideChatId, mode: 'llm' })
  assert.equal(llmTitle.status, 200)
  assert.equal(llmTitle.body.title, 'getline 输入举例', 'model title parsed: first line, ** stripped')
  assert.equal(llmTitle.body.source, 'llm')
  assert.equal(llmState.calls.length, 1, 'one model call; the success path has no deterministic second title')
  const titled = llmState.calls[0]
  assert.equal(titled.config.provider, 'deepseek-official', 'route provider from session.requestHeader()')
  assert.equal(titled.config.model, 'deepseek-flash', 'route model from session.requestHeader()')
  assert.equal(titled.config.maxTokens, 4096, 'output cap matches the DSH main-title policy')
  assert.equal(titled.callConfig.reasoningEffort, 'low', 'lowest reasoning effort selected')
  assert.equal(titled.options.purpose, 'session-title', 'same purpose as DSH title requests')
  assert.equal(titled.options.sessionId, CHILD_SESSION_ID)
  assert.equal(titled.options.signal instanceof AbortSignal, true, 'model call receives an abortable signal')
  assert.ok(titled.options.system.includes('Return only the title on one line'), 'one-line system prompt')
  assert.ok(titled.options.system.includes('5 words') && titled.options.system.includes('10 CJK characters') && titled.options.system.includes('No code is allowed'), 'same length targets and plain-title style as the DSH main title')
  const modelInput = titled.options.messages[0].content[0].text
  assert.ok(modelInput.includes('"question":"举个例子说明一下"'), 'first question is in the input')
  assert.ok(modelInput.includes('这是第一轮回答'), 'assistant answer is in the input')
  assert.ok(!modelInput.includes('主对话里很久以前的问题'), 'inherited main history is excluded')
  assert.ok(!modelInput.includes('内部思考'), 'assistant reasoning is excluded')
  assert.ok(Buffer.byteLength(modelInput, 'utf8') <= 4096, 'model input stays within 4096 bytes')
  // Empty / non-stop / failing output falls back to the deterministic builder.
  setLlmChunks([{ type: 'text-delta', index: 0, text: '  \n ' }, { type: 'finish', reason: { kind: 'stop' } }])
  const emptyOut = await callRoute(routes, 'side-title', { sideChatId, mode: 'llm' })
  assert.equal(emptyOut.body.title, '被引用的关键片段相关举例', 'empty model output -> deterministic fallback')
  assert.equal(emptyOut.body.source, 'fallback')
  setLlmChunks([{ type: 'text-delta', index: 0, text: '半截' }, { type: 'finish', reason: { kind: 'max-tokens' } }])
  const cutOut = await callRoute(routes, 'side-title', { sideChatId, mode: 'llm' })
  assert.equal(cutOut.body.title, '被引用的关键片段相关举例', 'max-tokens is a failure -> fallback')
  setLlmChunks([])
  llmState.fail = true
  const failedOut = await callRoute(routes, 'side-title', { sideChatId, mode: 'llm' })
  assert.equal(failedOut.body.title, '被引用的关键片段相关举例', 'prepareCall failure -> fallback')
  llmState.fail = false
  // Without mode (old callers, migration) the route is deterministic and never calls the model.
  setLlmChunks([{ type: 'text-delta', index: 0, text: '不该用' }, { type: 'finish', reason: { kind: 'stop' } }])
  const deterministicOnly = await callRoute(routes, 'side-title', { sideChatId })
  assert.equal(deterministicOnly.body.title, '被引用的关键片段相关举例', 'no mode = deterministic (migration) path')
  assert.equal(deterministicOnly.body.source, 'deterministic')
  assert.equal(llmState.calls.length, 0, 'no mode never calls the model')
  // No logged session route: skip the model and fall back.
  childSession.requestHeader = () => undefined
  setLlmChunks([{ type: 'text-delta', index: 0, text: '不该用' }, { type: 'finish', reason: { kind: 'stop' } }])
  const noRoute = await callRoute(routes, 'side-title', { sideChatId, mode: 'llm' })
  assert.equal(noRoute.body.title, '被引用的关键片段相关举例', 'no logged route -> fallback')
  assert.equal(llmState.calls.length, 0, 'no route never calls the model')
  childSession.requestHeader = () => ({ config: { provider: 'deepseek-official', model: 'deepseek-flash' } })

  const removed = await callRoute(routes, 'remove-quote', { sideChatId, quote: '第二条引用片段' })
  assert.equal(removed.status, 200, 'remove-quote status')
  assert.equal(removed.body.quoteCount, 1, 'quote removed from marker')
  assert.equal(removed.body.roundAddedCount, 1, 'removing a first-round quote drops it from the round count')

  // 1.2.12 — side-chat round priority. Initial + pre-question quotes are new;
  // a question consumes them; later additions are the next round's new quotes.
  const sideQuestion = (text) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
  const sideStep = async (text, turn) => {
    const question = sideQuestion(text)
    return preStep[0](
      { agent: { session: childLocked }, turn, step: 1, signal: { aborted: false }, messages: [question] },
      async () => ({ kind: 'accept', messages: [question] }),
    )
  }
  const sideMarkerNow = () => JSON.parse(readFileSync(join(SIDE_ROOT, sideChatId, 'marker.json'), 'utf8'))

  const initialRound = await sideStep('先按这条引用讲', 2)
  assert.equal(initialRound.messages.length, 2, 'side question gets one round instruction')
  assert.equal(initialRound.messages[1].source.kind, 'dsh-quote-ask', 'side round instruction is plugin context')
  const initialRoundText = initialRound.messages[1].content[0].text
  assert.ok(initialRoundText.includes('本轮新增引用是本轮回答的主要依据'), 'side round instruction names the primary basis')
  assert.ok(initialRoundText.includes('此前所有引用块、对话与回答都只是普通上下文'), 'side earlier quotes/answers are ordinary context')
  assert.ok(initialRoundText.includes('冲突时以本轮引用为准'), 'side conflicts favour this round quotes')
  assert.ok(initialRoundText.includes('本轮新增引用共 1 条'), 'the initial quote is the first round new quote')
  assert.ok(initialRoundText.includes('被引用的关键片段'), 'the first round instruction repeats the new quote text')
  assert.ok(initialRoundText.includes('紧邻选区的节选前后文'), 'the round instruction keeps the locating context')
  assert.ok(initialRoundText.includes('只对第 2 轮有效'), 'side round instruction is scoped to payload.turn')
  assert.equal(initialRoundText.includes('第二条引用片段'), false, 'a removed quote is not in the round instruction')
  assert.equal(sideMarkerNow().roundConsumed.length, 1, 'the question consumes the first round quotes')

  const noNewRound = await sideStep('这一问没有新引用', 3)
  assert.equal(noNewRound.messages.length, 2, 'a no-new side question still gets one note')
  const noNewRoundText = noNewRound.messages[1].content[0].text
  assert.ok(noNewRoundText.includes('本轮没有新增引用'), 'a no-new round says so explicitly')
  assert.ok(noNewRoundText.includes('不要把旧引用当作本轮回答的主要依据'), 'a no-new round does not present old quotes as primary')
  assert.equal(noNewRoundText.includes('本轮新增引用共'), false, 'a no-new round reports no quote count')
  assert.equal(noNewRoundText.includes('被引用的关键片段'), false, 'a no-new round does not re-list old quotes')

  const roundAppendOne = await callRoute(routes, 'append-quote', { sideChatId, quote: '这一轮新加的第一条' })
  assert.equal(roundAppendOne.status, 200, 'round append status')
  assert.equal(roundAppendOne.body.quoteCount, 2, 'quoteCount stays the total')
  assert.equal(roundAppendOne.body.roundAddedCount, 1, 'after a question the round count starts at 1')
  const roundAppendTwo = await callRoute(routes, 'append-quote', { sideChatId, quote: '同一轮再加一条' })
  assert.equal(roundAppendTwo.body.quoteCount, 3, 'quoteCount keeps counting the total')
  assert.equal(roundAppendTwo.body.roundAddedCount, 2, 'same-round additions accumulate')
  const roundRemoveNew = await callRoute(routes, 'remove-quote', { sideChatId, quote: '同一轮再加一条' })
  assert.equal(roundRemoveNew.body.quoteCount, 2, 'removing a new quote reduces the total')
  assert.equal(roundRemoveNew.body.roundAddedCount, 1, 'removing a this-round quote drops it from the round count')

  const secondRound = await sideStep('只看这一轮新加的', 4)
  const secondRoundText = secondRound.messages[1].content[0].text
  assert.ok(secondRoundText.includes('本轮新增引用共 1 条'), 'the next quoted round counts only its own new quote')
  assert.ok(secondRoundText.includes('这一轮新加的第一条'), 'the new quote text reaches the model')
  assert.ok(secondRoundText.includes('只对第 4 轮有效'), 'the next round instruction is scoped to its own turn')
  assert.equal(secondRoundText.includes('被引用的关键片段'), false, 'an old quote is not re-listed as this round basis')
  assert.equal(secondRoundText.includes('同一轮再加一条'), false, 'a removed new quote is not in the instruction')

  const nextAppend = await callRoute(routes, 'append-quote', { sideChatId, quote: '下一轮补的引用' })
  assert.equal(nextAppend.body.roundAddedCount, 1, 'a fresh round after consumption starts from 1 again')
  const thirdRound = await sideStep('再问下一轮', 5)
  assert.ok(thirdRound.messages[1].content[0].text.includes('下一轮补的引用'), 'the newly added quote is the next round new quote')
  assert.ok(thirdRound.messages[1].content[0].text.includes('本轮新增引用共 1 条'), 'the next round has exactly one new quote')

  const addThenDrop = await callRoute(routes, 'append-quote', { sideChatId, quote: '加了又删的引用' })
  assert.equal(addThenDrop.body.roundAddedCount, 1, 'a new quote is counted before it is deleted')
  const dropOnlyNew = await callRoute(routes, 'remove-quote', { sideChatId, quote: '加了又删的引用' })
  assert.equal(dropOnlyNew.body.roundAddedCount, 0, 'deleting the only new quote leaves zero new quotes')
  const afterDropRound = await sideStep('删掉新引用后再问', 6)
  const afterDropText = afterDropRound.messages[1].content[0].text
  assert.ok(afterDropText.includes('本轮没有新增引用'), 'a round whose new quote was deleted reports no new quotes')

  const cleaned = await callRoute(routes, 'cleanup', { sideChatId, sessionId: CHILD_SESSION_ID })
  assert.equal(cleaned.status, 200, 'cleanup status')
  assert.deepEqual(cleaned.body.failed, [], 'cleanup has no failures')
  assert.equal(existsSync(workspace), false, 'side_chat folder removed')
  assert.equal(existsSync(join(SIDE_ROOT, sideChatId)), false, 'marker folder removed')
  assert.equal(existsSync(logDirectory), false, 'child session log removed')
  assert.equal(existsSync(join(PROJCACHE_DIR, CHILD_SESSION_ID + '.json')), false, 'child cache removed')
  assert.equal(existsSync(MAIN_CWD), true, 'main workspace untouched')

  // 1.2.12 — a pre-1.2.12 marker has no roundConsumed: its stored quotes are
  // old context, only quotes appended after the upgrade are new this round.
  const legacyQuoteId = '91919191-9191-4191-8191-919191919191'
  const legacyQuoteChild = 'session-91919191-9191-4191-8191-919191919191'
  mkdirSync(join(SIDE_ROOT, legacyQuoteId), { recursive: true })
  writeFileSync(join(SIDE_ROOT, legacyQuoteId, 'marker.json'), JSON.stringify({
    version: 5, fork: true, sideChatId: legacyQuoteId, mainSessionId: MAIN_SESSION_ID, sessionId: legacyQuoteChild,
    cwd: MAIN_CWD, sourceCwd: MAIN_CWD, sideDir: join(MAIN_CWD, 'side_chat', legacyQuoteId),
    quotes: [{ text: '旧版留下的引用', anchor: null }], retiredQuotes: [], status: 'open', ownershipVerified: true,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }), 'utf8')
  const legacyQuoteSession = makeSession(legacyQuoteChild, MAIN_CWD)
  liveSessions.set(legacyQuoteChild, legacyQuoteSession)
  makeAgent(legacyQuoteChild)
  const legacyAppend = await callRoute(routes, 'append-quote', { sideChatId: legacyQuoteId, quote: '升级后新加的引用' })
  assert.equal(legacyAppend.body.quoteCount, 2, 'legacy marker keeps its old quote plus the new one')
  assert.equal(legacyAppend.body.roundAddedCount, 1, 'only the post-upgrade quote is new in a legacy marker')
  const legacyQuestion = sideQuestion('旧侧聊升级后的第一问')
  const legacyStep = await preStep[0](
    { agent: { session: legacyQuoteSession }, turn: 1, step: 1, signal: { aborted: false }, messages: [legacyQuestion] },
    async () => ({ kind: 'accept', messages: [legacyQuestion] }),
  )
  const legacyRoundText = legacyStep.messages[1].content[0].text
  assert.ok(legacyRoundText.includes('本轮新增引用共 1 条'), 'a legacy marker reports only the new quote')
  assert.ok(legacyRoundText.includes('升级后新加的引用'), 'the post-upgrade quote is the legacy round new quote')
  assert.equal(legacyRoundText.includes('旧版留下的引用'), false, 'a legacy old quote is not re-listed as new')

  // New open fork side chats survive a DSH restart; closed ones do not.
  const liveId = '33333333-3333-4333-8333-333333333333'
  const liveChild = 'session-cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const livePrepared = await callRoute(routes, 'prepare', { sideChatId: liveId, mainSessionId: MAIN_SESSION_ID, quote: '' })
  assert.equal(livePrepared.status, 200, 'blank fork prepare')
  liveSessions.set(liveChild, makeSession(liveChild, MAIN_CWD))
  makeAgent(liveChild)
  writeProjectionCache(liveChild, MAIN_CWD)
  const liveBind = await callRoute(routes, 'bind', { sideChatId: liveId, sessionId: liveChild })
  assert.equal(liveBind.status, 200, 'blank fork bind')
  hooks.sweepSideChats({ logger: { warn: (...args) => logs.push(args.join(' ')) } }, { bootAt: Date.now() + 1000 })
  assert.equal(existsSync(join(MAIN_CWD, 'side_chat', liveId)), true, 'open fork survives restart sweep')

  // 1.2.9 — open fork side chats left by an earlier release are locked too:
  // at startup when their session is already live, and on agent/created when a
  // lazy session is resumed after the restart. The main conversation is untouched.
  const oldLiveId = '66666666-6666-4666-8666-666666666666'
  const oldLiveSessionId = 'session-77777777-7777-4777-8777-777777777777'
  const oldLazyId = '88888888-8888-4888-8888-888888888888'
  const oldLazySessionId = 'session-99999999-9999-4999-8999-999999999999'
  function writeOldOpenMarker(sideChatId, sessionId) {
    mkdirSync(join(SIDE_ROOT, sideChatId), { recursive: true })
    writeFileSync(join(SIDE_ROOT, sideChatId, 'marker.json'), JSON.stringify({
      version: 5, fork: true, sideChatId, mainSessionId: MAIN_SESSION_ID, sessionId,
      cwd: MAIN_CWD, sourceCwd: MAIN_CWD, sideDir: join(MAIN_CWD, 'side_chat', sideChatId),
      quotes: [], retiredQuotes: [], status: 'open', ownershipVerified: true,
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
    }), 'utf8')
  }
  function seedOldPermissions(session) {
    session.append('permission/preset', { preset: 'workspace-write' })
    session.append('sandbox/mode', { mode: 'workspace-write' })
    session.append('approval/policy', { policy: 'ask' })
  }
  writeOldOpenMarker(oldLiveId, oldLiveSessionId)
  writeOldOpenMarker(oldLazyId, oldLazySessionId)
  const oldLiveSession = makeSession(oldLiveSessionId, MAIN_CWD)
  seedOldPermissions(oldLiveSession)
  liveSessions.set(oldLiveSessionId, oldLiveSession)
  const oldBoot = makeHostContext()
  host.apply(oldBoot.ctx)
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(oldLiveSession), 'read-only', 'startup lock: old open side chat with a live session becomes read-only')
  assert.equal(permissionMocks.approval.overrideOf(oldLiveSession), 'never', 'startup lock: old open side chat approval policy becomes never')
  assert.equal(permissionMocks.permissionPresets.current(oldLiveSession), 'custom', 'old locked side chat is read-only + never')
  const createdListeners = oldBoot.listeners.get('agent/created') ?? []
  assert.equal(createdListeners.length, 1, 'one agent/created lock listener registered')

  // Lazy resume: the session is not live at boot; agent/created locks it.
  const oldLazySession = makeSession(oldLazySessionId, MAIN_CWD)
  seedOldPermissions(oldLazySession)
  liveSessions.set(oldLazySessionId, oldLazySession)
  makeAgent(oldLazySessionId)
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(oldLazySession), 'workspace-write', 'old lazy side chat is not locked before its agent exists')
  createdListeners[0]({ agent: injectedBySession.get(oldLazySessionId), source: 'resume' })
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(oldLazySession), 'read-only', 'agent/created locks a lazily resumed old side chat to read-only')
  assert.equal(permissionMocks.approval.overrideOf(oldLazySession), 'never', 'agent/created pins the resumed side chat approval policy to never')
  const mainSessionNow = liveSessions.get(MAIN_SESSION_ID)
  const beforeMainCreated = mainSessionNow.events.length
  createdListeners[0]({ agent: { session: mainSessionNow }, source: 'resume' })
  assert.equal(mainSessionNow.events.length, beforeMainCreated, 'agent/created never locks the main conversation')
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(mainSessionNow), 'danger-full-access', 'main conversation permission stays what the user chose')

  // Fail-closed gate: if the lock cannot be applied, the side-chat step is
  // rejected instead of running with wider permissions.
  const unlockedOld = makeSession(oldLazySessionId, MAIN_CWD)
  const originalSetPreset = permissionMocks.permissionPresets.set
  permissionMocks.permissionPresets.set = () => { throw new Error('permission service unavailable') }
  let gateDecision
  try {
    gateDecision = await preStep[0](
      { agent: { session: unlockedOld }, turn: 1, step: 1, signal: { aborted: false }, messages: [] },
      async () => ({ kind: 'enter', messages: [] }),
    )
  } finally {
    permissionMocks.permissionPresets.set = originalSetPreset
  }
  assert.equal(gateDecision.kind, 'reject', 'a side-chat step is rejected when its read-only lock cannot be applied')
  const gateAllowed = await preStep[0](
    { agent: { session: unlockedOld }, turn: 1, step: 1, signal: { aborted: false }, messages: [] },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal(gateAllowed.kind, 'enter', 'the gate locks an unlocked side chat and lets it proceed')
  assert.equal(permissionMocks.sandboxPolicy.overrideOf(unlockedOld), 'read-only', 'the gate applied permission/preset=read-only and sandbox/mode=read-only')
  assert.equal(permissionMocks.approval.overrideOf(unlockedOld), 'never', 'the gate applied approval/policy=never')
  // The gate runs before the decision-shape early return: an unlocked side chat
  // is rejected even when the step decision carries no messages array.
  const shapeUnlocked = makeSession(oldLazySessionId, MAIN_CWD)
  const originalSetForShape = permissionMocks.permissionPresets.set
  permissionMocks.permissionPresets.set = () => { throw new Error('permission service unavailable') }
  let shapeDecision
  try {
    shapeDecision = await preStep[0](
      { agent: { session: shapeUnlocked }, turn: 1, step: 1, signal: { aborted: false }, messages: [] },
      async () => ({ kind: 'enter' }),
    )
  } finally {
    permissionMocks.permissionPresets.set = originalSetForShape
  }
  assert.equal(shapeDecision.kind, 'reject', 'the gate runs before the decision-shape early return')
  // A side chat with no question keeps the default title: no synthesized name.
  const noQuestionTitle = await callRoute(routes, 'side-title', { sideChatId: liveId })
  assert.equal(noQuestionTitle.status, 200, 'side-title status without a question')
  assert.equal(noQuestionTitle.body.questionFound, false, 'no question detected yet')
  assert.equal(noQuestionTitle.body.title, '', 'no title before the first question')

  // ---- archive cascade (new): a newly archived main cleans its fork side chats ----
  function writeArchiveFork(sideChatId, sessionId, mainSessionId) {
    mkdirSync(join(SIDE_ROOT, sideChatId), { recursive: true })
    writeFileSync(join(SIDE_ROOT, sideChatId, 'marker.json'), JSON.stringify({
      version: 5, fork: true, sideChatId, mainSessionId, sessionId,
      cwd: MAIN_CWD, sourceCwd: MAIN_CWD, sideDir: join(MAIN_CWD, 'side_chat', sideChatId),
      quotes: [], retiredQuotes: [], status: 'open', ownershipVerified: true,
      createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
    }), 'utf8')
  }
  const archiveMainId = 'session-d1111111-1111-4111-8111-111111111111'
  const archiveSideChatId = 'd1111111-2222-4222-8222-222222222222'
  const archiveSideSessionId = 'session-d1111111-3333-4333-8333-333333333333'
  const noLogSideChatId = 'd2222222-2222-4222-8222-222222222222'
  const noLogSideSessionId = 'session-d2222222-3333-4333-8333-333333333333'
  {
    writeArchiveFork(archiveSideChatId, archiveSideSessionId, archiveMainId)
    const archiveSideWorkspace = join(MAIN_CWD, 'side_chat', archiveSideChatId)
    mkdirSync(archiveSideWorkspace, { recursive: true })
    writeFileSync(join(archiveSideWorkspace, 'old-output.txt'), 'legacy output', 'utf8')
    const archiveSideLog = sessionLogDirectory(archiveSideSessionId, MAIN_CWD, host)
    writeProjectionCache(archiveSideSessionId, MAIN_CWD)
    writeArchiveFork(noLogSideChatId, noLogSideSessionId, archiveMainId) // log/cache already gone
    const archiveIdle = { release: null, waiting: false }
    const archiveAgent = {
      status: 'running',
      cancelCalls: [],
      whenIdleCalls: 0,
      cancel(cause, options) { this.cancelCalls.push({ cause, options }); this.status = 'idle' },
      whenIdle() {
        this.whenIdleCalls += 1
        archiveIdle.waiting = true
        return new Promise((resolve) => { archiveIdle.release = resolve })
      },
      get session() { return liveSessions.get(archiveSideSessionId) },
    }
    liveSessions.set(archiveSideSessionId, makeSession(archiveSideSessionId, MAIN_CWD))
    injectedBySession.set(archiveSideSessionId, archiveAgent)
    writeProjectionCache(MAIN_SESSION_ID, MAIN_CWD)
    const mainLog = sessionLogDirectory(MAIN_SESSION_ID, MAIN_CWD, host)
    const archiveEvents = listeners.get('workspace/session-archived') ?? []
    assert.equal(archiveEvents.length, 1, 'one workspace/session-archived listener registered')
    assert.equal(archiveEvents[0]({ sessionId: archiveMainId }), undefined, 'the archive listener returns immediately (no await in the registry write queue)')
    await waitFor(() => archiveIdle.waiting, 'archive cleanup waits for the cancelled side turn to settle')
    assert.equal(archiveAgent.cancelCalls.length, 1, 'the live side Agent is cancelled')
    assert.deepEqual(archiveAgent.cancelCalls[0].cause, { kind: 'user' }, 'cancel uses the user cause, like DSH archive-stop')
    assert.ok(archiveAgent.cancelCalls[0].options === undefined || archiveAgent.cancelCalls[0].options.keepInbox !== true, 'queued side input is discarded')
    assert.equal(existsSync(join(SIDE_ROOT, archiveSideChatId)), true, 'nothing is deleted while the cancelled side turn is still settling')
    archiveIdle.release()
    await waitFor(() => !existsSync(join(SIDE_ROOT, archiveSideChatId)) && !existsSync(join(SIDE_ROOT, noLogSideChatId)), 'archive event cleans the archived main side chats')
    assert.equal(existsSync(archiveSideLog), false, 'archived side session log removed')
    assert.equal(existsSync(join(PROJCACHE_DIR, archiveSideSessionId + '.json')), false, 'archived side projection cache removed')
    assert.equal(existsSync(archiveSideWorkspace), false, 'archived side_chat folder removed')
    assert.equal(existsSync(join(PROJCACHE_DIR, MAIN_SESSION_ID + '.json')), true, 'main conversation projection cache untouched')
    assert.equal(existsSync(mainLog), true, 'main conversation session log untouched')
    assert.equal(existsSync(join(SIDE_ROOT, liveId)), true, 'unarchived main conversation side chat untouched (whitelist)')
    assert.equal(existsSync(join(SIDE_ROOT, oldLiveId)), true, 'unarchived open fork marker untouched')
    const journalAfterArchive = JSON.parse(readFileSync(join(SIDE_ROOT, 'journal.json'), 'utf8')).pending
    assert.equal(journalAfterArchive[archiveSideChatId].phase, 'verify', 'first pass keeps the journal verify entry')
    assert.equal(journalAfterArchive[noLogSideChatId].proofKind, 'live', 'missing log/cache still proves ownership from the marker')
    assert.equal(archiveEvents[0]({ sessionId: archiveMainId }), undefined, 'a repeated archive event returns immediately')
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal((await hooks.cleanupArchivedSideChats(ctx, { mainSessionId: archiveMainId })).length, 0, 'repeated cleanup is an idempotent no-op')
    archiveEvents[0]({ sessionId: liveChild })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(existsSync(join(SIDE_ROOT, liveId)), true, 'archiving a side-chat session is not mistaken for archiving its main')
    assert.equal(archiveAgent.whenIdleCalls, 1, 'the idle wait happened once')
  }

  // A second archived main proves the journal finalize contract without timer races.
  const finalizeMainId = 'session-d6666666-6666-4666-8666-666666666666'
  const finalizeSideChatId = 'd6666666-2222-4222-8222-222222222222'
  const finalizeSideSessionId = 'session-d6666666-7777-4777-8777-777777777777'
  writeArchiveFork(finalizeSideChatId, finalizeSideSessionId, finalizeMainId)
  {
    const outcomes = await hooks.cleanupArchivedSideChats(ctx, { mainSessionId: finalizeMainId })
    assert.equal(outcomes.length, 1, 'direct archive cleanup returns one outcome')
    assert.deepEqual(outcomes[0].failed, [], 'direct archive cleanup has no failures')
    assert.equal(existsSync(join(SIDE_ROOT, finalizeSideChatId)), false, 'direct archive cleanup removes the marker')
    assert.equal(JSON.parse(readFileSync(join(SIDE_ROOT, 'journal.json'), 'utf8')).pending[finalizeSideChatId].phase, 'verify', 'the journal verify entry exists before finalize')
    const finalized = hooks.cleanupSideChat({ sideChatId: finalizeSideChatId, sessionId: finalizeSideSessionId }, { finalize: true })
    assert.deepEqual(finalized.failed, [], 'finalize pass has nothing left to do')
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(readFileSync(join(SIDE_ROOT, 'journal.json'), 'utf8')).pending, finalizeSideChatId), false, 'finalize retires the journal entry')
  }

  // ---- archive cascade: startup reconciliation uses the registry archive set ----
  {
    const bootMainA = 'session-d3333333-3333-4333-8333-333333333333'
    const bootMainB = 'session-d4444444-4444-4444-8444-444444444444'
    const bootSideA = 'd3333333-2222-4222-8222-222222222222'
    const bootSideASession = 'session-d3333333-5555-4555-8555-555555555555'
    const bootSideB = 'd4444444-2222-4222-8222-222222222222'
    const bootSideBSession = 'session-d4444444-5555-4555-8555-555555555555'
    writeArchiveFork(bootSideA, bootSideASession, bootMainA)
    writeArchiveFork(bootSideB, bootSideBSession, bootMainB)
    const bootSideALog = sessionLogDirectory(bootSideASession, MAIN_CWD, host)
    writeProjectionCache(bootSideASession, MAIN_CWD)
    const boot = makeHostContext()
    boot.workspaceRegistry.archivedSessionIds = [bootMainA, bootMainB, 'session-d5555555-5555-4555-8555-555555555555']
    host.apply(boot.ctx)
    assert.equal((boot.listeners.get('workspace/session-archived') ?? []).length, 1, 'the startup host registers the archive listener')
    assert.equal(typeof boot.effects.get('quote-ask: archive side chat listener'), 'function', 'the archive listener is effect-scoped')
    await waitFor(() => !existsSync(join(SIDE_ROOT, bootSideA)) && !existsSync(join(SIDE_ROOT, bootSideB)), 'startup reconciliation cleans old archived-main side chats (supports archive all)')
    assert.equal(existsSync(bootSideALog), false, 'startup reconciliation removes the archived side session log')
    assert.equal(existsSync(join(PROJCACHE_DIR, bootSideASession + '.json')), false, 'startup reconciliation removes the archived side projection cache')
    assert.equal(existsSync(join(SIDE_ROOT, liveId)), true, 'startup reconciliation leaves an unarchived main side chat alone')
    assert.equal(existsSync(join(SIDE_ROOT, oldLiveId)), true, 'startup reconciliation leaves other unarchived open fork markers alone')
    assert.equal(existsSync(join(SIDE_ROOT, legacyQuoteId)), true, 'startup reconciliation leaves the legacy unarchived side chat alone')
  }

  // side-status: the client boot query — a candidate is alive iff its fork marker still exists.
  {
    const status = await callRoute(routes, 'side-status', { sessionIds: [liveChild, archiveSideSessionId, 'session-nope'] })
    assert.equal(status.status, 200, 'side-status status')
    assert.equal(status.body.ok, true, 'side-status ok')
    assert.deepEqual(status.body.alive, [liveChild], 'side-status reports only the candidate whose marker still exists')
    const emptyStatus = await callRoute(routes, 'side-status', { sessionIds: [] })
    assert.deepEqual(emptyStatus.body.alive, [], 'side-status accepts an empty candidate list')
    // Only a missing side root counts as "nothing alive"; an unreadable root is
    // an error, never a reason to let the client prune every fork entry.
    renameSync(SIDE_ROOT, SIDE_ROOT + '.hold')
    writeFileSync(SIDE_ROOT, 'not a directory', 'utf8')
    let unreadable
    try {
      unreadable = await callRoute(routes, 'side-status', { sessionIds: [liveChild] })
    } finally {
      rmSync(SIDE_ROOT, { force: true })
      renameSync(SIDE_ROOT + '.hold', SIDE_ROOT)
    }
    assert.equal(unreadable.status, 500, 'side-status reports an unreadable side root instead of alive: []')
    const restored = await callRoute(routes, 'side-status', { sessionIds: [liveChild] })
    assert.deepEqual(restored.body.alive, [liveChild], 'side-status works again after the side root is restored')
  }

  // Client bundle registration.
  const clientPath = join(PACKAGE_DIR, 'lib', 'client', 'index.js')
  const registered = { slots: [], tabs: [], close: [] }

  // Minimal fake DOM: just enough node tree + element API to exercise the
  // scrollbar that looks up the dockkit tab strip (attribute selectors,
  // closest(), getBoundingClientRect). Anything else stays null/empty.
  function createFakeDom() {
    function matches(element, selector) {
      const attr = /^\[([A-Za-z0-9-]+)(?:="([^"]*)")?\]$/.exec(selector)
      if (attr !== null) {
        const name = attr[1]
        if (!(name in element.attrs)) return false
        return attr[2] === undefined ? true : element.attrs[name] === attr[2]
      }
      if (selector.startsWith('.')) return false
      return element.tag === selector
    }
    class Element {
      constructor(tag) {
        this.tag = tag
        this.attrs = {}
        this.dataset = {}
        this.children = []
        this.parentElement = null
        this.style = {}
        this.textContent = ''
        this.scrollWidth = 0
        this.clientWidth = 0
        this.scrollLeft = 0
        this.offsetWidth = 0
        this.rect = { left: 0, top: 0, width: 0, height: 0 }
        this.listeners = new Map()
      }
      appendChild(child) {
        child.parentElement = this
        this.children.push(child)
        return child
      }
      setAttribute(name, value) { this.attrs[name] = String(value) }
      getAttribute(name) { return name in this.attrs ? this.attrs[name] : null }
      removeAttribute(name) { delete this.attrs[name] }
      addEventListener(type, handler) {
        const list = this.listeners.get(type) ?? []
        list.push(handler)
        this.listeners.set(type, list)
      }
      removeEventListener(type, handler) {
        const list = this.listeners.get(type) ?? []
        this.listeners.set(type, list.filter((item) => item !== handler))
      }
      dispatch(type, event) {
        for (const handler of this.listeners.get(type) ?? []) handler(event)
      }
      remove() {
        if (this.parentElement !== null) this.parentElement.children = this.parentElement.children.filter((item) => item !== this)
      }
      getBoundingClientRect() { return this.rect }
      querySelectorAll(selector) {
        const out = []
        for (const child of this.children) {
          if (matches(child, selector)) out.push(child)
          out.push(...child.querySelectorAll(selector))
        }
        return out
      }
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
      closest(selector) {
        let node = this
        while (node !== null && node !== undefined) {
          if (matches(node, selector)) return node
          node = node.parentElement
        }
        return null
      }
      setPointerCapture() {}
      releasePointerCapture() {}
    }
    const body = new Element('body')
    const head = new Element('head')
    const documentElement = new Element('html')
    const listeners = new Map()
    const document = {
      body,
      head,
      documentElement,
      createElement: (tag) => new Element(tag),
      getElementById: () => null,
      createRange: () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, toString: () => '' }),
      addEventListener(type, handler) {
        const list = listeners.get(type) ?? []
        list.push(handler)
        listeners.set(type, list)
      },
      removeEventListener() {},
      querySelector: (selector) => body.querySelector(selector),
      querySelectorAll: (selector) => body.querySelectorAll(selector),
    }
    return { document, Element }
  }

  const fakeDom = createFakeDom()
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: {},
    useState: () => [null, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  }
  globalThis.window = {
    __ModuleLoader__: {
      load(definition) {
        assert.equal(definition.id, 'dsh-quote-ask')
        globalThis.__clientExports = definition.factory((id) => {
          if (id === 'react') return fakeReact
          if (id === 'react-dom') return { createPortal: () => null }
          throw new Error('unexpected module ' + id)
        })
      },
    },
    localStorage: (() => {
      const map = new Map()
      return { get length() { return map.size }, key(i) { return [...map.keys()][i] ?? null }, getItem(k) { return map.get(k) ?? null }, setItem(k, v) { map.set(k, String(v)) }, removeItem(k) { map.delete(k) } }
    })(),
    sessionStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (fn) => globalThis.setTimeout(fn, 0),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    requestAnimationFrame: (callback) => globalThis.setTimeout(callback, 0),
    cancelAnimationFrame: (id) => globalThis.clearTimeout(id),
    addEventListener(type, handler) {
      const list = windowListeners.get(type) ?? []
      list.push(handler)
      windowListeners.set(type, list)
    },
    removeEventListener(type, handler) {
      const list = windowListeners.get(type) ?? []
      windowListeners.set(type, list.filter((item) => item !== handler))
    },
    innerWidth: 1280,
    innerHeight: 800,
  }
  const windowListeners = new Map()
  globalThis.document = fakeDom.document
  // 1.2.13: the main-conversation scroll anchor buys a ResizeObserver of its own;
  // keep the instances so the contract test can deliver a resize observation.
  const resizeObservers = []
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; this.targets = new Set(); resizeObservers.push(this) }
    observe(target) { this.targets.add(target) }
    unobserve(target) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  }
  globalThis.window.__DSH_SIDE_CHAT_CONTRACT_TEST__ = true
  await import(pathToFileURL(clientPath).href)
  const client = globalThis.__clientExports
  assert.ok(client && typeof client.apply === 'function', 'client loads')
  const workspaceState = {
    archived: [],
    listeners: new Set(),
    getSnapshot() { return { archivedSessionIds: this.archived, items: [], pinnedSessionIds: [], state: 'ready', phase: 'ready', error: null } },
    subscribe(listener) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
  }
  const closedTabs = []
  const clientCtx = {
    effect(cb) { cb(); return () => {} },
    workspaces: { list: workspaceState },
    inject(deps, callback) {
      if (deps.indexOf('workspaces') !== -1) callback(clientCtx)
      return () => {}
    },
    slots: {
      inject(name, register) { if (['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'sidebar.right.tab.guide.entry', 'shell.overlay', 'conversation.input.left', 'plugins.detail.section'].includes(name)) register() },
      register(options, component) { registered.slots.push({ ...options, component }); return () => {} },
    },
    resources: { register() { return () => {} } },
    sidebarRightTabs: { register(def) { registered.tabs.push(def); return () => {} } },
    sidebarRight: {
      registerCloseHandler(kind, fn) { registered.close.push({ kind, fn }); return () => {} },
      openResource() {},
      closeIn(sessionId, tabId) { closedTabs.push({ sessionId, tabId }) },
    },
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }) },
      async create() { return CHILD_SESSION_ID },
      async fork() { return CHILD_SESSION_ID },
      async refresh() {},
    },
  }
  // Session snapshots drive the title trigger: the client waits for the first
  // round's `running` to go true -> false (or an initial idle probe on resume).
  const titleSnapshots = new Map()
  function titleSnapshot(sessionId) {
    let state = titleSnapshots.get(sessionId)
    if (state === undefined) {
      state = { running: false, listeners: new Set(), releases: 0 }
      titleSnapshots.set(sessionId, state)
    }
    return state
  }
  clientCtx.sessions.retain = (sessionId, options) => {
    const state = titleSnapshot(sessionId)
    state.options = options
    return {
      ready: Promise.resolve(),
      binding: {
        session: {
          getSnapshot: () => ({ running: state.running }),
          subscribe(listener) {
            state.listeners.add(listener)
            return () => state.listeners.delete(listener)
          },
        },
      },
      release() { state.releases += 1 },
    }
  }
  function setTitleRunning(sessionId, running) {
    const state = titleSnapshot(sessionId)
    state.running = running
    for (const listener of [...state.listeners]) listener()
  }
  client.apply(clientCtx)
  assert.equal(registered.tabs.length, 1, 'side tab registered')
  assert.equal(registered.tabs[0].kind, 'quoteask', 'quoteask tab kind')
  assert.equal(registered.tabs[0].keepMounted, true, 'keepMounted: visited side-chat bodies stay mounted when switching tabs')
  assert.ok(registered.slots.some((slot) => slot.name === 'conversation.input.left'), 'quote chip registered')
  assert.ok(registered.slots.some((slot) => slot.name === 'sidebar.right.pane.tab.title' && slot.key === 'dsh-quote-ask'), 'live tab title registered')
  assert.equal(registered.close.length, 1, 'close handler registered')

  // Top tab scrollbar: it must find the dockkit strip inside the right panel
  // root, pin itself to the strip's top padding, and track pointer drags 1:1.
  const clientTest = globalThis.window.__dshSideChatTest
  assert.ok(clientTest && typeof clientTest.openSideChat === 'function', 'client test entry present')
  {
    const scrollbar = clientTest.scrollbar()
    assert.ok(scrollbar !== null && typeof scrollbar.sync === 'function', 'scrollbar test hooks present')
    const Element = fakeDom.Element
    const body = fakeDom.document.body

    const panel = new Element('div')
    panel.setAttribute('data-sidebar-right-session', 'session-main')
    panel.setAttribute('data-sidebar-right-open', 'true')
    panel.rect = { left: 900, top: 40, width: 320, height: 600 }
    body.appendChild(panel)

    // A second (non-quote-ask) pane whose strip overflows must not win.
    const otherPaneStrip = new Element('div')
    otherPaneStrip.setAttribute('data-dockkit-strip', 'pane-other')
    const otherScroller = new Element('div')
    otherScroller.setAttribute('data-dockkit-strip-tabs', 'pane-other')
    otherScroller.rect = { left: 200, top: 10, width: 300, height: 28 }
    otherScroller.scrollWidth = 1200
    otherScroller.clientWidth = 300
    otherPaneStrip.appendChild(otherScroller)
    // It lives in the same right-panel root, so it is a real candidate and
    // loses only because our strip carries the title marker.
    panel.appendChild(otherPaneStrip)

    const strip = new Element('div')
    strip.setAttribute('data-dockkit-strip', 'pane-side')
    strip.rect = { left: 900, top: 40, width: 320, height: 38 }
    const scroller = new Element('div')
    scroller.setAttribute('data-dockkit-strip-tabs', 'pane-side')
    scroller.rect = { left: 912, top: 50, width: 300, height: 28 }
    scroller.scrollWidth = 900
    scroller.clientWidth = 300
    for (const label of ['侧聊·主对话 · 甲', '侧聊·主对话 · 乙', '侧聊·主对话 · 丙']) {
      const tab = new Element('div')
      tab.setAttribute('data-dockkit-tab', label)
      const title = new Element('span')
      title.setAttribute('data-dockkit-tab-title', '')
      title.textContent = label
      // Our sidebar.right.pane.tab.title seat renders this marker; the strip
      // lookup must find the strip through it, never through the label words.
      const mark = new Element('span')
      mark.setAttribute('data-dsh-quote-ask-tab-title', '')
      mark.textContent = label
      title.appendChild(mark)
      tab.appendChild(title)
      scroller.appendChild(tab)
    }
    strip.appendChild(scroller)
    panel.appendChild(strip)

    scrollbar.sync()
    assert.equal(scrollbar.strip(), scroller, 'scrollbar finds the strip that holds the 侧聊 tabs')
    const rail = scrollbar.rail()
    const thumb = scrollbar.thumb()
    assert.ok(rail !== null && thumb !== null, 'rail and thumb exist')
    assert.equal(rail.style.display, 'block', 'rail shows when the strip overflows')
    assert.equal(rail.style.top, '41px', 'rail is pinned to the top of the tab strip')
    assert.equal(rail.style.left, '914px', 'rail starts at the scroller edge')
    const railWidth = Number.parseInt(rail.style.width, 10)
    assert.equal(railWidth, 296, 'rail spans the scroller width')
    const thumbWidth = Number.parseInt(thumb.style.width, 10)
    assert.equal(thumbWidth, Math.max(32, Math.floor(railWidth * 300 / 900)), 'thumb width reflects visible ratio')

    // Drag: the scroll offset follows the pointer, and the strip's smooth
    // scrolling is suspended only while the drag is live.
    rail.clientWidth = 296
    rail.rect = { left: 914, top: 41, width: 296, height: 9 }
    thumb.offsetWidth = Number.parseInt(thumb.style.width, 10)
    thumb.rect = { left: 914, top: 42, width: thumb.offsetWidth, height: 7 }
    const press = { target: thumb, clientX: 940, pointerId: 7, preventDefault() {}, stopPropagation() {} }
    rail.dispatch('pointerdown', press)
    assert.equal(scroller.style.scrollBehavior, 'auto', 'smooth scrolling is off while dragging')
    for (const handler of windowListeners.get('pointermove') ?? []) {
      handler({ pointerId: 7, clientX: 1040, preventDefault() {} })
    }
    assert.ok(scroller.scrollLeft > 0, 'dragging moves the strip scrollLeft')
    assert.equal(thumb.style.transform.startsWith('translateX('), true, 'thumb transform follows the drag')
    for (const handler of windowListeners.get('pointerup') ?? []) handler({ pointerId: 7 })
    assert.equal(scroller.style.scrollBehavior, '', 'smooth scrolling is restored after the drag')

    // Clicking the track jumps to the clicked ratio.
    rail.dispatch('pointerdown', { target: rail, clientX: 914 + 296, pointerId: 8, preventDefault() {}, stopPropagation() {} })
    assert.equal(scroller.scrollLeft, 600, 'track click jumps to the end')

    // Collapsed panel or no overflow: the rail disappears.
    scroller.scrollWidth = 300
    scrollbar.sync()
    assert.equal(rail.style.display, 'none', 'rail hides when nothing overflows')
    scroller.scrollWidth = 900
    panel.removeAttribute('data-sidebar-right-open')
    scrollbar.sync()
    assert.equal(rail.style.display, 'none', 'rail hides while the right panel is collapsed')
  }
  // 1.2.10 — draggable gaps between the tabs of our right-sidebar strip.
  // 1.2.11 — the ceiling is each tab's title-fit width (not a fixed 420), a
  // double-click snaps a tab to it, and the hover cue is only a neutral
  // thicker hairline.
  {
    const scrollbar = clientTest.scrollbar()
    const Element = fakeDom.Element
    const body = fakeDom.document.body
    const resize = scrollbar.resize
    assert.ok(resize && typeof resize.clampWidth === 'function' && typeof resize.resolve === 'function', 'tab resize test hooks present')
    assert.equal(typeof resize.fit, 'function', 'the title-fit helper is exposed')
    assert.equal(typeof resize.maxWidth, 'function', 'the per-tab title max helper is exposed')

    // Title-fit width: measured title text + dockkit's 20px tab padding + the
    // 30px DSH reserves for its title mask and close button, rounded up; short
    // titles keep the 80px floor so min <= max.
    assert.equal(resize.fit(0), 80, 'a title shorter than the floor still fits at 80px')
    assert.equal(resize.fit(20), 80, '20px of text + 50px chrome is below the 80px minimum')
    assert.equal(resize.fit(30), 80, '30px of text + 50px chrome lands exactly on the floor')
    assert.equal(resize.fit(100), 150, 'a 100px title needs 150px: text + 20 padding + 30 mask/close reserve')
    assert.equal(resize.fit(120.2), 171, 'fractional text widths round up so no pixel is ellipsized')
    // Clamp takes the tab's own ceiling; without a ceiling only the floor applies.
    assert.equal(resize.clampWidth(1, 200), 80, 'width clamps to the 80px minimum')
    assert.equal(resize.clampWidth(9999, 200), 200, 'width clamps to the tab title-fit maximum')
    assert.equal(resize.clampWidth(9999), 9999, 'without a measured title there is no upper clamp')
    assert.equal(resize.clampWidth(Number.NaN, 200), 80, 'non-finite width falls back to the minimum')
    // Splitter math with per-tab maxima (left 200px, right 180px): the left
    // tab follows the pointer, the right tab gives/takes the same delta, and
    // neither may exceed its own title-fit max.
    assert.deepEqual(resize.resolve(100, 100, 40, 200, 180), { left: 140, right: 80 }, 'dragging right widens the left tab and narrows the right one')
    assert.deepEqual(resize.resolve(130, 100, -30, 200, 180), { left: 100, right: 130 }, 'dragging left shrinks the left tab and widens the right one')
    assert.deepEqual(resize.resolve(100, 80, 500, 200, 180), { left: 200, right: 80 }, 'left stops at its own title-fit maximum while the right stays at its minimum')
    assert.deepEqual(resize.resolve(200, 80, -1000, 200, 180), { left: 80, right: 180 }, 'left stops at its minimum while the right clamps at its own title-fit maximum')
    assert.deepEqual(resize.resolve(180, 80, -100, 400, 150), { left: 80, right: 150 }, 'the right tab cannot grow past its own title-fit maximum')

    function makeTab(id, label, textWidth) {
      const tab = new Element('div')
      tab.setAttribute('role', 'tab')
      tab.setAttribute('data-dockkit-tab', id)
      tab.rect = { left: 0, top: 0, width: 100, height: 28 }
      const title = new Element('span')
      title.setAttribute('data-dockkit-tab-title', '')
      title.textContent = label
      // This strip has model-generated titles that contain none of the old
      // 侧聊/引问 words: the marker alone must identify our strip.
      const mark = new Element('span')
      mark.setAttribute('data-dsh-quote-ask-tab-title', '')
      mark.setAttribute('class', 'dsh-quote-ask-tab-title')
      mark.textContent = label
      // Fake layout: the title text's own width (no Range geometry in this
      // DOM, so the measurement falls back to scrollWidth).
      mark.scrollWidth = textWidth
      title.appendChild(mark)
      tab.appendChild(title)
      return tab
    }
    function makeGap() {
      const gap = new Element('div')
      gap.setAttribute('class', 'slot')
      return gap
    }

    const panel2 = new Element('div')
    panel2.setAttribute('data-sidebar-right-session', 'session-main')
    panel2.setAttribute('data-sidebar-right-open', 'true')
    panel2.rect = { left: 900, top: 40, width: 420, height: 600 }
    body.appendChild(panel2)
    const strip2 = new Element('div')
    strip2.setAttribute('data-dockkit-strip', 'pane-resize')
    strip2.rect = { left: 900, top: 40, width: 420, height: 38 }
    const scroller2 = new Element('div')
    scroller2.setAttribute('data-dockkit-strip-tabs', 'pane-resize')
    scroller2.rect = { left: 912, top: 50, width: 400, height: 28 }
    scroller2.scrollWidth = 320
    scroller2.clientWidth = 400
    strip2.appendChild(scroller2)
    panel2.appendChild(strip2)

    // Title text widths (px) → title-fit max = ceil(text) + 50px (20 padding +
    // 30 mask/close reserve): tab-a 150→200, tab-b 70→120, tab-c 70→120.
    const tabA = makeTab('tab-a', 'getline相关举例', 150)
    const tabB = makeTab('tab-b', 'vector相关举例', 70)
    const tabC = makeTab('tab-c', 'lambda相关举例', 70)
    const gap1 = makeGap()
    const gap2 = makeGap()
    for (const node of [tabA, gap1, tabB, gap2, tabC]) scroller2.appendChild(node)

    function syncFakeWidths() {
      for (const tab of [tabA, tabB, tabC]) {
        const px = Number.parseInt(tab.style.width, 10)
        if (Number.isFinite(px)) tab.rect.width = px
      }
    }

    scrollbar.sync()
    assert.equal(scrollbar.strip(), scroller2, 'marker-only (LLM-titled) side-chat strip is found without title words')
    assert.equal(scrollbar.gaps().length, 2, 'two gaps between three tabs become draggable')
    for (const gap of scrollbar.gaps()) assert.notEqual(gap.getAttribute('data-dsh-quote-ask-tab-gap'), null, 'gap carries the resize marker')
    assert.ok((scroller2.listeners.get('pointerdown') ?? []).length >= 1, 'the strip listens for gap presses')
    assert.equal(tabA.style.width, undefined, 'an untouched tab keeps the DSH default width')
    assert.equal(scrollbar.rail().style.display, 'none', 'rail is hidden without overflow; gaps still work')
    assert.equal(resize.maxWidth(tabA), 200, 'tab-a max is its title text (150) + 20px padding + 30px reserve')
    assert.equal(resize.maxWidth(tabB), 120, 'tab-b max is its title text (70) + 20px padding + 30px reserve')
    assert.ok((scroller2.listeners.get('dblclick') ?? []).length >= 1, 'the strip listens for double-clicks')
    // A non-quote-ask tab in the same strip falls back to dockkit's own title
    // span; a tab with no title span at all has no measurable ceiling.
    const otherTab = new Element('div')
    otherTab.setAttribute('data-dockkit-tab', 'tab-other')
    const otherTitle = new Element('span')
    otherTitle.setAttribute('data-dockkit-tab-title', '')
    otherTitle.scrollWidth = 30
    otherTab.appendChild(otherTitle)
    assert.equal(resize.maxWidth(otherTab), 80, 'a generic dockkit tab title is measured too (30 + 50 = 80)')
    const bareTab = new Element('div')
    bareTab.setAttribute('data-dockkit-tab', 'tab-bare')
    assert.equal(resize.maxWidth(bareTab), null, 'a tab with no title span has no ceiling')

    // Drag gap1 40px right: the left tab follows the pointer, the right tab
    // gives up the same delta (clamped to 80px).
    const calls = { prevent: 0, stop: 0 }
    scroller2.dispatch('pointerdown', {
      target: gap1, button: 0, clientX: 500, pointerId: 21,
      preventDefault() { calls.prevent += 1 }, stopPropagation() { calls.stop += 1 },
    })
    assert.equal(calls.prevent, 1, 'gap press prevents the default (no text selection)')
    assert.equal(calls.stop, 1, 'gap press stops propagation (no tab activation / tab drag)')
    assert.equal(globalThis.document.body.style.userSelect, 'none', 'text selection is off while resizing')
    assert.equal(globalThis.document.body.style.cursor, 'col-resize', 'column-resize cursor while dragging')
    for (const handler of windowListeners.get('pointermove') ?? []) handler({ pointerId: 21, clientX: 540, preventDefault() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(tabA.style.width, '140px', 'dragging the gap 40px right widens the left tab to 140px')
    assert.equal(tabA.style.minWidth, '140px', 'min-width is overridden along with width')
    assert.equal(tabA.style.maxWidth, '140px', 'dockkit max-width:170px is overridden')
    assert.equal(tabA.style.flex, '0 0 auto', 'flex is pinned so flex-shrink cannot undo the width')
    assert.equal(tabA.style.boxSizing, 'border-box', 'the inline px is the outer box that was measured')
    assert.equal(tabB.style.width, '80px', 'the right tab shrinks by the same delta and clamps at 80px')
    assert.equal(tabC.style.width, undefined, 'the far tab is untouched')
    assert.equal(tabA.getAttribute('data-dsh-quote-ask-tab-resized'), '', 'the resized tab is marked')
    assert.equal(tabA.querySelector('[data-dsh-quote-ask-tab-title]').textContent, 'getline相关举例', 'the title span stays inside the wider tab')
    assert.equal(scrollbar.rail().style.display, 'none', 'no overflow yet, so the rail stays hidden')

    // A wider tab makes the strip overflow: the next sync updates the rail and
    // thumb for the new scrollWidth (sync is scheduled from the drag move).
    scroller2.scrollWidth = 500
    for (const handler of windowListeners.get('pointermove') ?? []) handler({ pointerId: 21, clientX: 590, preventDefault() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    syncFakeWidths()
    assert.equal(tabA.style.width, '190px', 'a further 50px drag reaches 190px')
    assert.equal(tabB.style.width, '80px', 'the clamped right tab stays at 80px')
    assert.equal(scrollbar.rail().style.display, 'block', 'rail resyncs and shows when the wider tabs overflow')
    assert.equal(scrollbar.rail().style.width, '396px', 'rail width follows the scroller after resize')
    assert.equal(Number.parseInt(scrollbar.thumb().style.width, 10), 316, 'thumb width is recomputed for the new scrollWidth')

    for (const handler of windowListeners.get('pointerup') ?? []) handler({ pointerId: 21 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(globalThis.document.body.style.userSelect, '', 'text selection style restored after release')
    assert.equal(globalThis.document.body.style.cursor, '', 'cursor restored after release')
    const storedWidths = JSON.parse(globalThis.window.localStorage.getItem(resize.storageKey))
    assert.equal(storedWidths['tab-a'], 190, 'tab-a width persisted by tab id')
    assert.equal(storedWidths['tab-b'], 80, 'tab-b width persisted by tab id')
    assert.equal(storedWidths['tab-c'], undefined, 'untouched tab is not persisted')
    const beforeMove = tabA.style.width
    for (const handler of windowListeners.get('pointermove') ?? []) handler({ pointerId: 21, clientX: 900, preventDefault() {} })
    assert.equal(tabA.style.width, beforeMove, 'pointermove after release no longer changes widths')

    // Title-fit max / min clamps on a second gap: drag it far right, then far
    // left. tab-b cannot pass its own 120px fit, tab-c cannot pass its 120px.
    const gap2Now = scrollbar.gaps()[1]
    scroller2.dispatch('pointerdown', { target: gap2Now, button: 0, clientX: 600, pointerId: 22, preventDefault() {}, stopPropagation() {} })
    for (const handler of windowListeners.get('pointermove') ?? []) handler({ pointerId: 22, clientX: 1200, preventDefault() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    syncFakeWidths()
    assert.equal(tabB.style.width, '120px', 'the left tab clamps at its own title-fit maximum (120px) when dragged far right')
    assert.equal(tabC.style.width, '80px', 'the right tab stays clamped at 80px')
    for (const handler of windowListeners.get('pointerup') ?? []) handler({ pointerId: 22 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    scroller2.dispatch('pointerdown', { target: gap2Now, button: 0, clientX: 600, pointerId: 23, preventDefault() {}, stopPropagation() {} })
    for (const handler of windowListeners.get('pointermove') ?? []) handler({ pointerId: 23, clientX: -500, preventDefault() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    syncFakeWidths()
    assert.equal(tabB.style.width, '80px', 'the left tab clamps at the 80px minimum when dragged far left')
    assert.equal(tabC.style.width, '120px', 'the right tab takes the freed width and clamps at its own title-fit maximum')
    for (const handler of windowListeners.get('pointermove') ?? []) handler({ pointerId: 23, clientX: -1600, preventDefault() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(tabB.style.width, '80px', 'dragging further left keeps the left tab at its minimum')
    assert.equal(tabC.style.width, '120px', 'the right tab cannot grow past its own title-fit maximum')
    for (const handler of windowListeners.get('pointerup') ?? []) handler({ pointerId: 23 })
    await new Promise((resolve) => setTimeout(resolve, 0))

    // A React remount (switching the active tab remounts the strip) hands back
    // fresh elements: widths are re-applied by data-dockkit-tab.
    const tabA2 = makeTab('tab-a', 'getline相关举例', 150)
    const tabB2 = makeTab('tab-b', 'vector相关举例', 70)
    const tabC2 = makeTab('tab-c', 'lambda相关举例', 70)
    const gap12 = makeGap()
    const gap22 = makeGap()
    for (const node of [tabA2, gap12, tabB2, gap22, tabC2]) node.parentElement = scroller2
    scroller2.children = [tabA2, gap12, tabB2, gap22, tabC2]
    scrollbar.sync()
    assert.equal(scrollbar.gaps().length, 2, 'fresh gaps are discovered after a remount')
    assert.equal(tabA2.style.width, '190px', 'remounted tab-a restores its persisted width')
    assert.equal(tabB2.style.width, '80px', 'remounted tab-b restores its persisted width')
    assert.equal(tabC2.style.width, '120px', 'remounted tab-c restores its persisted width')

    // Reload: reading localStorage again clamps stored widths and restores the
    // DSH default for a tab with no stored width.
    globalThis.window.localStorage.setItem(resize.storageKey, JSON.stringify({ 'tab-a': 9999 }))
    resize.reload()
    assert.equal(tabA2.style.width, '200px', 'a reload clamps an out-of-range stored width to the measured title-fit maximum')
    assert.equal(JSON.parse(globalThis.window.localStorage.getItem(resize.storageKey))['tab-a'], 200, 'the clamped width is persisted back')
    assert.equal(tabB2.style.width, '', 'a tab missing from storage returns to the DSH default')
    assert.equal(tabB2.getAttribute('data-dsh-quote-ask-tab-resized'), null, 'its resized marker is cleared too')

    // A single tab adds nothing: no gap marker, no width, no rail.
    const singlePanel = new Element('div')
    singlePanel.setAttribute('data-sidebar-right-session', 'session-single')
    singlePanel.setAttribute('data-sidebar-right-open', 'true')
    singlePanel.rect = { left: 900, top: 40, width: 420, height: 600 }
    const singleScroller = new Element('div')
    singleScroller.setAttribute('data-dockkit-strip-tabs', 'pane-single')
    singleScroller.rect = { left: 912, top: 50, width: 400, height: 28 }
    singleScroller.clientWidth = 400
    singleScroller.scrollWidth = 400
    const singleTab = makeTab('tab-solo', 'getline相关举例', 150)
    singleScroller.appendChild(singleTab)
    singlePanel.appendChild(singleScroller)
    panel2.removeAttribute('data-sidebar-right-open')
    body.appendChild(singlePanel)
    scrollbar.sync()
    assert.equal(scrollbar.strip(), singleScroller, 'the single-tab strip is found')
    assert.equal(scrollbar.gaps().length, 0, 'a single tab gets no gap handle')
    assert.equal(singleTab.style.width, undefined, 'a single untouched tab keeps the DSH default width')
    assert.equal(singleTab.getAttribute('data-dsh-quote-ask-tab-resized'), null, 'a single untouched tab is not marked')
    assert.equal(scrollbar.rail().style.display, 'none', 'no scrollbar for a single tab')
    assert.equal((scroller2.listeners.get('pointerdown') ?? []).length, 0, 'the old strip loses the pointerdown resize listener')
    assert.equal((scroller2.listeners.get('mousedown') ?? []).length, 0, 'the old strip loses the selection listener')
    assert.equal((scroller2.listeners.get('dblclick') ?? []).length, 0, 'the old strip loses the double-click listener')

    // Reopening the side-chat strip restores its width from storage, and a press
    // on a tab (not a gap) is left to DSH's own tab activation / tab drag.
    singlePanel.removeAttribute('data-sidebar-right-open')
    panel2.setAttribute('data-sidebar-right-open', 'true')
    scrollbar.sync()
    assert.equal(scrollbar.strip(), scroller2, 'the side-chat strip is chosen again')
    assert.equal(tabA2.style.width, '200px', 'width returns from storage after toggling away and back')
    assert.ok((scroller2.listeners.get('dblclick') ?? []).length >= 1, 'the resize listeners come back with the chosen strip')
    let tabDefaultPrevented = false
    let tabStopped = false
    scroller2.dispatch('pointerdown', {
      target: tabA2, button: 0, clientX: 500, pointerId: 31,
      preventDefault() { tabDefaultPrevented = true }, stopPropagation() { tabStopped = true },
    })
    assert.equal(tabDefaultPrevented, false, 'a tab press is not preventDefault-ed by the resize listener')
    assert.equal(tabStopped, false, 'a tab press is not stopped by the resize listener')

    // 1.2.11 — title changes re-clamp an existing width, and double-clicking
    // a tab snaps it to the same title-fit width.
    const titleA2 = tabA2.querySelector('[data-dsh-quote-ask-tab-title]')
    assert.equal(tabA2.style.width, '200px', 'precondition: tab-a is at its 200px title-fit width')
    // A shorter title (e.g. the LLM rewrote it after the first answer) lowers
    // the ceiling: sync pulls the old stored width back and persists the clamp.
    titleA2.scrollWidth = 30 // fit = 80
    scrollbar.sync()
    assert.equal(tabA2.style.width, '80px', 'a shorter title clamps the existing width down to the new title fit')
    assert.equal(JSON.parse(globalThis.window.localStorage.getItem(resize.storageKey))['tab-a'], 80, 'the re-clamped width is persisted')
    titleA2.scrollWidth = 150 // fit = 200 again
    scrollbar.sync()
    assert.equal(tabA2.style.width, '80px', 'a longer title does not grow the tab by itself')

    // Double-click on the title text: the tab snaps to its title-fit width,
    // persists it, and the scrollbar resyncs on the following frame.
    scroller2.scrollWidth = 520
    const dblCalls = { prevent: 0, stop: 0 }
    scroller2.dispatch('dblclick', {
      target: titleA2, button: 0, detail: 2,
      preventDefault() { dblCalls.prevent += 1 }, stopPropagation() { dblCalls.stop += 1 },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(tabA2.style.width, '200px', 'double-clicking the tab snaps it to the title-fit width')
    assert.equal(tabA2.style.maxWidth, '200px', 'the fit width is painted on the inline max-width too')
    assert.equal(JSON.parse(globalThis.window.localStorage.getItem(resize.storageKey))['tab-a'], 200, 'the double-click fit is persisted')
    assert.equal(dblCalls.prevent, 1, 'the double-click cancels the browser default (no word selection)')
    assert.equal(dblCalls.stop, 0, 'the resize listener does not stop the double-click')
    assert.equal(Number.parseInt(scrollbar.thumb().style.width, 10), 304, 'the double-click fit resyncs the scrollbar thumb to the new scrollWidth')

    // The first mousedown is untouched; the second one only cancels the
    // selection default, so DSH's own click activation still runs.
    const downCalls = { prevent: 0, stop: 0 }
    scroller2.dispatch('mousedown', { target: titleA2, button: 0, detail: 1, preventDefault() { downCalls.prevent += 1 }, stopPropagation() { downCalls.stop += 1 } })
    assert.equal(downCalls.prevent, 0, 'a single mousedown is left to DSH')
    scroller2.dispatch('mousedown', { target: titleA2, button: 0, detail: 2, preventDefault() { downCalls.prevent += 1 }, stopPropagation() { downCalls.stop += 1 } })
    assert.equal(downCalls.prevent, 1, 'the second mousedown of a double-click cancels the word selection')
    assert.equal(downCalls.stop, 0, 'the resize listener never stops a tab press')
    assert.equal((scroller2.listeners.get('click') ?? []).length, 0, 'the resize code registers no click handler (single-click activation stays DSH\'s)')

    // A double-click on the close control or on a gap is not a tab fit. First
    // give the tab a non-max width (100px text → 150px fit), then raise the
    // title text to 150px (fit 200) WITHOUT syncing: a wrongly-triggered fit
    // would jump the width to 200, so the assertions below cannot pass by
    // accident (they check the 150px width is left alone).
    titleA2.scrollWidth = 100
    scrollbar.sync()
    assert.equal(tabA2.style.width, '150px', 'sync clamps the 200px tab to a 100px title (150px fit)')
    titleA2.scrollWidth = 150
    const closeButton = new Element('button')
    closeButton.setAttribute('data-dockkit-tab-close', 'tab-a')
    tabA2.appendChild(closeButton)
    scroller2.dispatch('dblclick', { target: closeButton, button: 0, detail: 2, preventDefault() {}, stopPropagation() {} })
    assert.equal(tabA2.style.width, '150px', 'double-clicking the close control does not resize')
    tabA2.children = tabA2.children.filter((node) => node !== closeButton)
    scroller2.dispatch('dblclick', { target: gap12, button: 0, detail: 2, preventDefault() {}, stopPropagation() {} })
    assert.equal(tabA2.style.width, '150px', 'double-clicking a gap does not resize a tab')

    // A shorter title clamps the width to the 120px fit; a longer one only
    // raises the ceiling (120 stays) until a double-click grows it to 150.
    titleA2.scrollWidth = 70 // fit = 120
    scrollbar.sync()
    assert.equal(tabA2.style.width, '120px', 'a shorter title clamps the width to the 120px fit')
    titleA2.scrollWidth = 100 // fit = 150
    scrollbar.sync()
    assert.equal(tabA2.style.width, '120px', 'a longer title raises the ceiling without growing the tab')
    scroller2.dispatch('dblclick', { target: tabA2, button: 0, detail: 2, preventDefault() {}, stopPropagation() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(tabA2.style.width, '150px', 'double-clicking the tab element itself fits the 150px title')
    titleA2.scrollWidth = 30
    scrollbar.sync()
    assert.equal(tabA2.style.width, '80px', 'a title narrower than the floor still clamps to the 80px minimum')
    scroller2.dispatch('dblclick', { target: titleA2, button: 0, detail: 2, preventDefault() {}, stopPropagation() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(tabA2.style.width, '80px', 'the fit of a very short title is the 80px floor')

    // Range geometry is the primary measurement: it reports the text box even
    // when scrollWidth would equal a widened tab's box. The scrollWidth
    // fallback (no Range geometry in this fake DOM) is what ran above.
    titleA2.scrollWidth = 180
    const originalCreateRange = fakeDom.document.createRange
    let rangeSelected = 0
    fakeDom.document.createRange = () => ({
      selectNodeContents() { rangeSelected += 1 },
      getBoundingClientRect: () => ({ width: 132.4 }),
    })
    titleA2.scrollWidth = 300 // a widened tab's scrollWidth would inflate the max
    assert.equal(resize.maxWidth(tabA2), 183, 'Range text width wins over an inflated scrollWidth (ceil(132.4) + 50)')
    assert.ok(rangeSelected > 0, 'the Range selected the title contents')
    fakeDom.document.createRange = originalCreateRange
    assert.equal(resize.maxWidth(tabA2), 350, 'without Range geometry the scrollWidth fallback measures 300 + 50')
    titleA2.scrollWidth = 180
    assert.equal(resize.maxWidth(tabA2), 230, 'restoring the title width restores the 230px fit')
    titleA2.scrollWidth = 0
    assert.equal(resize.maxWidth(tabA2), null, 'a title with no measurable text has no ceiling')
    scrollbar.sync()
    assert.equal(tabA2.style.width, '80px', 'without a measurable title the stored width is not clamped')
    titleA2.scrollWidth = 180
    scrollbar.sync()

    // The title elides with ellipsis inside a flex-hidden title span, so a
    // wider tab really shows more characters; the gap CSS is the cursor cue.
    const resizeSource = readFileSync(clientPath, 'utf8')
    assert.ok(resizeSource.includes('[data-dsh-quote-ask-tab-gap]{cursor:col-resize;touch-action:none;user-select:none}'), 'hovering a gap gets the col-resize cursor and no text selection')
    assert.ok(resizeSource.includes('.dsh-quote-ask-tab-title{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:none}'), 'the tab title keeps its ellipsis while the tab width changes')
    assert.ok(resizeSource.includes("'data-dsh-quote-ask-tab-title': ''"), 'the title seat renders the marker the strip lookup uses')
    // 1.2.11 — hovering a gap only thickens a neutral hairline: the old
    // brand-blue line and the hover background pad are both gone.
    assert.ok(resizeSource.includes('[data-dsh-quote-ask-tab-gap]:hover::before,[data-dsh-quote-ask-tab-gap]:active::before{width:2px!important;height:18px!important;border-radius:1px;background:var(--dsw-alias-label-secondary,rgba(127,127,127,.6))!important}'), 'hover/active thicken the gap hairline in a neutral colour')
    assert.ok(!resizeSource.includes('--dsw-alias-brand-primary-new-colorprimary-new-color'), 'the gap hover no longer uses the brand-blue token')
    assert.ok(!resizeSource.includes('[data-dsh-quote-ask-tab-gap]:hover{'), 'no hover background pad remains on the gap')
    assert.ok(!resizeSource.includes('TAB_RESIZE_MAX'), 'the fixed 420px ceiling constant is gone')
    assert.ok(resizeSource.includes('var TAB_TITLE_RESERVE = 30'), 'the 30px DSH mask/close reserve is part of the fit')
  }
  const forkCalls = []
  const createCalls = []
  const opened = []
  clientCtx.sessions.fork = async (opts) => {
    forkCalls.push(opts)
    return 'session-dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  }
  clientCtx.sessions.create = async (opts) => {
    createCalls.push(opts)
    return 'session-dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  }
  clientCtx.sessions.using = async (sessionId, options, operation) => operation({
    ready: Promise.resolve(),
    binding: { session: { async rename() {}, async command() { return { ok: true } } } },
    release() {},
  })
  clientCtx.sidebarRight.openResource = (address) => opened.push(address)
  const sideTitleCalls = []
  let sideTitleReply = () => ({ ok: true, title: '', questionFound: false, answerFound: false, complete: false, source: 'none' })
  globalThis.fetch = async (url, init) => {
    const endpoint = String(url).split('/').pop()
    const body = init && init.body ? JSON.parse(init.body) : {}
    if (endpoint === 'side-title') {
      sideTitleCalls.push(body)
      return { ok: true, status: 200, async json() { return sideTitleReply(body) } }
    }
    assert.equal(endpoint === 'prepare' || endpoint === 'bind', true, 'unexpected client host call ' + endpoint)
    if (endpoint === 'prepare') return { ok: true, status: 200, async json() { return { ok: true, dir: join(MAIN_CWD, 'side_chat', body.sideChatId) } } }
    return { ok: true, status: 200, async json() { return { ok: true } } }
  }
  await clientTest.openSideChat(clientCtx, '引用', { nodeKey: 'assistant-step:1:1', charStart: 0, charEnd: 2 }, MAIN_SESSION_ID)
  assert.equal(forkCalls.length, 1, 'openSideChat forks once')
  assert.deepEqual(forkCalls[0], { sessionId: MAIN_SESSION_ID, origin: 'side' }, 'fork uses the main session id and hides as a side conversation')
  const clientSource = readFileSync(clientPath, 'utf8')
  // 1.2.7 — DSH 0.3 collapses context-injection rows, so data-context-injection-body
  // is absent while collapsed: hide the whole flow row by its kind, scoped to our tab.
  assert.ok(clientSource.includes('.dsh-quote-ask-conversation [data-chat-flow-kind="context"]{display:none !important}'), 'context-injection rows are hidden by flow kind')
  assert.equal(clientSource.includes('[data-context-injection-body]{display:none'), false, 'the old body-only hide rule is gone')
  assert.equal(clientSource.includes('div:has(> [data-context-injection-body])'), false, 'the old parent :has rule is gone')
  // 1.2.8 — DSH 0.3's inherited-history divider (`session/end-seed` marker,
  // inherited: true) is its own flow item; hide the whole item inside our tab.
  assert.ok(clientSource.includes('.dsh-quote-ask-conversation [data-chat-flow-kind="inherited-history"]{display:none !important}'), 'inherited-history divider is hidden by flow kind')
  assert.equal((clientSource.match(/\[data-chat-flow-kind="inherited-history"\]/g) ?? []).length, 1, 'the inherited-history selector has one scoped site')
  assert.ok(clientSource.includes('.dsh-quote-ask-inherited-row{display:none !important}'), 'the old turn-based row mask still applies')
  assert.ok(clientSource.includes("querySelectorAll('[data-chat-turn]')"), 'the old turn-based row mask is untouched')
  // 1.2.9 — the side chat is read-only, so its composer permission picker is
  // hidden by each localized aria-label prefix, scoped to our own container.
  const permissionAriaPrefixes = [
    '访问模式，当前：',
    'Access mode, current: ',
    'アクセスモード、現在: ',
    'Modo de acceso, actual: ',
    "Mode d\\'accès, actuel", // DSH's French aria-label puts U+00A0 before the colon: stop before the punctuation
    'Zugriffsmodus, aktuell: ',
    'Режим доступа, текущий: ',
    'Modo de acesso, atual: ',
  ]
  for (const prefix of permissionAriaPrefixes) {
    assert.ok(clientSource.includes('.dsh-quote-ask-conversation button[aria-label^="' + prefix + '"]'), 'side-chat permission picker hidden for prefix: ' + prefix)
  }
  assert.equal((clientSource.match(/button\[aria-label\^=/g) ?? []).length, 8, 'eight localized permission picker selectors')
  assert.equal((clientSource.match(/\.dsh-quote-ask-conversation button\[aria-label\^=/g) ?? []).length, 8, 'every permission picker selector is scoped to the side-chat conversation')
  assert.equal((clientSource.match(/aria-label\^="访问模式，当前："\]/g) ?? []).length, 1, 'the picker rule is not duplicated/global')
  assert.ok(clientSource.includes('访问模式，当前：'), 'the Chinese aria-label prefix matches DSH PermissionSelect')
  assert.equal((clientSource.match(/sessions\.fork\(/g) ?? []).length, 1, 'exactly one sessions.fork call site')
  assert.ok(clientSource.includes("sessions.fork({ sessionId: mainSessionId, origin: 'side' })"), 'the only fork call passes origin side')
  assert.equal(createCalls.length, 0, 'openSideChat never creates a blank session')
  assert.equal(opened.length, 1, 'side tab opened after bind')

  // Two title surfaces: the left conversation overview is prefixed with 侧聊·,
  // the side panel tab is not.
  const titleHooks = clientTest.sideChatTitles()
  assert.equal(titleHooks.session({ title: 'getline相关举例', mainTitle: 'C++ Coach' }), '侧聊·getline相关举例', 'left overview prefixes the side-chat title')
  assert.equal(titleHooks.display({ title: 'getline相关举例', mainTitle: 'C++ Coach' }), 'getline相关举例', 'side panel tab keeps the unprefixed title')
  assert.equal(titleHooks.display({ title: '侧聊·C++ Coach', mainTitle: 'C++ Coach' }), 'C++ Coach', 'side panel tab never shows the 侧聊· prefix')
  const storedEntries = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')
  const storedEntry = storedEntries[Object.keys(storedEntries)[0]]
  assert.ok(storedEntry !== undefined, 'side-chat entry stored')
  assert.equal(storedEntry.title, '未命名', 'new side chat display title falls back to the main-title placeholder')
  assert.equal(storedEntry.sessionTitle, '侧聊·未命名', 'new side chat left overview title is prefixed')

  // 1.2.5 — guide 「侧聊」 entry: its card creates one blank side chat on click (never on render).
  const guide = registered.tabs[0].guide[0]
  assert.equal(guide.title(), '侧聊', 'guide entry is labelled 侧聊')
  assert.ok(guide.description().length > 0, 'guide entry has a description')
  const guideCard = registered.slots.find((slot) => slot.name === 'sidebar.right.tab.guide.entry' && slot.key === 'dsh-quote-ask')
  assert.ok(guideCard && typeof guideCard.component === 'function', 'custom guide card registered')
  const guideOpens = []
  const guideButton = guideCard.component({
    sessionId: MAIN_SESSION_ID, title: guide.title(), description: guide.description(),
    useTabInfo: () => ({ tab: { id: 'tab-guide', actions: { openResource(address, options) { guideOpens.push({ address, options }) } } } }),
  })
  assert.equal(forkCalls.length, 1, 'rendering the guide card does not fork')
  clientCtx.sessions.fork = async (opts) => { forkCalls.push(opts); return 'session-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
  guideButton.props.onClick()
  guideButton.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(forkCalls.length, 2, 'double click forks exactly one side chat')
  assert.deepEqual(forkCalls.at(-1), { sessionId: MAIN_SESSION_ID, origin: 'side' }, 'guide fork is a blank origin-side fork')
  assert.deepEqual(guideOpens, [{ address: 'dsh-resource://quoteask/session/session-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', options: { replaceTab: true } }], 'guide opens the new side chat once in the guide tab place')

  // A failed creation rejects (the card shows it) and releases the in-flight guard.
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 503, async json() { return { ok: false, error: 'boom' } } })
  await assert.rejects(clientTest.openSideChatFromGuide(clientCtx, MAIN_SESSION_ID, () => {}), /boom/)
  await assert.rejects(clientTest.openSideChatFromGuide(clientCtx, MAIN_SESSION_ID, () => {}), /boom/, 'guard released after a failed click')
  globalThis.fetch = realFetch

  // 1.2.6 — title generation waits for the first round's answer to finish, then
  // asks for the LLM title exactly once (later rounds never rewrite it).
  await new Promise((resolve) => setTimeout(resolve, 20))
  const entriesNow = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')
  const firstSessionId = Object.keys(entriesNow).find((id) => id.startsWith('session-dddd'))
  assert.ok(firstSessionId !== undefined, 'first side chat entry exists')
  assert.ok(sideTitleCalls.some((body) => body.sideChatId === entriesNow[firstSessionId].sideChatId && body.mode === 'llm'), 'initial idle probe used the mode:llm route')
  assert.equal(entriesNow[firstSessionId].titleAutoDone, false, 'an unanswered side chat has no title yet')
  const probeCalls = sideTitleCalls.length
  sideTitleReply = (body) => body.sideChatId === entriesNow[firstSessionId].sideChatId
    ? { ok: true, title: 'getline 输入示例', questionFound: true, answerFound: true, complete: true, source: 'llm' }
    : { ok: true, title: '', questionFound: false, answerFound: false, complete: false, source: 'none' }
  setTitleRunning(firstSessionId, true)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(sideTitleCalls.length, probeCalls, 'no title request while the first answer is still running')
  setTitleRunning(firstSessionId, false)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(sideTitleCalls.length, probeCalls + 1, 'one title request after the round completes')
  assert.equal(sideTitleCalls.at(-1).mode, 'llm', 'the round-complete request asks the Host for the LLM title')
  const titledEntries = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')
  assert.equal(titledEntries[firstSessionId].title, 'getline 输入示例', 'the LLM title becomes the tab title')
  assert.equal(titledEntries[firstSessionId].sessionTitle, '侧聊·getline 输入示例', 'the session is renamed with the 侧聊· prefix')
  assert.equal(titledEntries[firstSessionId].titleAutoDone, true, 'the one-shot latch is set')
  assert.equal(titleHooks.display(titledEntries[firstSessionId]), 'getline 输入示例', 'tab display keeps the unprefixed title')
  assert.ok(titleSnapshot(firstSessionId).releases >= 1, 'the finished watcher released its session reference')
  // Another round on the same side chat must not rewrite the title.
  setTitleRunning(firstSessionId, true)
  setTitleRunning(firstSessionId, false)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(sideTitleCalls.length, probeCalls + 1, 'later rounds never request another title')
  assert.equal(titleSnapshot(firstSessionId).listeners.size, 0, 'the finished watcher unsubscribed')

  // Resume after reload: an unlatched side chat whose first round already ended
  // gets its title from the initial idle probe.
  const resumeSessionId = 'session-ffffffff-ffff-4fff-8fff-ffffffffffff'
  const resumeSideChatId = '44444444-4444-4444-8444-444444444444'
  const resumeEntries = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')
  resumeEntries[resumeSessionId] = {
    ...resumeEntries[firstSessionId],
    sessionId: resumeSessionId,
    sideChatId: resumeSideChatId,
    title: '主标题',
    sessionTitle: '侧聊·主标题',
    titleAutoDone: false,
    quotes: [],
  }
  globalThis.window.localStorage.setItem('dsh-quote-ask.sessions.v1', JSON.stringify(resumeEntries))
  const previousReply = sideTitleReply
  sideTitleReply = (body) => body.sideChatId === resumeSideChatId
    ? { ok: true, title: '恢复后的标题', questionFound: true, answerFound: true, complete: true, source: 'llm' }
    : previousReply(body)
  titleHooks.resume(clientCtx)
  await new Promise((resolve) => setTimeout(resolve, 40))
  const resumeProbes = sideTitleCalls.filter((body) => body.sideChatId === resumeSideChatId)
  assert.equal(resumeProbes.length, 1, 'resume probes the restored chat once')
  assert.equal(resumeProbes[0].mode, 'llm', 'resume uses the LLM title route')
  const resumedEntry = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')[resumeSessionId]
  assert.equal(resumedEntry.title, '恢复后的标题', 'resume applies the LLM title')
  assert.equal(resumedEntry.titleAutoDone, true, 'resume latches the one-shot title')

  // Old-title migration keeps using the deterministic route (no mode -> no LLM).
  const legacySessionId = 'session-12121212-1212-4121-8121-121212121212'
  const legacySideChatId = '55555555-5555-4555-8555-555555555555'
  const legacyEntries = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')
  legacyEntries[legacySessionId] = {
    ...legacyEntries[resumeSessionId],
    sessionId: legacySessionId,
    sideChatId: legacySideChatId,
    title: '侧聊·主标题 · 旧问题',
    sessionTitle: '',
    titleAutoDone: true,
    quotes: [],
  }
  globalThis.window.localStorage.setItem('dsh-quote-ask.sessions.v1', JSON.stringify(legacyEntries))
  const replyBeforeLegacy = sideTitleReply
  sideTitleReply = (body) => body.sideChatId === legacySideChatId
    ? { ok: true, title: '旧标题升级', questionFound: true, answerFound: true, complete: true, source: 'deterministic' }
    : replyBeforeLegacy(body)
  const beforeLegacy = sideTitleCalls.length
  await titleHooks.upgradeLegacy(clientCtx)
  assert.equal(sideTitleCalls.length, beforeLegacy + 1, 'legacy upgrade calls the title route once')
  assert.equal('mode' in sideTitleCalls.at(-1), false, 'legacy upgrade omits mode: deterministic, no LLM')
  const legacyEntry = JSON.parse(globalThis.window.localStorage.getItem('dsh-quote-ask.sessions.v1') || '{}')[legacySessionId]
  assert.equal(legacyEntry.title, '旧标题升级', 'legacy title is upgraded deterministically')

  // 1.2.12 — append-quote returns roundAddedCount separately from the total;
  // the client passes it through and the success toast names that number.
  const quoteClientSource = readFileSync(clientPath, 'utf8')
  assert.equal(clientTest.sideQuoteAddedToast(1), '已添加到侧聊引用（共1条）', 'toast names one new quote')
  assert.equal(clientTest.sideQuoteAddedToast(2), '已添加到侧聊引用（共2条）', 'toast counts same-round additions')
  assert.equal(clientTest.sideQuoteAddedToast(0), '已添加到侧聊引用（共0条）', 'toast stays truthful after a delete')
  assert.ok(quoteClientSource.includes('setToast(sideQuoteAddedToast(result.roundAddedCount))'), 'the append success toast uses roundAddedCount')
  assert.equal(quoteClientSource.includes('已添加引用片段'), false, 'the old total-count toast is gone')
  assert.equal(quoteClientSource.includes('appendQuoteCount'), false, 'the menu no longer carries a total count')
  assert.equal(quoteClientSource.includes('添加到当前侧聊引用（'), false, 'the current-side-chat menu item has no misleading count')
  assert.equal(quoteClientSource.includes('添加到侧边聊天引用（'), false, 'the main-conversation menu item has no misleading count')
  assert.ok(quoteClientSource.includes("'添加到当前侧聊引用'"), 'the current-side-chat menu label is kept')
  assert.ok(quoteClientSource.includes("'添加到侧边聊天引用'"), 'the main-conversation menu label is kept')
  const quoteCalls = []
  globalThis.fetch = async (url, init) => {
    const endpoint = String(url).split('/').pop()
    quoteCalls.push({ endpoint, body: init && init.body ? JSON.parse(init.body) : {} })
    if (endpoint === 'append-quote') return { ok: true, status: 200, async json() { return { ok: true, quoteCount: 3, roundAddedCount: 2 } } }
    throw new Error('unexpected client host call ' + endpoint)
  }
  const appendedClient = await clientTest.appendQuoteToSideChat(clientCtx, firstSessionId, titledEntries[firstSessionId].sideChatId, '客户端追加的引用', null)
  assert.equal(quoteCalls.length, 1, 'appendQuoteToSideChat posts once')
  assert.equal(quoteCalls[0].endpoint, 'append-quote', 'appendQuoteToSideChat uses the append route')
  assert.equal(appendedClient.quoteCount, 3, 'quoteCount stays the total')
  assert.equal(appendedClient.roundAddedCount, 2, 'roundAddedCount is passed through from the host')
  assert.equal(clientTest.sideQuoteAddedToast(appendedClient.roundAddedCount), '已添加到侧聊引用（共2条）', 'the toast shows this round count, not the total')
  globalThis.fetch = async (url, init) => {
    const endpoint = String(url).split('/').pop()
    quoteCalls.push({ endpoint, body: init && init.body ? JSON.parse(init.body) : {} })
    if (endpoint === 'append-quote') return { ok: true, status: 200, async json() { return { ok: true, quoteCount: 4 } } }
    throw new Error('unexpected client host call ' + endpoint)
  }
  const legacyReply = await clientTest.appendQuoteToSideChat(clientCtx, firstSessionId, titledEntries[firstSessionId].sideChatId, '旧 host 追加的引用', null)
  assert.equal(legacyReply.quoteCount, 4, 'an older host response without roundAddedCount still returns quoteCount')
  globalThis.fetch = realFetch

  // 1.2.13 — the main conversation keeps its reading position when its content
  // width changes (right sidebar open/close or width drag, window resize).
  {
    const scrollAnchor = clientTest.scrollAnchor()
    assert.ok(scrollAnchor && typeof scrollAnchor.mode === 'function' && typeof scrollAnchor.next === 'function', 'scroll anchor test hooks present')
    assert.equal(scrollAnchor.tailGap, 24, 'tail gap uses the 24px follow tolerance of DSH')
    assert.equal(scrollAnchor.settleMs, 220, 'the locked anchor is released after a 220ms quiet time')

    // Mode thresholds: tail (following / <= 24px), bottom (gap < one viewport), centre.
    assert.equal(scrollAnchor.mode({ followingTail: true, bottomGap: 400, clientHeight: 600 }), 'tail', 'following the tail is always tail mode')
    assert.equal(scrollAnchor.mode({ followingTail: false, scrollTop: 876, floor: 900, bottomGap: 24, clientHeight: 600 }), 'tail', 'a 24px gap is tail mode')
    assert.equal(scrollAnchor.mode({ followingTail: false, bottomGap: 25, clientHeight: 600 }), 'bottom', 'a gap above 24px in the bottom screen is bottom mode')
    assert.equal(scrollAnchor.mode({ followingTail: false, bottomGap: 599, clientHeight: 600 }), 'bottom', 'just under one screen from the floor is bottom mode')
    assert.equal(scrollAnchor.mode({ followingTail: false, bottomGap: 600, clientHeight: 600 }), 'center', 'a full screen above the floor is center mode')
    assert.equal(scrollAnchor.mode({ followingTail: false, scrollTop: 100, floor: 1000, clientHeight: 500 }), 'center', 'bottomGap is derived from floor - scrollTop when omitted')
    assert.equal(scrollAnchor.mode({ followingTail: false, scrollTop: 0, floor: 0, clientHeight: 600 }), 'tail', 'an empty transcript stays at the floor')

    assert.equal(scrollAnchor.clamp(120, 100), 100, 'scrollTop clamps to the floor')
    assert.equal(scrollAnchor.clamp(-5, 100), 0, 'scrollTop clamps at the top')
    assert.equal(scrollAnchor.clamp(NaN, 100), 0, 'a non-finite offset becomes 0')
    assert.equal(scrollAnchor.clamp(50, -3), 0, 'a negative floor still clamps to 0')

    assert.equal(scrollAnchor.next('tail', { bottomGap: 0 }, { scrollTop: 900, floor: 1100, anchorTop: null }), 1100, 'tail mode lands on the new floor')
    assert.equal(scrollAnchor.next('bottom', { bottomGap: 200 }, { scrollTop: 900, floor: 1100, anchorTop: null }), 900, 'bottom mode keeps the old floor distance')
    assert.equal(scrollAnchor.next('bottom', { bottomGap: 200 }, { scrollTop: 900, floor: 850, anchorTop: null }), 650, 'bottom mode follows a smaller floor')
    assert.equal(scrollAnchor.next('bottom', { bottomGap: 200 }, { scrollTop: 20, floor: 100, anchorTop: null }), 0, 'bottom mode clamps at 0')
    assert.equal(scrollAnchor.next('center', { anchorTop: 300 }, { scrollTop: 800, floor: 1600, anchorTop: 330 }), 830, 'center mode moves by the anchor delta')
    assert.equal(scrollAnchor.next('center', { anchorTop: 300 }, { scrollTop: 800, floor: 1600, anchorTop: 280 }), 780, 'center mode moves up when the anchor rises')
    assert.equal(scrollAnchor.next('center', { anchorTop: 300 }, { scrollTop: 0, floor: 1600, anchorTop: 100 }), 0, 'center mode clamps at the top')
    assert.equal(scrollAnchor.next('center', { anchorTop: 300 }, { scrollTop: 1590, floor: 1600, anchorTop: 320 }), 1600, 'center mode clamps at the floor')
    assert.equal(scrollAnchor.next('center', { anchorTop: null }, { scrollTop: 0, floor: 500, anchorTop: 10 }), null, 'center mode without a lock anchor does nothing')
    assert.equal(scrollAnchor.next('center', { anchorTop: 100 }, { scrollTop: 0, floor: 500, anchorTop: null }), null, 'center mode without a new measurement does nothing')

    assert.ok(quoteClientSource.includes('installMainScrollAnchor(ctx)'), 'the main scroll anchor is installed by apply()')
    assert.ok(quoteClientSource.includes("scroller.querySelector('[data-chat-following-tail]')"), 'the anchor reads the following-tail marker of DSH')
    assert.ok(quoteClientSource.includes('caretRangeFromPoint'), 'the centre line is found with a caret probe')
    assert.ok(quoteClientSource.includes("scroller.querySelector('[data-chat-flow]')"), '1.2.14: the message column is observed for the same-frame reflow')
    assert.ok(quoteClientSource.includes('flowColumnWidth'), '1.2.14: the column width is tracked so height-only changes still never compensate')
    assert.ok(quoteClientSource.includes('else if (reflowed) compensate()'), '1.2.14: a same-frame column reflow compensates again while the anchor is locked')
  }

  {
    const scrollAnchor = clientTest.scrollAnchor()
    // Fake DOM: one main conversation scroller whose reflow is driven by layout.
    const Element = fakeDom.Element
    const body = fakeDom.document.body
    const chatContent = new Element('div')
    chatContent.setAttribute('data-conversation-content', '')
    chatContent.setAttribute('data-conversation-region', 'chat')
    chatContent.setAttribute('data-conversation-session', 'session-scroll-anchor')
    const scroller = new Element('div')
    scroller.setAttribute('data-conversation-scroll', '')
    scroller.clientWidth = 600
    scroller.clientHeight = 400
    scroller.scrollHeight = 2000
    scroller.scrollTop = 800
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 }
    chatContent.appendChild(scroller)
    body.appendChild(chatContent)
    const followingMarker = new Element('div')
    scroller.appendChild(followingMarker)
    // A bigger conversation inside the right sidebar must never become the anchor target.
    const sidePanel = new Element('div')
    sidePanel.setAttribute('data-sidebar-right-session', 'session-scroll-anchor')
    const sideContent = new Element('div')
    sideContent.setAttribute('data-conversation-content', '')
    sideContent.setAttribute('data-conversation-region', 'chat')
    const sideScroller = new Element('div')
    sideScroller.setAttribute('data-conversation-scroll', '')
    sideScroller.clientWidth = 900
    sideScroller.clientHeight = 500
    sideContent.appendChild(sideScroller)
    sidePanel.appendChild(sideContent)
    body.appendChild(sidePanel)

    const anchorText = { nodeType: 3, data: 'the line the reader is looking at', parentElement: scroller }
    const layout = { anchorTop: 1000 }
    let caretCalls = 0
    const originalCreateRange = fakeDom.document.createRange
    fakeDom.document.createRange = () => {
      let node = null
      return {
        setStart(value) { node = value },
        setEnd() {},
        getClientRects() {
          if (node !== anchorText) return []
          return [{ top: scroller.rect.top + layout.anchorTop - scroller.scrollTop, height: 20 }]
        },
        getBoundingClientRect() { return { top: 0, height: 0, width: 0 } },
      }
    }
    fakeDom.document.caretRangeFromPoint = () => {
      caretCalls += 1
      return { startContainer: anchorText, startOffset: 9 }
    }
    const triggerResize = () => {
      const observer = resizeObservers.find((item) => item.targets.has(scroller))
      assert.ok(observer, 'the main scroller is observed by a ResizeObserver')
      observer.callback([])
    }

    scrollAnchor.sync()
    let anchorState = scrollAnchor.state()
    assert.equal(anchorState.scroller, scroller, 'sync attaches the main conversation scroller and ignores the side-panel one')
    assert.equal(anchorState.snapshot.mode, 'center', '800px above the floor (two viewports) uses the centre line')
    assert.equal(anchorState.snapshot.anchorTop, 300, 'the anchor is the text line at the vertical middle (100 + 1000 - 800)')
    assert.equal(caretCalls, 1, 'the middle line is probed once before the drag')
    const lockedAnchor = anchorState.snapshot.anchor
    assert.equal(lockedAnchor.kind, 'text', 'the centre anchor is a text node + character index, not a block')

    // Frame 1: 600 -> 520px; the text above the anchor grows by 120px.
    scroller.clientWidth = 520
    scroller.scrollHeight = 2120
    layout.anchorTop = 1120
    triggerResize()
    assert.equal(scroller.scrollTop, 920, 'frame 1 compensates by +120 so the anchor stays at screen top 300')
    assert.equal(caretCalls, 1, 'compensation measures the locked anchor instead of probing the centre again')
    anchorState = scrollAnchor.state()
    assert.ok(anchorState.locked !== null, 'the anchor stays locked while the width keeps changing')
    assert.equal(anchorState.locked.anchor, lockedAnchor, 'the locked anchor is the same object (never re-picked per frame)')

    // Frame 2: 520 -> 480px, same locked anchor.
    scroller.clientWidth = 480
    scroller.scrollHeight = 2250
    layout.anchorTop = 1250
    triggerResize()
    assert.equal(scroller.scrollTop, 1050, 'frame 2 compensates by +130 on the same anchor')
    assert.equal(caretCalls, 1, 'still no new centre probe during the drag')
    assert.equal(scrollAnchor.state().locked.anchor, lockedAnchor, 'the anchor survives the second width step')

    // Settle: verify once, release the lock, and only now re-pick the middle line.
    scrollAnchor.settle()
    assert.equal(scroller.scrollTop, 1050, 'settle verification leaves the anchor exactly where it is')
    assert.equal(scrollAnchor.state().locked, null, 'the drag lock is released after the quiet time')
    assert.equal(caretCalls, 2, 'the centre is probed again only after the drag settles')
    assert.equal(scrollAnchor.state().snapshot.anchorTop, 300, 'the settled snapshot still sees the anchor at screen top 300')

    fakeDom.document.createRange = originalCreateRange
    delete fakeDom.document.caretRangeFromPoint
    chatContent.remove()
    sidePanel.remove()
  }

  {
    const scrollAnchor = clientTest.scrollAnchor()
    const Element = fakeDom.Element
    const body = fakeDom.document.body
    const chatContent = new Element('div')
    chatContent.setAttribute('data-conversation-content', '')
    chatContent.setAttribute('data-conversation-region', 'chat')
    chatContent.setAttribute('data-conversation-session', 'session-scroll-anchor-2')
    const scroller = new Element('div')
    scroller.setAttribute('data-conversation-scroll', '')
    scroller.clientWidth = 600
    scroller.clientHeight = 400
    scroller.scrollHeight = 2000
    scroller.scrollTop = 1500
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 }
    chatContent.appendChild(scroller)
    body.appendChild(chatContent)
    const followingMarker = new Element('div')
    scroller.appendChild(followingMarker)
    const anchorText = { nodeType: 3, data: 'bottom and tail fixture line', parentElement: scroller }
    const layout = { anchorTop: 1000 }
    let caretCalls = 0
    const originalCreateRange = fakeDom.document.createRange
    fakeDom.document.createRange = () => {
      let node = null
      return {
        setStart(value) { node = value },
        setEnd() {},
        getClientRects() {
          if (node !== anchorText) return []
          return [{ top: scroller.rect.top + layout.anchorTop - scroller.scrollTop, height: 20 }]
        },
        getBoundingClientRect() { return { top: 0, height: 0, width: 0 } },
      }
    }
    fakeDom.document.caretRangeFromPoint = () => {
      caretCalls += 1
      return { startContainer: anchorText, startOffset: 5 }
    }
    const triggerResize = () => {
      const observer = resizeObservers.find((item) => item.targets.has(scroller))
      assert.ok(observer, 'the main scroller is observed by a ResizeObserver')
      observer.callback([])
    }

    scrollAnchor.sync()
    assert.equal(scrollAnchor.state().snapshot.mode, 'bottom', '100px above the floor is the bottom screen')
    scroller.clientWidth = 560
    scroller.scrollHeight = 2100
    triggerResize()
    assert.equal(scroller.scrollTop, 1600, 'bottom mode keeps the same 100px distance from the new floor')
    assert.equal(caretCalls, 0, 'bottom mode never probes a text anchor')
    scrollAnchor.settle()
    assert.equal(scrollAnchor.state().snapshot.mode, 'bottom', 'the settled state is still bottom mode')

    // DSH following-tail marker, then the 24px gap fallback.
    followingMarker.setAttribute('data-chat-following-tail', '')
    scroller.dispatch('scroll', {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(scrollAnchor.state().snapshot.mode, 'tail', 'the following-tail marker wins')
    scroller.clientWidth = 460
    scroller.scrollHeight = 2150
    triggerResize()
    assert.equal(scroller.scrollTop, 1750, 'tail mode stays pinned to the new floor (2150 - 400)')
    scrollAnchor.settle()
    followingMarker.removeAttribute('data-chat-following-tail')
    scroller.scrollTop = 1740
    scroller.dispatch('scroll', {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(scrollAnchor.state().snapshot.mode, 'tail', 'a 10px gap without the attribute is tail mode too')

    // Reset to a centre situation, sync the width tracker, then a height-only resize.
    scroller.clientWidth = 600
    scroller.clientHeight = 400
    scroller.scrollHeight = 2000
    scroller.scrollTop = 800
    layout.anchorTop = 1000
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 }
    scroller.dispatch('scroll', {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(scrollAnchor.state().snapshot.mode, 'center', 'the reset lands back in centre mode')
    triggerResize()
    scrollAnchor.settle()
    assert.equal(scroller.scrollTop, 800, 'a width sync with an already-correct anchor does not move the scroll position')
    scroller.clientHeight = 300
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 400, width: 600, height: 300 }
    triggerResize()
    assert.equal(scroller.scrollTop, 800, 'a height-only resize is not a width reflow and never writes scrollTop')
    assert.equal(scrollAnchor.state().locked, null, 'a height-only resize does not start a drag lock')

    fakeDom.document.createRange = originalCreateRange
    delete fakeDom.document.caretRangeFromPoint
  }

  // 1.2.14 — DSH publishes its width CSS variables from its own ResizeObserver
  // callbacks, which can run after ours in the same frame: the message column
  // reflows once more after our first compensation. The column is observed too,
  // so that second resize observation compensates the same locked anchor again
  // before the frame is painted (the 1.2.13 jitter was a one-frame lag).
  {
    const scrollAnchor = clientTest.scrollAnchor()
    const Element = fakeDom.Element
    const body = fakeDom.document.body
    const chatContent = new Element('div')
    chatContent.setAttribute('data-conversation-content', '')
    chatContent.setAttribute('data-conversation-region', 'chat')
    chatContent.setAttribute('data-conversation-session', 'session-scroll-anchor-3')
    const scroller = new Element('div')
    scroller.setAttribute('data-conversation-scroll', '')
    scroller.clientWidth = 600
    scroller.clientHeight = 400
    scroller.scrollHeight = 2000
    scroller.scrollTop = 800
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 }
    chatContent.appendChild(scroller)
    body.appendChild(chatContent)
    const flow = new Element('div')
    flow.setAttribute('data-chat-flow', '')
    flow.rect = { left: 150, top: 100, right: 550, bottom: 1900, width: 400, height: 1800 }
    scroller.appendChild(flow)
    const anchorText = { nodeType: 3, data: 'the line the reader is looking at', parentElement: flow }
    const layout = { anchorTop: 1000 }
    let caretCalls = 0
    const originalCreateRange = fakeDom.document.createRange
    fakeDom.document.createRange = () => {
      let node = null
      return {
        setStart(value) { node = value },
        setEnd() {},
        getClientRects() {
          if (node !== anchorText) return []
          return [{ top: scroller.rect.top + layout.anchorTop - scroller.scrollTop, height: 20 }]
        },
        getBoundingClientRect() { return { top: 0, height: 0, width: 0 } },
      }
    }
    fakeDom.document.caretRangeFromPoint = () => {
      caretCalls += 1
      return { startContainer: anchorText, startOffset: 9 }
    }
    const observerFor = () => resizeObservers.find((item) => item.targets.has(scroller))
    const triggerResize = () => {
      const observer = observerFor()
      assert.ok(observer, 'the main scroller is observed by a ResizeObserver')
      observer.callback([])
    }

    scrollAnchor.sync()
    let anchorState = scrollAnchor.state()
    assert.equal(anchorState.snapshot.mode, 'center', '1.2.14 fixture: two viewports above the floor uses the centre line')
    assert.equal(anchorState.snapshot.anchorTop, 300, '1.2.14 fixture: the anchor is the text line at screen top 300')
    assert.ok(observerFor().targets.has(flow), '1.2.14: the [data-chat-flow] message column is observed alongside the scroller')
    const lockedAnchor = anchorState.snapshot.anchor

    // Frame 1, RO pass 1: the scroller narrowed, but DSH has not published its
    // new column width yet; the text has not reflowed so the anchor is still put.
    scroller.clientWidth = 520
    triggerResize()
    assert.equal(scroller.scrollTop, 800, '1.2.14 pass 1: no reflow yet, so the anchor stays exactly where it was')
    assert.equal(scrollAnchor.state().locked.mode, 'center', 'the width change locks the anchor before the second pass')
    assert.equal(caretCalls, 1, '1.2.14 pass 1: locking measures the locked anchor, never re-probes the centre')

    // Same frame, RO pass 2: DSH's width variable reflowed the column (400 -> 340)
    // and pushed the anchored line down 120px. No scroller width change here.
    flow.rect.width = 340
    flow.rect.right = 150 + 340
    layout.anchorTop = 1120
    scroller.scrollHeight = 2120
    triggerResize()
    assert.equal(scroller.scrollTop, 920, '1.2.14 pass 2: the same-frame column reflow is compensated immediately (no one-frame lag)')
    assert.equal(caretCalls, 1, '1.2.14 pass 2: the locked anchor is re-measured, not re-picked')
    assert.equal(scrollAnchor.state().locked.anchor, lockedAnchor, '1.2.14 pass 2: the same anchor object survives the second resize observation')

    // Frame 2: width change in pass 1, then another width-variable reflow in pass 2.
    scroller.clientWidth = 480
    triggerResize()
    assert.equal(scroller.scrollTop, 920, '1.2.14 frame 2 pass 1: the already-anchored line is left alone')
    flow.rect.width = 300
    flow.rect.right = 150 + 300
    layout.anchorTop = 1250
    scroller.scrollHeight = 2250
    triggerResize()
    assert.equal(scroller.scrollTop, 1050, '1.2.14 frame 2 pass 2: the anchor is back at screen top 300 (920 + 430 - 300)')
    assert.equal(caretCalls, 1, '1.2.14: still no centre probe during the drag')
    assert.equal(scrollAnchor.state().locked.anchor, lockedAnchor, '1.2.14: still the one locked anchor object')

    // Settle verifies once, leaves the anchor exactly there and only then re-picks.
    scrollAnchor.settle()
    assert.equal(scroller.scrollTop, 1050, '1.2.14 settle: verify leaves the anchor exactly where it is')
    assert.equal(scrollAnchor.state().locked, null, '1.2.14 settle: the drag lock is released')
    assert.equal(caretCalls, 2, '1.2.14 settle: the centre is probed again only after the drag settles')
    assert.equal(scrollAnchor.state().snapshot.anchorTop, 300, '1.2.14 settle: the recaptured snapshot sees the anchor at screen top 300')

    // 1.2.14: a scroller remount (conversation switched) must drop the old
    // message column from the observer too, not only the old scroller.
    const nextContent = new Element('div')
    nextContent.setAttribute('data-conversation-content', '')
    nextContent.setAttribute('data-conversation-region', 'chat')
    nextContent.setAttribute('data-conversation-session', 'session-scroll-anchor-3b')
    const nextScroller = new Element('div')
    nextScroller.setAttribute('data-conversation-scroll', '')
    nextScroller.clientWidth = 700
    nextScroller.clientHeight = 400
    nextScroller.scrollHeight = 2000
    nextScroller.scrollTop = 800
    nextScroller.rect = { left: 100, top: 100, right: 800, bottom: 500, width: 700, height: 400 }
    nextContent.appendChild(nextScroller)
    body.appendChild(nextContent)
    const nextFlow = new Element('div')
    nextFlow.setAttribute('data-chat-flow', '')
    nextFlow.rect = { left: 150, top: 100, right: 650, bottom: 1900, width: 500, height: 1800 }
    nextScroller.appendChild(nextFlow)
    scrollAnchor.sync()
    const nextObserver = resizeObservers.find((item) => item.targets.has(nextScroller))
    assert.ok(nextObserver, '1.2.14: sync attaches the replacement scroller')
    assert.equal(nextObserver.targets.has(scroller), false, '1.2.14: the replaced scroller is no longer observed')
    assert.equal(nextObserver.targets.has(flow), false, '1.2.14: the old message column is no longer observed after the scroller is replaced')
    assert.equal(nextObserver.targets.has(nextFlow), true, '1.2.14: the replacement message column is observed')
    nextContent.remove()

    fakeDom.document.createRange = originalCreateRange
    delete fakeDom.document.caretRangeFromPoint
    chatContent.remove()
  }

  {
    // 1.2.14 bottom mode: a same-frame column reflow is compensated too, while a
    // height-only change during the locked episode still never writes scrollTop.
    const scrollAnchor = clientTest.scrollAnchor()
    const Element = fakeDom.Element
    const body = fakeDom.document.body
    const chatContent = new Element('div')
    chatContent.setAttribute('data-conversation-content', '')
    chatContent.setAttribute('data-conversation-region', 'chat')
    chatContent.setAttribute('data-conversation-session', 'session-scroll-anchor-4')
    const scroller = new Element('div')
    scroller.setAttribute('data-conversation-scroll', '')
    scroller.clientWidth = 600
    scroller.clientHeight = 400
    scroller.scrollHeight = 2000
    scroller.scrollTop = 1500
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 }
    chatContent.appendChild(scroller)
    body.appendChild(chatContent)
    const flow = new Element('div')
    flow.setAttribute('data-chat-flow', '')
    flow.rect = { left: 150, top: 100, right: 550, bottom: 1900, width: 400, height: 1800 }
    scroller.appendChild(flow)
    const observerFor = () => resizeObservers.find((item) => item.targets.has(scroller))
    const triggerResize = () => {
      const observer = observerFor()
      assert.ok(observer, 'the main scroller is observed by a ResizeObserver')
      observer.callback([])
    }

    scrollAnchor.sync()
    assert.equal(scrollAnchor.state().snapshot.mode, 'bottom', '1.2.14 bottom fixture: 100px above the floor is the bottom screen')
    scroller.clientWidth = 520
    triggerResize()
    assert.equal(scroller.scrollTop, 1500, '1.2.14 bottom pass 1: no reflow yet, the bottom gap is still 100px')
    assert.equal(scrollAnchor.state().locked.mode, 'bottom', 'the width change locks the bottom gap')
    flow.rect.width = 340
    flow.rect.right = 150 + 340
    scroller.scrollHeight = 2120
    triggerResize()
    assert.equal(scroller.scrollTop, 1620, '1.2.14 bottom pass 2: the same-frame reflow keeps the 100px bottom gap (1720 - 100)')
    // Height-only change while locked: the column width is unchanged, so the
    // 1.2.13 rule (height-only changes never compensate) still holds.
    scroller.clientHeight = 300
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 400, width: 600, height: 300 }
    triggerResize()
    assert.equal(scroller.scrollTop, 1620, '1.2.14: a height-only resize during a locked episode never writes scrollTop')
    assert.ok(scrollAnchor.state().locked !== null, '1.2.14: the height-only observation keeps the lock')
    flow.rect.width = 300
    flow.rect.right = 150 + 300
    scroller.scrollHeight = 2200
    triggerResize()
    assert.equal(scroller.scrollTop, 1800, '1.2.14 bottom: another column reflow keeps the 100px bottom gap (1900 - 100)')
    scrollAnchor.settle()
    assert.equal(scroller.scrollTop, 1800, '1.2.14 bottom settle: verify leaves the anchor exactly where it is')
    assert.equal(scrollAnchor.state().locked, null, '1.2.14 bottom settle: the lock is released')
    assert.equal(scrollAnchor.state().snapshot.mode, 'bottom', '1.2.14 bottom settle: the recaptured snapshot is still bottom mode')
    scroller.clientHeight = 400
    scroller.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 }
    triggerResize()
    assert.equal(scroller.scrollTop, 1800, '1.2.14: a height-only resize after settle never writes scrollTop either')
    assert.equal(scrollAnchor.state().locked, null, '1.2.14: a height-only resize does not start a new lock')
    chatContent.remove()
  }

  // ---- archive cascade (new): archived-main side chats lose their browser state ----
  {
    const archivedMainA = 'session-71000000-0000-4000-8000-000000000001'
    const archivedMainB = 'session-71000000-0000-4000-8000-000000000002'
    const keptMain = 'session-71000000-0000-4000-8000-000000000003'
    const archivedSideA = 'session-72000000-0000-4000-8000-000000000001'
    const archivedSideB = 'session-72000000-0000-4000-8000-000000000002'
    const keptSide = 'session-72000000-0000-4000-8000-000000000003'
    const ls = globalThis.window.localStorage
    function savedSidebar(owner, tabs, activeTabId) {
      var ids = Object.keys(tabs)
      return JSON.stringify({ bySession: { [owner]: { layout: {
        nodes: { pane1: { kind: 'pane', id: 'pane1', host: 'dock', tabs: ids, activeTabId: activeTabId } },
        tabs: tabs, rootId: 'pane1', floats: [], activePaneId: 'pane1', expanded: true, mode: 'push',
      }, minted: 9 } } })
    }
    ls.setItem('dsh-quote-ask.sessions.v1', JSON.stringify({
      [archivedSideA]: { sideChatId: '73000000-0000-4000-8000-000000000001', sessionId: archivedSideA, mainSessionId: archivedMainA, fork: true, quotes: [], createdAt: 1 },
      [archivedSideB]: { sideChatId: '73000000-0000-4000-8000-000000000002', sessionId: archivedSideB, mainSessionId: archivedMainB, fork: true, quotes: [], createdAt: 2 },
      [keptSide]: { sideChatId: '73000000-0000-4000-8000-000000000003', sessionId: keptSide, mainSessionId: keptMain, fork: true, quotes: [], createdAt: 3 },
    }))
    ls.setItem('dsh-quote-ask.quote-history.v1', JSON.stringify({
      [archivedMainA]: [{ text: 'main A history', quotes: ['keep main A'] }],
      [archivedMainB]: [{ text: 'main B history', quotes: ['keep main B'] }],
      [archivedSideA]: [{ text: 'side A history', quotes: ['drop'] }],
      [archivedSideB]: [{ text: 'side B history', quotes: ['drop'] }],
      [keptMain]: [{ text: 'kept main history', quotes: ['keep'] }],
      [keptSide]: [{ text: 'kept side history', quotes: ['keep'] }],
    }))
    for (const side of [archivedSideA, archivedSideB, keptSide]) {
      ls.setItem('dsh.conversation.' + side, JSON.stringify({ draft: { text: 'draft ' + side } }))
      ls.setItem('dsh.conversation.' + side + '.view', '{"mode":"chat"}')
      ls.setItem('dsh.sidebar-right.v1.' + side, JSON.stringify({ bySession: { [side]: { layout: { nodes: {}, tabs: {}, rootId: 'pane1', floats: [], activePaneId: 'pane1', expanded: false, mode: 'push' }, minted: 0 } } }))
    }
    const layoutA = savedSidebar(archivedMainA, {
      tab7: { id: 'tab7', kind: 'files', contentId: 'dsh-resource://files/main-a', title: 'main-a files' },
      tab8: { id: 'tab8', kind: 'quoteask', contentId: 'dsh-resource://quoteask/session/' + archivedSideA, title: 'archived side A' },
    }, 'tab8')
    const layoutB = savedSidebar(archivedMainB, {
      tab9: { id: 'tab9', kind: 'quoteask', contentId: 'dsh-resource://quoteask/session/' + archivedSideB, title: 'archived side B' },
    }, 'tab9')
    const layoutKept = savedSidebar(keptMain, {
      tab10: { id: 'tab10', kind: 'quoteask', contentId: 'dsh-resource://quoteask/session/' + keptSide, title: 'kept side' },
    }, 'tab10')
    ls.setItem('dsh.sidebar-right.v1.' + archivedMainA, layoutA)
    ls.setItem('dsh.sidebar-right.v1.' + archivedMainB, layoutB)
    ls.setItem('dsh.sidebar-right.v1.' + keptMain, layoutKept)
    workspaceState.archived = [archivedMainA, archivedMainB]
    for (const listener of [...workspaceState.listeners]) listener()
    await new Promise((resolve) => setTimeout(resolve, 30))
    const entriesAfter = JSON.parse(ls.getItem('dsh-quote-ask.sessions.v1') || '{}')
    assert.deepEqual(Object.keys(entriesAfter), [keptSide], 'archived-main side entries removed; the unarchived side entry is kept')
    const historyAfter = JSON.parse(ls.getItem('dsh-quote-ask.quote-history.v1') || '{}')
    assert.equal(historyAfter[archivedSideA], undefined, 'archived side quote-history key removed')
    assert.equal(historyAfter[archivedSideB], undefined, 'second archived side quote-history key removed')
    assert.equal(historyAfter[archivedMainA].length, 1, 'archived main own quote-history key kept')
    assert.equal(historyAfter[archivedMainB].length, 1, 'second archived main own quote-history key kept')
    assert.equal(historyAfter[keptSide].length, 1, 'unarchived side quote-history kept')
    assert.equal(historyAfter[keptMain].length, 1, 'unarchived main quote-history kept')
    assert.equal(ls.getItem('dsh.conversation.' + archivedSideA), null, 'archived side draft removed')
    assert.equal(ls.getItem('dsh.conversation.' + archivedSideA + '.view'), null, 'archived side draft subkey removed')
    assert.notEqual(ls.getItem('dsh.conversation.' + keptSide), null, 'unarchived side draft kept')
    assert.equal(ls.getItem('dsh.sidebar-right.v1.' + archivedSideA), null, 'archived side own sidebar state removed')
    assert.notEqual(ls.getItem('dsh.sidebar-right.v1.' + keptSide), null, 'unarchived side sidebar state kept')
    const layoutAAfter = JSON.parse(ls.getItem('dsh.sidebar-right.v1.' + archivedMainA)).bySession[archivedMainA].layout
    assert.equal(layoutAAfter.tabs.tab8, undefined, 'quoteask tab pointing at the archived side removed from the saved main layout')
    assert.ok(layoutAAfter.tabs.tab7 !== undefined, 'other plugin tab in the same saved layout kept')
    assert.deepEqual(layoutAAfter.nodes.pane1.tabs, ['tab7'], 'pane tab list drops only the removed quoteask tab')
    assert.equal(layoutAAfter.nodes.pane1.activeTabId, 'tab7', 'activeTabId falls back to the surviving tab')
    const layoutBAfter = JSON.parse(ls.getItem('dsh.sidebar-right.v1.' + archivedMainB)).bySession[archivedMainB].layout
    assert.deepEqual(layoutBAfter.tabs, {}, 'the only quoteask tab of the second archived main is removed')
    assert.equal(layoutBAfter.nodes.pane1.activeTabId, undefined, 'empty pane drops its activeTabId')
    assert.equal(ls.getItem('dsh.sidebar-right.v1.' + keptMain), layoutKept, 'unarchived main saved layout is untouched')
    assert.equal(clientTest.archive().isSuppressed(archivedSideA), true, 'archived side close handler is suppressed')
    assert.ok(closedTabs.some((item) => item.sessionId === archivedMainA && item.tabId === 'tab8'), 'the live quoteask tab of the archived main is closed')
    assert.ok(closedTabs.some((item) => item.sessionId === archivedMainB && item.tabId === 'tab9'), 'the live quoteask tab of the second archived main is closed')
    assert.deepEqual(closedTabs.filter((item) => item.sessionId === keptMain), [], 'unarchived main tabs are never closed')
    registered.close[0].fn(archivedMainA, { kind: 'quoteask', contentId: 'dsh-resource://quoteask/session/' + archivedSideA })
    assert.equal(ls.getItem('dsh-quote-ask.closed-sessions.v1'), null, 'the suppressed close handler does not run cancelAndCleanup (/cleanup would unarchive)')
    assert.equal(clientTest.archive().reap(workspaceState.archived), 0, 'reaping archived sides twice is an idempotent no-op')
    workspaceState.archived = []
    for (const listener of [...workspaceState.listeners]) listener()
  }

  // ---- boot self-heal: fork entries whose marker is gone are pruned via side-status ----
  {
    const ls = globalThis.window.localStorage
    const deadSide = 'session-72000000-0000-4000-8000-000000000009'
    const liveSide = 'session-72000000-0000-4000-8000-000000000008'
    const liveMain = 'session-71000000-0000-4000-8000-000000000008'
    const entriesNow = JSON.parse(ls.getItem('dsh-quote-ask.sessions.v1') || '{}')
    const keptSides = Object.keys(entriesNow)
    entriesNow[deadSide] = { sideChatId: '73000000-0000-4000-8000-000000000009', sessionId: deadSide, mainSessionId: 'session-71000000-0000-4000-8000-000000000007', fork: true, quotes: [], createdAt: 7 }
    entriesNow[liveSide] = { sideChatId: '73000000-0000-4000-8000-000000000008', sessionId: liveSide, mainSessionId: liveMain, fork: true, quotes: [], createdAt: 8 }
    ls.setItem('dsh-quote-ask.sessions.v1', JSON.stringify(entriesNow))
    ls.setItem('dsh.conversation.' + deadSide, '{"draft":{"text":"dead entry"}}')
    const calls = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(options.body) })
      return { ok: true, status: 200, json: async () => ({ ok: true, alive: [liveSide, ...keptSides] }) }
    }
    let pruned = 0
    try {
      pruned = await clientTest.archive().prune()
    } finally {
      globalThis.fetch = originalFetch
    }
    assert.equal(pruned, 1, 'boot prune removes one dead fork entry')
    const entriesAfter = JSON.parse(ls.getItem('dsh-quote-ask.sessions.v1') || '{}')
    assert.equal(entriesAfter[deadSide], undefined, 'fork entry whose marker is gone is removed')
    assert.notEqual(entriesAfter[liveSide], undefined, 'fork entry with a live marker is kept')
    assert.deepEqual(Object.keys(entriesAfter).sort(), [...keptSides, liveSide].sort(), 'kept entries are untouched')
    assert.equal(ls.getItem('dsh.conversation.' + deadSide), null, 'dead fork entry draft removed')
    assert.equal(calls.length, 1, 'one host side-status query')
    assert.ok(calls[0].url.includes('/dsh-quote-ask/side-status'), 'the query goes to the side-status route')
    assert.deepEqual(calls[0].body.sessionIds.slice().sort(), Object.keys(entriesNow).sort(), 'the query names every fork entry candidate')
  }

  rmSync(TMP_HOME, { recursive: true, force: true })
  console.log('ALL CHECKS PASSED')
  if (logs.length > 0) console.log('host warnings: ' + logs.join(' | '))
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error)
  process.exitCode = 1
})
