type Child = Node | string | null | undefined

/**
 * Document that `h`/`icon` create elements in. Pane construction and blade
 * creation run under `withDocument(host.document, …)` so elements land in the
 * right realm for multi-document setups (PaneOptions.document). Event-time
 * creations fall back to the global document and get adopted on append.
 */
let currentDoc: Document | null = null

export function withDocument<T>(doc: Document, fn: () => T): T {
  const prev = currentDoc
  currentDoc = doc
  try {
    return fn()
  } finally {
    currentDoc = prev
  }
}

function creationDoc(): Document {
  return currentDoc ?? document
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = creationDoc().createElement(tag)
  if (className) el.className = className
  for (const c of children) {
    if (c == null) continue
    el.append(c)
  }
  return el
}

export const SVG_NS = 'http://www.w3.org/2000/svg'

export function icon(name: 'chevron' | 'plus' | 'check'): SVGSVGElement {
  if (name === 'chevron') {
    return lucideIcon('chevron', [svgPath('m6 9 6 6 6-6')])
  }
  const doc = creationDoc()
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('class', `tiao-icon tiao-icon-${name}`)
  svg.setAttribute('aria-hidden', 'true')
  const path = doc.createElementNS(SVG_NS, 'path')
  const d = {
    plus: 'M6 2.5 V9.5 M2.5 6 H9.5',
    check: 'M2.75 6.5 L5 8.75 L9.25 3.75',
  }[name]
  path.setAttribute('d', d)
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.5')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

/** 24px lucide-style icon shell; shapes get stroked with currentColor */
function lucideIcon(name: string, shapes: SVGElement[]): SVGSVGElement {
  const svg = creationDoc().createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', `tiao-icon tiao-icon-${name}`)
  svg.setAttribute('aria-hidden', 'true')
  for (const el of shapes) {
    el.setAttribute('fill', 'none')
    el.setAttribute('stroke', 'currentColor')
    el.setAttribute('stroke-width', '2')
    el.setAttribute('stroke-linecap', 'round')
    el.setAttribute('stroke-linejoin', 'round')
    svg.append(el)
  }
  return svg
}

function svgPath(d: string): SVGPathElement {
  const path = creationDoc().createElementNS(SVG_NS, 'path')
  path.setAttribute('d', d)
  return path
}

function svgCircle(cx: number, cy: number, r: number): SVGCircleElement {
  const circle = creationDoc().createElementNS(SVG_NS, 'circle')
  circle.setAttribute('cx', String(cx))
  circle.setAttribute('cy', String(cy))
  circle.setAttribute('r', String(r))
  return circle
}

function svgRect(x: number, y: number, w: number, h: number, rx: number): SVGRectElement {
  const rect = creationDoc().createElementNS(SVG_NS, 'rect')
  rect.setAttribute('x', String(x))
  rect.setAttribute('y', String(y))
  rect.setAttribute('width', String(w))
  rect.setAttribute('height', String(h))
  rect.setAttribute('rx', String(rx))
  return rect
}

/** Lucide "settings" gear (ISC licensed path data, embedded to stay zero-dep). */
export function gearIcon(): SVGSVGElement {
  return lucideIcon('gear', [
    svgPath(
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    ),
    svgCircle(12, 12, 3),
  ])
}

/** Lucide "search" magnifier. */
export function searchIcon(): SVGSVGElement {
  return lucideIcon('search', [svgCircle(11, 11, 8), svgPath('m21 21-4.3-4.3')])
}

/** Lucide "eye". */
export function eyeIcon(): SVGSVGElement {
  return lucideIcon('eye', [
    svgPath(
      'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0',
    ),
    svgCircle(12, 12, 3),
  ])
}

/** Lucide "eye-off". */
export function eyeOffIcon(): SVGSVGElement {
  return lucideIcon('eye-off', [
    svgPath(
      'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49',
    ),
    svgPath('M14.084 14.158a3 3 0 0 1-4.242-4.242'),
    svgPath(
      'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
    ),
    svgPath('m2 2 20 20'),
  ])
}

/** Lucide "ellipsis". */
export function moreIcon(): SVGSVGElement {
  return lucideIcon('more', [svgCircle(5, 12, 1), svgCircle(12, 12, 1), svgCircle(19, 12, 1)])
}

/** Lucide "panel-left". */
export function panelLeftIcon(): SVGSVGElement {
  return lucideIcon('panel-left', [svgRect(3, 3, 18, 18, 2), svgPath('M9 3v18')])
}

/** Lucide "rotate-ccw". */
export function rotateCcwIcon(): SVGSVGElement {
  return lucideIcon('rotate-ccw', [
    svgPath('M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8'),
    svgPath('M3 3v5h5'),
  ])
}

/** Lucide "pin". */
export function pinIcon(): SVGSVGElement {
  return lucideIcon('pin', [
    svgPath('M12 17v5'),
    svgPath(
      'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
    ),
  ])
}

/** Lucide "pin-off". */
export function pinOffIcon(): SVGSVGElement {
  return lucideIcon('pin-off', [
    svgPath('M12 17v5'),
    svgPath('M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89'),
    svgPath('m2 2 20 20'),
    svgPath('M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11'),
  ])
}

/** the logo's three nodes, mid-wander; the playground favicon draws the same shape */
const LOGO_NODES = [
  [35.5, 20.7],
  [62.3, 56.1],
  [17.7, 59.3],
] as const
const LOGO_NODE_RADIUS = 7.5

/**
 * tiao's logo: three ringed nodes joined ring to ring, in currentColor (see
 * .tiao-logo). Cropped to the mark itself.
 */
export function logoMark(): SVGSVGElement {
  const svg = logoSvg('6 6 68 68')
  appendLogoMark(svg)
  return svg
}

/**
 * The logo as a sticker: the mark over a die-cut backing that traces it a few
 * units out, leaving the triangle between the edges open. The backing is the
 * theme's surface.
 */
export function logoIcon(): SVGSVGElement {
  const doc = creationDoc()
  const svg = logoSvg('0 0 80 80')
  const [a, b, c] = LOGO_NODES
  const sticker = doc.createElementNS(SVG_NS, 'g')
  sticker.setAttribute('class', 'tiao-logo-sticker')
  const outline = svgPath(`M${a} ${b} ${c}Z`)
  outline.setAttribute('class', 'tiao-logo-sticker-edges')
  sticker.append(outline)
  for (const [x, y] of LOGO_NODES) {
    const disc = svgCircle(x, y, LOGO_NODE_RADIUS)
    disc.setAttribute('class', 'tiao-logo-sticker-node')
    sticker.append(disc)
  }
  svg.append(sticker)
  appendLogoMark(svg)
  return svg
}

function logoSvg(viewBox: string): SVGSVGElement {
  const svg = creationDoc().createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('class', 'tiao-logo')
  svg.setAttribute('aria-hidden', 'true')
  return svg
}

function appendLogoMark(svg: SVGSVGElement): void {
  const edges = svgPath('M40 26.7 57.8 50.1M54.8 56.6 25.2 58.8M20.8 52.5 32.4 27.5')
  edges.setAttribute('class', 'tiao-logo-edges')
  svg.append(edges)
  for (const [x, y] of LOGO_NODES) {
    const node = svgCircle(x, y, LOGO_NODE_RADIUS)
    node.setAttribute('class', 'tiao-logo-node')
    svg.append(node)
  }
}

/*
 * copy and import keep their straight edges on odd grid lines: at the 12px
 * notch size each unit is half a pixel, so a 1px stroke centered on an even
 * line straddles two pixels and reads blurry on 1x displays.
 */

/** Lucide "copy", nudged onto odd grid lines. */
export function copyIcon(): SVGSVGElement {
  return lucideIcon('copy', [
    svgRect(9, 9, 12, 12, 2),
    svgPath('M5 17c-1.1 0-2-.9-2-2V5c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'),
  ])
}

/** Lucide "import", nudged onto odd grid lines. */
export function importIcon(): SVGSVGElement {
  return lucideIcon('import', [
    svgPath('M12 3v12'),
    svgPath('m8 11 4 4 4-4'),
    svgPath('M8 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3'),
  ])
}

/** Lucide "focus": corner brackets around a dot (its edges sit on odd lines). */
export function focusIcon(): SVGSVGElement {
  return lucideIcon('focus', [
    svgCircle(12, 12, 3),
    svgPath('M3 7V5a2 2 0 0 1 2-2h2'),
    svgPath('M17 3h2a2 2 0 0 1 2 2v2'),
    svgPath('M21 17v2a2 2 0 0 1-2 2h-2'),
    svgPath('M7 21H5a2 2 0 0 1-2-2v-2'),
  ])
}

/** Lucide "undo-2". */
export function undoIcon(): SVGSVGElement {
  return lucideIcon('undo', [
    svgPath('M9 14 4 9l5-5'),
    svgPath('M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'),
  ])
}

/** Lucide "redo-2". */
export function redoIcon(): SVGSVGElement {
  return lucideIcon('redo', [
    svgPath('m15 14 5-5-5-5'),
    svgPath('M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13'),
  ])
}

/** Lucide "check". */
export function checkIcon(): SVGSVGElement {
  return lucideIcon('check', [svgPath('M20 6 9 17l-5-5')])
}

/** Lucide "sun" — light theme. */
export function sunIcon(): SVGSVGElement {
  return lucideIcon('sun', [
    svgCircle(12, 12, 4),
    svgPath('M12 2v2'),
    svgPath('M12 20v2'),
    svgPath('m4.93 4.93 1.41 1.41'),
    svgPath('m17.66 17.66 1.41 1.41'),
    svgPath('M2 12h2'),
    svgPath('M20 12h2'),
    svgPath('m6.34 17.66-1.41 1.41'),
    svgPath('m19.07 4.93-1.41 1.41'),
  ])
}

/** Lucide "moon" — dark theme. */
export function moonIcon(): SVGSVGElement {
  return lucideIcon('moon', [svgPath('M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z')])
}

/** Lucide "monitor" — follow the system theme. */
export function monitorIcon(): SVGSVGElement {
  return lucideIcon('monitor', [svgRect(2, 3, 20, 14, 2), svgPath('M8 21h8'), svgPath('M12 17v4')])
}

/**
 * Copy theme tokens as `from` resolves them onto `el`, for chrome rendered on
 * <body> (outside every pane) that still has to wear the pane's theme.
 */
export function adoptTokens(el: HTMLElement, from: Element, tokens: readonly string[]): void {
  const cs = from.ownerDocument.defaultView?.getComputedStyle(from)
  for (const prop of tokens) {
    const v = cs?.getPropertyValue(prop)
    if (v) el.style.setProperty(prop, v)
    else el.style.removeProperty(prop)
  }
}

/** Mark the picked button of a `.tiao-tab-nav` strip and slide its pill there; -1 picks none. */
export function selectTab(nav: HTMLElement, buttons: readonly HTMLElement[], index: number): void {
  nav.style.setProperty('--tiao-tab-count', String(buttons.length))
  nav.style.setProperty('--tiao-tab-index', String(index))
  nav.classList.toggle('tiao-tab-none', index < 0)
  buttons.forEach((btn, i) => {
    btn.classList.toggle('tiao-selected', i === index)
    btn.setAttribute('aria-selected', String(i === index))
  })
}

/** Collapse a text selection without moving focus. */
export function collapseSelection(input: HTMLInputElement): void {
  const end = input.selectionEnd ?? input.value.length
  try {
    input.setSelectionRange(end, end)
  } catch {
    /* some input types reject selection */
  }
}

export interface DragState {
  dx: number
  dy: number
  x: number
  y: number
  moved: boolean
}

export interface DragHandlers {
  /** return false to ignore this pointerdown (e.g. on nested interactive elements) */
  filter?(ev: PointerEvent): boolean
  onStart?(ev: PointerEvent): void
  onMove?(state: DragState, ev: PointerEvent): void
  onEnd?(state: DragState, ev: PointerEvent): void
}

const MOVE_THRESHOLD = 3
const LONG_PRESS_MS = 180

/**
 * At most one drag is active across the whole page. Starting a new drag (e.g.
 * clicking another slider) finishes the previous one so overlays / scrub state
 * can't stick when pointerup never reaches the old listeners.
 */
let finishActiveDrag: (() => void) | null = null
/** Monotonic id so stale document listeners from a replaced drag are no-ops. */
let dragGeneration = 0
/**
 * Event currently starting a drag. The document guard must not finish this
 * drag — capture-phase listeners can run in surprising orders across browsers
 * when both pointer and mouse compatibility events fire.
 */
let startingDragEvent: Event | null = null
const guardedDocs = new WeakSet<Document>()

/** End any in-flight drag. Safe to call when none is active. */
export function cancelActiveDrag(): void {
  finishActiveDrag?.()
}

/**
 * Mark the enclosing binding row as the sole active interaction target so its
 * hover pill stays on and other rows don't pick up :hover while dragging /
 * while an overlay is open.
 */
export function setRowActive(from: Element | null | undefined, on: boolean): void {
  const row = from instanceof Element ? from.closest('.tiao-row') : null
  if (!row) return
  row.classList.toggle('tiao-row-active', on)
  const pane = row.closest('.tiao-pane')
  if (pane)
    pane.classList.toggle('tiao-pane-active', on || pane.querySelector('.tiao-row-active') !== null)
}

const cursorLayers = new WeakMap<Document, HTMLElement>()

/**
 * Hold the ew-resize cursor page-wide while scrubbing/sliding. A transparent
 * layer over the page rather than a root class matching every element, so a
 * drag starting or ending doesn't restyle the whole page. It also wins over
 * elements that set their own cursor — e.g. the row label (`pointer`) that a
 * long-press scrub starts from. Drags listen on the document, so they keep
 * receiving the pointer through it.
 */
export function setEwCursor(from: Element, on: boolean): void {
  const doc = from.ownerDocument
  let layer = cursorLayers.get(doc)
  if (!on) {
    layer?.remove()
    return
  }
  if (!layer) {
    const created = doc.createElement('div')
    created.className = 'tiao-cursor-layer'
    // failsafe: a drag that threw before its own cleanup must not leave the page covered
    const drop = () => created.remove()
    created.addEventListener('pointerup', drop)
    created.addEventListener('pointerdown', drop)
    cursorLayers.set(doc, created)
    layer = created
  }
  if (!layer.isConnected) doc.body.append(layer)
}

function ensureDragGuard(doc: Document): void {
  if (guardedDocs.has(doc)) return
  guardedDocs.add(doc)
  // any new press ends a stuck drag before element handlers start a new one
  doc.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return
      // same event that is (about to be / currently) starting a drag
      if (startingDragEvent === e) return
      finishActiveDrag?.()
    },
    true,
  )
}

