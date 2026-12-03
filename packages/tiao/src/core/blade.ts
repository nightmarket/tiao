import { spring } from 'motion'
import { animate } from 'motion/mini'
import { h, icon, longPress, selectTab, withDocument } from './dom'
import { Emitter } from './emitter'
import type { PinBoard } from './pins'
import type {
  AddBindingOptions,
  BindingOptions,
  InputPlugin,
  MonitorPlugin,
  PluginRegistry,
  PluginView,
  VisibilityOptions,
} from './plugin'
import { SPRINGS } from './styles'
import { onInterval } from './ticker'
import type { JSONStore } from './util'
import { Value } from './value'
import { sameShape, sameValue, type ValueStore } from './values'

/** how long BindingApi.flash outlines a row; matches the tiao-row-flash animation */
const FLASH_MS = 2000
const flashTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

/** Provided by the root Pane to every descendant. */
export interface BladeHost {
  document: Document
  registry: PluginRegistry
  /** where bound values persist; absent for panes without an id or storage */
  values?: ValueStore
  /** told of every settled edit and the value it replaced (feeds undo/redo) */
  onSettle?: SettleListener
  /** the page's pinned values; absent where rows can't be featured */
  pins?: PinBoard
  /** rows lay out the way pinned cards draw them (Pane.mode 'full-width') */
  fullWidth?: Value<boolean>
  /** which rows are pinned, by storage path; absent for panes without an id or storage */
  pinStore?: JSONStore<Record<string, boolean>>
  /** enclosing pane's current title, so pinned card order survives same-named rows */
  paneTitle?: () => string | undefined
  /** false for settings menus, whose rows drive UI chrome rather than app values */
  trackOverrides?: boolean
}

export type SettleListener = (binding: BindingApi<unknown>, from: unknown, to: unknown) => void

/** row element -> its binding, for right-click lookups */
const rowBindings = new WeakMap<Element, BindingApi<unknown>>()

/** the binding whose row holds `target`, if any */
export function bindingAt(target: Element | null): BindingApi<unknown> | undefined {
  for (let row = target?.closest('.tiao-row'); row; row = row.parentElement?.closest('.tiao-row')) {
    const binding = rowBindings.get(row)
    if (binding) return binding
  }
  return undefined
}

/**
 * When a click lands outside a focused pane input, the pane blurs it on
 * pointerdown (see Pane). If that click lands on the same row, its later
 * `click` must not immediately re-activate the input we just deselected.
 */
let lastPointerBlurAt = 0
let lastPointerBlurRow: Element | null = null

/** internal: called by the Pane right before it blurs an input from a pointerdown */
export function markPointerBlur(row: Element | null): void {
  lastPointerBlurAt = Date.now()
  lastPointerBlurRow = row
}

function clickFollowsPointerBlur(row: Element): boolean {
  return lastPointerBlurRow === row && Date.now() - lastPointerBlurAt < 400
}

export interface TiaoChangeEvent<T = unknown> {
  value: T
  last: boolean
  target: BindingApi<T>
  key: string
  source?: 'api' | 'ui' | 'refresh' | 'monitor' | undefined
}

/** items with a showIf predicate on the page; while none exist, edits skip the visibility walk */
let showIfItems = 0

export abstract class Item {
  abstract readonly element: HTMLElement
  private _parent: Container | null = null
  protected disposers: (() => void)[] = []
  /** user-set visibility; independent of any showIf predicate */
  private _hidden = false
  /** predicate-driven visibility; the row hides when either flag is set */
  private _condHidden = false
  private _disabled = false
  private _showIf: (() => boolean) | undefined = undefined
  private disposed = false

  get parent(): Container | null {
    return this._parent
  }
  set parent(v: Container | null) {
    this._parent = v
  }

  get hidden(): boolean {
    return this._hidden || this._condHidden
  }
  set hidden(v: boolean) {
    this._hidden = v
    this.applyHidden()
  }

  get disabled(): boolean {
    return this._disabled
  }
  set disabled(v: boolean) {
    this._disabled = v
    this.element.classList.toggle('tiao-disabled', v)
  }

  /** when set, the predicate drives its own hidden flag (re-run after settled changes);
      it never overwrites a manual `hidden = true` */
  setShowIf(fn?: (() => boolean) | undefined): void {
    if (fn && !this._showIf) showIfItems++
    else if (!fn && this._showIf) showIfItems--
    this._showIf = fn
    if (fn) {
      this.syncShowIf()
    } else {
      this._condHidden = false
      this.applyHidden()
    }
  }

  /** internal: re-apply showIf when present */
  syncShowIf(): void {
    if (!this._showIf) return
    this._condHidden = !this._showIf()
    this.applyHidden()
  }

