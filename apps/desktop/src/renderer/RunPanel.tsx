/**
 * 运行面板（M11-07）：把「终端」与「后台」收进同一个标签，用分段控件切换两个分组。
 *
 * 两者都是「跑长命令」，但语义不同：终端是用户自己的交互式 Shell（不沙箱），后台是受管的
 * `start_command` 进程（走沙箱与审批）。这里只合并入口与展示，不改变两边的服务与权限。
 * 终端保持挂载，切到后台再切回来时缓冲区与进程都还在。
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BackgroundTasksPanel } from './BackgroundTasksPanel.js'
import type { RunSection, SessionPanelContext } from './SessionPanels.js'
import { TerminalPanel } from './TerminalPanel.js'
import { SegmentedControl } from './ui/index.js'

export function RunPanel(context: SessionPanelContext) {
  const { t } = useTranslation('session')
  const { active, onClosePanel } = context
  const [section, setSection] = useState<RunSection>('terminal')
  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      <div className="flex shrink-0 items-center border-b-hairline border-hair px-3 py-1.5">
        <SegmentedControl
          value={section}
          label={t('run.tabs.label')}
          options={[
            { value: 'terminal', label: t('run.tab.terminal') },
            { value: 'background', label: t('run.tab.background') },
          ]}
          onChange={setSection}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div hidden={section !== 'terminal'} className="h-full min-h-0">
          <TerminalPanel
            {...context}
            active={active && section === 'terminal'}
            onClosePanel={() => onClosePanel?.('run')}
          />
        </div>
        {section === 'background' && (
          <div className="h-full min-h-0">
            <BackgroundTasksPanel {...context} active={active} />
          </div>
        )}
      </div>
    </div>
  )
}
