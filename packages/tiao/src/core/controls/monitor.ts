import { h } from '../dom'
import type { MonitorPlugin, PluginContext } from '../plugin'
import { formatNumber } from '../util'
import { createGraphSurface, type GraphSurface } from './graph-surface'

/** Readonly text display for any value; bufferSize > 1 turns it into a log. */
export const textMonitorPlugin: MonitorPlugin<unknown> = {
  id: 'text',
  type: 'monitor',
  accept() {
    return true
  },
  create(ctx) {
    const format = ctx.options.format ?? formatValue
    const bufferSize = typeof ctx.options['bufferSize'] === 'number' ? ctx.options['bufferSize'] : 1
    if (bufferSize > 1) return { element: createLog(ctx, bufferSize, format) }

    const el = h('div', 'tiao-monitor-text', format(ctx.value.get()))
    ctx.onDispose(
      ctx.value.subscribe((v) => {
        const text = format(v)
        if (el.textContent !== text) el.textContent = text
      }),
    )
    return { element: el }
  },
}

const DEFAULT_LOG_ROWS = 3

/**
 * Mini scrollable console (tweakpane bufferSize behavior): keeps the last
 * `bufferSize` values as lines, newest at the bottom, pinned to the tail
 * unless the user scrolled up to read history.
 */
function createLog(
  ctx: PluginContext<unknown>,
  bufferSize: number,
  format: (v: unknown) => string,
): HTMLElement {
  const rows = typeof ctx.options['rows'] === 'number' ? ctx.options['rows'] : DEFAULT_LOG_ROWS
  const el = h('div', 'tiao-monitor-log')
  el.style.setProperty('--tiao-log-rows', String(rows))
  let stick = true
  const onScroll = () => {
    stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
  }
  el.addEventListener('scroll', onScroll, { passive: true })

  let scrollRaf = 0
  const scrollToEnd = () => {
    scrollRaf = 0
    if (stick) el.scrollTop = el.scrollHeight
  }
  const push = (v: unknown) => {
    const text = format(v)
    if (el.childElementCount >= bufferSize) {
      const line = el.firstElementChild as HTMLElement
      el.append(line)
      if (line.textContent !== text) line.textContent = text
    } else {
      el.append(h('div', 'tiao-monitor-log-line', text))
    }
    if (stick && !scrollRaf) {
      if (typeof requestAnimationFrame === 'function')
        scrollRaf = requestAnimationFrame(scrollToEnd)
      else el.scrollTop = el.scrollHeight
    }
  }
  push(ctx.value.get())
  ctx.onDispose(() => {
    if (scrollRaf) cancelAnimationFrame(scrollRaf)
    el.removeEventListener('scroll', onScroll)
  })
  ctx.onDispose(ctx.value.subscribe(push))
  return el
}

/** a value as one line of text: numbers by formatNumber, strings as is, the rest as JSON */
export function formatValue(v: unknown): string {
  if (typeof v === 'number') return formatNumber(v)
  if (typeof v === 'string') return v
  return JSON.stringify(v) ?? String(v)
}

const DEFAULT_BUFFER = 128

/** Rolling line graph for numeric values. Always full-width; optional `label` sits bottom-left. */
export const graphMonitorPlugin: MonitorPlugin<number> = {
  id: 'graph',
  type: 'monitor',
  accept(value, options) {
    return typeof value === 'number' && options.view === 'graph'
  },
  create(ctx) {
    return { element: createGraph(ctx), full: true }
  },
}

/** A graph redraws at most this often (20 Hz) however fast it's sampled… */
const GRAPH_DRAW_MS = 50
/** …and rewrites its readout and range label at most this often (4 Hz): text changes lay out the pane. */
const GRAPH_TEXT_MS = 250

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** Writes `el`'s text at once, then at most every `ms`, the latest text landing when the wait ends. */
function throttledText(el: HTMLElement, ms: number) {
  let last = -Infinity
  let pending: string | null = null
  let timer: ReturnType<typeof setTimeout> | 0 = 0
  const write = (text: string) => {
    last = now()
    if (el.textContent !== text) el.textContent = text
  }
  return {
    set(text: string) {
      const wait = last + ms - now()
      if (wait <= 0 && !timer) {
        write(text)
        return
      }
      pending = text
      timer ||= setTimeout(
        () => {
          timer = 0
          if (pending !== null) write(pending)
          pending = null
        },
        Math.max(0, wait),
      )
    },
    dispose() {
      if (timer) clearTimeout(timer)
      timer = 0
    },
  }
}

