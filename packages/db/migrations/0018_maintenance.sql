CREATE TABLE "maintenance_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"name" text NOT NULL,
	"interval_days" integer,
	"interval_km" integer,
	"interval_hours" integer,
	"last_done_on" date,
	"last_done_km" numeric(12, 1),
	"next_due_on" date,
	"next_due_km" numeric(12, 1),
	"remind_days" integer DEFAULT 7 NOT NULL,
	"remind_km" integer DEFAULT 500 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "maintenance_plans_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "maintenance_plans_status_ck" CHECK ("maintenance_plans"."status" in ('active','paused')),
	CONSTRAINT "maintenance_plans_interval_ck" CHECK (coalesce("maintenance_plans"."interval_days", "maintenance_plans"."interval_km", "maintenance_plans"."interval_hours") is not null)
);
--> statement-breakpoint
CREATE TABLE "vehicle_components" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"position" text,
	"serial_number" text NOT NULL,
	"brand" text,
	"model" text,
	"installed_on" date NOT NULL,
	"installed_km" numeric(12, 1),
	"removed_on" date,
	"removed_km" numeric(12, 1),
	"cost" numeric(14, 2),
	"condition" text DEFAULT 'good' NOT NULL,
	"tread_mm" numeric(4, 1),
	"status" text DEFAULT 'fitted' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "vehicle_components_kind_ck" CHECK ("vehicle_components"."kind" in ('tyre','battery')),
	CONSTRAINT "vehicle_components_condition_ck" CHECK ("vehicle_components"."condition" in ('good','fair','worn','replace')),
	CONSTRAINT "vehicle_components_status_ck" CHECK ("vehicle_components"."status" in ('fitted','removed'))
);
--> statement-breakpoint
CREATE TABLE "work_order_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"part_number" text,
	"quantity" numeric(10, 2) DEFAULT '1' NOT NULL,
	"unit_cost" numeric(14, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_lines_kind_ck" CHECK ("work_order_lines"."kind" in ('part','labour'))
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"plan_id" uuid,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"supplier_id" uuid,
	"scheduled_on" date,
	"odometer_km" numeric(12, 1),
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"parts_cost" numeric(14, 2) DEFAULT '0' NOT NULL,
	"labour_cost" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total" numeric(14, 2) DEFAULT '0' NOT NULL,
	"resolution" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "work_orders_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_orders_kind_ck" CHECK ("work_orders"."kind" in ('preventive','corrective')),
	CONSTRAINT "work_orders_priority_ck" CHECK ("work_orders"."priority" in ('low','normal','high','urgent')),
	CONSTRAINT "work_orders_status_ck" CHECK ("work_orders"."status" in ('open','in_progress','completed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "finance_entries" DROP CONSTRAINT "fe_source_ck";--> statement-breakpoint
ALTER TABLE "maintenance_plans" ADD CONSTRAINT "maintenance_plans_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_components" ADD CONSTRAINT "vehicle_components_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_lines" ADD CONSTRAINT "work_order_lines_wo_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_plan_fk" FOREIGN KEY ("tenant_id","plan_id") REFERENCES "public"."maintenance_plans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "maintenance_plans_vehicle_idx" ON "maintenance_plans" USING btree ("tenant_id","vehicle_id");--> statement-breakpoint
CREATE INDEX "maintenance_plans_due_idx" ON "maintenance_plans" USING btree ("tenant_id","next_due_on");--> statement-breakpoint
CREATE INDEX "vehicle_components_vehicle_idx" ON "vehicle_components" USING btree ("tenant_id","vehicle_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_components_fitted_position_uq" ON "vehicle_components" USING btree ("tenant_id","vehicle_id","kind","position") WHERE "vehicle_components"."status" = 'fitted' and "vehicle_components"."position" is not null and "vehicle_components"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "work_order_lines_wo_idx" ON "work_order_lines" USING btree ("tenant_id","work_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_orders_number_uq" ON "work_orders" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "work_orders_vehicle_idx" ON "work_orders" USING btree ("tenant_id","vehicle_id","created_at");--> statement-breakpoint
CREATE INDEX "work_orders_status_idx" ON "work_orders" USING btree ("tenant_id","status");--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "fe_source_ck" CHECK ("finance_entries"."source" in ('manual','trip','fuel','bill','maintenance'));