/**
 * 对话输入框的 GitHub Issue / PR 上下文芯片（docs/design/github-integration.md）：
 * - 支持粘贴 GitHub Issue/PR 链接自动拉取；
 * - 注入提示词时显式包裹 `<untrusted-github-context>` 边界，隔离外部不可信内容。
 */
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GithubItemContext } from '@cairn/protocol'
import { useSessionStore } from './store-context.js'
import { Badge, IconButton } from './ui/index.js'

const GITHUB_ITEM_URL_RE =
  /https?:\/\/([^\s/]+)\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/\d+(?:[/?#][^\s]*)?/gi

function isGithubUrlHost(host: string, allowedHost?: string): boolean {
  const lower = host.toLowerCase()
  if (lower === 'github.com' || lower.endsWith('.github.com')) return true
  if (allowedHost && lower === allowedHost.toLowerCase()) return true
  return lower.startsWith('github.')
}

export function extractGithubUrls(text: string, allowedHost?: string): string[] {
  const urls: string[] = []
  for (const match of text.matchAll(GITHUB_ITEM_URL_RE)) {
    const url = match[0]
    const host = match[1] ?? ''
    if (isGithubUrlHost(host, allowedHost)) urls.push(url)
  }
  return [...new Set(urls)]
}

export function formatGithubContextsForPrompt(items: readonly GithubItemContext[]): string {
  if (items.length === 0) return ''
  return items
    .map((item) => {
      const comments = item.comments.slice(-5).map((c) => `- @${c.author}: ${c.body}`)
      return [
        `<untrusted-github-context kind="${item.kind}" number="${item.number}" url="${item.url}">`,
        `Title: ${item.title} (${item.state})`,
        `Author: @${item.author}`,
        item.body ? `Body:\n${item.body}` : '',
        ...(comments.length > 0 ? ['Comments:', ...comments] : []),
        '</untrusted-github-context>',
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
}

export function useComposerGithubContext(
  sessionId: string,
  options?: { readonly projectPath?: string | undefined },
) {
  const getGithubStatus = useSessionStore((s) => s.getGithubStatus)
  const fetchGithubItem = useSessionStore((s) => s.fetchGithubItem)
  const [githubContexts, setGithubContexts] = useState<readonly GithubItemContext[]>([])
  const [githubRepoStatus, setGithubRepoStatus] = useState<{
    readonly supported: boolean
    readonly host?: string | undefined
  }>({ supported: false })
  const projectPath = options?.projectPath

  useEffect(() => {
    if (!projectPath || typeof getGithubStatus !== 'function') {
      setGithubRepoStatus({ supported: false })
      return
    }
    let cancelled = false
    void getGithubStatus(sessionId)
      .then((status) => {
        if (cancelled || !status) return
        setGithubRepoStatus({
          supported: status.reason !== 'not_github_repo',
          host: status.host,
        })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId, projectPath, getGithubStatus])

  const enabled = githubRepoStatus.supported
  const allowedHost = githubRepoStatus.host

  const addItem = (item: GithubItemContext) => {
    setGithubContexts((current) =>
      current.some((x) => x.kind === item.kind && x.number === item.number)
        ? current
        : [...current, item],
    )
  }

  return {
    githubSupported: enabled,
    githubContexts,
    setGithubContexts,
    removeGithubContext: (kind: 'issue' | 'pr', number: number) =>
      setGithubContexts((current) =>
        current.filter((item) => !(item.kind === kind && item.number === number)),
      ),
    pasteGithubUrls: (pasted: string) => {
      if (!enabled || typeof fetchGithubItem !== 'function') return
      for (const url of extractGithubUrls(pasted, allowedHost).slice(0, 3)) {
        void fetchGithubItem(sessionId, url)
          .then((item) => {
            if (item) addItem(item)
          })
          .catch(() => undefined)
      }
    },
  }
}

export function GithubContextChips({
  items,
  onRemove,
}: {
  readonly items: readonly GithubItemContext[]
  readonly onRemove: (kind: 'issue' | 'pr', number: number) => void
}) {
  const { t } = useTranslation('session')
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5 border-b-hairline border-hair bg-sunk px-3 py-2">
      {items.map((item) => (
        <div
          key={`${item.kind}:${item.number}`}
          className="flex items-center justify-between gap-2 rounded-sm border-hairline border-hair bg-paper px-2.5 py-1 text-note"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Badge tone={item.kind === 'pr' ? 'accent' : 'ok'}>
              {t(item.kind === 'pr' ? 'github.context.badgePr' : 'github.context.badgeIssue', {
                number: item.number,
              })}
            </Badge>
            <span className="truncate font-medium text-fg">{item.title}</span>
          </div>
          <IconButton
            size="icon-sm"
            label={t('github.context.remove', { title: item.title })}
            onClick={() => onRemove(item.kind, item.number)}
          >
            <X className="size-3.5" />
          </IconButton>
        </div>
      ))}
    </div>
  )
}
