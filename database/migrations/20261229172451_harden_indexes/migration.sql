DROP INDEX "media_owner_id_idx";--> statement-breakpoint
CREATE INDEX "refresh_sessions_revoked_at_idx" ON "refresh_sessions" ("revoked_at") WHERE ("revoked_at" is not null);--> statement-breakpoint
CREATE INDEX "verification_tokens_used_at_idx" ON "verification_tokens" ("used_at") WHERE ("used_at" is not null);--> statement-breakpoint
CREATE INDEX "media_owner_id_created_at_idx" ON "media" ("owner_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_idx" ON "users" (lower("email"));--> statement-breakpoint
CREATE INDEX "users_created_at_idx" ON "users" ("created_at");