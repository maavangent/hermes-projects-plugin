/**
 * Hermes Desktop plugin: Projects
 *
 * A project-first alternative view over Hermes' existing projects and sessions.
 * Save location: ~/.hermes/desktop-plugins/projects/plugin.js
 */

import {
  Button,
  Codicon,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  SearchField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  gatewayActivationEpoch,
  host,
  queryClient,
  randomUuid,
  relativeTime,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  PALETTE_AREA,
  atom,
  useGatewayActivationEpoch,
  useQuery,
  useValue
} from '@hermes/plugin-sdk'
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'projects'
const PAGE = '/projects'
const DEFAULT_SETTINGS = { sort: 'recent' }
const REFRESH_BACKSTOP_MS = 120_000
const settingsState = atom(DEFAULT_SETTINGS)
const overviewByOwner = new Map()
const noConnection = atom(null)
let settingsStorage = null


const normalizeSettings = value => ({ sort: value?.sort === 'name' ? 'name' : 'recent' })

function setSort(sort) {
  const next = normalizeSettings({ sort })
  settingsState.set(next)
  settingsStorage?.set('settings', next)
}

const ownerKey = (connectionId, profile) => JSON.stringify([connectionId || '', profile || ''])
const scopeOwner = scope => JSON.parse(scope[1])
const activeOwnerKey = () => ownerKey(host.state.connectionId?.get(), host.state.profile.get())
const activeScope = () => [ID, activeOwnerKey(), gatewayActivationEpoch()]

function useProjectScope() {
  const connectionId = useValue(host.state.connectionId || noConnection)
  const profile = useValue(host.state.profile)
  return [ID, ownerKey(connectionId, profile), useGatewayActivationEpoch()]
}

function getOverview(owner) {
  if (!overviewByOwner.has(owner)) overviewByOwner.set(owner, { search: '', scroll: 0 })
  return overviewByOwner.get(owner)
}

const pinKey = owner => `pins:${owner}`
const readPins = owner => {
  const value = settingsStorage?.get(pinKey(owner), [])
  return Array.isArray(value) ? value : []
}

const groupKey = owner => `groups:${owner}`
const readGroups = owner => {
  const saved = settingsStorage?.get(groupKey(owner), null)
  return {
    groups: Array.isArray(saved?.groups) ? saved.groups.filter(group => typeof group?.id === 'string' && typeof group?.name === 'string') : [],
    membership: Object.fromEntries(Object.entries(saved?.membership || {}).filter(([, id]) => typeof id === 'string'))
  }
}

const safeTime = value => {
  if (!value) return 'No activity yet'
  const timestamp = value < 100000000000 ? value * 1000 : value
  return relativeTime(timestamp)
}
const projectPath = project => project.primary_path || project.path || project.folders?.find(f => f.is_primary)?.path || project.folders?.[0]?.path || ''
const projectName = project => project.name || project.label || 'Untitled project'


const scopeMatches = scope => scope[1] === activeOwnerKey() && scope[2] === gatewayActivationEpoch()
const checkScope = scope => {
  if (!scopeMatches(scope)) throw new Error('The active profile or connection changed. Try again.')
}

async function requestProjects(scope, method, params = {}) {
  checkScope(scope)
  const [, profile] = scopeOwner(scope)
  if (!profile) throw new Error('Select a Hermes profile first.')
  const result = await host.request(method, { ...params, profile })
  checkScope(scope)
  return result
}

async function refreshProjects(scope = activeScope()) {
  await queryClient.cancelQueries({ queryKey: scope, predicate: query => query.state.data === undefined })
  if (scopeMatches(scope)) await queryClient.invalidateQueries({ queryKey: scope })
}

function useProjectQuery(scope, key, method, params) {
  const gateway = useValue(host.state.gateway)
  return useQuery({
    queryKey: [...scope, ...key],
    queryFn: () => requestProjects(scope, method, params),
    enabled: gateway === 'open',
    refetchInterval: REFRESH_BACKSTOP_MS,
    refetchOnReconnect: true
  })
}

