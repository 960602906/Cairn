/**
 * 文件路径标签：目录可截断，文件名始终完整显示，避免窄面板把 `math.test.ts` 裁成 `mat...`。
 */
import { splitPath } from './CodeCard.js'
import { cn } from './ui/index.js'

export function PathLabel({
  path,
  className,
  nameClassName,
}: {
  readonly path: string
  readonly className?: string
  readonly nameClassName?: string
}) {
  const { dir, name } = splitPath(path)
  return (
    <span
      className={cn('flex min-w-0 items-baseline font-mono text-[12px]', className)}
      title={path}
    >
      {dir !== '' && <span className="truncate text-muted">{dir}</span>}
      <span className={cn('shrink-0 font-semibold text-fg', nameClassName)}>{name}</span>
    </span>
  )
}
