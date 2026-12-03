import { spring } from 'motion'
import { animate } from 'motion/mini'
import { h, setEwCursor, setRowActive, startDrag } from '../dom'
import { SPRINGS } from '../styles'
import { arrowKeyStep, clamp, mapRange } from '../util'

interface TrackState {
  startPct: number
  endPct: number
  width: number
  inset: number
  size: number
  fill: HTMLElement | null
  handles: HTMLElement | null
  measured: boolean
  lastStartX: number
  lastEndX: number
}

const trackStates = new WeakMap<HTMLElement, TrackState>()

/** Track + fill + handle overlay. Fill range is `--tiao-fill-start/end` on the track. */
export function createSliderTrack(): HTMLElement {
  const fill = h('div', 'tiao-slider-fill')
  const handles = h('div', 'tiao-slider-handles')
  const track = h('div', 'tiao-slider', fill, handles)
  trackStates.set(track, {
    startPct: NaN,
    endPct: NaN,
    width: 0,
    inset: 5,
    size: 2,
    fill,
    handles,
    measured: false,
    lastStartX: NaN,
    lastEndX: NaN,
  })
  return track
}

function syncHandles(state: TrackState): void {
  const { handles, width: w, inset, size, startPct, endPct } = state
  if (!handles || w <= 0 || Number.isNaN(endPct)) return
  const maxBar = Math.max(inset, w - inset - size)
  const endX = clamp((endPct / 100) * w - inset - size, inset, maxBar)
  const startX = clamp((startPct / 100) * w + inset, inset, maxBar)
  if (!state.measured) {
    state.measured = true
    handles.classList.add('tiao-measured')
  }
  if (endX !== state.lastEndX) {
    state.lastEndX = endX
    handles.style.setProperty('--tiao-handle-end-x', `${endX}px`)
  }
  if (startX !== state.lastStartX) {
    state.lastStartX = startX
    handles.style.setProperty('--tiao-handle-start-x', `${startX}px`)
  }
}

/** Percent span of the filled band; fill clips and handlebars transform against these. */
export function setSliderFillRange(track: HTMLElement, startPct: number, endPct: number): void {
  let state = trackStates.get(track)
  if (!state) {
    state = {
      startPct: NaN,
      endPct: NaN,
      width: 0,
      inset: 5,
      size: 2,
      fill: track.querySelector('.tiao-slider-fill'),
      handles: track.querySelector('.tiao-slider-handles'),
      measured: false,
      lastStartX: NaN,
      lastEndX: NaN,
    }
    trackStates.set(track, state)
  }
  if (state.startPct === startPct && state.endPct === endPct) return
  state.startPct = startPct
  state.endPct = endPct
  const start = `${startPct}%`
  const end = `${endPct}%`
  track.style.setProperty('--tiao-fill-start', start)
  track.style.setProperty('--tiao-fill-end', end)
  if (state.fill) {
    state.fill.style.clipPath = `inset(0 ${100 - endPct}% 0 ${start} round var(--tiao-fill-radius, var(--tiao-radius-sm)))`
  }
  if (state.width > 0) {
    syncHandles(state)
  } else if (state.handles) {
    state.handles.style.setProperty('--tiao-fallback-start', start)
    state.handles.style.setProperty('--tiao-fallback-end', end)
  }
}

/** space kept between a handlebar and the readout digits beside it */
const READOUT_GAP = 4
/** extra clearance before a dodged readout hops home, so it can't flicker at the boundary */
const READOUT_HYSTERESIS = 4

/** a registered length (styles.css), so WAAPI interpolates it */
const HOP_OFFSET = '--tiao-readout-offset'
const DODGE_SPRING = { type: spring, visualDuration: SPRINGS.dodge[0], bounce: SPRINGS.dodge[1] }

/** track geometry in px, as .tiao-slider and the readout field lay it out */
export interface ReadoutGeometry {
  trackWidth: number
  /** --tiao-handle-inset / --tiao-handle-size */
  handleInset: number
  handleSize: number
  /** the field's padding on the edge its digits align to */
  padding: number
}

