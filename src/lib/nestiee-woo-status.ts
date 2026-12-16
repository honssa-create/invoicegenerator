/**
 * Nestiee WooCommerce statuses that belong to 燕窩回禮, not 網上訂單出貨.
 *
 * `wedding-confirmed` is the Woo slug labelled 燕窩回禮訂單 – 已確認.
 * Other 燕窩回禮 slugs use the same `wedding` prefix (`wc-` is stripped).
 * A stored label that already contains 燕窩回禮 is treated the same way.
 */

export function isNestieeWeddingWooStatus(status: string | null | undefined): boolean {
  const raw = String(status || '').trim();
  if (!raw) return false;
  if (raw.includes('燕窩回禮')) return true;
  const slug = raw.toLowerCase().replace(/^wc-/, '');
  return slug.includes('wedding');
}

/**
 * Status written to `orders.status` during Nestiee ingest.
 * Mapped ecommerce statuses pass through. A 燕窩回禮 Woo status is still saved
 * (so `fields.woo_status` is recorded) and keeps the row's current status, or
 * `processing` when the order is new, so /ops-updates does not gain a new status.
 */
export function nestieeStoredStatus(
  wooStatus: string,
  existingStatus: string | null | undefined,
  mappedStatus: string | null,
): string | null {
  if (mappedStatus) return mappedStatus;
  if (!isNestieeWeddingWooStatus(wooStatus)) return null;
  const current = String(existingStatus || '').trim();
  return current || 'processing';
}
