// Finnish names of the financial statement lines (PMA 1753/2015, Annexes I and
// V) and of the other things the statement prints. The statement is made on
// the server (PDF, iXBRL), so the server needs the names; they match the UI's
// fi.json (accountMainClass, incomeStatementSubItem, balanceSheetItem), which
// the UI uses for its live reports. The UI shows a statement with these
// labels, so the two need not be kept in step by hand.

import type {
  AccountMainClass,
  BalanceSheetItem,
  CompanyLegalForm,
  SignatoryRole,
  VoucherType,
} from '../../generated/prisma/client';
import type { BalanceSheetHeading, BalanceSheetSideKey } from '../balanceSheetScheme';
import type { IncomeStatementSubtotal, SchemeSubItem } from '../incomeStatementScheme';

export const MAIN_CLASS_LABEL: Record<AccountMainClass, string> = {
  REVENUE: 'Liikevaihto',
  CHANGE_IN_FINISHED_GOODS_INVENTORIES: 'Valmiiden ja keskeneräisten tuotteiden varastojen muutos',
  PRODUCTION_FOR_OWN_USE: 'Valmistus omaan käyttöön',
  OTHER_OPERATING_INCOME: 'Liiketoiminnan muut tuotot',
  MATERIALS_AND_SERVICES: 'Materiaalit ja palvelut',
  PERSONNEL_EXPENSES: 'Henkilöstökulut',
  DEPRECIATION: 'Poistot ja arvonalentumiset',
  OTHER_OPERATING_EXPENSES: 'Liiketoiminnan muut kulut',
  FINANCIAL_INCOME_AND_EXPENSES: 'Rahoitustuotot ja -kulut',
  APPROPRIATIONS: 'Tilinpäätössiirrot',
  INCOME_TAXES: 'Tuloverot',
  OTHER_DIRECT_TAXES: 'Muut välittömät verot',
  FIXED_ASSETS: 'Pysyvät vastaavat',
  CURRENT_ASSETS: 'Vaihtuvat vastaavat',
  EQUITY: 'Oma pääoma',
  ACCUMULATED_APPROPRIATIONS: 'Tilinpäätössiirtojen kertymä',
  PROVISIONS: 'Pakolliset varaukset',
  LIABILITIES: 'Vieras pääoma',
};

export const INCOME_SUB_ITEM_LABEL: Record<SchemeSubItem['key'], string> = {
  MATERIALS_SUPPLIES_AND_GOODS: 'Aineet, tarvikkeet ja tavarat',
  PURCHASES: 'Ostot tilikauden aikana',
  CHANGE_IN_INVENTORIES: 'Varastojen muutos',
  EXTERNAL_SERVICES: 'Ulkopuoliset palvelut',
  WAGES_AND_SALARIES: 'Palkat ja palkkiot',
  SOCIAL_SECURITY_EXPENSES: 'Henkilösivukulut',
  PENSION_EXPENSES: 'Eläkekulut',
  OTHER_SOCIAL_SECURITY_EXPENSES: 'Muut henkilösivukulut',
  PLANNED_DEPRECIATION: 'Suunnitelman mukaiset poistot',
  IMPAIRMENT_OF_FIXED_ASSETS: 'Arvonalentumiset pysyvien vastaavien hyödykkeistä',
  EXCEPTIONAL_IMPAIRMENT_OF_CURRENT_ASSETS: 'Vaihtuvien vastaavien poikkeukselliset arvonalentumiset',
  INCOME_FROM_GROUP_UNDERTAKINGS: 'Tuotot osuuksista saman konsernin yrityksissä',
  INCOME_FROM_PARTICIPATING_INTERESTS: 'Tuotot osuuksista omistusyhteysyrityksissä',
  INCOME_FROM_OTHER_FIXED_ASSET_INVESTMENTS: 'Tuotot muista pysyvien vastaavien sijoituksista',
  INCOME_FROM_OTHER_FIXED_ASSET_INVESTMENTS_GROUP_UNDERTAKINGS: 'Saman konsernin yrityksiltä',
  OTHER_INTEREST_AND_FINANCIAL_INCOME: 'Muut korko- ja rahoitustuotot',
  OTHER_INTEREST_AND_FINANCIAL_INCOME_GROUP_UNDERTAKINGS: 'Saman konsernin yrityksiltä',
  IMPAIRMENT_OF_FIXED_ASSET_INVESTMENTS: 'Arvonalentumiset pysyvien vastaavien sijoituksista',
  IMPAIRMENT_OF_CURRENT_ASSET_SECURITIES:
    'Arvonalentumiset vaihtuvien vastaavien rahoitusarvopapereista',
  INTEREST_AND_OTHER_FINANCIAL_EXPENSES: 'Korkokulut ja muut rahoituskulut',
  INTEREST_AND_OTHER_FINANCIAL_EXPENSES_GROUP_UNDERTAKINGS: 'Saman konsernin yrityksille',
  CHANGE_IN_DEPRECIATION_DIFFERENCE: 'Poistoeron muutos',
  CHANGE_IN_TAX_BASED_PROVISIONS: 'Verotusperusteisten varausten muutos',
  GROUP_CONTRIBUTION: 'Konserniavustus',
};

