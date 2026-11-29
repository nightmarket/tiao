import type { PaneOptions } from '../core'
import type { PaneSetup } from './index'

export function isTiaoEnabled(): boolean {
  return false
}
export function setTiaoEnabled(_enabled: boolean): void {}
export function setTiaoStorage(_enabled: boolean): void {}

export function mountPane(_setup: PaneSetup): () => void
export function mountPane(_options: PaneOptions, _setup: PaneSetup): () => void
export function mountPane(
  _optionsOrSetup: PaneOptions | PaneSetup,
  _setup?: PaneSetup,
): () => void {
  return () => {}
}