/** Begin a drag from an existing pointerdown (or long-press) event. */
export function startDrag(ev: PointerEvent, handlers: DragHandlers): void {
  if (ev.button !== 0 && ev.type === 'pointerdown') return
  // mark before finishing the prior drag so nested/re-entrant pointerdowns
  // from onEnd side effects don't clear the drag we're about to arm
  startingDragEvent = ev
  // end any prior drag (also covers long-press, which has no fresh pointerdown)
  finishActiveDrag?.()
  const startX = ev.clientX
  const startY = ev.clientY
  const doc = (ev.target instanceof Node ? ev.target.ownerDocument : null) ?? document
  const win = doc.defaultView
  ensureDragGuard(doc)
  const generation = ++dragGeneration
  let moved = false
  let lastEvent = ev
  let ended = false
  // only treat buttons===0 as a missed pointerup after we've seen a pressed
  // move — spurious buttons:0 moves right after pointerdown were ending the
  // drag immediately (jump works, then the slider feels stuck)
  let seenPressedMove = false
  handlers.onStart?.(ev)

  const state = (e: PointerEvent): DragState => {
    const dx = e.clientX - startX
    const dy = e.clientY - startY
    if (!moved && Math.hypot(dx, dy) > MOVE_THRESHOLD) moved = true
    return { dx, dy, x: e.clientX, y: e.clientY, moved }
  }

  let moveRaf = 0
  let pendingMove: PointerEvent | null = null
  const flushMove = () => {
    moveRaf = 0
    const next = pendingMove
    pendingMove = null
    if (next && isActive()) handlers.onMove?.(state(next), next)
  }

  // generation gate only — don't require pointerId match. Some browsers/devices
  // retarget or renumber ids between down/move when switching controls quickly,
  // which left sliders looking "stuck" after the initial click jump.
  const isActive = () => generation === dragGeneration && !ended
  const cleanup = () => {
    if (moveRaf) {
      win?.cancelAnimationFrame(moveRaf)
      moveRaf = 0
    }
    pendingMove = null
    doc.removeEventListener('pointermove', onMove, true)
    doc.removeEventListener('pointerup', onUp, true)
    doc.removeEventListener('pointercancel', onUp, true)
    win?.removeEventListener('blur', onWindowBlur)
  }
  const finish = (e: PointerEvent) => {
    if (ended) return
    ended = true
    if (finishActiveDrag === endActive) finishActiveDrag = null
    if (startingDragEvent === ev) startingDragEvent = null
    cleanup()
    handlers.onEnd?.(state(e), e)
  }
  const endActive = () => finish(lastEvent)
  const onMove = (e: PointerEvent) => {
    if (!isActive()) return
    if (e.buttons !== 0) seenPressedMove = true
    else if (seenPressedMove) {
      finish(e)
      return
    }
    lastEvent = e
    if (!handlers.onMove) return
    // coalesce high-rate pointer streams (120Hz trackpads / high-Hz mice) to
    // once per animation frame so drags never over-run the page's render loop
    if (e.isTrusted && win?.requestAnimationFrame) {
      pendingMove = e
      if (!moveRaf) moveRaf = win.requestAnimationFrame(flushMove)
      return
    }
    handlers.onMove(state(e), e)
  }
  const onUp = (e: PointerEvent) => {
    if (!isActive()) return
    finish(e)
  }
  // no capture: element blur events don't bubble to window, but they do pass
  // through it in the capture phase — a focus change inside the page (e.g.
  // pressing a slider track while another is focused) must not end the drag
  const onWindowBlur = () => {
    if (!isActive()) return
    finish(lastEvent)
  }

  finishActiveDrag = endActive
  doc.addEventListener('pointermove', onMove, { capture: true, passive: true })
  doc.addEventListener('pointerup', onUp, true)
  doc.addEventListener('pointercancel', onUp, true)
  win?.addEventListener('blur', onWindowBlur)
  // clear the same-event guard after this turn so later presses can end us
  queueMicrotask(() => {
    if (startingDragEvent === ev) startingDragEvent = null
  })
}