  private applyHidden(): void {
    this.element.classList.toggle('tiao-hidden', this._hidden || this._condHidden)
  }

  /** register cleanup to run when this item is disposed */
  onDispose(fn: () => void): void {
    this.disposers.push(fn)
  }

  /** internal: hide/show against a search query; returns whether this item matched */
  applySearch(query: string): boolean {
    const match = query === '' || this.searchText().toLowerCase().includes(query)
    this.element.classList.toggle('tiao-search-miss', !match)
    return match
  }

  /** text a search query matches against (labels, titles, ...) */
  protected searchText(): string {
    return ''
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this._showIf) showIfItems--
    for (const fn of this.disposers) fn()
    this.disposers = []
    this.element.remove()
    this.parent?.detach(this)
    this.parent = null
  }
}

interface ContainerEvents {
  change: TiaoChangeEvent
  [key: string]: unknown
}

export abstract class Container extends Item {
  /** element that receives children rows */
  abstract readonly rack: HTMLElement
  readonly children: Item[] = []
  protected emitter = new Emitter<ContainerEvents>()

  constructor(protected host: BladeHost) {
    super()
  }

  on(name: 'change', fn: (ev: TiaoChangeEvent) => void): () => void {
    return this.emitter.on(name, fn)
  }

  /** internal: bubble a change event up the tree */
  bubble(ev: TiaoChangeEvent): void {
    this.emitter.emit('change', ev)
    if (this.parent) {
      this.parent.bubble(ev)
    } else if (showIfItems > 0 && ev.last !== false && ev.source !== 'monitor') {
      walkItems(this, (item) => item.syncShowIf())
    }
  }

  addBinding<O extends object, K extends keyof O & string>(
    target: O,
    key: K,
    options: AddBindingOptions = {},
  ): BindingApi<O[K]> {
    const { showIf, hidden, disabled, ...pluginOpts } = options
    // all add* methods create under the host document so h()/icon() build
    // elements in the right realm (PaneOptions.document)
    const api = withDocument(
      this.host.document,
      () => new BindingApi<O[K]>(this.host, target as Record<string, O[K]>, key, pluginOpts),
    )
    this.attach(api)
    if (this.host.values && !pluginOpts.readonly && pluginOpts.persist !== false) {
      api.persistPath = valuePath(this, pluginOpts.label ?? key)
      persistValue(this.host.values, api.persistPath, api)
      if (this.host.pinStore?.get()[api.persistPath]) api.pinned = true
    }
    // after the saved value lands, so restoring it isn't an edit
    if (this.host.onSettle && !pluginOpts.readonly) api.trackSettled(this.host.onSettle)
    applyVisibility(api, { showIf, hidden, disabled })
    return api
  }

  addFolder(
    params: {
      title: string
      expanded?: boolean
      collapsible?: boolean
      /** tints the folder title; caret and depth line get softer mixes of it */
      color?: string
    } & VisibilityOptions,
  ): FolderApi {
    const { showIf, hidden, disabled, ...folderParams } = params
    const api = withDocument(this.host.document, () => new FolderApi(this.host, folderParams))
    this.attach(api)
    applyVisibility(api, { showIf, hidden, disabled })
    return api
  }

  addButton(params: { title: string; label?: string } & VisibilityOptions): ButtonApi {
    const { showIf, hidden, disabled, ...buttonParams } = params
    const api = withDocument(this.host.document, () => new ButtonApi(buttonParams))
    this.attach(api)
    applyVisibility(api, { showIf, hidden, disabled })
    return api
  }

  addButtonGroup(
    params: { label?: string; buttons: Record<string, () => void> } & VisibilityOptions,
  ): ButtonGroupApi {
    const { showIf, hidden, disabled, ...groupParams } = params
    const api = withDocument(this.host.document, () => new ButtonGroupApi(groupParams))
    this.attach(api)
    applyVisibility(api, { showIf, hidden, disabled })
    return api
  }

  addTab(params: { pages: { title: string }[]; expanded?: boolean } & VisibilityOptions): TabApi {
    const { showIf, hidden, disabled, ...tabParams } = params
    const api = withDocument(this.host.document, () => new TabApi(this.host, tabParams))
    this.attach(api)
    applyVisibility(api, { showIf, hidden, disabled })
    return api
  }

  addSeparator(): SeparatorApi {
    const api = withDocument(this.host.document, () => new SeparatorApi())
    this.attach(api)
    return api
  }

  addBlade(params: Record<string, unknown> & VisibilityOptions): BladeApi {
    const { showIf, hidden, disabled, ...bladeParams } = params
    const api = withDocument(this.host.document, () => new BladeApi(this.host, bladeParams))
    this.attach(api)
    applyVisibility(api, { showIf, hidden, disabled })
    return api
  }

