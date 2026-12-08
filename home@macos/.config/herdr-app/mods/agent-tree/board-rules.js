export const TASK_STATUSES = ['pending', 'active', 'blocked', 'done', 'dropped']

export function emptyStatus(terminal) {
  return {
    version: 1,
    terminal,
    name: null,
    task: null,
    summary: null,
    needs_you: null,
    needs_you_at: null,
    waiting_on: null,
    tasks: [],
    report: null,
    links: [],
    children: [],
    updated_at: 0,
  }
}

const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

// Files are written by agents, so read them defensively and keep only known fields.
export function normalizeStatus(raw, terminal) {
  const base = emptyStatus(terminal)
  if (!raw || typeof raw !== 'object') return base
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : []
  return {
    ...base,
    name: str(raw.name, 60),
    task: str(raw.task, 200),
    summary: str(raw.summary, 400),
    needs_you: str(raw.needs_you, 400),
    needs_you_at: Number(raw.needs_you_at) || null,
    waiting_on:
      raw.waiting_on && typeof raw.waiting_on === 'object' && str(raw.waiting_on.what, 300)
        ? { who: str(raw.waiting_on.who, 60), what: str(raw.waiting_on.what, 300) }
        : null,
    tasks: tasks
      .filter(t => t && str(t.id, 60) && str(t.title, 200))
      .slice(0, 200)
      .map(t => ({
        id: str(t.id, 60),
        title: str(t.title, 200),
        parent: str(t.parent, 60),
        status: TASK_STATUSES.includes(t.status) ? t.status : 'pending',
        note: str(t.note, 400),
        created_at: Number(t.created_at) || null,
      })),
    report:
      raw.report && str(raw.report.text, 1000)
        ? { text: str(raw.report.text, 1000), at: Number(raw.report.at) || 0 }
        : null,
    links: (Array.isArray(raw.links) ? raw.links : [])
      .filter(l => l && /^https?:\/\//.test(String(l.url)))
      .slice(0, 20)
      .map(l => ({ label: str(l.label, 80) ?? String(l.url).slice(0, 80), url: String(l.url).slice(0, 500), state: str(l.state, 60) })),
    children: (Array.isArray(raw.children) ? raw.children : [])
      .filter(c => c && /^[A-Za-z0-9_/-]{1,64}$/.test(String(c.terminal)))
      .slice(0, 50)
      .map(c => ({ terminal: String(c.terminal), role: str(c.role, 60) })),
    updated_at: Number(raw.updated_at) || 0,
  }
}

export const GROUPS = [
  { id: 'needs_you', label: 'Needs you' },
  { id: 'waiting', label: 'Waiting on others' },
  { id: 'unread', label: 'Finished, not read yet' },
  { id: 'working', label: 'Working' },
  { id: 'idle', label: 'Idle' },
]

// Leaf progress: parents only group their children. Dropped tasks leave the count.
export function progressOf(tasks) {
  const live = tasks.filter(t => t.status !== 'dropped')
  const parents = new Set(live.map(t => t.parent).filter(Boolean))
  const leaves = live.filter(t => !parents.has(t.id))
  const count = s => leaves.filter(t => t.status === s).length
  return { total: leaves.length, done: count('done'), active: count('active'), blocked: count('blocked'), pending: count('pending') }
}

// A group's status follows its children, so the agent only ever updates leaves.
export function taskTree(tasks) {
  const live = tasks.filter(t => t.status !== 'dropped')
  const children = new Map()
  for (const t of live) {
    const key = t.parent && live.some(p => p.id === t.parent) ? t.parent : null
    if (!children.has(key)) children.set(key, [])
    children.get(key).push(t)
  }
  const build = (parent, depth) =>
    (children.get(parent) ?? []).flatMap(t => {
      const kids = build(t.id, depth + 1)
      let status = t.status
      if (kids.length) {
        const direct = kids.filter(k => k.depth === depth + 1).map(k => k.status)
        status = direct.every(s => s === 'done') ? 'done'
          : direct.includes('active') ? 'active'
          : direct.includes('blocked') ? 'blocked'
          : direct.includes('done') ? 'active' : 'pending'
      }
      return [{ id: t.id, title: t.title, note: t.note, status, depth }, ...kids]
    })
  return build(null, 0)
}

function seenTurn(terminal) {
  const n = Number(terminal.labels?.['herdr.seen'])
  return Number.isFinite(n) ? n : null
}

// An ask is answered once the agent has started working again after making it; agents often move on without clearing it
export function openAsk(terminal, status) {
  if (!status?.needs_you) return null
  const resumed = terminal?.status?.state === 'working' && (terminal.state_ms ?? 0) > (status.needs_you_at ?? 0)
  return resumed ? null : status.needs_you
}

export function classify(terminal, status) {
  const state = terminal?.status?.state ?? null
  if (state === 'blocked') return { group: 'needs_you', reason: 'herdr' }
  if (openAsk(terminal, status)) return { group: 'needs_you', reason: 'status' }
  if (status?.waiting_on) return { group: 'waiting', reason: 'status' }
  if (state === 'done') {
    const seen = seenTurn(terminal)
    // herdr marks a terminal seen up to a turn; a finished turn after that is a result nobody has read yet.
    // It gets its own group so that real questions in Needs you are not buried under finished work.
    if (seen !== null && terminal.turn > seen) return { group: 'unread', reason: 'unread' }
  }
  if (state === 'working') return { group: 'working', reason: 'herdr' }
  return { group: 'idle', reason: null }
}

// herdr sends a question prompt as "answer: <question> (<option> · <option> (Recommended))".
// Returns the question and the options, or the whole text as the question when it has no trailing option list.
export function parseQuestion(msg) {
  const text = String(msg ?? '').replace(/^answer:\s*/, '').trim()
  if (!text.endsWith(')')) return { question: text, options: [] }
  let depth = 0
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ')') depth++
    else if (text[i] === '(' && --depth === 0) {
      const inner = text.slice(i + 1, -1)
      const options = inner.split(' · ').map(s => s.trim()).filter(Boolean)
      // A lone parenthetical such as "(PR #14)" is part of the question, not a choice
      if (options.length < 2) return { question: text, options: [] }
      return {
        question: text.slice(0, i).trim(),
        options: options.map(label => ({ label: label.replace(/\s*\(Recommended\)$/, ''), recommended: /\(Recommended\)$/.test(label) })),
      }
    }
  }
  return { question: text, options: [] }
}

