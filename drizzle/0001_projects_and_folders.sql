CREATE TABLE "folders" (
	"tenant" text NOT NULL,
	"path" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folders_tenant_path_pk" PRIMARY KEY("tenant","path")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_tenant_tenants_name_fk" FOREIGN KEY ("tenant") REFERENCES "public"."tenants"("name") ON DELETE no action ON UPDATE no action;