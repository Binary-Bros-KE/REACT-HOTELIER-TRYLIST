import { cn } from '@/lib/utils'

export type SearchMode = 'text' | 'code'

/** Switches a search box between its normal search and a payment-code lookup (M-Pesa, card...),
 * kept apart so a code search never loosens the normal one. */
export default function SearchModeToggle({ mode, onChange, textLabel, className }: { mode: SearchMode; onChange: (mode: SearchMode) => void; textLabel: string; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 border text-[11px] font-bold uppercase tracking-wider', className)} title="Code: find where an M-Pesa or card code was used">
      {([['text', textLabel], ['code', 'Code']] as const).map(([value, label]) => (
        <button
          key={value}
          type="button"
          onClick={() => onChange(value)}
          className={cn('px-2.5 py-1', mode === value ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:bg-muted')}
        >
          {label}
        </button>
      ))}
    </span>
  )
}

/** A payment code needs at least this many characters before it's searched. */
export const MIN_CODE_LENGTH = 4