  protected attach(item: Item, index?: number): void {
    item.parent = this
    if (index !== undefined && index >= 0 && index < this.children.length) {
      const ref = this.children[index]
      this.children.splice(index, 0, item)
      if (ref) this.rack.insertBefore(item.element, ref.element)
      else this.rack.append(item.element)
    } else {
      this.children.push(item)
      this.rack.append(item.element)
    }
    updateItemDepth(item)
    this.notifyStructure()
  }

  /** internal: remove bookkeeping only (called from Item.dispose) */
  detach(item: Item): void {
    const i = this.children.indexOf(item)
    if (i >= 0) this.children.splice(i, 1)
    this.notifyStructure()
  }

  /** internal: bubbles child add/remove to the root (the Pane renumbers sections) */
  notifyStructure(): void {
    this.parent?.notifyStructure()
  }

  /**
   * A container matches when its own title matches (whole subtree stays
   * visible) or when any descendant matches (folder shown, forced open so the
   * hits are reachable).
   */
  override applySearch(query: string): boolean {
    const titleMatch = query === '' || this.searchText().toLowerCase().includes(query)
    let childMatch = false
    for (const child of this.children) {
      if (child.applySearch(titleMatch ? '' : query)) childMatch = true
    }
    const match = titleMatch || childMatch
    this.element.classList.toggle('tiao-search-miss', !match)
    this.element.classList.toggle('tiao-search-open', query !== '' && childMatch && !titleMatch)
    if (this instanceof FolderApi) this.syncContentAccess()
    return match
  }

  /** re-read all bindings in this subtree from their targets */
  refresh(): void {
    for (const child of this.children) {
      if (child instanceof BindingApi) child.refresh()
      else if (child instanceof Container) child.refresh()
      else if (child instanceof TabApi) child.refresh()
    }
    // a refresh signals "my params changed outside the pane" — re-run showIf
    // predicates too, so mutate-then-refresh also updates conditional rows
    if (!this.parent) walkItems(this, (item) => item.syncShowIf())
  }

  override dispose(): void {
    for (const child of [...this.children]) child.dispose()
    this.emitter.clear()
    super.dispose()
  }
}

/** titles of the folders and tab pages around `container` (itself included), outermost first */
export function sectionTitles(container: Container | null): string[] {
  const titles: string[] = []
  for (let c = container; c; c = c.parent) {
    if (c instanceof FolderApi || c instanceof TabPageApi) titles.unshift(c.title)
  }
  return titles
}

/** storage path for a row: enclosing folder / tab-page titles, then the key */
function valuePath(container: Container, key: string): string {
  return [...sectionTitles(container), key].join('/')
}

/**
 * Seed a binding from storage, then keep the stored copy current. Only settled
 * values are written: mid-drag frames, graph samples, and app-driven refreshes
 * would otherwise hit localStorage every tick.
 */
function persistValue<T>(store: ValueStore, path: string, api: BindingApi<T>): void {
  const saved = store.read(path)
  if (sameShape(saved, api.defaultValue)) api.value.set(saved as T)
  api.onDispose(
    api.value.subscribe((v, meta) => {
      if (meta.sample || meta.last === false || meta.source === 'refresh') return
      store.write(path, v)
    }),
  )
}

/** visit every binding under `item`, descending into folders and tab pages */
export function walkBindings(item: Item, fn: (binding: BindingApi<unknown>) => void): void {
  if (item instanceof BindingApi) fn(item)
  else if (item instanceof Container) for (const child of item.children) walkBindings(child, fn)
  else if (item instanceof TabApi) for (const page of item.pages) walkBindings(page, fn)
}

/**
 * Collect the visible overridden rows under `item`, opening whatever hides
 * them: collapsed folders expand, and a tab whose current page holds none
 * switches to the first page that does. Returns whether any were found.
 */
export function revealOverridden(item: Item, found: BindingApi<unknown>[]): boolean {
  if (item.hidden) return false
  if (item instanceof BindingApi) {
    if (!item.overridden) return false
    found.push(item)
    return true
  }
  if (item instanceof TabApi) {
    const hits = item.pages.map((page) => revealOverridden(page, found))
    if (!hits.includes(true)) return false
    if (!hits[item.selectedIndex]) item.selectedIndex = hits.indexOf(true)
    item.expanded = true
    return true
  }
  if (item instanceof Container) {
    let any = false
    for (const child of item.children) if (revealOverridden(child, found)) any = true
    if (any && item instanceof FolderApi) item.expanded = true
    return any
  }
  return false
}

