// How the lines of a StatementDocument are tagged in the digital financial
// statement: per taxonomy version, the concept (and dimensions) of every key.
// PRH publishes a new SBR taxonomy every year and a fiscal year is tagged with
// the version for the year it starts in, so the mappings are data, one per
// version, and taxonomyFor picks one. DB-free.

export interface ConceptMapping {
  // prefix:localName; the prefix is one of the mapping's namespaces.
  concept: string;
  periodType: 'duration' | 'instant';
  // The concept's natural side; null for a non-monetary concept. A fact's
  // value is positive on this side, whichever way the statement prints it.
  balance: 'debit' | 'credit' | null;
  // Explicit dimension (prefix:name) -> member (prefix:name).
  dimensions?: Record<string, string>;
}

export interface TaxonomyMapping {
  // As PRH's receiving API names it, e.g. oytp_gaap_ind_2025-12-31.
  schemaVersion: string;
  // The entry point schema the document refers to.
  entryPoint: string;
  // The identifier scheme of a Finnish business ID in the contexts.
  entityScheme: string;
  // prefix -> namespace URI, for the concepts and the dimensions.
  namespaces: Record<string, string>;
  // The mapping applies to fiscal years starting on or after this day.
  appliesFrom: string;
  // DocumentRow keys (statement lines and the rows of computed notes).
  amounts: Record<string, ConceptMapping>;
  // Text notes, by note key.
  texts: Record<string, ConceptMapping>;
  // Number notes (the average personnel), by note key.
  numbers: Record<string, ConceptMapping>;
  // The general meeting's confirmation, where the taxonomy has concepts for it.
  confirmation: { confirmedOn?: ConceptMapping; profitDecision?: ConceptMapping };
}

// The mappings there are. Empty until the SBR taxonomy has been mapped (see
// docs/financial-statements/sbr-mapping.md): until then no digital statement
// is made, rather than one tagged with guesses.
const TAXONOMIES: readonly TaxonomyMapping[] = [];

// The mapping for a fiscal year starting on `periodStart` (YYYY-MM-DD): the
// newest one that applies to it, or null when there is none.
export function taxonomyFor(
  periodStart: string,
  taxonomies: readonly TaxonomyMapping[] = TAXONOMIES,
): TaxonomyMapping | null {
  return (
    [...taxonomies]
      .filter((taxonomy) => taxonomy.appliesFrom <= periodStart)
      .sort((a, b) => (a.appliesFrom < b.appliesFrom ? 1 : -1))[0] ?? null
  );
}
