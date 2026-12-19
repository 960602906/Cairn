/** 带放大镜图标的本地搜索输入框。 */
import { Search } from 'lucide-react'
import type { ComponentPropsWithRef } from 'react'
import { cn } from './cn.js'

const defaultInputClass =
  'block h-9 w-full min-w-0 rounded-item bg-paper pr-2.5 pl-8 text-ui text-fg shadow-field outline-none placeholder:text-faint focus:shadow-field-focus disabled:opacity-60'

export interface SearchInputProps extends Omit<
  ComponentPropsWithRef<'input'>,
  'type' | 'value' | 'onChange'
> {
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly label: string
  readonly inputClassName?: string
}

export function SearchInput({
  value,
  onValueChange,
  label,
  className,
  inputClassName,
  ...rest
}: SearchInputProps) {
  return (
    <label className={cn('relative block min-w-0 flex-1', className)}>
      <span className="sr-only">{label}</span>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
      <input
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        aria-label={label}
        className={cn(defaultInputClass, inputClassName, 'pl-8')}
        {...rest}
      />
    </label>
  )
}
