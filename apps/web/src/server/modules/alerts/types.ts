import "server-only";
import type { Doc } from "../../core/mongo";

// Document shapes of the alerts collections (the Drizzle rows of packages/db/src/schema/alerts.ts).

export interface RuleDoc extends Doc {
  id: string;
  tenantId: string;
  parentId: string | null;
  /** Built-in alert type, or 'custom'. */
  type: string;
  name: string | null;
  vendorId: string | null;
  vehicleId: string | null;
  /** Null on an override: inherit. */
  enabled: boolean | null;
  severity: string | null;
  params: Record<string, unknown> | null;
  conditions: unknown[] | null;
  forSeconds: number | null;
  channels: string[] | null;
  recipients: { roles: string[]; userIds: string[] } | null;
  cooldownMinutes: number | null;
  escalation: { afterMinutes: number; roles: string[] } | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export interface AlertDoc extends Doc {
  id: string;
  tenantId: string;
  vendorId: string | null;
  vehicleId: string | null;
  driverId: string | null;
  tripId: string | null;
  ruleId: string | null;
  type: string;
  severity: string;
  title: string;
  message: string;
  fingerprint: string;
  status: string;
  occurrences: number;
  firstDetectedAt: Date;
  lastDetectedAt: Date;
  lastNotifiedAt: Date | null;
  escalatedAt: Date | null;
  acknowledgedBy: string | null;
  acknowledgedAt: Date | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  resolution: string | null;
  latitude: number | null;
  longitude: number | null;
  data: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export interface ChannelDoc extends Doc {
  id: string;
  tenantId: string;
  channel: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secret: string | null;
  lastTestAt: Date | null;
  lastError: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export interface TargetDoc extends Doc {
  id: string;
  tenantId: string;
  channel: string;
  name: string;
  address: string;
  vendorId: string | null;
  vehicleId: string | null;
  minSeverity: string;
  enabled: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export interface DeliveryDoc extends Doc {
  id: string;
  tenantId: string;
  alertId: string | null;
  /** A page in the app the message opens (in-app only). Absent on older rows. */
  link?: string | null;
  /** alert | repeat | escalation | test | advance | payment_question */
  kind: string;
  channel: string;
  userId: string | null;
  targetId: string | null;
  address: string | null;
  title: string;
  body: string;
  severity: string;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  provider: string | null;
  providerMessageId: string | null;
  error: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