/**
 * Open the way from `item` down to `target`: collapsed folders expand and tabs
 * switch to the page holding it. Returns whether `target` is under `item`.
 */
export function revealItem(item: Item, target: Item): boolean {
  if (item === target) return true
  if (item instanceof TabApi) {
    const page = item.pages.findIndex((p) => revealItem(p, target))
    if (page < 0) return false
    item.selectedIndex = page
    item.expanded = true
    return true
  }
  if (!(item instanceof Container) || !item.children.some((c) => revealItem(c, target))) {
    return false
  }
  if (item instanceof FolderApi) item.expanded = true
  return true
}

/** visit every item under `root`, including tab pages that are not in `children` */
function walkItems(item: Item, fn: (item: Item) => void): void {
  fn(item)
  if (item instanceof Container) for (const child of item.children) walkItems(child, fn)
  else if (item instanceof TabApi) for (const page of item.pages) walkItems(page, fn)
}

function applyVisibility(item: Item, opts: VisibilityOptions): void {
  if (opts.disabled) item.disabled = true
  if (opts.hidden) item.hidden = true
  if (opts.showIf) item.setShowIf(opts.showIf)
}

const DEFAULT_MONITOR_INTERVAL = 66

/** shared meta objects so per-tick polling does not allocate */
const MONITOR_META = { source: 'monitor' } as const
const GRAPH_MONITOR_META = { source: 'monitor', sample: true } as const
const REFRESH_META = { source: 'refresh' } as const

interface BindingEvents<T> {
  change: TiaoChangeEvent<T>
  [key: string]: unknown
}

export class BindingApi<T> extends Item {
  readonly element: HTMLElement
  readonly key: string
  readonly value: Value<T>
  /** the value the code declared, restored by reset() */
  readonly defaultValue: T
  /** internal: where this row's value persists; null when it doesn't */
  persistPath: string | null = null
  /** reads the app instead of editing it (readonly) */
  readonly monitor: boolean
  /** internal: `overridden` as of the notch's last count, so a drag frame that
      doesn't cross the default can skip the recount */
  counted = false
  private bindingEmitter = new Emitter<BindingEvents<T>>()
  private labelEl: HTMLElement | null = null
  private labelText: string
  private readonly plugin: InputPlugin<unknown> | MonitorPlugin<unknown>
  /** whether the row's view is laid out the way a pinned card draws it */
  private featured = false
  /** cleanup for the row's current view, run when it is rebuilt or the binding goes */
  private viewDisposers: (() => void)[] = []

  constructor(
    private readonly host: BladeHost,
    private target: Record<string, T>,
    key: string,
    private readonly options: BindingOptions,
  ) {
    super()
    this.key = key
    this.monitor = options.readonly === true
    const initial = target[key] as T
    this.defaultValue = initial
    const label = options.label ?? key
    this.labelText = label
    this.value = new Value<T>(initial)

    const plugin = options.readonly
      ? host.registry.findMonitor(initial, options)
      : host.registry.findInput(initial, options)
    if (!plugin) {
      throw new Error(
        `tiao: no ${options.readonly ? 'monitor' : 'input'} plugin accepts key "${key}" (value: ${JSON.stringify(initial)})`,
      )
    }
    this.plugin = plugin

    this.element = h('div', 'tiao-row')
    rowBindings.set(this.element, this as BindingApi<unknown>)
    const { fullWidth } = host
    this.mountView(fullWidth?.get() ?? false)
    if (fullWidth && plugin.featurable) {
      this.disposers.push(
        fullWidth.subscribe((featured) => {
          withDocument(host.document, () => this.mountView(featured))
        }),
      )
    }
    this.disposers.push(() => this.unmountView())

    if (!this.monitor && host.trackOverrides !== false) {
      this.disposers.push(
        this.value.subscribe(() => {
          this.element.classList.toggle('tiao-row-changed', this.overridden)
        }),
      )
    }

    if (options.readonly) {
      this.element.classList.add('tiao-row-monitor')
      const interval = options.interval ?? DEFAULT_MONITOR_INTERVAL
      if (Number.isFinite(interval)) {
        this.disposers.push(
          onInterval(() => {
            const next = this.target[this.key] as T
            const meta =
              options.view === 'graph' && Object.is(this.value.get(), next)
                ? GRAPH_MONITOR_META
                : MONITOR_META
            this.value.set(next, meta)
          }, interval),
        )
      }
    }
    // Monitors emit actual changes too; repeated graph samples only advance
    // the internal timeline and never write back or become public events.
    this.disposers.push(
      this.value.subscribe((v, meta) => {
        // Repeated graph samples advance time without becoming public changes.
        if (meta.sample) return
        if (!options.readonly && meta.source !== 'refresh') this.target[this.key] = v
        const ev: TiaoChangeEvent<T> = {
          value: v,
          last: meta.last ?? true,
          target: this,
          key: this.key,
          source: meta.source,
        }
        this.bindingEmitter.emit('change', ev)
        this.parent?.bubble(ev as TiaoChangeEvent)
      }),
    )
  }