function normalizeProjects(projectPayload, treePayload) {
  const projectRows = projectPayload?.projects || []
  const treeRows = treePayload?.projects || []
  const byId = new Map(treeRows.map(row => [row.id, row]))
  return projectRows
    .filter(project => !project.archived)
    .map(project => {
      const tree = byId.get(project.id) || {}
      return {
        ...project,
        ...tree,
        id: project.id,
        name: projectName(project),
        path: projectPath(project) || tree.path || '',
        sessionCount: tree.sessionCount || 0,
        lastActive: tree.lastActive || 0,
        previewSessions: tree.previewSessions || []
      }
    })
}

const projectHref = id => `${PAGE}?project=${encodeURIComponent(id)}`
const projectHash = () => window.location.hash.slice(1)
const subscribeHash = changed => {
  window.addEventListener('hashchange', changed)
  return () => window.removeEventListener('hashchange', changed)
}

async function projectRoute(scope) {
  const [connectionId, profile] = scopeOwner(scope)
  checkScope(scope)
  if (connectionId === 'local') return { connectionId, profile, targetProfile: profile, mode: 'local' }
  if (!connectionId) throw new Error('The project connection is not available.')
  const routes = await host.profileRoutes()
  checkScope(scope)
  const route = routes.find(entry => entry.connectionId === connectionId && entry.profile === profile)
  if (!route) throw new Error('Could not resolve the project connection.')
  return route
}

async function openProjectSession(scope, id) {
  try {
    const route = await projectRoute(scope)
    checkScope(scope)
    await host.openSession(id, { intent: 'tab', profile: route.profile, route })
  } catch (error) {
    host.notifyError(error, 'Could not open the project session')
  }
}

async function startSession(scope, project) {
  try {
    const route = await projectRoute(scope)
    const cwd = projectPath(project)
    if (!cwd) {
      checkScope(scope)
      host.newChat(route)
      return
    }
    const result = await requestProjects(scope, 'session.create', { source: 'desktop', cwd, cwd_explicit: true, title: projectName(project) })
    if (!result?.stored_session_id) throw new Error('Hermes did not return a saved session ID.')
    if (result.info?.cwd !== cwd) throw new Error('Hermes did not open the requested project folder.')
    checkScope(scope)
    await host.openSession(result.stored_session_id, { intent: 'tab', profile: route.profile, route })
  } catch (error) {
    host.notifyError(error, 'Could not start a session in the project folder')
  }
}

function ActionsMenu({ label, children }) {
  return jsxs(DropdownMenu, { children: [
    jsx(DropdownMenuTrigger, { asChild: true, children: jsx(Button, {
      type: 'button', variant: 'ghost', size: 'icon-sm', 'aria-label': label, title: label,
      children: jsx(Codicon, { name: 'ellipsis', size: '1rem', 'aria-hidden': true })
    }) }),
    jsx(DropdownMenuContent, { align: 'end', children })
  ] })
}

// Adapted from Microsoft VS Code Codicons (https://github.com/microsoft/vscode-codicons),
// CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Split to add a solid variant.
const PIN_SHAPE = 'M10.08 2.45Q9.55 1.92 8.8 2.03Q8.05 2.13 7.68 2.77L5.65 6.61L2.83 7.52Q2.56 7.63 2.51 7.89Q2.45 8.16 2.67 8.37L4.8 10.51L2.13 13.12L2.03 13.97L2.88 13.87L5.49 11.2L7.63 13.33Q7.84 13.55 8.11 13.49Q8.37 13.44 8.48 13.17L9.39 10.35L13.17 8.32Q13.87 7.95 13.97 7.2Q14.08 6.45 13.55 5.92Z'
const PIN_CUTOUT = 'M8.53 3.25Q8.69 3.04 8.93 3.01Q9.17 2.99 9.33 3.15L12.85 6.67Q13.01 6.83 12.99 7.07Q12.96 7.31 12.69 7.47L8.75 9.55Q8.59 9.65 8.53 9.87L7.79 12.05L3.95 8.21L6.13 7.47Q6.35 7.41 6.45 7.25Z'

