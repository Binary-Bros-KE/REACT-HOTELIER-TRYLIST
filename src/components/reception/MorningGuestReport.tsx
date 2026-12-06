import { Suspense, lazy, useState } from 'react'
import { LuLoaderCircle, LuPrinter } from 'react-icons/lu'
import { api } from '@/lib/api'
import { useToast } from '@/components/ui/Toast'
import ActionButton from '@/components/ui/ActionButton'
import type { DocProfile, ReportDocData } from '@/components/documents/pdf'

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
}

const MEAL_PLAN_LABELS: Record<MealPlan, string> = {
  ROOM_ONLY: 'Room only',
  BED_AND_BREAKFAST: 'Bed & Breakfast',
  HALF_BOARD: 'Half Board',
  FULL_BOARD: 'Full Board',
}
// Half and full board include breakfast too.
const hasBreakfast = (plan: MealPlan) => plan !== 'ROOM_ONLY'

// checkIn / checkOut are plain dates stored at UTC midnight.
const day = (iso: string) => new Date(iso).toLocaleDateString('en-KE', { timeZone: 'UTC', day: 'numeric', month: 'short' })

function buildDoc(stays: InHouseStay[], date: string | undefined): ReportDocData {
  const rows = [...stays].sort((a, b) => a.room.number.localeCompare(b.room.number, undefined, { numeric: true }))
  const pax = (s: InHouseStay) => s.adults + s.children
  const breakfast = rows.filter((s) => hasBreakfast(s.mealPlan))
  const now = new Date()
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
      { label: 'BREAKFAST', value: String(breakfast.reduce((n, s) => n + pax(s), 0)), hint: `${breakfast.length} room${breakfast.length === 1 ? '' : 's'}` },
      { label: 'NO BREAKFAST', value: String(rows.length - breakfast.length), hint: 'rooms, room only' },
    ],
    sections: [{
      title: date ? 'Guests at breakfast' : 'Guests in house',
      note: 'Breakfast comes from each stay\'s meal plan (set on the room rate), not from the rate\'s name. Half and full board include breakfast.',
      columns: [
        { label: 'Room', flex: 0.7 },
        { label: 'Guest', flex: 2 },
        { label: 'Phone / ID', flex: 1.4 },
        { label: 'Pax', align: 'right', flex: 0.5 },
        { label: 'Stay', flex: 1.2 },
        { label: 'Rate', flex: 1.6 },
        { label: 'Breakfast', flex: 1 },
      ],
      rows: rows.map((s) => {
        const guest = `${s.customer.firstName} ${s.customer.lastName ?? ''}`.trim()
        const others = s.additionalGuests.map((g) => g.name)
        return [
          { head: s.room.number, lines: [s.room.roomType.name] },
          { head: guest, lines: [...(others.length ? [`+ ${others.join(', ')}`] : []), ...(s.group ? [s.group.name] : [])] },
          { head: s.customer.phone || '-', lines: [s.customer.idNumber ? `ID ${s.customer.idNumber}` : '', s.customer.nationality ?? ''].filter(Boolean) },
          `${s.adults}${s.children ? ` + ${s.children}` : ''}`,
          { head: `${day(s.checkIn)} - ${day(s.checkOut)}`, lines: [s.reservationNo] },
          { head: MEAL_PLAN_LABELS[s.mealPlan], lines: s.rateName ? [s.rateName] : [] },
          hasBreakfast(s.mealPlan) ? 'YES' : 'No',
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
        api<{ profile: DocProfile }>('/business-profile').catch(() => ({ profile: null as DocProfile })),
      ])
      setDoc({ data: buildDoc(reservations, date), profile })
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