  get label(): string {
    return this.labelEl?.textContent ?? this.labelText
  }
  set label(v: string) {
    this.labelText = v
    if (this.labelEl) this.labelEl.textContent = v
    // a featured view draws the label itself
    else if (this.featured) withDocument(this.host.document, () => this.mountView(true))
  }

  /** build the plugin's view into the row, replacing the one it had */
  private mountView(featured: boolean): void {
    this.unmountView()
    this.featured = featured
    const view = this.plugin.create({
      document: this.host.document,
      value: this.value as Value<unknown>,
      defaultValue: this.defaultValue,
      options: this.options,
      label: this.labelText,
      featured,
      onDispose: (fn) => this.viewDisposers.push(fn),
    })
    const row = this.element
    row.classList.toggle('tiao-row-full', view.full === true)
    if (view.full) {
      this.labelEl = null
      row.replaceChildren(view.element)
    } else {
      this.labelEl = h('div', 'tiao-label', this.labelText)
      row.replaceChildren(this.labelEl, h('div', 'tiao-control', view.element))
    }

    // clicking the row outside the concrete control activates it (focus input, open picker, ...);
    // long-pressing the label starts a scrub/drag when the plugin supports it
    const activates = (view.activate || view.beginScrub) && !view.full
    row.classList.toggle('tiao-row-activate', Boolean(activates))
    if (!activates) return
    let suppressClick = false
    if (view.beginScrub) {
      this.viewDisposers.push(
        longPress(row, {
          filter: (e) => {
            // a finger held on a label in the drawer is a tap (or a scroll), never a scrub
            if (row.closest('.tiao-dock-drawer')) return false
            const t = e.target as Node | null
            return !(t && view.element.contains(t))
          },
          onLongPress: (e) => {
            suppressClick = true
            e.preventDefault()
            view.beginScrub?.(e)
          },
          onTap: () => {
            suppressClick = false
          },
        }),
      )
    }
    if (view.activate) {
      const onRowClick = (e: MouseEvent) => {
        if (suppressClick) {
          suppressClick = false
          return
        }
        const target = e.target as Node | null
        if (target && view.element.contains(target)) return
        // this click just deselected this row's input; don't immediately focus it again
        if (clickFollowsPointerBlur(row)) return
        view.activate?.()
      }
      row.addEventListener('click', onRowClick)
      this.viewDisposers.push(() => row.removeEventListener('click', onRowClick))
    }
  }

  private unmountView(): void {
    for (const fn of this.viewDisposers) fn()
    this.viewDisposers = []
  }

  protected override searchText(): string {
    return `${this.label} ${this.key}`
  }

  on(name: 'change', fn: (ev: TiaoChangeEvent<T>) => void): () => void {
    return this.bindingEmitter.on(name, fn)
  }

  /** re-read the current value from the bound object */
  refresh(): void {
    this.value.set(this.target[this.key] as T, REFRESH_META)
  }

  /** restore the value the code declared (and write it back to the target) */
  reset(): void {
    this.value.set(this.defaultValue)
  }

  /**
   * internal: report each settled change with the value it replaced. Drag
   * previews don't count, so a whole drag reports once, from where it began.
   */
  trackSettled(fn: SettleListener): void {
    let committed = this.value.get()
    this.disposers.push(
      this.value.subscribe((v, meta) => {
        if (meta.sample || meta.last === false) return
        const from = committed
        committed = v
        // the app changed the bound object itself; nothing to undo
        if (meta.source === 'refresh' || sameValue(from, v)) return
        fn(this as BindingApi<unknown>, from, v)
      }),
    )
  }

  /** an editable row whose value differs from the default the code declared */
  get overridden(): boolean {
    return !this.monitor && !sameValue(this.value.get(), this.defaultValue)
  }

  /**
   * Featured in a larger card at the bottom center of the page, which stays up
   * while the pane is hidden. Remembered across reloads for persisted rows.
   */
  get pinned(): boolean {
    return this.host.pins?.has(this) ?? false
  }
  set pinned(v: boolean) {
    const { pins, pinStore } = this.host
    if (!pins) return
    if (v) pins.pin(this)
    else pins.unpin(this)
    if (this.persistPath !== null) pinStore?.patch({ [this.persistPath]: v || undefined })
  }

