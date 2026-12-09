/**
 * 后台命令输出：展开时读取一次，运行中每秒刷新。
 * 活动中心与会话侧栏的后台任务面板共用。
 */
import { useEffect } from 'react'
import type { BackgroundCommandOutput } from '@cairn/protocol'
import { useSessionStore } from './store-context.js'

export function useCommandOutput(
  commandId: string,
  expanded: boolean,
  running: boolean,
): BackgroundCommandOutput | undefined {
  const output = useSessionStore((state) => state.commandOutputs[commandId])
  const loadCommandOutput = useSessionStore((state) => state.loadCommandOutput)

  useEffect(() => {
    if (!expanded) return
    void loadCommandOutput(commandId)
    if (!running) return
    // eslint-disable-next-line no-restricted-syntax -- M11-03 PR2 改为 command.output 推送后删除
    const timer = setInterval(() => void loadCommandOutput(commandId), 1_000)
    return () => clearInterval(timer)
  }, [commandId, expanded, loadCommandOutput, running])

  return output
}
