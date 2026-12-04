// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFICIAL_CATALOG_REPO,
  officialCatalogRepoPage,
  readOfficialCatalogPin,
  writeOfficialCatalogPin,
} from './official-catalog.js'

beforeEach(() => {
  localStorage.clear()
})

describe('official catalog pin helpers', () => {
  it('persists and reads the pinned catalog origin', () => {
    expect(readOfficialCatalogPin()).toBeUndefined()
    writeOfficialCatalogPin('gitee')
    expect(readOfficialCatalogPin()).toBe('gitee')
    writeOfficialCatalogPin('github')
    expect(readOfficialCatalogPin()).toBe('github')
  })

  it('ignores unknown persisted pin values', () => {
    localStorage.setItem('cairn.official-catalog.pin', 'sourceforge')
    expect(readOfficialCatalogPin()).toBeUndefined()
  })

  it('tolerates storage failures when reading the pin', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(readOfficialCatalogPin()).toBeUndefined()
    spy.mockRestore()
  })

  it('tolerates storage failures when persisting the pin', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => writeOfficialCatalogPin('github')).not.toThrow()
    spy.mockRestore()
  })

  it('maps origins to repository pages', () => {
    expect(officialCatalogRepoPage('github')).toBe(OFFICIAL_CATALOG_REPO.github.page)
    expect(officialCatalogRepoPage('gitee')).toBe(OFFICIAL_CATALOG_REPO.gitee.page)
  })
})
