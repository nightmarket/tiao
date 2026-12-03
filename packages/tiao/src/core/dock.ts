import { draggable, gearIcon, h, searchIcon, withDocument } from './dom'
import type { Namespace, PaneStyle, PaneTheme } from './pane'
import { createPaneMenu, type PaneMenuHost } from './pane-menu'
import { tooltip } from './tooltip'
import { clamp, type JSONStore, jsonStore } from './util'

/** page edge the sidebar sits against */
export type DockSide = 'left' | 'right'

/** the sidebar menu drives the same settings a pane menu does, for every pane */
export interface DockHost
  extends Omit<PaneMenuHost, 'element' | 'placement' | 'sides' | 'onDispose'> {
  /** whose sidebar: the window's, beside the page, or a rooted namespace's, inside its element */
  scope: Namespace
  /** filter every docked pane at once */
  filter(query: string): void
}

/** sidebar-wide state: placement plus the one theme every docked pane shares */
export interface DockState {
  /** whether panes were left in the sidebar, reopened on the next load */
  docked?: boolean | undefined
  width?: number | undefined
  side?: DockSide | undefined
  theme?: PaneTheme | undefined
  style?: PaneStyle | undefined
  accent?: string | undefined
  numbers?: boolean | undefined
}

const MIN_WIDTH = 180
const MAX_WIDTH = 640
const DEFAULT_WIDTH = 300

/** live width, so a resize drag flows into the insets without extra work */
const WIDTH_VAR = `calc(var(--tiao-dock-width, ${DEFAULT_WIDTH}px) + var(--tiao-dock-gap) * 2)`

/** the drawer's height, which the page is padded by while it is open */
const DRAWER_HEIGHT_VAR = 'var(--tiao-drawer-height)'

/** id the drawer button points its aria-controls at */
const DRAWER_ID = 'tiao-drawer'

const stores = new Map<string, JSONStore<DockState>>()

/** the window's sidebar state, or a rooted namespace's own */
function storeFor(scope: Namespace): JSONStore<DockState> {
  const key = scope.root ? `tiao:dock:${scope.name}` : 'tiao:dock'
  let store = stores.get(key)
  if (!store) {
    store = jsonStore<DockState>(key)
    stores.set(key, store)
  }
  return store
}

export function readDockState(scope: Namespace): DockState {
  return storeFor(scope).get()
}

export function writeDockState(scope: Namespace, patch: DockState): void {
  storeFor(scope).patch(patch)
}

export function clearDockState(scope: Namespace): void {
  storeFor(scope).clear()
}

/** the sidebar element and the body its panes stack into */
export interface DockShell {
  root: HTMLElement
  body: HTMLElement
}

interface DockEntry extends DockShell {
  /** the page's own inline padding, restored verbatim on close */
  priorPadding: { start: string; end: string }
  /** the page's own bottom padding while the open drawer pushes it up */
  priorBottom: string | null
  visible: boolean
  /** laid out as a drawer under the page (small screens) instead of beside it */
  drawer: boolean
  /** drawer only: slid up into view */
  open: boolean
  /** toggles body-wide fixed-chrome inset scanning so drawer/hidden modes run zero MutationObservers */
  syncInsets?: (active: boolean) => void
  disposers: (() => void)[]
}

const docks = new WeakMap<Namespace, DockEntry>()

/** sidebar shell for this namespace, or null while its panes are floating */
export function dockRoot(scope: Namespace): HTMLElement | null {
  return docks.get(scope)?.root ?? null
}

/** element docked panes are stacked into */
export function dockBody(scope: Namespace): HTMLElement | null {
  return docks.get(scope)?.body ?? null
}

/** where the sidebar publishes its footprint: the namespace's root, or the page */
const layoutHost = (scope: Namespace) => scope.root ?? scope.document.documentElement

/**
 * Create the sidebar (once per namespace). The window's reflows the page
 * beside it; a rooted namespace's sits over the side of its element.
 */
