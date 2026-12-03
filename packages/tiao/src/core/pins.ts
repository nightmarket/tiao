import { cancelActiveDrag, draggable, h, startDrag, withDocument } from './dom'
import type { Anchor, Pane, PaneOptions, PaneStyle, PaneTheme } from './pane'
import { ANCHOR_GRID, segmentedRow } from './pane-menu'
import type { PluginView } from './plugin'
import { openRowToolbar, type RowTarget } from './row-toolbar'
import { clamp, jsonStore } from './util'

/** what a card needs from the row it features; right-clicking it offers the row's actions */
export interface Pinnable extends RowTarget {
  readonly label: string
  /** stable identifier used to persist card order across reloads */
  readonly pinKey?: string | undefined
  feature(onDispose: (fn: () => void) => void): PluginView
}

export type PinLayout = 'vertical' | 'horizontal'
export type PinSize = 's' | 'm' | 'l'

/** the pinned values of one namespace */
export interface PinBoard {
  readonly size: number
  has(row: Pinnable): boolean
  pin(row: Pinnable): void
  unpin(row: Pinnable): void
  unpinAll(): void
  /** reset stack position, layout, gap, size, and auto-dim to defaults */
  resetSettings(): void
  /** re-theme every card after the global look changes */
  sync(): void
}

export interface PinBoardOptions {
  document: Document
  root: () => HTMLElement | null
  theme: (card: HTMLElement) => void
  storageKey: string
  createPane?: (options: PaneOptions) => Pane
  getChrome?: () => { theme: PaneTheme; style: PaneStyle; accent: string }
}

interface PersistedPinState {
  anchor?: Anchor | undefined
  x?: number | undefined
  y?: number | undefined
  layout?: PinLayout | 'stack' | 'merged' | 'row' | undefined
  gap?: boolean | undefined
  size?: PinSize | 'default' | 'compact' | undefined
  autoDim?: boolean | undefined
  order?: string[] | undefined
}

interface PinCard {
  row: Pinnable
  key: string
  element: HTMLElement
  dispose(): void
}

const DEFAULT_ANCHOR: Anchor = 'bottom-center'
const EDGE_INSET = 16
const BOTTOM_INSET = 32
const ROOTED_BOTTOM_INSET = 16
const TOP_CENTER_INSET = 48
const SNAP_THRESHOLD = 40
const REORDER_HOLD_MS = 220
const REORDER_SLOP_PX = 4
const SETTLE_MS = 180

function keyOf(row: Pinnable): string {
  return row.pinKey ?? row.label
}

function computeAnchorPos(
  anchor: Anchor,
  boxW: number,
  boxH: number,
  w: number,
  h: number,
  rooted: boolean,
): { x: number; y: number } {
  const left = EDGE_INSET
  const centerX = Math.round((boxW - w) / 2)
  const right = Math.max(EDGE_INSET, boxW - w - EDGE_INSET)
  const top = anchor === 'top-center' ? TOP_CENTER_INSET : EDGE_INSET
  const centerY = Math.round((boxH - h) / 2)
  const bottomInset = rooted ? ROOTED_BOTTOM_INSET : BOTTOM_INSET
  const bottom = Math.max(EDGE_INSET, boxH - h - bottomInset)
  switch (anchor) {
    case 'top-left':
      return { x: left, y: top }
    case 'top-center':
      return { x: centerX, y: top }
    case 'top-right':
      return { x: right, y: top }
    case 'left-center':
      return { x: left, y: centerY }
    case 'center':
      return { x: centerX, y: centerY }
    case 'right-center':
      return { x: right, y: centerY }
    case 'bottom-left':
      return { x: left, y: bottom }
    case 'bottom-center':
      return { x: centerX, y: bottom }
    case 'bottom-right':
      return { x: right, y: bottom }
    default: {
      const _exhaustive: never = anchor
      return _exhaustive
    }
  }
}

