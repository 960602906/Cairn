import { describe, expect, it } from 'vitest'
import {
  agentCatalogVersionSame,
  catalogRowAction,
  exactCatalogVersionSame,
} from './catalog-install-state.js'

describe('catalogRowAction', () => {
  it('treats missing catalog plugins as installable', () => {
    expect(catalogRowAction(undefined, '1.0.0', agentCatalogVersionSame)).toBe('install')
  })

  it('marks same agent catalog version as installed', () => {
    expect(catalogRowAction({ version: '1.0.0' }, '1.0.0', agentCatalogVersionSame)).toBe(
      'installed',
    )
    expect(catalogRowAction({ version: '1.0.0' }, '1.0.1', agentCatalogVersionSame)).toBe(
      'installed',
    )
  })

  it('offers update when catalog semver major increases', () => {
    expect(catalogRowAction({ version: '1.0.0' }, '2.0.0', agentCatalogVersionSame)).toBe('update')
  })

  it('compares provider and theme versions exactly', () => {
    expect(catalogRowAction({ version: '1.2' }, '1.2', exactCatalogVersionSame)).toBe('installed')
    expect(catalogRowAction({ version: '1.2' }, '1.3', exactCatalogVersionSame)).toBe('update')
    expect(catalogRowAction({ version: undefined }, undefined, exactCatalogVersionSame)).toBe(
      'installed',
    )
  })
})
