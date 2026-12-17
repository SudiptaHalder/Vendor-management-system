'use client'

import { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import MainLayout from '@/components/layout/MainLayout'
import { GateEntryBadge, GrnBadge, gateEntryText, grnText, type GateEntryStatus, type InvoiceGrnSummary } from '@/components/invoices/GoodsStatus'
import {
  Search,
  RefreshCw,
  FileText,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  X,
  ExternalLink,
  Info
} from 'lucide-react'

// Invoice Generated Report - every invoice line vendors submitted through
// Manual EDI in the chosen period. Data: /api/edi-invoices/report

interface ReportLine {
  id: string
  lineId: string
  poItemNumber: string
  materialCode: string | null
  materialDesc: string | null
  uom: string | null
  plantCode: string | null
  quantity: number
  unitPrice: number | null
  lineTotal: number | null
}

interface ReportInvoice {
  id: string
  invoiceNumber: string
  invoiceDate: string | null
  supplierCode: string
  supplierName: string | null
  vendorEmail: string | null
  vendorContact: string | null
  vendorCity: string | null
  vendorGstin: string | null
  poNumber: string
  isSchedulingAgreement: boolean
  deliveryDocument: string
  vehicleNo: string | null
  currency: string
  totalAmount: number | null
  source: 'vms' | 'sap_import'
  gateEntryStatus: GateEntryStatus
  gateEntryDocument: string | null
  gateEntryDocYear: string | null
  gateEntryPostedAt: string | null
  grns: Array<InvoiceGrnSummary & { postedAt: string }>
  submittedAt: string
  lines: ReportLine[]
}

// One table row per invoice line
interface ReportRow {
  key: string
  invoice: ReportInvoice
  line: ReportLine
}

type RangeOption = 'today' | 'week' | 'month' | 'custom'

const PAGE_SIZE = 25
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'

const toInputDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// Start/end of the period in the browser's local time (IST for users in India)
function getRange(option: RangeOption, customFrom: string, customTo: string): { from: Date; to: Date } | null {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)

  if (option === 'today') return { from: startOfToday, to: endOfToday }
  if (option === 'week') {
    // Week starts on Monday
    const daysSinceMonday = (now.getDay() + 6) % 7
    return { from: new Date(startOfToday.getTime() - daysSinceMonday * 86400000), to: endOfToday }
  }
  if (option === 'month') return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: endOfToday }

  if (!customFrom || !customTo) return null
  const [fy, fm, fd] = customFrom.split('-').map(Number)
  const [ty, tm, td] = customTo.split('-').map(Number)
  const from = new Date(fy, fm - 1, fd)
  const to = new Date(ty, tm - 1, td, 23, 59, 59, 999)
  return from <= to ? { from, to } : null
}

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString('en-IN') : '-')
const formatTime = (value: string) => new Date(value).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
const formatCurrency = (amount: number | null, currency = 'INR') =>
  amount === null
    ? '-'
    : new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: 2 }).format(amount)

