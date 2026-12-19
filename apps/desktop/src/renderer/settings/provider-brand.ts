/**
 * 供应商品牌色（M2-10）。
 *
 * 品牌色属于供应商标识本身，不随界面主题切换，因此集中登记在这里，
 * 组件里不要再写死色值。新增供应商时只改这一处。
 */

/** 彩色品牌图标的填充色。OpenAI / Gemini 的图标用 `currentColor`，不登记在这里。 */
export const BRAND_ICON_FILL = {
  anthropic: '#d97757',
  deepseek: '#4d6bfe',
} as const

/** 首字母图标的底色；Claude 的图标与首字母底色调不同，按各自用途取用。 */
const BRAND_SWATCH: Readonly<Record<string, string>> = {
  deepseek: '#4d6bfe',
  anthropic: '#c96442',
  openai: '#10a37f',
  gemini: '#1a73e8',
}

/** 没有品牌模板时的中性底色。 */
export const UNKNOWN_BRAND_SWATCH = '#2d2f36'

/** 首字母图标的底色；未知模板用中性色。 */
export const brandSwatch = (template: string | undefined): string =>
  (template && BRAND_SWATCH[template]) ?? UNKNOWN_BRAND_SWATCH
