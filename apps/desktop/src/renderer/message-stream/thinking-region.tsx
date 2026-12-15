/** 思考区展示：折叠头与正文样式（无背景）。 */
import { ChevronRight, Lightbulb } from 'lucide-react'
import { memo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Collapsible, CollapsibleContent, CollapsibleTrigger, cn } from '../ui/index.js'

export function ThinkingBody({
  children,
  streaming = false,
}: {
  readonly children: ReactNode
  readonly streaming?: boolean | undefined
}) {
  return (
    <div
      data-thinking-body=""
      className={cn(
        'mt-1 mb-1.5 ml-[25px] border-l-hairline border-l-hair pl-3 text-ui leading-relaxed whitespace-pre-wrap text-faint',
        streaming && 'stream-caret-anchor',
      )}
    >
      {children}
      {streaming ? <span aria-hidden className="stream-caret" /> : null}
    </div>
  )
}

/** 思考过程：默认折叠，收起时显示可换行的摘要，点开看全文；仅含空白时不渲染空折叠框。 */
export const Reasoning = memo(function Reasoning({
  text,
  mountCollapsed = false,
  streaming = false,
}: {
  readonly text: string
  readonly mountCollapsed?: boolean | undefined
  readonly streaming?: boolean | undefined
}) {
  const { t } = useTranslation('session')
  const [open, setOpen] = useState(false)
  const body = text.trim()
  const summary = body.replace(/\s+/g, ' ')
  if (summary === '') return null
  const onOpenChange = (next: boolean) => setOpen(next)
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="max-w-full">
      <CollapsibleTrigger
        aria-label={t('message.reasoning')}
        className={cn(
          'group/reasoning -mx-[7px] grid min-h-[26px] w-full cursor-pointer items-start gap-x-[7px] rounded-item px-[7px] py-1 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent',
          open ? 'grid-cols-[18px_auto_14px]' : 'grid-cols-[18px_auto_minmax(0,1fr)_14px]',
        )}
      >
        <span className="flex h-[18px] w-[18px] items-center">
          <Lightbulb aria-hidden className="size-[13px] shrink-0 text-muted opacity-70" />
        </span>
        <span className="flex h-[18px] shrink-0 items-center text-micro font-medium tracking-[.04em] text-muted">
          {t('message.reasoningShort')}
        </span>
        {!open && (
          <span className="min-w-0 line-clamp-1 text-note leading-snug break-words whitespace-normal text-faint">
            {summary}
          </span>
        )}
        <ChevronRight
          aria-hidden
          className={cn(
            'mt-0.5 size-3.5 shrink-0 text-faint opacity-40 transition-transform duration-150 group-hover/reasoning:opacity-70',
            open && 'rotate-90 opacity-70',
          )}
        />
      </CollapsibleTrigger>
      {mountCollapsed ? (
        <CollapsibleContent forceMount aria-hidden={!open} className={cn(!open && 'hidden')}>
          <ThinkingBody streaming={streaming && open}>{body}</ThinkingBody>
        </CollapsibleContent>
      ) : (
        <CollapsibleContent>
          {open && <ThinkingBody streaming={streaming && open}>{body}</ThinkingBody>}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
})