  /** internal: stable key for persisting card order within the featured stack */
  get pinKey(): string {
    const paneTitle = this.host.paneTitle?.()?.trim() ?? ''
    const path = this.persistPath ?? [...sectionTitles(this.parent), this.labelText].join('/')
    return paneTitle ? `${paneTitle}:${path}` : path
  }

  /** internal: a second view of this value, drawn large in the pinned stack */
  feature(onDispose: (fn: () => void) => void): PluginView {
    return this.plugin.create({
      document: this.host.document,
      value: this.value as Value<unknown>,
      defaultValue: this.defaultValue,
      options: this.options,
      label: this.label,
      featured: true,
      onDispose,
    })
  }

  /** internal: outline the row in the accent for a moment */
  flash(): void {
    const el = this.element
    clearTimeout(flashTimers.get(el))
    el.classList.remove('tiao-row-flash')
    // restart the animation when a flash is already running
    void el.offsetWidth
    el.classList.add('tiao-row-flash')
    flashTimers.set(
      el,
      setTimeout(() => el.classList.remove('tiao-row-flash'), FLASH_MS),
    )
  }

  override dispose(): void {
    // the stored pin stays, so the row comes back pinned when it is added again
    this.host.pins?.unpin(this)
    this.bindingEmitter.clear()
    super.dispose()
  }
}

interface ButtonEvents {
  click: { target: ButtonApi }
  [key: string]: unknown
}

export class ButtonApi extends Item {
  readonly element: HTMLElement
  private buttonEmitter = new Emitter<ButtonEvents>()
  private buttonEl: HTMLButtonElement
  private labelText: string

  constructor(params: { title: string; label?: string }) {
    super()
    this.labelText = params.label ?? ''
    this.buttonEl = h('button', 'tiao-button', params.title)
    this.buttonEl.type = 'button'
    const onClick = () => {
      if (!this.disabled) this.buttonEmitter.emit('click', { target: this })
    }
    this.buttonEl.addEventListener('click', onClick)
    this.disposers.push(() => this.buttonEl.removeEventListener('click', onClick))

    this.element = params.label
      ? h(
          'div',
          'tiao-row',
          h('div', 'tiao-label', params.label),
          h('div', 'tiao-control', this.buttonEl),
        )
      : h('div', 'tiao-row tiao-row-full', this.buttonEl)
  }

  get title(): string {
    return this.buttonEl.textContent ?? ''
  }
  set title(v: string) {
    this.buttonEl.textContent = v
  }

  protected override searchText(): string {
    return `${this.title} ${this.labelText}`
  }

  on(name: 'click', fn: (ev: { target: ButtonApi }) => void): () => void {
    return this.buttonEmitter.on(name, fn)
  }

  override dispose(): void {
    this.buttonEmitter.clear()
    super.dispose()
  }
}

/** A row of equally-styled action buttons, each with its own callback. */
export class ButtonGroupApi extends Item {
  readonly element: HTMLElement
  private titles: string[]

  constructor(params: { label?: string; buttons: Record<string, () => void> }) {
    super()
    this.titles = Object.keys(params.buttons)
    const group = h('div', 'tiao-btngroup')
    for (const [title, onClick] of Object.entries(params.buttons)) {
      const btn = h('button', 'tiao-button', title)
      btn.type = 'button'
      const handler = () => {
        if (!this.disabled) onClick()
      }
      btn.addEventListener('click', handler)
      this.disposers.push(() => btn.removeEventListener('click', handler))
      group.append(btn)
    }
    this.element = params.label
      ? h('div', 'tiao-row', h('div', 'tiao-label', params.label), h('div', 'tiao-control', group))
      : h('div', 'tiao-row tiao-row-full', group)
  }

  protected override searchText(): string {
    const label = this.element.querySelector('.tiao-label')?.textContent ?? ''
    return `${label} ${this.titles.join(' ')}`
  }
}

export class SeparatorApi extends Item {
  readonly element: HTMLElement

  constructor() {
    super()
    this.element = h('div', 'tiao-separator')
  }
}

/** Generic blade row backed by a blade plugin (e.g. FPS graph). */
export class BladeApi extends Item {
  readonly element: HTMLElement

  constructor(host: BladeHost, params: Record<string, unknown>) {
    super()
    const plugin = host.registry.findBlade(params)
    if (!plugin) {
      throw new Error(`tiao: no blade plugin accepts view "${String(params['view'])}"`)
    }
    const view = plugin.create({
      document: host.document,
      params,
      onDispose: (fn) => this.disposers.push(fn),
    })
    this.element = h('div', `tiao-row${view.full ? ' tiao-row-full' : ''}`, view.element)
  }
}

