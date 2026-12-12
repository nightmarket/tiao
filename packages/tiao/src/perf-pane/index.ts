import { type Anchor, type Container, Pane, type PaneOptions } from '../core'
import { createPerfMonitor, type PerfMonitor, type PerfMonitorOptions } from './monitor'

export interface PerfMonitorUiOptions {
  /** fps graph ceiling (default 144) */
  maxFps?: number
}

export interface PerfPaneOptions extends PerfMonitorOptions, PerfMonitorUiOptions {
  id?: string
  title?: string
  anchor?: Anchor
  /** extra pane options merged in */
  pane?: Partial<PaneOptions>
}

export interface PerfPaneApi {
  pane: Pane
  perf: PerfMonitor
  dispose(): void
}

/**
 * Pre-configured pane (top-right by default) that monitors a canvas app:
 * fps / cpu / gpu / heap graphs, plus flat three.js counters.
 * Pass a three.js renderer and everything available lights up; rows without a
 * data source are skipped.
 */
export function createPerfPane(options: PerfPaneOptions = {}): PerfPaneApi {
  const perf = createPerfMonitor(options)
  const pane = new Pane({
    id: options.id ?? 'tiao-perf',
    title: options.title ?? 'Performance',
    anchor: options.anchor ?? 'top-right',
    ...options.pane,
  })
  addPerfMonitors(pane, perf, options)
  return {
    pane,
    perf,
    dispose() {
      pane.dispose()
      perf.dispose()
    },
  }
}

const INT_FORMAT = /* @__PURE__ */ new Intl.NumberFormat('en-US')
const round = (v: number) => String(Math.round(v))
const ms = (v: number) => v.toFixed(2)
const int = (v: number) => INT_FORMAT.format(Math.round(v))
const mb = (v: number) => v.toFixed(1)

/**
 * Adds the perf rows to an existing pane/folder — use this instead of
 * createPerfPane to fold the monitors into a pane you already have.
 */
export function addPerfMonitors(
  container: Container,
  perf: PerfMonitor,
  options: PerfMonitorUiOptions = {},
): void {
  const { stats, capabilities, interval } = perf
  const graph = { readonly: true, view: 'graph', interval, min: 0 } as const
  const counter = { readonly: true, interval, format: int } as const
  const fpsOpts = { ...graph, label: 'FPS', max: options.maxFps ?? 144, unit: 'FPS', format: round }
  const cpuOpts = { ...graph, label: 'CPU', unit: 'ms', format: ms }
  const gpuOpts = { ...graph, label: 'GPU', unit: 'ms', format: ms }
  const heapOpts = { ...graph, label: 'JS heap', unit: 'MB', format: mb }

  container.addBinding(stats, 'fps', fpsOpts)
  container.addBinding(stats, 'cpu', cpuOpts)
  if (capabilities.gpu) container.addBinding(stats, 'gpu', gpuOpts)
  if (capabilities.jsHeap) container.addBinding(stats, 'jsHeap', heapOpts)
  if (capabilities.gpuMemory) {
    container.addBinding(stats, 'gpuMemory', {
      ...graph,
      label: 'GPU mem',
      unit: 'MB',
      format: mb,
    })
  }

  if (capabilities.counts) {
    container.addBinding(stats, 'calls', counter)
    container.addBinding(stats, 'frameCalls', {
      ...counter,
      label: 'Render calls',
    })
    container.addBinding(stats, 'triangles', counter)
    container.addBinding(stats, 'lines', counter)
    container.addBinding(stats, 'points', counter)
    container.addBinding(stats, 'geometries', counter)
    container.addBinding(stats, 'textures', counter)
  }
  if (capabilities.shaders) {
    container.addBinding(stats, 'shaders', counter)
  }
}

export type {
  PerfCapabilities,
  PerfMonitor,
  PerfMonitorOptions,
  PerfStats,
  RendererInfoLike,
  RendererLike,
} from './monitor'
export { createPerfMonitor } from './monitor'
