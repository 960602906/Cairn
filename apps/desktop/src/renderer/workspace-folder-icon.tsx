/**
 * 工作空间行的文件夹图标：按系统使用文件管理器的配色（macOS 蓝色、Windows 黄色）。
 * 只有工作空间列表用它；其它表示目录的位置仍走 `FolderTypeIcon` 的 Material 图标。
 */
import { useId } from 'react'
import { cn } from './ui/index.js'

export type WorkspaceFolderSkin = 'mac' | 'windows'

/** Windows 用资源管理器黄，其余系统（macOS、Linux）用蓝色。 */
export function workspaceFolderSkin(platform: string | undefined): WorkspaceFolderSkin {
  return platform === 'win32' ? 'windows' : 'mac'
}

const PALETTE = {
  mac: {
    light: 'var(--workspace-folder-blue-light)',
    main: 'var(--workspace-folder-blue)',
    deep: 'var(--workspace-folder-blue-deep)',
    glint: 'var(--workspace-folder-glint)',
    shade: 'var(--workspace-folder-shade-mac)',
  },
  windows: {
    light: 'var(--workspace-folder-yellow-light)',
    main: 'var(--workspace-folder-yellow)',
    deep: 'var(--workspace-folder-yellow-deep)',
    glint: 'var(--workspace-folder-glint)',
    shade: 'var(--workspace-folder-shade-windows)',
  },
} as const

const CLOSED_BACK =
  'M2.6 7.4A2.4 2.4 0 0 1 5 5h3.7c.64 0 1.26.25 1.71.7l1.03 1.03c.45.45 1.07.7 1.71.7H19a2.4 2.4 0 0 1 2.4 2.4v7.77A2.4 2.4 0 0 1 19 20H5a2.4 2.4 0 0 1-2.4-2.4z'
const CLOSED_SHADE = 'M2.6 17.8A2.4 2.4 0 0 0 5 20.2h14a2.4 2.4 0 0 0 2.4-2.4v-.6H2.6z'
const OPEN_BACK =
  'M2.6 7.4A2.4 2.4 0 0 1 5 5h3.7c.64 0 1.26.25 1.71.7l1.03 1.03c.45.45 1.07.7 1.71.7H19a2.4 2.4 0 0 1 2.4 2.4v1.4H2.6z'
const OPEN_FRONT =
  'M6.2 9.9h14.4a1.8 1.8 0 0 1 1.73 2.3l-1.55 5.7A2.4 2.4 0 0 1 18.46 19.7H4.1A1.8 1.8 0 0 1 2.37 17.4l1.55-5.7A2.4 2.4 0 0 1 6.2 9.9z'

export function WorkspaceFolderIcon({
  expanded = false,
  className,
}: {
  readonly expanded?: boolean | undefined
  readonly className?: string | undefined
}) {
  const skin = workspaceFolderSkin(window.cairn?.windowControls?.platform)
  const palette = PALETTE[skin]
  const rawId = useId()
  const gradientId = `workspace-folder-${rawId.replace(/[^a-zA-Z0-9]/g, '')}`
  return (
    <span
      aria-hidden
      data-skin={skin}
      data-expanded={expanded ? 'true' : 'false'}
      className={cn('flex size-[18px] shrink-0 items-center justify-center', className)}
    >
      <svg viewBox="0 0 24 24" className="size-full">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={palette.light} />
            <stop offset="1" stopColor={palette.main} />
          </linearGradient>
        </defs>
        {expanded ? (
          <>
            <path d={OPEN_BACK} fill={palette.deep} />
            <path d={OPEN_FRONT} fill={`url(#${gradientId})`} />
            <path
              d="M6.2 10.3h14.2"
              stroke={palette.glint}
              strokeWidth="0.9"
              strokeLinecap="round"
            />
          </>
        ) : (
          <>
            <path d={CLOSED_BACK} fill={palette.deep} />
            <rect
              x="2.6"
              y="8.9"
              width="18.8"
              height="11.1"
              rx="2.4"
              fill={`url(#${gradientId})`}
            />
            <path
              d="M4.8 9.4h14.4"
              stroke={palette.glint}
              strokeWidth="0.9"
              strokeLinecap="round"
            />
            <path d={CLOSED_SHADE} fill={palette.shade} />
          </>
        )}
      </svg>
    </span>
  )
}
