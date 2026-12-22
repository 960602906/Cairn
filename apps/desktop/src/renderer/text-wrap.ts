/**
 * Break long unbroken strings (URLs, encoded paths, tokens) inside width-capped columns
 * without forcing horizontal overflow. Chat prose, links, and inline tokens share these.
 */
export const breakLongUnbrokenClass = 'break-words [overflow-wrap:anywhere]'

/** `whitespace-pre-wrap` blocks that must still wrap very long lines. */
export const preWrapBreakClass = `whitespace-pre-wrap ${breakLongUnbrokenClass}`