function PinButton({ label, pinned, onPinChange }) {
  return jsx(Button, {
    type: 'button', variant: 'ghost', size: 'icon-sm', 'aria-label': label, title: label, onClick: () => onPinChange(!pinned),
    children: jsx('svg', {
      width: 16, height: 16, viewBox: '0 0 16 16', fill: 'currentColor', fillRule: 'evenodd', 'aria-hidden': true,
      children: jsx('path', { d: pinned ? PIN_SHAPE : PIN_SHAPE + PIN_CUTOUT })
    })
  })
}

function ProjectCard({ project, group, groups, pinned, onOpen, onPin, onMove, onNewGroup }) {
  const lastSession = project.previewSessions?.[0]?.title
  const pinLabel = `${pinned ? 'Unpin' : 'Pin'} ${project.name}`
  return jsxs('article', {
    className: 'relative min-w-0 rounded-lg border border-(--ui-stroke-secondary) transition-colors hover:bg-(--chrome-action-hover)',
    children: [
      jsxs('button', {
        type: 'button', 'aria-label': project.name, 'data-project-card': true,
        className: 'flex w-full min-w-0 cursor-pointer flex-col rounded-lg px-3 py-3 text-left focus-visible:ring-2 focus-visible:ring-inset',
        style: { paddingRight: 80 }, onClick: onOpen,
        children: [
          jsx('span', { className: 'block w-full truncate text-sm font-semibold', title: project.name, children: project.name }),
          jsx('span', { className: 'mt-1 block w-full truncate text-sm text-(--ui-text-secondary)', title: lastSession, children: lastSession || (project.sessionCount ? 'Untitled session' : 'No sessions yet') }),
          jsx('span', { className: 'mt-1 block w-full truncate text-xs text-(--ui-text-tertiary)', title: pinned ? group?.name : undefined, children: pinned && group ? `${safeTime(project.lastActive)} · ${group.name}` : safeTime(project.lastActive) })
        ]
      }),
      jsxs('div', { className: 'absolute right-2 top-2 flex items-center', children: [
        jsx(PinButton, { label: pinLabel, pinned, onPinChange: onPin }),
        jsxs(ActionsMenu, { label: `Actions for ${project.name}`, children: [
          ...groups.filter(option => option.id !== group?.id).map(option => jsx(DropdownMenuItem, { onSelect: () => onMove(option.id), children: `Move to ${option.name}` }, option.id)),
          group ? jsx(DropdownMenuItem, { onSelect: () => onMove(null), children: 'Remove from group' }) : null,
          groups.length ? jsx(DropdownMenuSeparator, {}) : null,
          jsx(DropdownMenuItem, { onSelect: onNewGroup, children: 'New group' })
        ] })
      ] })
    ]
  })
}

function GroupNameDialog({ action, onClose, onSave }) {
  const [name, setName] = useState(action.name || '')
  const [error, setError] = useState('')
  const title = action.id ? 'Rename group' : 'Create group'
  const save = () => {
    if (!name.trim()) return
    const problem = onSave(name.trim())
    if (problem) setError(problem)
    else onClose()
  }
  return jsx(Dialog, { open: true, onOpenChange: open => { if (!open) onClose() }, children: jsxs(DialogContent, {
    className: 'max-w-lg', children: [
      jsxs(DialogHeader, { children: [jsx(DialogTitle, { children: title }), jsx(DialogDescription, { children: action.id ? 'Give this group a new name.' : `Move ${action.project.name} into a new group.` })] }),
      jsx(Input, { 'aria-label': 'Group name', autoFocus: true, maxLength: 64, value: name, onChange: event => { setName(event.target.value); setError('') }, onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); save() } } }),
      error ? jsx('p', { role: 'alert', className: 'text-sm', children: error }) : null,
      jsxs(DialogFooter, { children: [
        jsx(Button, { type: 'button', variant: 'ghost', onClick: onClose, children: 'Cancel' }),
        jsx(Button, { type: 'button', disabled: !name.trim(), onClick: save, children: action.id ? 'Save name' : 'Create group' })
      ] })
    ]
  }) })
}

