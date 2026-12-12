import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  maxChroma,
  maxChromaP3,
  oklchInGamut,
  oklchInP3Gamut,
  parseColor,
  serializeColor,
} from './controls/color-model'
import { createGraph } from './controls/monitor'
import { readoutOffset } from './controls/slider'
import { setEwCursor } from './dom'
import { Pane } from './pane'
import { registerPlugin } from './plugin'
import { formatNumber, jsonStore, setTiaoStorage, snap, withoutPersisting } from './util'
import { Value } from './value'

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
})

/** right-clicking here opens the pane settings menu */
function titlebarOf(pane: Pane): HTMLElement {
  return pane.element.querySelector('.tiao-titlebar') as HTMLElement
}

/** open the notch's global settings panel, or return the one already open */
function openNotchMenu(): HTMLElement {
  if (!document.querySelector('.tiao-notch .tiao-pane-menu.tiao-open')) {
    ;(document.querySelector('.tiao-notch-gear') as HTMLButtonElement).click()
  }
  return document.querySelector('.tiao-notch .tiao-pane-menu') as HTMLElement
}

/** the settings row in `menu` with this label */
function menuRow(menu: Element, label: string): HTMLElement {
  const rows = [...menu.querySelectorAll('.tiao-row')]
  return rows.find((r) => r.querySelector('.tiao-label')?.textContent === label) as HTMLElement
}

/** the notch settings row with this label */
function notchMenuRow(label: string): HTMLElement {
  return menuRow(openNotchMenu(), label)
}

function notchMenuCheck(label: string): HTMLElement {
  return notchMenuRow(label).querySelector('.tiao-check') as HTMLElement
}

function notchMenuTab(label: string, name: string): HTMLButtonElement {
  const row = notchMenuRow(label)
  return [...row.querySelectorAll('.tiao-tab-button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent === name,
  ) as HTMLButtonElement
}

/** pick an option by its visible label, the way a user would */
function selectOption(select: HTMLSelectElement, label: string): void {
  const option = [...select.options].find((o) => o.textContent === label)
  select.value = option!.value
  select.dispatchEvent(new Event('change'))
}

/** a 2D context stub with every call a graph draws with */
function graphContext() {
  return {
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  }
}

function sizePane(pane: Pane, width: number, height: number): void {
  Object.defineProperty(pane.element, 'offsetWidth', { value: width, configurable: true })
  Object.defineProperty(pane.element, 'offsetHeight', { value: height, configurable: true })
}

/** mock sizes then re-pack via the public anchor setter */
function packSized(panes: Pane[], width: number, height: number | number[]): void {
  for (let i = 0; i < panes.length; i++) {
    const h = typeof height === 'number' ? height : height[i]!
    sizePane(panes[i]!, width, h)
  }
  const last = panes[panes.length - 1]
  // biome-ignore lint/correctness/noSelfAssign: re-running the anchor setter re-packs the column.
  if (last?.anchor) last.anchor = last.anchor
}

describe('Pane bindings', () => {
  it('writes slider changes back to the target object and emits change events', () => {
    const params = { speed: 0.5 }
    const pane = new Pane({ title: 'test' })
    const binding = pane.addBinding(params, 'speed', { min: 0, max: 1 })

    const onBinding = vi.fn()
    const onPane = vi.fn()
    binding.on('change', onBinding)
    pane.on('change', onPane)

    binding.value.set(0.75, { source: 'ui', last: true })

    expect(params.speed).toBe(0.75)
    expect(onBinding).toHaveBeenCalledWith(
      expect.objectContaining({ value: 0.75, last: true, key: 'speed' }),
    )
    expect(onPane).toHaveBeenCalledTimes(1)
    // min/max numbers overlay the value on a full-width track (fill-edge is the handlebar)
    expect(binding.element.querySelector('.tiao-slider')).not.toBeNull()
    expect(binding.element.querySelector('.tiao-slider-num')).not.toBeNull()
    pane.dispose()
  })

  it('binds {min,max} objects as interval sliders with from/to fields', () => {
    const params = { range: { min: 20, max: 80 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'range', { min: 0, max: 100, step: 1 })

    expect(binding.element.querySelector('.tiao-interval')).not.toBeNull()
    expect(binding.element.querySelector('.tiao-interval-min')).not.toBeNull()
    expect(binding.element.querySelector('.tiao-interval-max')).not.toBeNull()
    const inputs = binding.element.querySelectorAll('.tiao-num-input')
    expect(inputs).toHaveLength(2)
    expect((inputs[0] as HTMLInputElement).value).toBe('20')
    expect((inputs[1] as HTMLInputElement).value).toBe('80')

    binding.value.set({ min: 30, max: 70 }, { source: 'ui', last: true })
    expect(params.range).toEqual({ min: 30, max: 70 })
    expect((inputs[0] as HTMLInputElement).value).toBe('30')
    expect((inputs[1] as HTMLInputElement).value).toBe('70')

    // row activate focuses "from"; DOM order lets Tab reach "to"
    const label = binding.element.querySelector('.tiao-label') as HTMLElement
    label.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).toBe(inputs[0])
    pane.dispose()
  })

  it('interval track drag moves the nearer endpoint without crossing', () => {
    const params = { range: { min: 20, max: 80 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'range', { min: 0, max: 100 })
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement

    // jsdom has no layout; stub the track rect so pointer→value mapping works
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 100,
      top: 0,
      bottom: 20,
      width: 100,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    track.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }),
    )
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 25, clientY: 10, bubbles: true, buttons: 1 }),
    )
    track.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(params.range.min).toBe(25)
    expect(params.range.max).toBe(80)

    track.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 90, clientY: 10, bubbles: true }),
    )
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 60, clientY: 10, bubbles: true, buttons: 1 }),
    )
    track.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 60, clientY: 10, bubbles: true }),
    )
    expect(params.range.min).toBe(25)
    expect(params.range.max).toBe(60)

    // left of the band always grabs from; right of the band always grabs to
    track.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 5, clientY: 10, bubbles: true }),
    )
    track.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 5, clientY: 10, bubbles: true }),
    )
    expect(params.range.min).toBe(5)
    expect(params.range.max).toBe(60)
    pane.dispose()
  })

  it('interval row long-press slides the band from where it is instead of jumping', () => {
    vi.useFakeTimers()
    const params = { range: { min: 20, max: 80 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'range', { min: 0, max: 100, step: 1 })
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement
    const label = binding.element.querySelector('.tiao-label') as HTMLElement
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 100, 20))

    // the press sits on the label, left of the track: holding still changes nothing
    label.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }),
    )
    vi.advanceTimersByTime(200)
    expect(params.range).toEqual({ min: 20, max: 80 })

    document.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 25, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.range).toEqual({ min: 35, max: 95 })
    // the band stops at the range edge without shrinking
    document.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 60, clientY: 10, bubbles: true }),
    )
    expect(params.range).toEqual({ min: 40, max: 100 })
    pane.dispose()
    vi.useRealTimers()
  })

  it('keeps slider fill range in css variables so the handlebar can clamp', () => {
    const params = { speed: 0 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'speed', { min: 0, max: 1 })
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement
    expect(track.querySelector('.tiao-slider-handles')).not.toBeNull()
    expect(track.style.getPropertyValue('--tiao-fill-start')).toBe('0%')
    expect(track.style.getPropertyValue('--tiao-fill-end')).toBe('0%')

    binding.value.set(1, { source: 'ui', last: true })
    expect(track.style.getPropertyValue('--tiao-fill-end')).toBe('100%')

    binding.value.set(0.25, { source: 'ui', last: true })
    expect(track.style.getPropertyValue('--tiao-fill-end')).toBe('25%')
    pane.dispose()
  })

  it('writes interval endpoints as fill-start/fill-end css variables', () => {
    const params = { range: { min: 20, max: 80 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'range', { min: 0, max: 100 })
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement
    expect(track.querySelector('.tiao-slider-handles')).not.toBeNull()
    expect(track.style.getPropertyValue('--tiao-fill-start')).toBe('20%')
    expect(track.style.getPropertyValue('--tiao-fill-end')).toBe('80%')

    binding.value.set({ min: 0, max: 100 }, { source: 'ui', last: true })
    expect(track.style.getPropertyValue('--tiao-fill-start')).toBe('0%')
    expect(track.style.getPropertyValue('--tiao-fill-end')).toBe('100%')
    pane.dispose()
  })

  it('refresh() re-reads from the target without writing back', () => {
    const params = { label: 'a' }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'label')
    params.label = 'b'
    binding.refresh()
    expect(binding.value.get()).toBe('b')
    pane.dispose()
  })

  it('readonly bindings emit change events when the monitored value changes', () => {
    const params = { fps: 60 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'fps', { readonly: true })
    const seen: number[] = []
    binding.on('change', (ev) => seen.push(ev.value))
    const bubbled: number[] = []
    pane.on('change', (ev) => bubbled.push(ev.value as number))
    params.fps = 30
    binding.refresh()
    binding.refresh() // unchanged value: no duplicate event
    expect(seen).toEqual([30])
    expect(bubbled).toEqual([30])
    expect(params.fps).toBe(30)
    pane.dispose()
  })

  it('monitors with interval: Infinity stay off the ticker and update on refresh()', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame')
    const params = { status: 'idle' }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'status', { readonly: true, interval: Infinity })
    expect(raf).not.toHaveBeenCalled()

    params.status = 'rec 1.0s'
    binding.refresh()
    expect(binding.element.querySelector('.tiao-monitor-text')?.textContent).toBe('rec 1.0s')
    pane.dispose()
    raf.mockRestore()
  })

  it('bubbles changes through nested folders', () => {
    const params = { x: 1 }
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'outer' })
    const inner = folder.addFolder({ title: 'inner' })
    const binding = inner.addBinding(params, 'x')

    const onPane = vi.fn()
    const onFolder = vi.fn()
    pane.on('change', onPane)
    folder.on('change', onFolder)

    binding.value.set(2, { source: 'ui', last: true })
    expect(onFolder).toHaveBeenCalledTimes(1)
    expect(onPane).toHaveBeenCalledTimes(1)
    pane.dispose()
  })

  it('throws for values no plugin accepts', () => {
    const pane = new Pane()
    expect(() => pane.addBinding({ fn: () => {} }, 'fn')).toThrow(/no input plugin/)
    pane.dispose()
  })

  it('dispose removes elements and stops writeback', () => {
    const params = { n: 1 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'n')
    const el = binding.element
    expect(el.isConnected).toBe(true)
    binding.dispose()
    expect(el.isConnected).toBe(false)
    expect(pane.children).toHaveLength(0)
    pane.dispose()
  })

  it('select maps option labels to values', () => {
    const params = { mode: 'line' }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'mode', {
      options: { Line: 'line', Scatter: 'scatter' },
    })
    const select = binding.element.querySelector('select') as HTMLSelectElement
    select.value = '1'
    select.dispatchEvent(new Event('change'))
    expect(params.mode).toBe('scatter')
    pane.dispose()
  })

  it('point bindings write a new object per axis change', () => {
    const params = { pos: { x: 1, y: 2 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'pos')
    binding.value.set({ x: 5, y: 2 }, { source: 'ui', last: true })
    expect(params.pos).toEqual({ x: 5, y: 2 })
    pane.dispose()
  })

  it('point2d renders two fields and an XY pad overlay centered on the plus icon', () => {
    const pane = new Pane()
    const binding = pane.addBinding({ pos: { x: 0, y: 0 } }, 'pos')
    expect(binding.element.querySelectorAll('.tiao-num-input')).toHaveLength(2)
    const toggle = binding.element.querySelector('.tiao-point-pad-toggle') as HTMLButtonElement
    vi.spyOn(toggle, 'getBoundingClientRect').mockReturnValue({
      left: 40,
      right: 60,
      top: 10,
      bottom: 30,
      width: 20,
      height: 20,
      x: 40,
      y: 10,
      toJSON: () => ({}),
    })
    toggle.click()
    const overlay = document.querySelector('.tiao-point-overlay') as HTMLElement
    expect(overlay).not.toBeNull()
    expect(overlay.querySelector('.tiao-point-pad')).not.toBeNull()
    expect(overlay.querySelector('.tiao-point-pad-ray')).not.toBeNull()
    expect(overlay.style.left).toBe('50px')
    expect(overlay.style.top).toBe('20px')
    pane.dispose()
  })

  it('angle view renders a dial knob and opens a sticky overlay centered on the icon', () => {
    const params = { yaw: 45 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'yaw', { view: 'angle' })
    const knob = binding.element.querySelector('.tiao-angle-knob') as HTMLButtonElement
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement
    expect(knob).not.toBeNull()
    expect(input.value).toContain('°')

    vi.spyOn(knob, 'getBoundingClientRect').mockReturnValue({
      left: 40,
      right: 60,
      top: 10,
      bottom: 30,
      width: 20,
      height: 20,
      x: 40,
      y: 10,
      toJSON: () => ({}),
    })
    knob.click()
    const overlay = document.querySelector('.tiao-angle-overlay') as HTMLElement
    expect(overlay).not.toBeNull()
    expect(overlay.querySelector('.tiao-angle-dial')).not.toBeNull()
    // centered on the knob (50, 20) whether opened by click or long-press
    expect(overlay.style.left).toBe('50px')
    expect(overlay.style.top).toBe('20px')
    expect(document.querySelector('.tiao-angle-overlay')).not.toBeNull()
    pane.dispose()
  })

  it('angle sticky overlay follows the pointer and commits on mousedown', () => {
    const params = { yaw: 0 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'yaw', { view: 'angle' })
    const knob = binding.element.querySelector('.tiao-angle-knob') as HTMLButtonElement
    vi.spyOn(knob, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 100,
      top: 0,
      bottom: 100,
      width: 100,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    knob.click()
    expect(document.querySelector('.tiao-angle-overlay')).not.toBeNull()
    // hover-follow: origin is knob center (50,50) → (100, 50) is right = 90°
    document.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 100, clientY: 50, bubbles: true }),
    )
    expect(params.yaw).toBe(90)
    expect(document.querySelector('.tiao-scrub-tooltip')?.textContent).toBe('90°')
    // mousedown commits and closes
    document.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 50, clientY: 100, bubbles: true }),
    )
    expect(params.yaw).toBe(180)
    expect(document.querySelector('.tiao-angle-overlay')).toBeNull()
    pane.dispose()
  })

  it('point2d sticky overlay shows a value tooltip while adjusting', () => {
    const params = { pos: { x: 0, y: 0 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'pos', {
      x: { min: -1, max: 1 },
      y: { min: -1, max: 1 },
    })
    const toggle = binding.element.querySelector('.tiao-point-pad-toggle') as HTMLButtonElement
    vi.spyOn(toggle, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 20,
      top: 0,
      bottom: 20,
      width: 20,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    toggle.click()
    // pad centered at (10,10), size 136 → right edge ≈ (10+68, 10) = x max
    document.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 78, clientY: 10, bubbles: true }),
    )
    expect(params.pos.x).toBeCloseTo(1, 5)
    expect(params.pos.y).toBeCloseTo(0, 5)
    expect(document.querySelector('.tiao-scrub-tooltip')?.textContent).toBe('1.00, 0.00')
    pane.dispose()
  })

  it('point2d long-press drag commits and closes on pointerup', () => {
    vi.useFakeTimers()
    const params = { pos: { x: 0, y: 0 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'pos', {
      x: { min: -1, max: 1 },
      y: { min: -1, max: 1 },
    })
    const toggle = binding.element.querySelector('.tiao-point-pad-toggle') as HTMLButtonElement
    vi.spyOn(toggle, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 20,
      top: 0,
      bottom: 20,
      width: 20,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    toggle.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }),
    )
    vi.advanceTimersByTime(200)
    expect(document.querySelector('.tiao-point-overlay')).not.toBeNull()
    // drag past move threshold toward pad right edge
    document.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 78, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.pos.x).toBeCloseTo(1, 5)
    expect(document.querySelector('.tiao-scrub-tooltip')?.textContent).toBe('1.00, 0.00')
    // release commits — no second click needed
    document.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 78, clientY: 10, bubbles: true }),
    )
    expect(params.pos.x).toBeCloseTo(1, 5)
    expect(document.querySelector('.tiao-point-overlay')).toBeNull()
    vi.useRealTimers()
    pane.dispose()
  })

  it('binds oklch strings as colors and shows the oklch text in the field', () => {
    const params = { c: 'oklch(0.7 0.15 200)' }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'c')
    const text = binding.element.querySelector('.tiao-color-text') as HTMLInputElement
    expect(text.value).toMatch(/^oklch\(/)
    const swatch = binding.element.querySelector('.tiao-color-swatch') as HTMLButtonElement
    swatch.click()
    expect(pane.element.querySelector('.tiao-color-picker.tiao-open')).not.toBeNull()
    pane.dispose()
  })
})

