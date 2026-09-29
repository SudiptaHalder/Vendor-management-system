'use client'

import { AlertTriangle, CheckCircle, XCircle } from 'lucide-react'
import { validateGstin } from '@/lib/gstin'

interface GstinStatusProps {
  gstin: string | null | undefined
  /** Vendor address region (e.g. SAP "MH") - used to spot a state mismatch */
  region?: string | null
  /** compact = number + icon with tooltip (tables); full = number + alert box */
  variant?: 'compact' | 'full'
}

/**
 * Shows a GSTIN with a red alert when it's malformed/partial/placeholder,
 * so admin knows to verify it with the vendor. Format + checksum only - a
 * passing number is well-formed, not confirmed as registered.
 */
export default function GstinStatus({ gstin, region, variant = 'full' }: GstinStatusProps) {
  const check = validateGstin(gstin, region)

  if (check.status === 'missing') {
    return <span className="text-gray-500 dark:text-gray-400">{variant === 'compact' ? '-' : 'Not available'}</span>
  }

  if (variant === 'compact') {
    return (
      <span className="inline-flex items-center gap-1.5" title={check.message}>
        <span className={`text-sm font-mono ${check.status === 'invalid' ? 'text-red-600 dark:text-red-400' : ''}`}>{gstin}</span>
        {check.status === 'invalid' && <XCircle size={14} className="text-red-600 dark:text-red-400 flex-shrink-0" aria-label="Invalid GSTIN" />}
        {check.status === 'warning' && <AlertTriangle size={14} className="text-amber-500 flex-shrink-0" aria-label="GSTIN warning" />}
      </span>
    )
  }

  return (
    <div>
      <div className="flex items-center gap-2">
        <p className={`font-mono ${check.status === 'invalid' ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-gray-100'}`}>{gstin}</p>
        {check.status === 'valid' && (
          <span title="Format and checksum are valid - not a confirmation that it is registered with GST">
            <CheckCircle size={16} className="text-green-600 dark:text-green-400" aria-label="Valid GSTIN format" />
          </span>
        )}
      </div>
      {check.status === 'invalid' && (
        <div className="mt-2 flex items-start gap-2 rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2">
          <XCircle size={16} className="text-red-600 dark:text-red-400 mt-0.5 flex-shrink-0" />
          <div className="text-sm">
            <p className="font-medium text-red-800 dark:text-red-300">This GSTIN is not valid - please verify with the vendor</p>
            <p className="text-red-600 dark:text-red-400">{check.message}</p>
          </div>
        </div>
      )}
      {check.status === 'warning' && (
        <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-3 py-2">
          <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 mt-0.5 flex-shrink-0" />
          <div className="text-sm">
            <p className="font-medium text-amber-800 dark:text-amber-300">Please verify this GSTIN</p>
            <p className="text-amber-700 dark:text-amber-400">{check.message}</p>
          </div>
        </div>
      )}
    </div>
  )
}
