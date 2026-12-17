'use client'

import { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import MainLayout from '@/components/layout/MainLayout'
import { PackageCheck, Search, RefreshCw, Loader2, CheckCircle, XCircle, AlertCircle } from 'lucide-react'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'

interface GrnItem {
  poItemNumber: string
  materialCode: string | null
  materialDesc: string | null
  uom: string | null
  plant: string | null
  gateEntryQuantity: number
  acceptedQuantity: number
  remainingQuantity: number
}

interface GrnRecord {
  id: string
  status: 'posted' | 'failed' | 'reversed'
  materialDocument: string | null
  materialDocYear: string | null
  message: string | null
  postedBy: string
  postedAt: string
  reversalDocument: string | null
  lines: Array<{ poItemNumber: string; quantity: number }>
}

interface WorklistInvoice {
  id: string
  invoiceNumber: string
  supplierCode: string
  supplierName: string | null
  poNumber: string
  deliveryDocument: string
  vehicleNo: string | null
  gateEntryStatus: 'posted' | 'reversed'
  gateEntryDocument: string | null
  gateEntryDocYear: string | null
  gateEntryPostedAt: string | null
  gateEntryReversalDoc: string | null
  grns: GrnRecord[]
  items: GrnItem[]
}

type View = 'waiting' | 'done' | 'all'

const isWaiting = (inv: WorklistInvoice) =>
  inv.gateEntryStatus === 'posted' && inv.items.some((item) => item.remainingQuantity > 0)

const formatQty = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export default function PostGrnPage() {
  const [invoices, setInvoices] = useState<WorklistInvoice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [view, setView] = useState<View>('waiting')
  const [days, setDays] = useState(90)
  const [search, setSearch] = useState('')
  // Accepted quantity typed per invoice + item
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const [posting, setPosting] = useState<string | null>(null)
  const [postResult, setPostResult] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [checkingReversals, setCheckingReversals] = useState(false)

  const load = async () => {
    const token = localStorage.getItem('token')
    if (!token) {
      window.location.href = '/admin-login'
      return
    }
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`${API}/api/edi-invoices/grn-worklist?days=${days}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await response.json()
      if (data.success) {
        setInvoices(data.data)
      } else {
        setError(response.status === 403 ? 'Only store users and admins can post GRNs.' : data.error || 'Failed to load deliveries')
      }
    } catch (err) {
      console.error('Error loading GRN worklist:', err)
      setError('Error connecting to server')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [days])

  const checkReversals = async () => {
    setCheckingReversals(true)
    try {
      const token = localStorage.getItem('token')
      await fetch(`${API}/api/edi-invoices/sync-reversals`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      await load()
    } finally {
      setCheckingReversals(false)
    }
  }

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return invoices.filter((inv) => {
      if (view === 'waiting' && !isWaiting(inv)) return false
      if (view === 'done' && isWaiting(inv)) return false
      if (!term) return true
      return [inv.invoiceNumber, inv.supplierName, inv.supplierCode, inv.poNumber, inv.deliveryDocument, inv.vehicleNo, inv.gateEntryDocument,
        ...inv.items.flatMap((item) => [item.materialCode, item.materialDesc])]
        .some((value) => value?.toLowerCase().includes(term))
    })
  }, [invoices, view, search])

  const waitingCount = invoices.filter(isWaiting).length

  const qtyKey = (invoiceId: string, item: string) => `${invoiceId}:${item}`
  // Default to everything still waiting - stores change it if some is rejected
  const qtyValue = (inv: WorklistInvoice, item: GrnItem) =>
    quantities[qtyKey(inv.id, item.poItemNumber)] ?? String(item.remainingQuantity)

  const handlePost = async (inv: WorklistInvoice) => {
    const items = inv.items
      .filter((item) => item.remainingQuantity > 0)
      .map((item) => ({ poItemNumber: item.poItemNumber, quantity: Number(qtyValue(inv, item)) }))

    const bad = items.find((entry) => !Number.isFinite(entry.quantity) || entry.quantity < 0)
    if (bad) {
      setPostResult((prev) => ({ ...prev, [inv.id]: { ok: false, text: `Enter a valid quantity for item ${bad.poItemNumber}` } }))
      return
    }
    const over = items.find((entry) => entry.quantity > (inv.items.find((i) => i.poItemNumber === entry.poItemNumber)?.remainingQuantity || 0))
    if (over) {
      setPostResult((prev) => ({ ...prev, [inv.id]: { ok: false, text: `Item ${over.poItemNumber}: accepted quantity is more than what came through the gate` } }))
      return
    }
    const toPost = items.filter((entry) => entry.quantity > 0)
    if (toPost.length === 0) {
      setPostResult((prev) => ({ ...prev, [inv.id]: { ok: false, text: 'Enter the accepted quantity for at least one item' } }))
      return
    }

    const summary = toPost
      .map((entry) => {
        const item = inv.items.find((i) => i.poItemNumber === entry.poItemNumber)
        return `Item ${entry.poItemNumber} ${item?.materialDesc || item?.materialCode || ''}: ${formatQty(entry.quantity)} ${item?.uom || ''}`
      })
      .join('\n')
    if (!window.confirm(`Post GRN in SAP for invoice ${inv.invoiceNumber}?\n\n${summary}\n\nThis moves the goods from blocked to unrestricted stock. A mistake can only be reversed in SAP.`)) {
      return
    }

    setPosting(inv.id)
    setPostResult((prev) => ({ ...prev, [inv.id]: { ok: true, text: '' } }))
    try {
      const token = localStorage.getItem('token')
      const response = await fetch(`${API}/api/edi-invoices/${inv.id}/grns`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: toPost })
      })
      const data = await response.json()
      const grn: GrnRecord | undefined = data.data?.grn
      setPostResult((prev) => ({
        ...prev,
        [inv.id]: data.success
          ? { ok: true, text: `GRN posted: ${grn?.materialDocument || ''}${grn?.materialDocYear ? ` / ${grn.materialDocYear}` : ''}` }
          : { ok: false, text: data.error || 'GRN posting failed' }
      }))
      if (data.data?.items) {
        setInvoices((prev) =>
          prev.map((row) => (row.id === inv.id ? { ...row, items: data.data.items, grns: grn ? [...row.grns, grn] : row.grns } : row))
        )
        setQuantities((prev) => {
          const next = { ...prev }
          inv.items.forEach((item) => delete next[qtyKey(inv.id, item.poItemNumber)])
          return next
        })
      }
    } catch (err) {
      console.error('Error posting GRN:', err)
      setPostResult((prev) => ({ ...prev, [inv.id]: { ok: false, text: 'Error connecting to server' } }))
    } finally {
      setPosting(null)
    }
  }

  return (
    <MainLayout>
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 flex items-center">
              <PackageCheck className="mr-2" /> Post GRN
            </h1>
            <p className="text-gray-600 dark:text-gray-400 text-sm">
              Deliveries that passed the gate are in blocked stock. Enter the quantity stores accepted to post the GRN and move it to unrestricted stock.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={checkReversals}
              disabled={checkingReversals}
              className="px-3 py-2 text-sm text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center disabled:opacity-60"
              title="Check SAP for gate entries or GRNs reversed there (104 / 106)"
            >
              {checkingReversals ? <Loader2 size={16} className="mr-2 animate-spin" /> : <RefreshCw size={16} className="mr-2" />}
              Refresh from SAP
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 mb-4">
          <div className="flex rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-sm">
            {([
              ['waiting', `Waiting for GRN (${waitingCount})`],
              ['done', 'Completed'],
              ['all', 'All']
            ] as Array<[View, string]>).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setView(key)}
                className={`px-3 py-2 ${view === key ? 'bg-blue-600 text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="relative flex-1 min-w-[220px]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoice, vendor, PO, material, vehicle..."
              className="w-full pl-9 pr-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
            />
          </div>
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
            aria-label="Gate entries from"
          >
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last 1 year</option>
          </select>
        </div>

        {loading ? (
          <div className="flex items-center justify-center h-48">
            <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
          </div>
        ) : error ? (
          <div className="flex items-center text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-3">
            <AlertCircle size={18} className="mr-2" /> {error}
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-16 text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700">
            {view === 'waiting' ? 'No deliveries waiting for GRN.' : 'No deliveries found.'}
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((inv) => {
              const waiting = isWaiting(inv)
              const result = postResult[inv.id]
              return (
                <div key={inv.id} className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
                  <div className="px-5 py-3 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm">
                      <Link href={`/invoices/${inv.id}`} className="font-semibold text-blue-600 dark:text-blue-400 hover:underline">
                        Invoice {inv.invoiceNumber}
                      </Link>
                      <span className="text-gray-600 dark:text-gray-400"> · {inv.supplierName || inv.supplierCode} · PO {inv.poNumber}</span>
                      {inv.vehicleNo && <span className="text-gray-600 dark:text-gray-400"> · {inv.vehicleNo}</span>}
                    </div>
                    <div className="text-xs text-gray-600 dark:text-gray-400">
                      {inv.gateEntryStatus === 'reversed' ? (
                        <span className="text-amber-700 dark:text-amber-400">Gate entry {inv.gateEntryDocument} reversed in SAP</span>
                      ) : (
                        <>
                          Gate entry {inv.gateEntryDocument}
                          {inv.gateEntryDocYear ? ` / ${inv.gateEntryDocYear}` : ''}
                          {inv.gateEntryPostedAt ? ` · ${new Date(inv.gateEntryPostedAt).toLocaleString('en-IN')}` : ''}
                        </>
                      )}
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-xs text-gray-500 dark:text-gray-400 uppercase">
                          <th className="px-4 py-2 text-left">Item</th>
                          <th className="px-4 py-2 text-left">Material</th>
                          <th className="px-4 py-2 text-right">At Gate</th>
                          <th className="px-4 py-2 text-right">Accepted</th>
                          <th className="px-4 py-2 text-right">Waiting</th>
                          {waiting && <th className="px-4 py-2 text-right">Accept Now</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                        {inv.items.map((item) => (
                          <tr key={item.poItemNumber}>
                            <td className="px-4 py-2 text-gray-600 dark:text-gray-400">{item.poItemNumber}</td>
                            <td className="px-4 py-2 text-gray-900 dark:text-gray-100">
                              {item.materialDesc || '-'}
                              <span className="block text-xs text-gray-500 dark:text-gray-400 font-mono">{item.materialCode}</span>
                            </td>
                            <td className="px-4 py-2 text-right text-gray-900 dark:text-gray-100">{formatQty(item.gateEntryQuantity)} {item.uom}</td>
                            <td className="px-4 py-2 text-right text-green-700 dark:text-green-400">{formatQty(item.acceptedQuantity)}</td>
                            <td className="px-4 py-2 text-right font-medium text-gray-900 dark:text-gray-100">{formatQty(item.remainingQuantity)}</td>
                            {waiting && (
                              <td className="px-4 py-2 text-right">
                                {item.remainingQuantity > 0 ? (
                                  <input
                                    type="number"
                                    min={0}
                                    max={item.remainingQuantity}
                                    step="any"
                                    value={qtyValue(inv, item)}
                                    onChange={(e) => setQuantities((prev) => ({ ...prev, [qtyKey(inv.id, item.poItemNumber)]: e.target.value }))}
                                    className="w-28 px-2 py-1 text-right border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                                    aria-label={`Accepted quantity for item ${item.poItemNumber}`}
                                  />
                                ) : (
                                  <span className="text-xs text-gray-400">Done</span>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-gray-600 dark:text-gray-400 space-y-0.5">
                      {inv.grns.length === 0 ? (
                        <span>No GRN posted yet.</span>
                      ) : (
                        inv.grns.map((grn) => (
                          <div key={grn.id} className={grn.status === 'failed' ? 'text-red-600 dark:text-red-400' : grn.status === 'reversed' ? 'text-amber-700 dark:text-amber-400' : ''}>
                            {grn.status === 'posted' && `GRN ${grn.materialDocument || ''}${grn.materialDocYear ? ` / ${grn.materialDocYear}` : ''}`}
                            {grn.status === 'reversed' && `GRN ${grn.materialDocument || ''} reversed in SAP${grn.reversalDocument ? ` (${grn.reversalDocument})` : ''}`}
                            {grn.status === 'failed' && `Failed attempt: ${grn.message || 'SAP error'}`}
                            {' · '}{grn.lines.map((l) => `item ${l.poItemNumber}: ${formatQty(Number(l.quantity))}`).join(', ')}
                            {' · '}{new Date(grn.postedAt).toLocaleString('en-IN')} by {grn.postedBy}
                          </div>
                        ))
                      )}
                    </div>
                    {waiting && (
                      <button
                        onClick={() => handlePost(inv)}
                        disabled={posting !== null}
                        className="px-4 py-2 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center"
                      >
                        {posting === inv.id ? <Loader2 className="animate-spin h-4 w-4 mr-2" /> : null}
                        {posting === inv.id ? 'Posting GRN in SAP...' : 'Post GRN'}
                      </button>
                    )}
                  </div>

                  {result?.text && (
                    <div className={`mx-5 mb-3 flex items-start text-sm rounded-lg px-3 py-2 border ${result.ok
                      ? 'text-green-800 dark:text-green-300 bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'
                      : 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800'}`}
                    >
                      {result.ok ? <CheckCircle className="h-4 w-4 mr-2 mt-0.5 flex-shrink-0" /> : <XCircle className="h-4 w-4 mr-2 mt-0.5 flex-shrink-0" />}
                      <span>{result.text}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </MainLayout>
  )
}