export function ensureDock(host: DockHost): DockShell {
  const { scope } = host
  const doc = scope.document
  const existing = docks.get(scope)
  if (existing) return existing

  const chrome = withDocument(doc, () => {
    const searchBtn = h('button', 'tiao-titlebar-btn tiao-dock-search', searchIcon())
    searchBtn.type = 'button'
    searchBtn.setAttribute('aria-label', 'Search')
    const gear = h('button', 'tiao-titlebar-btn tiao-dock-gear', gearIcon())
    gear.type = 'button'
    gear.setAttribute('aria-label', 'Sidebar settings')
    gear.setAttribute('data-tiao-menu-trigger', '')
    const header = h('div', 'tiao-dock-header', h('div', 'tiao-titlebar-actions', searchBtn, gear))
    const searchInput = h('input', 'tiao-search-input')
    searchInput.type = 'search'
    searchInput.placeholder = 'Search'
    const searchbar = h('div', 'tiao-searchbar tiao-dock-searchbar', searchInput)
    searchbar.toggleAttribute('inert', true)
    const body = h('div', 'tiao-dock-body')
    const handle = h('div', 'tiao-resize tiao-dock-resize')
    const root = h('div', 'tiao-dock', header, searchbar, body, handle)
    return { root, body, searchBtn, searchInput, searchbar, gear, handle }
  })

  const entry: DockEntry = {
    root: chrome.root,
    body: chrome.body,
    priorPadding: {
      start: doc.body.style.getPropertyValue('padding-inline-start'),
      end: doc.body.style.getPropertyValue('padding-inline-end'),
    },
    priorBottom: null,
    visible: true,
    drawer: false,
    open: false,
    disposers: [],
  }
  docks.set(scope, entry)

  const { searchBtn, searchInput, searchbar, gear, handle } = chrome
  const setSearchOpen = (open: boolean) => {
    searchbar.classList.toggle('tiao-open', open)
    searchbar.toggleAttribute('inert', !open)
    entry.root.classList.toggle('tiao-search-on', open)
    if (open) {
      searchInput.focus()
    } else {
      searchInput.value = ''
      searchInput.blur()
      host.filter('')
    }
  }
  const onSearchToggle = () => setSearchOpen(!searchbar.classList.contains('tiao-open'))
  const onSearchInput = () => host.filter(searchInput.value)
  const onSearchKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setSearchOpen(false)
    }
  }
  searchBtn.addEventListener('click', onSearchToggle)
  searchInput.addEventListener('input', onSearchInput)
  searchInput.addEventListener('keydown', onSearchKey)
  entry.disposers.push(
    () => {
      searchBtn.removeEventListener('click', onSearchToggle)
      searchInput.removeEventListener('input', onSearchInput)
      searchInput.removeEventListener('keydown', onSearchKey)
    },
    tooltip(searchBtn, () => 'Search'),
    tooltip(gear, () => 'Settings'),
  )

  // one settings menu for the whole sidebar, standing in for every pane's own
  const menu = createPaneMenu({
    element: entry.root,
    document: doc,
    createPane: host.createPane,
    getTheme: host.getTheme,
    setTheme: host.setTheme,
    getStyle: host.getStyle,
    setStyle: host.setStyle,
    getAccent: host.getAccent,
    setAccent: host.setAccent,
    getNumbers: host.getNumbers,
    setNumbers: host.setNumbers,
    mode: host.mode,
    sides: {
      getSide: () => dockSide(scope),
      setSide: (side) => {
        writeDockState(scope, { side })
        applySide(scope, entry)
      },
    },
    onDispose: (fn) => entry.disposers.push(fn),
  })
  const onGearClick = () => menu.toggle()
  gear.addEventListener('click', onGearClick)
  entry.disposers.push(() => gear.removeEventListener('click', onGearClick))

  installResize(scope, entry, handle)
  applyWidth(scope, readDockState(scope).width)
  if (scope.root) {
    entry.root.classList.add('tiao-dock-rooted')
    scope.root.append(entry.root)
  } else {
    entry.syncInsets = createFixedInsetsController(doc, entry)
    doc.body.prepend(entry.root)
  }
  applySide(scope, entry)
  return entry
}

/** Remove the sidebar and restore the page's original padding. */
export function closeDock(scope: Namespace): void {
  const entry = docks.get(scope)
  if (!entry) return
  docks.delete(scope)
  for (const fn of entry.disposers) fn()
  entry.root.remove()
  const host = layoutHost(scope)
  for (const prop of ['--tiao-dock-width', '--tiao-dock-inset-start', '--tiao-dock-inset-end']) {
    host.style.removeProperty(prop)
  }
  host.classList.remove('tiao-docked')
  if (!scope.root) {
    scope.document.documentElement.removeAttribute('data-tiao-drawer-open')
    restorePadding(scope.document, entry)
  }
}

/** Hide the sidebar (and its page offset) without losing the docked state. */
export function setDockVisible(scope: Namespace, visible: boolean): void {
  const entry = docks.get(scope)
  if (!entry || entry.visible === visible) return
  entry.visible = visible
  entry.root.classList.toggle('tiao-hidden', !visible)
  applyLayout(scope, entry)
}