// Journals written before herdr events were narrowed still hold turn-by-turn state changes; they stay in the file but not on the timeline
export const onTimeline = event =>
  event.kind !== 'agent_seen' && (event.kind !== 'herdr_state' || event.to === 'blocked')

// What kind of work a link points at, judged from the URL shapes of GitHub, GitLab, Linear and Jira
const KINDS = [
  ['pr', /\/pull\/\d+(?:[/?#]|$)|\/merge_requests\/\d+(?:[/?#]|$)/],
  ['issue', /github\.com\/[^/]+\/[^/]+\/issues\/\d+(?:[/?#]|$)|\/-\/issues\/\d+(?:[/?#]|$)|linear\.app\/[^/]+\/issue\/[A-Za-z][A-Za-z0-9]*-\d+|\/browse\/[A-Z][A-Z0-9]*-\d+(?:[/?#]|$)/],
]

export function linkKind(url) {
  for (const [kind, pattern] of KINDS) if (pattern.test(url ?? '')) return kind
  return 'other'
}

const ORDER = { issue: 0, pr: 1, other: 2 }
export const byKind = (a, b) => ORDER[linkKind(a.url)] - ORDER[linkKind(b.url)]

// Herdr's state word and report object can arrive separately.
export function agentTerminal(agent, terminal) {
  const report = typeof terminal?.status === 'object' && terminal.status !== null ? terminal.status : terminal?.report
  return {
    address: agent.address,
    status: {
      state: (typeof terminal?.status === 'string' ? terminal.status : terminal?.status?.state) || agent.status,
      msg: report?.msg ?? null,
      app: report?.app ?? agent.app,
    },
    state_ms: agent.since,
    turn: terminal?.turn,
    labels: terminal?.labels,
    title: terminal?.title || agent.title,
    cwd: terminal?.foreground?.cwd || terminal?.cwd,
    created_ms: terminal?.created_ms,
  }
}

// Row counts use the same leaves as the board's progress bar.
export function rowBadges(status, term) {
  if (!status) return null
  const { done, total } = progressOf(status.tasks)
  return { progress: total ? `${done}/${total}` : null, done, total, ask: openAsk(term, status), waiting: status.waiting_on ? (status.waiting_on.who ?? 'someone') : null }
}

// Format an elapsed duration, rather than an epoch timestamp.
export function ago(ms) {
  const m = Math.floor(ms / 60000)
  const h = Math.floor(m / 60)
  return `${m < 1 ? '<1m' : m < 60 ? `${m}m` : h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`} ago`
}

// Local time without locale-dependent punctuation or a midnight value of 24.
export function clock(ms) {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

// Invalid journal lines must not hide the remaining history.
export function parseEventLines(text, address, limit = 40) {
  const events = []
  for (const line of text.split('\n')) {
    try {
      const e = JSON.parse(line)
      if (e && e.agent === address && onTimeline(e)) events.push(e)
    } catch { /* A partial append is retried on the next read. */ }
  }
  return limit > 0 ? events.slice(-limit).reverse() : []
}

const MARKS = { done: '✓', active: '◐', blocked: '!', pending: '○' }
const WORDS = { active: 'in progress', pending: 'pending', blocked: 'blocked', done: 'done', dropped: 'dropped' }
const LINK_LABEL = { pr: 'PR', issue: 'Issue', other: 'Link' }

// Keep event wording aligned with the web timeline; child names are their ids.
function describe(e) {
  switch (e.kind) {
    case 'task_changed': return [e.to === 'done' ? 'ok' : e.to === 'blocked' ? 'bad' : e.to === 'active' ? 'run' : 'hollow', null, `${e.title} → ${WORDS[e.to] ?? e.to}`, e.note]
    case 'message': return ['ring-msg', `From ${e.from ?? 'someone'}`, e.text]
    case 'answered': return ['ring-msg', 'You chose', e.text, e.question]
    case 'child_added': return ['ring-msg', 'Launched', `${e.child}${e.role ? ` (${e.role})` : ''}`]
    case 'link_changed': return ['ring-link', LINK_LABEL[linkKind(e.url)], `${e.label} ${e.to ?? 'no state'}`]
    case 'task_added': return ['hollow', 'Task', e.title]
    case 'plan': return ['run', 'Plan', `${e.count} tasks`, e.titles.join(' / ')]
    case 'task_removed': return ['hollow', 'Removed', e.title]
    case 'task_set': return ['run', 'Now', e.text]
    case 'needs_you': return ['you', 'Asks you', e.text]
    case 'needs_you_cleared': return ['hollow', 'Answered', e.text]
    case 'waiting_on': return ['wait', `Waits on ${e.who ?? 'someone'}`, e.text]
    case 'waiting_cleared': return ['hollow', 'No longer waiting', e.text]
    case 'report': return ['ring-you', 'Report', e.text]
    case 'link_added': return ['ring-link', LINK_LABEL[linkKind(e.url)], linkKind(e.url) === 'pr' ? `${e.label} opened${e.state ? ` (${e.state})` : ''}` : `${e.label}${e.state ? ` (${e.state})` : ''}`]
    case 'agent_seen': return ['hollow', 'herdr', `${e.app} ${e.state ?? ''}`]
    case 'herdr_state':
      if (e.to === 'blocked') return ['you', 'Question', e.text == null ? 'waiting for you' : parseQuestion(e.text).question]
      return [e.to === 'done' ? 'ok' : e.to === 'working' ? 'run' : 'hollow', 'herdr', `${e.from ?? '?'} → ${e.to ?? 'gone'}`]
    default: return ['hollow', e.kind, '']
  }
}

// Input is newest first; adjacent task additions become one plan entry.
export function timelineLines(events) {
  const out = []
  // PRs are followed elsewhere (attentionist), so the mod leaves them out entirely
  for (const e of events.filter(e => !((e.kind === 'link_added' || e.kind === 'link_changed') && linkKind(e.url) === 'pr'))) {
    const last = out.at(-1)
    if (e.kind === 'task_added' && last && (last.kind === 'task_added' || last.kind === 'plan') && last.agent === e.agent) {
      const titles = last.kind === 'plan' ? last.titles : [last.title]
      out[out.length - 1] = { ...last, kind: 'plan', count: (last.count ?? 1) + 1, titles: [e.title, ...titles] }
    } else out.push(e)
  }
  return out.map(e => {
    const [tone, label, text, note] = describe(e)
    return { at: e.at, tone, label: label ?? null, text, note: note ?? null }
  })
}

// All detail data stays usable without a DOM or filesystem.
export function detailModel({ status, term, events = [], now = Date.now(), home }) {
  const started = status?.tasks.reduce((min, t) => t.created_at && (min === null || t.created_at < min) ? t.created_at : min, null) ?? term?.created_ms ?? null
  const facts = [
    { label: 'Lane', value: `${term?.labels?.['herdr.space'] ? 'from herdr' : 'from hc'}${status ? ' · status file' : ''}` },
    { label: 'Pane', value: [term?.address, term?.status?.state].filter(Boolean).join(' · ') },
    { label: 'Where', value: tildePath(term?.cwd, home) },
    { label: 'Started', value: started === null ? null : `${ago(now - started)} (${clockSeconds(started)})` },
    { label: 'Status', value: status ? `file updated ${ago(now - status.updated_at)} (${clockSeconds(status.updated_at)})` : 'no status file' },
  ]
  // The header word follows the web's group, so an open ask reads NEEDS YOU, not herdr's IDLE
  const STATE_WORDS = { needs_you: 'NEEDS YOU', waiting: 'WAITING', unread: 'UNREAD' }
  const stateWord = STATE_WORDS[classify(term, status).group] ?? term?.status?.state?.toUpperCase() ?? null
  if (!status) return { name: null, task: null, line: null, group: null, groupLabel: null, progress: null, percent: null, stateWord, tasks: [], ask: null, waiting: null, report: null, links: [], facts, timeline: [] }
  const { group } = classify(term, status)
  const progress = progressOf(status.tasks)
  return {
    name: status.name, task: status.task, line: status.summary || status.report?.text || null,
    group, groupLabel: GROUPS.find(g => g.id === group).label,
    progress, percent: progress.total ? Math.round(progress.done / progress.total * 100) : null, stateWord,
    tasks: taskTree(status.tasks).map(t => ({ ...t, mark: MARKS[t.status] })),
    ask: openAsk(term, status) || (term?.status?.state === 'blocked' ? parseQuestion(term.status.msg).question : null),
    waiting: status.waiting_on ? { ...status.waiting_on } : null,
    report: status.report ? { ...status.report } : null,
    links: status.links.filter(l => linkKind(l.url) !== 'pr').sort(byKind).map(l => ({ ...l, kind: linkKind(l.url) })),
    facts, timeline: timelineLines(events),
  }
}

// Ignore launcher options before the actual agent CLI.
export function modelOf(argv) {
  if (!Array.isArray(argv)) return null
  const at = argv.findIndex(word => /^(codex|claude|gemini|pi|opencode|cursor-agent)$/.test(String(word).split('/').pop()))
  if (at < 0) return null
  for (let i = at + 1; i < argv.length; i++) {
    if (argv[i] === '--model' || argv[i] === '-m') return argv[i + 1] || null
    if (argv[i].startsWith('--model=')) return argv[i].slice(8) || null
  }
  return null
}

// Only abbreviate a complete home directory component.
export function tildePath(path, home) {
  if (!path) return null
  const base = home?.replace(/\/+$/, '')
  return base && (path === base || path.startsWith(`${base}/`)) ? `~${path.slice(base.length)}` : path
}

// A stable local twelve-hour clock, independent of locale.
export function clockSeconds(ms) {
  const d = new Date(ms)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(d.getHours() % 12 || 12)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}

// The list's metadata has no placeholders for missing host data.
export function rowModel({ agent, term, status, spaceName, now }) {
  const meta = []
  const add = (text, tone) => { if (text) meta.push({ text, tone }) }
  add(spaceName, 'lane')
  add(term?.cwd?.replace(/\/+$/, '').split('/').pop(), 'dim')
  add(modelOf(term?.argv), 'dim')
  const badges = rowBadges(status, term)
  add(badges?.progress, 'progress')
  add(badges?.ask ? 'asks you' : null, 'blocked')
  add(badges?.waiting ? `waits on ${badges.waiting}` : null, 'waiting')
  return { title: status?.task || null, meta }
}

// No selector is needed until a remote machine exists.
export function machineTabs(machineList, platform) {
  const remote = machineList.filter(m => m.name)
  return remote.length ? [{ id: 'local', label: platform === 'macos' ? 'This Mac' : 'This computer' }, ...remote.map(m => ({ id: m.name, label: m.name })), { id: 'all', label: 'All' }] : []
}
export const machineOfAddress = address => address.includes('/') ? address.split('/')[0] : 'local'
export const keepAgent = (address, selected) => selected === 'all' || machineOfAddress(address) === selected
