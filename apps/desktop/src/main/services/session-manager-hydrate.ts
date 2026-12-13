/**
 * 会话管理器里的图片内容水合（ADR-0052）：事件里只有 blob 引用，发给宿主前补 base64，
 * 落库前再去掉 `data`。拆成独立模块，让会话管理器只关心调度。
 */
import type { CanonicalMessage, ContentPart } from '@cairn/protocol'

export type ReadBlob = (hash: string) => Promise<Uint8Array | undefined>

export interface ContentHydration {
  /** 有没有需要从 blob 存储补内容的图片片段。 */
  needsImageData(content: readonly ContentPart[]): boolean
  /**
   * 图片附件（ADR-0052）：事件里只有 blob 引用，宿主需要 base64 内容。只在发给宿主前填入；
   * 读不到时保持原样，由运行时用占位文字代替，不让整条消息失败。
   */
  hydrateContent(
    content: readonly ContentPart[],
    cache?: Map<string, Promise<string | undefined>>,
  ): Promise<ContentPart[]>
  hydrateHistory(history: readonly CanonicalMessage[]): Promise<CanonicalMessage[]>
  /**
   * 渲染进程不应带 `data`：落库前去掉，图片内容只留在 blob 存储里（ADR-0052）。
   * 编辑重发与重新生成从事件读回内容时也不会带上它。
   */
  persistableContent(content: readonly ContentPart[]): ContentPart[]
}

export function createContentHydration(readBlob: ReadBlob | undefined): ContentHydration {
  const needsImageData = (content: readonly ContentPart[]): boolean =>
    readBlob !== undefined &&
    content.some((part) => part.type === 'image' && part.data === undefined)

  async function hydrateContent(
    content: readonly ContentPart[],
    cache?: Map<string, Promise<string | undefined>>,
  ): Promise<ContentPart[]> {
    if (readBlob === undefined || !content.some((part) => part.type === 'image')) {
      return [...content]
    }
    const load = async (blobRef: string): Promise<string | undefined> => {
      try {
        const bytes = await readBlob(blobRef)
        return bytes === undefined ? undefined : Buffer.from(bytes).toString('base64')
      } catch {
        return undefined
      }
    }
    return Promise.all(
      content.map(async (part) => {
        if (part.type !== 'image' || part.data !== undefined) return part
        let pending = cache?.get(part.blobRef)
        if (cache && pending === undefined) {
          pending = load(part.blobRef)
          cache.set(part.blobRef, pending)
        }
        const data = await (pending ?? load(part.blobRef))
        if (data === undefined) cache?.delete(part.blobRef)
        return data === undefined ? part : { ...part, data }
      }),
    )
  }

  async function hydrateHistory(history: readonly CanonicalMessage[]): Promise<CanonicalMessage[]> {
    if (
      readBlob === undefined ||
      !history.some(
        (message) =>
          message.role !== 'summary' && message.content.some((part) => part.type === 'image'),
      )
    ) {
      return [...history]
    }
    // 同一张图片可能在多轮里重复出现：按 blobRef 只读一次、编码一次（缓存 in-flight Promise）。
    const cache = new Map<string, Promise<string | undefined>>()
    return Promise.all(
      history.map(async (message) =>
        message.role === 'summary'
          ? message
          : { ...message, content: await hydrateContent(message.content, cache) },
      ),
    )
  }

  const persistableContent = (content: readonly ContentPart[]): ContentPart[] =>
    content.map((part) =>
      part.type === 'image' && part.data !== undefined
        ? { type: 'image', blobRef: part.blobRef, mimeType: part.mimeType }
        : part,
    )

  return { needsImageData, hydrateContent, hydrateHistory, persistableContent }
}
