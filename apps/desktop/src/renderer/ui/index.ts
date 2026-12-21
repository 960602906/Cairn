/** 基础组件（M2-01）：shadcn/ui 的做法，源码放在仓库中，底层用 Radix UI，样式只引用设计令牌。 */
export { Badge, badgeVariants, type BadgeProps, type BadgeTone } from './badge.js'
export { Button, IconButton, buttonVariants, type ButtonProps } from './button.js'
export { CairnAppMark, CairnMark } from './CairnMark.js'
export { Checkbox } from './checkbox.js'
export { cn } from './cn.js'
export { Collapsible, CollapsibleContent, CollapsibleTrigger } from './collapsible.js'
export { ConfirmDialog, type ConfirmDialogProps } from './confirm-dialog.js'
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  DrawerContent,
} from './dialog.js'
export {
  FloatCard,
  floatCardVariants,
  floatChipClass,
  type FloatCardVariant,
} from './float-card.js'
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu.js'
export { Kbd } from './kbd.js'
export { PanelEmpty } from './panel-empty.js'
export { PanelSectionTitle } from './panel-section.js'
export { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from './popover.js'
export { SearchInput, type SearchInputProps } from './search-input.js'
export { scrollIntoViewIfNeeded, scrollIntoViewInContainer } from './scroll-into-view.js'
export { SegmentedControl, type SegmentedOption } from './segmented.js'
export { Shimmer, Spinner } from './spinner.js'
export { Switch } from './switch.js'
export { Tooltip, TooltipProvider } from './tooltip.js'
