// A_PurchaseOrder has no header amount field (TotalAmount doesn't exist on
// the entity - confirmed live), so the PO value has to be summed from items.
// NetPriceAmount is per NetPriceQuantity units (usually 1, but e.g. "per 100").
export function itemNetValue(item: any): number {
  const qty = parseFloat(item.OrderQuantity) || 0;
  const price = parseFloat(item.NetPriceAmount) || 0;
  const per = parseFloat(item.NetPriceQuantity) || 1;
  return (qty * price) / per;
}

export function purchaseOrderTotal(items: any[]): number {
  return items.reduce((sum, item) => sum + itemNetValue(item), 0);
}
