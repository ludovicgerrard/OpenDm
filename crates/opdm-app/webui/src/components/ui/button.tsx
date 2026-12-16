import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
const v = cva('inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-xs font-medium transition-all active:scale-[.97] disabled:pointer-events-none disabled:opacity-50 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 [&_svg]:size-4 [&_svg]:shrink-0', {
  variants: { variant: { default: 'bg-primary text-primary-foreground hover:bg-primary/90', outline: 'border bg-card hover:bg-accent', ghost: 'hover:bg-accent', destructive: 'bg-destructive text-white hover:bg-destructive/90' },
    // one standard action-button size: 32 px tall, 12 px side padding; 32 px icon button.
    // xs (24 px) is only for the compact detail-panel toolbar.
    size: { default: 'h-8 px-3', sm: 'h-8 px-3', lg: 'h-8 px-3', icon: 'size-8', xs: 'h-6 px-2 [&_svg]:size-3', xsIcon: 'size-6 [&_svg]:size-3' } }, defaultVariants: { variant: 'default', size: 'default' } })
export const Button = ({ className, variant, size, ...p }: React.ComponentProps<'button'> & VariantProps<typeof v>) => <button className={cn(v({ variant, size }), className)} {...p} />