describe('Pane registry and chrome', () => {
  it('registers panes by id and clears on dispose', () => {
    const pane = new Pane({ id: 'main' })
    expect(Pane.get('main')).toBe(pane)
    pane.dispose()
    expect(Pane.get('main')).toBeUndefined()
  })

  it('persists hidden panes across remount', () => {
    const pane = new Pane()
    expect(Pane.toggleAll()).toBe(true)
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).hidden).toBe(true)
    pane.dispose()

    const revived = new Pane()
    expect(revived.hidden).toBe(true)
    expect(document.querySelector('.tiao-notch-hide')?.getAttribute('aria-pressed')).toBe('true')

    expect(Pane.toggleAll()).toBe(false)
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).hidden).toBe(false)
    revived.dispose()

    const shown = new Pane()
    expect(shown.hidden).toBe(false)
    shown.dispose()
  })

  it('restores a hidden docked session as hidden', () => {
    const pane = new Pane()
    Pane.toggleDock()
    Pane.toggleAll()
    pane.dispose()

    const revived = new Pane()
    expect(revived.hidden).toBe(true)
    expect(revived.docked).toBe(true)
    expect(document.querySelector('.tiao-dock')?.classList.contains('tiao-hidden')).toBe(true)
    revived.dispose()
  })

  it('H toggles all floating panes but leaves inline ones alone', () => {
    const a = new Pane({ title: 'A' })
    const b = new Pane({ title: 'B' })
    const inline = new Pane({
      title: 'Inline',
      container: document.body.appendChild(document.createElement('div')),
    })

    expect(Pane.toggleAll()).toBe(true)
    expect(a.hidden).toBe(true)
    expect(b.hidden).toBe(true)
    expect(inline.hidden).toBe(false)

    expect(Pane.toggleAll()).toBe(false)
    expect(a.hidden).toBe(false)
    expect(b.hidden).toBe(false)

    a.dispose()
    b.dispose()
    inline.dispose()
  })

  it('H keydown hides floating panes unless focus is in an input', () => {
    const pane = new Pane()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    expect(pane.hidden).toBe(true)

    pane.hidden = false
    const input = document.createElement('input')
    document.body.append(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    expect(pane.hidden).toBe(false)

    input.remove()
    pane.dispose()
  })

  it('mounts one notch with the first floating pane and drops it with the last', () => {
    expect(document.querySelector('.tiao-notch')).toBeNull()
    const a = new Pane()
    const b = new Pane()
    expect(document.querySelectorAll('.tiao-notch')).toHaveLength(1)

    a.dispose()
    expect(document.querySelector('.tiao-notch')).not.toBeNull()
    b.dispose()
    expect(document.querySelector('.tiao-notch')).toBeNull()
  })

  it('notch hide button toggles all panes and swaps the eye icon', () => {
    const pane = new Pane()
    const hide = document.querySelector('.tiao-notch-hide') as HTMLButtonElement

    hide.click()
    expect(pane.hidden).toBe(true)
    expect(hide.querySelector('.tiao-icon-eye-off')).not.toBeNull()

    hide.click()
    expect(pane.hidden).toBe(false)
    expect(hide.querySelector('.tiao-icon-eye')).not.toBeNull()
    pane.dispose()
  })

  it('notch buttons carry an accessible name that follows their state', () => {
    const pane = new Pane()
    const label = (cls: string) =>
      (document.querySelector(cls) as HTMLElement).getAttribute('aria-label')

    expect(label('.tiao-notch-hide')).toBe('Hide debug panes')
    expect(label('.tiao-notch-dock')).toBe('Dock panes to sidebar')
    expect(label('.tiao-notch-gear')).toBe('Global settings')
    expect(label('.tiao-notch-reset')).toBe('Reset values and positions to defaults')

    ;(document.querySelector('.tiao-notch-hide') as HTMLButtonElement).click()
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
    expect(label('.tiao-notch-hide')).toBe('Show debug panes')
    expect(label('.tiao-notch-dock')).toBe('Undock panes')

    Pane.toggleDock()
    pane.dispose()
  })

  it('tooltips drop below notch and pane buttons after a hover delay', () => {
    vi.useFakeTimers()
    try {
      const pane = new Pane()
      const notch = document.querySelector('.tiao-notch') as HTMLElement
      const hide = notch.querySelector('.tiao-notch-hide') as HTMLButtonElement
      const dock = notch.querySelector('.tiao-notch-dock') as HTMLButtonElement
      const bubble = () => document.querySelector('.tiao-tooltip')

      hide.dispatchEvent(new Event('pointerenter'))
      vi.advanceTimersByTime(140)
      expect(bubble()).toBeNull()
      vi.advanceTimersByTime(10)
      expect(bubble()?.textContent).toBe('Hide panes (H)')
      // one bubble, rendered on <body> above everything
      const shared = bubble()!
      expect(shared.parentElement).toBe(document.body)

      // moving straight to a neighbor skips the delay, and reuses the bubble
      hide.dispatchEvent(new Event('pointerleave'))
      expect(bubble()).toBeNull()
      dock.dispatchEvent(new Event('pointerenter'))
      expect(bubble()?.textContent).toBe('Dock to sidebar')
      expect(bubble()).toBe(shared)
      expect(document.querySelectorAll('.tiao-tooltip')).toHaveLength(1)

      // a press dismisses it until the pointer leaves
      dock.dispatchEvent(new Event('pointerdown'))
      expect(bubble()).toBeNull()
      dock.dispatchEvent(new Event('pointerenter'))
      vi.advanceTimersByTime(500)
      expect(bubble()).toBeNull()
      dock.dispatchEvent(new Event('pointerleave'))

      vi.advanceTimersByTime(1000)
      const search = pane.element.querySelector('.tiao-pane-search') as HTMLButtonElement
      expect(search.getAttribute('aria-label')).toBe('Search')
      search.dispatchEvent(new Event('pointerenter'))
      vi.advanceTimersByTime(500)
      expect(bubble()?.textContent).toBe('Search')
      expect(bubble()).toBe(shared)
      pane.dispose()
      expect(bubble()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('notch font size draws every floating pane larger and persists', () => {
    const pane = new Pane({ size: 's' })
    const inline = new Pane({ container: document.body.appendChild(document.createElement('div')) })
    expect(pane.size).toBe('s')
    expect(notchMenuTab('Font size', 'S').classList.contains('tiao-selected')).toBe(true)

    notchMenuTab('Font size', 'M').click()
    expect(pane.size).toBe('m')
    // the strip's one pill slides to the picked tab
    const strip = notchMenuTab('Font size', 'M').parentElement!
    expect(strip.style.getPropertyValue('--tiao-tab-count')).toBe('3')
    expect(strip.style.getPropertyValue('--tiao-tab-index')).toBe('1')
    // the global size covers floating panes; inline ones keep their own
    expect(inline.size).toBe('s')
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).fontSize).toBe('normal')

    const later = new Pane()
    expect(later.size).toBe('m')

    notchMenuTab('Font size', 'L').click()
    expect(pane.size).toBe('l')
    expect(later.size).toBe('l')
    expect(inline.size).toBe('s')
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).fontSize).toBe('large')
    // the notch's own icons scale with it
    const notch = document.querySelector('.tiao-notch')!
    expect(notch.classList.contains('tiao-size-l')).toBe(true)

    notchMenuTab('Font size', 'S').click()
    expect(pane.size).toBe('s')
    expect(later.size).toBe('s')
    expect(notch.classList.contains('tiao-size-s')).toBe(true)
    expect(notch.classList.contains('tiao-size-l')).toBe(false)
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).fontSize).toBe('small')

    pane.dispose()
    inline.dispose()
    later.dispose()
  })

  it('notch glass frosts every floating pane, pinned card, and the notch, and is on by default', () => {
    const pane = new Pane()
    const speed = pane.addBinding({ speed: 1 }, 'speed')
    speed.pinned = true
    const pin = document.querySelector('.tiao-pins > .tiao-pin') as HTMLElement
    const container = document.createElement('div')
    document.body.append(container)
    const inline = new Pane({ container })
    const notch = document.querySelector('.tiao-notch') as HTMLElement
    const glassy = (el: HTMLElement) => el.classList.contains('tiao-glass')
    expect(Pane.glass).toBe(true)
    expect(glassy(pane.element)).toBe(true)
    expect(glassy(pin)).toBe(true)
    expect(glassy(notch)).toBe(true)
    // inline panes sit in the page layout, not over a canvas
    expect(glassy(inline.element)).toBe(false)
    expect(notchMenuTab('Glass', 'On').classList.contains('tiao-selected')).toBe(true)

    notchMenuTab('Glass', 'Off').click()
    expect(Pane.glass).toBe(false)
    expect(glassy(pane.element)).toBe(false)
    expect(glassy(pin)).toBe(false)
    expect(glassy(notch)).toBe(false)
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).glass).toBe(false)

    const later = new Pane()
    expect(glassy(later.element)).toBe(false)

    notchMenuTab('Glass', 'On').click()
    expect(glassy(pane.element)).toBe(true)
    expect(glassy(later.element)).toBe(true)
    expect(glassy(pin)).toBe(true)
    expect(glassy(notch)).toBe(true)

    pane.dispose()
    inline.dispose()
    later.dispose()
  })

  it('the notch arms itself to hide by default and the toggle disarms it', () => {
    const pane = new Pane()
    const notch = document.querySelector('.tiao-notch') as HTMLElement
    expect(notch.classList.contains('tiao-notch-auto-hide')).toBe(true)

    notchMenuCheck('Hiding').click()
    expect(notch.classList.contains('tiao-notch-auto-hide')).toBe(false)
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).hiding).toBe(false)

    pane.dispose()
  })

  it('a namespace rooted in an element is its own tiao: panes, notch, undo, and theme', () => {
    const root = document.createElement('div')
    document.body.append(root)
    // rooted before its panes mount, as a page would
    const release = Pane.namespace('hero', { root })
    const page = new Pane({ id: 'ns-page' })
    const hero = new Pane({ id: 'ns-hero', namespace: 'hero', anchor: 'top-right' })
    const inline = new Pane({ id: 'ns-inline', namespace: 'hero', container: root })
    try {
      const notches = [...document.querySelectorAll<HTMLElement>('.tiao-notch')]
      const pageNotch = notches.find((n) => n.parentElement === document.body)!
      const heroNotch = notches.find((n) => n.parentElement === root)!

      // the hero's panes float inside its root, under a notch that stays shown
      expect(hero.element.parentElement).toBe(root)
      expect(hero.element.classList.contains('tiao-rooted')).toBe(true)
      expect(page.element.classList.contains('tiao-rooted')).toBe(false)
      expect(heroNotch.classList.contains('tiao-notch-auto-hide')).toBe(false)
      expect(heroNotch.querySelector('.tiao-notch-dock')).not.toBeNull()
      expect(pageNotch.querySelector('.tiao-notch-dock')).not.toBeNull()

      // its theme reaches its own panes, inline ones in its root too, and leaves the page's alone
      ;(heroNotch.querySelector('.tiao-notch-gear') as HTMLButtonElement).click()
      const theme = [...heroNotch.querySelectorAll('.tiao-pane-menu .tiao-row')].find(
        (r) => r.querySelector('.tiao-label')?.textContent === 'Theme',
      )!
      ;[...theme.querySelectorAll<HTMLButtonElement>('.tiao-tab-button')]
        .find((b) => b.getAttribute('aria-label') === 'Light')!
        .click()
      expect(hero.theme).toBe('light')
      expect(inline.theme).toBe('light')
      expect(page.theme).toBe('dark')

      // value edits count and undo per namespace
      const params = { speed: 1 }
      const speed = hero.addBinding(params, 'speed')
      speed.value.set(2, { source: 'ui', last: true })
      expect(Pane.countOverrides(hero.namespace)).toBe(1)
      expect(Pane.countOverrides(document)).toBe(0)
      Pane.undo(hero.namespace)
      expect(params.speed).toBe(1)

      // its pinned cards stack in its root, apart from the page's
      speed.pinned = true
      const heroPins = root.querySelector('.tiao-pins')!
      expect(heroPins.classList.contains('tiao-pins-rooted')).toBe(true)
      expect(heroPins.querySelectorAll('.tiao-pin')).toHaveLength(1)
      expect(document.body.querySelector(':scope > .tiao-pins')).toBeNull()
      speed.pinned = false
      expect(heroPins.isConnected).toBe(false)

      // H hides the namespace under the pointer, else the window's
      root.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }))
      expect(hero.hidden).toBe(true)
      expect(page.hidden).toBe(false)
    } finally {
      hero.dispose()
      inline.dispose()
      page.dispose()
      release()
      root.remove()
    }
  })

  it('a rooted namespace docks into a sidebar inside its element and leaves the page alone', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const release = Pane.namespace('scoped', { root })
    const page = new Pane({ id: 'dock-page' })
    const a = new Pane({ id: 'dock-a', namespace: 'scoped' })
    const b = new Pane({ id: 'dock-b', namespace: 'scoped' })
    try {
      ;(root.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
      const dock = root.querySelector(':scope > .tiao-dock')!
      expect(dock.classList.contains('tiao-dock-rooted')).toBe(true)
      expect([...dock.querySelector('.tiao-dock-body')!.children]).toEqual([a.element, b.element])
      expect(root.classList.contains('tiao-docked')).toBe(true)

      // the window keeps its floating panes, its padding, and its own sidebar state
      expect(page.docked).toBe(false)
      expect(Pane.docked).toBe(false)
      expect(document.documentElement.classList.contains('tiao-docked')).toBe(false)
      expect(document.body.style.getPropertyValue('padding-inline-start')).toBe('')

      expect(Pane.toggleDock(a.namespace)).toBe(false)
      expect(root.querySelector('.tiao-dock')).toBeNull()
      expect(a.element.parentElement).toBe(root)
      expect(a.docked).toBe(false)
      expect(root.classList.contains('tiao-docked')).toBe(false)
    } finally {
      a.dispose()
      b.dispose()
      page.dispose()
      release()
      root.remove()
    }
  })

  it('an armed notch reveals itself from the pointer nearing the top edge', () => {
    const pane = new Pane()
    const notch = document.querySelector('.tiao-notch') as HTMLElement
    const move = (clientY: number) =>
      document.dispatchEvent(new MouseEvent('pointermove', { clientY, bubbles: true }))

    move(4)
    expect(notch.classList.contains('tiao-notch-near')).toBe(true)
    move(200)
    expect(notch.classList.contains('tiao-notch-near')).toBe(false)

    // disarmed, the bar always shows, so the pointer is nobody's business
    move(4)
    notchMenuCheck('Hiding').click()
    expect(notch.classList.contains('tiao-notch-near')).toBe(false)
    move(4)
    expect(notch.classList.contains('tiao-notch-near')).toBe(false)

    pane.dispose()
  })

  it("a rooted notch with hiding retreats until the pointer nears its root's top edge", () => {
    const root = document.createElement('div')
    document.body.append(root)
    root.getBoundingClientRect = () => new DOMRect(100, 300, 400, 300)
    const release = Pane.namespace('quick', { root, hiding: true })
    const pane = new Pane({ namespace: 'quick' })
    const notch = root.querySelector('.tiao-notch') as HTMLElement
    const near = () => notch.classList.contains('tiao-notch-near')
    const move = (clientX: number, clientY: number) =>
      document.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY, bubbles: true }))
    try {
      expect(notch.classList.contains('tiao-notch-auto-hide')).toBe(true)
      // the window's top edge isn't this notch's
      move(300, 4)
      expect(near()).toBe(false)
      move(300, 310)
      expect(near()).toBe(true)
      move(50, 310)
      expect(near()).toBe(false)
      move(300, 450)
      expect(near()).toBe(false)
    } finally {
      pane.dispose()
      release()
      root.remove()
    }
  })

  it('notch settings theme every pane in both views and seed later panes', () => {
    const a = new Pane({ id: 'globe-a' })
    const b = new Pane({ id: 'globe-b' })
    b.theme = 'nord'

    const themeRow = notchMenuRow('Theme')
    expect(themeRow.querySelector('.tiao-select')).toBeNull()
    expect(
      [...themeRow.querySelectorAll('.tiao-tab-button')].map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Light', 'Dark', 'System'])
    notchMenuTab('Theme', 'Light').click()

    // every live pane takes it and saves it as its own
    expect(a.theme).toBe('light')
    expect(b.theme).toBe('light')
    expect(JSON.parse(localStorage.getItem('tiao:globe-b')!).theme).toBe('light')
    // both views: the sidebar shares the same setting
    expect(JSON.parse(localStorage.getItem('tiao:dock')!).theme).toBe('light')
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).theme).toBe('light')

    // a pane with no saved chrome of its own inherits the global one
    const later = new Pane()
    expect(later.theme).toBe('light')

    // and a per-pane tweak afterwards still sticks
    b.theme = 'solarized'
    expect(b.theme).toBe('solarized')
    expect(a.theme).toBe('light')

    a.dispose()
    b.dispose()
    later.dispose()
  })

  it('reopening the notch settings re-reads the look without broadcasting it', () => {
    const a = new Pane({ id: 'reopen-a' })
    const b = new Pane({ id: 'reopen-b' })
    const gear = document.querySelector('.tiao-notch-gear') as HTMLButtonElement
    gear.click()
    gear.click()

    // a per-pane tweak on the primary pane, which the global panel mirrors
    a.theme = 'light'
    a.accent = '#ff0080'
    gear.click()

    expect(notchMenuTab('Theme', 'Light').classList.contains('tiao-selected')).toBe(true)
    expect(b.theme).toBe('dark')
    expect(b.element.style.getPropertyValue('--tiao-accent')).toBe('')
    expect(localStorage.getItem('tiao:notch')).toBeNull()
    a.dispose()
    b.dispose()
  })

  it('notch settings survive docking, so panes undock with the global look', () => {
    const pane = new Pane()
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()

    notchMenuTab('Theme', 'Light').click()
    expect(pane.element.classList.contains('tiao-theme-dark')).toBe(false)

    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
    expect(pane.theme).toBe('light')
    pane.dispose()
  })

  it('docks panes into the sidebar and restores the page layout on undock', () => {
    document.body.style.setProperty('padding-inline-start', '10px')
    const pane = new Pane({ anchor: 'top-right' })
    const dockBtn = document.querySelector('.tiao-notch-dock') as HTMLButtonElement

    dockBtn.click()
    const dock = document.querySelector('.tiao-dock-body')
    expect(dock).not.toBeNull()
    expect(pane.element.parentElement).toBe(dock)
    expect(pane.docked).toBe(true)
    expect(pane.element.classList.contains('tiao-floating')).toBe(false)
    expect(document.body.style.getPropertyValue('padding-inline-start')).toBe(
      'var(--tiao-dock-inset-start)',
    )
    // panes created while docked join the sidebar
    const later = new Pane()
    expect(later.element.parentElement).toBe(dock)

    dockBtn.click()
    expect(document.querySelector('.tiao-dock')).toBeNull()
    expect(pane.element.parentElement).toBe(document.body)
    expect(pane.docked).toBe(false)
    expect(pane.element.classList.contains('tiao-floating')).toBe(true)
    expect(pane.element.style.right).toBe('8px')
    expect(document.body.style.getPropertyValue('padding-inline-start')).toBe('10px')

    pane.dispose()
    later.dispose()
    document.body.style.removeProperty('padding-inline-start')
  })

  it('stacks the sidebar by pane order, falling back to creation order', () => {
    const late = new Pane({ title: 'Late', order: 99 })
    const early = new Pane({ title: 'Early', order: -1 })
    const mid = new Pane({ title: 'Mid' })
    const dockBtn = document.querySelector('.tiao-notch-dock') as HTMLButtonElement
    dockBtn.click()

    const titles = () =>
      [...document.querySelectorAll('.tiao-dock-body .tiao-pane-title')].map((t) => t.textContent)
    expect(titles()).toEqual(['Early', 'Mid', 'Late'])

    // created while docked: slots into its place instead of landing at the end
    const alsoEarly = new Pane({ title: 'Also early', order: -1 })
    expect(titles()).toEqual(['Early', 'Also early', 'Mid', 'Late'])

    // and a live pane re-sorts
    mid.order = 100
    expect(titles()).toEqual(['Early', 'Also early', 'Late', 'Mid'])

    dockBtn.click()
    for (const p of [late, early, mid, alsoEarly]) p.dispose()
  })

  it('moves search and settings to the sidebar header while docked', () => {
    const params = { speed: 1, gamma: 2 }
    const pane = new Pane()
    pane.addBinding(params, 'speed')
    const gamma = pane.addBinding(params, 'gamma')
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()

    // the pane's own chrome steps aside for one sidebar-wide set
    expect(pane.element.querySelector('.tiao-pane-search')).not.toBeNull()
    expect(document.querySelectorAll('.tiao-dock-search')).toHaveLength(1)
    expect(document.querySelectorAll('.tiao-dock-gear')).toHaveLength(1)
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    expect(pane.element.querySelector('.tiao-pane-menu.tiao-open')).toBeNull()

    const search = document.querySelector('.tiao-dock-search') as HTMLButtonElement
    search.click()
    const input = document.querySelector(
      '.tiao-dock-searchbar .tiao-search-input',
    ) as HTMLInputElement
    input.value = 'gamma'
    input.dispatchEvent(new Event('input'))
    expect(gamma.element.classList.contains('tiao-search-miss')).toBe(false)
    expect(pane.element.querySelector('.tiao-row')?.classList.contains('tiao-search-miss')).toBe(
      true,
    )

    search.click()
    expect(pane.element.querySelector('.tiao-row')?.classList.contains('tiao-search-miss')).toBe(
      false,
    )
    pane.dispose()
  })

  it('themes docked panes as one group and hands each pane back its own theme', () => {
    const a = new Pane()
    const b = new Pane()
    a.theme = 'nord'
    b.theme = 'solarized'
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()

    // seeded from the first pane, then shared by every pane in the sidebar
    expect(b.element.classList.contains('tiao-theme-nord')).toBe(true)
    const gear = document.querySelector('.tiao-dock-gear') as HTMLButtonElement
    gear.click()
    const menu = document.querySelector('.tiao-dock .tiao-pane-menu')!
    const select = menuRow(menu, 'Theme').querySelector('.tiao-select') as HTMLSelectElement
    selectOption(select, 'Catppuccin')
    expect(a.element.classList.contains('tiao-theme-catppuccin')).toBe(true)
    expect(b.element.classList.contains('tiao-theme-catppuccin')).toBe(true)
    expect(JSON.parse(localStorage.getItem('tiao:dock')!).theme).toBe('catppuccin')

    // floating theme is a separate state and comes back on undock
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
    expect(a.theme).toBe('nord')
    expect(b.theme).toBe('solarized')

    a.dispose()
    b.dispose()
  })

  it('numbers every docked pane at once and anchors the sidebar to either edge', () => {
    const a = new Pane()
    a.addFolder({ title: 'Motion' })
    const b = new Pane()
    b.addFolder({ title: 'Look' })
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
    ;(document.querySelector('.tiao-dock-gear') as HTMLButtonElement).click()
    const menu = document.querySelector('.tiao-dock .tiao-pane-menu')!

    // numbers is one switch for the whole sidebar
    const numbers = menu.querySelector('.tiao-check') as HTMLElement
    numbers.click()
    expect(a.element.querySelector('.tiao-folder-index')?.textContent).toBe('1')
    expect(b.element.querySelector('.tiao-folder-index')?.textContent).toBe('1')
    expect(JSON.parse(localStorage.getItem('tiao:dock')!).numbers).toBe(true)

    // anchor is left/right only, and moves the page offset to that edge
    const cells = menu.querySelectorAll('.tiao-anchor-sides .tiao-anchor-cell')
    expect(cells).toHaveLength(2)
    expect(cells[0]!.classList.contains('tiao-selected')).toBe(true)
    ;(cells[1] as HTMLButtonElement).click()
    const dock = document.querySelector('.tiao-dock')!
    expect(dock.classList.contains('tiao-dock-end')).toBe(true)
    expect(document.body.style.paddingInlineStart).toBe('')
    expect(document.body.style.paddingInlineEnd).toBe('var(--tiao-dock-inset-end)')

    // both are sidebar state: panes come back unnumbered
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
    expect(a.numbers).toBe(false)
    expect(a.element.querySelector('.tiao-folder-index')).toBeNull()
    expect(document.body.style.paddingInlineEnd).toBe('')

    a.dispose()
    b.dispose()
  })

  it('resizes the sidebar by dragging its outer edge and persists the width', () => {
    const pane = new Pane()
    ;(document.querySelector('.tiao-notch-dock') as HTMLButtonElement).click()
    const dock = document.querySelector('.tiao-dock') as HTMLElement
    dock.getBoundingClientRect = () => ({ width: 300, height: 800 }) as DOMRect

    const handle = dock.querySelector('.tiao-dock-resize') as HTMLElement
    const drag = (dx: number) => {
      handle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }))
      handle.dispatchEvent(new MouseEvent('pointermove', { clientX: dx, clientY: 0, buttons: 1 }))
      handle.dispatchEvent(new MouseEvent('pointerup', { clientX: dx, clientY: 0 }))
    }

    drag(90)
    expect(document.documentElement.style.getPropertyValue('--tiao-dock-width')).toBe('390px')
    expect(JSON.parse(localStorage.getItem('tiao:dock')!).width).toBe(390)

    drag(5000)
    expect(document.documentElement.style.getPropertyValue('--tiao-dock-width')).toBe('640px')

    pane.dispose()
    expect(document.documentElement.style.getPropertyValue('--tiao-dock-width')).toBe('')
  })

  it('publishes the sidebar footprint so fixed page chrome can inset itself', () => {
    const pane = new Pane()
    const inset = (edge: 'start' | 'end') =>
      document.documentElement.style.getPropertyValue(`--tiao-dock-inset-${edge}`)
    const docked = () => document.documentElement.classList.contains('tiao-docked')
    expect(docked()).toBe(false)

    const dock = document.querySelector('.tiao-notch-dock') as HTMLButtonElement
    dock.click()
    // the width var keeps it live, so a resize drag needs no extra bookkeeping
    expect(inset('start')).toBe('calc(var(--tiao-dock-width, 300px) + var(--tiao-dock-gap) * 2)')
    expect(inset('end')).toBe('0px')
    expect(docked()).toBe(true)

    // the inset follows the anchor, and folding the sidebar away zeroes it
    ;(document.querySelector('.tiao-dock-gear') as HTMLButtonElement).click()
    const cells = document.querySelectorAll('.tiao-dock .tiao-anchor-sides .tiao-anchor-cell')
    ;(cells[1] as HTMLButtonElement).click()
    expect(inset('start')).toBe('0px')
    expect(inset('end')).toBe('calc(var(--tiao-dock-width, 300px) + var(--tiao-dock-gap) * 2)')

    Pane.toggleAll()
    expect(inset('end')).toBe('0px')
    expect(docked()).toBe(false)
    Pane.toggleAll()
    expect(inset('end')).toBe('calc(var(--tiao-dock-width, 300px) + var(--tiao-dock-gap) * 2)')

    dock.click()
    expect(inset('start')).toBe('')
    expect(inset('end')).toBe('')
    expect(docked()).toBe(false)

    pane.dispose()
  })

  it('insets the page fixed chrome while docked and leaves floating UI alone', async () => {
    const fixed = (css: string) => {
      const el = document.createElement('div')
      el.style.cssText = `position:fixed;${css}`
      document.body.appendChild(el)
      return el
    }
    const navbar = fixed('top:0;left:0;right:0;height:48px')
    const toast = fixed('bottom:16px;right:16px;width:200px')
    const optedOut = fixed('top:0;left:0;right:0')
    optedOut.setAttribute('data-tiao-no-inset', '')
    const inFlow = document.createElement('div')
    document.body.appendChild(inFlow)

    const pane = new Pane()
    const dock = document.querySelector('.tiao-notch-dock') as HTMLButtonElement
    dock.click()
    expect(navbar.hasAttribute('data-tiao-inset')).toBe(true)
    // a corner toast is not what the sidebar covers, and neither is normal flow
    expect(toast.hasAttribute('data-tiao-inset')).toBe(false)
    expect(optedOut.hasAttribute('data-tiao-inset')).toBe(false)
    expect(inFlow.hasAttribute('data-tiao-inset')).toBe(false)
    // tiao's own chrome is positioned against the sidebar, not inset by it
    expect(pane.element.hasAttribute('data-tiao-inset')).toBe(false)

    // chrome the page mounts later still gets picked up in the next frame, before it paints
    const footer = fixed('bottom:0;left:0;right:0;height:32px')
    await Promise.resolve()
    expect(footer.hasAttribute('data-tiao-inset')).toBe(false)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(footer.hasAttribute('data-tiao-inset')).toBe(true)

    dock.click()
    expect(navbar.hasAttribute('data-tiao-inset')).toBe(false)
    expect(footer.hasAttribute('data-tiao-inset')).toBe(false)

    pane.dispose()
    for (const el of [navbar, toast, optedOut, inFlow, footer]) el.remove()
  })

  it('hiding all panes also folds the dock away without losing dock state', () => {
    const pane = new Pane()
    const dock = document.querySelector('.tiao-notch-dock') as HTMLButtonElement
    dock.click()

    Pane.toggleAll()
    expect(document.querySelector('.tiao-dock')?.classList.contains('tiao-hidden')).toBe(true)
    expect(document.body.style.getPropertyValue('padding-inline-start')).toBe('')

    Pane.toggleAll()
    expect(document.querySelector('.tiao-dock')?.classList.contains('tiao-hidden')).toBe(false)
    expect(pane.docked).toBe(true)

    pane.dispose()
  })

  it('persists expanded state per id', () => {
    const pane = new Pane({ id: 'p1' })
    pane.expanded = false
    pane.dispose()
    const revived = new Pane({ id: 'p1' })
    expect(revived.expanded).toBe(false)
    revived.dispose()
  })

  it('injects styles exactly once per document', () => {
    const a = new Pane()
    const b = new Pane()
    expect(document.querySelectorAll('style[data-tiao]')).toHaveLength(1)
    a.dispose()
    b.dispose()
  })

  it('does not inject styles when the stylesheet was imported manually', () => {
    for (const style of document.querySelectorAll('style[data-tiao]')) style.remove()
    const stylesheet = document.createElement('style')
    stylesheet.textContent = ':root { --tiao-styles-loaded: 1; }'
    document.head.append(stylesheet)

    const pane = new Pane()
    expect(document.querySelector('style[data-tiao]')).toBeNull()
    // the motion springs its transitions run on still come from JS
    expect(document.querySelector('style[data-tiao-springs]')?.textContent).toMatch(
      /--tiao-spring-collapse: \d+ms linear\(/,
    )

    pane.dispose()
    stylesheet.remove()
  })

  it('applies theme variables', () => {
    const pane = new Pane({ theme: { accent: 'red', '--tiao-bg': 'blue' } })
    expect(pane.element.style.getPropertyValue('--tiao-accent')).toBe('red')
    expect(pane.element.style.getPropertyValue('--tiao-bg')).toBe('blue')
    pane.dispose()
  })

  it('brings a floating pane to the front on pointerdown', () => {
    const a = new Pane()
    const b = new Pane()
    const zb = Number(b.element.style.zIndex)
    expect(zb).toBeGreaterThan(Number(a.element.style.zIndex))
    a.element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(Number(a.element.style.zIndex)).toBeGreaterThan(zb)
    // already on top: no bump
    const za = Number(a.element.style.zIndex)
    a.element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(Number(a.element.style.zIndex)).toBe(za)
    a.dispose()
    b.dispose()
  })

  it('applies a custom maxHeight as a CSS variable', () => {
    const pane = new Pane({ maxHeight: 320 })
    expect(pane.element.style.getPropertyValue('--tiao-max-height')).toBe('320px')
    pane.dispose()
  })

  it('oklch bindings open the OKLCH gamut picker; hex bindings the HSV picker', () => {
    const params = { a: 'oklch(0.7 0.12 200)', b: '#ff8800' }
    const pane = new Pane()
    pane.addBinding(params, 'a')
    pane.addBinding(params, 'b')
    const pickers = pane.element.querySelectorAll('.tiao-color-picker')
    expect(pickers[0]?.querySelector('.tiao-color-ok')?.classList.contains('tiao-hidden')).toBe(
      false,
    )
    expect(pickers[0]?.querySelector('.tiao-color-sv')?.classList.contains('tiao-hidden')).toBe(
      true,
    )
    expect(pickers[1]?.querySelector('.tiao-color-ok')?.classList.contains('tiao-hidden')).toBe(
      true,
    )
    expect(pickers[1]?.querySelector('.tiao-color-sv')?.classList.contains('tiao-hidden')).toBe(
      false,
    )

    // switching the format dropdown swaps the picker mode
    const select = pickers[1]?.querySelector('.tiao-select') as HTMLSelectElement
    select.value = 'oklch'
    select.dispatchEvent(new Event('change'))
    expect(pickers[1]?.querySelector('.tiao-color-ok')?.classList.contains('tiao-hidden')).toBe(
      false,
    )
    pane.dispose()
  })

  it('defers the OKLCH gamut canvas until its picker opens', () => {
    let planeContexts = 0
    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement) {
        if (this.classList.contains('tiao-ok-canvas')) planeContexts++
        return null
      } as typeof HTMLCanvasElement.prototype.getContext)
    try {
      const pane = new Pane()
      const binding = pane.addBinding({ color: 'oklch(0.7 0.12 200)' }, 'color')
      expect(planeContexts).toBe(0)
      binding.element.querySelector<HTMLButtonElement>('.tiao-color-swatch')?.click()
      expect(planeContexts).toBe(1)
      pane.dispose()
    } finally {
      contextSpy.mockRestore()
    }
  })

  it('clamps free positions and re-clamps on window resize', async () => {
    const pane = new Pane()
    Object.defineProperty(pane.element, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(pane.element, 'offsetHeight', { value: 200, configurable: true })

    // jsdom viewport defaults to 1024x768
    pane.moveTo(5000, -50)
    expect(pane.element.style.left).toBe('724px')
    expect(pane.element.style.top).toBe('0px')

    // shrink the window; the free-positioned pane must move back inside
    pane.element.getBoundingClientRect = () =>
      ({ left: 724, top: 0, width: 300, height: 200 }) as DOMRect
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 600, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    expect(pane.element.style.left).toBe('300px')
    Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true })
    pane.dispose()
  })

  it('resizes via edge handles, clamps, and persists the result', () => {
    const pane = new Pane({ id: 'rsz' })
    pane.element.getBoundingClientRect = () =>
      ({ left: 100, top: 0, width: 280, height: 400 }) as DOMRect

    const drag = (edge: string, dx: number, dy: number) => {
      const handle = pane.element.querySelector(`.tiao-resize-${edge}`) as HTMLElement
      handle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }))
      handle.dispatchEvent(new MouseEvent('pointermove', { clientX: dx, clientY: dy, buttons: 1 }))
      handle.dispatchEvent(new MouseEvent('pointerup', { clientX: dx, clientY: dy }))
    }

    drag('right', 60, 0)
    expect(pane.element.style.width).toBe('340px')

    // dragging the left edge keeps the right edge pinned for free-positioned panes
    pane.moveTo(100, 0)
    drag('left', -40, 0)
    expect(pane.element.style.width).toBe('320px')
    expect(pane.element.style.left).toBe('60px')

    drag('bottom', 0, 100)
    expect(pane.element.style.getPropertyValue('--tiao-max-height')).toBe('500px')

    // width clamps to its maximum
    drag('right', 5000, 0)
    expect(pane.element.style.width).toBe('640px')

    const saved = JSON.parse(localStorage.getItem('tiao:rsz')!)
    expect(saved.w).toBe(640)
    expect(saved.hMax).toBe(500)
    pane.dispose()
  })

  it('restores persisted width and max-height', () => {
    localStorage.setItem('tiao:rsz2', JSON.stringify({ w: 350, hMax: 480 }))
    const pane = new Pane({ id: 'rsz2' })
    expect(pane.element.style.width).toBe('350px')
    expect(pane.element.style.getPropertyValue('--tiao-max-height')).toBe('480px')
    pane.dispose()
  })

  it('packs co-anchored default panes down from the corner with a gap', () => {
    const a = new Pane()
    const b = new Pane()
    packSized([a, b], 280, [200, 150])

    expect(a.element.style.top).toBe('8px')
    expect(a.element.style.right).toBe('8px')
    expect(a.element.style.translate).toBe('')
    expect(b.element.style.top).toBe('8px')
    expect(b.element.style.right).toBe('8px')
    expect(b.element.style.translate).toBe('0px 208px')

    a.dispose()
    b.dispose()
  })

  it('packs panes that share an explicit top-left anchor', () => {
    const a = new Pane({ anchor: 'top-left' })
    const b = new Pane({ anchor: 'top-left' })
    packSized([a, b], 280, [200, 150])

    expect(a.element.style.top).toBe('8px')
    expect(a.element.style.left).toBe('8px')
    expect(a.element.style.translate).toBe('')
    expect(b.element.style.top).toBe('8px')
    expect(b.element.style.left).toBe('8px')
    expect(b.element.style.translate).toBe('0px 208px')

    a.dispose()
    b.dispose()
  })

  it('does not pack panes on different anchors against each other', () => {
    const right = new Pane({ anchor: 'top-right' })
    const left = new Pane({ anchor: 'top-left' })
    packSized([right, left], 280, 200)

    expect(right.element.style.top).toBe('8px')
    expect(right.element.style.right).toBe('8px')
    expect(left.element.style.top).toBe('8px')
    expect(left.element.style.left).toBe('8px')

    right.dispose()
    left.dispose()
  })

  it('reflows the pack when a pane is dragged free', () => {
    const a = new Pane()
    const b = new Pane()
    packSized([a, b], 280, [200, 150])
    b.moveTo(10, 20)

    expect(b.anchor).toBeNull()
    expect(b.element.style.left).toBe('10px')
    expect(a.element.style.top).toBe('8px')
    expect(a.element.style.right).toBe('8px')

    a.dispose()
    b.dispose()
  })

  it('reflows the pack when a sibling is disposed', () => {
    const a = new Pane()
    const b = new Pane()
    packSized([a, b], 280, [200, 150])
    a.dispose()

    expect(b.element.style.top).toBe('8px')
    expect(b.element.style.right).toBe('8px')

    b.dispose()
  })

  it('wraps a packed column inward when it would leave the viewport', () => {
    const a = new Pane()
    const b = new Pane()
    packSized([a, b], 280, 400)

    expect(a.element.style.top).toBe('8px')
    expect(a.element.style.right).toBe('8px')
    expect(a.element.style.translate).toBe('')
    expect(b.element.style.top).toBe('8px')
    expect(b.element.style.right).toBe('8px')
    expect(b.element.style.translate).toBe('-288px 0px')

    a.dispose()
    b.dispose()
  })

  it('restores the floating pack on undock and leaves sidebar order alone', () => {
    const a = new Pane({ title: 'A' })
    const b = new Pane({ title: 'B', order: 1 })
    packSized([a, b], 280, [200, 150])
    const dockBtn = document.querySelector('.tiao-notch-dock') as HTMLButtonElement
    dockBtn.click()

    const titles = [...document.querySelectorAll('.tiao-dock-body .tiao-pane-title')].map(
      (t) => t.textContent,
    )
    expect(titles).toEqual(['A', 'B'])

    dockBtn.click()
    expect(a.element.style.top).toBe('8px')
    expect(a.element.style.right).toBe('8px')
    expect(a.element.style.translate).toBe('')
    expect(b.element.style.top).toBe('8px')
    expect(b.element.style.right).toBe('8px')
    expect(b.element.style.translate).toBe('0px 208px')

    a.dispose()
    b.dispose()
  })

  it('exposes folder nesting depth to CSS for column alignment', () => {
    const pane = new Pane()
    const outer = pane.addFolder({ title: 'outer' })
    const inner = outer.addFolder({ title: 'inner' })
    const rackDepth = (el: Element) =>
      (
        el.querySelector(
          ':scope > .tiao-folder-body > .tiao-folder-clip > .tiao-rack',
        ) as HTMLElement
      ).style.getPropertyValue('--tiao-depth')
    expect(rackDepth(outer.element)).toBe('1')
    expect(rackDepth(inner.element)).toBe('2')
    pane.dispose()
  })

  it('renders a subtle unit label next to graph readouts', () => {
    const params = { time: 1.5 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'time', { readonly: true, view: 'graph', unit: 's' })
    const unit = binding.element.querySelector('.tiao-graph-unit')
    expect(unit?.textContent).toBe('s')
    pane.dispose()
  })

  it('renders graphs full-width with an optional bottom-left label', () => {
    const params = { fps: 60, cpu: 4.2 }
    const pane = new Pane()
    const labeled = pane.addBinding(params, 'fps', {
      readonly: true,
      view: 'graph',
      label: 'FPS',
      unit: 'FPS',
    })
    const plain = pane.addBinding(params, 'cpu', { readonly: true, view: 'graph', unit: 'ms' })
    expect(labeled.element.classList.contains('tiao-row-full')).toBe(true)
    expect(labeled.element.querySelector('.tiao-label')).toBeNull()
    expect(labeled.element.querySelector('.tiao-graph-label')?.textContent).toBe('FPS')
    expect(plain.element.classList.contains('tiao-row-full')).toBe(true)
    expect(plain.element.querySelector('.tiao-graph-label')).toBeNull()
    pane.dispose()
  })

  it('appends the observed value range to graph labels', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const params = { fps: 120 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'fps', {
      readonly: true,
      view: 'graph',
      label: 'FPS',
      format: (v: number) => String(Math.round(v)),
    })
    const labelEl = binding.element.querySelector('.tiao-graph-label')!
    params.fps = 80
    binding.refresh()
    // flat window: no variance across the buffer
    expect(labelEl.textContent).toBe('FPS (No Change)')
    params.fps = 140
    binding.refresh()
    // label text is rewritten at most every 250ms; the latest range lands when the wait ends
    expect(labelEl.textContent).toBe('FPS (No Change)')
    vi.advanceTimersByTime(250)
    expect(labelEl.textContent).toBe('FPS (80-140)')
    pane.dispose()
    vi.useRealTimers()
  })

  it('tracks repeated extrema across graph wraps and flushes only the latest text', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const value = new Value(0)
    const dispose: (() => void)[] = []
    const graph = createGraph({
      value,
      options: { label: 'FPS', min: 0, max: 100, bufferSize: 3 },
      onDispose: (fn) => dispose.push(fn),
    })
    const label = graph.querySelector('.tiao-graph-label')
    const number = graph.querySelector('.tiao-graph-number')
    const sample = (v: number) => value.set(v, { sample: true })
    try {
      for (const v of [2, 2, 8, 5]) sample(v)
      vi.advanceTimersByTime(249)
      expect(number?.textContent).toBe('2')
      expect(label?.textContent).toBe('FPS (No Change)')
      vi.advanceTimersByTime(1)
      expect(number?.textContent).toBe('5')
      expect(label?.textContent).toBe('FPS (2-8)')
      sample(7)
      sample(NaN)
      vi.advanceTimersByTime(250)
      expect(number?.textContent).toBe('NaN')
      expect(label?.textContent).toBe('FPS (5-8)')
      sample(6)
      vi.advanceTimersByTime(250)
      expect(label?.textContent).toBe('FPS (5-7)')
    } finally {
      for (const fn of dispose) fn()
      vi.useRealTimers()
    }
  })

  it('resolves graph paint once per theme, not on every draw', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const context = graphContext()
    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          const contentRect = { width: 100, height: 40 } as DOMRectReadOnly
          this.callback(
            [{ target, contentRect } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          )
        }
        disconnect() {}
        unobserve() {}
      },
    )
    let frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const params = { fps: 0 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'fps', { readonly: true, view: 'graph', max: 100 })
    const styleSpy = vi.spyOn(window, 'getComputedStyle')
    const sample = (fps: number) => {
      params.fps = fps
      binding.refresh()
      const queued = frames
      frames = []
      for (const cb of queued) cb(0)
      vi.advanceTimersByTime(50)
    }
    sample(10)
    sample(20)
    sample(30)
    const graphReads = () =>
      styleSpy.mock.calls.filter(([el]) => el.classList.contains('tiao-graph')).length
    expect(context.stroke).toHaveBeenCalledTimes(3)
    expect(graphReads()).toBe(1)
    pane.theme = pane.theme === 'light' ? 'dark' : 'light'
    sample(40)
    expect(graphReads()).toBe(2)

    pane.dispose()
    styleSpy.mockRestore()
    contextSpy.mockRestore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('plots finite samples against zero and keeps the newest sample at the right edge', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const rect = {
      left: 0,
      right: 100,
      top: 0,
      bottom: 40,
      width: 100,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }
    const fills: { alpha: number }[] = []
    const context = graphContext()
    context.fill.mockImplementation(() => fills.push({ alpha: context.globalAlpha }))
    const { moveTo, arc } = context
    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D)
    let raf: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      raf = cb
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const flushDraw = () => {
      const cb = raf
      raf = undefined
      cb?.(0)
    }
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          this.callback(
            [{ target, contentRect: rect } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          )
        }
        disconnect() {}
        unobserve() {}
      },
    )

    const params = { fps: 0 }
    const pane = new Pane({ theme: { '--tiao-graph-accent': '#123456' } })
    const binding = pane.addBinding(params, 'fps', {
      readonly: true,
      view: 'graph',
      max: 100,
      bufferSize: 4,
    })
    params.fps = 25
    binding.refresh()
    params.fps = 50
    binding.refresh()
    flushDraw()

    // the plot leaves room for the line and the newest sample's dot along the
    // top and right: four samples span the 97.375px left, two the rightmost third
    const inset = 2 + 1.25 / 2
    const right = 100 - inset
    const yAt = (v: number) => inset + (1 - v / 100) * (40 - 1.25 / 2 - inset)
    expect(moveTo).toHaveBeenLastCalledWith(right - right / 3, yAt(25))
    expect(arc).toHaveBeenLastCalledWith(right, yAt(50), 2, 0, 2 * Math.PI)
    expect(context.stroke).toHaveBeenCalledTimes(1)

    const onChange = vi.fn()
    binding.on('change', onChange)
    binding.value.set(50, { source: 'monitor', sample: true })
    // redraws are at most every 50ms
    flushDraw()
    expect(context.stroke).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(50)
    flushDraw()
    expect(moveTo).toHaveBeenLastCalledWith(right - (2 * right) / 3, yAt(25))
    expect(context.stroke).toHaveBeenCalledTimes(2)
    // each draw fills the area at the fill opacity, then the dot solid
    expect(fills.map((f) => f.alpha)).toEqual([0.28, 1, 0.28, 1])
    expect(onChange).not.toHaveBeenCalled()

    pane.dispose()
    contextSpy.mockRestore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('renders button groups as equal siblings with independent callbacks', () => {
    const pane = new Pane()
    const onHalf = vi.fn()
    const onFull = vi.fn()
    const group = pane.addButtonGroup({
      label: 'zoom',
      buttons: { '0.5x': onHalf, '1x': onFull },
    })
    const buttons = group.element.querySelectorAll<HTMLButtonElement>('.tiao-btngroup .tiao-button')
    expect(buttons).toHaveLength(2)
    expect(group.element.querySelector('.tiao-label')?.textContent).toBe('zoom')
    buttons[0]!.click()
    expect(onHalf).toHaveBeenCalledTimes(1)
    expect(onFull).not.toHaveBeenCalled()

    group.disabled = true
    buttons[1]!.click()
    expect(onFull).not.toHaveBeenCalled()
    pane.dispose()
  })

  it('unlabeled button groups take the full row', () => {
    const pane = new Pane()
    const group = pane.addButtonGroup({ buttons: { a: () => {}, b: () => {} } })
    expect(group.element.classList.contains('tiao-row-full')).toBe(true)
    pane.dispose()
  })

  it('search icon toggles the filter row and filters bindings by label', () => {
    const params = { speed: 1, color: '#fff', gravity: 9.8 }
    const pane = new Pane()
    const speed = pane.addBinding(params, 'speed')
    const color = pane.addBinding(params, 'color')
    const folder = pane.addFolder({ title: 'Physics', expanded: false })
    const gravity = folder.addBinding(params, 'gravity')

    const searchBtn = pane.element.querySelector('.tiao-pane-search') as HTMLButtonElement
    const searchbar = pane.element.querySelector('.tiao-searchbar') as HTMLElement
    // the closed row has zero height; inert keeps Tab from landing in it
    expect(searchbar.hasAttribute('inert')).toBe(true)
    searchBtn.click()
    expect(pane.searchOpen).toBe(true)
    expect(searchbar.hasAttribute('inert')).toBe(false)
    const input = pane.element.querySelector('.tiao-search-input') as HTMLInputElement

    input.value = 'grav'
    input.dispatchEvent(new Event('input'))
    expect(speed.element.classList.contains('tiao-search-miss')).toBe(true)
    expect(color.element.classList.contains('tiao-search-miss')).toBe(true)
    expect(gravity.element.classList.contains('tiao-search-miss')).toBe(false)
    // the collapsed folder holding the match is forced open
    expect(folder.element.classList.contains('tiao-search-miss')).toBe(false)
    expect(folder.element.classList.contains('tiao-search-open')).toBe(true)

    // a folder title match keeps its whole subtree visible
    input.value = 'physics'
    input.dispatchEvent(new Event('input'))
    expect(folder.element.classList.contains('tiao-search-miss')).toBe(false)
    expect(gravity.element.classList.contains('tiao-search-miss')).toBe(false)
    expect(speed.element.classList.contains('tiao-search-miss')).toBe(true)

    // closing the search clears the filter
    pane.searchOpen = false
    expect(speed.element.classList.contains('tiao-search-miss')).toBe(false)
    expect(folder.element.classList.contains('tiao-search-open')).toBe(false)
    expect(input.value).toBe('')
    expect(searchbar.hasAttribute('inert')).toBe(true)
    pane.dispose()
  })

  it('folder headers lead with the caret and have no index counter', () => {
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'Section' })
    const header = folder.element.querySelector('.tiao-folder-header')!
    expect(header.firstElementChild?.classList.contains('tiao-icon-chevron')).toBe(true)
    expect(header.querySelector('.tiao-folder-index')).toBeNull()
    pane.dispose()
  })

  it('folders accept a color that tints title, caret, and depth line', () => {
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'Tinted', color: '#fb923c' })
    expect(folder.element.classList.contains('tiao-folder-colored')).toBe(true)
    expect(folder.element.style.getPropertyValue('--tiao-folder-color')).toBe('#fb923c')
    const plain = pane.addFolder({ title: 'Plain' })
    expect(plain.element.classList.contains('tiao-folder-colored')).toBe(false)
    pane.dispose()
  })

  it('clicking the depth line collapses the folder; static folders ignore it', () => {
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'Collapsible' })
    const line = folder.element.querySelector('.tiao-folder-line') as HTMLButtonElement
    expect(folder.expanded).toBe(true)
    line.click()
    expect(folder.expanded).toBe(false)

    const fixed = pane.addFolder({ title: 'Fixed', collapsible: false })
    const fixedLine = fixed.element.querySelector('.tiao-folder-line') as HTMLButtonElement
    fixedLine.click()
    expect(fixed.expanded).toBe(true)
    // the caret stays visible on static folders
    expect(fixed.element.querySelector('.tiao-folder-header .tiao-icon-chevron')).not.toBeNull()
    pane.dispose()
  })

  it('collapsed folders keep nested controls out of the tab order', () => {
    const params = { speed: 1 }
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'Motion', expanded: false })
    folder.addBinding(params, 'speed')
    const body = folder.element.querySelector('.tiao-folder-body') as HTMLElement
    expect(body.hasAttribute('inert')).toBe(true)
    expect(body.getAttribute('aria-hidden')).toBe('true')

    folder.expanded = true
    expect(body.hasAttribute('inert')).toBe(false)
    expect(body.getAttribute('aria-hidden')).toBe('false')
    pane.dispose()
  })

  it('search-open folders lift inert so hits stay keyboard-reachable', () => {
    const params = { speed: 1 }
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'Motion', expanded: false })
    folder.addBinding(params, 'speed')
    pane.filter('speed')
    const body = folder.element.querySelector('.tiao-folder-body') as HTMLElement
    expect(folder.element.classList.contains('tiao-search-open')).toBe(true)
    expect(body.hasAttribute('inert')).toBe(false)
    pane.dispose()
  })

  it('tab groups are folders headed by their page titles', () => {
    const params = { speed: 1, note: 'hi' }
    const pane = new Pane()
    const tab = pane.addTab({ pages: [{ title: 'Motion' }, { title: 'Monitor' }] })
    tab.pages[0]!.addBinding(params, 'speed')
    const look = tab.pages[1]!.addFolder({ title: 'Look' })
    look.addBinding(params, 'note')
    const [motion, monitor] = tab.element.querySelectorAll<HTMLButtonElement>('.tiao-tab-title')
    const body = tab.element.querySelector('.tiao-folder-body') as HTMLElement
    const pageShown = (i: number) => tab.pages[i]!.element.classList.contains('tiao-selected')
    expect(tab.element.classList.contains('tiao-folder')).toBe(true)
    expect(motion!.getAttribute('aria-selected')).toBe('true')
    expect(pageShown(0)).toBe(true)
    // pages indent like a folder body, and folders inside them one more
    expect(tab.pages[0]!.rack.style.getPropertyValue('--tiao-depth')).toBe('1')
    expect(look.rack.style.getPropertyValue('--tiao-depth')).toBe('2')

    monitor!.click()
    expect(tab.selectedIndex).toBe(1)
    expect(pageShown(1) && !pageShown(0)).toBe(true)

    // the open page's title folds the group, like a folder header
    monitor!.click()
    expect(tab.expanded).toBe(false)
    expect(body.hasAttribute('inert')).toBe(true)
    // another title picks its page and opens it
    motion!.click()
    expect(tab.selectedIndex).toBe(0)
    expect(tab.expanded).toBe(true)

    // the depth line and the caret toggle it without changing the page
    tab.element
      .querySelector<HTMLButtonElement>(':scope > .tiao-folder-body > .tiao-folder-line')!
      .click()
    expect(tab.expanded).toBe(false)
    tab.element.querySelector<HTMLButtonElement>('.tiao-tab-caret')!.click()
    expect(tab.expanded).toBe(true)
    expect(tab.selectedIndex).toBe(0)

    // search opens a folded group holding a hit
    tab.expanded = false
    pane.filter('speed')
    expect(tab.element.classList.contains('tiao-search-open')).toBe(true)
    expect(body.hasAttribute('inert')).toBe(false)
    pane.dispose()
  })

  it('collapsible: false folders stay expanded and ignore header clicks', () => {
    const pane = new Pane()
    const folder = pane.addFolder({ title: 'Fixed', collapsible: false })
    expect(folder.element.classList.contains('tiao-folder-static')).toBe(true)
    expect(folder.expanded).toBe(true)
    folder.element.querySelector<HTMLButtonElement>('.tiao-folder-header')?.click()
    folder.expanded = false
    expect(folder.expanded).toBe(true)
    pane.dispose()
  })

  it('clicking a row label activates its control', () => {
    const params = { label: 'hi', tint: '#ff8800', on: false }
    const pane = new Pane()
    pane.addBinding(params, 'label')
    pane.addBinding(params, 'tint')
    pane.addBinding(params, 'on')
    const rows = pane.element.querySelectorAll('.tiao-row')

    rows[0]?.querySelector('.tiao-label')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).toBe(pane.element.querySelector('.tiao-text-input'))

    rows[1]?.querySelector('.tiao-label')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(pane.element.querySelector('.tiao-color-picker.tiao-open')).not.toBeNull()

    rows[2]?.querySelector('.tiao-label')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(params.on).toBe(true)
    pane.dispose()
  })

  it('clicking the empty control column activates short controls once', () => {
    const params = { on: false }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'on')
    const control = binding.element.querySelector('.tiao-control') as HTMLElement
    const button = binding.element.querySelector('.tiao-check') as HTMLButtonElement

    control.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(params.on).toBe(true)

    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(params.on).toBe(false)
    pane.dispose()
  })

  it('arrow keys nudge number inputs by step, with shift×10 and alt÷10', () => {
    const params = { seed: 10 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'seed', { step: 1 })
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement

    // highlighted (edit) mode
    input.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }))
    input.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }))
    expect(input.readOnly).toBe(false)

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(params.seed).toBe(11)
    expect(input.value).toBe('11')
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(input.value.length)

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
    )
    expect(params.seed).toBe(1)

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
    )
    expect(params.seed).toBe(1.1)

    // read-only scrub mode still nudges
    input.dispatchEvent(new FocusEvent('blur'))
    expect(input.readOnly).toBe(true)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(params.seed).toBe(2.1)
    pane.dispose()
  })

  it('outside pointerdown blurs and deselects number inputs without typing', () => {
    const params = { seed: 12 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'seed')
    const label = binding.element.querySelector('.tiao-label') as HTMLElement
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement

    label.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).toBe(input)
    expect(input.readOnly).toBe(false)

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(document.activeElement).not.toBe(input)
    expect(input.readOnly).toBe(true)
    expect(input.selectionStart).toBe(input.value.length)
    expect(input.selectionEnd).toBe(input.value.length)
    pane.dispose()
  })

  it('outside pointerdown blurs and deselects number inputs after clicking the value', () => {
    const params = { seed: 42 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'seed')
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement

    input.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }))
    input.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }))
    expect(document.activeElement).toBe(input)
    expect(input.readOnly).toBe(false)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(input.value.length)

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(document.activeElement).not.toBe(input)
    expect(input.readOnly).toBe(true)
    expect(input.selectionStart).toBe(input.value.length)
    expect(input.selectionEnd).toBe(input.value.length)
    pane.dispose()
  })

  it('listens for outside presses on the document only while one of its inputs has focus', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const pointerdowns = (spy: typeof add) =>
      spy.mock.calls.filter(([type]) => type === 'pointerdown').length
    const pane = new Pane({ container })
    const binding = pane.addBinding({ name: 'tiao' }, 'name')
    expect(pointerdowns(add)).toBe(0)

    const input = binding.element.querySelector('input') as HTMLInputElement
    input.focus()
    expect(pointerdowns(add)).toBe(1)
    input.blur()
    expect(pointerdowns(remove)).toBe(1)
    pane.dispose()
    add.mockRestore()
    remove.mockRestore()
  })

  it('shows a scrubber guide and tooltip while dragging, without selecting the input', () => {
    const params = { seed: 42 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'seed')
    const scrub = binding.element.querySelector('.tiao-scrub') as HTMLElement
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement
    const grip = binding.element.querySelector('.tiao-scrub-grip') as HTMLElement

    grip.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0, bubbles: true }),
    )
    grip.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 12, clientY: 0, bubbles: true, buttons: 1 }),
    )
    expect(scrub.classList.contains('tiao-scrub-dragging')).toBe(true)
    const overlay = document.querySelector('.tiao-scrub-overlay') as HTMLElement
    expect(overlay).not.toBeNull()
    expect(overlay.querySelector('.tiao-scrub-tooltip')?.textContent).toBe(String(params.seed))
    expect(input.readOnly).toBe(true)
    expect(input.selectionStart).toBe(input.selectionEnd)
    expect(document.activeElement).not.toBe(input)

    grip.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 12, clientY: 0, bubbles: true }),
    )
    expect(document.querySelector('.tiao-scrub-overlay')).toBeNull()
    expect(scrub.classList.contains('tiao-scrub-dragging')).toBe(false)
    pane.dispose()
  })

  it('starting a scrub on another binding finishes the previous drag overlay', () => {
    const params = { a: 1, b: 2 }
    const pane = new Pane()
    const a = pane.addBinding(params, 'a')
    const b = pane.addBinding(params, 'b')
    const gripA = a.element.querySelector('.tiao-scrub-grip') as HTMLElement
    const gripB = b.element.querySelector('.tiao-scrub-grip') as HTMLElement
    const scrubA = a.element.querySelector('.tiao-scrub') as HTMLElement

    gripA.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0, bubbles: true }),
    )
    gripA.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 16, clientY: 0, bubbles: true, buttons: 1 }),
    )
    expect(scrubA.classList.contains('tiao-scrub-dragging')).toBe(true)
    expect(document.querySelectorAll('.tiao-scrub-overlay')).toHaveLength(1)

    // click another scrubber without pointerup on the first — must not leave a stuck overlay
    gripB.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0, bubbles: true }),
    )
    expect(scrubA.classList.contains('tiao-scrub-dragging')).toBe(false)
    expect(document.querySelectorAll('.tiao-scrub-overlay')).toHaveLength(0)

    gripB.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 20, clientY: 0, bubbles: true, buttons: 1 }),
    )
    expect(document.querySelectorAll('.tiao-scrub-overlay')).toHaveLength(1)
    gripB.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 20, clientY: 0, bubbles: true }),
    )
    expect(document.querySelector('.tiao-scrub-overlay')).toBeNull()
    pane.dispose()
  })

  it('switching number slider tracks without pointerup drives the second binding', () => {
    const params = { gain: 0.2, threshold: 0.8 }
    const pane = new Pane()
    const gain = pane.addBinding(params, 'gain', { min: 0, max: 1, step: 0.01 })
    const threshold = pane.addBinding(params, 'threshold', { min: 0, max: 1, step: 0.01 })
    const trackA = gain.element.querySelector('.tiao-slider') as HTMLElement
    const trackB = threshold.element.querySelector('.tiao-slider') as HTMLElement
    const rect = {
      left: 0,
      right: 100,
      top: 0,
      bottom: 20,
      width: 100,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }
    vi.spyOn(trackA, 'getBoundingClientRect').mockReturnValue(rect)
    vi.spyOn(trackB, 'getBoundingClientRect').mockReturnValue(rect)

    trackA.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 20, clientY: 10, bubbles: true }),
    )
    trackA.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 40, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.gain).toBe(0.4)

    // no pointerup — click/drag the other track; prior drag must end first
    trackB.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }),
    )
    expect(params.threshold).toBe(0.1)
    trackB.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 70, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.threshold).toBe(0.7)
    expect(params.gain).toBe(0.4)
    trackB.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 70, clientY: 10, bubbles: true }),
    )

    // after a completed drag, clicking the filled track of another slider still works
    trackA.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 30, clientY: 10, bubbles: true }),
    )
    expect(params.gain).toBe(0.3)
    trackA.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 55, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.gain).toBe(0.55)
    trackA.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 55, clientY: 10, bubbles: true }),
    )
    pane.dispose()
  })

  it('button click then slider drag continues to move', () => {
    const params = { speed: 1 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'speed', { min: 0, max: 4, step: 0.01 })
    pane.addButtonGroup({
      label: 'presets',
      buttons: {
        '0.5x': () => {
          params.speed = 0.5
          binding.refresh()
        },
      },
    })
    const btn = pane.element.querySelector('.tiao-button') as HTMLButtonElement
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement
    const rect = {
      left: 0,
      right: 100,
      top: 0,
      bottom: 20,
      width: 100,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(rect)

    btn.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 5, clientY: 5, bubbles: true }),
    )
    btn.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 5, clientY: 5, bubbles: true }),
    )
    btn.click()
    expect(params.speed).toBe(0.5)

    track.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(params.speed).toBe(1)
    // a buttons:0 move before any pressed move must not kill the drag
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 26, clientY: 10, bubbles: true, buttons: 0 }),
    )
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 50, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.speed).toBe(2)
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 75, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.speed).toBe(3)
    track.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 75, clientY: 10, bubbles: true }),
    )
    pane.dispose()
  })

  it('an element blur during a drag does not end it, a window blur does', () => {
    const params = { speed: 1 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'speed', { min: 0, max: 4, step: 0.01 })
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement
    const rect = {
      left: 0,
      right: 100,
      top: 0,
      bottom: 20,
      width: 100,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(rect)

    track.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(params.speed).toBe(1)
    // focus moving off another control fires blur on that element; the event
    // passes window in the capture phase and must not kill the fresh drag
    // (this is what froze "drag count, then drag size" and pane→pane drags)
    track.dispatchEvent(new FocusEvent('blur'))
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 50, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.speed).toBe(2)

    // an actual window blur (target = window) still finishes the drag
    window.dispatchEvent(new FocusEvent('blur'))
    track.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 75, clientY: 10, bubbles: true, buttons: 1 }),
    )
    expect(params.speed).toBe(2)
    pane.dispose()
  })

  it('holds the ew-resize cursor page-wide during track drags and row long-press scrubs', () => {
    vi.useFakeTimers()
    const params = { speed: 1 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'speed', { min: 0, max: 4, step: 0.01 })
    const track = binding.element.querySelector('.tiao-slider') as HTMLElement
    const label = binding.element.querySelector('.tiao-label') as HTMLElement
    const layer = () => document.querySelector('.tiao-cursor-layer')

    track.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(layer()).not.toBeNull()
    track.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(layer()).toBeNull()

    // long-press on the label: cursor engages when the hold fires, before any move
    label.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(layer()).toBeNull()
    vi.advanceTimersByTime(200)
    expect(layer()).not.toBeNull()
    label.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
    )
    expect(layer()).toBeNull()
    pane.dispose()
    vi.useRealTimers()
  })

  it('the drag cursor layer clears itself if a drag never cleaned it up', () => {
    // e.g. an app change handler threw between engaging the cursor and starting the drag
    setEwCursor(document.body, true)
    const layer = document.querySelector('.tiao-cursor-layer') as HTMLElement
    expect(layer).not.toBeNull()
    // the release lands on the layer itself, since it covers the page
    layer.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }))
    expect(document.querySelector('.tiao-cursor-layer')).toBeNull()
  })

  it('point axis grips scrub without selecting neighboring fields', () => {
    const params = { pos: { x: 1, y: 2, z: 3 } }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'pos')
    const grips = binding.element.querySelectorAll('.tiao-scrub-grip')
    const inputs = binding.element.querySelectorAll('.tiao-num-input')
    expect(grips).toHaveLength(3)

    const grip = grips[1] as HTMLElement
    const input = inputs[1] as HTMLInputElement
    grip.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0, bubbles: true }),
    )
    grip.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 20, clientY: 0, bubbles: true, buttons: 1 }),
    )
    expect((grip.parentElement as HTMLElement).classList.contains('tiao-scrub-dragging')).toBe(true)
    expect(document.querySelector('.tiao-scrub-overlay')).not.toBeNull()
    expect(input.readOnly).toBe(true)
    expect(document.activeElement).not.toBe(input)
    expect(params.pos.y).not.toBe(2)

    grip.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 20, clientY: 0, bubbles: true }),
    )
    expect(document.querySelector('.tiao-scrub-overlay')).toBeNull()
    pane.dispose()
  })

  it('number input blur collapses the highlighted value selection', () => {
    const params = { seed: 42 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'seed')
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement

    input.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }))
    input.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }))
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(input.value.length)

    input.dispatchEvent(new FocusEvent('blur'))
    expect(input.readOnly).toBe(true)
    expect(input.selectionStart).toBe(input.value.length)
    expect(input.selectionEnd).toBe(input.value.length)
    pane.dispose()
  })

  it('clicking another row in the same pane blurs the active input and activates that row', () => {
    const params = { seed: 12, on: false }
    const pane = new Pane()
    const seed = pane.addBinding(params, 'seed')
    const on = pane.addBinding(params, 'on')
    const seedLabel = seed.element.querySelector('.tiao-label') as HTMLElement
    const seedInput = seed.element.querySelector('.tiao-num-input') as HTMLInputElement
    const onLabel = on.element.querySelector('.tiao-label') as HTMLElement

    seedLabel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).toBe(seedInput)

    onLabel.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    onLabel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).not.toBe(seedInput)
    expect(seedInput.readOnly).toBe(true)
    expect(params.on).toBe(true)
    pane.dispose()
  })

  it('clicking the active input row outside the input deselects without reactivating it', () => {
    const params = { seed: 12 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'seed')
    const label = binding.element.querySelector('.tiao-label') as HTMLElement
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement

    label.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).toBe(input)

    label.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    label.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).not.toBe(input)
    expect(input.readOnly).toBe(true)
    pane.dispose()
  })

  it('only oklab bindings get the OKLAB dropdown entry', () => {
    const params = { a: '#ff8800', b: 'oklab(0.7 0.05 -0.05)' }
    const pane = new Pane()
    pane.addBinding(params, 'a')
    pane.addBinding(params, 'b')
    const selects = pane.element.querySelectorAll('.tiao-color-mode .tiao-select')
    const values = (s: Element) => [...s.querySelectorAll('option')].map((o) => o.value)
    expect(values(selects[0]!)).toEqual(['hex', 'rgb', 'hsl', 'oklch'])
    expect(values(selects[1]!)).toEqual(['hex', 'rgb', 'hsl', 'oklch', 'oklab'])
    pane.dispose()
  })

  it('color picker popup has a format dropdown that switches the text field', () => {
    const params = { tint: '#ff8800' }
    const pane = new Pane()
    pane.addBinding(params, 'tint')
    const select = pane.element.querySelector('.tiao-color-mode .tiao-select') as HTMLSelectElement
    const text = pane.element.querySelector('.tiao-color-mode .tiao-color-text') as HTMLInputElement
    expect(select.value).toBe('hex')
    expect(text.value).toBe('#ff8800')
    select.value = 'rgb'
    select.dispatchEvent(new Event('change'))
    expect(text.value).toBe('rgb(255, 136, 0)')
    pane.dispose()
  })

  it('clicking anywhere on the titlebar collapses, except the gear', () => {
    const pane = new Pane()
    const titlebar = pane.element.querySelector('.tiao-titlebar') as HTMLElement
    expect(pane.expanded).toBe(true)
    titlebar.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(pane.expanded).toBe(false)

    const gear = pane.element.querySelector('.tiao-pane-gear') as HTMLButtonElement
    gear.click()
    // gear toggles the menu, not the collapse state
    expect(pane.expanded).toBe(false)
    expect(pane.element.querySelector('.tiao-pane-menu.tiao-open')).not.toBeNull()
    pane.dispose()
  })

  it('dragging the titlebar does not toggle expanded', () => {
    const pane = new Pane()
    const titlebar = pane.element.querySelector('.tiao-titlebar') as HTMLElement
    expect(pane.expanded).toBe(true)

    titlebar.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }),
    )
    // move past the drag threshold, then release — browsers still fire click after this
    document.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 40, clientY: 10, bubbles: true, buttons: 1 }),
    )
    document.dispatchEvent(
      new MouseEvent('pointerup', { button: 0, clientX: 40, clientY: 10, bubbles: true }),
    )
    titlebar.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(pane.expanded).toBe(true)

    // a subsequent plain click still collapses
    titlebar.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(pane.expanded).toBe(false)
    pane.dispose()
  })

  it('an inline pane drags only when asked, and stays inside its container', () => {
    const dragTitlebar = (pane: Pane, dx: number, dy: number) => {
      const titlebar = pane.element.querySelector('.tiao-titlebar') as HTMLElement
      titlebar.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0, bubbles: true }),
      )
      document.dispatchEvent(
        new MouseEvent('pointermove', { clientX: dx, clientY: dy, bubbles: true, buttons: 1 }),
      )
      document.dispatchEvent(
        new MouseEvent('pointerup', { button: 0, clientX: dx, clientY: dy, bubbles: true }),
      )
    }
    const container = document.createElement('div')
    document.body.append(container)
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 }) as DOMRect

    const fixed = new Pane({ container })
    expect(fixed.draggable).toBe(false)
    dragTitlebar(fixed, 50, 50)
    expect(fixed.element.style.translate).toBe('')
    fixed.dispose()

    const pane = new Pane({ container, draggable: true })
    // laid out at (60, 50), plus wherever the drag has shifted it
    pane.element.getBoundingClientRect = () => {
      const shift = pane.element.style.translate || '0px 0px'
      const [x = 0, y = 0] = shift.split(' ').map(Number.parseFloat)
      return { left: 60 + x, top: 50 + y, right: 340 + x, bottom: 250 + y } as DOMRect
    }
    expect(pane.element.classList.contains('tiao-draggable')).toBe(true)
    dragTitlebar(pane, 30, -20)
    expect(pane.element.style.translate).toBe('30px -20px')
    // a long drag stops at the container's edge
    dragTitlebar(pane, 500, 500)
    expect(pane.element.style.translate).toBe('60px 50px')
    expect(pane.expanded).toBe(true)
    pane.dispose()
    container.remove()
  })

  it('gear opens the settings menu with a draggable toggle and 9 anchor cells', () => {
    const pane = new Pane()
    const gear = pane.element.querySelector('.tiao-pane-gear') as HTMLButtonElement
    gear.click()
    const menu = pane.element.querySelector('.tiao-pane-menu.tiao-open')!
    expect(menu).not.toBeNull()
    // no title bar on the settings menu
    expect(menu.querySelector('.tiao-pane-menu-title')).toBeNull()
    expect(menu.querySelectorAll('.tiao-anchor-cell')).toHaveLength(9)

    const dragToggle = menu.querySelector('.tiao-check') as HTMLButtonElement
    expect(pane.draggable).toBe(true)
    dragToggle.click()
    expect(pane.draggable).toBe(false)
    pane.dispose()
  })

  it('right-click opens the menu; anchor buttons re-anchor the pane', () => {
    const pane = new Pane({ id: 'anchored' })
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const menu = pane.element.querySelector('.tiao-pane-menu.tiao-open')!
    expect(menu).not.toBeNull()

    const bottomCenter = menu.querySelectorAll('.tiao-anchor-cell')[7] as HTMLButtonElement
    expect(bottomCenter.title).toBe('bottom center')
    // an odd width must still land on a whole pixel: (1024 - 241) / 2 = 391.5
    Object.defineProperty(pane.element, 'offsetWidth', { value: 241, configurable: true })
    bottomCenter.click()
    expect(pane.anchor).toBe('bottom-center')
    expect(pane.element.style.left).toBe(`${Math.round((innerWidth - 241) / 2)}px`)
    expect(pane.element.style.transform).toBe('none')
    pane.dispose()

    // anchor persists per pane id
    const revived = new Pane({ id: 'anchored' })
    expect(revived.anchor).toBe('bottom-center')
    revived.dispose()
  })

  it('supports the center anchor from the middle grid cell', () => {
    const pane = new Pane()
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const menu = pane.element.querySelector('.tiao-pane-menu.tiao-open')!
    const center = menu.querySelectorAll('.tiao-anchor-cell')[4] as HTMLButtonElement
    expect(center.title).toBe('center')
    Object.defineProperty(pane.element, 'offsetWidth', { value: 240, configurable: true })
    Object.defineProperty(pane.element, 'offsetHeight', { value: 101, configurable: true })
    center.click()
    expect(pane.anchor).toBe('center')
    expect(pane.element.style.left).toBe(`${(innerWidth - 240) / 2}px`)
    expect(pane.element.style.top).toBe(`${Math.round((innerHeight - 101) / 2)}px`)
    expect(pane.element.style.transform).toBe('none')
    pane.dispose()
  })

  it('menu theme select switches themes and persists per pane id', () => {
    const pane = new Pane({ id: 'themed' })
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const menu = pane.element.querySelector('.tiao-pane-menu.tiao-open')!
    // the settings menu is a real embedded pane, so theme is a select binding
    const select = menuRow(menu, 'Theme').querySelector('.tiao-select') as HTMLSelectElement
    expect(pane.theme).toBe('dark')
    expect(pane.element.classList.contains('tiao-theme-dark')).toBe(true)
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'System',
      'Dark',
      'Light',
      'Solarized',
      'Nord',
      'Catppuccin',
    ])

    selectOption(select, 'Light')
    expect(pane.theme).toBe('light')
    expect(pane.element.classList.contains('tiao-theme-dark')).toBe(false)

    selectOption(select, 'Solarized')
    expect(pane.theme).toBe('solarized')
    expect(pane.element.classList.contains('tiao-theme-solarized')).toBe(true)

    selectOption(select, 'Nord')
    expect(pane.theme).toBe('nord')
    expect(pane.element.classList.contains('tiao-theme-nord')).toBe(true)

    selectOption(select, 'Catppuccin')
    expect(pane.theme).toBe('catppuccin')
    expect(pane.element.classList.contains('tiao-theme-catppuccin')).toBe(true)
    pane.dispose()

    const revived = new Pane({ id: 'themed' })
    expect(revived.theme).toBe('catppuccin')
    revived.dispose()
  })

  it('system theme follows prefers-color-scheme and updates when it changes', () => {
    const listeners = new Set<(ev: { matches: boolean }) => void>()
    let dark = true
    window.matchMedia = ((query: string) => {
      if (!query.includes('prefers-color-scheme')) {
        return {
          matches: false,
          media: query,
          addEventListener() {},
          removeEventListener() {},
        } as unknown as MediaQueryList
      }
      return {
        get matches() {
          return dark
        },
        media: query,
        addEventListener(_type: string, fn: (ev: { matches: boolean }) => void) {
          listeners.add(fn)
        },
        removeEventListener(_type: string, fn: (ev: { matches: boolean }) => void) {
          listeners.delete(fn)
        },
      } as unknown as MediaQueryList
    }) as typeof window.matchMedia

    const pane = new Pane({ id: 'sys-theme' })
    pane.theme = 'system'
    expect(pane.theme).toBe('system')
    expect(pane.element.dataset.tiaoTheme).toBe('system')
    expect(pane.element.classList.contains('tiao-theme-dark')).toBe(true)

    dark = false
    for (const fn of listeners) fn({ matches: false })
    expect(pane.theme).toBe('system')
    expect(pane.element.classList.contains('tiao-theme-dark')).toBe(false)

    dark = true
    for (const fn of listeners) fn({ matches: true })
    expect(pane.element.classList.contains('tiao-theme-dark')).toBe(true)

    // preference persists as system, not the resolved light/dark
    pane.dispose()
    const revived = new Pane({ id: 'sys-theme' })
    expect(revived.theme).toBe('system')
    expect(JSON.parse(localStorage.getItem('tiao:sys-theme')!).theme).toBe('system')
    revived.dispose()
  })

  it('menu style tabs switch kiki style and persist per pane id', () => {
    const pane = new Pane({ id: 'styled' })
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const menu = pane.element.querySelector('.tiao-pane-menu.tiao-open')!
    const kiki = [...menu.querySelectorAll('.tiao-tab-button')].find(
      (b) => b.textContent === 'Kiki',
    ) as HTMLButtonElement
    expect(pane.style).toBe('bouba')
    expect(pane.element.classList.contains('tiao-style-kiki')).toBe(false)

    kiki.click()
    expect(pane.style).toBe('kiki')
    expect(pane.element.classList.contains('tiao-style-kiki')).toBe(true)
    pane.dispose()

    const revived = new Pane({ id: 'styled' })
    expect(revived.style).toBe('kiki')
    expect(revived.element.classList.contains('tiao-style-kiki')).toBe(true)
    revived.dispose()
  })

  it('migrates legacy arena/default style ids to kiki/bouba', () => {
    localStorage.setItem('tiao:legacy-style', JSON.stringify({ style: 'arena' }))
    const a = new Pane({ id: 'legacy-style' })
    expect(a.style).toBe('kiki')
    a.dispose()

    localStorage.setItem('tiao:legacy-style2', JSON.stringify({ style: 'default' }))
    const b = new Pane({ id: 'legacy-style2' })
    expect(b.style).toBe('bouba')
    b.dispose()
  })

  it('menu "Numbers" toggle prepends nesting-aware section indexes to folder titles', () => {
    const pane = new Pane({ id: 'numbered' })
    const a = pane.addFolder({ title: 'Alpha' })
    const a1 = a.addFolder({ title: 'Inner' })
    const b = pane.addFolder({ title: 'Beta' })

    pane.numbers = true
    const indexOf = (f: { element: Element }) =>
      f.element.querySelector('.tiao-folder-index')?.textContent
    expect(indexOf(a)).toBe('1')
    expect(indexOf(a1)).toBe('1.1')
    expect(indexOf(b)).toBe('2')

    // late additions are renumbered automatically
    const a2 = a.addFolder({ title: 'Later' })
    expect(indexOf(a2)).toBe('1.2')

    pane.numbers = false
    expect(indexOf(a)).toBeUndefined()
    pane.dispose()

    // persists per pane id
    localStorage.setItem('tiao:numbered2', JSON.stringify({ numbers: true }))
    const revived = new Pane({ id: 'numbered2' })
    const f = revived.addFolder({ title: 'Only' })
    expect(indexOf(f)).toBe('1')
    revived.dispose()
  })

  it('menu accent color writes --tiao-accent and persists per pane id', () => {
    const pane = new Pane({ id: 'accented' })
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const menu = pane.element.querySelector('.tiao-pane-menu.tiao-open')!
    const text = menu.querySelector('.tiao-color-text') as HTMLInputElement
    text.value = '#ff0080'
    text.dispatchEvent(new Event('blur'))
    expect(pane.element.style.getPropertyValue('--tiao-accent')).toBe('#ff0080')
    expect(pane.element.style.getPropertyValue('--tiao-graph-accent')).toBe('')
    expect(pane.accent).toBe('#ff0080')
    pane.dispose()

    const revived = new Pane({ id: 'accented' })
    expect(revived.element.style.getPropertyValue('--tiao-accent')).toBe('#ff0080')
    revived.dispose()
  })

  it('moveTo clears the anchor', () => {
    const pane = new Pane({ anchor: 'top-right' })
    expect(pane.anchor).toBe('top-right')
    pane.moveTo(10, 20)
    expect(pane.anchor).toBeNull()
    expect(pane.element.style.left).toBe('10px')
    pane.dispose()
  })

  it('bound values persist per pane id and come back on the next mount', () => {
    const params = { speed: 1, tint: { r: 255, g: 0, b: 0 }, fps: 60 }
    const pane = new Pane({ id: 'valued' })
    const speed = pane.addBinding(params, 'speed')
    const tint = pane.addFolder({ title: 'Render' }).addBinding(params, 'tint')
    pane.addBinding(params, 'fps', { readonly: true })

    speed.value.set(4)
    tint.value.set({ r: 0, g: 0, b: 255 })
    expect(params.speed).toBe(4)

    const saved = JSON.parse(localStorage.getItem('tiao:valued:values')!)
    expect(saved.speed).toBe(4)
    expect(saved['Render/tint']).toEqual({ r: 0, g: 0, b: 255 })
    // monitors read from the app; they never write back
    expect(saved.fps).toBeUndefined()
    pane.dispose()

    const next = { speed: 1, tint: { r: 255, g: 0, b: 0 } }
    const revived = new Pane({ id: 'valued' })
    revived.addBinding(next, 'speed')
    revived.addFolder({ title: 'Render' }).addBinding(next, 'tint')
    expect(next.speed).toBe(4)
    expect(next.tint).toEqual({ r: 0, g: 0, b: 255 })
    revived.dispose()
  })

  it('keys saved values by label so same-key targets stay apart', () => {
    const strength = { value: 1 }
    const radius = { value: 2 }
    const pane = new Pane({ id: 'labelled' })
    const folder = pane.addFolder({ title: 'Blur' })
    folder.addBinding(strength, 'value', { label: 'Strength' }).value.set(5)
    folder.addBinding(radius, 'value', { label: 'Radius' })
    pane.dispose()

    const next = { strength: { value: 1 }, radius: { value: 2 } }
    const revived = new Pane({ id: 'labelled' })
    const revivedFolder = revived.addFolder({ title: 'Blur' })
    revivedFolder.addBinding(next.strength, 'value', { label: 'Strength' })
    revivedFolder.addBinding(next.radius, 'value', { label: 'Radius' })
    expect(next.strength.value).toBe(5)
    expect(next.radius.value).toBe(2)
    revived.dispose()
  })

  it('setTiaoStorage(false) starts panes from their code and saves nothing until it is back on', () => {
    localStorage.setItem('tiao:fresh:values', JSON.stringify({ speed: 4 }))
    setTiaoStorage(false)
    try {
      const params = { speed: 1 }
      const pane = new Pane({ id: 'fresh' })
      pane.addBinding(params, 'speed').value.set(3)
      expect(params.speed).toBe(3)
      pane.moveTo(10, 20)
      pane.dispose()
      expect(JSON.parse(localStorage.getItem('tiao:fresh:values')!)).toEqual({ speed: 4 })
      expect(localStorage.getItem('tiao:fresh')).toBeNull()
    } finally {
      setTiaoStorage(true)
    }

    // back on, the saved copy is read again
    const next = { speed: 1 }
    const revived = new Pane({ id: 'fresh' })
    revived.addBinding(next, 'speed')
    expect(next.speed).toBe(4)
    revived.dispose()
  })

  it('skips saved values that no longer fit and honors persist: false', () => {
    localStorage.setItem(
      'tiao:mismatch:values',
      JSON.stringify({ speed: { r: 1, g: 2, b: 3 }, seed: 9 }),
    )
    const params = { speed: 1, seed: 1 }
    const pane = new Pane({ id: 'mismatch' })
    pane.addBinding(params, 'speed')
    const seed = pane.addBinding(params, 'seed', { persist: false })
    expect(params.speed).toBe(1)
    expect(params.seed).toBe(1)

    seed.value.set(5)
    expect(JSON.parse(localStorage.getItem('tiao:mismatch:values')!).seed).toBe(9)
    pane.dispose()
  })

  it('notch reset restores code defaults and clears the saved values', () => {
    const params = { speed: 1 }
    const pane = new Pane({ id: 'resettable' })
    const binding = pane.addBinding(params, 'speed')
    binding.value.set(7)
    pane.moveTo(40, 60)
    expect(localStorage.getItem('tiao:resettable:values')).not.toBeNull()

    ;(document.querySelector('.tiao-notch-reset') as HTMLButtonElement).click()
    expect(params.speed).toBe(1)
    expect(binding.value.get()).toBe(1)
    expect(localStorage.getItem('tiao:resettable:values')).toBeNull()
    expect(pane.anchor).toBe('top-right')
    expect(pane.element.style.right).toBe('8px')
    expect(pane.element.style.top).toBe('8px')
    pane.dispose()
  })

  it('exports every persisted value per pane and imports them back', () => {
    const params = { speed: 1, tint: { r: 255, g: 0, b: 0 }, fps: 60, seed: 3 }
    const pane = new Pane({ id: 'exported' })
    const speed = pane.addBinding(params, 'speed')
    const tint = pane.addFolder({ title: 'Render' }).addBinding(params, 'tint')
    pane.addBinding(params, 'fps', { readonly: true })
    pane.addBinding(params, 'seed', { persist: false })
    speed.value.set(4)

    const exported = Pane.exportValues()
    expect(exported).toEqual({
      exported: { speed: 4, 'Render/tint': { r: 255, g: 0, b: 0 } },
    })

    const data = JSON.parse(JSON.stringify(exported))
    data.exported['Render/tint'] = { r: 0, g: 0, b: 255 }
    data.exported.speed = 'fast'
    data.missing = { speed: 9 }
    expect(Pane.importValues(data)).toBe(1)
    expect(params.tint).toEqual({ r: 0, g: 0, b: 255 })
    expect(tint.value.get()).toEqual({ r: 0, g: 0, b: 255 })
    expect(params.speed).toBe(4)
    expect(JSON.parse(localStorage.getItem('tiao:exported:values')!)['Render/tint']).toEqual({
      r: 0,
      g: 0,
      b: 255,
    })
    expect(Pane.importValues('nope')).toBe(0)
    pane.dispose()
  })

  it('notch import box applies pasted JSON and reports bad input', () => {
    const params = { speed: 1 }
    const pane = new Pane({ id: 'pasted' })
    pane.addBinding(params, 'speed')
    const importBtn = document.querySelector('.tiao-notch-import') as HTMLButtonElement
    const panel = document.querySelector('.tiao-import') as HTMLElement
    const input = panel.querySelector('textarea') as HTMLTextAreaElement
    const apply = panel.querySelector('.tiao-import-apply') as HTMLButtonElement
    const status = panel.querySelector('.tiao-import-status') as HTMLElement

    importBtn.click()
    expect(panel.classList.contains('tiao-open')).toBe(true)
    expect(importBtn.getAttribute('aria-expanded')).toBe('true')

    input.value = '{ not json'
    apply.click()
    expect(status.textContent).toBe('Not valid JSON')
    input.value = JSON.stringify({ other: { speed: 5 } })
    apply.click()
    expect(status.textContent).toBe('No matching settings found')
    expect(panel.classList.contains('tiao-open')).toBe(true)

    input.value = JSON.stringify({ pasted: { speed: 5 } })
    apply.click()
    expect(params.speed).toBe(5)
    expect(panel.classList.contains('tiao-open')).toBe(false)
    expect(importBtn.getAttribute('aria-expanded')).toBe('false')
    pane.dispose()
  })

  it('notch copy writes the exported values to the clipboard', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const params = { speed: 2 }
    const pane = new Pane({ id: 'copied' })
    pane.addBinding(params, 'speed')
    const copyBtn = document.querySelector('.tiao-notch-copy') as HTMLButtonElement

    copyBtn.click()
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({ copied: { speed: 2 } })
    await Promise.resolve()
    expect(copyBtn.getAttribute('aria-label')).toBe('Copied settings')
    pane.dispose()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('notch counts changed rows and flashes them open on reveal', async () => {
    vi.useFakeTimers()
    try {
      const params = { speed: 1, tint: { r: 1, g: 2, b: 3 }, mode: 'a', fps: 60 }
      const pane = new Pane({ id: 'changed', expanded: false })
      const speed = pane.addBinding(params, 'speed')
      const folder = pane.addFolder({ title: 'Look', expanded: false })
      const tint = folder.addBinding(params, 'tint')
      const tab = pane.addTab({ pages: [{ title: 'One' }, { title: 'Two' }] })
      const mode = tab.pages[1]!.addBinding(params, 'mode')
      pane.addBinding(params, 'fps', { readonly: true })
      // the count and the button that points the rows out are one pill
      const changes = document.querySelector('.tiao-notch-changes') as HTMLButtonElement
      expect(changes.textContent).toBe('0 changed')
      expect(changes.disabled).toBe(true)

      speed.value.set(2)
      tint.value.set({ r: 9, g: 2, b: 3 })
      mode.value.set('b')
      params.fps = 30
      await Promise.resolve()
      expect(changes.textContent).toBe('3 changed')
      expect(changes.getAttribute('aria-label')).toBe('Show 3 changed parameters')
      expect(changes.disabled).toBe(false)
      // each changed row carries its own marker
      expect(speed.element.classList.contains('tiao-row-changed')).toBe(true)
      expect(mode.element.classList.contains('tiao-row-changed')).toBe(true)

      // back to the default (a fresh but equal object) no longer counts
      tint.value.set({ r: 1, g: 2, b: 3 })
      await Promise.resolve()
      expect(changes.textContent).toBe('2 changed')
      expect(tint.element.classList.contains('tiao-row-changed')).toBe(false)

      tint.value.set({ r: 9, g: 2, b: 3 })
      pane.hidden = true
      changes.click()
      expect(pane.hidden).toBe(false)
      expect(pane.expanded).toBe(true)
      expect(folder.expanded).toBe(true)
      expect(tab.selectedIndex).toBe(1)
      for (const b of [speed, tint, mode]) {
        expect(b.element.classList.contains('tiao-row-flash')).toBe(true)
      }
      vi.advanceTimersByTime(2000)
      expect(speed.element.classList.contains('tiao-row-flash')).toBe(false)

      ;(document.querySelector('.tiao-notch-reset') as HTMLButtonElement).click()
      await Promise.resolve()
      expect(changes.textContent).toBe('0 changed')
      expect(speed.element.classList.contains('tiao-row-changed')).toBe(false)
      pane.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('search opens on a quick T T, finds any row by name across panes, reveals it on Enter, and pins with Ctrl+Enter', () => {
    vi.useFakeTimers()
    try {
      const params = { speed: 1, gain: 2, tint: '#ff0000' }
      const a = new Pane({ id: 'search-a', title: 'Motion' })
      a.addBinding(params, 'speed')
      const folder = a.addFolder({ title: 'Mix', expanded: false })
      const gain = folder.addBinding(params, 'gain', { label: 'Gain' })
      const b = new Pane({ id: 'search-b', title: 'Look' })
      const tint = b.addBinding(params, 'tint')
      const palette = () => document.querySelector('.tiao-search-palette')
      const input = () => palette()!.querySelector('input') as HTMLInputElement
      const items = () => [...palette()!.querySelectorAll('.tiao-search-palette-item')]
      const type = (text: string) => {
        input().value = text
        input().dispatchEvent(new Event('input'))
      }
      const key = (k: string, init: KeyboardEventInit = {}) =>
        input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }))
      const tap = (k = 't') => document.dispatchEvent(new KeyboardEvent('keydown', { key: k }))

      // taps too far apart, or with another key between them, don't count
      tap()
      vi.advanceTimersByTime(500)
      tap()
      tap('x')
      tap()
      expect(palette()).toBeNull()

      tap()
      tap()
      expect(palette()).not.toBeNull()
      expect(document.activeElement).toBe(input())
      expect(items()).toHaveLength(3)

      // a term matches labels, keys, and the pane and section titles around them
      type('mix')
      expect(
        items().map((i) => i.querySelector('.tiao-search-palette-label')?.textContent),
      ).toEqual(['Gain'])
      expect(items()[0]!.querySelector('.tiao-search-palette-path')?.textContent).toBe(
        'Motion › Mix',
      )
      expect(items()[0]!.querySelector('.tiao-search-palette-value')?.textContent).toBe('2')

      a.hidden = true
      key('Enter')
      expect(palette()).toBeNull()
      expect(a.hidden).toBe(false)
      expect(folder.expanded).toBe(true)
      expect(gain.element.classList.contains('tiao-row-flash')).toBe(true)

      // the notch button opens it too; Ctrl+Enter pins instead
      ;(document.querySelector('.tiao-notch-search') as HTMLButtonElement).click()
      type('tint')
      key('Enter', { ctrlKey: true })
      expect(tint.pinned).toBe(true)

      tap()
      tap()
      type('nothing like it')
      expect(palette()!.querySelector('.tiao-search-palette-empty')?.textContent).toBe('No matches')
      key('Escape')
      expect(palette()).toBeNull()
      a.dispose()
      b.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('notch tucks copy, import, unpin all, reset, and reset settings into a menu under the more button', async () => {
    const params = { a: 1, b: 2 }
    const pane = new Pane({ id: 'more-menu' })
    const a = pane.addBinding(params, 'a')
    const b = pane.addBinding(params, 'b')
    const more = document.querySelector('.tiao-notch-more') as HTMLButtonElement
    const menu = document.querySelector('.tiao-notch-menu') as HTMLElement
    const unpin = menu.querySelector('.tiao-notch-unpin') as HTMLButtonElement
    expect([...menu.children].map((item) => item.textContent)).toEqual([
      'Copy',
      'Import',
      'Unpin all',
      'Reset to defaults',
      'Reset settings',
    ])
    more.click()
    expect(menu.classList.contains('tiao-open')).toBe(true)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(unpin.disabled).toBe(true)
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(menu.classList.contains('tiao-open')).toBe(false)

    // unpin all clears every pinned card and its saved flag, then closes the menu
    a.pinned = true
    b.pinned = true
    expect(document.querySelectorAll('.tiao-pins > .tiao-pin')).toHaveLength(2)
    more.click()
    expect(unpin.disabled).toBe(false)
    unpin.click()
    expect(menu.classList.contains('tiao-open')).toBe(false)
    expect(a.pinned).toBe(false)
    expect(b.pinned).toBe(false)
    expect(document.querySelector('.tiao-pins')).toBeNull()
    expect(JSON.parse(localStorage.getItem('tiao:more-menu:pins')!)).toEqual({})

    // changing global settings never marks menu rows changed or adds to the changed count
    const notchMenu = openNotchMenu()
    const modeSelect = [...notchMenu.querySelectorAll('.tiao-row')]
      .find((r) => r.querySelector('.tiao-label')?.textContent === 'Mode')!
      .querySelector('select') as HTMLSelectElement
    selectOption(modeSelect, 'Full Width')
    await Promise.resolve()
    expect(Pane.mode).toBe('full-width')
    expect(notchMenu.querySelector('.tiao-row-changed')).toBeNull()
    expect(document.querySelector('.tiao-notch-changes')?.textContent).toBe('0 changed')

    // reset settings restores global + pane settings while keeping bound values intact
    a.value.set(5)
    Pane.setFont('areal')
    Pane.setFontSize('large')
    pane.theme = 'light'
    more.click()
    ;(menu.querySelector('.tiao-notch-reset-settings') as HTMLButtonElement).click()
    expect(menu.classList.contains('tiao-open')).toBe(false)
    expect(Pane.font).toBe('geist')
    expect(Pane.fontSize).toBe('small')
    expect(Pane.mode).toBe('default')
    expect(pane.theme).toBe('dark')
    expect(params.a).toBe(5)

    // reset runs from the menu, which closes behind it
    more.click()
    ;(menu.querySelector('.tiao-notch-reset') as HTMLButtonElement).click()
    expect(menu.classList.contains('tiao-open')).toBe(false)
    expect(params.a).toBe(1)
    pane.dispose()
  })

  it('defaults to the bundled Geist, hiding panes until its faces load once per document', async () => {
    const added: { family: string; source: string }[] = []
    const FakeFontFace = class {
      constructor(
        public family: string,
        public source: string,
      ) {}
      load() {
        return Promise.resolve(this)
      }
    }
    vi.stubGlobal('FontFace', FakeFontFace)
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { add: (face: { family: string; source: string }) => added.push(face) },
    })
    const root = document.documentElement
    try {
      const pane = new Pane()
      expect(Pane.font).toBe('geist')
      expect(root.dataset['tiaoFont']).toBe('geist')
      expect(root.hasAttribute('data-tiao-font-loading')).toBe(true)
      await vi.waitFor(() => expect(root.hasAttribute('data-tiao-font-loading')).toBe(false))
      expect(added.map((f) => f.family)).toEqual(['tiao Geist', 'tiao Geist Mono'])
      expect(added[0]!.source).toMatch(/^url\(".+Geist-Variable\.woff2"\) format\("woff2"\)$/)
      new Pane().dispose()
      expect(root.hasAttribute('data-tiao-font-loading')).toBe(false)
      await Promise.resolve()
      expect(added).toHaveLength(2)
      pane.dispose()
    } finally {
      delete (document as { fonts?: unknown }).fonts
      vi.unstubAllGlobals()
    }
  })

  it('notch font picks ABC Areal for every pane and persists', () => {
    const pane = new Pane()
    const root = document.documentElement
    expect(Pane.font).toBe('geist')
    expect(root.dataset['tiaoFont']).toBe('geist')

    ;(document.querySelector('.tiao-notch-gear') as HTMLButtonElement).click()
    const row = [...document.querySelectorAll('.tiao-notch .tiao-pane-menu .tiao-row')].find(
      (r) => r.querySelector('.tiao-label')?.textContent === 'Font',
    )
    expect(row).toBeDefined()

    Pane.setFont('areal')
    expect(root.dataset['tiaoFont']).toBe('areal')
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).font).toBe('areal')
    pane.dispose()

    // a later page load applies the saved face before anything paints
    delete root.dataset['tiaoFont']
    const later = new Pane()
    expect(root.dataset['tiaoFont']).toBe('areal')
    Pane.setFont('system')
    expect(root.dataset['tiaoFont']).toBeUndefined()
    later.dispose()
  })

  it('right-click: title bar opens settings, a row opens the one shared toolbar', () => {
    const params = { speed: 1, gain: 2, fps: 60 }
    const pane = new Pane({ id: 'context' })
    const speed = pane.addBinding(params, 'speed')
    const gain = pane.addBinding(params, 'gain')
    const fps = pane.addBinding(params, 'fps', { readonly: true })
    const rightClick = (el: Element) =>
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const toolbars = () => document.querySelectorAll('.tiao-row-toolbar')

    rightClick(speed.element.querySelector('.tiao-label')!)
    expect(pane.element.querySelector('.tiao-pane-menu.tiao-open')).toBeNull()
    expect(toolbars()).toHaveLength(1)
    const toolbar = toolbars()[0]!
    expect(toolbar.parentElement).toBe(document.body)
    const reset = toolbar.querySelector('.tiao-row-toolbar-reset') as HTMLButtonElement
    expect(reset.getAttribute('aria-label')).toBe('Reset to default')
    // already at its default: nothing to reset
    expect(reset.disabled).toBe(true)

    gain.value.set(5)
    rightClick(gain.element)
    expect(toolbars()).toHaveLength(1)
    expect(toolbars()[0]).toBe(toolbar)
    expect(gain.element.classList.contains('tiao-row-context')).toBe(true)
    expect(speed.element.classList.contains('tiao-row-context')).toBe(false)
    expect(reset.disabled).toBe(false)
    reset.click()
    expect(params.gain).toBe(2)
    expect(toolbar.isConnected).toBe(false)

    // monitors have nothing to reset; the title bar opens pane settings
    rightClick(fps.element)
    expect(toolbar.isConnected).toBe(false)
    rightClick(titlebarOf(pane))
    expect(pane.element.querySelector('.tiao-pane-menu.tiao-open')).not.toBeNull()
    pane.dispose()
  })

  it('a pinned angle is its whole card: label, value, and dial, turned by a drag anywhere', () => {
    const params = { yaw: 0 }
    const pane = new Pane()
    const yaw = pane.addBinding(params, 'yaw', { view: 'angle' })
    yaw.pinned = true
    const card = document.querySelector('.tiao-pins > .tiao-pin')!
    expect(card.querySelector('.tiao-row-full .tiao-angle-label')?.textContent).toBe('yaw')
    expect(card.querySelector('.tiao-angle-knob')).not.toBeNull()

    const label = card.querySelector('.tiao-angle-label')!
    const press = (type: string, clientX: number, buttons: number) =>
      (type === 'pointerdown' ? label : document).dispatchEvent(
        new MouseEvent(type, { button: 0, buttons, clientX, clientY: 10, bubbles: true }),
      )
    press('pointerdown', 10, 1)
    press('pointermove', 20, 1)
    press('pointerup', 20, 0)
    expect(params.yaw).toBeGreaterThan(0)
    pane.dispose()
  })

  it('pin from the row toolbar features the row in a card at the bottom, remembered across reloads', () => {
    const params = { speed: 0.25, mode: 'a' }
    const pane = new Pane({ id: 'pins' })
    const speed = pane.addBinding(params, 'speed', { min: 0, max: 1 })
    const mode = pane.addBinding(params, 'mode')
    const rightClick = (el: Element) =>
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const pinBtn = () => document.querySelector('.tiao-row-toolbar-pin') as HTMLButtonElement
    const cards = () => [...document.querySelectorAll('.tiao-pins > .tiao-pin')]

    rightClick(speed.element)
    // beside reset
    expect(pinBtn().nextElementSibling?.classList.contains('tiao-row-toolbar-reset')).toBe(true)
    expect(pinBtn().getAttribute('aria-pressed')).toBe('false')
    pinBtn().click()
    expect(speed.pinned).toBe(true)
    expect(cards()).toHaveLength(1)
    // the row stays where it is in the pane
    expect(speed.element.parentElement).toBe(pane.rack)

    // a slider card insets the label in the track and keeps the value at the right
    const card = cards()[0]!
    expect(card.querySelector('.tiao-row-full .tiao-number .tiao-slider-label')?.textContent).toBe(
      'speed',
    )
    expect(card.classList.contains('tiao-theme-dark')).toBe(true)
    const input = card.querySelector('.tiao-num-input') as HTMLInputElement
    speed.value.set(0.75)
    expect(input.value).toBe(
      speed.element.querySelector<HTMLInputElement>('.tiao-num-input')!.value,
    )
    expect(
      (card.querySelector('.tiao-slider-num') as HTMLElement).style.getPropertyValue(
        '--tiao-readout-shift',
      ),
    ).toBe('')
    expect(card.querySelectorAll('.tiao-slider-ticks > .tiao-slider-tick')).toHaveLength(3)

    // other controls keep their label beside the control, newest at the bottom
    mode.pinned = true
    expect(cards()).toHaveLength(2)
    expect(cards()[1]!.querySelector('.tiao-label')?.textContent).toBe('mode')

    // hidden panes leave the cards up
    pane.hidden = true
    expect(cards()).toHaveLength(2)

    // a reload brings both back; disposing doesn't forget them
    pane.dispose()
    expect(document.querySelector('.tiao-pins')).toBeNull()
    const again = new Pane({ id: 'pins' })
    const speed2 = again.addBinding(params, 'speed', { min: 0, max: 1 })
    again.addBinding(params, 'mode')
    expect(speed2.pinned).toBe(true)
    expect(cards()).toHaveLength(2)

    // the pressed pin unpins
    rightClick(speed2.element)
    expect(pinBtn().getAttribute('aria-pressed')).toBe('true')
    expect(pinBtn().getAttribute('aria-label')).toBe('Unpin')
    pinBtn().click()
    expect(speed2.pinned).toBe(false)
    expect(cards()).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('tiao:pins:pins')!)).toEqual({ mode: true })

    // a card's own right-click offers the same actions
    params.mode = 'b'
    again.refresh()
    rightClick(cards()[0]!.querySelector('.tiao-label')!)
    const reset = document.querySelector('.tiao-row-toolbar-reset') as HTMLButtonElement
    expect(reset.disabled).toBe(false)
    reset.click()
    expect(params.mode).toBe('a')
    rightClick(cards()[0]!)
    expect(pinBtn().getAttribute('aria-label')).toBe('Unpin')
    pinBtn().click()
    expect(cards()).toHaveLength(0)
    again.dispose()
  })

  it('pinned dropdown captures wheel scroll and clears pointer focus after picking an option', () => {
    const params = { city: 'a' }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'city', {
      options: { Alpha: 'a', Beta: 'b', Gamma: 'c' },
    })
    binding.pinned = true
    const card = document.querySelector('.tiao-pins > .tiao-pin') as HTMLElement
    const select = card.querySelector('.tiao-select') as HTMLSelectElement
    const wrap = card.querySelector('.tiao-select-wrap') as HTMLElement

    let propagated = 0
    const onWinWheel = () => propagated++
    window.addEventListener('wheel', onWinWheel)

    // right-click prevents default on mousedown so the select neither opens nor takes focus
    const rightDown = new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })
    select.dispatchEvent(rightDown)
    expect(rightDown.defaultPrevented).toBe(true)
    expect(card.querySelector('.tiao-select-menu.tiao-open')).toBeNull()

    // pointer open marks pointer focus and raises the active card
    select.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }),
    )
    expect(select.classList.contains('tiao-pointer-focus')).toBe(true)
    expect(card.classList.contains('tiao-pane-active')).toBe(true)
    const menu = card.querySelector('.tiao-select-menu.tiao-open') as HTMLElement
    expect(menu).not.toBeNull()

    // short list: wheel on menu prevents default and never reaches window
    Object.defineProperty(menu, 'scrollHeight', { value: 100, configurable: true })
    Object.defineProperty(menu, 'clientHeight', { value: 240, configurable: true })
    const shortWheel = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true })
    menu.dispatchEvent(shortWheel)
    expect(shortWheel.defaultPrevented).toBe(true)
    expect(propagated).toBe(0)

    // long list: mid-list scrolls natively without propagating; bounds prevent default
    Object.defineProperty(menu, 'scrollHeight', { value: 600, configurable: true })
    Object.defineProperty(menu, 'clientHeight', { value: 240, configurable: true })
    menu.scrollTop = 0
    const topWheel = new WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true })
    menu.dispatchEvent(topWheel)
    expect(topWheel.defaultPrevented).toBe(true)

    const midWheel = new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true })
    menu.dispatchEvent(midWheel)
    expect(midWheel.defaultPrevented).toBe(false)
    expect(propagated).toBe(0)

    // scrolling on the pinned trigger while open drives the list without propagating
    const wrapWheel = new WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true })
    wrap.dispatchEvent(wrapWheel)
    expect(wrapWheel.defaultPrevented).toBe(true)
    expect(menu.scrollTop).toBe(50)
    expect(propagated).toBe(0)

    // clicking an option commits, closes, blurs, and clears pointer focus
    ;(menu.querySelectorAll('.tiao-select-option')[1] as HTMLButtonElement).click()
    expect(params.city).toBe('b')
    expect(document.activeElement).not.toBe(select)
    expect(select.classList.contains('tiao-pointer-focus')).toBe(false)
    expect(card.classList.contains('tiao-pane-active')).toBe(false)

    // keyboard open keeps focus on the select after closing
    select.focus()
    select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(select.classList.contains('tiao-pointer-focus')).toBe(false)
    select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.activeElement).toBe(select)

    window.removeEventListener('wheel', onWinWheel)
    pane.dispose()
  })

  it('batches initial floating pane reveal together', () => {
    vi.useFakeTimers()
    let a: Pane | null = null
    let b: Pane | null = null
    try {
      a = new Pane({ title: 'First' })
      b = new Pane({ title: 'Second' })
      expect(a.element.dataset['tiaoReveal']).toBe('entering')
      expect(b.element.dataset['tiaoReveal']).toBe('entering')

      vi.advanceTimersByTime(100)
      expect(a.element.dataset['tiaoReveal']).toBe('in')
      expect(b.element.dataset['tiaoReveal']).toBe('in')
    } finally {
      a?.dispose()
      b?.dispose()
      vi.useRealTimers()
    }
  })

  it('featured cards expose vertical/horizontal layout, gap toggle, S/M/L size, and no notch folder', () => {
    const params = { speed: 5, tint: '#ff0000', enabled: true }
    const pane = new Pane({ title: 'Lighting' })
    const folder = pane.addFolder({ title: 'Sun' })
    const speed = folder.addBinding(params, 'speed', { min: 0, max: 10 })
    const tint = folder.addBinding(params, 'tint')
    const enabled = folder.addBinding(params, 'enabled')
    speed.pinned = true
    tint.pinned = true
    enabled.pinned = true

    const stack = document.querySelector('.tiao-pins') as HTMLElement
    expect(stack.dataset['tiaoAnchor']).toBe('bottom-center')
    expect(stack.dataset['tiaoPinsLayout']).toBe('vertical')
    expect(stack.dataset['tiaoPinsSize']).toBe('m')
    expect(stack.hasAttribute('data-tiao-pins-merged')).toBe(false)
    expect(stack.hasAttribute('data-tiao-pins-multi')).toBe(true)
    expect(stack.hasAttribute('data-tiao-grip-bottom')).toBe(false)
    // subtle pill drag handle has no SVG icon; left-side card reorder icons are removed
    const grip = stack.querySelector('.tiao-pins-grip') as HTMLElement
    expect(grip).not.toBeNull()
    expect(grip.querySelector('svg')).toBeNull()
    expect(stack.querySelector('.tiao-pin-reorder')).toBeNull()

    const cards = [...stack.querySelectorAll(':scope > .tiao-pin')] as HTMLElement[]
    expect(cards).toHaveLength(3)
    expect(cards[0]!.classList.contains('tiao-pin-in')).toBe(true)
    // no colored default tick on full-width / featured sliders
    expect(cards[0]!.querySelector('.tiao-slider-default')).toBeNull()
    expect(cards[0]!.classList.contains('tiao-pin-first')).toBe(true)
    expect(cards[2]!.classList.contains('tiao-pin-last')).toBe(true)

    // right-click a pinned card -> row toolbar shows Featured settings gear button
    cards[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const gear = document.querySelector('.tiao-row-toolbar-settings') as HTMLButtonElement
    expect(gear).not.toBeNull()
    expect(gear.hidden).toBe(false)
    gear.click()

    const pop = document.querySelector('.tiao-pins-settings.tiao-open') as HTMLElement
    expect(pop).not.toBeNull()
    // no anchor grid or draggable toggle (always draggable)
    expect(pop.querySelector('.tiao-anchor-grid')).toBeNull()
    expect(
      [...pop.querySelectorAll('.tiao-label')].some((el) => el.textContent === 'Draggable'),
    ).toBe(false)

    const horizTab = [...pop.querySelectorAll('.tiao-tab-button')].find(
      (b) => b.textContent === 'Horizontal',
    ) as HTMLButtonElement
    horizTab.click()
    expect(stack.dataset['tiaoPinsLayout']).toBe('horizontal')

    // Gap toggle switches between spaced cards and merged no-gap look
    const gapRow = [...pop.querySelectorAll('.tiao-row')].find(
      (r) => r.querySelector('.tiao-label')?.textContent === 'Gap',
    )!
    ;(gapRow.querySelector('.tiao-check') as HTMLInputElement).click()
    expect(stack.hasAttribute('data-tiao-pins-merged')).toBe(true)

    // Size offers S, M, L
    const sTab = [...pop.querySelectorAll('.tiao-tab-button')].find(
      (b) => b.textContent === 'S',
    ) as HTMLButtonElement
    const lTab = [...pop.querySelectorAll('.tiao-tab-button')].find(
      (b) => b.textContent === 'L',
    ) as HTMLButtonElement
    sTab.click()
    expect(stack.dataset['tiaoPinsSize']).toBe('s')
    lTab.click()
    expect(stack.dataset['tiaoPinsSize']).toBe('l')

    // notch settings menu no longer contains a Featured folder
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    const notchMenu = openNotchMenu()
    const featuredFolder = [...notchMenu.querySelectorAll('.tiao-folder-title')].find(
      (el) => el.textContent === 'Featured',
    )
    expect(featuredFolder).toBeUndefined()

    // resetSettings restores featured stack layout, gap, and size
    Pane.resetSettings()
    expect(stack.dataset['tiaoPinsLayout']).toBe('vertical')
    expect(stack.dataset['tiaoPinsSize']).toBe('m')
    expect(stack.hasAttribute('data-tiao-pins-merged')).toBe(false)

    pane.dispose()
  })

  it('reorders pinned cards by long-pressing the label side and still toggles on quick tap', () => {
    vi.useFakeTimers()
    const params = { alpha: true, beta: false }
    const pane = new Pane({ title: 'Toggles' })
    try {
      const a = pane.addBinding(params, 'alpha')
      const b = pane.addBinding(params, 'beta')
      a.pinned = true
      b.pinned = true

      const stack = document.querySelector('.tiao-pins') as HTMLElement
      const cards = () => [...stack.querySelectorAll(':scope > .tiao-pin')] as HTMLElement[]
      const first = cards()[0]!
      const second = cards()[1]!
      first.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 272, height: 40, right: 272, bottom: 40 }) as DOMRect
      second.getBoundingClientRect = () =>
        ({ left: 0, top: 46, width: 272, height: 40, right: 272, bottom: 86 }) as DOMRect

      // quick tap on label side toggles alpha without reordering
      const label = first.querySelector('.tiao-label') as HTMLElement
      label.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 20, clientY: 20, bubbles: true }),
      )
      vi.advanceTimersByTime(60)
      document.dispatchEvent(
        new MouseEvent('pointerup', { button: 0, clientX: 20, clientY: 20, bubbles: true }),
      )
      expect(params.alpha).toBe(false)
      expect(cards()[0]).toBe(first)

      // long-press (> 220ms) on label side lifts card and drags it past the second card
      label.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 20, clientY: 20, bubbles: true }),
      )
      vi.advanceTimersByTime(240)
      expect(first.classList.contains('tiao-pin-reordering')).toBe(true)
      document.dispatchEvent(
        new MouseEvent('pointermove', { button: 0, clientX: 20, clientY: 75, bubbles: true }),
      )
      document.dispatchEvent(
        new MouseEvent('pointerup', { button: 0, clientX: 20, clientY: 75, bubbles: true }),
      )
      expect(first.classList.contains('tiao-pin-reordering')).toBe(false)
      expect(cards()[0]).toBe(second)
      expect(cards()[1]).toBe(first)
    } finally {
      pane.dispose()
      vi.useRealTimers()
    }
  })

  it('positions measured slider handles via transform vars and shares pane style reads', () => {
    const callbacks: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          callbacks.push(callback)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    const params = { a: 0.5, b: 0.25, c: 0.75 }
    const pane = new Pane()
    const styleSpy = vi.spyOn(window, 'getComputedStyle')
    try {
      const a = pane.addBinding(params, 'a', { min: 0, max: 1 })
      const b = pane.addBinding(params, 'b', { min: 0, max: 1 })
      const c = pane.addBinding(params, 'c', { min: 0, max: 1 })
      const tracks = [a, b, c].map((x) => x.element.querySelector('.tiao-slider') as HTMLElement)
      const contentRect = { width: 100, height: 16 } as DOMRectReadOnly

      // fire the track observer once for all three sliders together
      for (const cb of callbacks) {
        cb(
          tracks.map((target) => ({
            target,
            contentRect,
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          })),
          {} as ResizeObserver,
        )
      }

      const trackStyleReads = styleSpy.mock.calls.filter(([el]) =>
        el.classList.contains('tiao-slider'),
      ).length
      expect(trackStyleReads).toBe(1)

      const handles = tracks[0]!.querySelector('.tiao-slider-handles') as HTMLElement
      expect(handles.classList.contains('tiao-measured')).toBe(true)
      expect(handles.style.getPropertyValue('--tiao-handle-end-x')).not.toBe('')

      // pinned slider marks .tiao-slider-label-overlap whenever the handlebar crosses its steady label
      a.pinned = true
      const card = document.querySelector('.tiao-pins > .tiao-pin') as HTMLElement
      const numberEl = card.querySelector('.tiao-number') as HTMLElement
      const pinTrack = card.querySelector('.tiao-slider') as HTMLElement
      const label = card.querySelector('.tiao-slider-label') as HTMLElement
      label.style.paddingLeft = '12px'
      label.getBoundingClientRect = () => ({ width: 56, height: 40 }) as DOMRect
      for (const cb of callbacks) {
        cb(
          [
            {
              target: pinTrack,
              contentRect: { width: 200, height: 40 } as DOMRectReadOnly,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          {} as ResizeObserver,
        )
      }
      // at 50% (x = 100px) the handle is clear of the 12..56px label
      expect(numberEl.classList.contains('tiao-slider-label-overlap')).toBe(false)
      // at 20% (x = 40px) the handle sits inside the label span
      a.value.set(0.2)
      expect(numberEl.classList.contains('tiao-slider-label-overlap')).toBe(true)
      // moving back past the label clears the overlap marker
      a.value.set(0.8)
      expect(numberEl.classList.contains('tiao-slider-label-overlap')).toBe(false)
    } finally {
      pane.dispose()
      styleSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('menu "Mode" sets how every pane draws its rows: default, minimal, or full width', () => {
    const root = document.documentElement
    const params = { speed: 0.5, on: true }
    const pane = new Pane({ id: 'mode' })
    const speed = pane.addBinding(params, 'speed', { min: 0, max: 1 })
    const on = pane.addBinding(params, 'on')
    const modeSelect = () => notchMenuRow('Mode').querySelector('select') as HTMLSelectElement
    expect(Pane.mode).toBe('default')
    expect(root.dataset['tiaoMode']).toBeUndefined()

    selectOption(modeSelect(), 'Minimal')
    expect(Pane.mode).toBe('minimal')
    expect(root.dataset['tiaoMode']).toBe('minimal')
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).mode).toBe('minimal')
    expect(speed.element.classList.contains('tiao-row-full')).toBe(false)

    // full width rebuilds the slider the way a pinned card draws it, in the same row
    const row = speed.element
    selectOption(modeSelect(), 'Full Width')
    expect(root.dataset['tiaoMode']).toBe('full-width')
    expect(speed.element).toBe(row)
    expect(row.parentElement).toBe(pane.rack)
    expect(row.classList.contains('tiao-row-full')).toBe(true)
    expect(row.querySelector('.tiao-number .tiao-slider-label')?.textContent).toBe('speed')
    expect(row.querySelector(':scope > .tiao-label')).toBeNull()
    // rows a card draws beside their label keep the label
    expect(on.element.querySelector('.tiao-label')?.textContent).toBe('on')

    // the rebuilt slider edits the same value
    speed.value.set(0.75)
    expect(params.speed).toBe(0.75)
    expect(row.querySelector<HTMLInputElement>('.tiao-num-input')!.value).toBe('0.75')
    speed.label = 'rate'
    expect(row.querySelector('.tiao-slider-label')?.textContent).toBe('rate')

    // a pane's own menu shows the same global setting
    titlebarOf(pane).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const paneMenu = pane.element.querySelector('.tiao-pane-menu')!
    const paneModeSelect = menuRow(paneMenu, 'Mode').querySelector('select')!
    expect(paneModeSelect.selectedOptions[0]?.textContent).toBe('Full Width')

    // a later page load applies it before anything paints, sliders included
    delete root.dataset['tiaoMode']
    const later = new Pane()
    const gain = later.addBinding({ gain: 1 }, 'gain', { min: 0, max: 2 })
    expect(root.dataset['tiaoMode']).toBe('full-width')
    expect(gain.element.classList.contains('tiao-row-full')).toBe(true)

    Pane.setMode('default')
    expect(root.dataset['tiaoMode']).toBeUndefined()
    expect(row.classList.contains('tiao-row-full')).toBe(false)
    expect(row.querySelector(':scope > .tiao-label')?.textContent).toBe('rate')
    expect(row.querySelector('.tiao-slider-label')).toBeNull()
    later.dispose()
    pane.dispose()
  })

  it('notch undo/redo walk value edits, up to 10 steps, with reset as one', async () => {
    const params = { speed: 0, gain: 1 }
    const pane = new Pane({ id: 'history' })
    const speed = pane.addBinding(params, 'speed')
    const gain = pane.addBinding(params, 'gain')
    const undo = document.querySelector('.tiao-notch-undo') as HTMLButtonElement
    const redo = document.querySelector('.tiao-notch-redo') as HTMLButtonElement

    // a drag reports once, from where it began
    speed.value.set(1, { last: false })
    speed.value.set(2, { last: false })
    speed.value.set(3, { last: true })
    Pane.undo()
    expect(params.speed).toBe(0)
    Pane.redo()
    expect(params.speed).toBe(3)

    for (let i = 4; i <= 15; i++) speed.value.set(i)
    for (let i = 0; i < 12; i++) undo.click()
    // only the last 10 edits are kept
    expect(params.speed).toBe(5)
    await Promise.resolve()
    expect(undo.disabled).toBe(true)
    expect(redo.disabled).toBe(false)

    // a new edit drops what could be redone
    gain.value.set(4)
    await Promise.resolve()
    expect(redo.disabled).toBe(true)

    Pane.resetValues()
    expect([params.speed, params.gain]).toEqual([0, 1])
    undo.click()
    expect([params.speed, params.gain]).toEqual([5, 4])
    // the buttons' enabled state catches up a microtask after each change
    await Promise.resolve()
    redo.click()
    expect([params.speed, params.gain]).toEqual([0, 1])
    pane.dispose()
  })

  it('notch reset snaps panes back to their declared position', () => {
    localStorage.setItem('tiao:placed', JSON.stringify({ x: 40, y: 60 }))
    const pane = new Pane({ id: 'placed', anchor: 'bottom-left' })
    expect(pane.anchor).toBeNull()
    expect(pane.element.style.left).toBe('40px')
    expect(pane.element.style.top).toBe('60px')

    Pane.resetValues()
    expect(pane.anchor).toBe('bottom-left')
    expect(pane.element.style.left).toBe('8px')
    expect(pane.element.style.bottom).toBe('8px')
    expect(pane.element.style.top).toBe('auto')
    const saved = JSON.parse(localStorage.getItem('tiao:placed') ?? '{}')
    expect(saved.x).toBeUndefined()
    expect(saved.y).toBeUndefined()
    expect(saved.anchor).toBeUndefined()

    pane.dispose()
    const revived = new Pane({ id: 'placed', anchor: 'bottom-left' })
    expect(revived.anchor).toBe('bottom-left')
    expect(revived.element.style.left).toBe('8px')
    expect(revived.element.style.bottom).toBe('8px')
    revived.dispose()
  })

  it('notch reset restores a re-anchored pane to its declared anchor', () => {
    const pane = new Pane({ id: 'reanchored', anchor: 'top-right' })
    pane.anchor = 'bottom-center'
    expect(pane.element.style.left).toBe(`${innerWidth / 2}px`)

    Pane.resetValues()
    expect(pane.anchor).toBe('top-right')
    expect(pane.element.style.right).toBe('8px')
    expect(pane.element.style.top).toBe('8px')
    pane.dispose()
  })

  it('notch reset updates a docked pane so undock returns to the declared position', () => {
    const pane = new Pane({ id: 'parked', anchor: 'top-left' })
    pane.moveTo(40, 60)
    Pane.toggleDock()

    Pane.resetValues()
    expect(pane.docked).toBe(true)

    Pane.toggleDock()
    expect(pane.anchor).toBe('top-left')
    expect(pane.element.style.left).toBe('8px')
    expect(pane.element.style.top).toBe('8px')
    pane.dispose()
  })

  it('keeps previewed values out of storage until the change settles', () => {
    const store = jsonStore<{ accent: string }>('tiao:preview')

    // a drag: every frame updates what the UI reads, none of them write
    for (const accent of ['#111111', '#222222', '#333333']) {
      withoutPersisting(() => store.patch({ accent }))
      expect(store.get().accent).toBe(accent)
    }
    expect(localStorage.getItem('tiao:preview')).toBeNull()

    // the settled change repeats the last previewed value and still writes it
    store.patch({ accent: '#333333' })
    expect(JSON.parse(localStorage.getItem('tiao:preview')!).accent).toBe('#333333')
  })

  it('does not resurrect state a page cleared behind the store', () => {
    const store = jsonStore<{ theme: string; width: number }>('tiao:cleared')
    store.patch({ theme: 'nord', width: 300 })

    localStorage.clear()
    store.patch({ width: 320 })

    expect(store.get()).toEqual({ width: 320 })
    expect(JSON.parse(localStorage.getItem('tiao:cleared')!)).toEqual({ width: 320 })
  })
})

describe('small screens', () => {
  const realMatchMedia = window.matchMedia
  const listeners = new Set<() => void>()
  let small = true

  /** cross the 768px breakpoint the way a resize or rotation does */
  function setSmall(next: boolean): void {
    small = next
    for (const fn of listeners) fn()
  }

  const drawer = () => document.querySelector('.tiao-dock') as HTMLElement
  const button = () => document.querySelector('.tiao-drawer-toggle') as HTMLButtonElement
  const row = () => document.querySelector('.tiao-drawer-controls') as HTMLElement
  const pressEscape = () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

  beforeEach(() => {
    small = true
    listeners.clear()
    window.matchMedia = ((query: string) => {
      const breakpoint = query.includes('max-width')
      return {
        get matches() {
          return breakpoint && small
        },
        media: query,
        addEventListener(_type: string, fn: () => void) {
          if (breakpoint) listeners.add(fn)
        },
        removeEventListener(_type: string, fn: () => void) {
          listeners.delete(fn)
        },
      } as unknown as MediaQueryList
    }) as typeof window.matchMedia
  })

  afterEach(() => {
    window.matchMedia = realMatchMedia
  })

  it('gathers floating panes into a closed drawer behind one round button, without the notch', () => {
    const a = new Pane({ title: 'A' })
    const b = new Pane({ title: 'B' })

    expect(document.querySelector('.tiao-notch')).toBeNull()
    expect(drawer().classList.contains('tiao-dock-drawer')).toBe(true)
    expect(a.docked && b.docked).toBe(true)
    expect(a.element.parentElement).toBe(document.querySelector('.tiao-dock-body'))
    // the same search + settings header the desktop sidebar has
    expect(drawer().querySelectorAll('.tiao-dock-search, .tiao-dock-gear')).toHaveLength(2)
    expect(drawer().getAttribute('role')).toBe('region')
    expect(drawer().getAttribute('aria-label')).toBe('Debug panes')
    expect(drawer().hasAttribute('inert')).toBe(true)

    expect(document.querySelectorAll('.tiao-drawer-controls')).toHaveLength(1)
    expect(button().matches('[class^="tiao-"]')).toBe(true)
    expect(button().getAttribute('aria-label')).toBe('Debug settings')
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(button().getAttribute('aria-controls')).toBe(drawer().id)
    expect(button().querySelector('.tiao-logo')).not.toBeNull()
    expect(row().dataset.tiaoCorner).toBe('bottom-right')
    // wears the drawer's theme
    expect(button().classList.contains('tiao-theme-dark')).toBe(true)
    // the desktop sidebar's saved layout is never written
    expect(localStorage.getItem('tiao:dock')).toBeNull()

    a.dispose()
    b.dispose()
    expect(document.querySelector('.tiao-drawer-controls')).toBeNull()
    expect(document.querySelector('.tiao-dock')).toBeNull()
  })

  it('the button slides the drawer open and pushes the page up, restoring its padding on close', () => {
    document.body.style.setProperty('padding-block-end', '12px')
    document.body.style.setProperty('padding-inline-start', '4px')
    const pane = new Pane()

    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(drawer().classList.contains('tiao-open')).toBe(true)
    expect(drawer().hasAttribute('inert')).toBe(false)
    expect(document.body.style.getPropertyValue('padding-block-end')).toBe(
      'var(--tiao-drawer-height)',
    )
    // the drawer sits under the page, so its sides are left alone
    expect(document.body.style.getPropertyValue('padding-inline-start')).toBe('4px')
    expect(document.documentElement.classList.contains('tiao-docked')).toBe(false)

    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(drawer().hasAttribute('inert')).toBe(true)
    expect(document.body.style.getPropertyValue('padding-block-end')).toBe('12px')

    // a page that changed its own padding in between gets that back
    document.body.style.setProperty('padding-block-end', '20px')
    button().click()
    pane.dispose()
    expect(document.body.style.getPropertyValue('padding-block-end')).toBe('20px')
    expect(document.body.style.getPropertyValue('padding-inline-start')).toBe('4px')
    document.body.style.removeProperty('padding-block-end')
    document.body.style.removeProperty('padding-inline-start')
  })

  it('Escape closes the drawer and hands focus back, after any open menu inside it', () => {
    const pane = new Pane()
    button().click()
    const gear = drawer().querySelector('.tiao-dock-gear') as HTMLButtonElement
    gear.click()
    gear.focus()
    expect(drawer().querySelector('.tiao-pane-menu.tiao-open')).not.toBeNull()

    pressEscape()
    expect(drawer().querySelector('.tiao-pane-menu.tiao-open')).toBeNull()
    expect(button().getAttribute('aria-expanded')).toBe('true')

    pressEscape()
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(drawer().classList.contains('tiao-open')).toBe(false)
    expect(document.activeElement).toBe(button())
    pane.dispose()
  })

  it('crossing the breakpoint swaps between the drawer and floating panes in both directions', () => {
    setSmall(false)
    const pane = new Pane({ anchor: 'top-right' })
    expect(document.querySelector('.tiao-notch')).not.toBeNull()
    expect(document.querySelector('.tiao-drawer-controls')).toBeNull()
    expect(pane.element.style.right).toBe('8px')

    setSmall(true)
    expect(document.querySelector('.tiao-notch')).toBeNull()
    expect(pane.docked).toBe(true)
    expect(drawer().classList.contains('tiao-dock-drawer')).toBe(true)
    button().click()

    setSmall(false)
    expect(document.querySelector('.tiao-drawer-controls')).toBeNull()
    expect(document.querySelector('.tiao-dock')).toBeNull()
    expect(document.querySelectorAll('.tiao-notch')).toHaveLength(1)
    expect(pane.docked).toBe(false)
    expect(pane.element.classList.contains('tiao-floating')).toBe(true)
    expect(pane.element.parentElement).toBe(document.body)
    expect(pane.element.style.right).toBe('8px')
    expect(document.body.style.getPropertyValue('padding-block-end')).toBe('')
    expect(localStorage.getItem('tiao:dock')).toBeNull()
    pane.dispose()
  })

  it('a docked desktop session keeps its sidebar side and width through a small-screen stint', () => {
    setSmall(false)
    localStorage.setItem('tiao:dock', JSON.stringify({ docked: true, side: 'right', width: 360 }))
    document.body.style.setProperty('padding-inline-end', '10px')
    const pane = new Pane()
    const inset = () => document.documentElement.style.getPropertyValue('--tiao-dock-inset-end')
    expect(document.body.style.getPropertyValue('padding-inline-end')).toBe(
      'var(--tiao-dock-inset-end)',
    )

    setSmall(true)
    expect(drawer().classList.contains('tiao-dock-drawer')).toBe(true)
    expect(document.body.style.getPropertyValue('padding-inline-end')).toBe('10px')
    expect(inset()).toBe('0px')
    expect(document.documentElement.classList.contains('tiao-docked')).toBe(false)

    setSmall(false)
    expect(drawer().classList.contains('tiao-dock-drawer')).toBe(false)
    expect(drawer().classList.contains('tiao-dock-end')).toBe(true)
    expect(drawer().hasAttribute('inert')).toBe(false)
    expect(drawer().hasAttribute('role')).toBe(false)
    expect(pane.docked).toBe(true)
    expect(inset()).toBe('calc(var(--tiao-dock-width, 300px) + var(--tiao-dock-gap) * 2)')
    expect(document.documentElement.style.getPropertyValue('--tiao-dock-width')).toBe('360px')
    expect(document.body.style.getPropertyValue('padding-inline-end')).toBe(
      'var(--tiao-dock-inset-end)',
    )
    expect(JSON.parse(localStorage.getItem('tiao:dock')!)).toEqual({
      docked: true,
      side: 'right',
      width: 360,
    })

    pane.dispose()
    expect(document.body.style.getPropertyValue('padding-inline-end')).toBe('10px')
    document.body.style.removeProperty('padding-inline-end')
  })

  it('dragging the button glides it to the nearest corner and remembers it; a tap still toggles', async () => {
    const pane = new Pane()
    const press = (type: string, x: number, y: number) =>
      button().dispatchEvent(
        new MouseEvent(type, { button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true }),
      )

    // within the slop it is a tap, not a drag
    press('pointerdown', 1000, 740)
    press('pointermove', 1004, 742)
    press('pointerup', 1004, 742)
    expect(row().dataset.tiaoCorner).toBe('bottom-right')
    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('true')

    press('pointerdown', 1000, 740)
    press('pointermove', 400, 300)
    expect(row().style.transform).toBe('translate(-600px, -440px)')
    press('pointerup', 120, 90)
    // the click the drag's release produces must not toggle the drawer
    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(row().dataset.tiaoCorner).toBe('top-left')
    expect(row().style.transform).toBe('')
    expect(JSON.parse(localStorage.getItem('tiao:mobile')!)).toEqual({ corner: 'top-left' })

    await new Promise((resolve) => setTimeout(resolve, 0))
    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('false')

    pane.dispose()
    const revived = new Pane()
    expect(row().dataset.tiaoCorner).toBe('top-left')
    revived.dispose()
  })

  it('presses on the drawer controls never reach the page, and the toggle still drags', () => {
    const pane = new Pane()
    const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'click']
    const seen: string[] = []
    const onWindow = (e: Event) => seen.push(e.type)
    for (const type of types) window.addEventListener(type, onWindow)
    const press = (el: HTMLElement, type: string, x: number, y: number) =>
      el.dispatchEvent(
        new MouseEvent(type, { button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true }),
      )

    press(button(), 'pointerdown', 1000, 740)
    press(button(), 'pointerup', 1000, 740)
    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    const undo = row().querySelector('[aria-label="Undo"]') as HTMLButtonElement
    press(undo, 'pointerdown', 900, 740)
    press(undo, 'mousedown', 900, 740)
    press(undo, 'pointerup', 900, 740)
    undo.dispatchEvent(new Event('touchstart', { bubbles: true }))

    press(button(), 'pointerdown', 1000, 740)
    press(button(), 'pointermove', 100, 100)
    press(button(), 'pointerup', 100, 100)
    expect(row().dataset.tiaoCorner).toBe('top-left')
    expect(seen).toEqual([])

    // the page still hears its own presses
    press(document.body, 'pointerup', 10, 10)
    expect(seen).toEqual(['pointerup'])

    for (const type of types) window.removeEventListener(type, onWindow)
    pane.dispose()
  })

  it('the open drawer adds global undo, redo, and reset beside the toggle', async () => {
    const params = { speed: 0 }
    const pane = new Pane({ id: 'drawer-history' })
    const speed = pane.addBinding(params, 'speed')
    const action = (label: string) =>
      row().querySelector(`[aria-label="${label}"]`) as HTMLButtonElement

    // the toggle leads; CSS puts the actions on its side facing the middle
    expect([...row().children].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Debug settings',
      'Undo',
      'Redo',
      'Reset',
    ])
    for (const label of ['Undo', 'Redo', 'Reset']) {
      expect(action(label).classList.contains('tiao-drawer-button')).toBe(true)
      expect(action(label).classList.contains('tiao-theme-dark')).toBe(true)
      expect(action(label).querySelector('.tiao-icon')).not.toBeNull()
    }
    expect(action('Reset').querySelector('.tiao-icon-rotate-ccw')).not.toBeNull()

    // shown with the drawer, gone with it
    expect(row().classList.contains('tiao-open')).toBe(false)
    button().click()
    expect(row().classList.contains('tiao-open')).toBe(true)

    // the same global history the notch walks, kept in step as values change
    speed.value.set(3)
    await Promise.resolve()
    expect(action('Undo').disabled).toBe(false)
    action('Undo').click()
    expect(params.speed).toBe(0)
    await Promise.resolve()
    expect(action('Redo').disabled).toBe(false)
    action('Redo').click()
    expect(params.speed).toBe(3)

    action('Reset').click()
    expect(params.speed).toBe(0)

    while (Pane.canUndo()) Pane.undo()
    await Promise.resolve()
    expect(action('Undo').disabled).toBe(true)

    button().click()
    expect(row().classList.contains('tiao-open')).toBe(false)
    pane.dispose()
  })

  it('a held label in the drawer is a plain tap, while a wide screen still scrubs from it', () => {
    vi.useFakeTimers()
    const params = { speed: 1 }
    const pane = new Pane()
    const binding = pane.addBinding(params, 'speed', { min: 0, max: 4, step: 0.01 })
    const label = binding.element.querySelector('.tiao-label') as HTMLElement
    const input = binding.element.querySelector('.tiao-num-input') as HTMLInputElement
    const layer = () => document.querySelector('.tiao-cursor-layer')
    const hold = () => {
      label.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
      )
      vi.advanceTimersByTime(200)
    }
    const release = () =>
      label.dispatchEvent(
        new MouseEvent('pointerup', { button: 0, clientX: 25, clientY: 10, bubbles: true }),
      )

    hold()
    expect(layer()).toBeNull()
    release()
    label.click()
    expect(input.readOnly).toBe(false)
    expect(params.speed).toBe(1)
    input.blur()

    setSmall(false)
    hold()
    expect(layer()).not.toBeNull()
    release()
    expect(layer()).toBeNull()
    pane.dispose()
    vi.useRealTimers()
  })

  it('hiding every pane maps to the closed drawer and leaves the saved hidden flag alone', () => {
    localStorage.setItem('tiao:notch', JSON.stringify({ hidden: true }))
    const pane = new Pane()
    expect(pane.hidden).toBe(false)
    expect(drawer().classList.contains('tiao-hidden')).toBe(false)

    expect(Pane.toggleAll()).toBe(false)
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(Pane.toggleAll()).toBe(true)
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(JSON.parse(localStorage.getItem('tiao:notch')!).hidden).toBe(true)

    // back on a wide screen the hidden session is hidden again
    setSmall(false)
    expect(pane.hidden).toBe(true)
    pane.dispose()
  })

  it('toggling the dock on a small screen only changes what a wide screen restores', () => {
    const pane = new Pane()
    expect(Pane.toggleDock()).toBe(true)
    expect(drawer().classList.contains('tiao-dock-drawer')).toBe(true)
    expect(JSON.parse(localStorage.getItem('tiao:dock')!).docked).toBe(true)

    setSmall(false)
    expect(drawer().classList.contains('tiao-dock-drawer')).toBe(false)
    expect(pane.docked).toBe(true)
    expect(document.querySelector('.tiao-notch-dock')?.getAttribute('aria-pressed')).toBe('true')
    pane.dispose()
  })
})

