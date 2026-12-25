import { Suspense, lazy, useState } from 'react'
import { LuLoaderCircle, LuPrinter } from 'react-icons/lu'
import { api } from '@/lib/api'
import { useToast } from '@/components/ui/Toast'
import ActionButton from '@/components/ui/ActionButton'
import type { DocProfile, ReportDocData, ReportPillCell } from '@/components/documents/pdf'
import { computeFinancialsFromRows } from '@/lib/orderTotals'
import type { BizTax } from '@/lib/taxChoices'

const DocumentViewer = lazy(() => import('@/components/documents/DocumentViewer'))

type MealPlan = 'ROOM_ONLY' | 'BED_AND_BREAKFAST' | 'HALF_BOARD' | 'FULL_BOARD'
type InHouseStay = {
  reservationNo: string
  checkIn: string
  checkOut: string
  adults: number
  children: number
  mealPlan: MealPlan
  rateName: string | null
  customer: { firstName: string; lastName: string | null; phone: string; idNumber: string | null; nationality: string | null }
  additionalGuests: { name: string }[]
  room: { number: string; roomType: { name: string } }
  group: { name: string } | null
  roomSaleType?: 'PAID' | 'COMPLIMENTARY'
  folio: {
    lineItems: { source?: string; label?: string; sourceRefId?: string | null; createdAt?: string; amount: string | number; quantity: number; taxRate?: string | number | null; taxMode?: 'INCLUSIVE' | 'EXCLUSIVE' | null; taxTreatment?: 'STANDARD' | 'ZERO_RATED' | 'EXEMPT' | null }[]
    payments: { amount: string | number }[]
    creditAmount?: string | number
    creditOutstanding?: number
  } | null
}

const MEAL_PLAN_LABELS: Record<MealPlan, string> = {
  ROOM_ONLY: 'Room only',
  BED_AND_BREAKFAST: 'Bed & Breakfast',
  HALF_BOARD: 'Half Board',
  FULL_BOARD: 'Full Board',
}
// Half and full board include breakfast too.
const hasBreakfast = (plan: MealPlan) => plan !== 'ROOM_ONLY'

// Whole days since 1970 for a YYYY-MM-DD date, to compare mornings.
const dayNo = (ymd: string) => Math.round(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000)
const localYmd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Who eats breakfast on `morning` for a stay: the adults its rate includes (B&B etc.) plus the
 * breakfasts added on the stay for that morning (Add breakfast). A rate with no breakfast split
 * set counts every guest, as before, unless kids' breakfast was added (then the kids are those). */
function breakfastFor(stay: InHouseStay, morning: string) {
  const target = dayNo(morning)
  let addedAdults = 0
  let addedKids = 0
  let rateAdults: number | null = null
  for (const line of stay.folio?.lineItems ?? []) {
    if (line.source !== 'BREAKFAST') continue
    if (line.sourceRefId?.startsWith('RATE_BREAKFAST:')) {
      const m = /\((\d+) adults?\)/.exec(line.label ?? '')
      if (m) rateAdults = Math.max(rateAdults ?? 0, Number(m[1]))
      continue
    }
    // ADDED_BREAKFAST:<ADULTS|KIDS>:<count>:<first morning>:<mornings>; lines added before that
    // was recorded read the label and start the morning after they were added.
    let kind: string | undefined, count = 0, first = 0, mornings = 0
    const ref = line.sourceRefId?.split(':')
    if (ref?.[0] === 'ADDED_BREAKFAST') {
      [kind, count, first, mornings] = [ref[1], Number(ref[2]), dayNo(ref[3]), Number(ref[4])]
    } else {
      const m = /^(Adult|Kids) breakfast - (\d+) x (\d+) morning/.exec(line.label ?? '')
      if (!m || !line.createdAt) continue
      ;[kind, count, first, mornings] = [m[1] === 'Kids' ? 'KIDS' : 'ADULTS', Number(m[2]), dayNo(localYmd(new Date(line.createdAt))) + 1, Number(m[3])]
    }
    if (target < first || target >= first + mornings) continue
    if (kind === 'KIDS') addedKids += count
    else addedAdults += count
  }
  const plan = hasBreakfast(stay.mealPlan)
  const adults = (plan ? rateAdults ?? stay.adults : 0) + addedAdults
  const kids = (plan && rateAdults == null && addedKids === 0 ? stay.children : 0) + addedKids
  const total = adults + kids
  let text = 'No'
  if (plan && rateAdults == null && addedAdults + addedKids === 0) text = 'YES'
  else if (total > 0) text = adults === 0 ? `Kids only (${kids})` : `${plural(adults, 'adult')}${kids ? ` + ${plural(kids, 'kid')}` : ''}`
  return { total, text }
}

// checkIn / checkOut are plain dates stored at UTC midnight.
const day = (iso: string) => new Date(iso).toLocaleDateString('en-KE', { timeZone: 'UTC', day: 'numeric', month: 'short' })