function ProjectsPage({ scope }) {
  const owner = scope[1]
  const projects = useProjectQuery(scope, ['projects'], 'projects.list')
  const tree = useProjectQuery(scope, ['tree'], 'projects.tree', { preview_limit: 1 })
  const overview = getOverview(owner)
  const [query, setQuery] = useState(overview.search)
  const viewport = useRef(null)
  const view = useValue(settingsState)
  const [pinIds, setPinIds] = useState(() => readPins(owner))
  const [layout, setLayout] = useState(() => readGroups(owner))
  const [groupAction, setGroupAction] = useState(null)
  const [removingGroup, setRemovingGroup] = useState(null)
  const updateGroups = update => {
    const current = readGroups(owner)
    const next = update(current)
    if (typeof next === 'string') return next
    settingsStorage?.set(groupKey(owner), next)
    setLayout(next)
    return null
  }
  const moveProject = (projectId, groupId) => {
    const error = updateGroups(current => {
      if (groupId && !current.groups.some(group => group.id === groupId)) return 'This group no longer exists.'
      const membership = { ...current.membership, [projectId]: groupId }
      if (!groupId) delete membership[projectId]
      return { ...current, membership }
    })
    if (error) {
      setLayout(readGroups(owner))
      host.notify({ kind: 'warning', message: error })
    }
  }
  const saveGroup = name => updateGroups(current => {
    const key = name.toLowerCase()
    if (['pinned', 'ungrouped'].includes(key) || current.groups.some(group => group.id !== groupAction.id && group.name.toLowerCase() === key)) return 'Choose a different group name.'
    if (groupAction.id) return { ...current, groups: current.groups.map(group => group.id === groupAction.id ? { ...group, name } : group) }
    const id = randomUuid()
    return { groups: [...current.groups, { id, name, pinned: false }], membership: { ...current.membership, [groupAction.project.id]: id } }
  })
  const pinProject = (id, pinned) => {
    const pins = readPins(owner)
    const next = pinned ? (pins.includes(id) ? pins : [...pins, id]) : pins.filter(pin => pin !== id)
    settingsStorage?.set(pinKey(owner), next)
    setPinIds(next)
  }
  const pinGroup = (id, pinned) => updateGroups(current => ({
    ...current, groups: current.groups.map(group => group.id === id ? { ...group, pinned } : group)
  }))
  const removeGroup = () => updateGroups(current => ({
    groups: current.groups.filter(group => group.id !== removingGroup.id),
    membership: Object.fromEntries(Object.entries(current.membership).filter(([, id]) => id !== removingGroup.id))
  }))
  const ready = Boolean(projects.data && tree.data)
  useLayoutEffect(() => {
    if (ready && viewport.current) viewport.current.scrollTop = overview.scroll
  }, [overview, ready])
  const needle = query.trim().toLowerCase()
  const groups = [...layout.groups].sort((a, b) => a.name.localeCompare(b.name))
  const orderedGroups = [...groups.filter(group => group.pinned), ...groups.filter(group => !group.pinned)]
  const byGroupId = new Map(groups.map(group => [group.id, group]))
  const groupOf = project => byGroupId.get(layout.membership[project.id])
  const rows = useMemo(() => normalizeProjects(projects.data, tree.data)
    .sort((a, b) => (view.sort === 'recent' ? b.lastActive - a.lastActive : 0) || a.name.localeCompare(b.name)), [projects.data, tree.data, view.sort])
    .filter(project => project.name.toLowerCase().includes(needle) || project.path.toLowerCase().includes(needle) || groupOf(project)?.name.toLowerCase().includes(needle))
  const pins = new Set(pinIds)
  const pinned = rows.filter(project => pins.has(project.id))
  const remaining = rows.filter(project => !pins.has(project.id))
  const renderGroup = (projects, title, group) => projects.length || (group && !needle) ? jsxs('section', { className: 'flex flex-col gap-2', 'aria-label': title || 'Projects', children: [
    title ? jsxs('div', { className: 'flex min-w-0 items-center gap-2', children: [
      jsx('h2', { className: 'truncate text-sm font-medium text-(--ui-text-secondary)', title, children: title }),
      group ? jsx(PinButton, { label: `${group.pinned ? 'Unpin' : 'Pin'} group ${title}`, pinned: group.pinned, onPinChange: pinned => pinGroup(group.id, pinned) }) : null,
      group ? jsxs(ActionsMenu, { label: `Actions for group ${title}`, children: [
        jsx(DropdownMenuItem, { onSelect: () => setGroupAction(group), children: 'Rename group' }),
        jsx(DropdownMenuItem, { onSelect: () => setRemovingGroup(group), children: 'Remove group' })
      ] }) : null
    ] }) : null,
    projects.length ? jsx('div', { className: 'grid gap-3', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, max(220px, calc((100% - 24px) / 3))), 1fr))' }, children: projects.map(project => jsx(ProjectCard, {
      project, group: groupOf(project), groups, pinned: pins.has(project.id), onPin: pinned => pinProject(project.id, pinned),
      onMove: groupId => moveProject(project.id, groupId), onNewGroup: () => setGroupAction({ project }), onOpen: () => {
        overview.scroll = viewport.current?.scrollTop ?? overview.scroll
        host.navigate(projectHref(project.id))
      }
    }, project.id)) }) : jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: pinned.some(project => groupOf(project)?.id === group.id) ? 'All projects in this group are pinned above.' : 'No projects in this group.' })
  ] }, group?.id || title) : null
  const failed = projects.isError || tree.isError
  const retry = () => { void projects.refetch(); void tree.refetch() }
  if (!ready && failed) return jsxs('div', { className: 'flex h-full flex-col items-center justify-center gap-3 p-8 text-sm text-(--ui-text-tertiary)', children: [jsx('div', { role: 'alert', children: 'Could not load projects.' }), jsx(Button, { variant: 'ghost', onClick: retry, children: 'Retry' })] })
  if (!ready) return jsxs('div', { role: 'status', className: 'flex h-full flex-col gap-4 p-8', children: [jsx('span', { className: 'sr-only', children: 'Loading projects…' }), jsx(Skeleton, { className: 'h-8 w-48' }), jsx(Skeleton, { className: 'h-24 w-full' })] })
  return jsxs('main', { ref: viewport, onScroll: event => { overview.scroll = event.currentTarget.scrollTop }, className: 'projects-page flex h-full flex-col gap-5 overflow-auto p-8', children: [
    jsx('h1', { className: 'text-2xl font-semibold', children: 'Projects' }),
    failed ? jsxs('div', { role: 'status', className: 'flex items-center gap-2 text-sm text-(--ui-text-tertiary)', children: ['Could not refresh projects.', jsx(Button, { variant: 'ghost', onClick: retry, children: 'Retry' })] }) : null,
    jsxs('div', { className: 'flex flex-wrap items-center justify-between gap-3', children: [jsx(SearchField, { value: query, onChange: value => { overview.search = value; setQuery(value) }, placeholder: 'Search projects', 'aria-label': 'Search projects' }), jsx(Select, { value: view.sort, onValueChange: setSort, children: [jsx(SelectTrigger, { className: 'h-8 w-36', 'aria-label': 'Sort projects', children: jsx(SelectValue, { placeholder: 'Sort' }) }), jsxs(SelectContent, { children: [jsx(SelectItem, { value: 'recent', children: 'Recent activity' }), jsx(SelectItem, { value: 'name', children: 'Name' })] })] })] }),
    renderGroup(pinned, 'Pinned'),
    ...orderedGroups.map(group => renderGroup(remaining.filter(project => groupOf(project)?.id === group.id), group.name, group)),
    renderGroup(remaining.filter(project => !groupOf(project)), 'Ungrouped'),
    groupAction ? jsx(GroupNameDialog, { action: groupAction, onClose: () => setGroupAction(null), onSave: saveGroup }) : null,
    removingGroup ? jsx(ConfirmDialog, {
      open: true, destructive: true, dismissOnConfirm: true,
      title: `Remove ${removingGroup.name}?`, description: 'Projects in this group become ungrouped. Projects and chats are not deleted.', confirmLabel: 'Remove group',
      onClose: () => setRemovingGroup(null), onConfirm: () => { removeGroup() }
    }) : null,
    !rows.length ? jsx('div', { className: 'flex flex-1 items-center justify-center text-sm text-(--ui-text-tertiary)', children: needle ? 'No matching projects' : 'No projects yet. Create one in the Hermes sidebar.' }) : null
  ] })
}

