/**
 * 自定义斜杠命令发送前的纯准备逻辑（M13-02）：把命令声明的模式与参数引用转成发送参数。
 */
import type { DraftAttachment } from '../composer-attachments.js'
import type { AvailableComposerCommand, ComposerPromptReferences } from '../composer-shared.js'

export interface SlashCommandSend {
  readonly mode: 'normal' | 'plan'
  readonly references: ComposerPromptReferences & {
    readonly commands: readonly { name: string; args: string }[]
    readonly attachments: readonly DraftAttachment[]
  }
  readonly notice?: string
}

export function prepareSlashCommandSend(input: {
  readonly command: AvailableComposerCommand
  readonly args: string
  readonly active: boolean
  readonly planMode: boolean
  readonly references: ComposerPromptReferences
  readonly attachments: readonly DraftAttachment[]
}): SlashCommandSend {
  const notice =
    input.command.mode !== undefined && input.active ? 'composer.command.modeIgnored' : undefined
  const mode =
    input.command.mode !== undefined && !input.active
      ? input.command.mode
      : input.planMode
        ? 'plan'
        : 'normal'
  return {
    mode,
    references: {
      ...input.references,
      attachments: input.attachments,
      commands: [{ name: input.command.name, args: input.args }],
    },
    ...(notice === undefined ? {} : { notice }),
  }
}