// Same folio sums as Guest Stays (each line taxed from its own snapshot, the property default
// otherwise); a stay on agreed credit counts what is still owed on that credit.
function paymentStatus(stay: InHouseStay, bizTax: BizTax | null): ReportPillCell {
  if (stay.roomSaleType === 'COMPLIMENTARY') return { pill: 'Complimentary', tone: 'success' }
  const folio = stay.folio
  if (!folio) return { pill: 'Unpaid', tone: 'danger' }
  const fin = computeFinancialsFromRows(folio.lineItems.map((item) => ({
    sub: Number(item.amount) * item.quantity,
    tax: {
      rate: item.taxRate != null ? Number(item.taxRate) : bizTax?.taxRate != null ? Number(bizTax.taxRate) : 16,
      mode: item.taxMode ?? bizTax?.taxMode ?? 'INCLUSIVE',
      treatment: item.taxTreatment ?? bizTax?.taxTreatment ?? 'STANDARD',
    },
  })), 0)
  const paid = folio.payments.reduce((sum, p) => sum + Number(p.amount), 0)
  const owed = Number(folio.creditAmount ?? 0) > 0 ? folio.creditOutstanding ?? 0 : fin.total - paid
  if (owed <= 0.01) return { pill: 'Paid', tone: 'success' }
  return paid > 0.01 ? { pill: 'Partial', tone: 'warn' } : { pill: 'Unpaid', tone: 'danger' }
}

function buildDoc(stays: InHouseStay[], date: string | undefined, bizTax: BizTax | null): ReportDocData {
  const rows = [...stays].sort((a, b) => a.room.number.localeCompare(b.room.number, undefined, { numeric: true }))
  const pax = (s: InHouseStay) => s.adults + s.children
  const now = new Date()
  const morning = date ?? localYmd(now)
  const meals = new Map(rows.map((s) => [s, breakfastFor(s, morning)]))
  const breakfastRooms = rows.filter((s) => meals.get(s)!.total > 0)
  return {
    reportTitle: 'Morning Guest Report',
    kicker: 'RECEPTION',
    rangeLabel: date
      ? `Breakfast morning of ${new Date(`${date}T12:00:00`).toLocaleDateString('en-KE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · guests who slept here the night before`
      : `Guests in house now · ${now.toLocaleDateString('en-KE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`,
    generatedAt: now.toISOString(),
    cards: [
      { label: date ? 'ROOMS' : 'ROOMS IN HOUSE', value: String(rows.length) },
      { label: 'GUESTS', value: String(rows.reduce((n, s) => n + pax(s), 0)) },
      { label: 'BREAKFAST', value: String(breakfastRooms.reduce((n, s) => n + meals.get(s)!.total, 0)), hint: plural(breakfastRooms.length, 'room') },
      { label: 'NO BREAKFAST', value: String(rows.length - breakfastRooms.length), hint: 'rooms' },
    ],
    sections: [{
      title: date ? 'Guests at breakfast' : 'Guests in house',
      note: 'Breakfast comes from each stay\'s meal plan (set on the room rate), not from the rate\'s name, plus breakfasts added on the stay for this morning. Half and full board include breakfast.',
      columns: [
        { label: 'Room', flex: 0.7 },
        { label: 'Guest', flex: 2.6 },
        { label: 'Pax', align: 'right', flex: 0.5 },
        { label: 'Stay', flex: 1.2 },
        { label: 'Rate', flex: 1.6 },
        { label: 'Breakfast', flex: 0.9 },
        { label: 'Payment', flex: 1.1 },
      ],
      rows: rows.map((s) => {
        const guest = `${s.customer.firstName} ${s.customer.lastName ?? ''}`.trim()
        const others = s.additionalGuests.map((g) => g.name)
        return [
          { head: s.room.number, lines: [s.room.roomType.name] },
          {
            head: guest,
            lines: [
              [s.customer.phone, s.customer.idNumber ? `ID ${s.customer.idNumber}` : '', s.customer.nationality ?? ''].filter(Boolean).join(' · '),
              ...(others.length ? [`+ ${others.join(', ')}`] : []),
              ...(s.group ? [s.group.name] : []),
            ].filter(Boolean),
          },
          `${s.adults}${s.children ? ` + ${s.children}` : ''}`,
          { head: `${day(s.checkIn)} - ${day(s.checkOut)}`, lines: [s.reservationNo] },
          { head: MEAL_PLAN_LABELS[s.mealPlan], lines: s.rateName ? [s.rateName] : [] },
          meals.get(s)!.text,
          paymentStatus(s, bizTax),
        ]
      }),
    }],
  }
}

/** Every guest checked in right now - or, for `date` (the Guest Stays date picker), everyone who
 * slept here the night before that day - with whether their room includes breakfast. */
export default function MorningGuestReport({ date }: { date?: string }) {
  const toast = useToast()
  const [loading, setLoading] = useState(false)
  const [doc, setDoc] = useState<{ data: ReportDocData; profile: DocProfile } | null>(null)

  async function open() {
    setLoading(true)
    try {
      const [{ reservations }, { profile }] = await Promise.all([
        api<{ reservations: InHouseStay[] }>(date ? `/reception/reservations?breakfastOn=${date}` : '/reception/reservations?status=CHECKED_IN'),
        api<{ profile: DocProfile & Partial<BizTax> }>('/business-profile').catch(() => ({ profile: null })),
      ])
      setDoc({ data: buildDoc(reservations, date, profile?.taxMode ? { taxRate: profile.taxRate ?? null, taxMode: profile.taxMode, taxTreatment: profile.taxTreatment ?? 'STANDARD' } : null), profile })
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not load the guests in house')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <ActionButton tone="neutral" icon={loading ? <LuLoaderCircle className="animate-spin" /> : <LuPrinter />} disabled={loading} onClick={() => void open()}>Morning guest report</ActionButton>
      {doc && (
        <Suspense fallback={<div className="fixed inset-0 z-[60] flex items-center justify-center bg-neutral-800/95 text-white"><LuLoaderCircle className="size-6 animate-spin" /></div>}>
          <DocumentViewer kind="report" data={doc.data} profile={doc.profile} onClose={() => setDoc(null)} />
        </Suspense>
      )}
    </>
  )
}
