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
