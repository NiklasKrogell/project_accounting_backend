import { describe, expect, it } from 'vitest';
import { suggestSizeClass } from '../../src/lib/statements/sizeClass';

const euros = (amount: number) => amount * 100;

describe('suggestSizeClass', () => {
  it('suggests a micro company when at most one micro limit is exceeded', () => {
    expect(suggestSizeClass({ balanceSheetTotalCents: euros(100_000), revenueCents: euros(200_000), averagePersonnel: 2 })).toBe('MICRO');
    expect(suggestSizeClass({ balanceSheetTotalCents: euros(500_000), revenueCents: euros(200_000), averagePersonnel: 2 })).toBe('MICRO');
  });

  it('suggests a small company when two micro limits are exceeded', () => {
    expect(suggestSizeClass({ balanceSheetTotalCents: euros(500_000), revenueCents: euros(1_000_000), averagePersonnel: 2 })).toBe('SMALL');
    expect(suggestSizeClass({ balanceSheetTotalCents: euros(500_000), revenueCents: euros(200_000), averagePersonnel: 11 })).toBe('SMALL');
  });

  it('says when even the small limits are exceeded', () => {
    expect(suggestSizeClass({ balanceSheetTotalCents: euros(8_000_000), revenueCents: euros(16_000_000), averagePersonnel: null })).toBe('LARGER');
  });

  it('judges by the amounts alone when the personnel is not known', () => {
    expect(suggestSizeClass({ balanceSheetTotalCents: euros(500_000), revenueCents: euros(200_000), averagePersonnel: null })).toBe('MICRO');
  });
});
