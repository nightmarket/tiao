import { spring } from 'motion'
import css from './styles.css?raw'

const STYLES_MARKER = '--tiao-styles-loaded'

/**
 * Motion springs. CSS transitions run them as
 * `--tiao-spring-<name>` timings ("<ms> linear(…)"), falling back to plain
 * eases where these aren't injected; JS animations use them through motion.
 */
export const SPRINGS = {
  /** pane and folder bodies opening and closing, and their carets turning */
  collapse: { type: spring, visualDuration: 0.24, bounce: 0 },
  /** a tab strip's pill sliding to the picked tab */
  select: { type: spring, visualDuration: 0.22, bounce: 0 },
  /** a row's changed dot growing in as its label makes room */
  changed: { type: spring, visualDuration: 0.2, bounce: 0 },
  /** slider readouts hopping clear of a handlebar, and moving there as a quiet row is hovered */
  dodge: { type: spring, visualDuration: 0.2, bounce: 0 },
} as const

/** Trim trailing <1% asymptotic tail on zero-bounce springs so layout transitions don't linger sub-pixel. */
function springCss(duration: number, bounce: number): string {
  const raw = spring(duration, bounce).toString()
  if (bounce !== 0) return raw
  const match = /^(\d+)ms linear\(([^)]+)\)$/.exec(raw)
  if (!match) return raw
  const ms = Number(match[1])
  const pts = match[2]!.split(',').map((s) => Number(s.trim()))
  const cut = pts.findIndex((v) => v >= 0.99)
  if (cut <= 0 || cut >= pts.length - 1) return raw
  const trimmed = [...pts.slice(0, cut), 1]
  const nextMs = Math.round((ms * cut) / (pts.length - 1))
  return `${nextMs}ms linear(${trimmed.join(', ')})`
}

let springsCss: string | null = null
function getSpringsCss(): string {
  springsCss ??= `:root { ${Object.entries(SPRINGS)
    .map(
      ([name, { visualDuration, bounce }]) =>
        `--tiao-spring-${name}: ${springCss(visualDuration, bounce)};`,
    )
    .join(' ')} }`
  return springsCss
}

/** Inject a stylesheet once per document, keyed by a data attribute (for plugins). */
export function injectCss(doc: Document, key: string, cssText: string): void {
  if (doc.querySelector(`style[${key}], link[${key}]`)) return
  const style = doc.createElement('style')
  style.setAttribute(key, '')
  style.textContent = cssText
  doc.head.append(style)
}

/** Inject the core stylesheet once per document (no-op if styles.css was imported manually). */
export function injectStyles(doc: Document): void {
  // springs come from JS, so they're injected even beside a manually imported stylesheet
  injectCss(doc, 'data-tiao-springs', getSpringsCss())

  if (doc.querySelector('style[data-tiao], link[data-tiao]')) return
  const stylesLoaded = doc.defaultView
    ?.getComputedStyle(doc.documentElement)
    .getPropertyValue(STYLES_MARKER)
    .trim()
  if (stylesLoaded) return

  // css is a string when bundled by tsup; test environments may stub css modules
  injectCss(doc, 'data-tiao', typeof css === 'string' ? css : '')
}
