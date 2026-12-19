/**
 * `/` 指令面板的列表部分：会话输入框与新对话页共用（对齐两者的输入体验）。
 * 只负责渲染，键盘与执行逻辑在调用方。
 */
import { Fragment, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { AvailableComposerCommand } from './composer-shared.js'
import { cn, scrollIntoViewIfNeeded } from './ui/index.js'

/** 列表与选项的 id；`aria-controls` / `aria-activedescendant` 共用。 */
export const COMMAND_LIST_ID = 'composer-command-list'
export const commandOptionId = (command: { readonly id: string }) =>
  `composer-command-${command.id}`

export interface ComposerCommandListProps {
  readonly commands: readonly AvailableComposerCommand[]
  readonly activeIndex: number
  readonly onSelect: (command: AvailableComposerCommand) => void
  readonly onHover: (index: number) => void
}

export function ComposerCommandList({
  commands,
  activeIndex,
  onSelect,
  onHover,
}: ComposerCommandListProps) {
  const { t } = useTranslation('session')
  const listRef = useRef<HTMLDivElement>(null)
  const activeId = commands[activeIndex]?.id
  // 键盘上下选择时让当前项保持在可视范围内；测试环境没有 scrollIntoView 时跳过。
  useEffect(() => {
    scrollIntoViewIfNeeded(listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]'))
  }, [activeIndex, activeId, commands.length])
  return (
    <div
      ref={listRef}
      id={COMMAND_LIST_ID}
      role="listbox"
      aria-label={t('composer.command.label')}
      className="absolute inset-x-0 bottom-full z-50 mb-2 max-h-64 overflow-y-auto rounded-card bg-raise p-1 text-ui text-fg shadow-2"
    >
      {commands.length === 0 ? (
        <p className="px-2 py-2 text-note text-muted">{t('composer.command.empty')}</p>
      ) : (
        commands.map((command, index) => {
          const selected = index === activeIndex
          const groupStart = index === 0 || commands[index - 1]?.kind !== command.kind
          const description =
            command.unavailable === undefined ? command.description : t(command.unavailable)
          return (
            <Fragment key={command.id}>
              {groupStart && (
                <p className="px-2 pt-2 pb-1 text-micro text-faint">
                  {t(
                    command.kind === 'skill'
                      ? 'composer.command.group.skills'
                      : 'composer.command.group.commands',
                  )}
                </p>
              )}
              <div
                id={commandOptionId(command)}
                role="option"
                aria-selected={selected}
                aria-disabled={command.unavailable !== undefined}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onSelect(command)
                }}
                onMouseEnter={() => onHover(index)}
                className={cn(
                  'flex cursor-default select-none items-center gap-2 rounded-item px-2 py-1.5',
                  selected && 'bg-hover',
                )}
              >
                <span
                  className={cn(
                    'shrink-0 font-mono text-note',
                    command.unavailable === undefined ? 'text-fg' : 'text-faint',
                  )}
                >
                  {'/'}
                  {command.name}
                  {command.args !== 'none' && (
                    <span className="text-faint">
                      {' '}
                      {t(`composer.command.args.${command.args}`)}
                    </span>
                  )}
                </span>
                <span
                  title={description}
                  className={cn(
                    'min-w-0 flex-1 truncate text-note',
                    command.unavailable === undefined ? 'text-muted' : 'text-faint',
                  )}
                >
                  {description}
                </span>
                {(command.source === 'project' || command.source === 'global') && (
                  <span className="shrink-0 text-micro text-faint">
                    {t(`composer.command.source.${command.source}`)}
                  </span>
                )}
              </div>
            </Fragment>
          )
        })
      )}
      <p className="mt-1 border-t-hairline border-hair px-2 pt-1.5 text-micro text-faint">
        {t('composer.command.hint')}
      </p>
    </div>
  )
}
