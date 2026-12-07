import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('./plugin.js', import.meta.url), 'utf8')
const h = (type, props, key) => ({ type, props, key })
const atom = initial => ({ get: () => initial, set: value => { initial = value } })
const tick = () => new Promise(resolve => setImmediate(resolve))

async function setup({ os = {}, handle = async () => ({}), settings = {}, storage, list = [], tree = [], queries: overrides = {} } = {}) {
  const states = new Map()
  const effects = new Map()
  const contributions = []
  const calls = []
  const opened = []
  const invalidations = []
  const observers = new Map()
  const route = new URL('file:///app#/projects')
  const window = new EventTarget()
  window.location = route
  const connection = atom('local')
  const profile = atom('default')
  const epoch = atom(0)
  const events = new Map()
  const refreshSteps = []
  const cache = {
    cancelQueries: async () => { refreshSteps.push('cancel') },
    invalidateQueries: async opts => { refreshSteps.push('invalidate'); invalidations.push(Array.from(opts.queryKey)) }
  }
  const values = storage ?? new Map(Object.entries(settings))
  const viewRefs = new Map()
  let active = '', slot = 0, mounted
  const host = {
    navigate: path => { route.hash = path; window.dispatchEvent(new Event('hashchange')) },
    state: { cwd: atom('/other/project'), profile, connectionId: connection, gateway: atom('open'), focusedSessionProfile: atom('unrelated') },
    openSession: async (id, options) => opened.push([id, JSON.parse(JSON.stringify(options))]),
    profileRoutes: async () => [{ connectionId: 'cloud', profile: 'work', targetProfile: 'work', mode: 'remote' }],
    request: async (method, params) => { calls.push([method, JSON.parse(JSON.stringify(params))]); return handle(method, params) },
    onEvent: (name, callback) => subscribe(name, callback),
    notifyError: () => {}, notify: () => {}
  }
  function subscribe(name, callback) {
    const listeners = events.get(name) ?? new Set()
    events.set(name, listeners)
    listeners.add(callback)
    return () => listeners.delete(callback)
  }
  const react = {
    useState(initial) {
      const key = `${active}:${slot++}`
      if (!states.has(key)) states.set(key, typeof initial === 'function' ? initial() : initial)
      return [states.get(key), next => states.set(key, typeof next === 'function' ? next(states.get(key)) : next)]
    },
    useEffect(call, deps) { const key = `${active}:${slot++}`; effects.set(key, { ...effects.get(key), call, deps }) },
    useLayoutEffect(call, deps) { return react.useEffect(call, deps) },
    useRef(initial) {
      const key = `${active}:${slot++}`
      if (!viewRefs.has(key)) viewRefs.set(key, { current: initial })
      return viewRefs.get(key)
    },
    useMemo(fn) { return fn() },
    useSyncExternalStore(_subscribe, get) { return get() }
  }
  const context = vm.createContext({ window, URLSearchParams, console, setTimeout, clearTimeout })
  const sdkNames = [...source.matchAll(/import\s*\{([^}]+)\}\s*from '@hermes\/plugin-sdk'/g)].flatMap(m => m[1].split(',').map(s => s.trim()).filter(Boolean))
  const sdk = Object.fromEntries(sdkNames.map(name => [name, name]))
  Object.assign(sdk, { atom, host, randomUuid: randomUUID, queryClient: cache, useQueryClient: () => cache, useValue: a => a.get(), useGatewayActivationEpoch: () => epoch.get(), gatewayActivationEpoch: () => epoch.get(), relativeTime: () => '2 days ago', useQuery(opts) {
    const key = opts.queryKey.find(s => ['projects', 'tree', 'project-sessions'].includes(s) && s !== opts.queryKey[0]) ?? opts.queryKey[1]
    const kind = opts.queryKey.slice(1).find(s => ['projects', 'tree', 'project-sessions'].includes(s)) ?? key
    observers.set(kind, opts)
    const data = kind === 'projects' ? { projects: list } : kind === 'tree' ? { projects: tree } : { project: { ...list.find(p => p.id === opts.queryKey.at(-1)), repos: [] } }
    return { data, refetch: async () => {}, ...overrides[kind] }
  } })
  const modules = { '@hermes/plugin-sdk': sdk, react, 'react/jsx-runtime': { jsx: h, jsxs: h } }
  const mod = new vm.SourceTextModule(source, { context })
  await mod.link(name => new vm.SyntheticModule(Object.keys(modules[name]), function () {
    for (const [key, value] of Object.entries(modules[name])) this.setExport(key, value)
  }, { context }))
  await mod.evaluate()
  const app = mod.namespace.default
  app.register({ os, storage: { get: (key, fallback) => values.get(key) ?? fallback, set: (key, value) => values.set(key, value) }, register: c => contributions.push(c), onEvent: subscribe })
  const render = () => contributions.find(c => c.id === 'page').render()
  const scroll = { scrollTop: 0 }
  function expand(node, path = '') {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, `${path}.${index}`))
    if (!node || typeof node !== 'object') return node
    const { type, props } = node
    if (!props) return node
    if (typeof type === 'function') {
      active = `${path}:${type.name}:${node.key ?? ''}`
      mounted.add(active)
      slot = 0
      return expand(type(props), active)
    }
    if (type === 'main' && props.ref) props.ref.current = scroll
    const children = expand(props.children, `${path}.${type}`)
    return { type, props: { ...props, children } }
  }
  function screen() {
    mounted = new Set()
    const result = expand(render())
    const isMounted = key => mounted.has(key.slice(0, key.lastIndexOf(':')))
    for (const bag of [states, viewRefs]) for (const key of bag.keys()) if (!isMounted(key)) bag.delete(key)
    for (const [key, item] of effects) {
      if (!isMounted(key)) { item.cleanup?.(); effects.delete(key); continue }
      if (item.last && item.deps && item.deps.every((dep, i) => dep === item.last[i]) && item.deps.length === item.last.length) continue
      item.cleanup?.()
      item.cleanup = item.call()
      item.last = item.deps
    }
    return result
  }
  return { screen, calls, opened, invalidations, refreshSteps, values, observers, scroll, connection, profile, epoch, emit: name => { for (const fn of events.get(name) ?? []) fn({ type: name }) } }
}