/**
 * Where a readout sits relative to its handlebar. `end` readouts rest
 * right-aligned at the track's right end (the single slider, an interval's
 * max); `start` ones rest at the left (an interval's min, a pinned slider's
 * label). `handle` is the fill edge whose bar it keeps clear of, the one on
 * its own side unless given. When the handle comes within READOUT_GAP of the
 * text, the readout dodges to the handle's far side and rides there; it goes
 * home once the handle is clear again. Returns the horizontal shift from the
 * rest position, in whole px.
 */
export function readoutOffset(
  geo: ReadoutGeometry,
  handlePct: number,
  textWidth: number,
  side: 'start' | 'end',
  wasDodged: boolean,
  handle: 'start' | 'end' = side,
): { dodged: boolean; shift: number } {
  const { trackWidth: w, handleInset: inset, handleSize: size, padding: pad } = geo
  const x = (handlePct / 100) * w
  // the bar's left edge, clamped exactly like .tiao-slider-handles does
  const bar =
    handle === 'end'
      ? clamp(x - inset - size, inset, w - inset - size)
      : clamp(x + inset, inset, w - inset - size)
  const clearance = side === 'end' ? w - pad - textWidth - (bar + size) : bar - (pad + textWidth)
  const dodged = clearance < READOUT_GAP + (wasDodged ? READOUT_HYSTERESIS : 0)
  if (!dodged) return { dodged, shift: 0 }
  // the far side, if the digits fit there; a track too short to hold them stays put
  if (side === 'end') {
    const shift = bar - READOUT_GAP - (w - pad)
    return w - pad + shift - textWidth >= 0 ? { dodged, shift: Math.round(shift) } : NO_DODGE
  }
  const shift = bar + size + READOUT_GAP - pad
  return pad + shift + textWidth <= w ? { dodged, shift: Math.round(shift) } : NO_DODGE
}

const NO_DODGE = { dodged: false, shift: 0 }

/**
 * One digit's width per readout type, keyed by the resolved font. Every
 * slider in a pane shares a type, so the layout-forcing probe runs once per
 * font rather than once per slider.
 */
const digitWidths = new Map<string, number>()