export class FolderApi extends Container {
  readonly element: HTMLElement
  readonly rack: HTMLElement
  private _expanded: boolean
  private headerEl: HTMLButtonElement
  private bodyEl: HTMLElement

  private collapsible: boolean

  constructor(
    host: BladeHost,
    params: { title: string; expanded?: boolean; collapsible?: boolean; color?: string },
  ) {
    super(host)
    this.collapsible = params.collapsible ?? true
    this._expanded = this.collapsible ? (params.expanded ?? true) : true
    this.rack = h('div', 'tiao-rack')
    this.headerEl = h(
      'button',
      'tiao-folder-header',
      icon('chevron'),
      h('span', 'tiao-folder-heading', h('span', 'tiao-folder-title', params.title)),
    )
    this.headerEl.type = 'button'
    const frame = folderFrame(this.headerEl, this.rack)
    this.bodyEl = frame.body
    this.element = frame.element
    if (params.color) {
      this.element.classList.add('tiao-folder-colored')
      this.element.style.setProperty('--tiao-folder-color', params.color)
    }
    this.applyExpanded()

    if (this.collapsible) {
      this.disposers.push(
        onToggle([this.headerEl, frame.line], () => {
          this.expanded = !this.expanded
        }),
      )
    } else {
      this.element.classList.add('tiao-folder-static')
      this.headerEl.tabIndex = -1
    }
  }

  get title(): string {
    return this.headerEl.querySelector('.tiao-folder-title')?.textContent ?? ''
  }
  set title(v: string) {
    const el = this.headerEl.querySelector('.tiao-folder-title')
    if (el) el.textContent = v
  }

  /** internal: show/clear the section number before the title (pane "Numbers" setting) */
  setSectionIndex(index: string | null): void {
    const heading = this.headerEl.querySelector('.tiao-folder-heading')
    let el = heading?.querySelector('.tiao-folder-index')
    if (index === null) {
      el?.remove()
      return
    }
    if (!el) {
      el = h('span', 'tiao-folder-index')
      heading?.querySelector('.tiao-folder-title')?.before(el)
    }
    el.textContent = index
  }

  get expanded(): boolean {
    return this._expanded
  }
  set expanded(v: boolean) {
    if (!this.collapsible || this._expanded === v) return
    this._expanded = v
    this.applyExpanded()
  }

  protected override searchText(): string {
    return this.title
  }

  private applyExpanded(): void {
    this.element.classList.toggle('tiao-expanded', this._expanded)
    this.headerEl.setAttribute('aria-expanded', String(this._expanded))
    this.syncContentAccess()
  }

  syncContentAccess(): void {
    syncBodyAccess(this.element, this.bodyEl, this._expanded)
  }
}

/** a folder's header, clipped body, and the depth line beside it; tab groups share it */
function folderFrame(header: HTMLElement, ...content: HTMLElement[]) {
  // the depth line doubles as a collapse control (keyboard users have the header)
  const line = h('button', 'tiao-folder-line')
  line.type = 'button'
  line.tabIndex = -1
  line.setAttribute('aria-hidden', 'true')
  const clip = h('div', 'tiao-folder-clip', ...content)
  const body = h('div', 'tiao-folder-body', clip, line)
  return { element: h('div', 'tiao-folder', header, body), body, clip, line }
}

function onToggle(targets: HTMLElement[], fn: (ev: MouseEvent) => void): () => void {
  for (const el of targets) el.addEventListener('click', fn)
  return () => {
    for (const el of targets) el.removeEventListener('click', fn)
  }
}

/** Collapse hides nested controls from the tab order; search-forced-open
 * bodies stay reachable. Matches disclosure-widget a11y (no auto-expand). */
function syncBodyAccess(element: HTMLElement, body: HTMLElement, expanded: boolean): void {
  const open = expanded || element.classList.contains('tiao-search-open')
  body.toggleAttribute('inert', !open)
  body.setAttribute('aria-hidden', String(!open))
}

/** Exposes nesting depth to CSS so control columns stay aligned across
 * indent levels (see .tiao-label). Folders and tab pages each indent once. */
function updateDepth(container: Container): void {
  let depth = 0
  for (let c: Container | null = container; c; c = c.parent) {
    if (c instanceof FolderApi || c instanceof TabPageApi) depth++
  }
  container.rack.style.setProperty('--tiao-depth', String(depth))
  for (const child of container.children) updateItemDepth(child)
}

function updateItemDepth(item: Item): void {
  if (item instanceof FolderApi) updateDepth(item)
  else if (item instanceof TabApi) for (const page of item.pages) updateDepth(page)
}

