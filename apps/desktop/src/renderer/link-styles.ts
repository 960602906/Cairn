import { breakLongUnbrokenClass } from './text-wrap.js'

/**
 * 聊天里可点链接的强调样式（视觉规范 §6）：下划线 + 强调色。
 * Markdown 正文、文件引用按钮与用户消息里的链接共用同一串，避免各写一遍后走样。
 */
export const linkClass = `text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent ${breakLongUnbrokenClass}`