describe('plugin registry', () => {
  it('lets custom global plugins claim values before builtins', () => {
    registerPlugin({
      id: 'stars',
      type: 'input',
      accept: (v, o) => typeof v === 'number' && o.view === 'stars',
      create: (ctx) => {
        const el = document.createElement('div')
        el.className = 'stars'
        el.textContent = '★'.repeat(ctx.value.get() as number)
        return { element: el }
      },
    })
    const pane = new Pane()
    const binding = pane.addBinding({ rating: 3 }, 'rating', { view: 'stars' })
    expect(binding.element.querySelector('.stars')?.textContent).toBe('★★★')
    pane.dispose()
  })

  it('supports per-pane plugins that do not leak to other panes', () => {
    const paneA = new Pane()
    const paneB = new Pane()
    paneA.registerPlugin({
      id: 'local',
      type: 'blade',
      accept: (p) => p['view'] === 'local',
      create: () => ({ element: document.createElement('div') }),
    })
    expect(() => paneA.addBlade({ view: 'local' })).not.toThrow()
    expect(() => paneB.addBlade({ view: 'local' })).toThrow(/no blade plugin/)
    paneA.dispose()
    paneB.dispose()
  })
})

describe('color model', () => {
  it('reports sRGB gamut limits in oklch', () => {
    // pure sRGB red is on the gamut boundary
    expect(oklchInGamut(0.6279, 0.2576, 29.23)).toBe(true)
    expect(oklchInGamut(0.6279, 0.3, 29.23)).toBe(false)
    // near-white can carry almost no chroma
    expect(maxChroma(0.99, 200)).toBeLessThan(0.02)
    const m = maxChroma(0.6279, 29.23)
    expect(m).toBeGreaterThan(0.25)
    expect(oklchInGamut(0.6279, m, 29.23)).toBe(true)
  })

  it('Display-P3 extends past sRGB for saturated oklch hues', () => {
    // same red hue: P3 can hold more chroma than sRGB
    expect(oklchInGamut(0.6279, 0.28, 29.23)).toBe(false)
    expect(oklchInP3Gamut(0.6279, 0.28, 29.23)).toBe(true)
    expect(maxChromaP3(0.6279, 29.23)).toBeGreaterThan(maxChroma(0.6279, 29.23))
  })

  it('round-trips formats', () => {
    const hex = parseColor('#ff8800')
    expect(hex?.format).toBe('hex')
    expect(serializeColor(hex!.rgba, hex!.format)).toBe('#ff8800')

    const rgba = parseColor('rgba(10, 20, 30, 0.5)')
    expect(rgba?.format).toBe('rgba-string')
    expect(serializeColor(rgba!.rgba, rgba!.format)).toBe('rgba(10, 20, 30, 0.5)')

    const obj = parseColor({ r: 1, g: 2, b: 3 })
    expect(obj?.format).toBe('object')
    expect(serializeColor(obj!.rgba, obj!.format)).toEqual({ r: 1, g: 2, b: 3 })

    const short = parseColor('#f80')
    expect(short?.rgba).toEqual({ r: 255, g: 136, b: 0, a: 1 })
  })

  it('parses and round-trips oklch/oklab', () => {
    const lch = parseColor('oklch(0.7 0.15 200)')
    expect(lch?.format).toBe('oklch')
    // teal-ish: green/blue dominant
    expect(lch!.rgba.g).toBeGreaterThan(lch!.rgba.r)
    const out = serializeColor(lch!.rgba, 'oklch') as string
    const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(out)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBeCloseTo(0.7, 1)
    expect(Number(m![2])).toBeCloseTo(0.15, 1)
    // slight hue drift is expected: the color is gamut-clipped into sRGB
    expect(Number(m![3])).toBeCloseTo(200, -1)

    const lab = parseColor('oklab(62.8% -0.1 0.1 / 50%)')
    expect(lab?.format).toBe('oklab-alpha')
    expect(lab!.rgba.a).toBeCloseTo(0.5)
    expect(serializeColor(lab!.rgba, 'oklab-alpha')).toMatch(
      /^oklab\(0\.62\d* -0\.\d+ 0\.\d+ \/ 0\.5\)$/,
    )

    // white round-trips losslessly enough
    const white = parseColor('oklch(1 0 0)')
    expect(white!.rgba.r).toBeGreaterThan(254)
    expect(white!.rgba.g).toBeGreaterThan(254)
    expect(white!.rgba.b).toBeGreaterThan(254)
  })
})