export default function InvoiceGeneratedReportPage() {
  const [range, setRange] = useState<RangeOption>('today')
  const [customFrom, setCustomFrom] = useState(toInputDate(new Date()))
  const [customTo, setCustomTo] = useState(toInputDate(new Date()))
  const [invoices, setInvoices] = useState<ReportInvoice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [selected, setSelected] = useState<ReportInvoice | null>(null)

  const period = getRange(range, customFrom, customTo)

  // Esc closes the invoice details
  useEffect(() => {
    if (!selected) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSelected(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected])

  const fetchReport = async () => {
    const token = localStorage.getItem('token')
    if (!token) {
      window.location.href = '/admin-login'
      return
    }
    if (!period) {
      setError('Choose a valid date range - the "From" date must be on or before the "To" date.')
      setInvoices([])
      setLoading(false)
      return
    }

    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ from: period.from.toISOString(), to: period.to.toISOString() })
      const response = await fetch(`${API_URL}/api/edi-invoices/report?${params}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await response.json()
      if (data.success) {
        setInvoices(data.data)
      } else {
        setError(data.error || 'Failed to load report')
      }
    } catch (err) {
      console.error('Error loading invoice report:', err)
      setError('Error connecting to server')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchReport()
    // Custom range reloads as soon as both dates are set
  }, [range, customFrom, customTo])

  const rows: ReportRow[] = useMemo(
    () => invoices.flatMap((invoice) => invoice.lines.map((line) => ({ key: line.id, invoice, line }))),
    [invoices]
  )

  // Search matches anything on the invoice or the line
  const filteredRows = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    if (!term) return rows
    return rows.filter(({ invoice, line }) =>
      [
        invoice.invoiceNumber, invoice.poNumber, invoice.supplierCode, invoice.supplierName, invoice.vendorEmail,
        invoice.vendorContact, invoice.deliveryDocument, invoice.vehicleNo,
        line.lineId, line.materialCode, line.materialDesc, line.plantCode
      ].some((field) => field && String(field).toLowerCase().includes(term))
    )
  }, [rows, searchTerm])

  useEffect(() => {
    setCurrentPage(1)
  }, [searchTerm, range, customFrom, customTo])

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE))
  const pageRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const summary = useMemo(() => {
    const invoiceIds = new Set(filteredRows.map((r) => r.invoice.id))
    return {
      invoices: invoiceIds.size,
      lines: filteredRows.length,
      value: filteredRows.reduce((sum, r) => sum + (r.line.lineTotal || 0), 0),
      vendors: new Set(filteredRows.map((r) => r.invoice.supplierCode)).size
    }
  }, [filteredRows])

  const exportCsv = () => {
    const header = ['Date', 'Time', 'Invoice No', 'Invoice Date', 'PO Number', 'Line Item', 'Material', 'Description', 'Quantity', 'UOM', 'Plant', 'Unit Price', 'Line Total', 'Vendor Code', 'Vendor Name', 'Generated By', 'Vehicle No', 'SAP Delivery', 'Gate Entry', 'GRN']
    const escape = (v: any) => {
      const s = v === null || v === undefined ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const data = filteredRows.map(({ invoice, line }) => [
      formatDate(invoice.submittedAt), formatTime(invoice.submittedAt), invoice.invoiceNumber, formatDate(invoice.invoiceDate),
      invoice.poNumber, line.lineId, line.materialCode, line.materialDesc, line.quantity, line.uom, line.plantCode,
      line.unitPrice, line.lineTotal, invoice.supplierCode, invoice.supplierName, invoice.vendorEmail || invoice.vendorContact,
      invoice.vehicleNo, invoice.deliveryDocument,
      gateEntryText(invoice.gateEntryStatus, invoice.gateEntryDocument), grnText(invoice.gateEntryStatus, invoice.grns)
    ])
    const csv = '﻿' + [header, ...data].map((r) => r.map(escape).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `invoice-generated-report-${period ? toInputDate(period.from) : 'range'}-to-${period ? toInputDate(period.to) : ''}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const periodLabel = period
    ? range === 'today'
      ? `Today (${formatDate(period.from.toISOString())})`
      : `${formatDate(period.from.toISOString())} - ${formatDate(period.to.toISOString())}`
    : 'Invalid range'

  return (
    <MainLayout>
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Invoice Generated Report</h1>
          <p className="text-gray-600 dark:text-gray-400 mt-1">Invoices vendors generated through Manual EDI - {periodLabel}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={exportCsv}
            disabled={filteredRows.length === 0}
            className="px-3 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center disabled:opacity-50"
          >
            <FileText size={16} className="mr-2" /> Export CSV
          </button>
          <button
            onClick={fetchReport}
            className="p-2 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg"
            aria-label="Refresh"
          >
            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4 mb-6">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="range" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Period</label>
            <select
              id="range"
              value={range}
              onChange={(e) => setRange(e.target.value as RangeOption)}
              className="h-10 px-3 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900 focus:outline-none focus:border-green-500"
            >
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="month">This Month</option>
              <option value="custom">Custom Range</option>
            </select>
          </div>
          {range === 'custom' && (
            <>
              <div>
                <label htmlFor="from" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">From</label>
                <input
                  id="from"
                  type="date"
                  value={customFrom}
                  max={customTo}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="h-10 px-3 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900"
                />
              </div>
              <div>
                <label htmlFor="to" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">To</label>
                <input
                  id="to"
                  type="date"
                  value={customTo}
                  min={customFrom}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="h-10 px-3 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900"
                />
              </div>
            </>
          )}
          <div className="flex-1 min-w-[240px] relative">
            <label htmlFor="search" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Search</label>
            <Search className="absolute left-3 bottom-3 h-4 w-4 text-gray-400 dark:text-gray-500" />
            <input
              id="search"
              type="text"
              placeholder="PO, invoice no., vendor, material, plant, vehicle, SAP delivery..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full h-10 pl-9 pr-3 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 bg-white dark:bg-gray-900 focus:outline-none focus:border-green-500 focus:ring-1 focus:ring-green-500"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="mb-4 flex items-center text-sm text-red-800 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-2">
          <AlertCircle size={16} className="mr-2 flex-shrink-0" /> {error}
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Invoices', value: summary.invoices.toLocaleString('en-IN') },
          { label: 'Line Items', value: summary.lines.toLocaleString('en-IN') },
          { label: 'Invoiced Value', value: formatCurrency(summary.value) },
          { label: 'Vendors', value: summary.vendors.toLocaleString('en-IN') }
        ].map((card) => (
          <div key={card.label} className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
            <p className="text-xs text-gray-500 dark:text-gray-400">{card.label}</p>
            <p className="text-xl font-bold text-gray-900 dark:text-gray-100 mt-1">{card.value}</p>
          </div>
        ))}
      </div>

      {/* Report table - one row per invoice line */}
      <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr>
                {['Date & Time', 'Invoice No.', 'PO Number', 'Line', 'Material', 'Qty', 'Plant', 'Vendor', 'Generated By', 'Vehicle No.', 'Gate Entry', 'GRN'].map((h) => (
                  <th key={h} className={`px-3 py-3 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap ${h === 'Qty' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {loading ? (
                <tr>
                  <td colSpan={12} className="px-6 py-12 text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                  </td>
                </tr>
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                    <FileText size={40} className="mx-auto mb-3 text-gray-300" />
                    {rows.length === 0 ? `No invoices were generated in this period (${periodLabel}).` : 'No invoices match your search.'}
                  </td>
                </tr>
              ) : (
                pageRows.map(({ key, invoice, line }) => (
                  <tr
                    key={key}
                    onClick={() => setSelected(invoice)}
                    className="hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer"
                  >
                    <td className="px-3 py-3 whitespace-nowrap">
                      <p className="text-gray-900 dark:text-gray-100">{formatDate(invoice.submittedAt)}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{formatTime(invoice.submittedAt)}</p>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap font-medium text-gray-900 dark:text-gray-100">{invoice.invoiceNumber}</td>
                    <td className="px-3 py-3 whitespace-nowrap text-gray-700 dark:text-gray-300">
                      {invoice.poNumber}
                      {invoice.isSchedulingAgreement && <span className="block text-[10px] text-blue-600 dark:text-blue-400">Open PO</span>}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-gray-700 dark:text-gray-300">{line.lineId}</td>
                    <td className="px-3 py-3 max-w-[220px]">
                      <p className="font-mono text-xs text-gray-900 dark:text-gray-100">{line.materialCode || '-'}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 truncate" title={line.materialDesc || ''}>{line.materialDesc || ''}</p>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-right text-gray-900 dark:text-gray-100">
                      {line.quantity.toLocaleString('en-IN')} <span className="text-xs text-gray-500 dark:text-gray-400">{line.uom}</span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-gray-700 dark:text-gray-300">{line.plantCode || '-'}</td>
                    <td className="px-3 py-3 max-w-[200px]">
                      <p className="text-gray-900 dark:text-gray-100 truncate" title={invoice.supplierName || ''}>{invoice.supplierName || '-'}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{invoice.supplierCode}</p>
                    </td>
                    <td className="px-3 py-3 max-w-[200px] text-xs text-gray-700 dark:text-gray-300 truncate" title={invoice.vendorEmail || ''}>
                      {invoice.vendorEmail || invoice.vendorContact || 'Vendor portal'}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-gray-700 dark:text-gray-300">{invoice.vehicleNo || '-'}</td>
                    <td className="px-3 py-3 whitespace-nowrap text-xs">
                      <GateEntryBadge status={invoice.gateEntryStatus} document={invoice.gateEntryDocument} />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-xs">
                      <GrnBadge gateEntryStatus={invoice.gateEntryStatus} grns={invoice.grns} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {filteredRows.length > PAGE_SIZE && (
          <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between">
            <div className="text-sm text-gray-500 dark:text-gray-400">
              Showing {(currentPage - 1) * PAGE_SIZE + 1} to {Math.min(currentPage * PAGE_SIZE, filteredRows.length)} of {filteredRows.length} lines
            </div>
            <div className="flex space-x-2">
              <button
                onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                disabled={currentPage === 1}
                className="p-2 border border-gray-200 dark:border-gray-700 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50 dark:hover:bg-gray-800"
                aria-label="Previous page"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300">Page {currentPage} of {totalPages}</span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                disabled={currentPage === totalPages}
                className="p-2 border border-gray-200 dark:border-gray-700 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50 dark:hover:bg-gray-800"
                aria-label="Next page"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Full invoice details */}
      {selected && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setSelected(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="invoice-detail-title"
        >
          <div
            className="bg-white dark:bg-gray-900 rounded-xl shadow-xl w-full max-w-4xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-700 sticky top-0 bg-white dark:bg-gray-900">
              <div>
                <h2 id="invoice-detail-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100">Invoice {selected.invoiceNumber}</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Generated {formatDate(selected.submittedAt)} at {formatTime(selected.submittedAt)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  href={`/invoices/${selected.id}`}
                  className="text-sm text-blue-600 dark:text-blue-400 hover:underline flex items-center"
                >
                  Open full page <ExternalLink size={14} className="ml-1" />
                </Link>
                <button onClick={() => setSelected(null)} className="p-1 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg" aria-label="Close">
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-6">
              {selected.source === 'sap_import' && (
                <div className="flex items-start text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-4 py-3">
                  <Info size={16} className="mr-2 mt-0.5 flex-shrink-0" />
                  Submitted before invoices were stored in VMS - imported from SAP, so the invoice date and prices aren't available.
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4">
                  <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase mb-3">Invoice</h3>
                  <dl className="grid grid-cols-2 gap-y-2 text-sm">
                    <dt className="text-gray-500 dark:text-gray-400">Invoice No.</dt><dd className="text-gray-900 dark:text-gray-100 font-medium">{selected.invoiceNumber}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Invoice Date</dt><dd className="text-gray-900 dark:text-gray-100">{formatDate(selected.invoiceDate)}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">PO Number</dt>
                    <dd>
                      <Link href={`/procurement/purchase-orders/${selected.poNumber}`} className="text-blue-600 dark:text-blue-400 hover:underline">
                        {selected.poNumber}{selected.isSchedulingAgreement ? ' (Open PO)' : ''}
                      </Link>
                    </dd>
                    <dt className="text-gray-500 dark:text-gray-400">SAP Delivery</dt><dd className="text-gray-900 dark:text-gray-100 font-mono">{selected.deliveryDocument}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Vehicle No.</dt><dd className="text-gray-900 dark:text-gray-100">{selected.vehicleNo || '-'}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Generated On</dt><dd className="text-gray-900 dark:text-gray-100">{new Date(selected.submittedAt).toLocaleString('en-IN')}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Total</dt><dd className="text-gray-900 dark:text-gray-100 font-bold">{formatCurrency(selected.totalAmount, selected.currency)}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Gate Entry</dt>
                    <dd className="text-gray-900 dark:text-gray-100">
                      {selected.gateEntryStatus === 'posted'
                        ? `${selected.gateEntryDocument || 'Posted'}${selected.gateEntryDocYear ? ` / ${selected.gateEntryDocYear}` : ''}${selected.gateEntryPostedAt ? ` (${new Date(selected.gateEntryPostedAt).toLocaleString('en-IN')})` : ''}`
                        : selected.gateEntryStatus === 'failed'
                          ? 'Failed - retry from Verify Delivery'
                          : selected.gateEntryStatus === 'reversed'
                            ? `Reversed in SAP (${selected.gateEntryDocument || ''})`
                            : 'Not posted yet'}
                    </dd>
                    <dt className="text-gray-500 dark:text-gray-400">GRN</dt>
                    <dd className="text-gray-900 dark:text-gray-100">
                      {selected.grns.length > 0
                        ? selected.grns
                            .map((g) => `${g.materialDocument || 'Posted'}${g.materialDocYear ? ` / ${g.materialDocYear}` : ''} (${g.status === 'reversed' ? 'reversed' : new Date(g.postedAt).toLocaleString('en-IN')})`)
                            .join(', ')
                        : selected.gateEntryStatus === 'posted' ? 'Waiting for stores' : 'Not posted yet'}
                    </dd>
                  </dl>
                </div>
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4">
                  <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase mb-3">Vendor (generated by)</h3>
                  <dl className="grid grid-cols-2 gap-y-2 text-sm">
                    <dt className="text-gray-500 dark:text-gray-400">Name</dt><dd className="text-gray-900 dark:text-gray-100 font-medium">{selected.supplierName || '-'}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Vendor Code</dt>
                    <dd><Link href={`/vendors/${selected.supplierCode}`} className="text-blue-600 dark:text-blue-400 hover:underline">{selected.supplierCode}</Link></dd>
                    <dt className="text-gray-500 dark:text-gray-400">Email</dt><dd className="text-gray-900 dark:text-gray-100 break-all">{selected.vendorEmail || '-'}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">Contact</dt><dd className="text-gray-900 dark:text-gray-100">{selected.vendorContact || '-'}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">City</dt><dd className="text-gray-900 dark:text-gray-100">{selected.vendorCity || '-'}</dd>
                    <dt className="text-gray-500 dark:text-gray-400">GSTIN</dt><dd className="text-gray-900 dark:text-gray-100 font-mono">{selected.vendorGstin || '-'}</dd>
                  </dl>
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase px-4 py-3 bg-gray-50 dark:bg-gray-800">Line Items ({selected.lines.length})</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 dark:bg-gray-800">
                      <tr>
                        {['Line', 'Material', 'Description', 'Plant', 'Qty', 'UOM', 'Unit Price', 'Line Total'].map((h) => (
                          <th key={h} className={`px-3 py-2 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase ${['Qty', 'Unit Price', 'Line Total'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                      {selected.lines.map((line) => (
                        <tr key={line.id}>
                          <td className="px-3 py-2 text-gray-700 dark:text-gray-300">{line.lineId}</td>
                          <td className="px-3 py-2 font-mono text-xs text-gray-900 dark:text-gray-100">{line.materialCode || '-'}</td>
                          <td className="px-3 py-2 text-gray-900 dark:text-gray-100">{line.materialDesc || '-'}</td>
                          <td className="px-3 py-2 text-gray-700 dark:text-gray-300">{line.plantCode || '-'}</td>
                          <td className="px-3 py-2 text-right text-gray-900 dark:text-gray-100">{line.quantity.toLocaleString('en-IN')}</td>
                          <td className="px-3 py-2 text-gray-700 dark:text-gray-300">{line.uom || '-'}</td>
                          <td className="px-3 py-2 text-right text-gray-900 dark:text-gray-100">{formatCurrency(line.unitPrice, selected.currency)}</td>
                          <td className="px-3 py-2 text-right font-medium text-gray-900 dark:text-gray-100">{formatCurrency(line.lineTotal, selected.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </MainLayout>
  )
}
