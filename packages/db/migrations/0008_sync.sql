CREATE TABLE "sync_change_log" (
	"tenant_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"op" text NOT NULL,
	"vendor_id" uuid,
	"tenant_wide" boolean DEFAULT false NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_change_log_tenant_id_seq_pk" PRIMARY KEY("tenant_id","seq"),
	CONSTRAINT "sync_change_log_op_ck" CHECK ("sync_change_log"."op" in ('upsert', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "sync_counters" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"pruned_before" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_mutations" (
	"tenant_id" uuid NOT NULL,
	"mutation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"command" text NOT NULL,
	"entity_id" uuid,
	"status" text NOT NULL,
	"result" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_mutations_tenant_id_mutation_id_pk" PRIMARY KEY("tenant_id","mutation_id"),
	CONSTRAINT "sync_mutations_status_ck" CHECK ("sync_mutations"."status" in ('accepted', 'rejected', 'conflict'))
);
--> statement-breakpoint
ALTER TABLE "sync_counters" ADD CONSTRAINT "sync_counters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_change_log_entity_idx" ON "sync_change_log" USING btree ("tenant_id","entity","entity_id");