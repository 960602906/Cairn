import { activeTaskLists } from './session-view/selectors.js'
import type { SessionView } from './session-view/types.js'

/** 中止或失败轮次后收回进行中的待办项，避免下次运行仍显示过期的「进行中」。 */
export function taskListPauseInProgressUpdates(
  view: SessionView,
): readonly { readonly listId: string; readonly itemId: string }[] {
  const updates: { listId: string; itemId: string }[] = []
  for (const list of activeTaskLists(view)) {
    for (const item of list.items) {
      if (item.status === 'in_progress') {
        updates.push({ listId: list.listId, itemId: item.itemId })
      }
    }
  }
  return updates
}
