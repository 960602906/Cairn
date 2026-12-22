/**
 * 键盘移动选择时把高亮项滚进可视区。
 *
 * 列表类组件（指令面板、@ 候选、菜单、搜索、会话行）都要做同一件事，
 * 但测试环境里的元素没有 `scrollIntoView`，所以统一在这里做能力判断。
 */
export function scrollIntoViewIfNeeded(
  node: Element | null | undefined,
  block: ScrollLogicalPosition = 'nearest',
): void {
  node?.scrollIntoView?.({ block })
}

function scrollContainerFor(element: Element): HTMLElement | undefined {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return undefined
}

/**
 * 只滚动目标最近的纵向滚动容器，把目标滚到容器中央。
 *
 * 不要用 `scrollIntoView`：它会顺带滚动所有可滚动祖先（包括 `overflow-hidden` 的布局容器），
 * 把整个页面布局一起带上去。
 */
export function scrollIntoViewInContainer(
  element: Element | null | undefined,
  behavior: ScrollBehavior = 'auto',
): void {
  if (element == null) return
  const container = scrollContainerFor(element)
  if (container === undefined || typeof container.scrollTo !== 'function') return
  const targetRect = element.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const top =
    container.scrollTop +
    targetRect.top -
    containerRect.top -
    (container.clientHeight - targetRect.height) / 2
  container.scrollTo({ top: Math.max(0, top), behavior })
}
