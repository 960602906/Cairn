import { isNearDuplicate } from './memory-extract.js'
import type { MemoryProposalView } from './session-view.js'

/**
 * 合并正文近重复的记忆提议，保留同文里最新的一条（`createdAt` 更大）。
 * 与提取器 `parseMemoryExtract` 的去重规则一致，避免一张卡片里重复显示同一句。
 */
export function dedupeMemoryProposals(
  proposals: readonly MemoryProposalView[],
): readonly MemoryProposalView[] {
  const kept: MemoryProposalView[] = []
  for (const proposal of proposals) {
    const index = kept.findIndex((item) => isNearDuplicate(item.content, proposal.content))
    if (index >= 0) {
      if (proposal.createdAt >= kept[index]!.createdAt) {
        kept[index] = proposal
      }
      continue
    }
    kept.push(proposal)
  }
  return kept
}

/** 输入框上方记忆确认区使用的待处理列表：排除静默提议，去重后按出现顺序展示。 */
export function memoryProposalsForComposer(
  proposals: readonly MemoryProposalView[],
): readonly MemoryProposalView[] {
  return dedupeMemoryProposals(proposals.filter((proposal) => proposal.silent !== true))
}
