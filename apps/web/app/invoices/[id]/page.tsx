'use client'

import { useState, useEffect } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import MainLayout from '@/components/layout/MainLayout'
import type { GateEntryStatus, InvoiceGrnSummary } from '@/components/invoices/GoodsStatus'
import { ArrowLeft, AlertCircle, Printer, Info } from 'lucide-react'

interface EdiInvoiceLine {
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

interface EdiInvoiceDetail {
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
  gateEntryStatus: GateEntryStatus
  gateEntryDocument: string | null
  gateEntryDocYear: string | null
  gateEntryPostedAt: string | null
  gateEntryPostedBy: string | null
  gateEntryMessage: string | null
  gateEntryReversalDoc: string | null
  grns: Array<InvoiceGrnSummary & {
    id: string
    postedAt: string
    postedBy: string
    reversalDocument: string | null
    lines: Array<{ poItemNumber: string; quantity: number }>
  }>
  lines: EdiInvoiceLine[]
}

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : '-')

const formatCurrency = (amount: number | null, currency = 'INR') =>
  amount === null
    ? '-'
    : new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: 2 }).format(amount)

export default function InvoiceDetailPage() {
  const params = useParams()
  const id = params.id as string
  const [invoice, setInvoice] = useState<EdiInvoiceDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const load = async () => {
      const token = localStorage.getItem('token')
      if (!token) {
        window.location.href = '/admin-login'
        return
      }
      try {
        const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/edi-invoices/${id}`, {
          headers: { Authorization: `Bearer ${token}` }
        })
        const data = await response.json()
        if (data.success) {
          setInvoice(data.data)
        } else {
          setError(data.error || 'Invoice not found')
        }
      } catch (err) {
        console.error('Error loading invoice:', err)
        setError('Error connecting to server')
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [id])

  if (loading) {
    return (
      <MainLayout>
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        </div>
      </MainLayout>
    )
  }

  if (error || !invoice) {
    return (
      <MainLayout>
        <div className="text-center py-12">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
          <p className="text-gray-700 dark:text-gray-300 mb-4">{error || 'Invoice not found'}</p>
          <Link href="/invoices" className="inline-flex items-center px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700">
            <ArrowLeft size={16} className="mr-2" /> Back to Invoices
          </Link>
        </div>
      </MainLayout>
    )
  }

  const details: Array<[string, React.ReactNode]> = [
    ['Invoice Number', invoice.invoiceNumber],
    ['Invoice Date', formatDate(invoice.invoiceDate)],
    ['Vendor', <span key="v">{invoice.supplierName || '-'}<span className="block text-xs text-gray-500 dark:text-gray-400">{invoice.supplierCode}</span></span>],
    ['PO Number', (
      <Link key="po" href={`/procurement/purchase-orders/${invoice.poNumber}`} className="text-blue-600 dark:text-blue-400 hover:underline">
        {invoice.poNumber}{invoice.isSchedulingAgreement ? ' (Open PO)' : ''}
      </Link>
    )],
    ['SAP Delivery (barcode)', <span key="d" className="font-mono">{invoice.deliveryDocument}</span>],
    ['Vehicle Number', invoice.vehicleNo || '-'],
    ['Submitted', new Date(invoice.submittedAt).toLocaleString()],
    ['Total Amount', <span key="t" className="font-bold text-blue-600 dark:text-blue-400">{formatCurrency(invoice.totalAmount, invoice.currency)}</span>],
    ['Gate Entry (103)', invoice.gateEntryStatus === 'posted' ? (
      <span key="g" className="text-green-700 dark:text-green-400 font-medium" title={invoice.gateEntryPostedBy ? `Posted by ${invoice.gateEntryPostedBy}` : ''}>
        {invoice.gateEntryDocument || 'Posted'}{invoice.gateEntryDocYear ? ` / ${invoice.gateEntryDocYear}` : ''}
        {invoice.gateEntryPostedAt && <span className="block text-xs text-gray-500 dark:text-gray-400">{new Date(invoice.gateEntryPostedAt).toLocaleString()}</span>}
      </span>
    ) : invoice.gateEntryStatus === 'failed' ? (
      <span key="g" className="text-red-700 dark:text-red-400" title={invoice.gateEntryMessage || ''}>
        Failed<span className="block text-xs">{invoice.gateEntryMessage}</span>
      </span>
    ) : invoice.gateEntryStatus === 'reversed' ? (
      <span key="g" className="text-amber-700 dark:text-amber-400">
        Reversed in SAP<span className="block text-xs">{invoice.gateEntryDocument}{invoice.gateEntryReversalDoc ? ` → ${invoice.gateEntryReversalDoc}` : ''}</span>
      </span>
    ) : (
      <span key="g" className="text-gray-500 dark:text-gray-400">Not posted yet</span>
    )],
    ['GRN (105)', invoice.grns.length > 0 ? (
      <span key="r" className="space-y-1 block">
        {invoice.grns.map((grn) => (
          <span key={grn.id} className={`block ${grn.status === 'posted' ? 'text-green-700 dark:text-green-400 font-medium' : 'text-amber-700 dark:text-amber-400'}`} title={`Posted by ${grn.postedBy}`}>
            {grn.materialDocument || 'Posted'}{grn.materialDocYear ? ` / ${grn.materialDocYear}` : ''}
            {grn.status === 'reversed' ? ' (reversed)' : ''}
            <span className="block text-xs text-gray-500 dark:text-gray-400 font-normal">
              {new Date(grn.postedAt).toLocaleString()} · {grn.lines.map((l) => `item ${l.poItemNumber}: ${l.quantity}`).join(', ')}
            </span>
          </span>
        ))}
      </span>
    ) : (
      <span key="r" className="text-gray-500 dark:text-gray-400">{invoice.gateEntryStatus === 'posted' ? 'Waiting for stores' : 'Not posted yet'}</span>
    )]
  ]

  return (
    <MainLayout>
      <div className="max-w-5xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center space-x-3">
            <Link href="/invoices" className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg" aria-label="Back to invoices">
              <ArrowLeft size={20} className="text-gray-600 dark:text-gray-400" />
            </Link>
            <div>
              <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Invoice {invoice.invoiceNumber}</h1>
              <p className="text-gray-600 dark:text-gray-400">{invoice.supplierName || invoice.supplierCode}</p>
            </div>
          </div>
          <button
            onClick={() => window.print()}
            className="px-4 py-2 text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center"
          >
            <Printer size={16} className="mr-2" /> Print
          </button>
        </div>

        {invoice.source === 'sap_import' && (
          <div className="mb-4 flex items-start text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-4 py-3">
            <Info size={16} className="mr-2 mt-0.5 flex-shrink-0" />
            This EDI was submitted before invoices were stored in VMS and was imported from SAP. SAP doesn't keep the invoice date or prices, so those aren't available.
          </div>
        )}

        {invoice.status === 'quantity_unconfirmed' && (
          <div className="mb-4 flex items-start text-sm text-red-800 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-3">
            <AlertCircle size={16} className="mr-2 mt-0.5 flex-shrink-0" />
            SAP created delivery {invoice.deliveryDocument}, but confirming its delivery / put-away quantity failed. Please check and confirm the quantity on this delivery in SAP.
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          {details.map(([label, value]) => (
            <div key={label} className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
              <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
              <div className="text-sm text-gray-900 dark:text-gray-100 mt-1">{value}</div>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800">
            <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-300">Line Items ({invoice.lines.length})</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-800">
                <tr>
                  {['PO Item', 'Material', 'Description', 'Plant', 'Quantity', 'UOM', 'Unit Price', 'Line Total'].map((h) => (
                    <th key={h} className={`px-4 py-3 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase ${['Quantity', 'Unit Price', 'Line Total'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {invoice.lines.map((line) => (
                  <tr key={line.id}>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{line.lineId}</td>
                    <td className="px-4 py-3 font-mono text-xs text-gray-900 dark:text-gray-100">{line.materialCode || '-'}</td>
                    <td className="px-4 py-3 text-gray-900 dark:text-gray-100">{line.materialDesc || '-'}</td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{line.plantCode || '-'}</td>
                    <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">{line.quantity.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{line.uom || '-'}</td>
                    <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">{formatCurrency(line.unitPrice, invoice.currency)}</td>
                    <td className="px-4 py-3 text-right font-medium text-gray-900 dark:text-gray-100">{formatCurrency(line.lineTotal, invoice.currency)}</td>
                  </tr>
                ))}
              </tbody>
              {invoice.totalAmount !== null && (
                <tfoot className="bg-gray-50 dark:bg-gray-800">
                  <tr>
                    <td colSpan={7} className="px-4 py-3 text-right font-semibold text-gray-700 dark:text-gray-300">Total</td>
                    <td className="px-4 py-3 text-right font-bold text-gray-900 dark:text-gray-100">{formatCurrency(invoice.totalAmount, invoice.currency)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </div>
    </MainLayout>
  )
}