/**
 * Lay the dock out as a drawer under the page (small screens) or as the
 * sidebar beside it. The drawer starts closed, so it neither covers nor pads
 * the page until it is opened.
 */
export function setDockDrawer(scope: Namespace, drawer: boolean): void {
  const entry = docks.get(scope)
  if (!entry || entry.drawer === drawer) return
  entry.drawer = drawer
  entry.open = false
  const root = entry.root
  root.classList.toggle('tiao-dock-drawer', drawer)
  root.classList.remove('tiao-open')
  root.toggleAttribute('inert', drawer)
  if (!scope.root) scope.document.documentElement.removeAttribute('data-tiao-drawer-open')
  if (drawer) {
    root.id = DRAWER_ID
    root.setAttribute('role', 'region')
    root.setAttribute('aria-label', 'Debug panes')
  } else {
    for (const attr of ['id', 'role', 'aria-label']) root.removeAttribute(attr)
  }
  applyLayout(scope, entry)
}

/** Slide the drawer up, pushing the page up with it, or back down. */
export function setDrawerOpen(scope: Namespace, open: boolean): void {
  const entry = docks.get(scope)
  if (!entry?.drawer || entry.open === open) return
  entry.open = open
  entry.root.classList.toggle('tiao-open', open)
  entry.root.toggleAttribute('inert', !open)
  if (!scope.root) scope.document.documentElement.toggleAttribute('data-tiao-drawer-open', open)
  applyLayout(scope, entry)
}

function dockSide(scope: Namespace): DockSide {
  return readDockState(scope).side ?? 'left'
}

/** Move the sidebar to its edge and offset what it sits beside from that side. */
function applySide(scope: Namespace, entry: DockEntry): void {
  entry.root.classList.toggle('tiao-dock-end', dockSide(scope) === 'right')
  applyLayout(scope, entry)
}

/**
 * Publish the sidebar's footprint, then reflow the page into what it leaves.
 * Body padding only moves elements in normal flow: fixed page chrome is laid
 * out against the viewport, so a navbar has to read the insets to step aside.
 * A rooted namespace's sidebar covers the side of its element and leaves the
 * page alone; its pinned cards read the insets to stay centered beside it.
 */
function applyLayout(scope: Namespace, entry: DockEntry): void {
  const host = layoutHost(scope)
  const side = dockSide(scope)
  // the drawer sits under the page, so it leaves the sides alone
  const sidebar = entry.visible && !entry.drawer
  host.style.setProperty('--tiao-dock-inset-start', sidebar && side === 'left' ? WIDTH_VAR : '0px')
  host.style.setProperty('--tiao-dock-inset-end', sidebar && side === 'right' ? WIDTH_VAR : '0px')
  host.classList.toggle('tiao-docked', sidebar)
  if (scope.root) return
  entry.syncInsets?.(sidebar)
  if (sidebar || (entry.visible && entry.open)) applyPadding(scope, entry)
  else restorePadding(scope.document, entry)
}

/** marks page chrome the sidebar would cover; the CSS rule does the insetting */
const INSET_ATTR = 'data-tiao-inset'
/** opt a fixed element out of being inset */
const SKIP_ATTR = 'data-tiao-no-inset'
/** tiao's own UI sits beside the sidebar or inside it, never inset by it */
const OWN_UI =
  '.tiao-dock, .tiao-notch, .tiao-pane, .tiao-pins, .tiao-drawer-controls, .tiao-scrub-overlay, .tiao-cursor-layer'

/**
 * Inset the page's own fixed chrome. Body padding only moves elements in normal
 * flow, so a fixed navbar would keep spanning the full viewport and the sidebar
 * would cover one end of it. Marked elements read the inset variables from CSS,
 * which leaves anchor changes, resizes, and `H` with no work to do here.
 *
 * Costs one style pass per dock toggle, then at most one per frame over the
 * nodes the app added.
 */