export class TabPageApi extends Container {
  readonly element: HTMLElement
  readonly rack: HTMLElement

  constructor(
    host: BladeHost,
    readonly title: string,
  ) {
    super(host)
    this.rack = h('div', 'tiao-rack tiao-tab-page')
    this.element = this.rack
  }

  protected override searchText(): string {
    return this.title
  }
}

const COLLAPSE_SPRING = {
  type: spring,
  visualDuration: SPRINGS.collapse[0],
  bounce: SPRINGS.collapse[1],
}

/**
 * A folder whose heading is its page titles: the picked one reads as the
 * title, and its page fills the body. Picking the open page's title folds the
 * group like a folder's header would.
 */
export class TabApi extends Item {
  readonly element: HTMLElement
  readonly pages: TabPageApi[]
  private nav = h('div', 'tiao-tab-titles')
  private caret = h('button', 'tiao-tab-caret', icon('chevron'))
  private body: HTMLElement
  private clip: HTMLElement
  private buttons: HTMLButtonElement[] = []
  private _selectedIndex = 0
  private _expanded: boolean
  private resize: ReturnType<typeof animate> | null = null

  constructor(host: BladeHost, params: { pages: { title: string }[]; expanded?: boolean }) {
    super()
    this._expanded = params.expanded ?? true
    const nav = this.nav
    nav.setAttribute('role', 'tablist')
    this.caret.type = 'button'
    this.caret.setAttribute('aria-label', 'Toggle pages')
    this.pages = params.pages.map((p, i) => {
      const page = new TabPageApi(host, p.title)
      page.parent = null
      const btn = h('button', 'tiao-tab-title', p.title)
      btn.type = 'button'
      btn.setAttribute('role', 'tab')
      this.disposers.push(
        onToggle([btn], () => {
          if (i === this._selectedIndex) this.expanded = !this._expanded
          else {
            this.selectedIndex = i
            this.expanded = true
          }
        }),
      )
      this.buttons.push(btn)
      nav.append(btn)
      return page
    })
    const header = h('div', 'tiao-folder-header tiao-tab-header', this.caret, nav)
    const frame = folderFrame(header, ...this.pages.map((p) => p.element))
    this.element = frame.element
    this.element.classList.add('tiao-tab')
    this.body = frame.body
    this.clip = frame.clip
    this.disposers.push(
      onToggle([header, frame.line], (ev) => {
        if (ev.target instanceof Node && nav.contains(ev.target)) return
        this.expanded = !this._expanded
      }),
      () => this.resize?.stop(),
    )
    this.applySelection()
    this.applyExpanded()
  }

  /** tab pages bubble through the tab's parent container */
  override set parent(c: Container | null) {
    super.parent = c
    for (const p of this.pages) p.parent = c
  }
  override get parent(): Container | null {
    return super.parent
  }

  get selectedIndex(): number {
    return this._selectedIndex
  }
  set selectedIndex(i: number) {
    if (i === this._selectedIndex) return
    this.resize?.stop()
    const clip = this.clip
    const from = clip.offsetHeight
    clip.style.removeProperty('height')
    this._selectedIndex = i
    this.applySelection()
    const to = clip.offsetHeight
    if (!this._expanded || from === to) return
    this.resize = animate(clip, { height: [`${from}px`, `${to}px`] }, COLLAPSE_SPRING)
    this.resize.finished.then(() => clip.style.removeProperty('height'))
  }

  get expanded(): boolean {
    return this._expanded
  }
  set expanded(v: boolean) {
    if (this._expanded === v) return
    this._expanded = v
    this.applyExpanded()
  }

  refresh(): void {
    for (const p of this.pages) p.refresh()
  }

  /** the titles stay visible while any page holds a match, and open to show it */
  override applySearch(query: string): boolean {
    let match = false
    for (const p of this.pages) if (p.applySearch(query)) match = true
    this.element.classList.toggle('tiao-search-miss', !match)
    this.element.classList.toggle('tiao-search-open', query !== '' && match)
    syncBodyAccess(this.element, this.body, this._expanded)
    return match
  }

  private applySelection(): void {
    this.pages.forEach((p, i) => {
      p.element.classList.toggle('tiao-selected', i === this._selectedIndex)
    })
    selectTab(this.nav, this.buttons, this._selectedIndex)
  }

  private applyExpanded(): void {
    this.element.classList.toggle('tiao-expanded', this._expanded)
    this.caret.setAttribute('aria-expanded', String(this._expanded))
    syncBodyAccess(this.element, this.body, this._expanded)
  }

  override dispose(): void {
    for (const p of this.pages) p.dispose()
    super.dispose()
  }
}
