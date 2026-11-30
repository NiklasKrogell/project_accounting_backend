import { describe, expect, it } from 'vitest';
import { taxonomyFor, type TaxonomyMapping } from '../../src/lib/statements/ixbrl/taxonomy';

const version = (schemaVersion: string, appliesFrom: string): TaxonomyMapping => ({
  schemaVersion,
  appliesFrom,
  entryPoint: `http://example.com/${schemaVersion}.xsd`,
  entityScheme: 'http://example.com/business-id',
  namespaces: {},
  amounts: {},
  texts: {},
  numbers: {},
  confirmation: {},
});

const VERSIONS = [version('v2026', '2026-01-01'), version('v2027', '2027-01-01')];

describe('taxonomyFor', () => {
  it('picks the newest version that applies to the fiscal year', () => {
    expect(taxonomyFor('2026-01-01', VERSIONS)?.schemaVersion).toBe('v2026');
    expect(taxonomyFor('2026-07-01', VERSIONS)?.schemaVersion).toBe('v2026');
    expect(taxonomyFor('2027-01-01', VERSIONS)?.schemaVersion).toBe('v2027');
    expect(taxonomyFor('2028-01-01', [...VERSIONS].reverse())?.schemaVersion).toBe('v2027');
  });

  it('has none for a year before every version', () => {
    expect(taxonomyFor('2025-01-01', VERSIONS)).toBeNull();
  });

  it('has none until the SBR taxonomy is mapped', () => {
    expect(taxonomyFor('2026-01-01')).toBeNull();
  });
});
