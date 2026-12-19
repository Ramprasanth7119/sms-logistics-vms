import "server-only";
import { type Doc, defineCollection } from "../../core/mongo";

// Port of the master-data tables: vendors (packages/db/src/schema/identity.ts) and branches,
// customers, customer_sites, suppliers (packages/db/src/schema/fleet.ts), with the RLS policies of
// 0001_security.sql / 0005_fleet_security.sql / 0006_branches.sql and the triggers of 0009_sync_triggers.sql.

const NOT_DELETED = { deletedAt: { $type: "null" } };

/** actors + syncColumns defaults shared by every master-data table. */
const tracked = () => ({ createdBy: null, updatedBy: null, version: 1, deletedAt: null });

export interface VendorRow extends Doc {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  pan: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  address: Record<string, unknown>;
  notes: string | null;
  status: string;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface BranchRow extends Doc {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  address: Record<string, unknown>;
  gstin: string | null;
  phone: string | null;
  status: string;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface CustomerRow extends Doc {
  id: string;
  parentCustomerId?: string | null;
  tenantId: string;
  code: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  pan: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  billingAddress: Record<string, unknown>;
  paymentTermsDays: number;
  notes: string | null;
  status: string;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface CustomerSiteRow extends Doc {
  id: string;
  tenantId: string;
  customerId: string;
  name: string;
  address: Record<string, unknown>;
  latitude: number | null;
  longitude: number | null;
  contactName: string | null;
  contactPhone: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface SupplierRow extends Doc {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  types: string[];
  gstin: string | null;
  pan: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  address: Record<string, unknown>;
  notes: string | null;
  status: string;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

defineCollection("vendors", {
  // vendors_tenant: tenant_id = app_current_tenant() AND app_vendor_visible(id)
  policy: { kind: "vendorSelf" },
  timestamps: true,
  defaults: () => ({
    legalName: null,
    gstin: null,
    pan: null,
    contactName: null,
    contactPhone: null,
    contactEmail: null,
    address: {},
    notes: null,
    status: "active",
    ...tracked(),
  }),
  sync: { entity: "vendor", vendorMode: "self", wide: false },
  indexes: [{ key: { tenantId: 1, code: 1 }, name: "vendors_tenant_code_uq", unique: true, partialFilterExpression: NOT_DELETED }],
});

defineCollection("branches", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ address: {}, gstin: null, phone: null, status: "active", ...tracked() }),
  sync: { entity: "branch", vendorMode: "none", wide: true },
  indexes: [{ key: { tenantId: 1, code: 1 }, name: "branches_tenant_code_uq", unique: true, partialFilterExpression: NOT_DELETED }],
});

defineCollection("customers", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({
    legalName: null,
    gstin: null,
    pan: null,
    contactName: null,
    contactPhone: null,
    contactEmail: null,
    billingAddress: {},
    paymentTermsDays: 30,
    notes: null,
    status: "active",
    parentCustomerId: null,
    ...tracked(),
  }),
  sync: { entity: "customer", vendorMode: "none", wide: true },
  indexes: [{ key: { tenantId: 1, code: 1 }, name: "customers_tenant_code_uq", unique: true, partialFilterExpression: NOT_DELETED },
    // New name: databases that ran PR #9 hold customers_parent_idx with a $type filter, which equality and $in cannot use.
    { key: { tenantId: 1, parentCustomerId: 1 }, name: "customers_parent_eq_idx", partialFilterExpression: { parentCustomerId: { $gt: "" } } },
  ],
});

defineCollection("customer_sites", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ address: {}, latitude: null, longitude: null, contactName: null, contactPhone: null, ...tracked() }),
  // sync_dependent_trigger: a site change refreshes its customer (tenant-wide).
  sync: {
    entity: "customer_site",
    vendorMode: "none",
    wide: true,
    onlyDependents: true,
    dependents: (d) => [{ entity: "customer", id: String(d.customerId), vendorId: null, wide: true }],
  },
  indexes: [{ key: { tenantId: 1, customerId: 1 }, name: "customer_sites_customer_idx" }],
});

defineCollection("suppliers", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({
    gstin: null,
    pan: null,
    contactName: null,
    contactPhone: null,
    contactEmail: null,
    address: {},
    notes: null,
    status: "active",
    ...tracked(),
  }),
  sync: { entity: "supplier", vendorMode: "none", wide: true },
  indexes: [{ key: { tenantId: 1, code: 1 }, name: "suppliers_tenant_code_uq", unique: true, partialFilterExpression: NOT_DELETED }],
});
