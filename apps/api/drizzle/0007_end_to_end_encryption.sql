CREATE TABLE "e2ee_channel_keys" (
	"channel_id" text NOT NULL,
	"epoch" integer NOT NULL,
	"recipient_id" text NOT NULL,
	"recipient_key_version" integer NOT NULL,
	"wrapped" text NOT NULL,
	"wrapper_id" text NOT NULL,
	"wrapper_public_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "e2ee_channel_keys_channel_id_epoch_recipient_id_pk" PRIMARY KEY("channel_id","epoch","recipient_id")
);
--> statement-breakpoint
CREATE TABLE "e2ee_identities" (
	"user_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"backup" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "e2ee_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "e2ee_rotate" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "e2ee_epoch" integer;--> statement-breakpoint
ALTER TABLE "e2ee_channel_keys" ADD CONSTRAINT "e2ee_channel_keys_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_channel_keys" ADD CONSTRAINT "e2ee_channel_keys_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_identities" ADD CONSTRAINT "e2ee_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "e2ee_keys_recipient_idx" ON "e2ee_channel_keys" USING btree ("recipient_id");