CREATE TYPE "verification_purpose" AS ENUM('verify_email', 'reset_password', 'change_email');--> statement-breakpoint
CREATE TYPE "user_role" AS ENUM('user', 'admin', 'superadmin');--> statement-breakpoint
CREATE TYPE "user_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "account" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_credential_password_chk" CHECK ("provider_id" <> 'credential' OR "password" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_expires_after_created_chk" CHECK ("expires_at" > "created_at")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"identifier" "verification_purpose" NOT NULL,
	"value" text NOT NULL UNIQUE,
	"target" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verification_target_lower_len_chk" CHECK ("target" IS NULL OR (length("target") <= 255 AND "target" = lower("target"))),
	CONSTRAINT "verification_expires_after_created_chk" CHECK ("expires_at" > "created_at"),
	CONSTRAINT "verification_change_email_target_chk" CHECK ("identifier" <> 'change_email' OR "target" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"image" text,
	"bio" text,
	"role" "user_role" DEFAULT 'user'::"user_role" NOT NULL,
	"status" "user_status" DEFAULT 'active'::"user_status" NOT NULL,
	"email_verified_at" timestamp with time zone,
	"session_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_name_len_chk" CHECK (length(btrim("name")) BETWEEN 1 AND 100),
	CONSTRAINT "user_email_lower_len_chk" CHECK (length("email") <= 255 AND "email" = lower("email")),
	CONSTRAINT "user_image_len_chk" CHECK ("image" IS NULL OR (length("image") <= 2048 AND "image" ~ '^https?://\S+$')),
	CONSTRAINT "user_bio_len_chk" CHECK ("bio" IS NULL OR length("bio") <= 500),
	CONSTRAINT "user_session_version_chk" CHECK ("session_version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_account_idx" ON "account" ("provider_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_user_provider_idx" ON "account" ("user_id","provider_id");--> statement-breakpoint
CREATE INDEX "session_user_id_active_idx" ON "session" ("user_id","created_at","id") WHERE ("revoked_at" is null);--> statement-breakpoint
CREATE INDEX "session_expires_at_idx" ON "session" ("expires_at");--> statement-breakpoint
CREATE INDEX "verification_user_identifier_active_idx" ON "verification" ("user_id","identifier") WHERE ("used_at" is null);--> statement-breakpoint
CREATE INDEX "verification_active_target_idx" ON "verification" ("identifier","target") WHERE ("used_at" is null);--> statement-breakpoint
CREATE INDEX "verification_expires_at_idx" ON "verification" ("expires_at");--> statement-breakpoint
CREATE INDEX "verification_used_at_idx" ON "verification" ("used_at") WHERE ("used_at" is not null);--> statement-breakpoint
CREATE INDEX "user_created_at_id_idx" ON "user" ("created_at","id");--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verification" ADD CONSTRAINT "verification_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;