function digitWidth(doc: Document, cs: CSSStyleDeclaration, host: Element): number {
  const key = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily} ${cs.fontVariationSettings} ${cs.letterSpacing}`
  const cached = digitWidths.get(key)
  if (cached !== undefined) return cached
  // a DOM probe rather than canvas, which can't apply the variation axes a
  // face like ABC Areal Mono relies on; mount inside the pane so it never
  // mutates document.body
  const probe = doc.createElement('span')
  probe.textContent = '0000000000'
  const ps = probe.style
  ps.position = 'absolute'
  ps.visibility = 'hidden'
  ps.whiteSpace = 'pre'
  ps.pointerEvents = 'none'
  ps.fontStyle = cs.fontStyle
  ps.fontWeight = cs.fontWeight
  ps.fontSize = cs.fontSize
  ps.fontFamily = cs.fontFamily
  ps.fontVariationSettings = cs.fontVariationSettings
  ps.fontVariantNumeric = cs.fontVariantNumeric
  ps.letterSpacing = cs.letterSpacing
  ;(host.closest('.tiao-pane') ?? doc.body).append(probe)
  const width = probe.getBoundingClientRect().width / 10
  probe.remove()
  if (width > 0) digitWidths.set(key, width)
  return width
}

/**
 * Shared style metrics per pane (handle inset/size, readout padding, digit width).
 * Every slider in a pane shares these, so opening a folder with 15 sliders calls
 * getComputedStyle once instead of 30 times, and hovering never forces a read.
 */
interface PaneSliderStyle {
  version: number
  handleInset: number
  handleSize: number
  inputPadEnd?: number
  inputPadStart?: number
  digitAdvance?: number
}

let sliderStyleVersion = 0
const paneSliderStyles = new WeakMap<Element, PaneSliderStyle>()

/** Drop cached slider style metrics after font, size, mode, or theme changes. */
export function invalidateSliderStyles(): void {
  sliderStyleVersion++
}

function getPaneStyle(track: HTMLElement): PaneSliderStyle | null {
  const win = track.ownerDocument.defaultView
  if (!win) return null
  const scope = track.closest('.tiao-pane') ?? track
  let cached = paneSliderStyles.get(scope)
  if (!cached || cached.version !== sliderStyleVersion) {
    const trackCs = win.getComputedStyle(track)
    cached = {
      version: sliderStyleVersion,
      handleInset: Number.parseFloat(trackCs.getPropertyValue('--tiao-handle-inset')) || 0,
      handleSize: Number.parseFloat(trackCs.getPropertyValue('--tiao-handle-size')) || 0,
    }
    paneSliderStyles.set(scope, cached)
  }
  return cached
}

interface TrackWidthListener {
  prepare(width: number): void
  commit(): void
}

/**
 * One observer for every slider track. Runs in two passes (all style/layout
 * reads before any inline writes) so opening a folder full of sliders never
 * interleaves reads and writes into N forced style recalcs.
 */
const trackWidthListeners = new WeakMap<Element, Set<TrackWidthListener>>()
let trackObserver: ResizeObserver | null = null

function observeTrackWidth(track: HTMLElement, listener: TrackWidthListener): () => void {
  if (!trackObserver && typeof ResizeObserver !== 'undefined') {
    trackObserver = new ResizeObserver((entries) => {
      const pending: TrackWidthListener[] = []
      const tracks: TrackState[] = []
      // pass 1: reads only
      for (const e of entries) {
        const width = e.contentRect.width
        const state = trackStates.get(e.target as HTMLElement)
        if (state) {
          state.width = width
          if (width > 0) {
            const ps = getPaneStyle(e.target as HTMLElement)
            if (ps) {
              state.inset = ps.handleInset
              state.size = ps.handleSize
            }
            tracks.push(state)
          }
        }
        const set = trackWidthListeners.get(e.target)
        if (!set) continue
        for (const fn of set) {
          fn.prepare(width)
          pending.push(fn)
        }
      }
      // pass 2: writes only
      for (const state of tracks) syncHandles(state)
      for (const fn of pending) fn.commit()
    })
  }
  const observer = trackObserver
  if (!observer) return () => {}
  let listeners = trackWidthListeners.get(track)
  if (!listeners) {
    listeners = new Set()
    trackWidthListeners.set(track, listeners)
    observer.observe(track)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    observer.unobserve(track)
    trackWidthListeners.delete(track)
  }
}

/**
 * Keep a fill slider's readout clear of its handlebar (see readoutOffset). The
 * track width comes from a shared ResizeObserver and the rest of the geometry
 * from a per-pane style cache, so each value change costs a multiply and a
 * custom property write (`--tiao-readout-shift`, which styles.css turns into a
 * translate). Returns the per-render update, fed the handle's fill percentage.
 */
export function dodgeReadout(opts: {
  /** control root */
  el: HTMLElement
  track: HTMLElement
  /** the absolutely placed element that moves */
  readout: HTMLElement
  /** the text in it: a field, measured by its digits as they change, or a fixed label, measured once */
  text: HTMLElement
  side: 'start' | 'end'
  handle?: 'start' | 'end'
  onDispose(fn: () => void): void
}): (handlePct: number) => void {
  const { track, readout, text, side, handle } = opts
  const isInput = text instanceof HTMLInputElement
  let trackWidth = 0
  let geo: ReadoutGeometry | null = null
  let geoVersion = -1
  /** a field's digit width (readouts are monospace, so its text is length × this), or a label's whole width */
  let advance = 0
  let dodged = false
  let shift = 0
  let lastPct = -1
  /** the first placement lands without a hop, so nothing slides in on load */
  let placed = false

  const readStyle = (): ReadoutGeometry | null => {
    const win = track.ownerDocument.defaultView
    if (!win) return null
    const ps = getPaneStyle(track)
    if (!ps) return null
    let padding: number
    if (isInput) {
      const cachedPad = side === 'end' ? ps.inputPadEnd : ps.inputPadStart
      if (cachedPad !== undefined && ps.digitAdvance !== undefined) {
        padding = cachedPad
        advance = ps.digitAdvance
      } else {
        const textCs = win.getComputedStyle(text)
        padding = Number.parseFloat(side === 'end' ? textCs.paddingRight : textCs.paddingLeft) || 0
        advance = digitWidth(track.ownerDocument, textCs, track)
        if (side === 'end') ps.inputPadEnd = padding
        else ps.inputPadStart = padding
        ps.digitAdvance = advance
      }
    } else {
      const textCs = win.getComputedStyle(text)
      padding = Number.parseFloat(side === 'end' ? textCs.paddingRight : textCs.paddingLeft) || 0
      advance = text.getBoundingClientRect().width - padding
    }
    geoVersion = sliderStyleVersion
    return {
      trackWidth,
      handleInset: ps.handleInset,
      handleSize: ps.handleSize,
      padding,
    }
  }

  /**
   * A hop slides instead of teleporting: an offset from the old spot springs to
   * zero on top of the shift, so the readout still rides the handle exactly.
   * A hop mid-flight starts from wherever the last one had got to.
   */
  let hop: ReturnType<typeof animate> | null = null
  const hopBy = (delta: number) => {
    if (!delta || !readout.animate) return
    hop?.stop()
    const from = delta + (Number.parseFloat(readout.style.getPropertyValue(HOP_OFFSET)) || 0)
    hop = animate(readout, { [HOP_OFFSET]: [`${from}px`, '0px'] }, DODGE_SPRING)
  }
  opts.onDispose(() => hop?.stop())

  let pendingShift: number | null = null
  let pendingHop = 0

  const compute = (pct: number): void => {
    lastPct = pct
    if (!trackWidth) return
    if (!geo || geoVersion !== sliderStyleVersion) geo = readStyle()
    if (!geo || !advance) return
    geo.trackWidth = trackWidth
    const width = isInput ? text.value.length * advance : advance
    const next = readoutOffset(geo, pct, width, side, dodged, handle)
    if (next.dodged !== dodged) {
      dodged = next.dodged
      if (placed) pendingHop = shift - next.shift
    }
    placed = true
    if (next.shift !== shift) {
      shift = next.shift
      pendingShift = shift
    }
  }

  const commit = (): void => {
    if (pendingHop) {
      const delta = pendingHop
      pendingHop = 0
      hopBy(delta)
    }
    if (pendingShift !== null) {
      const next = pendingShift
      pendingShift = null
      readout.style.setProperty('--tiao-readout-shift', next ? `${next}px` : '')
    }
  }

  const update = (pct: number) => {
    compute(pct)
    commit()
  }

  opts.onDispose(
    observeTrackWidth(track, {
      prepare(width) {
        trackWidth = width
        if (lastPct >= 0) compute(lastPct)
      },
      commit,
    }),
  )
  return update
}

/**
 * Toggle `.tiao-slider-label-overlap` on `el` whenever the handlebar overlaps
 * a steady left-aligned label (featured cards and full-width mode sliders).
 * Reuses the shared track ResizeObserver and per-pane style cache.
 */
export function trackLabelOverlap(opts: {
  el: HTMLElement
  track: HTMLElement
  label: HTMLElement
  onDispose(fn: () => void): void
}): (handlePct: number) => void {
  const { el, track, label } = opts
  let trackWidth = 0
  let labelStart = 0
  let labelEnd = 0
  let inset = 0
  let size = 0
  let styleVersion = -1
  let lastPct = -1
  let overlapping = false
  let pending: boolean | null = null

  const measure = (): boolean => {
    const win = track.ownerDocument.defaultView
    if (!win) return false
    const ps = getPaneStyle(track)
    if (!ps) return false
    const cs = win.getComputedStyle(label)
    labelStart = Number.parseFloat(cs.paddingLeft) || 0
    labelEnd = label.getBoundingClientRect().width
    inset = ps.handleInset
    size = ps.handleSize
    styleVersion = sliderStyleVersion
    return labelEnd > labelStart
  }

  const compute = (pct: number): void => {
    lastPct = pct
    if (!trackWidth) return
    if (styleVersion !== sliderStyleVersion && !measure()) return
    const maxBar = Math.max(inset, trackWidth - inset - size)
    const bar = clamp((pct / 100) * trackWidth - inset - size, inset, maxBar)
    const next = bar + size > labelStart - 1 && bar < labelEnd + 2
    if (next !== overlapping) {
      overlapping = next
      pending = next
    }
  }

  const commit = (): void => {
    if (pending === null) return
    const next = pending
    pending = null
    el.classList.toggle('tiao-slider-label-overlap', next)
  }

  opts.onDispose(
    observeTrackWidth(track, {
      prepare(width) {
        trackWidth = width
        styleVersion = -1
        if (lastPct >= 0) compute(lastPct)
      },
      commit,
    }),
  )

  return (pct: number) => {
    compute(pct)
    commit()
  }
}

export interface SliderTrackHandlers {
  /** apply a pointer position mapped (unclamped) into [min, max] */
  apply(raw: number, last: boolean): void
  /** called once per drag with the initial mapped value, before the first apply */
  onDragStart?(raw: number): void
  /** arrow-key nudge (Shift ×10, Alt ÷10) with the resolved base step; makes the track focusable */
  onKeyDelta?(delta: number, base: number): void
}

/**
 * Shared fill-slider track behavior (number, interval): pointer drags map into
 * the [min, max] range with the rect read once per drag (no layout read per
 * pointermove), the row lights up while dragging, and arrow keys nudge.
 */
export function bindSliderTrack(opts: {
  /** control root that receives the dragging class + active-row state */
  el: HTMLElement
  track: HTMLElement
  min: number
  max: number
  step: number | undefined
  handlers: SliderTrackHandlers
  onDispose(fn: () => void): void
}): {
  /** row long-press: drag from the current value, since the pointer is on the label */
  beginRelativeDrag(e: PointerEvent, apply: (delta: number, last: boolean) => void): void
} {
  const { el, track, min, max, handlers } = opts
  let rect: DOMRect | null = null
  const fromPointer = (clientX: number) => {
    rect ??= track.getBoundingClientRect()
    return mapRange(clientX, rect.left, rect.right, min, max)
  }
  const setTrackActive = (on: boolean) => {
    el.classList.toggle('tiao-slider-dragging', on)
    setRowActive(el, on)
    setEwCursor(track, on)
  }
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    rect = track.getBoundingClientRect()
    setTrackActive(true)
    const raw = fromPointer(e.clientX)
    handlers.onDragStart?.(raw)
    handlers.apply(raw, false)
    startDrag(e, {
      onMove: (s) => handlers.apply(fromPointer(s.x), false),
      onEnd: (s) => {
        handlers.apply(fromPointer(s.x), true)
        setTrackActive(false)
      },
    })
  }
  const beginRelativeDrag = (e: PointerEvent, apply: (delta: number, last: boolean) => void) => {
    const unitsPerPx = (max - min) / (track.getBoundingClientRect().width || 1)
    setTrackActive(true)
    startDrag(e, {
      onStart: (ev) => ev.preventDefault(),
      onMove: (s) => apply(s.dx * unitsPerPx, false),
      onEnd: (s) => {
        apply(s.dx * unitsPerPx, true)
        setTrackActive(false)
      },
    })
  }
  track.addEventListener('pointerdown', onPointerDown)
  opts.onDispose(() => track.removeEventListener('pointerdown', onPointerDown))

  const { onKeyDelta } = handlers
  if (onKeyDelta) {
    const onKeyDown = (e: KeyboardEvent) => {
      const base = opts.step ?? (max - min) / 100
      const delta = arrowKeyStep(e, base)
      if (!delta) return
      e.preventDefault()
      onKeyDelta(delta, base)
    }
    track.tabIndex = 0
    track.addEventListener('keydown', onKeyDown)
    opts.onDispose(() => track.removeEventListener('keydown', onKeyDown))
  }
  return { beginRelativeDrag }
}
