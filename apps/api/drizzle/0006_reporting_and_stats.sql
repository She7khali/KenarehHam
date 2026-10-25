CREATE TABLE "stat_days" (
	"day" text PRIMARY KEY NOT NULL,
	"accounts" integer DEFAULT 0 NOT NULL,
	"servers" integer DEFAULT 0 NOT NULL,
	"db_bytes" bigint,
	"file_bytes" bigint DEFAULT 0 NOT NULL,
	"files" integer DEFAULT 0 NOT NULL,
	"peak_online" integer DEFAULT 0 NOT NULL,
	"peak_voice" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reports" ALTER COLUMN "channel_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ALTER COLUMN "message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "target_type" text DEFAULT 'message' NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "category" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reports_one_open_user" ON "reports" USING btree ("reporter_id","author_id") WHERE "reports"."target_type" = 'user' and "reports"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "reports_one_open_server" ON "reports" USING btree ("reporter_id","server_id") WHERE "reports"."target_type" = 'server' and "reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "reports_author_idx" ON "reports" USING btree ("author_id","id");--> statement-breakpoint
CREATE INDEX "reports_reporter_idx" ON "reports" USING btree ("reporter_id","id");