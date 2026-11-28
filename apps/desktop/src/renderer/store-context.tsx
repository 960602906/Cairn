/**
 * 把会话 store 提供给组件（M0-15b）。组件用 `useSessionStore(selector)` 读取状态与动作。
 */
import { createContext, useContext, type ReactNode } from 'react'
import { useStore } from 'zustand'
import type { SessionActions, SessionState, SessionStore } from './session-store.js'

export const SessionStoreContext = createContext<SessionStore | undefined>(undefined)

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
 * 取 store 本体（不订阅，P2-3）：只在调用动作、不需要跟随状态变化重渲染时用。
 * 动作引用在 store 创建后不变，直接调用是安全的。
 */
export function useSessionStoreApi(): SessionStore {
  const store = useContext(SessionStoreContext)
  if (!store) throw new Error('useSessionStore must be used inside SessionStoreProvider')
  return store
}
