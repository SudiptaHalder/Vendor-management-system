import { SAPSyncService } from './sapSyncService';

/**
 * Material document sync used by the full sync (syncAll / cron) and
 * POST /api/admin/sync/material-documents.
 *
 * This used to have its own implementation that saved documents without
 * the table's required fields (plant, material, quantity, unit, vendor,
 * amount, currency), so every record failed. It now runs the same working
 * sync as the background job (SAPSyncService) and keeps the result shape
 * its callers expect.
 */
export async function syncMaterialDocuments(): Promise<{ synced: number; updated: number; failed: number; total: number }> {
  const result = await new SAPSyncService().syncMaterialDocuments();
  return {
    synced: result.recordsSynced,
    updated: 0, // the background sync upserts and doesn't report updates separately
    failed: result.recordsFailed,
    total: result.recordsSynced + result.recordsFailed
  };
}
