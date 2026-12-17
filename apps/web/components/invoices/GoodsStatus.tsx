// Gate entry (SAP movement 103) and GRN (105) status of an EDI invoice,
// shared by the invoices list, invoice detail and invoice report.

export type GateEntryStatus = 'posted' | 'failed' | 'reversed' | null

export interface InvoiceGrnSummary {
  status: 'posted' | 'reversed'
  materialDocument: string | null
  materialDocYear: string | null
}

const badge = 'px-2 py-0.5 rounded-full text-xs whitespace-nowrap'
const green = `${badge} bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300`
const red = `${badge} bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300`
const amber = `${badge} bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300`
const grey = `${badge} bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400`

export function GateEntryBadge({ status, document }: { status: GateEntryStatus; document: string | null }) {
  if (status === 'posted') return <span className={green}>{document || 'Posted'}</span>
  if (status === 'failed') return <span className={red}>Failed</span>
  if (status === 'reversed') return <span className={amber} title={document ? `Gate entry ${document} reversed in SAP` : undefined}>Reversed</span>
  return <span className={grey}>Pending</span>
}

export function GrnBadge({ gateEntryStatus, grns }: { gateEntryStatus: GateEntryStatus; grns?: InvoiceGrnSummary[] }) {
  const posted = (grns || []).filter((g) => g.status === 'posted')
  if (posted.length > 0) {
    return <span className={green}>{posted.map((g) => g.materialDocument || 'Posted').join(', ')}</span>
  }
  if ((grns || []).some((g) => g.status === 'reversed')) return <span className={amber}>Reversed</span>
  if (gateEntryStatus === 'posted') return <span className={grey}>Waiting</span>
  return <span className="text-xs text-gray-400 dark:text-gray-500">-</span>
}

// Plain-text versions for CSV exports
export const gateEntryText = (status: GateEntryStatus, document: string | null) =>
  status === 'posted' ? document || 'Posted' : status === 'failed' ? 'Failed' : status === 'reversed' ? 'Reversed' : 'Pending'

export const grnText = (gateEntryStatus: GateEntryStatus, grns?: InvoiceGrnSummary[]) => {
  const posted = (grns || []).filter((g) => g.status === 'posted')
  if (posted.length > 0) return posted.map((g) => g.materialDocument || 'Posted').join(' ')
  if ((grns || []).some((g) => g.status === 'reversed')) return 'Reversed'
  return gateEntryStatus === 'posted' ? 'Waiting' : ''
}
