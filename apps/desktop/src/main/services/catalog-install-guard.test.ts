import { describe, expect, it } from 'vitest'
import { RpcError } from '@cairn/protocol'
import { assertCatalogAllowsInstall, agentCatalogVersionSame } from './catalog-install-guard.js'

describe('assertCatalogAllowsInstall', () => {
  it('allows first-time catalog installs', () => {
    expect(() =>
      assertCatalogAllowsInstall({
        list: () => ({ plugins: [] }),
        id: 'agent-explorer',
        catalogVersion: '1.0.0',
        sameVersion: agentCatalogVersionSame,
        alreadyInstalledCode: 'agents.catalog.already_installed',
      }),
    ).not.toThrow()
  })

  it('rejects same-version agent catalog reinstall with a typed error', () => {
    expect(() =>
      assertCatalogAllowsInstall({
        list: () => ({
          plugins: [
            {
              id: 'agent-explorer',
              version: '1.0.0',
            },
          ],
        }),
        id: 'agent-explorer',
        catalogVersion: '1.0.0',
        sameVersion: agentCatalogVersionSame,
        alreadyInstalledCode: 'agents.catalog.already_installed',
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'agents.catalog.already_installed',
      }),
    )
    try {
      assertCatalogAllowsInstall({
        list: () => ({ plugins: [{ id: 'agent-explorer', version: '1.0.0' }] }),
        id: 'agent-explorer',
        catalogVersion: '1.0.0',
        sameVersion: agentCatalogVersionSame,
        alreadyInstalledCode: 'agents.catalog.already_installed',
      })
    } catch (error) {
      expect(error).toBeInstanceOf(RpcError)
    }
  })

  it('still allows catalog installs that bump the published version', () => {
    expect(() =>
      assertCatalogAllowsInstall({
        list: () => ({ plugins: [{ id: 'agent-explorer', version: '1.0.0' }] }),
        id: 'agent-explorer',
        catalogVersion: '2.0.0',
        sameVersion: agentCatalogVersionSame,
        alreadyInstalledCode: 'agents.catalog.already_installed',
      }),
    ).not.toThrow()
  })
})
