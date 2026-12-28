-- Moved ahead of the watches table by hand. A foreign key can only reference a
-- unique constraint, and watches_submission_in_round references this one, so
-- drizzle-kit's own ordering -- new table first, altered table last -- fails with
-- "there is no unique constraint matching given keys for referenced table".
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_id_with_round" UNIQUE("id","round_id");--> statement-breakpoint
CREATE TABLE "watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"round_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"reaction" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watches_one_per_member_per_film" UNIQUE("round_id","user_id","submission_id"),
	CONSTRAINT "watches_reaction_not_blank" CHECK (btrim("watches"."reaction") <> '')
);--> statement-breakpoint
ALTER TABLE "watches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "films" ADD COLUMN "top_cast" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "watches" ADD CONSTRAINT "watches_round_id_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watches" ADD CONSTRAINT "watches_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watches" ADD CONSTRAINT "watches_submission_in_round" FOREIGN KEY ("submission_id","round_id") REFERENCES "public"."submissions"("id","round_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "watches_round_user_idx" ON "watches" USING btree ("round_id","user_id");--> statement-breakpoint
-- Hand-added, and the reason this migration was not applied exactly as drizzle-kit
-- wrote it. Every film already cached carries a lead_actor and an empty top_cast, so
-- the CHECK below would reject the table it is being added to. The backfill makes the
-- two columns agree on the one fact they both hold -- TMDB's first billed name -- for
-- rows written before the column existed. A film picked again is re-cached in full.
UPDATE "films" SET "top_cast" = ARRAY["lead_actor"] WHERE "lead_actor" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "films" ADD CONSTRAINT "films_lead_actor_is_top_billed" CHECK ("films"."lead_actor" IS NOT DISTINCT FROM "films"."top_cast"[1]);