export function createGraph(
  ctx: Pick<PluginContext<number>, 'value' | 'options' | 'onDispose'>,
): HTMLElement {
  const requestedBuffer = ctx.options['bufferSize']
  const bufferSize =
    typeof requestedBuffer === 'number' && Number.isFinite(requestedBuffer)
      ? Math.max(2, Math.floor(requestedBuffer))
      : DEFAULT_BUFFER
  const buffer = new Float64Array(bufferSize)
  let count = 0
  let start = 0
  const canvas = h('canvas', 'tiao-graph-canvas')
  const numberEl = h('span', 'tiao-graph-number')
  // unit (e.g. "s", "FPS") renders after the number in a subtler color
  const unit = typeof ctx.options['unit'] === 'string' ? ctx.options['unit'] : ''
  const valueEl = h(
    'span',
    'tiao-graph-value',
    numberEl,
    unit ? h('span', 'tiao-graph-unit', unit) : null,
  )
  // only an explicit options.label — not the binding key fallback — becomes the overlay
  const label = typeof ctx.options.label === 'string' && ctx.options.label ? ctx.options.label : ''
  const labelEl = label ? h('span', 'tiao-graph-label', label) : null
  const el = h('div', 'tiao-graph', canvas, valueEl, labelEl)
  const numberText = throttledText(numberEl, GRAPH_TEXT_MS)
  const labelText = labelEl ? throttledText(labelEl, GRAPH_TEXT_MS) : null
  ctx.onDispose(() => {
    numberText.dispose()
    labelText?.dispose()
  })

  const explicitMin = ctx.options.min
  const explicitMax = ctx.options.max
  const hasMin = typeof explicitMin === 'number' && Number.isFinite(explicitMin)
  const hasMax = typeof explicitMax === 'number' && Number.isFinite(explicitMax)
  const format = ctx.options.format ?? formatNumber

  let width = 0
  let height = 0
  /** false while clipped away (collapsed pane/folder, scrolled out, hidden tab) */
  let visible = true
  let dirty = false
  let observedMin = Infinity
  let observedMax = -Infinity
  let observedMinCount = 0
  let observedMaxCount = 0
  /** created on first size, so a graph that never shows never starts the worker */
  let surface: GraphSurface | null = null
  ctx.onDispose(() => surface?.dispose())
  // the theme lives on the pane as classes and inline tokens: re-resolve the paint only when those
  // change, since reading computed style forces a style pass whenever the page has pending changes
  let paintScope: string | null = null
  let paintColor = ''
  let paintDot = ''
  let paintAlpha = 0.28
  let dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1
  let drawRaf = 0
  let drawTimer: ReturnType<typeof setTimeout> | 0 = 0
  let lastDrawAt = -Infinity
  let lastLabelMin = NaN
  let lastLabelMax = NaN

  let cachedPane: HTMLElement | null = null
  let latestFormattedValue: string | null = null
  const sampleAt = (i: number): number => buffer[(start + i) % bufferSize]!
  const currentDpr = () => (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)

  const syncPaint = () => {
    if (!cachedPane?.isConnected) cachedPane = el.closest<HTMLElement>('.tiao-pane')
    const pane = cachedPane
    const scope = pane
      ? `${pane.className}|${pane.style.getPropertyValue('--tiao-accent')}|${pane.style.getPropertyValue('--tiao-graph-accent')}|${pane.style.getPropertyValue('--tiao-graph-fill-opacity')}`
      : ''
    if (scope === paintScope) return
    paintScope = scope
    const computed = getComputedStyle(el)
    paintColor = computed.getPropertyValue('--tiao-graph-accent').trim() || computed.color
    paintDot = computed.getPropertyValue('--tiao-accent').trim() || paintColor
    const configuredOpacity = Number.parseFloat(
      computed.getPropertyValue('--tiao-graph-fill-opacity'),
    )
    paintAlpha = Number.isFinite(configuredOpacity)
      ? Math.min(1, Math.max(0, configuredOpacity))
      : 0.28
  }

  const updateLabel = () => {
    if (!labelText || count === 0) return
    if (observedMin === lastLabelMin && observedMax === lastLabelMax) return
    lastLabelMin = observedMin
    lastLabelMax = observedMax
    const loText = format(observedMin)
    const hiText = format(observedMax)
    labelText.set(loText === hiText ? `${label} (No Change)` : `${label} (${loText}-${hiText})`)
  }

  const flushVisibleText = () => {
    if (latestFormattedValue !== null) {
      numberText.set(latestFormattedValue)
      latestFormattedValue = null
    }
    updateLabel()
  }

  const resize = (rect: Pick<DOMRectReadOnly, 'width' | 'height'>) => {
    // zero size means collapsed/hidden: stop drawing until visible again
    if (rect.width === 0 || rect.height === 0) {
      width = 0
      height = 0
      return
    }
    dpr = currentDpr()
    width = Math.round(rect.width * dpr)
    height = Math.round(rect.height * dpr)
    surface ??= createGraphSurface(canvas, (fallback) => {
      surface = fallback
      dirty = true
      scheduleDraw()
    })
    surface.resize(width, height)
    if (visible) {
      flushVisibleText()
      if (dirty) draw()
    }
  }
  // the graph box, not the canvas: a worker fallback swaps the canvas out
  const ro =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect
          if (rect) resize(rect)
        })
      : null
  ro?.observe(el)
  ctx.onDispose(() => ro?.disconnect())
  // a collapse clips the graph without resizing it, so size alone can't tell;
  // samples keep landing in the buffer and the plot catches up when shown
  const io =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
          const entry = entries[entries.length - 1]
          if (!entry) return
          visible = entry.isIntersecting
          if (visible) {
            flushVisibleText()
            if (dirty) draw()
          }
        })
      : null
  io?.observe(el)
  ctx.onDispose(() => io?.disconnect())

  const draw = () => {
    if (width === 0 || count === 0 || !visible || !surface) {
      dirty = true
      return
    }
    dirty = false
    lastDrawAt = now()
    let min = hasMin ? explicitMin : observedMin
    let max = hasMax ? explicitMax : observedMax
    if (!Number.isFinite(min) || !Number.isFinite(max)) return
    // stats.js graphs use zero as their baseline. Keep zero in automatically
    // derived ranges so area height represents value instead of window variance.
    if (!hasMin && min > 0) min = 0
    if (!hasMax && max < 0) max = 0
    if (min === max) {
      if (hasMin && !hasMax) max += 1
      else if (!hasMin && hasMax) min -= 1
      else {
        min -= 1
        max += 1
      }
    } else if (min > max) {
      const lower = max
      max = min
      min = lower
    }
    syncPaint()
    // a fresh array each draw: the worker surface takes ownership of it
    const samples = new Float64Array(count)
    for (let i = 0; i < count; i++) samples[i] = sampleAt(i)
    surface.draw({
      samples,
      count,
      bufferSize,
      min,
      max,
      color: paintColor,
      alpha: paintAlpha,
      dot: paintDot,
      width,
      height,
      dpr,
    })
  }

  const requestDraw = () => {
    if (typeof requestAnimationFrame !== 'function') {
      draw()
      return
    }
    drawRaf = requestAnimationFrame(() => {
      drawRaf = 0
      draw()
    })
  }
  const scheduleDraw = () => {
    if (!visible || width === 0) {
      dirty = true
      return
    }
    if (drawRaf || drawTimer) return
    const wait = lastDrawAt + GRAPH_DRAW_MS - now()
    if (wait <= 0) {
      requestDraw()
      return
    }
    drawTimer = setTimeout(() => {
      drawTimer = 0
      requestDraw()
    }, wait)
  }

  ctx.onDispose(() => {
    if (drawRaf) cancelAnimationFrame(drawRaf)
    if (drawTimer) clearTimeout(drawTimer)
    drawRaf = 0
    drawTimer = 0
  })
  ctx.onDispose(
    ctx.value.subscribe((v) => {
      const formatted = format(v)
      if (visible) {
        latestFormattedValue = null
        numberText.set(formatted)
      } else {
        latestFormattedValue = formatted
      }
      // Keep a transient invalid reading from poisoning the rolling scale.
      if (!Number.isFinite(v)) return
      let removed: number | undefined
      if (count === bufferSize) {
        removed = buffer[start]!
        start = (start + 1) % bufferSize
      } else {
        count++
      }
      buffer[(start + count - 1) % bufferSize] = v
      if (removed === observedMin) observedMinCount--
      if (removed === observedMax) observedMaxCount--
      if (v < observedMin) {
        observedMin = v
        observedMinCount = 1
      } else if (v === observedMin) {
        observedMinCount++
      }
      if (v > observedMax) {
        observedMax = v
        observedMaxCount = 1
      } else if (v === observedMax) {
        observedMaxCount++
      }
      if (observedMinCount === 0 || observedMaxCount === 0) {
        observedMin = sampleAt(0)
        observedMax = observedMin
        observedMinCount = 0
        observedMaxCount = 0
        for (let i = 0; i < count; i++) {
          const sample = sampleAt(i)
          if (sample < observedMin) {
            observedMin = sample
            observedMinCount = 1
          } else if (sample === observedMin) {
            observedMinCount++
          }
          if (sample > observedMax) {
            observedMax = sample
            observedMaxCount = 1
          } else if (sample === observedMax) {
            observedMaxCount++
          }
        }
      }
      if (visible) updateLabel()
      scheduleDraw()
    }),
  )

  return el
}
