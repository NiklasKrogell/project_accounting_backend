import type { Prisma } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/AppError';

// A company's customers: whom its sales invoices are to. A sent invoice keeps
// a copy of the customer's details as they were (SalesInvoice.buyer*), so
// changing a customer changes only its drafts and the invoices still to come.
// The payment term is only a prefill for new invoices.

export interface CustomerInput {
  name: string;
  // Normalized and checked by the controller (a Finnish one by its check
  // digit); null for none.
  businessId: string | null;
  vatNumber: string | null;
  email: string | null;
  phone: string | null;
  streetAddress: string | null;
  postalCode: string | null;
  city: string | null;
  country: string;
  eInvoiceAddress: string | null;
  eInvoiceOperator: string | null;
  paymentTermDays: number | null;
}

export interface ListCustomersFilter {
  // Part of the name, business ID, VAT number, email, phone or city, in any
  // case.
  search?: string | undefined;
  // Without take, the whole list (for a customer picker).
  take?: number | undefined;
  skip?: number | undefined;
}

const SEARCHED_FIELDS = ['name', 'businessId', 'vatNumber', 'email', 'phone', 'city'] as const;

function customerNotFound(): AppError {
  return AppError.notFound('Customer not found');
}

export const customerService = {
  async list(companyId: string, filter: ListCustomersFilter) {
    const where: Prisma.CustomerWhereInput = { companyId };
    if (filter.search) {
      const search = filter.search;
      where.OR = SEARCHED_FIELDS.map((field) => ({
        [field]: { contains: search, mode: 'insensitive' },
      }));
    }
    const [customers, total] = await prisma.$transaction([
      prisma.customer.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        ...(filter.take !== undefined && { take: filter.take }),
        ...(filter.skip !== undefined && { skip: filter.skip }),
      }),
      prisma.customer.count({ where }),
    ]);
    return { customers, total };
  },

  // With the number of the customer's invoices: a customer with any can't be
  // deleted.
  async getById(companyId: string, id: string) {
    const customer = await prisma.customer.findFirst({
      where: { id, companyId },
      include: { _count: { select: { invoices: true } } },
    });
    if (!customer) throw customerNotFound();
    return customer;
  },

  async create(companyId: string, input: CustomerInput) {
    if (input.businessId) await assertBusinessIdAvailable(companyId, input.businessId);
    return prisma.customer.create({ data: { companyId, ...input } });
  },

  // Full replace: a field left out of the body is cleared.
  async update(companyId: string, id: string, input: CustomerInput) {
    const customer = await prisma.customer.findFirst({ where: { id, companyId } });
    if (!customer) throw customerNotFound();
    if (input.businessId && input.businessId !== customer.businessId) {
      await assertBusinessIdAvailable(companyId, input.businessId);
    }
    return prisma.customer.update({ where: { id: customer.id }, data: input });
  },

  // A customer with invoices stays: they point at it (Restrict).
  async remove(companyId: string, id: string): Promise<void> {
    const customer = await prisma.customer.findFirst({
      where: { id, companyId },
      include: { _count: { select: { invoices: true } } },
    });
    if (!customer) throw customerNotFound();
    if (customer._count.invoices > 0) {
      throw AppError.conflict('Customer has sales invoices and cannot be deleted');
    }
    await prisma.customer.delete({ where: { id: customer.id } });
  },
};

// The unique index decides in the end (a race gets the P2002 409); this gives
// the usual case a message of its own.
async function assertBusinessIdAvailable(companyId: string, businessId: string): Promise<void> {
  const existing = await prisma.customer.findFirst({ where: { companyId, businessId } });
  if (existing) throw AppError.conflict('A customer with that business ID already exists');
}
