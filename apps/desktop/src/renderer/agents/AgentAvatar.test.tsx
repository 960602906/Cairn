// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { AGENT_COLOR_NAMES, AGENT_ICON_NAMES, AgentAvatar } from './AgentAvatar.js'

const iconUrl = 'data:image/png;base64,iVBORw0KGgo='

describe('AgentAvatar', () => {
  it('renders default icon when none provided', () => {
    const { container } = render(<AgentAvatar />)
    expect(container.querySelector('svg')).toBeDefined()
  })

  it('renders custom icon and color token class', () => {
    const { container } = render(
      <AgentAvatar icon="code" color="agent-blue" size={32} className="custom-class" />,
    )
    const root = container.firstElementChild
    expect(root).toBeDefined()
    expect(root?.className).toContain('custom-class')
    expect(container.querySelector('svg')).toBeDefined()
  })

  it('falls back for unknown icon and color names', () => {
    const { container } = render(<AgentAvatar icon="nope" color="nope" />)
    expect(container.firstElementChild?.className).toContain('bg-accent-soft')
    expect(container.querySelector('svg')).toBeDefined()
  })

  it('renders catalog image icons on the color tile', () => {
    const { container } = render(<AgentAvatar icon={iconUrl} color="agent-green" size={32} />)
    const img = container.querySelector(`img[src="${iconUrl}"]`)
    expect(img).toBeTruthy()
    expect(container.firstElementChild?.className).toContain('bg-ok-soft')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('resolves remote catalog icons through the main process', async () => {
    const api = {
      request: vi.fn(async (method: string) =>
        method === 'providerIcon.resolve' ? { dataUrl: iconUrl } : {},
      ),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const { container } = render(
      <SessionStoreProvider store={store}>
        <AgentAvatar icon="https://cdn.example/agent.png" />
      </SessionStoreProvider>,
    )
    await waitFor(() => expect(container.querySelector(`img[src="${iconUrl}"]`)).toBeTruthy())
    expect(api.request).toHaveBeenCalledWith('providerIcon.resolve', {
      icon: 'https://cdn.example/agent.png',
    })
  })

  it('renders official plugin icon tokens', () => {
    const { container: sparkles } = render(<AgentAvatar icon="sparkles" />)
    expect(sparkles.querySelector('.lucide-sparkles')).toBeTruthy()
    const { container: planner } = render(<AgentAvatar icon="list-checks" />)
    expect(planner.querySelector('.lucide-list-checks')).toBeTruthy()
    const { container: writer } = render(<AgentAvatar icon="file-text" />)
    expect(writer.querySelector('.lucide-file-text')).toBeTruthy()
  })

  it('has all defined color names and icon names', () => {
    expect(AGENT_COLOR_NAMES.length).toBeGreaterThan(0)
    expect(AGENT_ICON_NAMES.length).toBeGreaterThan(0)
    for (const color of AGENT_COLOR_NAMES) {
      const { container } = render(<AgentAvatar color={color} />)
      expect(container.firstElementChild).toBeDefined()
    }
    for (const icon of AGENT_ICON_NAMES) {
      const { container } = render(<AgentAvatar icon={icon} />)
      expect(container.querySelector('svg')).toBeDefined()
    }
  })
})
