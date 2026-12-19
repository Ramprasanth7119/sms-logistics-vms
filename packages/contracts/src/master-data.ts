import { z } from "zod";
import { cursorPageQuery, email, isoDateTime, phoneE164, uuid } from "./common";

// ── Shared field types ──────────────────────────────────────────────────────

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

/** Indian GSTIN: 2-digit state + PAN + entity + 'Z' + check character. */
export const gstin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Enter a valid 15-character GSTIN");
export const pan = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{5}\d{4}[A-Z]$/, "Enter a valid 10-character PAN");
export const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,23}$/, "Use up to 24 letters, digits, '-' or '_'");
/** Calendar date YYYY-MM-DD (no time zone). */
export const isoDate = z.iso.date();
/** Decimal amount sent as a string to avoid floating-point loss. */
export const decimalString = (scale: number) =>
  z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{1,12}(\\.\\d{1,${scale}})?$`), `Enter a number with up to ${scale} decimals`);

export const address = z.object({
  line1: optionalText(200),
  line2: optionalText(200),
  city: optionalText(100),
  state: optionalText(100),
  postalCode: optionalText(20),
  country: z.string().trim().length(2).toUpperCase().default("IN"),
});
export type Address = z.infer<typeof address>;

const contact = {
  contactName: optionalText(120),
  contactPhone: phoneE164.nullable().optional(),
  contactEmail: email.nullable().optional(),
};

export const ENTITY_STATUSES = ["active", "inactive"] as const;
export const listQuery = cursorPageQuery.extend({
  search: z.string().trim().max(100).optional(),
  status: z.string().trim().max(30).optional(),
});

const versioned = { version: z.number().int().min(1) };

// ── Vendors ─────────────────────────────────────────────────────────────────

export const vendorInput = z.object({
  code,
  name: text(160),
  legalName: optionalText(200),
  gstin: gstin.nullable().optional(),
  pan: pan.nullable().optional(),
  address: address.default({ country: "IN" }),
  notes: optionalText(2000),
  ...contact,
});
export type VendorInput = z.input<typeof vendorInput>;
export const vendorUpdate = vendorInput.partial().extend({ status: z.enum(ENTITY_STATUSES).optional(), ...versioned });
export type VendorUpdate = z.input<typeof vendorUpdate>;

export const vendorDetail = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  legalName: z.string().nullable(),
  gstin: z.string().nullable(),
  pan: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  contactEmail: z.string().nullable(),
  address,
  notes: z.string().nullable(),
  status: z.enum(ENTITY_STATUSES),
  counts: z.object({ vehicles: z.number().int(), drivers: z.number().int(), users: z.number().int() }),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  version: z.number().int(),
});
export type VendorDetail = z.infer<typeof vendorDetail>;

// ── Customers ───────────────────────────────────────────────────────────────

export const customerSiteInput = z.object({
  id: uuid.optional(),
  name: text(120),
  address: address.default({ country: "IN" }),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  contactName: optionalText(120),
  contactPhone: phoneE164.nullable().optional(),
});
export type CustomerSiteInput = z.input<typeof customerSiteInput>;

export const customerInput = z.object({
  code,
  name: text(160),
  legalName: optionalText(200),
  gstin: gstin.nullable().optional(),
  pan: pan.nullable().optional(),
  billingAddress: address.default({ country: "IN" }),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  notes: optionalText(2000),
  sites: z.array(customerSiteInput).max(200).default([]),
  /** A sub-customer (such as Apollo DC under Apollo): the parent's client login also sees its trips. */
  parentCustomerId: uuid.nullable().optional(),
  ...contact,
});
export type CustomerInput = z.input<typeof customerInput>;
export const customerUpdate = customerInput.partial().extend({ status: z.enum(ENTITY_STATUSES).optional(), ...versioned });
export type CustomerUpdate = z.input<typeof customerUpdate>;

export const customerDetail = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  legalName: z.string().nullable(),
  gstin: z.string().nullable(),
  pan: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  contactEmail: z.string().nullable(),
  billingAddress: address,
  paymentTermsDays: z.number().int(),
  notes: z.string().nullable(),
  status: z.enum(ENTITY_STATUSES),
  parentCustomerId: uuid.nullable().optional(),
  sites: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      address,
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
      contactName: z.string().nullable(),
      contactPhone: z.string().nullable(),
    }),
  ),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  version: z.number().int(),
});
export type CustomerDetail = z.infer<typeof customerDetail>;

// ── Suppliers ───────────────────────────────────────────────────────────────

export const SUPPLIER_TYPES = ["fuel_station", "workshop", "tyre", "parts", "insurer", "toll", "other"] as const;
export type SupplierType = (typeof SUPPLIER_TYPES)[number];

export const supplierInput = z.object({
  code,
  name: text(160),
  types: z.array(z.enum(SUPPLIER_TYPES)).min(1, "Choose at least one type").max(SUPPLIER_TYPES.length),
  gstin: gstin.nullable().optional(),
  pan: pan.nullable().optional(),
  address: address.default({ country: "IN" }),
  notes: optionalText(2000),
  ...contact,
});
export type SupplierInput = z.input<typeof supplierInput>;
export const supplierUpdate = supplierInput.partial().extend({ status: z.enum(ENTITY_STATUSES).optional(), ...versioned });
export type SupplierUpdate = z.input<typeof supplierUpdate>;

export const supplierDetail = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  types: z.array(z.enum(SUPPLIER_TYPES)),
  gstin: z.string().nullable(),
  pan: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  contactEmail: z.string().nullable(),
  address,
  notes: z.string().nullable(),
  status: z.enum(ENTITY_STATUSES),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  version: z.number().int(),
});
export type SupplierDetail = z.infer<typeof supplierDetail>;

// ── Branches ────────────────────────────────────────────────────────────────

export const branchInput = z.object({
  code,
  name: text(120),
  address: address.default({ country: "IN" }),
  gstin: gstin.nullable().optional(),
  phone: phoneE164.nullable().optional(),
});
export type BranchInput = z.input<typeof branchInput>;
export const branchUpdate = branchInput.partial().extend({ status: z.enum(ENTITY_STATUSES).optional(), ...versioned });
export type BranchUpdate = z.input<typeof branchUpdate>;

export const branchItem = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  address,
  gstin: z.string().nullable(),
  phone: z.string().nullable(),
  status: z.enum(ENTITY_STATUSES),
  counts: z.object({ vehicles: z.number().int(), drivers: z.number().int() }),
  version: z.number().int(),
});
export type BranchItem = z.infer<typeof branchItem>;
