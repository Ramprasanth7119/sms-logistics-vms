import "server-only";
import type { EffectiveRule, RuleInput, RuleItem } from "@vms/contracts";
import { BUILT_IN_RULES, type BuiltInAlertType, uuidv7 } from "@vms/domain";
import type { Document } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { col, isUniqueViolation, sys, tx } from "../../core/mongo";
import { assertVersion, found } from "../../core/query";
import { alertEngine, resolveRuleSet } from "./alert-engine";
import type { RuleDoc } from "./types";

// Port of apps/api/src/modules/alerts/rules.service.ts.

type RuleRow = RuleDoc;
type RuleFields = Omit<RuleInput, "parentId" | "type" | "vendorId" | "vehicleId">;

const isBuiltIn = (type: string): type is BuiltInAlertType => type in BUILT_IN_RULES;

/**
 * Organization-wide rows (vendorId null) are readable by vendor-scope users but only tenant-scope
 * users may change them (old RLS: the UPDATE/DELETE policy hid them from vendor users).
 */
const hiddenFromWrites = (actor: AuthContext, r: { vendorId: string | null }) => actor.scope !== "tenant" && r.vendorId === null;

/** Alert rules: the organization's built-in rules, custom rules, and vendor / vehicle overrides. */
export class RulesService {
  list(actor: AuthContext): Promise<RuleItem[]> {
    return tx(async () => {
      if (actor.scope === "tenant") await alertEngine.ensureRules(actor.tenantId!);
      const rows = await col<RuleDoc>("alert_rules").find({}, { sort: { createdAt: 1 } }).toArray();
      return this.items(sortRules(rows));
    });
  }

  /** How each rule applies to one vehicle, with the vendor and vehicle overrides that shape it. */
  effective(actor: AuthContext, vehicleId: string): Promise<EffectiveRule[]> {
    return tx(async () => {
      const v = found(await col("vehicles").findOne({ _id: vehicleId }, { projection: { _id: 1, vendorId: 1 } }), "Vehicle");
      const vendorId = (v.vendorId as string | null) ?? null;
      if (actor.scope === "tenant") await alertEngine.ensureRules(actor.tenantId!);
      const rows = await col<RuleDoc>("alert_rules")
        .find({ $and: [{ $or: [{ vendorId: null }, { vendorId }] }, { $or: [{ vehicleId: null }, { vehicleId: v._id }] }] })
        .toArray();
      const set = resolveRuleSet(rows, vendorId, v._id);
      const bases = sortRules(rows.filter((r) => !r.parentId));
      const all = await this.items(rows);
      const item = (r: RuleRow | undefined) => (r ? (all.find((i) => i.id === r._id) ?? null) : null);
      return bases.map((b) => {
        const eff = isBuiltIn(b.type) ? set.builtIn[b.type] : set.custom.find((c) => c.ruleId === b._id)!;
        return {
          rule: item(b)!,
          vendorOverride: item(rows.find((r) => r.parentId === b._id && r.vendorId === vendorId && !r.vehicleId)),
          vehicleOverride: item(rows.find((r) => r.parentId === b._id && r.vehicleId === v._id)),
          effective: { enabled: eff.enabled, severity: eff.severity, params: eff.params, channels: eff.channels, recipients: eff.recipients, cooldownMinutes: eff.cooldownMinutes, escalation: eff.escalation },
        } as EffectiveRule;
      });
    });
  }

