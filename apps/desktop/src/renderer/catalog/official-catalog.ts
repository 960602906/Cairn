import type { OfficialCatalogOrigin } from '@cairn/protocol'

export const OFFICIAL_CATALOG_REPO = {
  github: {
    page: 'https://github.com/960602906/cairn-provider-plugins',
    label: 'GitHub',
  },
  gitee: {
    page: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
    label: 'Gitee',
  },
} as const satisfies Record<
  OfficialCatalogOrigin,
  { readonly page: string; readonly label: string }
>

const PIN_STORAGE_KEY = 'cairn.official-catalog.pin'

export function readOfficialCatalogPin(): OfficialCatalogOrigin | undefined {
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY)
    return raw === 'github' || raw === 'gitee' ? raw : undefined
  } catch {
    return undefined
  }
}

export function writeOfficialCatalogPin(origin: OfficialCatalogOrigin) {
  try {
    localStorage.setItem(PIN_STORAGE_KEY, origin)
  } catch {
    // 界面偏好；读写失败时忽略。
  }
}

export function officialCatalogRepoPage(origin: OfficialCatalogOrigin): string {
  return OFFICIAL_CATALOG_REPO[origin].page
}
