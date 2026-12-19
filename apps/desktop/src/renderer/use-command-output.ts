/**
 * 后台命令输出：展开时订阅 `command.output` 推送，收起或卸载时退订。
 * 活动中心与会话侧栏的后台任务面板共用；多个展开处共享同一个订阅。
 */
import { useEffect } from 'react'
import type { BackgroundCommandOutput } from '@cairn/protocol'
import { useSessionStore } from './store-context.js'

export function useCommandOutput(
  commandId: string,
  expanded: boolean,
  _running: boolean,
): BackgroundCommandOutput | undefined {
  const output = useSessionStore((state) => state.commandOutputs[commandId])
  const subscribeCommandOutput = useSessionStore((state) => state.subscribeCommandOutput)
  const unsubscribeCommandOutput = useSessionStore((state) => state.unsubscribeCommandOutput)

  useEffect(() => {
    if (!expanded) return
    void subscribeCommandOutput(commandId)
    return () => unsubscribeCommandOutput(commandId)
  }, [commandId, expanded, subscribeCommandOutput, unsubscribeCommandOutput])

  return output
}
