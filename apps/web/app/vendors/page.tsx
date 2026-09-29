'use client'

import { useState, useEffect, useMemo } from 'react';
import MainLayout from '@/components/layout/MainLayout';
import { Building2, Search, RefreshCw, Eye, MapPin, Mail, Phone, CreditCard, Users, Zap, AlertCircle, ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import GstinStatus from '@/components/vendors/GstinStatus';
import { validateGstin } from '@/lib/gstin';

const PAGE_SIZE = 50;

interface Vendor {
  id: string;
  supplierCode: string;
  supplierName: string;
  gstn: string;
  contactName: string;
  email: string;
  phone: string;
  city: string;
  state: string;
  status: string;
  sapSyncStatus: string;
}

interface Metrics {
  totalVendors: number;
  activeVendors: number;
  vendorsWithGSTN: number;
}

export default function VendorsPage() {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [metrics, setMetrics] = useState<Metrics>({ totalVendors: 0, activeVendors: 0, vendorsWithGSTN: 0 });
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [gstIssuesOnly, setGstIssuesOnly] = useState(false);

  // forceRefresh skips the API's short-lived cache of the full vendor list
  const fetchVendorsFromSAP = async (forceRefresh = false) => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        window.location.href = '/admin-login';
        return;
      }

      setRefreshing(true);
      setError('');

      // First, get the total count from SAP
      const countRes = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/sap/live/vendors/count`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const countData = await countRes.json();
      const totalCount = countData.success ? countData.data?.count || 0 : 0;

      // Every vendor is loaded once; search and paging happen in the browser.
      // (This used to load only the first 200, and search called an
      // endpoint that doesn't exist.)
      const url = `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/sap/vendors${forceRefresh ? '?refresh=1' : ''}`;
      
      const vendorsRes = await fetch(url, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const vendorsData = await vendorsRes.json();
      
      if (vendorsData.success && vendorsData.data) {
        // Transform SAP data to match our interface
        const processedVendors = vendorsData.data.map((vendor: any) => ({
          id: vendor.BusinessPartner || vendor.supplierCode || vendor.id,
          supplierCode: vendor.BusinessPartner || vendor.supplierCode,
          supplierName: vendor.BusinessPartnerName || vendor.supplierName || vendor.OrganizationBPName1 || vendor.name || 'Unknown',
          gstn: vendor.TaxNumber || vendor.gstn || null,
          contactName: vendor.BusinessPartnerFullName || vendor.contactName || null,
          email: vendor.EmailAddress || vendor.email || null,
          phone: vendor.PhoneNumber || vendor.phone || null,
          city: vendor.CityName || vendor.city || null,
          state: vendor.Region || vendor.state || null,
          status: vendor.AuthorizationGroup === '0001' ? 'active' : 'pending',
          sapSyncStatus: 'synced'
        }));
        setVendors(processedVendors);
        
        // Update metrics with TOTAL count from SAP
        setMetrics({
          totalVendors: totalCount || processedVendors.length,
          activeVendors: processedVendors.filter((v: any) => v.status === 'active').length,
          vendorsWithGSTN: processedVendors.filter((v: any) => v.gstn).length
        });
      } else {
        setError(vendorsData.error || 'Failed to fetch vendors from SAP');
      }
    } catch (err: any) {
      console.error('Error fetching vendors from SAP:', err);
      setError(err.message || 'Failed to connect to SAP');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchVendorsFromSAP();
  }, []);

  const filteredVendors = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return vendors.filter((v) => {
      if (gstIssuesOnly) {
        const status = validateGstin(v.gstn, v.state).status;
        if (status !== 'invalid' && status !== 'warning') return false;
      }
      if (!term) return true;
      return [v.supplierName, v.supplierCode, v.email, v.gstn, v.city]
        .some((field) => field && String(field).toLowerCase().includes(term));
    });
  }, [vendors, searchTerm, gstIssuesOnly]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, gstIssuesOnly]);

  const totalPages = Math.max(1, Math.ceil(filteredVendors.length / PAGE_SIZE));
  const pageVendors = filteredVendors.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const getStatusBadge = (status: string) => {
    const colors: Record<string, string> = {
      active: 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300',
      pending: 'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-800 dark:text-yellow-300',
      inactive: 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300'
    };
    return colors[status] || 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200';
  };

  if (loading) {
    return (
      <MainLayout>
        <div className="flex items-center justify-center h-96">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        </div>
      </MainLayout>
    );
  }

  return (
    <MainLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex justify-between items-center">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Vendors</h1>
            <div className="flex items-center space-x-3 mt-1">
              <p className="text-gray-600 dark:text-gray-400">Live Vendor Master Data from SAP S/4HANA</p>
              <span className="flex items-center text-xs bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 px-2 py-1 rounded-full">
                <Zap size={12} className="mr-1" />
                SAP Live
              </span>
            </div>
          </div>
          <button
            onClick={() => fetchVendorsFromSAP(true)}
            disabled={refreshing}
            className="flex items-center space-x-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh from SAP'}</span>
          </button>
        </div>

        {error && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 flex items-start space-x-3">
            <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-red-800 dark:text-red-300">SAP Connection Error</p>
              <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
              <button 
                onClick={() => fetchVendorsFromSAP(true)}
                className="mt-2 text-sm text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 underline"
              >
                Try Again
              </button>
            </div>
          </div>
        )}

        {/* Metrics Cards - Showing TOTAL SAP count */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white dark:bg-gray-900 rounded-xl p-6 border-l-4 border-blue-500 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Total Vendors</p>
                <p className="text-2xl font-bold">{metrics.totalVendors.toLocaleString()}</p>
                <p className="text-xs text-green-600 dark:text-green-400 mt-1">✓ Live from SAP</p>
              </div>
              <Building2 className="w-8 h-8 text-blue-500" />
            </div>
          </div>
          <div className="bg-white dark:bg-gray-900 rounded-xl p-6 border-l-4 border-green-500 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Active Vendors</p>
                <p className="text-2xl font-bold text-green-600 dark:text-green-400">{metrics.activeVendors.toLocaleString()}</p>
                <p className="text-xs text-green-600 dark:text-green-400 mt-1">✓ Live from SAP</p>
              </div>
              <Users className="w-8 h-8 text-green-500" />
            </div>
          </div>
          <div className="bg-white dark:bg-gray-900 rounded-xl p-6 border-l-4 border-purple-500 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Vendors with GSTN</p>
                <p className="text-2xl font-bold text-purple-600 dark:text-purple-400">{metrics.vendorsWithGSTN}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">From SAP data</p>
              </div>
              <CreditCard className="w-8 h-8 text-purple-500" />
            </div>
          </div>
        </div>

        {/* Search Bar */}
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400 dark:text-gray-500" />
          <input
            type="text"
            placeholder="Search vendors by name, code, email, GSTIN or city..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:border-blue-500"
          />
        </div>
        <label className="flex items-center space-x-2 text-sm text-gray-700 dark:text-gray-300 w-fit cursor-pointer">
          <input
            type="checkbox"
            checked={gstIssuesOnly}
            onChange={(e) => setGstIssuesOnly(e.target.checked)}
            className="rounded border-gray-300 dark:border-gray-600"
          />
          <span>Only vendors with GSTIN issues</span>
        </label>

        {/* Vendors Table */}
        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Vendor</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">GSTN</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Contact</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Location</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Status</th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {pageVendors.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                      {vendors.length === 0
                        ? 'No vendors found in SAP. Click "Refresh from SAP" to fetch vendors.'
                        : 'No vendors match your search.'}
                    </td>
                  </tr>
                ) : (
                  pageVendors.map((vendor) => (
                    <tr key={vendor.supplierCode || vendor.id} className="hover:bg-gray-50 dark:hover:bg-gray-800">
                      <td className="px-6 py-4">
                        <div>
                          <p className="font-medium text-gray-900 dark:text-gray-100">{vendor.supplierName}</p>
                          <p className="text-sm text-gray-500 dark:text-gray-400">Code: {vendor.supplierCode}</p>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <GstinStatus gstin={vendor.gstn} region={vendor.state} variant="compact" />
                      </td>
                      <td className="px-6 py-4">
                        <div className="space-y-1">
                          {vendor.contactName && (
                            <p className="text-sm text-gray-900 dark:text-gray-100">{vendor.contactName}</p>
                          )}
                          {vendor.email && (
                            <div className="flex items-center space-x-1 text-xs text-gray-500 dark:text-gray-400">
                              <Mail size={12} />
                              <span>{vendor.email}</span>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        {vendor.city && (
                          <div className="flex items-center space-x-1">
                            <MapPin size={14} className="text-gray-400 dark:text-gray-500" />
                            <span className="text-sm text-gray-600 dark:text-gray-400">{vendor.city}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <span className={`px-2 py-1 text-xs rounded-full ${getStatusBadge(vendor.status)}`}>
                          {vendor.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <Link
                          href={`/vendors/${vendor.supplierCode}`}
                          className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 inline-flex items-center space-x-1"
                        >
                          <Eye size={16} />
                          <span>View Details</span>
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {filteredVendors.length > PAGE_SIZE && (
            <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <div className="text-sm text-gray-500 dark:text-gray-400">
                Showing {(currentPage - 1) * PAGE_SIZE + 1} to {Math.min(currentPage * PAGE_SIZE, filteredVendors.length)} of {filteredVendors.length} vendors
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

        {/* SAP Connection Status */}
        <div className={`rounded-lg p-4 flex items-center justify-between ${
          error ? 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800' : 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
        }`}>
          <div className="flex items-center space-x-3">
            <div className={`w-2 h-2 rounded-full animate-pulse ${
              error ? 'bg-red-500' : 'bg-green-500'
            }`}></div>
            <div>
              <p className={`text-sm font-medium ${
                error ? 'text-red-800 dark:text-red-300' : 'text-green-800 dark:text-green-300'
              }`}>
                {error ? 'SAP Connection Issue' : 'Connected to SAP S/4HANA Cloud'}
              </p>
              <p className={`text-xs ${
                error ? 'text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300'
              }`}>
                {error ? 'Failed to fetch vendor data' : `${vendors.length.toLocaleString()} of ${metrics.totalVendors.toLocaleString()} vendors loaded from SAP Business Partner API`}
              </p>
            </div>
          </div>
          <div className="text-xs text-gray-500 dark:text-gray-400">
            {metrics.totalVendors > 0 ? `${metrics.totalVendors.toLocaleString()} total vendors` : 'No vendors loaded'}
          </div>
        </div>
      </div>
    </MainLayout>
  );
}