  async create(actor: AuthContext, input: RuleInput): Promise<RuleItem> {
    const id = uuidv7();
    await tx(async () => {
      let vendorId = input.vendorId ?? null;
      if (input.vehicleId) {
        const v = found(await col("vehicles").findOne({ _id: input.vehicleId }, { projection: { vendorId: 1 } }), "Vehicle");
        if (vendorId && vendorId !== v.vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle belongs to another vendor" }]);
        vendorId = v.vendorId as string;
      }
      if (actor.scope !== "tenant" && (!vendorId || !actor.vendorIds.includes(vendorId))) throw Errors.forbidden("You can change alert rules only for your own vendors.");
      let type: string = "custom";
      if (input.parentId) {
        const parent = found(await col<RuleDoc>("alert_rules").findOne({ _id: input.parentId }), "Rule");
        if (parent.parentId) throw Errors.validation([{ path: "parentId", message: "Override the base rule, not another override" }]);
        type = parent.type;
        if (input.conditions) throw Errors.validation([{ path: "conditions", message: "Overrides cannot change conditions" }]);
        // alert_rules_override_uq: checked first, because a duplicate key aborts the MongoDB transaction.
        const clash = await sys<RuleDoc>("alert_rules").findOne({ tenantId: actor.tenantId!, parentId: input.parentId, vendorId, vehicleId: input.vehicleId ?? null });
        if (clash) throw Errors.conflict("An override already exists for this rule and scope. Edit it instead.");
      }
      try {
        await col<RuleDoc>("alert_rules").insertOne({
          id,
          tenantId: actor.tenantId!,
          parentId: input.parentId ?? null,
          type,
          name: input.parentId ? null : (input.name ?? "Custom rule"),
          vendorId,
          vehicleId: input.vehicleId ?? null,
          ...this.fields(input),
          ...(input.parentId ? {} : { enabled: input.enabled ?? true, severity: input.severity ?? "warning", channels: input.channels ?? ["in_app"], cooldownMinutes: input.cooldownMinutes ?? 30, forSeconds: input.forSeconds ?? 0 }),
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("An override already exists for this rule and scope. Edit it instead.");
        throw err;
      }
      await auditService.record({ action: input.parentId ? "alert_rule.override_created" : "alert_rule.created", entityType: "alert_rule", entityId: id, after: { type, vendorId, vehicleId: input.vehicleId ?? null, name: input.name ?? null } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: RuleFields & { version: number }): Promise<RuleItem> {
    await tx(async () => {
      const r = await col<RuleDoc>("alert_rules").findOne({ _id: id });
      // SELECT … FOR UPDATE under RLS did not return organization rows to vendor users.
      if (!r || hiddenFromWrites(actor, r)) throw Errors.notFound("Rule");
      assertVersion(r, input.version);
      if (input.conditions && r.type !== "custom") throw Errors.validation([{ path: "conditions", message: "Only custom rules have conditions" }]);
      if (!r.parentId && input.enabled === null) throw Errors.validation([{ path: "enabled", message: "A base rule is either on or off" }]);
      const patch: Record<string, unknown> = { ...this.fields(input), ...(input.name !== undefined && !r.parentId ? { name: input.name ?? r.name } : {}) };
      // Base rules always carry a full value; nulls only mean "inherit" on overrides.
      if (!r.parentId) for (const k of Object.keys(patch)) if (patch[k] === null && k !== "escalation") delete patch[k];
      await col<RuleDoc>("alert_rules").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: { version: 1 } });
      await auditService.record({ action: "alert_rule.updated", entityType: "alert_rule", entityId: id, after: { fields: Object.keys(patch) } });
    });
    return this.get(id);
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await tx(async () => {
      const r = found(await col<RuleDoc>("alert_rules").findOne({ _id: id }), "Rule");
      if (!r.parentId && r.type !== "custom") throw Errors.conflict("Built-in rules cannot be deleted. Switch them off instead.");
      // Under RLS the DELETE silently matched no organization row for a vendor user (the audit entry was still written).
      if (!hiddenFromWrites(actor, r)) {
        await col<RuleDoc>("alert_rules").deleteOne({ _id: id });
        // alert_rules_parent_fk ON DELETE CASCADE / alerts_rule_fk ON DELETE SET NULL
        await sys<RuleDoc>("alert_rules").deleteMany({ tenantId: r.tenantId, parentId: id });
        await sys("alerts").updateMany({ tenantId: r.tenantId, ruleId: id }, { $set: { ruleId: null } });
      }
      await auditService.record({ action: r.parentId ? "alert_rule.override_removed" : "alert_rule.deleted", entityType: "alert_rule", entityId: id, before: { type: r.type, vendorId: r.vendorId, vehicleId: r.vehicleId } });
    });
  }

  get(id: string): Promise<RuleItem> {
    return tx(async () => (await this.items([found(await col<RuleDoc>("alert_rules").findOne({ _id: id }), "Rule")]))[0]!);
  }

  fields(input: RuleFields) {
    const out: Partial<Pick<RuleDoc, "enabled" | "severity" | "params" | "conditions" | "forSeconds" | "channels" | "recipients" | "cooldownMinutes" | "escalation">> = {};
    if (input.enabled !== undefined) out.enabled = input.enabled;
    if (input.severity !== undefined) out.severity = input.severity;
    if (input.params !== undefined) out.params = input.params as RuleDoc["params"];
    if (input.conditions !== undefined) out.conditions = input.conditions as RuleDoc["conditions"];
    if (input.forSeconds !== undefined) out.forSeconds = input.forSeconds;
    if (input.channels !== undefined) out.channels = input.channels as RuleDoc["channels"];
    if (input.recipients !== undefined) out.recipients = input.recipients as RuleDoc["recipients"];
    if (input.cooldownMinutes !== undefined) out.cooldownMinutes = input.cooldownMinutes;
    if (input.escalation !== undefined) out.escalation = input.escalation as RuleDoc["escalation"];
    return out;
  }

  async items(rows: RuleRow[]): Promise<RuleItem[]> {
    const vendorIds = [...new Set(rows.map((r) => r.vendorId).filter((v): v is string => !!v))];
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId).filter((v): v is string => !!v))];
    const vendorRows: Document[] = vendorIds.length ? await col("vendors").find({ _id: { $in: vendorIds } }, { projection: { _id: 1, name: 1 } }).toArray() : [];
    const vehicleRows: Document[] = vehicleIds.length ? await col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray() : [];
    return rows.map((r) => {
      const d = isBuiltIn(r.type) ? BUILT_IN_RULES[r.type] : null;
      const vendor = vendorRows.find((v) => v._id === r.vendorId);
      const vehicle = vehicleRows.find((v) => v._id === r.vehicleId);
      return {
        id: r._id,
        parentId: r.parentId,
        type: r.type as RuleItem["type"],
        name: r.name ?? d?.label ?? "Override",
        description: d?.description ?? null,
        builtIn: !!d,
        vendor: vendor ? { id: String(vendor._id), name: String(vendor.name) } : null,
        vehicle: vehicle ? { id: String(vehicle._id), registrationNumber: String(vehicle.registrationNumber) } : null,
        enabled: r.enabled,
        severity: r.severity as RuleItem["severity"],
        params: r.params as Record<string, unknown> | null,
        conditions: r.conditions as RuleItem["conditions"],
        forSeconds: r.forSeconds,
        channels: r.channels as RuleItem["channels"],
        recipients: r.recipients as RuleItem["recipients"],
        cooldownMinutes: r.cooldownMinutes,
        escalation: r.escalation as RuleItem["escalation"],
        version: r.version,
      };
    });
  }
}

export const rulesService = new RulesService();

/** Built-in rules in catalogue order, then custom rules; overrides follow their rule. */
export function sortRules(rows: RuleRow[]): RuleRow[] {
  const order = Object.keys(BUILT_IN_RULES);
  const rank = (r: RuleRow) => (r.type === "custom" ? order.length : order.indexOf(r.type));
  const bases = rows.filter((r) => !r.parentId).sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime());
  return bases.flatMap((b) => [b, ...rows.filter((r) => r.parentId === b._id)]).concat(rows.filter((r) => r.parentId && !bases.some((b) => b._id === r.parentId)));
}