function nearestAnchor(
  x: number,
  y: number,
  boxW: number,
  boxH: number,
  w: number,
  h: number,
  rooted: boolean,
): { anchor: Anchor; pos: { x: number; y: number }; dist: number } | null {
  let best: Anchor | null = null
  let bestPos = { x: 0, y: 0 }
  let bestDist = SNAP_THRESHOLD
  for (const anchor of ANCHOR_GRID) {
    const pos = computeAnchorPos(anchor, boxW, boxH, w, h, rooted)
    const dist = Math.hypot(x - pos.x, y - pos.y)
    if (dist <= bestDist) {
      bestDist = dist
      best = anchor
      bestPos = pos
    }
  }
  return best ? { anchor: best, pos: bestPos, dist: bestDist } : null
}

/**
 * Featured values: each pinned row gets a larger card in a stack anchored on
 * the page, or inside `root()` for a rooted namespace. A card is a second view
 * of the row's value and stays up while its pane is hidden or collapsed.
 */
export function createPinBoard(options: PinBoardOptions): PinBoard {
  const { document: doc, root, theme, storageKey, createPane, getChrome } = options
  const store = jsonStore<PersistedPinState>(storageKey)
  const saved = store.get()

  let anchor: Anchor | null =
    saved.x !== undefined && saved.y !== undefined ? null : (saved.anchor ?? DEFAULT_ANCHOR)
  let freePos: { x: number; y: number } | null =
    saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : null
  let layout: PinLayout =
    saved.layout === 'horizontal' || saved.layout === 'row' ? 'horizontal' : 'vertical'
  let gap = saved.gap ?? saved.layout !== 'merged'
  let size: PinSize =
    saved.size === 's' || saved.size === 'compact' ? 's' : saved.size === 'l' ? 'l' : 'm'
  let autoDim = saved.autoDim ?? false
  let order: string[] = Array.isArray(saved.order) ? [...saved.order] : []

  const { stack, grip } = withDocument(doc, () => {
    const grip = h('button', 'tiao-pins-grip')
    grip.type = 'button'
    grip.tabIndex = -1
    grip.setAttribute('aria-label', 'Move featured cards (double-click to reset)')
    grip.title = 'Drag to move · Double-click to reset'
    const stack = h('div', 'tiao-pins', grip)
    return { stack, grip }
  })

  const cards = new Map<Pinnable, PinCard>()
  const cardOrder = (): PinCard[] =>
    [...stack.querySelectorAll(':scope > .tiao-pin')]
      .map((el) => [...cards.values()].find((c) => c.element === el))
      .filter((c): c is PinCard => c !== undefined)

  const syncCardEdges = () => {
    const ordered = cardOrder()
    stack.toggleAttribute('data-tiao-pins-multi', ordered.length >= 2)
    ordered.forEach((c, i) => {
      c.element.classList.toggle('tiao-pin-first', i === 0)
      c.element.classList.toggle('tiao-pin-last', i === ordered.length - 1)
    })
  }

  const applyStackState = () => {
    stack.dataset.tiaoPinsLayout = layout
    stack.dataset.tiaoPinsSize = size
    stack.toggleAttribute('data-tiao-pins-merged', !gap)
    stack.toggleAttribute('data-tiao-pins-autodim', autoDim)
    const gripBottom =
      anchor !== null ? anchor.startsWith('top') : freePos !== null && freePos.y < 44
    stack.toggleAttribute('data-tiao-grip-bottom', gripBottom)
    if (anchor) {
      stack.dataset.tiaoAnchor = anchor
      stack.style.left = ''
      stack.style.top = ''
      stack.style.right = ''
      stack.style.bottom = ''
      stack.style.translate = ''
    } else if (freePos) {
      delete stack.dataset.tiaoAnchor
      stack.style.left = `${Math.round(freePos.x)}px`
      stack.style.top = `${Math.round(freePos.y)}px`
      stack.style.right = 'auto'
      stack.style.bottom = 'auto'
      stack.style.translate = 'none'
    }
  }
  applyStackState()

  const boundsBox = () => {
    const home = root()
    if (home) {
      const r = home.getBoundingClientRect()
      return {
        left: r.left + home.clientLeft,
        top: r.top + home.clientTop,
        width: home.clientWidth,
        height: home.clientHeight,
      }
    }
    return {
      left: 0,
      top: 0,
      width: doc.defaultView?.innerWidth ?? 0,
      height: doc.defaultView?.innerHeight ?? 0,
    }
  }

  // keep a free-positioned stack inside the viewport when the window resizes
  const clampFreePosition = () => {
    if (!freePos || !stack.isConnected) return
    const box = boundsBox()
    if (!box.width || !box.height) return
    const rect = stack.getBoundingClientRect()
    const x = clamp(freePos.x, 8, Math.max(8, box.width - rect.width - 8))
    const y = clamp(freePos.y, 8, Math.max(8, box.height - rect.height - 8))
    if (x !== freePos.x || y !== freePos.y) {
      freePos = { x, y }
      applyStackState()
    }
  }
  doc.defaultView?.addEventListener('resize', clampFreePosition)

  // the stack moves by its grip, or by Alt-drag anywhere on it
  let dragBaseX = 0
  let dragBaseY = 0
  let dragW = 0
  let dragH = 0
  let dragBox = { left: 0, top: 0, width: 0, height: 0 }
  let snappedTarget: { anchor: Anchor; pos: { x: number; y: number } } | null = null
  let snapGuide: HTMLElement | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null

  const clearSettle = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
    stack.classList.remove('tiao-pins-settling')
  }

  const removeSnapGuide = () => {
    snapGuide?.remove()
    snapGuide = null
  }

  const updateSnapGuide = (pos: { x: number; y: number } | null) => {
    if (!pos) {
      removeSnapGuide()
      return
    }
    if (!snapGuide) {
      snapGuide = withDocument(doc, () => h('div', 'tiao-pins-snap-guide'))
      snapGuide.classList.toggle('tiao-pins-rooted', root() !== null)
      ;(root() ?? doc.body).append(snapGuide)
    }
    snapGuide.style.left = `${Math.round(pos.x)}px`
    snapGuide.style.top = `${Math.round(pos.y)}px`
    snapGuide.style.width = `${Math.round(dragW)}px`
    snapGuide.style.height = `${Math.round(dragH)}px`
  }

  const startStackDrag = () => {
    clearSettle()
    const rect = stack.getBoundingClientRect()
    dragBox = boundsBox()
    dragBaseX = rect.left - dragBox.left
    dragBaseY = rect.top - dragBox.top
    dragW = rect.width
    dragH = rect.height
    snappedTarget = null
    stack.classList.add('tiao-pins-dragging')
  }

  const moveStackDrag = (dx: number, dy: number) => {
    const rawX = clamp(dragBaseX + dx, 8, Math.max(8, dragBox.width - dragW - 8))
    const rawY = clamp(dragBaseY + dy, 8, Math.max(8, dragBox.height - dragH - 8))
    const snap = nearestAnchor(
      rawX,
      rawY,
      dragBox.width,
      dragBox.height,
      dragW,
      dragH,
      root() !== null,
    )
    snappedTarget = snap ? { anchor: snap.anchor, pos: snap.pos } : null
    // zero pull at the zone's edge, so entering it never jumps
    let drawX = rawX
    let drawY = rawY
    if (snap) {
      const pull = 1 - snap.dist / SNAP_THRESHOLD
      const weight = pull * pull * 0.35
      drawX = rawX + (snap.pos.x - rawX) * weight
      drawY = rawY + (snap.pos.y - rawY) * weight
    }
    updateSnapGuide(snap ? snap.pos : null)
    anchor = null
    freePos = { x: drawX, y: drawY }
    applyStackState()
  }

  const endStackDrag = () => {
    stack.classList.remove('tiao-pins-dragging')
    removeSnapGuide()
    const target = snappedTarget
    snappedTarget = null
    if (target) {
      // glide in by left/top, which anchor positioning can't transition
      anchor = null
      freePos = { x: target.pos.x, y: target.pos.y }
      stack.classList.add('tiao-pins-settling')
      applyStackState()
      store.patch({ anchor: target.anchor, x: undefined, y: undefined })
      settleTimer = setTimeout(() => {
        settleTimer = null
        stack.classList.remove('tiao-pins-settling')
        anchor = target.anchor
        freePos = null
        applyStackState()
      }, SETTLE_MS)
    } else if (freePos) {
      anchor = null
      store.patch({ x: Math.round(freePos.x), y: Math.round(freePos.y), anchor: undefined })
      applyStackState()
    }
  }

  draggable(grip, {
    onStart: startStackDrag,
    onMove: (s) => {
      if (s.moved) moveStackDrag(s.dx, s.dy)
    },
    onEnd: (s) => {
      if (s.moved) endStackDrag()
      else stack.classList.remove('tiao-pins-dragging')
    },
  })

  draggable(stack, {
    filter: (e) => e.altKey && !grip.contains(e.target as Node | null),
    onStart: startStackDrag,
    onMove: (s) => {
      if (s.moved) moveStackDrag(s.dx, s.dy)
    },
    onEnd: (s) => {
      if (s.moved) endStackDrag()
      else stack.classList.remove('tiao-pins-dragging')
    },
  })

  grip.addEventListener('dblclick', () => {
    clearSettle()
    anchor = DEFAULT_ANCHOR
    freePos = null
    store.patch({ anchor, x: undefined, y: undefined })
    applyStackState()
  })

  // settings popover, opened from the row toolbar's gear
  let settingsPop: {
    shell: HTMLElement
    pane: Pane
    refresh: () => void
    close: () => void
  } | null = null
  let settingsOpen = false

  const closeSettings = () => {
    if (!settingsOpen || !settingsPop) return
    settingsOpen = false
    settingsPop.shell.classList.remove('tiao-open')
    settingsPop.shell.remove()
    doc.removeEventListener('pointerdown', onSettingsOutside, true)
    doc.removeEventListener('keydown', onSettingsKey)
  }

  const onSettingsOutside = (e: PointerEvent) => {
    const t = e.target as Element | null
    if (t?.closest?.('.tiao-popup')) return
    if (settingsPop && !settingsPop.shell.contains(t)) closeSettings()
  }
  const onSettingsKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeSettings()
  }

  const setLayout = (v: PinLayout) => {
    layout = v
    store.patch({ layout: v })
    applyStackState()
  }
  const setGap = (v: boolean) => {
    gap = v
    store.patch({ gap: v })
    applyStackState()
  }
  const setSize = (v: PinSize) => {
    size = v
    store.patch({ size: v })
    applyStackState()
  }
  const setAutoDim = (v: boolean) => {
    autoDim = v
    store.patch({ autoDim: v })
    applyStackState()
  }

  const openSettingsPopover = (anchorEl: HTMLElement) => {
    if (!createPane) return
    if (settingsOpen) {
      closeSettings()
      return
    }
    if (!settingsPop) {
      settingsPop = withDocument(doc, () => {
        const shell = h('div', 'tiao-pane-menu tiao-pins-settings')
        const disposers: (() => void)[] = []
        const miniHost = { onDispose: (fn: () => void) => disposers.push(fn) }
        const pane = createPane({ container: shell, menu: false, storage: false })
        const state = { gap, autoDim }
        const lRow = segmentedRow<PinLayout>(
          miniHost,
          'Layout',
          [
            { label: 'Vertical', value: 'vertical' },
            { label: 'Horizontal', value: 'horizontal' },
          ],
          { get: () => layout, set: setLayout },
        )
        pane.rack.append(lRow.row)
        const gapB = pane.addBinding(state, 'gap', { label: 'Gap' })
        gapB.on('change', (ev) => {
          if (ev.source !== 'refresh') setGap(ev.value)
        })
        const sRow = segmentedRow<PinSize>(
          miniHost,
          'Size',
          [
            { label: 'S', value: 's' },
            { label: 'M', value: 'm' },
            { label: 'L', value: 'l' },
          ],
          { get: () => size, set: setSize },
        )
        pane.rack.append(sRow.row)
        const dimB = pane.addBinding(state, 'autoDim', { label: 'Auto-dim' })
        dimB.on('change', (ev) => {
          if (ev.source !== 'refresh') setAutoDim(ev.value)
        })
        pane.addSeparator()
        pane.addButton({ title: 'Unpin all' }).on('click', () => {
          closeSettings()
          board.unpinAll()
        })
        const refresh = () => {
          state.gap = gap
          state.autoDim = autoDim
          gapB.refresh()
          dimB.refresh()
          lRow.render()
          sRow.render()
          const chrome = getChrome?.()
          if (chrome) {
            pane.theme = chrome.theme
            pane.style = chrome.style
            if (chrome.accent) pane.applyTheme({ accent: chrome.accent })
          }
        }
        return { shell, pane, refresh, close: closeSettings }
      })
    }
    settingsPop.refresh()
    doc.body.append(settingsPop.shell)
    settingsPop.shell.classList.add('tiao-open')
    // place beside the card (or above/below when horizontal space is tight)
    const cardRect = (anchorEl.closest('.tiao-pin') ?? anchorEl).getBoundingClientRect()
    const popW = settingsPop.shell.offsetWidth || 214
    const popH = settingsPop.shell.offsetHeight || 220
    const viewW = doc.defaultView?.innerWidth ?? 1024
    const viewH = doc.defaultView?.innerHeight ?? 768
    let left = cardRect.right + 8
    if (left + popW > viewW - 8) left = cardRect.left - popW - 8
    if (left < 8) {
      left = clamp(cardRect.left + cardRect.width / 2 - popW / 2, 8, Math.max(8, viewW - popW - 8))
    }
    const top = clamp(cardRect.bottom - popH, 8, Math.max(8, viewH - popH - 8))
    settingsPop.shell.style.left = `${Math.round(left)}px`
    settingsPop.shell.style.top = `${Math.round(top)}px`
    settingsOpen = true
    doc.addEventListener('pointerdown', onSettingsOutside, true)
    doc.addEventListener('keydown', onSettingsKey)
  }

  const persistCardOrder = () => {
    order = cardOrder().map((c) => c.key)
    store.patch({ order })
  }

  const insertCardInOrder = (card: PinCard) => {
    const idx = order.indexOf(card.key)
    if (idx !== -1) {
      const existing = cardOrder()
      const before = existing.find((c) => {
        const oi = order.indexOf(c.key)
        return oi !== -1 && oi > idx
      })
      if (before) {
        stack.insertBefore(card.element, before.element)
        return
      }
    }
    stack.append(card.element)
  }

  const board: PinBoard = {
    get size() {
      return cards.size
    },
    has: (row) => cards.has(row),
    pin(row) {
      if (cards.has(row)) return
      const card = withDocument(doc, () =>
        createCard(row, {
          canReorder: () => cards.size >= 2,
          onSettings: createPane ? openSettingsPopover : undefined,
          onReorder: (cardEl, clientX, clientY) => {
            const siblings = [...stack.querySelectorAll(':scope > .tiao-pin')] as HTMLElement[]
            if (siblings.length < 2) return
            const horizontal = layout === 'horizontal'
            for (const sib of siblings) {
              if (sib === cardEl) continue
              const r = sib.getBoundingClientRect()
              const mid = horizontal ? r.left + r.width / 2 : r.top + r.height / 2
              const pos = horizontal ? clientX : clientY
              const cardIdx = siblings.indexOf(cardEl)
              const sibIdx = siblings.indexOf(sib)
              if (cardIdx < sibIdx && pos > mid) {
                sib.after(cardEl)
                syncCardEdges()
                break
              }
              if (cardIdx > sibIdx && pos < mid) {
                sib.before(cardEl)
                syncCardEdges()
                break
              }
            }
          },
          onReorderEnd: persistCardOrder,
        }),
      )
      theme(card.element)
      cards.set(row, card)
      insertCardInOrder(card)
      // a class, not a base animation, so moving the card while reordering never replays it
      card.element.classList.add('tiao-pin-in')
      card.element.addEventListener(
        'animationend',
        () => card.element.classList.remove('tiao-pin-in'),
        { once: true },
      )
      syncCardEdges()
      const home = root()
      stack.classList.toggle('tiao-pins-rooted', home !== null)
      const parent = home ?? doc.body
      if (stack.parentElement !== parent) parent.append(stack)
      clampFreePosition()
    },
    unpin(row) {
      const card = cards.get(row)
      if (!card) return
      cards.delete(row)
      card.dispose()
      syncCardEdges()
      if (cards.size === 0) {
        clearSettle()
        closeSettings()
        stack.remove()
      }
    },
    unpinAll() {
      closeSettings()
      for (const row of [...cards.keys()]) row.pinned = false
    },
    resetSettings() {
      clearSettle()
      closeSettings()
      anchor = DEFAULT_ANCHOR
      freePos = null
      layout = 'vertical'
      gap = true
      size = 'm'
      autoDim = false
      order = []
      store.clear()
      applyStackState()
    },
    sync() {
      for (const card of cards.values()) theme(card.element)
      if (settingsOpen) settingsPop?.refresh()
    },
  }

  return board
}

