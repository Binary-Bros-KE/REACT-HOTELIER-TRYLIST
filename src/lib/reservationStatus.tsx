import { FaCircleCheck } from 'react-icons/fa6'

/** How a booking's status reads everywhere. A booking for later is "Reserved" (stored as
 * PENDING), and once the hotel confirms it, still "Reserved" with a solid tick in front
 * (CONFIRMED) - both yellow. The rest read as written ("Checked in", "No show"). */
export function reservationStatusLabel(status: string): string {
  if (status === 'PENDING' || status === 'CONFIRMED') return 'Reserved'
  return status.charAt(0) + status.slice(1).toLowerCase().replaceAll('_', ' ')
}

/** For plain text (PDFs, dropdowns) where the tick can't be drawn. */
export function reservationStatusText(status: string): string {
  return status === 'CONFIRMED' ? 'Reserved (confirmed)' : reservationStatusLabel(status)
}

/** The label for a status pill: the tick for a confirmed reservation, then the words. */
export function ReservationStatusLabel({ status }: { status: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {status === 'CONFIRMED' && <FaCircleCheck aria-label="Confirmed" className="size-3 shrink-0" />}
      {reservationStatusLabel(status)}
    </span>
  )
}
