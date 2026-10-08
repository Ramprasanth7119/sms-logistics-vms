CREATE TABLE "geofence_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"geofence_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"trip_id" uuid,
	"type" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"duration_s" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "geofence_events_type_ck" CHECK ("geofence_events"."type" in ('enter','exit','dwell','unauthorized_entry'))
);
--> statement-breakpoint
CREATE TABLE "geofences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"shape" text NOT NULL,
	"center_lat" double precision NOT NULL,
	"center_lng" double precision NOT NULL,
	"radius_m" integer,
	"polygon" jsonb,
	"area" geography(Geometry, 4326) NOT NULL,
	"customer_site_id" uuid,
	"branch_id" uuid,
	"dwell_minutes" integer,
	"restricted" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "geofences_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "geofences_kind_ck" CHECK ("geofences"."kind" in ('depot','customer_site','pickup','delivery','fuel_station','parking','restricted','other')),
	CONSTRAINT "geofences_shape_ck" CHECK ("geofences"."shape" in ('circle','polygon')),
	CONSTRAINT "geofences_circle_ck" CHECK ("geofences"."shape" <> 'circle' or "geofences"."radius_m" between 25 and 50000),
	CONSTRAINT "geofences_polygon_ck" CHECK ("geofences"."shape" <> 'polygon' or "geofences"."polygon" is not null),
	CONSTRAINT "geofences_status_ck" CHECK ("geofences"."status" in ('active','inactive')),
	CONSTRAINT "geofences_dwell_ck" CHECK ("geofences"."dwell_minutes" is null or "geofences"."dwell_minutes" between 1 and 10080)
);
--> statement-breakpoint
CREATE TABLE "gps_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_hint" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"points_received" bigint DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "gps_accounts_status_ck" CHECK ("gps_accounts"."status" in ('active','disabled'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_points" (
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"device_id" uuid,
	"ts" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"speed_kph" real,
	"heading" real,
	"ignition" boolean,
	"odometer_km" numeric(10, 1),
	"fuel_level_pct" real,
	"provider" text NOT NULL,
	"quality" text DEFAULT 'ok' NOT NULL,
	CONSTRAINT "telemetry_points_vehicle_id_ts_pk" PRIMARY KEY("vehicle_id","ts")
) PARTITION BY RANGE ("ts");
--> statement-breakpoint
CREATE TABLE "tenant_counters" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "tenant_counters_tenant_id_key_pk" PRIMARY KEY("tenant_id","key")
);
--> statement-breakpoint
CREATE TABLE "trip_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"type" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_events_source_ck" CHECK ("trip_events"."source" in ('user','gps','system'))
);
--> statement-breakpoint
CREATE TABLE "trip_segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"driver_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"start_odometer_km" numeric(10, 1),
	"end_odometer_km" numeric(10, 1),
	"start_fuel_pct" real,
	"end_fuel_pct" real,
	"gps_distance_km" numeric(9, 1),
	"end_reason" text,
	"created_by" uuid,
	"ended_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_segments_range_ck" CHECK ("trip_segments"."ends_at" is null or "trip_segments"."ends_at" >= "trip_segments"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "trip_stops" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"latitude" double precision,
	"longitude" double precision,
	"customer_site_id" uuid,
	"geofence_id" uuid,
	"radius_m" integer DEFAULT 500 NOT NULL,
	"planned_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"departed_at" timestamp with time zone,
	"arrival_source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_stops_seq_uq" UNIQUE("trip_id","seq"),
	CONSTRAINT "trip_stops_kind_ck" CHECK ("trip_stops"."kind" in ('pickup','waypoint','drop')),
	CONSTRAINT "trip_stops_lat_ck" CHECK ("trip_stops"."latitude" is null or "trip_stops"."latitude" between -90 and 90),
	CONSTRAINT "trip_stops_lng_ck" CHECK ("trip_stops"."longitude" is null or "trip_stops"."longitude" between -180 and 180),
	CONSTRAINT "trip_stops_radius_ck" CHECK ("trip_stops"."radius_m" between 50 and 20000)
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"branch_id" uuid,
	"code" text NOT NULL,
	"lr_number" text,
	"eway_bill_number" text,
	"customer_id" uuid,
	"status" text NOT NULL,
	"held_from_status" text,
	"vehicle_id" uuid,
	"driver_id" uuid,
	"planned_departure_at" timestamp with time zone,
	"expected_arrival_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"close_reason" text,
	"cargo_description" text,
	"cargo_weight_tonnes" numeric(8, 2),
	"packages" integer,
	"estimated_distance_km" numeric(9, 1),
	"actual_distance_km" numeric(9, 1),
	"distance_source" text,
	"start_odometer_km" numeric(10, 1),
	"end_odometer_km" numeric(10, 1),
	"rate_type" text,
	"rate_amount" numeric(14, 2),
	"income_amount" numeric(14, 2),
	"currency" text DEFAULT 'INR' NOT NULL,
	"notes" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "trips_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "trips_status_ck" CHECK ("trips"."status" in ('draft','scheduled','assigned','dispatched','running','arrived','completed','cancelled','aborted','on_hold')),
	CONSTRAINT "trips_rate_type_ck" CHECK ("trips"."rate_type" is null or "trips"."rate_type" in ('fixed','per_km','per_tonne')),
	CONSTRAINT "trips_distance_source_ck" CHECK ("trips"."distance_source" is null or "trips"."distance_source" in ('gps','odometer')),
	CONSTRAINT "trips_times_ck" CHECK ("trips"."expected_arrival_at" is null or "trips"."planned_departure_at" is null or "trips"."expected_arrival_at" > "trips"."planned_departure_at")
);
--> statement-breakpoint
CREATE TABLE "vehicle_states" (
	"vehicle_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"device_id" uuid,
	"provider" text,
	"last_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"speed_kph" real,
	"heading" real,
	"ignition" boolean,
	"odometer_km" numeric(10, 1),
	"fuel_level_pct" real,
	"motion" text NOT NULL,
	"motion_since" timestamp with time zone NOT NULL,
	"connectivity" text DEFAULT 'online' NOT NULL,
	"inside_geofences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_invalid_at" timestamp with time zone,
	"last_invalid_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_states_motion_ck" CHECK ("vehicle_states"."motion" in ('moving','idle','stopped')),
	CONSTRAINT "vehicle_states_connectivity_ck" CHECK ("vehicle_states"."connectivity" in ('online','stale','offline'))
);
--> statement-breakpoint
ALTER TABLE "geofence_events" ADD CONSTRAINT "geofence_events_geofence_fk" FOREIGN KEY ("tenant_id","geofence_id") REFERENCES "public"."geofences"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geofences" ADD CONSTRAINT "geofences_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_counters" ADD CONSTRAINT "tenant_counters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_events" ADD CONSTRAINT "trip_events_trip_fk" FOREIGN KEY ("tenant_id","trip_id") REFERENCES "public"."trips"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_segments" ADD CONSTRAINT "trip_segments_trip_fk" FOREIGN KEY ("tenant_id","trip_id") REFERENCES "public"."trips"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_segments" ADD CONSTRAINT "trip_segments_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_stops" ADD CONSTRAINT "trip_stops_trip_fk" FOREIGN KEY ("tenant_id","trip_id") REFERENCES "public"."trips"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_driver_fk" FOREIGN KEY ("tenant_id","driver_id") REFERENCES "public"."drivers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_states" ADD CONSTRAINT "vehicle_states_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_states" ADD CONSTRAINT "vehicle_states_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "geofence_events_vehicle_idx" ON "geofence_events" USING btree ("tenant_id","vehicle_id","at");--> statement-breakpoint
CREATE INDEX "geofence_events_geofence_idx" ON "geofence_events" USING btree ("tenant_id","geofence_id","at");--> statement-breakpoint
CREATE INDEX "geofences_area_gix" ON "geofences" USING gist ("area");--> statement-breakpoint
CREATE UNIQUE INDEX "gps_accounts_token_uq" ON "gps_accounts" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "gps_accounts_tenant_idx" ON "gps_accounts" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "telemetry_points_tenant_ts_idx" ON "telemetry_points" USING btree ("tenant_id","ts");--> statement-breakpoint
CREATE INDEX "trip_events_trip_idx" ON "trip_events" USING btree ("trip_id","at");--> statement-breakpoint
CREATE INDEX "trip_segments_trip_idx" ON "trip_segments" USING btree ("trip_id","starts_at");--> statement-breakpoint
CREATE INDEX "trip_segments_vehicle_idx" ON "trip_segments" USING btree ("tenant_id","vehicle_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "trips_tenant_code_uq" ON "trips" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "trips_tenant_lr_uq" ON "trips" USING btree ("tenant_id","lr_number") WHERE "trips"."lr_number" is not null and "trips"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "trips_status_idx" ON "trips" USING btree ("tenant_id","status","planned_departure_at");--> statement-breakpoint
CREATE INDEX "trips_vehicle_idx" ON "trips" USING btree ("tenant_id","vehicle_id","planned_departure_at");--> statement-breakpoint
CREATE INDEX "trips_driver_idx" ON "trips" USING btree ("tenant_id","driver_id","planned_departure_at");--> statement-breakpoint
CREATE INDEX "trips_customer_idx" ON "trips" USING btree ("tenant_id","customer_id","planned_departure_at");--> statement-breakpoint
CREATE UNIQUE INDEX "trips_vehicle_active_uq" ON "trips" USING btree ("tenant_id","vehicle_id") WHERE "trips"."deleted_at" is null and ("trips"."status" in ('dispatched','running','arrived') or ("trips"."status" = 'on_hold' and "trips"."held_from_status" in ('dispatched','running','arrived')));--> statement-breakpoint
CREATE UNIQUE INDEX "trips_driver_active_uq" ON "trips" USING btree ("tenant_id","driver_id") WHERE "trips"."deleted_at" is null and ("trips"."status" in ('dispatched','running','arrived') or ("trips"."status" = 'on_hold' and "trips"."held_from_status" in ('dispatched','running','arrived')));--> statement-breakpoint
CREATE INDEX "vehicle_states_tenant_idx" ON "vehicle_states" USING btree ("tenant_id","connectivity");