function nodes(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => nodes(child, predicate))
  if (!node || typeof node !== 'object' || !node.props) return []
  return [...(predicate(node) ? [node] : []), ...nodes(node.props.children, predicate)]
}
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' ? node : node?.props ? text(node.props.children) : ''
const label = (node, value) => nodes(node, n => ['Button', 'button', 'DropdownMenuItem'].includes(n.type) && text(n) === value)[0]?.props
const input = (node, placeholder) => nodes(node, n => ['SearchField', 'Input'].includes(n.type) && n.props.placeholder === placeholder)[0]?.props

const fixtures = {
  list: [{ id: 'older', name: 'MusicTag', primary_path: '/music/repository' }, { id: 'newer', name: 'Writing', primary_path: '/writing' }],
  tree: [{ id: 'older', lastActive: 1700000000, sessionCount: 4, previewSessions: [{ title: 'Batch lookup' }] }, { id: 'newer', lastActive: 1710000000 }]
}

test('There is no New project button in the Projects overview', async () => {
  const harness = await setup(fixtures)
  assert.equal(label(harness.screen(), 'New project'), undefined)
})

const cardNames = screen => nodes(screen, n => n.type === 'button' && n.props['data-project-card']).map(n => n.props['aria-label'])
const control = (screen, value) => nodes(screen, n => n.props['aria-label'] === value)[0]?.props
const section = (screen, name) => nodes(screen, n => n.type === 'section' && n.props['aria-label'] === name)[0]

function createGroup(harness, project, name) {
  projectMenu(harness, project, 'New group').onSelect()
  control(harness.screen(), 'Group name').onChange({ target: { value: name } })
  label(harness.screen(), 'Create group').onClick()
}

function projectMenu(harness, project, action) {
  const card = nodes(harness.screen(), n => n.type === 'article' && cardNames(n)[0] === project)[0]
  return label(card, action)
}

