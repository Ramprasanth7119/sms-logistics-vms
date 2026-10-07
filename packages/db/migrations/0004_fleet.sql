ALTER TABLE "files" ADD CONSTRAINT "files_tenant_id_uq" UNIQUE("tenant_id","id");--> statement-breakpoint
CREATE TABLE "customer_sites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"contact_name" text,
	"contact_phone" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "customer_sites_lat_ck" CHECK ("customer_sites"."latitude" is null or "customer_sites"."latitude" between -90 and 90),
	CONSTRAINT "customer_sites_lng_ck" CHECK ("customer_sites"."longitude" is null or "customer_sites"."longitude" between -180 and 180)
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"gstin" text,
	"pan" text,
	"contact_name" text,
	"contact_phone" text,
	"contact_email" text,
	"billing_address" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payment_terms_days" integer DEFAULT 30 NOT NULL,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "customers_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "customers_status_ck" CHECK ("customers"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "device_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"device_kind" text NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"reason" text,
	"assigned_by" uuid,
	"ended_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "da_kind_ck" CHECK ("device_assignments"."device_kind" in ('gps','fuel_sensor')),
	CONSTRAINT "da_range_ck" CHECK ("device_assignments"."ends_at" is null or "device_assignments"."ends_at" > "device_assignments"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"identifier" text NOT NULL,
	"model" text,
	"sim_number" text,
	"sim_provider" text,
	"sensor_type" text,
	"tank_capacity_litres" numeric(8, 1),
	"status" text DEFAULT 'in_stock' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "devices_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "devices_kind_ck" CHECK ("devices"."kind" in ('gps','fuel_sensor')),
	CONSTRAINT "devices_status_ck" CHECK ("devices"."status" in ('in_stock','installed','faulty','retired'))
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"number" text,
	"issued_on" date,
	"expires_on" date,
	"issuing_authority" text,
	"file_id" uuid,
	"notes" text,
	"supersedes_id" uuid,
	"is_current" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "documents_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "documents_owner_ck" CHECK ("documents"."owner_type" in ('vehicle','driver','vendor')),
	CONSTRAINT "documents_dates_ck" CHECK ("documents"."issued_on" is null or "documents"."expires_on" is null or "documents"."issued_on" <= "documents"."expires_on"),
	CONSTRAINT "documents_current_ck" CHECK ("documents"."is_current" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE "drivers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"license_number" text NOT NULL,
	"license_class" text,
	"license_expiry" date NOT NULL,
	"joining_date" date,
	"emergency_contact" jsonb,
	"user_id" uuid,
	"performance_score" numeric(5, 2),
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "drivers_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "drivers_status_ck" CHECK ("drivers"."status" in ('active','on_leave','inactive'))
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"types" text[] NOT NULL,
	"gstin" text,
	"pan" text,
	"contact_name" text,
	"contact_phone" text,
	"contact_email" text,
	"address" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "suppliers_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "suppliers_status_ck" CHECK ("suppliers"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "vehicle_driver_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"driver_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"reason" text,
	"assigned_by" uuid,
	"ended_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "vda_range_ck" CHECK ("vehicle_driver_assignments"."ends_at" is null or "vehicle_driver_assignments"."ends_at" > "vehicle_driver_assignments"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"registration_number" text NOT NULL,
	"vehicle_type" text NOT NULL,
	"make" text,
	"model" text,
	"year" integer,
	"capacity_tonnes" numeric(8, 2),
	"fuel_type" text DEFAULT 'diesel' NOT NULL,
	"tank_capacity_litres" numeric(8, 1),
	"chassis_number" text,
	"engine_number" text,
	"ownership" text DEFAULT 'owned' NOT NULL,
	"purchase_date" date,
	"purchase_price" numeric(14, 2),
	"lessor_name" text,
	"lease_start" date,
	"lease_end" date,
	"lease_monthly_amount" numeric(14, 2),
	"odometer_km" numeric(12, 1),
	"odometer_updated_at" timestamp with time zone,
	"lifecycle_status" text DEFAULT 'active' NOT NULL,
	"operational_status" text DEFAULT 'available' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "vehicles_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "vehicles_type_ck" CHECK ("vehicles"."vehicle_type" in ('lcv','icv','hcv','trailer','container','tanker','reefer','tipper','car','bus','other')),
	CONSTRAINT "vehicles_fuel_ck" CHECK ("vehicles"."fuel_type" in ('diesel','petrol','cng','lng','electric','hybrid')),
	CONSTRAINT "vehicles_ownership_ck" CHECK ("vehicles"."ownership" in ('owned','leased','market_hire','attached')),
	CONSTRAINT "vehicles_lifecycle_ck" CHECK ("vehicles"."lifecycle_status" in ('active','inactive','archived')),
	CONSTRAINT "vehicles_operational_ck" CHECK ("vehicles"."operational_status" in ('available','assigned','on_trip','maintenance')),
	CONSTRAINT "vehicles_year_ck" CHECK ("vehicles"."year" is null or "vehicles"."year" between 1980 and 2100),
	CONSTRAINT "vehicles_odometer_ck" CHECK ("vehicles"."odometer_km" is null or "vehicles"."odometer_km" >= 0),
	CONSTRAINT "vehicles_lease_ck" CHECK ("vehicles"."lease_start" is null or "vehicles"."lease_end" is null or "vehicles"."lease_start" <= "vehicles"."lease_end")
);
--> statement-breakpoint
ALTER TABLE "customer_sites" ADD CONSTRAINT "customer_sites_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "da_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "da_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_file_fk" FOREIGN KEY ("tenant_id","file_id") REFERENCES "public"."files"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_driver_assignments" ADD CONSTRAINT "vda_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_driver_assignments" ADD CONSTRAINT "vda_driver_fk" FOREIGN KEY ("tenant_id","driver_id") REFERENCES "public"."drivers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_sites_customer_idx" ON "customer_sites" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customers_tenant_code_uq" ON "customers" USING btree ("tenant_id","code") WHERE "customers"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "da_vehicle_idx" ON "device_assignments" USING btree ("tenant_id","vehicle_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "devices_provider_identifier_uq" ON "devices" USING btree ("provider","identifier") WHERE "devices"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "documents_owner_idx" ON "documents" USING btree ("tenant_id","owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "documents_expiry_idx" ON "documents" USING btree ("tenant_id","expires_on") WHERE "documents"."is_current" = 1 and "documents"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_current_uq" ON "documents" USING btree ("tenant_id","owner_type","owner_id","doc_type") WHERE "documents"."is_current" = 1 and "documents"."deleted_at" is null and "documents"."doc_type" <> 'other';--> statement-breakpoint
CREATE UNIQUE INDEX "drivers_tenant_code_uq" ON "drivers" USING btree ("tenant_id","code") WHERE "drivers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "drivers_tenant_licence_uq" ON "drivers" USING btree ("tenant_id","license_number") WHERE "drivers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "drivers_tenant_user_uq" ON "drivers" USING btree ("tenant_id","user_id") WHERE "drivers"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "drivers_vendor_idx" ON "drivers" USING btree ("tenant_id","vendor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_tenant_code_uq" ON "suppliers" USING btree ("tenant_id","code") WHERE "suppliers"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "vda_vehicle_idx" ON "vehicle_driver_assignments" USING btree ("tenant_id","vehicle_id","starts_at");--> statement-breakpoint
CREATE INDEX "vda_driver_idx" ON "vehicle_driver_assignments" USING btree ("tenant_id","driver_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicles_tenant_registration_uq" ON "vehicles" USING btree ("tenant_id","registration_number") WHERE "vehicles"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "vehicles_vendor_idx" ON "vehicles" USING btree ("tenant_id","vendor_id");
