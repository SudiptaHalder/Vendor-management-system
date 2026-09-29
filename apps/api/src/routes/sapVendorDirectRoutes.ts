import { Router } from 'express';
import { prisma } from '@vendor-management/database';
import { authMiddleware } from '../middleware/auth.middleware';
import { VendorDetailService } from '../services/sap/vendorDetailService';
import { SAPAuth } from '../services/sap/shared/sapAuth';
const router = Router();

// Get complete vendor details
router.get('/vendors/complete/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    // The route param is our local vendor id (cuid), but SAP's Business Partner
    // key is the sapCode/sapBusinessPartnerId - resolve it before calling SAP.
    const vendor = await prisma.vendors.findUnique({
      where: { id },
      select: { sapBusinessPartnerId: true, sapCode: true }
    });

    const businessPartnerId = vendor?.sapBusinessPartnerId || vendor?.sapCode || id;

    const service = new VendorDetailService();
    const result = await service.getVendorDetailsWithRawData(businessPartnerId);
    res.json(result);
  } catch (error: any) {
    console.error('Error fetching vendor details:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch vendor details'
    });
  }
});

// The full vendor list takes ~15s to pull from SAP (2000+ vendors with
// address/email/tax expanded) and vendor master data changes rarely, so the
// unfiltered list is cached briefly. ?refresh=1 bypasses it.
const VENDOR_CACHE_MS = 10 * 60 * 1000;
let vendorListCache: { at: number; data: any[] } | null = null;

// Get vendor list (simple)
router.get('/vendors', authMiddleware, async (req, res) => {
  try {
    // No limit by default - admin needs every vendor. `limit` still caps it if passed.
    const { limit, search = '', refresh } = req.query;
    const cacheable = !limit && !search;

    if (cacheable && !refresh && vendorListCache && Date.now() - vendorListCache.at < VENDOR_CACHE_MS) {
      return res.json({
        success: true,
        data: vendorListCache.data,
        source: 'SAP Live (cached)',
        cachedAt: new Date(vendorListCache.at).toISOString(),
        count: vendorListCache.data.length
      });
    }
    const max = limit ? parseInt(limit as string, 10) : Infinity;
    const pageSize = 500;
    const sapAuth = SAPAuth.getInstance();
    const client = sapAuth.getClient();

    let filter = "BusinessPartnerCategory eq '2'";
    if (search) {
      // Keep quotes out of the OData string literal
      const term = String(search).replace(/'/g, "''");
      filter += ` and (substringof('${term}', BusinessPartnerName) or substringof('${term}', BusinessPartner))`;
    }

    // SAP caps a single response, so page through with $skip.
    const vendors: any[] = [];
    while (vendors.length < max) {
      const response = await client.get(
        '/sap/opu/odata/sap/API_BUSINESS_PARTNER/A_BusinessPartner',
        {
          params: {
            $format: 'json',
            $top: Math.min(pageSize, max - vendors.length),
            $skip: vendors.length,
            $filter: filter,
            $expand: 'to_BusinessPartnerAddress,to_BusinessPartnerAddress/to_EmailAddress,to_BusinessPartnerTax',
            $orderby: 'BusinessPartnerName asc'
          }
        }
      );
      const page = response.data.d?.results || [];
      vendors.push(...page);
      if (page.length < pageSize) break;
    }

    const transformedVendors = vendors.map((vendor: any) => {
      const address = vendor.to_BusinessPartnerAddress?.results?.[0];
      const emails = address?.to_EmailAddress?.results || [];
      const defaultEmail = emails.find((e: any) => e.IsDefaultEmailAddress === true) || emails[0];
      return {
        BusinessPartner: vendor.BusinessPartner,
        BusinessPartnerName: vendor.BusinessPartnerName || vendor.OrganizationBPName1,
        CityName: address?.CityName || null,
        Region: address?.Region || null,
        Country: address?.Country || null,
        EmailAddress: defaultEmail?.EmailAddress || null,
        TaxNumber: vendor.to_BusinessPartnerTax?.results?.[0]?.BPTaxNumber || vendor.TaxNumber || null,
        CreatedByUser: vendor.CreatedByUser,
        CreationDate: vendor.CreationDate
      };
    });

    if (cacheable) {
      vendorListCache = { at: Date.now(), data: transformedVendors };
    }

    res.json({
      success: true,
      data: transformedVendors,
      source: 'SAP Live',
      cachedAt: new Date().toISOString(),
      count: transformedVendors.length
    });
  } catch (error: any) {
    console.error('Error fetching vendors:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch vendors'
    });
  }
});

export default router;