/** whether a press lands on a card's label side, where a long press reorders */
function isOnLabelSide(card: HTMLElement, view: PluginView, e: PointerEvent): boolean {
  const target = e.target as Element | null
  if (!target) return false
  if (
    target.closest(
      '.tiao-popup, .tiao-select, .tiao-check, .tiao-color-swatch, .tiao-angle-knob, .tiao-point-pad-toggle, input, button, select',
    )
  ) {
    return false
  }
  if (!view.full) {
    if (target.closest('.tiao-label')) return true
    const rect = card.getBoundingClientRect()
    return e.clientX <= rect.left + rect.width * 0.55
  }
  // a full-width card's label sits inside its track
  const labelEl = card.querySelector<HTMLElement>('.tiao-slider-label, .tiao-angle-label')
  if (labelEl) {
    const lr = labelEl.getBoundingClientRect()
    if (lr.width > 0) return e.clientX >= lr.left - 12 && e.clientX <= lr.right + 12
  }
  const rect = card.getBoundingClientRect()
  return e.clientX <= rect.left + rect.width * 0.42
}

/** a one-row pane, so the row's control keeps every pane style and its popups a home */
function createCard(
  row: Pinnable,
  callbacks: {
    canReorder: () => boolean
    onSettings?: ((row: HTMLElement) => void) | undefined
    onReorder: (cardEl: HTMLElement, clientX: number, clientY: number) => void
    onReorderEnd: () => void
  },
): PinCard {
  const disposers: (() => void)[] = []
  const view = row.feature((fn) => disposers.push(fn))
  const content = view.full
    ? h('div', 'tiao-row tiao-row-full', view.element)
    : h(
        'div',
        'tiao-row',
        h('div', 'tiao-label', row.label),
        h('div', 'tiao-control', view.element),
      )

  const element = h('div', 'tiao-pane tiao-pin', content)

  // with 2+ cards, a long press on the label side reorders; a quick drag still
  // scrubs and a quick tap still activates
  const doc = element.ownerDocument
  let holdTimer: ReturnType<typeof setTimeout> | null = null
  let suppressClick = false
  let cleanupHold: (() => void) | null = null

  const onPointerDownCapture = (e: PointerEvent) => {
    if (e.button !== 0 || e.altKey || !callbacks.canReorder()) return
    if (!isOnLabelSide(element, view, e)) return
    // before the slider sees it, so holding still never edits the value
    e.stopPropagation()
    e.preventDefault()
    const downEv = e
    const startX = e.clientX
    const startY = e.clientY
    let settled = false

    const stopPending = () => {
      if (holdTimer !== null) {
        clearTimeout(holdTimer)
        holdTimer = null
      }
      doc.removeEventListener('pointermove', onPendingMove, true)
      doc.removeEventListener('pointerup', onPendingUp, true)
      doc.removeEventListener('pointercancel', onPendingCancel, true)
      cleanupHold = null
    }

    const onPendingMove = (mv: PointerEvent) => {
      if (settled) return
      if (Math.hypot(mv.clientX - startX, mv.clientY - startY) <= REORDER_SLOP_PX) return
      settled = true
      stopPending()
      if (view.beginScrub) {
        suppressClick = true
        view.beginScrub(downEv)
        setTimeout(() => {
          suppressClick = false
        }, 0)
      }
    }

    const onPendingUp = () => {
      if (settled) return
      settled = true
      stopPending()
      // a full-width card's tap belongs to its track
      if (!view.full) view.activate?.()
    }

    const onPendingCancel = () => {
      if (settled) return
      settled = true
      stopPending()
    }

    cleanupHold = stopPending
    doc.addEventListener('pointermove', onPendingMove, true)
    doc.addEventListener('pointerup', onPendingUp, true)
    doc.addEventListener('pointercancel', onPendingCancel, true)

    holdTimer = setTimeout(() => {
      if (settled) return
      settled = true
      stopPending()
      cancelActiveDrag()
      suppressClick = true
      element.classList.add('tiao-pin-reordering')
      startDrag(downEv, {
        onMove: (s) => callbacks.onReorder(element, s.x, s.y),
        onEnd: () => {
          element.classList.remove('tiao-pin-reordering')
          callbacks.onReorderEnd()
          setTimeout(() => {
            suppressClick = false
          }, 0)
        },
      })
    }, REORDER_HOLD_MS)
  }

  const onClickCapture = (e: MouseEvent) => {
    if (!suppressClick) return
    suppressClick = false
    e.stopPropagation()
    e.preventDefault()
  }

  element.addEventListener('pointerdown', onPointerDownCapture, true)
  element.addEventListener('click', onClickCapture, true)

  // keep right-click (and macOS Ctrl-click) from focusing buttons/selects inside the card
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) e.preventDefault()
  }
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault()
    const active = element.ownerDocument.activeElement
    if (
      active instanceof HTMLElement &&
      element.contains(active) &&
      (active.tagName === 'SELECT' || active.tagName === 'BUTTON')
    ) {
      active.blur()
    }
    openRowToolbar(row, content, {
      align: 'top',
      ...(callbacks.onSettings ? { onSettings: callbacks.onSettings } : {}),
    })
  }
  element.addEventListener('mousedown', onMouseDown)
  element.addEventListener('contextmenu', onContextMenu)
  return {
    row,
    key: keyOf(row),
    element,
    dispose() {
      cleanupHold?.()
      for (const fn of disposers) fn()
      element.removeEventListener('pointerdown', onPointerDownCapture, true)
      element.removeEventListener('click', onClickCapture, true)
      element.removeEventListener('mousedown', onMouseDown)
      element.removeEventListener('contextmenu', onContextMenu)
      element.remove()
    },
  }
}