test('Creating a group from a card moves the project; another card can join the existing group', async () => {
  const harness = await setup(fixtures)
  assert.ok(control(harness.screen(), 'Actions for MusicTag'))
  createGroup(harness, 'MusicTag', '  Eigen tools  ')
  assert.deepEqual(cardNames(section(harness.screen(), 'Eigen tools')), ['MusicTag'])
  assert.deepEqual(cardNames(section(harness.screen(), 'Ungrouped')), ['Writing'])
  projectMenu(harness, 'Writing', 'Move to Eigen tools').onSelect()
  assert.deepEqual(cardNames(section(harness.screen(), 'Eigen tools')), ['Writing', 'MusicTag'])
  assert.equal(section(harness.screen(), 'Ungrouped'), undefined)
  const reloaded = await setup({ ...fixtures, storage: harness.values })
  assert.deepEqual(cardNames(section(reloaded.screen(), 'Eigen tools')), ['Writing', 'MusicTag'])
  reloaded.profile.set('work')
  assert.equal(section(reloaded.screen(), 'Eigen tools'), undefined)
})

const threeProjects = { ...fixtures, list: [...fixtures.list, { id: 'spare', name: 'Notebook' }] }
const sections = screen => nodes(screen, n => n.type === 'section').map(n => n.props['aria-label'])

test('Group pins reorder whole sections without promoting or duplicating cards', async () => {
  const harness = await setup(threeProjects)
  createGroup(harness, 'Writing', 'Alpha')
  createGroup(harness, 'MusicTag', 'Zulu')
  projectMenu(harness, 'Notebook', 'Move to Zulu').onSelect()
  assert.deepEqual(sections(harness.screen()), ['Alpha', 'Zulu'])
  assert.ok(control(harness.screen(), 'Pin group Zulu'))
  control(harness.screen(), 'Pin group Zulu').onClick()
  assert.deepEqual(sections(harness.screen()), ['Zulu', 'Alpha'])
  control(harness.screen(), 'Pin MusicTag').onClick()
  assert.deepEqual(sections(harness.screen()), ['Pinned', 'Zulu', 'Alpha'])
  assert.deepEqual(cardNames(section(harness.screen(), 'Zulu')), ['Notebook'])
  assert.deepEqual(cardNames(section(harness.screen(), 'Pinned')), ['MusicTag'])
  assert.match(text(section(harness.screen(), 'Pinned')), /Zulu/)
  const reloaded = await setup({ ...threeProjects, storage: harness.values })
  control(reloaded.screen(), 'Unpin MusicTag').onClick()
  assert.deepEqual(cardNames(section(reloaded.screen(), 'Zulu')), ['MusicTag', 'Notebook'])
  control(reloaded.screen(), 'Unpin group Zulu').onClick()
  assert.deepEqual(sections(reloaded.screen()), ['Alpha', 'Zulu'])
})

test('Project and group pins use the same diagonal silhouette in outline and filled states', async () => {
  const harness = await setup(fixtures)
  createGroup(harness, 'MusicTag', 'Eigen tools')
  for (const label of ['MusicTag', 'group Eigen tools']) {
    const before = control(harness.screen(), `Pin ${label}`)
    const outline = before.children
    assert.equal(outline.type, 'svg')
    assert.equal(outline.props['aria-hidden'], true)
    assert.equal(outline.props.fill, 'currentColor')
    assert.equal(outline.props.fillRule, 'evenodd')
    before.onClick()
    const solid = control(harness.screen(), `Unpin ${label}`).children
    const outlinePath = outline.props.children.props.d
    const solidPath = solid.props.children.props.d
    assert.equal(solid.props.viewBox, outline.props.viewBox)
    assert.equal(solid.props.fill, 'currentColor')
    assert.equal(outlinePath.split('M').length, 3, 'outline has a cutout')
    assert.equal(solidPath.split('M').length, 2, 'filled pin has no cutout')
    assert.ok(outlinePath.startsWith(`${solidPath}M`), 'both states share the same outside contour')
  }
})