function ProjectDetail({ scope, id }) {
  const detailQuery = useProjectQuery(scope, ['project-sessions', id], 'projects.project_sessions', { project_id: id })
  const data = detailQuery.data?.project || null
  const error = detailQuery.error
  const project = data
  const sessions = (data?.repos || []).flatMap(repo => (repo.groups || []).flatMap(group => group.sessions || []))
  const sessionCount = sessions.length || data?.sessionCount || 0
  const path = project ? projectPath(project) : ''


  return jsxs('main', { className: 'projects-page flex h-full flex-col gap-5 overflow-auto p-8', children: [
    jsx(Button, { variant: 'ghost', className: 'self-start', onClick: () => host.navigate(PAGE), children: '← Back to projects' }),
    jsxs('header', { className: 'flex items-center justify-between gap-4', children: [
      jsxs('div', { className: 'min-w-0', children: [jsx('h1', { className: 'text-xl font-semibold', children: project ? projectName(project) : 'Project' }), path ? jsx('p', { className: 'mt-1 truncate text-sm text-(--ui-text-tertiary)', title: path, children: path }) : null, project ? jsx('p', { className: 'mt-1 text-sm text-(--ui-text-tertiary)', children: `${sessionCount} ${sessionCount === 1 ? 'session' : 'sessions'}` }) : null] }),
      jsx(Button, { disabled: !project, onClick: () => void startSession(scope, project), children: 'New session' })
    ] }),
    error ? jsxs('div', { role: 'status', className: 'flex items-center gap-2 text-sm text-(--ui-text-tertiary)', children: [data ? 'Could not refresh sessions.' : 'Could not load sessions.', jsx(Button, { variant: 'ghost', onClick: () => void detailQuery.refetch(), children: 'Retry' })] }) : null,
    !detailQuery.data && !error ? jsx('p', { role: 'status', children: 'Loading project…' }) : null,
    detailQuery.data && !data ? jsx('p', { children: 'This project is not available on the active profile.' }) : null,
    sessions.map(session => {
      return jsx('div', {
        key: session.id,
        className: 'flex items-start justify-between gap-4 rounded-md px-3 py-2 hover:bg-(--chrome-action-hover)',
        children: [
          jsxs('button', {
            type: 'button',
            className: 'min-w-0 flex-1 text-left',
            onClick: () => void openProjectSession(scope, session.id),
            children: [
              jsx('span', { className: 'block truncate text-sm', children: session.title || 'Untitled session' }),
              jsx('span', { className: 'mt-1 block truncate text-xs text-(--ui-text-tertiary)', children: session.preview || 'No preview' })
            ]
          }),
          jsx('span', { className: 'shrink-0 text-xs text-(--ui-text-quaternary)', children: safeTime(session.last_active || session.started_at) })
        ]
      })
    }),
    !error && data && !sessions.length ? jsx('div', { className: 'py-10 text-sm text-(--ui-text-tertiary)', children: 'No sessions in this project yet.' }) : null
  ] })
}

function ProjectsRoute() {
  const scope = useProjectScope()
  const hash = useSyncExternalStore(subscribeHash, projectHash)
  const [page, search] = hash.split('?', 2)
  const id = page === PAGE ? new URLSearchParams(search).get('project') : null
  return id ? jsx(ProjectDetail, { scope, id }, JSON.stringify([...scope, id])) : jsx(ProjectsPage, { scope }, JSON.stringify(scope))
}

export default {
  id: ID,
  name: 'Projects',
  register(ctx) {
    settingsStorage = ctx.storage
    settingsState.set(normalizeSettings(ctx.storage.get('settings', DEFAULT_SETTINGS)))
    for (const event of ['projects.changed', 'sessions.changed', 'gateway.ready']) ctx.onEvent(event, () => void refreshProjects())
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PAGE }, render: () => jsx(ProjectsRoute, {}) })
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PAGE, label: 'Projects', codicon: 'project' } })
    ctx.register({ id: 'open', area: PALETTE_AREA, data: { id: `${ID}.open`, label: 'Open Projects', keywords: ['projects', 'project'], run: () => host.navigate(PAGE) } })
  }
}