export const SUBTOTAL_LABEL: Record<IncomeStatementSubtotal, string> = {
  OPERATING_PROFIT: 'Liikevoitto (-tappio)',
  PROFIT_BEFORE_APPROPRIATIONS_AND_TAXES: 'Voitto (tappio) ennen tilinpäätössiirtoja ja veroja',
  PROFIT_FOR_THE_FINANCIAL_YEAR: 'Tilikauden voitto (tappio)',
};

export const GROSS_RESULT_LABEL = 'Bruttotulos';

// The long- and short-term receivables and liabilities have the same names;
// their keys differ only by this prefix.
const TERM_PREFIX = /^(LONG|SHORT)_TERM_/;

const BALANCE_SHEET_NAMES: Record<string, string> = {
  INTANGIBLE_ASSETS: 'Aineettomat hyödykkeet',
  DEVELOPMENT_EXPENDITURE: 'Kehittämismenot',
  INTANGIBLE_RIGHTS: 'Aineettomat oikeudet',
  GOODWILL: 'Liikearvo',
  OTHER_INTANGIBLE_ASSETS: 'Muut aineettomat hyödykkeet',
  INTANGIBLE_ADVANCE_PAYMENTS: 'Ennakkomaksut',
  TANGIBLE_ASSETS: 'Aineelliset hyödykkeet',
  LAND_AND_WATERS: 'Maa- ja vesialueet',
  BUILDINGS_AND_STRUCTURES: 'Rakennukset ja rakennelmat',
  MACHINERY_AND_EQUIPMENT: 'Koneet ja kalusto',
  OTHER_TANGIBLE_ASSETS: 'Muut aineelliset hyödykkeet',
  TANGIBLE_ADVANCE_PAYMENTS_AND_CONSTRUCTION_IN_PROGRESS: 'Ennakkomaksut ja keskeneräiset hankinnat',
  INVESTMENTS: 'Sijoitukset',
  INVESTMENT_HOLDINGS_IN_GROUP_UNDERTAKINGS: 'Osuudet saman konsernin yrityksissä',
  INVESTMENT_RECEIVABLES_FROM_GROUP_UNDERTAKINGS: 'Saamiset saman konsernin yrityksiltä',
  INVESTMENT_PARTICIPATING_INTERESTS: 'Osuudet omistusyhteysyrityksissä',
  INVESTMENT_RECEIVABLES_FROM_PARTICIPATING_INTERESTS: 'Saamiset omistusyhteysyrityksiltä',
  INVESTMENT_OTHER_SHARES_AND_HOLDINGS: 'Muut osakkeet ja osuudet',
  INVESTMENT_OTHER_RECEIVABLES: 'Muut saamiset',
  INVENTORIES: 'Vaihto-omaisuus',
  RAW_MATERIALS_AND_CONSUMABLES: 'Aineet ja tarvikkeet',
  WORK_IN_PROGRESS: 'Keskeneräiset tuotteet',
  FINISHED_GOODS: 'Valmiit tuotteet/tavarat',
  OTHER_INVENTORIES: 'Muu vaihto-omaisuus',
  INVENTORY_ADVANCE_PAYMENTS: 'Ennakkomaksut',
  RECEIVABLES: 'Saamiset',
  LONG_TERM_RECEIVABLES: 'Pitkäaikaiset saamiset',
  SHORT_TERM_RECEIVABLES: 'Lyhytaikaiset saamiset',
  TRADE_RECEIVABLES: 'Myyntisaamiset',
  RECEIVABLES_FROM_GROUP_UNDERTAKINGS: 'Saamiset saman konsernin yrityksiltä',
  RECEIVABLES_FROM_PARTICIPATING_INTERESTS: 'Saamiset omistusyhteysyrityksiltä',
  LOAN_RECEIVABLES: 'Lainasaamiset',
  OTHER_RECEIVABLES: 'Muut saamiset',
  UNPAID_SHARES: 'Maksamattomat osakkeet/osuudet',
  PREPAYMENTS_AND_ACCRUED_INCOME: 'Siirtosaamiset',
  FINANCIAL_SECURITIES: 'Rahoitusarvopaperit',
  SECURITIES_HOLDINGS_IN_GROUP_UNDERTAKINGS: 'Osuudet saman konsernin yrityksissä',
  SECURITIES_OTHER_SHARES_AND_HOLDINGS: 'Muut osakkeet ja osuudet',
  OTHER_SECURITIES: 'Muut arvopaperit',
  CASH_AND_BANK: 'Rahat ja pankkisaamiset',
  SHARE_CAPITAL: 'Osake-, osuus- tai muu vastaava pääoma',
  SHARE_PREMIUM_RESERVE: 'Ylikurssirahasto',
  REVALUATION_RESERVE: 'Arvonkorotusrahasto',
  RESERVES: 'Muut rahastot',
  INVESTED_UNRESTRICTED_EQUITY_RESERVE: 'Sijoitetun vapaan oman pääoman rahasto',
  RESERVE_FUND: 'Vararahasto',
  RESERVES_UNDER_ARTICLES: 'Yhtiöjärjestyksen tai sääntöjen mukaiset rahastot',
  FAIR_VALUE_RESERVE: 'Käyvän arvon rahasto',
  OTHER_RESERVES: 'Muut rahastot',
  RETAINED_EARNINGS: 'Edellisten tilikausien voitto (tappio)',
  PROFIT_FOR_THE_FINANCIAL_YEAR: 'Tilikauden voitto (tappio)',
  DEPRECIATION_DIFFERENCE: 'Poistoero',
  TAX_BASED_PROVISIONS: 'Verotusperusteiset varaukset',
  PENSION_PROVISIONS: 'Eläkevaraukset',
  TAX_PROVISIONS: 'Verovaraukset',
  OTHER_PROVISIONS: 'Muut pakolliset varaukset',
  LONG_TERM_LIABILITIES: 'Pitkäaikainen vieras pääoma',
  SHORT_TERM_LIABILITIES: 'Lyhytaikainen vieras pääoma',
  BONDS: 'Joukkovelkakirjalainat',
  CONVERTIBLE_BONDS: 'Vaihtovelkakirjalainat',
  LOANS_FROM_FINANCIAL_INSTITUTIONS: 'Lainat rahoituslaitoksilta',
  PENSION_LOANS: 'Takaisinlainat työeläkevakuutuslaitoksilta',
  ADVANCES_RECEIVED: 'Saadut ennakot',
  TRADE_PAYABLES: 'Ostovelat',
  BILLS_OF_EXCHANGE_PAYABLE: 'Rahoitusvekselit',
  LIABILITIES_TO_GROUP_UNDERTAKINGS: 'Velat saman konsernin yrityksille',
  LIABILITIES_TO_PARTICIPATING_INTERESTS: 'Velat omistusyhteysyrityksille',
  OTHER_LIABILITIES: 'Muut velat',
  ACCRUALS_AND_DEFERRED_INCOME: 'Siirtovelat',
};

