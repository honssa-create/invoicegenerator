import { describe, expect, it } from 'vitest';
import { isNestieeWeddingWooStatus, nestieeStoredStatus } from './nestiee-woo-status';

describe('isNestieeWeddingWooStatus', () => {
  it('matches wedding-confirmed and other 燕窩回禮 slugs', () => {
    expect(isNestieeWeddingWooStatus('wedding-confirmed')).toBe(true);
    expect(isNestieeWeddingWooStatus('wc-wedding-confirmed')).toBe(true);
    expect(isNestieeWeddingWooStatus('Wedding-Processing')).toBe(true);
    expect(isNestieeWeddingWooStatus('燕窩回禮訂單 – 已確認')).toBe(true);
    expect(isNestieeWeddingWooStatus('processing')).toBe(false);
    expect(isNestieeWeddingWooStatus('completed')).toBe(false);
    expect(isNestieeWeddingWooStatus('')).toBe(false);
    expect(isNestieeWeddingWooStatus(null)).toBe(false);
  });
});

describe('nestieeStoredStatus', () => {
  it('keeps a mapped ecommerce status', () => {
    expect(nestieeStoredStatus('processing', 'processing', 'processing')).toBe('processing');
    expect(nestieeStoredStatus('completed', 'processing', 'completed')).toBe('completed');
  });

  it('still stores a wedding Woo status without inventing a new orders.status', () => {
    expect(nestieeStoredStatus('wedding-confirmed', 'processing', null)).toBe('processing');
    expect(nestieeStoredStatus('wc-wedding-confirmed', '', null)).toBe('processing');
    expect(nestieeStoredStatus('wedding-confirmed', 'shipped', null)).toBe('shipped');
  });

  it('still drops unrelated unmapped Woo statuses', () => {
    expect(nestieeStoredStatus('cancelled', 'processing', null)).toBeNull();
    expect(nestieeStoredStatus('custom-status', 'processing', null)).toBeNull();
  });
});