/**
 * Pointer drag helper. Uses document-level move/up listeners (no pointer
 * capture): capture retargets later pointerdowns back to the first element,
 * which is what made slider tracks feel "stuck" when clicking between them.
 */
export function draggable(el: HTMLElement, handlers: DragHandlers): () => void {
  let ownedGeneration = 0
  const onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return
    if (handlers.filter && !handlers.filter(ev)) return
    const wrapped: DragHandlers = {
      onStart: (e) => {
        ownedGeneration = dragGeneration
        handlers.onStart?.(e)
      },
      onEnd: (s, e) => {
        ownedGeneration = 0
        handlers.onEnd?.(s, e)
      },
    }
    if (handlers.onMove) wrapped.onMove = handlers.onMove
    startDrag(ev, wrapped)
  }
  el.addEventListener('pointerdown', onPointerDown)
  return () => {
    // only finish if this element still owns the active drag
    if (ownedGeneration !== 0 && ownedGeneration === dragGeneration) {
      finishActiveDrag?.()
    }
    el.removeEventListener('pointerdown', onPointerDown)
  }
}

export interface LongPressHandlers {
  delay?: number
  filter?(ev: PointerEvent): boolean
  onLongPress(ev: PointerEvent): void
  /** short press without meeting the long-press delay */
  onTap?(ev: PointerEvent): void
}