function createFixedInsetsController(doc: Document, entry: DockEntry): (active: boolean) => void {
  const view = doc.defaultView
  if (!view) return () => {}
  const marked = new Set<Element>()

  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'LINK',
    'META',
    'NOSCRIPT',
    'BR',
    'WBR',
    'TEMPLATE',
  ])

  /** edge-to-edge fixed chrome; floating UI like a toast or modal is left be */
  const spansViewport = (el: Element): boolean => {
    if (marked.has(el) || el.hasAttribute(SKIP_ATTR) || el.closest(OWN_UI)) return false
    if (SKIP_TAGS.has(el.tagName)) return false
    const cs = view.getComputedStyle(el)
    // parseFloat so '0', '0px', and '0%' all read as flush, and 'auto' does not
    if (cs.position !== 'fixed' || parseFloat(cs.left) !== 0 || parseFloat(cs.right) !== 0) {
      return false
    }
    // a fixed box inside a transformed ancestor is pinned to that ancestor, not
    // the viewport, so make anything already rendered prove its width
    const width = el.getBoundingClientRect().width
    return width === 0 || width >= view.innerWidth - 1
  }

  // read every candidate before marking any, so styles settle once; prune tiao's own UI subtrees
  const scan = (roots: Iterable<Element>) => {
    const hits: Element[] = []
    const walk = (el: Element) => {
      if (SKIP_TAGS.has(el.tagName) || el.matches(OWN_UI)) return
      if (spansViewport(el)) hits.push(el)
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        walk(child)
      }
    }
    for (const root of roots) {
      if (!root.isConnected || root.closest(OWN_UI)) continue
      walk(root)
    }
    for (const el of hits) {
      el.setAttribute(INSET_ATTR, '')
      marked.add(el)
    }
  }

  // the page may mount its navbar after the sidebar restores itself on load.
  // Added nodes are scanned in the next frame, before it paints: a microtask
  // per mutation batch would force a style pass on every React commit.
  const added = new Set<Element>()
  let frame = 0
  let observing = false
  const flush = () => {
    frame = 0
    scan(added)
    added.clear()
  }
  const observer = new view.MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof view.HTMLElement && !node.closest(OWN_UI)) added.add(node)
      }
    }
    if (added.size > 0 && !frame) frame = view.requestAnimationFrame(flush)
  })

  const sync = (active: boolean) => {
    if (active === observing) return
    observing = active
    if (active) {
      scan([doc.body])
      observer.observe(doc.body, { childList: true, subtree: true })
    } else {
      observer.disconnect()
      if (frame) {
        view.cancelAnimationFrame(frame)
        frame = 0
      }
      added.clear()
    }
  }

  entry.disposers.push(() => {
    sync(false)
    for (const el of marked) el.removeAttribute(INSET_ATTR)
  })
  return sync
}

/** Drag the sidebar's outer edge to resize it; the page padding tracks along. */
function installResize(scope: Namespace, entry: DockEntry, handle: HTMLElement): void {
  let baseW = 0
  // the handle is on the page-facing edge, so a right-side dock grows leftward
  let grow = 1
  const apply = (dx: number, last: boolean) => {
    const width = clamp(baseW + dx * grow, MIN_WIDTH, MAX_WIDTH)
    applyWidth(scope, width)
    if (last) writeDockState(scope, { width })
  }
  entry.disposers.push(
    draggable(handle, {
      onStart: () => {
        baseW = entry.root.getBoundingClientRect().width
        grow = dockSide(scope) === 'right' ? -1 : 1
      },
      onMove: (s) => {
        if (s.moved) apply(s.dx, false)
      },
      onEnd: (s) => {
        if (s.moved) apply(s.dx, true)
      },
    }),
  )
}

function applyWidth(scope: Namespace, width: number | undefined): void {
  const w = clamp(width ?? DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH)
  layoutHost(scope).style.setProperty('--tiao-dock-width', `${w}px`)
}

function applyPadding(scope: Namespace, entry: DockEntry): void {
  const doc = scope.document
  restorePadding(doc, entry)
  const style = doc.body.style
  if (entry.drawer) {
    // read on every open, so a page that changed its padding since gets that back
    entry.priorBottom = style.getPropertyValue('padding-block-end')
    style.setProperty('padding-block-end', DRAWER_HEIGHT_VAR)
    return
  }
  const edge = dockSide(scope) === 'right' ? 'end' : 'start'
  style.setProperty(`padding-inline-${edge}`, `var(--tiao-dock-inset-${edge})`)
}

function restorePadding(doc: Document, entry: DockEntry): void {
  setPadding(doc, 'padding-inline-start', entry.priorPadding.start)
  setPadding(doc, 'padding-inline-end', entry.priorPadding.end)
  if (entry.priorBottom === null) return
  setPadding(doc, 'padding-block-end', entry.priorBottom)
  entry.priorBottom = null
}

function setPadding(doc: Document, edge: string, value: string): void {
  if (value) doc.body.style.setProperty(edge, value)
  else doc.body.style.removeProperty(edge)
}
