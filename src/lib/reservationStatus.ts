/** How a booking's status reads everywhere. A booking for later is stored as PENDING but
 * shown as "Reserved"; the rest read as written ("Checked in", "No show"). */
export function reservationStatusLabel(status: string): string {
  if (status === 'PENDING') return 'Reserved'
  return status.charAt(0) + status.slice(1).toLowerCase().replaceAll('_', ' ')
}
