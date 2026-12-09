import { z } from 'zod'
import { ContentPart } from '../../common.js'
import { MAX_PROMPT_ATTACHMENTS } from '../../limits.js'

/**
 * 一轮输入的完整内容：文字 + 粘贴的附件（截图与文件）。附件数量受 `MAX_PROMPT_ATTACHMENTS`
 * 限制，超过时由 schema 直接拒绝（界面在粘贴时也会提示）。
 */
export const PromptContent = z
  .array(ContentPart)
  .min(1)
  .refine(
    (parts) =>
      parts.filter((part) => part.type === 'image' || part.type === 'file').length <=
      MAX_PROMPT_ATTACHMENTS,
    { message: `at most ${MAX_PROMPT_ATTACHMENTS} attachments` },
  )