// The name of a balance sheet item or heading. Throws on an unknown key so a
// new enum value can't print as nothing (tests/unit/statementLabels.test.ts
// covers every key of the scheme).
export function balanceSheetLabel(key: BalanceSheetItem | BalanceSheetHeading): string {
  const label = BALANCE_SHEET_NAMES[key] ?? BALANCE_SHEET_NAMES[key.replace(TERM_PREFIX, '')];
  if (label === undefined) throw new Error(`No label for balance sheet key ${key}`);
  return label;
}

export const SIDE_LABEL: Record<BalanceSheetSideKey, string> = {
  ASSETS: 'Vastaavaa',
  EQUITY_AND_LIABILITIES: 'Vastattavaa',
};

export const SIDE_TOTAL_LABEL: Record<BalanceSheetSideKey, string> = {
  ASSETS: 'Vastaavaa yhteensä',
  EQUITY_AND_LIABILITIES: 'Vastattavaa yhteensä',
};

export const LEGAL_FORM_LABEL: Record<CompanyLegalForm, string> = {
  OY: 'Osakeyhtiö',
  OSK: 'Osuuskunta',
  TMI: 'Toiminimi',
  KY: 'Kommandiittiyhtiö',
  AY: 'Avoin yhtiö',
  OTHER: 'Muu',
};

export const SIGNATORY_ROLE_LABEL: Record<SignatoryRole, string> = {
  BOARD_CHAIR: 'Hallituksen puheenjohtaja',
  BOARD_MEMBER: 'Hallituksen jäsen',
  DEPUTY_MEMBER: 'Hallituksen varajäsen',
  CEO: 'Toimitusjohtaja',
};

// Tositelajit, as listed in the statement's list of books and voucher types.
export const VOUCHER_TYPE_LABEL: Record<VoucherType, string> = {
  SALES: 'Myyntitositteet',
  PURCHASE: 'Ostotositteet',
  PAYMENT: 'Maksutositteet',
  EXPENSE: 'Kulutositteet',
  WAGE: 'Palkkatositteet',
  MEMOVOUCHER: 'Muistiotositteet',
};