/** Hold without moving to fire `onLongPress`; a quick release fires `onTap`. */
export function longPress(el: HTMLElement, handlers: LongPressHandlers): () => void {
  const delay = handlers.delay ?? LONG_PRESS_MS
  const doc = el.ownerDocument
  let timer: ReturnType<typeof setTimeout> | null = null
  let startX = 0
  let startY = 0
  let pointerId = 0
  let pressed = false
  let fired = false
  let watching = false

  const stopWatch = () => {
    if (!watching) return
    watching = false
    doc.removeEventListener('pointermove', onMove, true)
    doc.removeEventListener('pointerup', onUp, true)
    doc.removeEventListener('pointercancel', onUp, true)
  }

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pressed = false
  }

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_THRESHOLD) {
      stopWatch()
      clear()
    }
  }
  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return
    const wasPressed = pressed
    const wasFired = fired
    stopWatch()
    clear()
    if (wasPressed && !wasFired) handlers.onTap?.(e)
  }

  const onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return
    if (handlers.filter && !handlers.filter(ev)) return
    stopWatch()
    pressed = true
    fired = false
    startX = ev.clientX
    startY = ev.clientY
    pointerId = ev.pointerId
    timer = setTimeout(() => {
      timer = null
      if (!pressed) return
      fired = true
      handlers.onLongPress(ev)
    }, delay)
    watching = true
    doc.addEventListener('pointermove', onMove, { capture: true, passive: true })
    doc.addEventListener('pointerup', onUp, true)
    doc.addEventListener('pointercancel', onUp, true)
  }

  el.addEventListener('pointerdown', onPointerDown)
  return () => {
    stopWatch()
    clear()
    el.removeEventListener('pointerdown', onPointerDown)
  }
}
