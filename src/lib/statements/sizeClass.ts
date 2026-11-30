// Which size class (KPL 1:4a-4b §) a company's figures suggest. Only a
// suggestion: the user chooses the size class, and the statement warns when
// the choice is smaller than the figures suggest. The law looks at the closing
// fiscal year and the one before it; this looks at the closing year only.
// DB-free.
//
// The limits are those of the 2024 amendment that raised them with the EU
// accounting directive's inflation adjustment; to be checked against the
// current text of the Accounting Act.

import type { CompanySizeClass } from '../../generated/prisma/client';

interface Limits {
  balanceSheetTotalCents: number;
  revenueCents: number;
  averagePersonnel: number;
}

export const MICRO_LIMITS: Limits = {
  balanceSheetTotalCents: 450_000_00,
  revenueCents: 900_000_00,
  averagePersonnel: 10,
};

export const SMALL_LIMITS: Limits = {
  balanceSheetTotalCents: 7_500_000_00,
  revenueCents: 15_000_000_00,
  averagePersonnel: 50,
};

export interface SizeFigures {
  balanceSheetTotalCents: number;
  revenueCents: number;
  // null when not entered: then only the amounts count.
  averagePersonnel: number | null;
}

// A company belongs to a class unless it exceeds more than one of its limits.
function withinLimits(figures: SizeFigures, limits: Limits): boolean {
  const exceeded = [
    figures.balanceSheetTotalCents > limits.balanceSheetTotalCents,
    figures.revenueCents > limits.revenueCents,
    figures.averagePersonnel !== null && figures.averagePersonnel > limits.averagePersonnel,
  ].filter(Boolean).length;
  return exceeded <= 1;
}

export function suggestSizeClass(figures: SizeFigures): CompanySizeClass | 'LARGER' {
  if (withinLimits(figures, MICRO_LIMITS)) return 'MICRO';
  if (withinLimits(figures, SMALL_LIMITS)) return 'SMALL';
  return 'LARGER';
}
