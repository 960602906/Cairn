/**
 * 把会话 store 提供给组件（M0-15b）。组件用 `useSessionStore(selector)` 读取状态与动作。
 */
import { createContext, useContext, type ReactNode } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { SessionActions, SessionState, SessionStore } from './session-store.js'

export const SessionStoreContext = createContext<SessionStore | undefined>(undefined)

const fallbackStore = createStore<Partial<SessionState & SessionActions>>(() => ({}))

export function SessionStoreProvider({
  store,
  children,
}: {
  readonly store: SessionStore
  readonly children: ReactNode
}) {
  return <SessionStoreContext.Provider value={store}>{children}</SessionStoreContext.Provider>
}

export function useSessionStore<T>(selector: (state: SessionState & SessionActions) => T): T {
  const store = useContext(SessionStoreContext)
  if (!store) throw new Error('useSessionStore must be used inside SessionStoreProvider')
  return useStore(store, selector)
}

/**
 * 可选读取 store：组件在测试里可能脱离 `SessionStoreProvider` 独立渲染，此时返回 selector 对空状态的取值。
 */
export function useOptionalSessionStore<T>(
  selector: (state: Partial<SessionState & SessionActions>) => T,
): T {
  const store = useContext(SessionStoreContext)
  return useStore(
    (store ?? fallbackStore) as StoreApi<Partial<SessionState & SessionActions>>,
    selector,
  )
}

/**
 * 取 store 本体（不订阅，P2-3）：只在调用动作、不需要跟随状态变化重渲染时用。
 * 动作引用在 store 创建后不变，直接调用是安全的。
 */
export function useSessionStoreApi(): SessionStore {
  const store = useContext(SessionStoreContext)
  if (!store) throw new Error('useSessionStore must be used inside SessionStoreProvider')
  return store
}
