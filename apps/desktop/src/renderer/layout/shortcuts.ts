/** 快捷键（M2-02）：macOS 用 ⌘，其他平台用 Ctrl。 */

export const isMacPlatform = (platform: string = navigator.platform): boolean =>
  platform.toLowerCase().startsWith('mac')

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>
type ModEvent = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>

function hasPrimaryMod(event: ModEvent, platform?: string, shift = false): boolean {
  const mod = isMacPlatform(platform) ? event.metaKey : event.ctrlKey
  return mod && event.shiftKey === shift && !event.altKey
}

/** 键盘事件目标是否为可编辑控件（输入框、文本域或 contentEditable）。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return true
  return target instanceof HTMLElement && target.isContentEditable
}

/** 可按 Enter / 空格激活的交互控件；全局单键快捷键遇到它们要让给控件自身的默认行为。 */
const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'summary',
  'select',
  'input',
  'textarea',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
].join(', ')

/** 键盘事件目标是否落在交互控件内（含控件的子元素）。 */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest(INTERACTIVE_SELECTOR) !== null
}

/** 请求聚焦输入框的窗口事件：`⌘L` 由根组件派发，当前挂载的输入框自行响应。 */
export const COMPOSER_FOCUS_EVENT = 'cairn:focus-composer'

/** 向当前挂载的输入框追加引用文本并聚焦（如从 Git 提交图引用提交）。 */
export const COMPOSER_INSERT_EVENT = 'cairn:insert-composer'

/** “新对话”的快捷键提示。 */
export const newChatShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘N' : 'Ctrl N'

/** 按键是否为“新对话”（⌘N / Ctrl+N，不带 Shift 与 Alt）。 */
export function isNewChatKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key.toLowerCase() === 'n'
}

/** “设置”的快捷键提示（M2-09）。 */
export const settingsShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘,' : 'Ctrl ,'

/** 按键是否为“设置”（⌘, / Ctrl+,，不带 Shift 与 Alt）。 */
export function isSettingsKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key === ','
}

/** “切换 Agent”的快捷键提示（M6-08）。 */
export const agentPickerShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘.' : 'Ctrl .'

/** 按键是否为“切换 Agent”（⌘. / Ctrl+.，不带 Shift 与 Alt）。 */
export function isAgentPickerKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key === '.'
}

/** “搜索对话”的快捷键提示（M2-12）。 */
export const searchShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘K' : 'Ctrl K'

/** 按键是否为“搜索对话”（⌘K / Ctrl+K，不带 Shift 与 Alt）。 */
export function isSearchKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key.toLowerCase() === 'k'
}

/** “在对话中查找”的快捷键提示。 */
export const findShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘F' : 'Ctrl F'

/** 按键是否为“在对话中查找”（⌘F / Ctrl+F，不带 Shift 与 Alt）。 */
export function isFindKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key.toLowerCase() === 'f'
}

/** “切换计划模式”的快捷键提示（⌘⇧P / Ctrl+Shift+P）。 */
export const planShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘⇧P' : 'Ctrl Shift P'

/** 按键是否为“切换计划模式”（⌘⇧P / Ctrl+Shift+P）。 */
export function isPlanModeKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform, true) && event.key.toLowerCase() === 'p'
}

/** “中断并发送”的快捷键提示（运行中 ⌘Enter / Ctrl+Enter）。 */
export const interruptSendShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘Enter' : 'Ctrl+Enter'

/** “聚焦输入框”的快捷键提示。 */
export const focusComposerShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘L' : 'Ctrl L'

/** 按键是否为“聚焦输入框”（⌘L / Ctrl+L，不带 Shift 与 Alt）。 */
export function isFocusComposerKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key.toLowerCase() === 'l'
}

/** “收起或展开侧栏”的快捷键提示。 */
export const toggleSidebarShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘B' : 'Ctrl B'

/** 按键是否为“收起或展开侧栏”（⌘B / Ctrl+B，不带 Shift 与 Alt）。 */
export function isToggleSidebarKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key.toLowerCase() === 'b'
}

/** “收起或展开工作台”的快捷键提示。 */
export const toggleWorkbenchShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘J' : 'Ctrl J'

/** 按键是否为“收起或展开工作台”（⌘J / Ctrl+J，不带 Shift 与 Alt）。 */
export function isToggleWorkbenchKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform) && event.key.toLowerCase() === 'j'
}

/**
 * “上一个 / 下一个会话”的快捷键提示。带 Shift 的方括号在多数键盘布局上会变成花括号，
 * 因此按键判断同时接受 `[`/`{` 与 `]`/`}`。
 */
export const sessionCycleShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘⇧[ / ⌘⇧]' : 'Ctrl Shift [ / ]'

/** 按键是否为“上一个会话”（⌘⇧[ / Ctrl+Shift+[）。 */
export function isPreviousSessionKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform, true) && (event.key === '[' || event.key === '{')
}

/** 按键是否为“下一个会话”（⌘⇧] / Ctrl+Shift+]）。 */
export function isNextSessionKey(event: ShortcutEvent, platform?: string): boolean {
  return hasPrimaryMod(event, platform, true) && (event.key === ']' || event.key === '}')
}

/** “放大 / 缩小 / 实际大小”的快捷键提示（主进程走 `before-input-event`）。 */
export const zoomShortcut = (platform?: string): string =>
  isMacPlatform(platform) ? '⌘+ / ⌘- / ⌘0' : 'Ctrl + / - / 0'

/**
 * 在会话列表里按给定方向找相邻的会话：到头后回绕；当前会话不在列表里（例如刚归档）时回到第一个。
 * 列表顺序就是侧栏与搜索使用的顺序。
 */
export function adjacentSessionId(
  sessions: readonly { readonly sessionId: string }[],
  activeSessionId: string | undefined,
  delta: 1 | -1,
): string | undefined {
  if (sessions.length === 0) return undefined
  const index =
    activeSessionId === undefined
      ? -1
      : sessions.findIndex((session) => session.sessionId === activeSessionId)
  if (index === -1) return sessions[0]?.sessionId
  return sessions[(index + delta + sessions.length) % sessions.length]?.sessionId
}
