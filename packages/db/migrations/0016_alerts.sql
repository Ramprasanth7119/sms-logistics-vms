CREATE TABLE "alert_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"parent_id" uuid,
	"type" text NOT NULL,
	"name" text,
	"vendor_id" uuid,
	"vehicle_id" uuid,
	"enabled" boolean,
	"severity" text,
	"params" jsonb,
	"conditions" jsonb,
	"for_seconds" integer,
	"channels" text[],
	"recipients" jsonb,
	"cooldown_minutes" integer,
	"escalation" jsonb,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "alert_rules_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "alert_rules_severity_ck" CHECK ("alert_rules"."severity" is null or "alert_rules"."severity" in ('info','warning','serious','critical')),
	CONSTRAINT "alert_rules_override_ck" CHECK ("alert_rules"."parent_id" is null or "alert_rules"."vendor_id" is not null or "alert_rules"."vehicle_id" is not null),
	CONSTRAINT "alert_rules_cooldown_ck" CHECK ("alert_rules"."cooldown_minutes" is null or "alert_rules"."cooldown_minutes" between 0 and 10080)
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid,
	"vehicle_id" uuid,
	"driver_id" uuid,
	"trip_id" uuid,
	"rule_id" uuid,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"occurrences" integer DEFAULT 1 NOT NULL,
	"first_detected_at" timestamp with time zone NOT NULL,
	"last_detected_at" timestamp with time zone NOT NULL,
	"last_notified_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"acknowledged_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"latitude" double precision,
	"longitude" double precision,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "alerts_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "alerts_status_ck" CHECK ("alerts"."status" in ('open','acknowledged','resolved')),
	CONSTRAINT "alerts_severity_ck" CHECK ("alerts"."severity" in ('info','warning','serious','critical'))
);
--> statement-breakpoint
CREATE TABLE "notification_channels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret" text,
	"last_test_at" timestamp with time zone,
	"last_error" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "notification_channels_channel_ck" CHECK ("notification_channels"."channel" in ('email','telegram','whatsapp'))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"alert_id" uuid,
	"kind" text DEFAULT 'alert' NOT NULL,
	"channel" text NOT NULL,
	"user_id" uuid,
	"target_id" uuid,
	"address" text,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"severity" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text,
	"provider_message_id" text,
	"error" text,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_channel_ck" CHECK ("notification_deliveries"."channel" in ('in_app','email','telegram','whatsapp')),
	CONSTRAINT "notification_deliveries_status_ck" CHECK ("notification_deliveries"."status" in ('queued','sending','sent','delivered','read','retrying','failed','skipped'))
);
--> statement-breakpoint
CREATE TABLE "notification_targets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"vendor_id" uuid,
	"vehicle_id" uuid,
	"min_severity" text DEFAULT 'info' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "notification_targets_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "notification_targets_channel_ck" CHECK ("notification_targets"."channel" in ('email','telegram','whatsapp')),
	CONSTRAINT "notification_targets_severity_ck" CHECK ("notification_targets"."min_severity" in ('info','warning','serious','critical'))
);
--> statement-breakpoint
ALTER TABLE "vehicle_states" ADD COLUMN "alert_state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_parent_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."alert_rules"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_driver_fk" FOREIGN KEY ("tenant_id","driver_id") REFERENCES "public"."drivers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_trip_fk" FOREIGN KEY ("tenant_id","trip_id") REFERENCES "public"."trips"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_rule_fk" FOREIGN KEY ("tenant_id","rule_id") REFERENCES "public"."alert_rules"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_alert_fk" FOREIGN KEY ("tenant_id","alert_id") REFERENCES "public"."alerts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_targets" ADD CONSTRAINT "notification_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_targets" ADD CONSTRAINT "notification_targets_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_rules_builtin_uq" ON "alert_rules" USING btree ("tenant_id","type") WHERE "alert_rules"."parent_id" is null and "alert_rules"."type" <> 'custom';--> statement-breakpoint
CREATE UNIQUE INDEX "alert_rules_override_uq" ON "alert_rules" USING btree ("tenant_id","parent_id",coalesce("vendor_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("vehicle_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "alert_rules"."parent_id" is not null;--> statement-breakpoint
CREATE INDEX "alert_rules_scope_idx" ON "alert_rules" USING btree ("tenant_id","vendor_id","vehicle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_open_fingerprint_uq" ON "alerts" USING btree ("tenant_id","fingerprint") WHERE "alerts"."status" <> 'resolved';--> statement-breakpoint
CREATE INDEX "alerts_fingerprint_idx" ON "alerts" USING btree ("tenant_id","fingerprint","last_detected_at");--> statement-breakpoint
CREATE INDEX "alerts_status_idx" ON "alerts" USING btree ("tenant_id","status","last_detected_at");--> statement-breakpoint
CREATE INDEX "alerts_vehicle_idx" ON "alerts" USING btree ("tenant_id","vehicle_id","last_detected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_channels_uq" ON "notification_channels" USING btree ("tenant_id","channel");--> statement-breakpoint
CREATE INDEX "notification_deliveries_due_idx" ON "notification_deliveries" USING btree ("next_attempt_at") WHERE "notification_deliveries"."status" in ('queued','retrying');--> statement-breakpoint
CREATE INDEX "notification_deliveries_inbox_idx" ON "notification_deliveries" USING btree ("tenant_id","user_id","created_at") WHERE "notification_deliveries"."channel" = 'in_app';--> statement-breakpoint
CREATE INDEX "notification_deliveries_alert_idx" ON "notification_deliveries" USING btree ("tenant_id","alert_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_provider_uq" ON "notification_deliveries" USING btree ("provider","provider_message_id") WHERE "notification_deliveries"."provider_message_id" is not null;--> statement-breakpoint
CREATE INDEX "notification_targets_scope_idx" ON "notification_targets" USING btree ("tenant_id","channel");