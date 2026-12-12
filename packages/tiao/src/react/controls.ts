import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { ControlStore } from './store'
import {
  type ControlsResult,
  isButton,
  isButtonGroup,
  isMonitor,
  isTabs,
  itemValue,
  type Schema,
  type TabsItem,
  type UseControlsOptions,
} from './types'

/**
 * The half of `useControls` that needs no pane: argument parsing, store keys,
 * and the snapshot subscription. Shared by the development entry and the
 * production one, which has no manager to register with.
 */

export const DEFAULT_PANE_ID = 'tiao-default'

export function keyFor(folderPath: string[], name: string): string {
  return [...folderPath, name].join('.')
}

type ValueKeys = Map<string, { key: string; initial: unknown }>

export interface ControlsInit<S extends Schema> {
  paneId: string
  folderPath: string[]
  schema: S
  options: UseControlsOptions
  valueKeys: ValueKeys
  keys: string[]
}

/** Resolve the hook's overloaded arguments into everything keyed off the schema. */
export function initControls<S extends Schema>(
  a: string | S | TabsItem,
  b?: S | TabsItem | UseControlsOptions,
  c?: UseControlsOptions,
): ControlsInit<S> {
  const folder = typeof a === 'string' ? a : undefined
  const raw = (typeof a === 'string' ? b : a) as S | TabsItem
  // a bare tabs(...) schema gets an internal wrapper key; the key never
  // surfaces — tabs values are flattened and the item itself yields none
  const schema = (isTabs(raw) ? { $tabs: raw } : raw) as S
  const options = (typeof a === 'string' ? c : (b as UseControlsOptions | undefined)) ?? {}

  const paneOpt = options.pane
  const paneId = typeof paneOpt === 'string' ? paneOpt : (paneOpt?.id ?? DEFAULT_PANE_ID)
  const folderPath = folder ? folder.split('.').filter(Boolean) : []
  const valueKeys: ValueKeys = new Map()
  const keys: string[] = []
  collectValueKeys(schema, folderPath, valueKeys, keys)
  return { paneId, folderPath, schema, options, valueKeys, keys }
}

function collectValueKeys(
  schema: Schema,
  folderPath: string[],
  out: ValueKeys,
  keys: string[],
): void {
  for (const [name, item] of Object.entries(schema)) {
    if (isButton(item) || isButtonGroup(item) || isMonitor(item)) continue
    if (isTabs(item)) {
      for (const page of Object.values(item.pages)) collectValueKeys(page, folderPath, out, keys)
      continue
    }
    const key = keyFor(folderPath, name)
    keys.push(key)
    out.set(name, { key, initial: itemValue(item) })
  }
}

/**
 * Subscribe to `store` and expose the schema's values plus `$set`/`$get`.
 * `setValue` is the write path: the manager's in development (store + live
 * binding), a plain store write in production.
 *
 * Every argument is captured on the first render and must be render-stable —
 * both entries hold them in a `useRef` that is filled once.
 */
export function useControlValues<S extends Schema>(
  store: ControlStore,
  { folderPath, valueKeys, keys }: ControlsInit<S>,
  setValue: (key: string, value: unknown) => void,
): ControlsResult<S> {
  // biome-ignore lint/correctness/useExhaustiveDependencies: stable for the hook's lifetime
  const subscribe = useCallback((fn: () => void) => store.subscribe(keys, fn), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: captured on first render
  const $set = useCallback((patch: Record<string, unknown>) => {
    store.batch(() => {
      for (const [name, v] of Object.entries(patch)) {
        setValue(valueKeys.get(name)?.key ?? keyFor(folderPath, name), v)
      }
    })
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: captured on first render
  const $get = useCallback((name: string) => {
    const entry = valueKeys.get(name)
    const key = entry?.key ?? keyFor(folderPath, name)
    return store.has(key) ? store.get(key) : entry?.initial
  }, [])

  const cache = useRef<{ version: number; result: ControlsResult<S> } | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: stable for the hook's lifetime
  const getSnapshot = useCallback(() => {
    const version = store.version(keys)
    if (!cache.current || cache.current.version !== version) {
      const values: Record<string, unknown> = { $set, $get }
      for (const [name, { key, initial }] of valueKeys) {
        values[name] = store.has(key) ? store.get(key) : initial
      }
      cache.current = { version, result: values as ControlsResult<S> }
    }
    return cache.current.result
  }, [])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
