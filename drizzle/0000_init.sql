CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" text NOT NULL,
	"principal_id" text,
	"tenant" text,
	"path" text,
	"version" integer,
	"action" text NOT NULL,
	"result" text NOT NULL,
	"purpose" text,
	"detail" text,
	"source_ip" text,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "audit_log_result" CHECK ("audit_log"."result" in ('ok', 'denied', 'error'))
);
--> statement-breakpoint
CREATE TABLE "grants" (
	"principal_id" text NOT NULL,
	"tenant" text NOT NULL,
	"path_prefix" text DEFAULT '' NOT NULL,
	"role" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grants_principal_id_tenant_path_prefix_role_pk" PRIMARY KEY("principal_id","tenant","path_prefix","role"),
	CONSTRAINT "grants_role" CHECK ("grants"."role" in ('viewer', 'accessor', 'version_adder', 'version_manager', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "principals" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"previous_key_hash" text,
	"previous_key_expires_at" timestamp with time zone,
	"allowed_ips" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "principals_name_unique" UNIQUE("name"),
	CONSTRAINT "principals_kind" CHECK ("principals"."kind" in ('staff', 'application')),
	CONSTRAINT "principals_status" CHECK ("principals"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "secret_aliases" (
	"secret_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "secret_aliases_secret_id_name_pk" PRIMARY KEY("secret_id","name")
);
--> statement-breakpoint
CREATE TABLE "secret_versions" (
	"secret_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"state" text NOT NULL,
	"ciphertext" text,
	"wrapped_key" text,
	"key_id" text,
	"created_by" text NOT NULL,
	"purpose" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pending_expires_at" timestamp with time zone,
	"destroy_after" timestamp with time zone,
	CONSTRAINT "secret_versions_secret_id_number_pk" PRIMARY KEY("secret_id","number"),
	CONSTRAINT "secret_versions_state" CHECK ("secret_versions"."state" in ('pending', 'enabled', 'disabled', 'destroyed'))
);
--> statement-breakpoint
CREATE TABLE "secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant" text NOT NULL,
	"path" text NOT NULL,
	"type" text NOT NULL,
	"owner" text DEFAULT 'managed' NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rotation_days" integer,
	"next_rotation_at" timestamp with time zone,
	"expire_at" timestamp with time zone,
	"etag" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "secrets_tenant_path" UNIQUE("tenant","path"),
	CONSTRAINT "secrets_owner" CHECK ("secrets"."owner" in ('managed', 'client'))
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"name" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_kind" CHECK ("tenants"."kind" in ('internal', 'client'))
);
--> statement-breakpoint
ALTER TABLE "grants" ADD CONSTRAINT "grants_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret_aliases" ADD CONSTRAINT "secret_aliases_secret_id_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."secrets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret_versions" ADD CONSTRAINT "secret_versions_secret_id_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."secrets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_tenant_tenants_name_fk" FOREIGN KEY ("tenant") REFERENCES "public"."tenants"("name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_lookup" ON "audit_log" USING btree ("tenant","path","id");--> statement-breakpoint
CREATE INDEX "audit_log_principal" ON "audit_log" USING btree ("principal_id","id");--> statement-breakpoint
CREATE INDEX "secret_versions_sweep" ON "secret_versions" USING btree ("state","pending_expires_at","destroy_after");