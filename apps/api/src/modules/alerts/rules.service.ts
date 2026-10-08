import { Injectable } from "@nestjs/common";
import type { EffectiveRule, RuleInput, RuleItem } from "@vms/contracts";
import { alertRules, type Transaction, vehicles, vendors } from "@vms/db";
import { BUILT_IN_RULES, type BuiltInAlertType, uuidv7 } from "@vms/domain";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, found } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { AlertEngine, resolveRuleSet } from "./alert-engine";

type RuleRow = typeof alertRules.$inferSelect;
type RuleFields = Omit<RuleInput, "parentId" | "type" | "vendorId" | "vehicleId">;

const isBuiltIn = (type: string): type is BuiltInAlertType => type in BUILT_IN_RULES;

/** Alert rules: the organization's built-in rules, custom rules, and vendor / vehicle overrides. */
@Injectable()
export class RulesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly engine: AlertEngine,
  ) {}

  list(actor: AuthContext): Promise<RuleItem[]> {
    return this.db.tx(async (tx) => {
      if (actor.scope === "tenant") await this.engine.ensureRules(tx, actor.tenantId!);
      const rows = await tx.select().from(alertRules).orderBy(asc(alertRules.createdAt));
      return this.items(tx, sortRules(rows));
    });
  }

  /** How each rule applies to one vehicle, with the vendor and vehicle overrides that shape it. */
  effective(actor: AuthContext, vehicleId: string): Promise<EffectiveRule[]> {
    return this.db.tx(async (tx) => {
      const v = found((await tx.select({ id: vehicles.id, vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, vehicleId)))[0], "Vehicle");
      if (actor.scope === "tenant") await this.engine.ensureRules(tx, actor.tenantId!);
      const rows = await tx
        .select()
        .from(alertRules)
        .where(and(or(isNull(alertRules.vendorId), eq(alertRules.vendorId, v.vendorId)), or(isNull(alertRules.vehicleId), eq(alertRules.vehicleId, v.id))));
      const set = resolveRuleSet(rows, v.vendorId, v.id);
      const bases = sortRules(rows.filter((r) => !r.parentId));
      const all = await this.items(tx, rows);
      const item = (r: RuleRow | undefined) => (r ? (all.find((i) => i.id === r.id) ?? null) : null);
      return bases.map((b) => {
        const eff = isBuiltIn(b.type) ? set.builtIn[b.type] : set.custom.find((c) => c.ruleId === b.id)!;
        return {
          rule: item(b)!,
          vendorOverride: item(rows.find((r) => r.parentId === b.id && r.vendorId === v.vendorId && !r.vehicleId)),
          vehicleOverride: item(rows.find((r) => r.parentId === b.id && r.vehicleId === v.id)),
          effective: { enabled: eff.enabled, severity: eff.severity, params: eff.params, channels: eff.channels, recipients: eff.recipients, cooldownMinutes: eff.cooldownMinutes, escalation: eff.escalation },
        };
      });
    });
  }

  async create(actor: AuthContext, input: RuleInput): Promise<RuleItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      let vendorId = input.vendorId ?? null;
      if (input.vehicleId) {
        const v = found((await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, input.vehicleId)))[0], "Vehicle");
        if (vendorId && vendorId !== v.vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle belongs to another vendor" }]);
        vendorId = v.vendorId;
      }
      if (actor.scope !== "tenant" && (!vendorId || !actor.vendorIds.includes(vendorId))) throw Errors.forbidden("You can change alert rules only for your own vendors.");
      let type: string = "custom";
      if (input.parentId) {
        const parent = found((await tx.select().from(alertRules).where(eq(alertRules.id, input.parentId)))[0], "Rule");
        if (parent.parentId) throw Errors.validation([{ path: "parentId", message: "Override the base rule, not another override" }]);
        type = parent.type;
        if (input.conditions) throw Errors.validation([{ path: "conditions", message: "Overrides cannot change conditions" }]);
      }
      try {
        await tx.insert(alertRules).values({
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
      await this.audit.record(tx, { action: input.parentId ? "alert_rule.override_created" : "alert_rule.created", entityType: "alert_rule", entityId: id, after: { type, vendorId, vehicleId: input.vehicleId ?? null, name: input.name ?? null } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: RuleFields & { version: number }): Promise<RuleItem> {
    await this.db.tx(async (tx) => {
      const r = found((await tx.select().from(alertRules).where(eq(alertRules.id, id)).for("update"))[0], "Rule");
      assertVersion(r, input.version);
      if (input.conditions && r.type !== "custom") throw Errors.validation([{ path: "conditions", message: "Only custom rules have conditions" }]);
      if (!r.parentId && input.enabled === null) throw Errors.validation([{ path: "enabled", message: "A base rule is either on or off" }]);
      const patch = { ...this.fields(input), ...(input.name !== undefined && !r.parentId ? { name: input.name ?? r.name } : {}) };
      // Base rules always carry a full value; nulls only mean "inherit" on overrides.
      if (!r.parentId) for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === null && k !== "escalation") delete patch[k];
      await tx
        .update(alertRules)
        .set({ ...patch, updatedBy: actor.userId, version: sql`${alertRules.version} + 1` })
        .where(eq(alertRules.id, id));
      await this.audit.record(tx, { action: "alert_rule.updated", entityType: "alert_rule", entityId: id, after: { fields: Object.keys(patch) } });
    });
    return this.get(id);
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      const r = found((await tx.select().from(alertRules).where(eq(alertRules.id, id)))[0], "Rule");
      if (!r.parentId && r.type !== "custom") throw Errors.conflict("Built-in rules cannot be deleted. Switch them off instead.");
      await tx.delete(alertRules).where(eq(alertRules.id, id));
      await this.audit.record(tx, { action: r.parentId ? "alert_rule.override_removed" : "alert_rule.deleted", entityType: "alert_rule", entityId: id, before: { type: r.type, vendorId: r.vendorId, vehicleId: r.vehicleId } });
    });
  }

  private get(id: string): Promise<RuleItem> {
    return this.db.tx(async (tx) => (await this.items(tx, [found((await tx.select().from(alertRules).where(eq(alertRules.id, id)))[0], "Rule")]))[0]!);
  }

  private fields(input: RuleFields) {
    const out: Partial<typeof alertRules.$inferInsert> = {};
    if (input.enabled !== undefined) out.enabled = input.enabled;
    if (input.severity !== undefined) out.severity = input.severity;
    if (input.params !== undefined) out.params = input.params;
    if (input.conditions !== undefined) out.conditions = input.conditions;
    if (input.forSeconds !== undefined) out.forSeconds = input.forSeconds;
    if (input.channels !== undefined) out.channels = input.channels;
    if (input.recipients !== undefined) out.recipients = input.recipients;
    if (input.cooldownMinutes !== undefined) out.cooldownMinutes = input.cooldownMinutes;
    if (input.escalation !== undefined) out.escalation = input.escalation;
    return out;
  }

  private async items(tx: Transaction, rows: RuleRow[]): Promise<RuleItem[]> {
    const vendorIds = [...new Set(rows.map((r) => r.vendorId).filter((v): v is string => !!v))];
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId).filter((v): v is string => !!v))];
    const vendorRows = vendorIds.length ? await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, vendorIds)) : [];
    const vehicleRows = vehicleIds.length ? await tx.select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, vehicleIds)) : [];
    return rows.map((r) => {
      const d = isBuiltIn(r.type) ? BUILT_IN_RULES[r.type] : null;
      return {
        id: r.id,
        parentId: r.parentId,
        type: r.type as RuleItem["type"],
        name: r.name ?? d?.label ?? "Override",
        description: d?.description ?? null,
        builtIn: !!d,
        vendor: vendorRows.find((v) => v.id === r.vendorId) ?? null,
        vehicle: vehicleRows.find((v) => v.id === r.vehicleId) ?? null,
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

/** Built-in rules in catalogue order, then custom rules; overrides follow their rule. */
function sortRules(rows: RuleRow[]): RuleRow[] {
  const order = Object.keys(BUILT_IN_RULES);
  const rank = (r: RuleRow) => (r.type === "custom" ? order.length : order.indexOf(r.type));
  const bases = rows.filter((r) => !r.parentId).sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime());
  return bases.flatMap((b) => [b, ...rows.filter((r) => r.parentId === b.id)]).concat(rows.filter((r) => r.parentId && !bases.some((b) => b.id === r.parentId)));
}