test('Removing a group returns its projects to Ungrouped, without changing projects or individual pins', async () => {
  const harness = await setup(threeProjects)
  createGroup(harness, 'Writing', 'Keep')
  createGroup(harness, 'MusicTag', 'Remove me')
  projectMenu(harness, 'Notebook', 'Move to Remove me').onSelect()
  control(harness.screen(), 'Pin MusicTag').onClick()
  const group = section(harness.screen(), 'Remove me')
  assert.ok(label(group, 'Remove group'))
  label(group, 'Remove group').onSelect()
  const confirmation = nodes(harness.screen(), n => n.type === 'ConfirmDialog' && n.props.open)[0]?.props
  assert.match(confirmation.description, /projects.*not deleted/i)
  await confirmation.onConfirm()
  confirmation.onClose()
  assert.deepEqual(cardNames(section(harness.screen(), 'Ungrouped')), ['Notebook'])
  assert.deepEqual(cardNames(section(harness.screen(), 'Pinned')), ['MusicTag'])
  assert.ok(!section(harness.screen(), 'Remove me'))
  assert.deepEqual(harness.calls, [])
})

test('Renaming a group preserves membership and group pin, and search finds the new name', async () => {
  const harness = await setup(fixtures)
  createGroup(harness, 'MusicTag', 'Before')
  const group = section(harness.screen(), 'Before')
  assert.ok(label(group, 'Rename group'))
  control(harness.screen(), 'Pin group Before').onClick()
  label(section(harness.screen(), 'Before'), 'Rename group').onSelect()
  control(harness.screen(), 'Group name').onChange({ target: { value: 'After' } })
  label(harness.screen(), 'Save name').onClick()
  input(harness.screen(), 'Search projects').onChange('after')
  const screen = harness.screen()
  assert.deepEqual(cardNames(screen), ['MusicTag'])
  assert.ok(control(screen, 'Unpin group After'))
})

test('Cards show project name and latest activity without exposing the full path or counts', async () => {
  const harness = await setup(fixtures)
  const screen = harness.screen()
  assert.deepEqual(cardNames(screen), ['Writing', 'MusicTag'])
  assert.match(text(screen), /MusicTag\s+Batch lookup\s+2 days ago/)
  assert.doesNotMatch(text(screen), /\/music\/repository|4 sessions|Updated No activity yet/)
})

test('Pinning places the project above unpinned work and survives plugin reload', async () => {
  const harness = await setup(fixtures)
  control(harness.screen(), 'Pin MusicTag').onClick()
  assert.deepEqual(cardNames(harness.screen()), ['MusicTag', 'Writing'])
  assert.match(text(harness.screen()), /Pinned/)
  const reloaded = await setup({ ...fixtures, settings: Object.fromEntries(harness.values) })
  assert.deepEqual(cardNames(reloaded.screen()), ['MusicTag', 'Writing'])
  reloaded.connection.set('other')
  assert.deepEqual(cardNames(reloaded.screen()), ['Writing', 'MusicTag'])
  reloaded.connection.set('local')
  control(reloaded.screen(), 'Unpin MusicTag').onClick()
  assert.deepEqual(cardNames(reloaded.screen()), ['Writing', 'MusicTag'])
})

test('A second window preserves earlier pins when pinning another project', async () => {
  const storage = new Map()
  const first = await setup({ ...fixtures, storage })
  const second = await setup({ ...fixtures, storage })
  const a = first.screen()
  const b = second.screen()
  control(a, 'Pin MusicTag').onClick()
  control(b, 'Pin Writing').onClick()
  const third = await setup({ ...fixtures, storage })
  assert.ok(control(third.screen(), 'Unpin MusicTag'))
  assert.ok(control(third.screen(), 'Unpin Writing'))
})

