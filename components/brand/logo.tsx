import Image from 'next/image'
import { cn } from '@/lib/utils'

/** The Synergy Afriq logo on a white tile, as on the support desk (the mark needs white behind it in dark mode). */
export function Logo({ className, size = 40 }: { className?: string; size?: number }) {
  return (
    <span className={cn('flex shrink-0 items-center justify-center rounded-lg bg-white', className)} style={{ width: size, height: size }}>
      <Image src="/images/synergy-logo.png" alt="" width={size} height={size} className="object-contain" style={{ width: size - 4, height: size - 4 }} priority />
    </span>
  )
}
