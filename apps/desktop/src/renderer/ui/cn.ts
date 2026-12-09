/** 合并 className：clsx 处理条件，tailwind-merge 去掉相互覆盖的工具类。 */
import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// 自定义的字号、阴影、圆角、描边令牌（index.css 的 --text-* / --shadow-* / --radius-* 和 @utility）
// 都要告诉 tailwind-merge，否则 text-ui 会被当成颜色与 text-fg 互相覆盖，
// border-hairline 会被当成描边颜色与 border-hair 互相覆盖。
const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'display',
            'page',
            'dialog',
            'heading',
            'body',
            'ui',
            'code',
            'term',
            'note',
            'caption',
            'micro',
            'glyph',
          ],
        },
      ],
      shadow: [
        {
          shadow: [
            '1',
            '2',
            '3',
            'raise',
            'hair',
            'hair2',
            'hair-top',
            'hair-bottom',
            'focus',
            'focus-strong',
            'focus-soft',
            'focus-hair',
            'field',
            'field-selected',
            'field-focus',
            'field-focus-soft',
            'field-invalid',
            'mark',
          ],
        },
      ],
      rounded: [
        {
          rounded: [
            'micro',
            'xs',
            'sm',
            'item',
            'card',
            'approval',
            'dialog',
            'input',
            'paper',
            'sheet',
            'lg',
          ],
        },
      ],
      'border-w': [{ border: ['hairline', 'spinner'] }],
      'border-w-t': [{ 'border-t': ['hairline'] }],
      'border-w-b': [{ 'border-b': ['hairline'] }],
      'border-w-l': [{ 'border-l': ['hairline'] }],
      'border-w-r': [{ 'border-r': ['hairline'] }],
      'ring-w': [{ ring: ['control'] }],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs))
}
