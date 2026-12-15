'use client'

import { useState, useEffect, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import MainLayout from '@/components/layout/MainLayout'
import {
  FileText,
  Search,
  RefreshCw,
  Download,
  Eye,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  CheckCircle
} from 'lucide-react'

// Invoices vendors submit through Manual EDI (see /api/edi-invoices)
interface EdiInvoice {
  id: string
  invoiceNumber: string
  invoiceDate: string | null
  supplierCode: string
  supplierName: string | null
  poNumber: string
  isSchedulingAgreement: boolean
  deliveryDocument: string
  vehicleNo: string | null
  currency: string
  totalAmount: number | null
  status: string
  source: 'vms' | 'sap_import'
  submittedAt: string
  lineCount: number
  grnStatus: 'posted' | 'failed' | null
  grnMaterialDocument: string | null
}

const PAGE_SIZE = 20
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : '-')

const formatCurrency = (amount: number | null, currency = 'INR') =>
  amount === null
    ? '-'
    : new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: 2 }).format(amount)

export default function InvoicesPage() {
  const router = useRouter()
  const [invoices, setInvoices] = useState<EdiInvoice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [dateFilter, setDateFilter] = useState('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [importing, setImporting] = useState(false)
  const [importMessage, setImportMessage] = useState('')

  const getToken = () => {
    const token = localStorage.getItem('token')
    if (!token) window.location.href = '/admin-login'
    return token
  }

  const fetchInvoices = async () => {
    const token = getToken()
    if (!token) return
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`${API_URL}/api/edi-invoices`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await response.json()
      if (data.success) {
        setInvoices(data.data)
      } else {
        setError(data.error || 'Failed to load invoices')
      }
    } catch (err) {
      console.error('Error loading invoices:', err)
      setError('Error connecting to server')
    } finally {
      setLoading(false)
    }
  }

  // Pulls in EDIs that exist in SAP but have no invoice record yet
  const importFromSap = async () => {
    const token = getToken()
    if (!token) return
    setImporting(true)
    setImportMessage('')
    try {
      const response = await fetch(`${API_URL}/api/edi-invoices/import-from-sap`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await response.json()
      if (data.success) {
        setImportMessage(
          data.data.imported > 0
            ? `Imported ${data.data.imported} EDI${data.data.imported === 1 ? '' : 's'} from SAP.`
            : 'Everything in SAP is already here - nothing to import.'
        )
        fetchInvoices()
      } else {
        setImportMessage(data.error || 'Import from SAP failed')
      }
    } catch (err) {
      console.error('Error importing from SAP:', err)
      setImportMessage('Error connecting to server')
    } finally {
      setImporting(false)
    }
  }

  useEffect(() => {
    fetchInvoices()
  }, [])

  const filteredInvoices = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    const now = new Date()
    const since =
      dateFilter === 'today' ? new Date(new Date().setHours(0, 0, 0, 0))
        : dateFilter === 'week' ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        : dateFilter === 'month' ? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
        : null

    return invoices.filter((inv) => {
      if (since && new Date(inv.submittedAt) < since) return false
      if (!term) return true
      return [inv.invoiceNumber, inv.supplierName, inv.supplierCode, inv.poNumber, inv.deliveryDocument, inv.vehicleNo]
        .some((field) => field && field.toLowerCase().includes(term))
    })
  }, [invoices, searchTerm, dateFilter])

  useEffect(() => {
    setCurrentPage(1)
  }, [searchTerm, dateFilter])

  const totalPages = Math.max(1, Math.ceil(filteredInvoices.length / PAGE_SIZE))
  const pageInvoices = filteredInvoices.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const totals = useMemo(() => {
    const today = new Date(new Date().setHours(0, 0, 0, 0))
    return {
      count: invoices.length,
      value: invoices.reduce((sum, inv) => sum + (inv.totalAmount || 0), 0),
      today: invoices.filter((inv) => new Date(inv.submittedAt) >= today).length,
      vendors: new Set(invoices.map((inv) => inv.supplierCode)).size
    }
  }, [invoices])

  const exportCsv = () => {
    const header = ['Invoice No', 'Invoice Date', 'Vendor Code', 'Vendor Name', 'PO Number', 'SAP Delivery', 'Vehicle', 'Lines', 'Total', 'Currency', 'Submitted', 'Source']
    const escape = (v: any) => {
      const s = v === null || v === undefined ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const rows = filteredInvoices.map((inv) => [
      inv.invoiceNumber, inv.invoiceDate ? inv.invoiceDate.slice(0, 10) : '', inv.supplierCode, inv.supplierName,
      inv.poNumber, inv.deliveryDocument, inv.vehicleNo, inv.lineCount, inv.totalAmount, inv.currency,
      new Date(inv.submittedAt).toLocaleString(), inv.source === 'vms' ? 'Portal' : 'Imported from SAP'
    ])
    const csv = '﻿' + [header, ...rows].map((r) => r.map(escape).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `edi-invoices-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <MainLayout>
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Invoices</h1>
          <p className="text-gray-600 dark:text-gray-400 mt-1">Invoices submitted by vendors through Manual EDI</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={importFromSap}
            disabled={importing}
            className="px-3 py-2 text-sm text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/30 flex items-center disabled:opacity-50"
            title="Bring in EDIs that exist in SAP but aren't listed here"
          >
            <Download size={16} className={`mr-2 ${importing ? 'animate-pulse' : ''}`} />
            {importing ? 'Importing...' : 'Import from SAP'}
          </button>
          <button
            onClick={exportCsv}
            disabled={filteredInvoices.length === 0}
            className="px-3 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center disabled:opacity-50"
          >
            <FileText size={16} className="mr-2" />
            Export CSV
          </button>
          <button
            onClick={fetchInvoices}
            className="p-2 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg"
            aria-label="Refresh"
          >
            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {importMessage && (
        <div className="mb-4 flex items-center text-sm text-blue-800 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg px-4 py-2">
          <CheckCircle size={16} className="mr-2 flex-shrink-0" />
          {importMessage}
        </div>
      )}

      {error && (
        <div className="mb-4 flex items-center text-sm text-red-800 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-2">
          <AlertCircle size={16} className="mr-2 flex-shrink-0" />
          {error}
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Total Invoices', value: totals.count.toLocaleString() },
          { label: 'Invoiced Value', value: formatCurrency(totals.value) },
          { label: 'Submitted Today', value: totals.today.toLocaleString() },
          { label: 'Vendors', value: totals.vendors.toLocaleString() }
        ].map((card) => (
          <div key={card.label} className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
            <p className="text-xs text-gray-500 dark:text-gray-400">{card.label}</p>
            <p className="text-xl font-bold text-gray-900 dark:text-gray-100 mt-1">{card.value}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4 mb-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-gray-500" />
            <input
              type="text"
              placeholder="Search by invoice no., vendor, PO, SAP delivery or vehicle..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full h-10 pl-9 pr-3 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:border-green-500 focus:ring-1 focus:ring-green-500 text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900"
            />
          </div>
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="w-full h-10 px-3 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:border-green-500 text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900"
          >
            <option value="all">All Time</option>
            <option value="today">Submitted Today</option>
            <option value="week">Last 7 Days</option>
            <option value="month">Last 30 Days</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr>
                {['Invoice No.', 'Vendor', 'PO Number', 'SAP Delivery', 'Invoice Date', 'Submitted', 'Amount', 'GRN', ''].map((h) => (
                  <th key={h} className={`px-4 py-3 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider ${h === 'Amount' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-6 py-12 text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                  </td>
                </tr>
              ) : pageInvoices.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                    <FileText size={40} className="mx-auto mb-3 text-gray-300" />
                    {invoices.length === 0
                      ? 'No invoices yet. They appear here as soon as a vendor submits a Manual EDI.'
                      : 'No invoices match your search.'}
                  </td>
                </tr>
              ) : (
                pageInvoices.map((inv) => (
                  <tr
                    key={inv.id}
                    className="hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer"
                    onClick={() => router.push(`/invoices/${inv.id}`)}
                  >
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="font-medium text-gray-900 dark:text-gray-100">{inv.invoiceNumber}</span>
                      {inv.source === 'sap_import' && (
                        <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400" title="Submitted before invoices were stored - imported from SAP without invoice date or prices">
                          from SAP
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-sm text-gray-900 dark:text-gray-100">{inv.supplierName || '-'}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{inv.supplierCode}</p>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-600 dark:text-gray-400">
                      {inv.poNumber}
                      {inv.isSchedulingAgreement && <span className="ml-1 text-[10px] text-blue-600 dark:text-blue-400">(Open PO)</span>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap font-mono text-sm text-gray-600 dark:text-gray-400">{inv.deliveryDocument}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-600 dark:text-gray-400">{formatDate(inv.invoiceDate)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-600 dark:text-gray-400">{formatDate(inv.submittedAt)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-right text-sm font-medium text-gray-900 dark:text-gray-100">{formatCurrency(inv.totalAmount, inv.currency)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm">
                      {inv.grnStatus === 'posted' ? (
                        <span className="px-2 py-0.5 rounded-full text-xs bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300">{inv.grnMaterialDocument || 'Posted'}</span>
                      ) : inv.grnStatus === 'failed' ? (
                        <span className="px-2 py-0.5 rounded-full text-xs bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300">Failed</span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-xs bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400">Pending</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <Eye size={18} className="inline text-blue-600 dark:text-blue-400" aria-label="View invoice" />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {filteredInvoices.length > PAGE_SIZE && (
          <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between">
            <div className="text-sm text-gray-500 dark:text-gray-400">
              Showing {(currentPage - 1) * PAGE_SIZE + 1} to {Math.min(currentPage * PAGE_SIZE, filteredInvoices.length)} of {filteredInvoices.length} invoices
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
    </MainLayout>
  )
}