describe('showIf and construction-time visibility', () => {
  it('applies static hidden and disabled at construction', () => {
    const pane = new Pane()
    const binding = pane.addBinding({ n: 1 }, 'n', { hidden: true, disabled: true })
    expect(binding.hidden).toBe(true)
    expect(binding.disabled).toBe(true)
    expect(binding.element.classList.contains('tiao-hidden')).toBe(true)
    expect(binding.element.classList.contains('tiao-disabled')).toBe(true)
    pane.dispose()
  })

  it('hides a binding when showIf is false and re-shows after a dropdown change', () => {
    const params = { mode: 'orbit', wavelength: 1 }
    const pane = new Pane()
    pane.addBinding(params, 'mode', { options: { Orbit: 'orbit', Wave: 'wave' } })
    const wavelength = pane.addBinding(params, 'wavelength', {
      showIf: () => params.mode === 'wave',
    })
    expect(wavelength.hidden).toBe(true)

    const mode = pane.children[0] as unknown as { value: { set: (v: string, m: object) => void } }
    mode.value.set('wave', { source: 'ui', last: true })
    expect(params.mode).toBe('wave')
    expect(wavelength.hidden).toBe(false)

    mode.value.set('orbit', { source: 'ui', last: true })
    expect(wavelength.hidden).toBe(true)
    pane.dispose()
  })

  it('hides a folder when showIf is false', () => {
    const params = { mode: 'a', extra: 1 }
    const pane = new Pane()
    pane.addBinding(params, 'mode', { options: { A: 'a', B: 'b' } })
    const folder = pane.addFolder({ title: 'Extra', showIf: () => params.mode === 'b' })
    folder.addBinding(params, 'extra')
    expect(folder.hidden).toBe(true)

    const mode = pane.children[0] as unknown as { value: { set: (v: string, m: object) => void } }
    mode.value.set('b', { source: 'ui', last: true })
    expect(folder.hidden).toBe(false)
    pane.dispose()
  })

  it('keeps a manual hidden = true even when showIf says visible', () => {
    const params = { mode: 'wave', n: 1 }
    const pane = new Pane()
    const mode = pane.addBinding(params, 'mode', { options: { Orbit: 'orbit', Wave: 'wave' } })
    const row = pane.addBinding(params, 'n', { showIf: () => params.mode === 'wave' })
    expect(row.hidden).toBe(false)

    row.hidden = true
    mode.value.set('wave', { source: 'ui', last: true })
    expect(row.hidden).toBe(true)
    expect(row.element.classList.contains('tiao-hidden')).toBe(true)

    // clearing the manual flag hands visibility back to the predicate
    row.hidden = false
    expect(row.hidden).toBe(false)
    pane.dispose()
  })

  it('re-runs showIf on pane.refresh() even when no binding value changed', () => {
    let flag = false
    const pane = new Pane()
    const row = pane.addBinding({ n: 1 }, 'n', { showIf: () => flag })
    expect(row.hidden).toBe(true)

    // the predicate reads state no binding tracks; refresh is the contract
    flag = true
    pane.refresh()
    expect(row.hidden).toBe(false)
    pane.dispose()
  })

  it('skips mid-drag updates when re-evaluating showIf', () => {
    const params = { gain: 0, n: 1 }
    const pane = new Pane()
    const gain = pane.addBinding(params, 'gain', { min: 0, max: 1 })
    const row = pane.addBinding(params, 'n', { showIf: () => params.gain > 0.5 })
    expect(row.hidden).toBe(true)
    gain.value.set(0.9, { source: 'ui', last: false })
    expect(row.hidden).toBe(true)
    gain.value.set(0.9, { source: 'ui', last: true })
    expect(row.hidden).toBe(false)
    pane.dispose()
  })
})

