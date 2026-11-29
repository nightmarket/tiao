import { useRef } from 'react'
import type { Pane, PaneOptions } from '../core'
import { type ControlsInit, initControls, useControlValues } from './controls'
import type { ManagerApi } from './manager'
import { ControlStore } from './store'
import type { ControlsResult, Schema, TabsItem, UseControlsOptions } from './types'

/**
 * Production build of `@nightmarket/tiao/react`, picked up through the
 * `production` export condition. Values still flow — `useControls` returns the
 * schema defaults and `$set` still re-renders — but the pane, the manager, and
 * the dynamic `import('../core')` are all absent, so no debug UI reaches the
 * bundle. Bundlers that ignore the condition fall back to the development
 * entry, which is what shipped before this file existed.
 */

export function setTiaoEnabled(_enabled: boolean): void {}
export function setTiaoStorage(_enabled: boolean): void {}
export { DEFAULT_PANE_ID } from './controls'
export { ControlStore } from './store'
export type {
  ButtonGroupItem,
  ButtonItem,
  ControlsResult,
  InputDef,
  MonitorItem,
  Schema,
  SchemaItem,
  SchemaValues,
  ShowIf,
  ShowIfGet,
  TabsItem,
  UseControlsOptions,
} from './types'
export { button, buttonGroup, monitor, tabs } from './types'

/** Values without a pane: the store is real, everything pane-shaped is inert. */
class ProductionManager implements ManagerApi {
  readonly store = new ControlStore()

  constructor(readonly id: string) {}

  configure(_options: PaneOptions): void {}

  onPane(_fn: (pane: Pane) => void): () => void {
    return () => {}
  }

  getPane(): Pane | null {
    return null
  }

  setValue(key: string, value: unknown): void {
    this.store.set(key, value)
  }

  register(_folderPath: string[], _schema: Schema, _options?: UseControlsOptions): () => void {
    return () => {}
  }
}

// mirrors getManager in manager.ts; importing the real one would pull
// PaneManager (and its core import) into the production bundle
const managers = new Map<string, ProductionManager>()

export function getManager(id: string): ManagerApi {
  let m = managers.get(id)
  if (!m) {
    m = new ProductionManager(id)
    managers.set(id, m)
  }
  return m
}

export function useControls<P extends Record<string, Schema>>(
  schema: TabsItem<P>,
  options?: UseControlsOptions,
): ControlsResult<{ $tabs: TabsItem<P> }>
export function useControls<P extends Record<string, Schema>>(
  folder: string,
  schema: TabsItem<P>,
  options?: UseControlsOptions,
): ControlsResult<{ $tabs: TabsItem<P> }>
export function useControls<S extends Schema>(
  schema: S,
  options?: UseControlsOptions,
): ControlsResult<S>
export function useControls<S extends Schema>(
  folder: string,
  schema: S,
  options?: UseControlsOptions,
): ControlsResult<S>
export function useControls<S extends Schema>(
  a: string | S | TabsItem,
  b?: S | TabsItem | UseControlsOptions,
  c?: UseControlsOptions,
): ControlsResult<S> {
  // schema and pane target are captured on first render, as in the dev entry
  const stable = useRef<{
    manager: ManagerApi
    init: ControlsInit<S>
  } | null>(null)
  if (stable.current === null) {
    const init = initControls(a, b, c)
    const manager = getManager(init.paneId)
    stable.current = { manager, init }
  }
  const { manager, init } = stable.current

  return useControlValues(manager.store, init, (key, value) => manager.setValue(key, value))
}

/** No pane is ever created, so this stays null (as it does when disabled). */
export function usePane(_id?: string, _options?: PaneOptions & { enabled?: boolean }): Pane | null {
  return null
}

/**
 * The core module is not part of this build. Matching `usePane`'s documented
 * behaviour when disabled, this never resolves rather than rejecting.
 */
let coreNever: Promise<never> | null = null

export function loadCore(): Promise<never> {
  coreNever ??= new Promise<never>(() => {})
  return coreNever
}
