/**
 * 自定义斜杠命令发送前的纯准备逻辑（M13-02）：把命令声明的模式与参数引用转成发送参数。
 */
import type { DraftAttachment } from '../composer-attachments.js'
import type { AvailableComposerCommand, ComposerPromptReferences } from '../composer-shared.js'

/** 技能直接在面板补全；自定义命令只在菜单选中（尚未输入参数）时补全，直接回车则发送。 */
export function completeSlashCommand(
  command: Pick<AvailableComposerCommand, 'kind' | 'source'>,
  fromMenu: boolean,
): boolean {
  return (
    command.kind === 'skill' ||
    (fromMenu && (command.source === 'project' || command.source === 'global'))
  )
}

export interface SlashCommandSend {
  readonly mode: 'normal' | 'plan'
  readonly references: ComposerPromptReferences & {
    readonly commands: readonly { name: string; args: string }[]
    readonly attachments: readonly DraftAttachment[]
  }
  readonly notice?: string
}

export function slashSend(
  command: AvailableComposerCommand,
  args: string,
  active: boolean,
  planMode: boolean,
  references: ComposerPromptReferences,
  attachments: readonly DraftAttachment[],
): SlashCommandSend {
  const notice = command.mode !== undefined && active ? 'composer.command.modeIgnored' : undefined
  const mode = command.mode !== undefined && !active ? command.mode : planMode ? 'plan' : 'normal'
  return {
    mode,
    references: {
      ...references,
      attachments,
      commands: [{ name: command.name, args }],
    },
    ...(notice === undefined ? {} : { notice }),
  }
}