describe('slider readout dodging', () => {
  const geo = { trackWidth: 200, handleInset: 5, handleSize: 2, padding: 6 }
  // 4 digits of a 6px-wide mono face; at rest they span x 170..194
  const text = 24

  it('stays home until the handle reaches the digits, then rides on its far side', () => {
    expect(readoutOffset(geo, 50, text, 'end', false)).toEqual({ dodged: false, shift: 0 })
    // bar 163..165: 5px clear, still home
    expect(readoutOffset(geo, 85, text, 'end', false)).toEqual({ dodged: false, shift: 0 })
    // bar 165..167: 3px clear, so the digits hop left and end 4px before it
    expect(readoutOffset(geo, 86, text, 'end', false)).toEqual({ dodged: true, shift: -33 })
    // at max the bar stops at its inset; the digits sit just inside it
    expect(readoutOffset(geo, 100, text, 'end', true)).toEqual({ dodged: true, shift: -5 })
  })

  it('needs extra clearance to hop home, so it never flickers at the edge', () => {
    expect(readoutOffset(geo, 84, text, 'end', false).dodged).toBe(false)
    expect(readoutOffset(geo, 84, text, 'end', true).dodged).toBe(true)
    expect(readoutOffset(geo, 83, text, 'end', true).dodged).toBe(false)
  })

  it('mirrors for a start readout and gives up when the far side has no room', () => {
    expect(readoutOffset(geo, 0, text, 'start', false)).toEqual({ dodged: true, shift: 5 })
    expect(readoutOffset(geo, 40, text, 'start', false)).toEqual({ dodged: false, shift: 0 })
    const narrow = { ...geo, trackWidth: 30 }
    expect(readoutOffset(narrow, 100, text, 'end', false)).toEqual({ dodged: false, shift: 0 })
  })

  it('keeps a start readout clear of the fill end, as a pinned label does', () => {
    // text spans 6..30; bar 35..37 is 5px clear
    expect(readoutOffset(geo, 21, text, 'start', false, 'end')).toEqual({ dodged: false, shift: 0 })
    // bar 33..35: 3px clear, so the label hops right and starts 4px after it
    expect(readoutOffset(geo, 20, text, 'start', false, 'end')).toEqual({ dodged: true, shift: 33 })
    // empty, the bar rests at its inset and the label just after it
    expect(readoutOffset(geo, 0, text, 'start', true, 'end')).toEqual({ dodged: true, shift: 5 })
  })
})

describe('number utils', () => {
  it('snaps without float noise', () => {
    expect(snap(0.30000000000000004, 0.1)).toBe(0.3)
    expect(snap(7, 5)).toBe(5)
  })
  it('formats according to step', () => {
    // keep step precision so 5.0 stays "5.0" next to 4.9
    expect(formatNumber(5, 0.1)).toBe('5.0')
    expect(formatNumber(4.9, 0.1)).toBe('4.9')
    expect(formatNumber(0.5, 0.01)).toBe('0.50')
    expect(formatNumber(3, 1)).toBe('3')
    // finer Alt-nudge digits still show when present
    expect(formatNumber(5.01, 0.1)).toBe('5.01')
    expect(formatNumber(0.1 + 0.2, 0.01)).toBe('0.30')
    expect(formatNumber(1.9999999999999998, 1)).toBe('2')
    expect(formatNumber(-1e-14, 0.1)).toBe('-0.0')
    expect(formatNumber(0.5, 1e-15)).toBe('0.500000000000')
    expect(formatNumber(1e21, 0.01)).toBe('1e+21')
    expect(formatNumber(-0)).toBe('0')
  })
})
