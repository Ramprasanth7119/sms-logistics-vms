CREATE TABLE "fuel_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"trip_id" uuid,
	"type" text NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"litres_before" numeric(8, 1),
	"litres_after" numeric(8, 1),
	"delta_litres" numeric(8, 1),
	"stationary" boolean,
	"latitude" double precision,
	"longitude" double precision,
	"transaction_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fuel_events_type_ck" CHECK ("fuel_events"."type" in ('refill','drop','refill_without_bill','bill_without_refill','abnormal_mileage')),
	CONSTRAINT "fuel_events_status_ck" CHECK ("fuel_events"."status" in ('open','matched','explained','confirmed'))
);
--> statement-breakpoint
CREATE TABLE "fuel_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"driver_id" uuid,
	"trip_id" uuid,
	"filled_at" timestamp with time zone NOT NULL,
	"litres" numeric(8, 2) NOT NULL,
	"price_per_litre" numeric(8, 2),
	"total_cost" numeric(12, 2) NOT NULL,
	"fuel_type" text DEFAULT 'diesel' NOT NULL,
	"station_name" text,
	"supplier_id" uuid,
	"odometer_km" numeric(10, 1),
	"full_tank" boolean DEFAULT true NOT NULL,
	"payment_mode" text DEFAULT 'fleet_card' NOT NULL,
	"bill_number" text,
	"source" text NOT NULL,
	"receipt_file_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"reject_reason" text,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fuel_event_id" uuid,
	"latitude" double precision,
	"longitude" double precision,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "fuel_transactions_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "fuel_tx_litres_ck" CHECK ("fuel_transactions"."litres" > 0 and "fuel_transactions"."litres" <= 2000),
	CONSTRAINT "fuel_tx_cost_ck" CHECK ("fuel_transactions"."total_cost" >= 0),
	CONSTRAINT "fuel_tx_source_ck" CHECK ("fuel_transactions"."source" in ('manual','bill','sensor')),
	CONSTRAINT "fuel_tx_status_ck" CHECK ("fuel_transactions"."status" in ('pending','approved','rejected')),
	CONSTRAINT "fuel_tx_payment_ck" CHECK ("fuel_transactions"."payment_mode" in ('cash','card','fleet_card','credit','upi')),
	CONSTRAINT "fuel_tx_fuel_type_ck" CHECK ("fuel_transactions"."fuel_type" in ('diesel','petrol','cng','lng','electric'))
);
--> statement-breakpoint
ALTER TABLE "fuel_events" ADD CONSTRAINT "fuel_events_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_transactions" ADD CONSTRAINT "fuel_tx_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_transactions" ADD CONSTRAINT "fuel_tx_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_transactions" ADD CONSTRAINT "fuel_tx_driver_fk" FOREIGN KEY ("tenant_id","driver_id") REFERENCES "public"."drivers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_transactions" ADD CONSTRAINT "fuel_tx_trip_fk" FOREIGN KEY ("tenant_id","trip_id") REFERENCES "public"."trips"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_transactions" ADD CONSTRAINT "fuel_tx_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fuel_transactions" ADD CONSTRAINT "fuel_tx_receipt_fk" FOREIGN KEY ("tenant_id","receipt_file_id") REFERENCES "public"."files"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fuel_events_vehicle_idx" ON "fuel_events" USING btree ("tenant_id","vehicle_id","detected_at");--> statement-breakpoint
CREATE INDEX "fuel_events_status_idx" ON "fuel_events" USING btree ("tenant_id","status","detected_at");--> statement-breakpoint
CREATE INDEX "fuel_tx_vehicle_idx" ON "fuel_transactions" USING btree ("tenant_id","vehicle_id","filled_at");--> statement-breakpoint
CREATE INDEX "fuel_tx_status_idx" ON "fuel_transactions" USING btree ("tenant_id","status","filled_at");