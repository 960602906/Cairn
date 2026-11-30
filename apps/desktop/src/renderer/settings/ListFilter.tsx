/** 列表页的本地筛选框：按输入即时过滤，不发起请求。 */
import { SearchInput } from '../ui/index.js'

export function ListFilter({
  value,
  onChange,
  label,
  placeholder,
}: {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly label: string
  readonly placeholder: string
}) {
  return (
    <SearchInput value={value} onValueChange={onChange} label={label} placeholder={placeholder} />
  )
}