for (const target of ['MusicTag', 'group Eigen tools']) {
  for (const action of ['Pin', 'Unpin']) {
    test(`Two windows showing ${action} ${target} leave it ${action === 'Pin' ? 'pinned' : 'unpinned'}`, async () => {
      const first = await setup(fixtures)
      createGroup(first, 'MusicTag', 'Eigen tools')
      if (action === 'Unpin') control(first.screen(), `Pin ${target}`).onClick()
      const options = { ...fixtures, storage: first.values }
      const second = await setup(options)
      const firstClick = control(first.screen(), `${action} ${target}`).onClick
      const staleClick = control(second.screen(), `${action} ${target}`).onClick
      firstClick()
      staleClick()
      const reloaded = await setup(options)
      const expected = `${action === 'Pin' ? 'Unpin' : 'Pin'} ${target}`
      assert.ok(control(reloaded.screen(), expected), `expected ${expected} after both clicks`)
    })
  }
}

test('Back to projects restores the search and scroll without changing the card destination', async () => {
  const harness = await setup(fixtures)
  input(harness.screen(), 'Search projects').onChange('music')
  let screen = harness.screen()
  assert.deepEqual(cardNames(screen), ['MusicTag'])
  harness.scroll.scrollTop = 240
  nodes(screen, n => n.type === 'main')[0].props.onScroll({ currentTarget: harness.scroll })
  control(screen, 'MusicTag').onClick()
  screen = harness.screen()
  assert.ok(label(screen, '← Back to projects'), 'card opens project details, not a chat')
  assert.match(text(screen), /\/music\/repository/)
  harness.scroll.scrollTop = 0
  label(screen, '← Back to projects').onClick()
  screen = harness.screen()
  assert.equal(input(screen, 'Search projects').value, 'music')
  assert.equal(harness.scroll.scrollTop, 240)
})

test('Gateway changes invalidate only project queries and use a slow refresh fallback', async () => {
  const harness = await setup(fixtures)
  harness.screen()
  const list = harness.observers.get('projects')
  const tree = harness.observers.get('tree')
  assert.ok(list.refetchInterval >= 60_000)
  harness.emit('projects.changed')
  await tick()
  assert.deepEqual(harness.refreshSteps, ['cancel', 'invalidate'], 'cancel an in-flight initial request before refreshing')
  assert.ok(harness.invalidations.some(key => key[0] === 'projects'))
  harness.invalidations.length = 0
  harness.emit('sessions.changed')
  await tick()
  assert.ok(harness.invalidations.some(key => key[0] === 'projects'))
  harness.profile.set('work')
  harness.epoch.set(1)
  harness.screen()
  assert.notDeepEqual(harness.observers.get('projects').queryKey, list.queryKey)
  assert.notDeepEqual(harness.observers.get('tree').queryKey, tree.queryKey)
  await assert.rejects(list.queryFn(), /connection|profile/i, 'stale observers may not read the new profile')
  await harness.observers.get('projects').queryFn()
  await harness.observers.get('tree').queryFn()
  control(harness.screen(), 'Writing').onClick()
  harness.screen()
  await harness.observers.get('project-sessions').queryFn()
  assert.deepEqual(harness.calls.map(([method, params]) => [method, params.profile]), [['projects.list', 'work'], ['projects.tree', 'work'], ['projects.project_sessions', 'work']])
})

test('A refresh failure leaves existing cards visible', async () => {
  const harness = await setup({ ...fixtures, queries: { tree: { isError: true, isRefetchError: true } } })
  assert.deepEqual(cardNames(harness.screen()), ['Writing', 'MusicTag'])
})

test('A new project chat uses the selected project folder, owner, and stored session ID', async () => {
  const harness = await setup({ ...fixtures, handle: async (_method, params) => ({
    session_id: 'runtime', stored_session_id: 'stored',
    info: { cwd: params.cwd_explicit === true ? params.cwd : '/work/profile-cwd' }
  }) })
  harness.connection.set('cloud')
  harness.profile.set('work')
  control(harness.screen(), 'Writing').onClick()
  label(harness.screen(), 'New session').onClick()
  await tick()
  const [, params] = harness.calls.find(([method]) => method === 'session.create')
  assert.equal(params.profile, 'work')
  assert.equal(params.cwd, '/writing')
  assert.deepEqual(harness.opened[0], ['stored', { intent: 'tab', profile: 'work', route: { connectionId: 'cloud', profile: 'work', targetProfile: 'work', mode: 'remote' } }], 'the profile default must not override the project folder')
})
