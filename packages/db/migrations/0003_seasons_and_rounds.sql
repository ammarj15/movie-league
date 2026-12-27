CREATE TYPE "public"."round_status" AS ENUM('active', 'cancelled', 'finalised');--> statement-breakpoint
CREATE TYPE "public"."season_status" AS ENUM('complete', 'abandoned');--> statement-breakpoint
CREATE TABLE "rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"prompt" text,
	"opens_at" timestamp with time zone NOT NULL,
	"submission_closes_at" timestamp with time zone NOT NULL,
	"voting_opens_at" timestamp with time zone NOT NULL,
	"voting_closes_at" timestamp with time zone NOT NULL,
	"original_submission_deadline" timestamp with time zone NOT NULL,
	"extension_count" integer DEFAULT 0 NOT NULL,
	"status" "round_status" DEFAULT 'active' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"replaces_round_id" uuid,
	CONSTRAINT "rounds_index_per_season" UNIQUE("season_id","index"),
	CONSTRAINT "rounds_index_is_positive" CHECK ("rounds"."index" >= 1),
	CONSTRAINT "rounds_cancelled_at_matches_status" CHECK (("rounds"."status" = 'cancelled') = ("rounds"."cancelled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "rounds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "seasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"league_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"planned_rounds" integer DEFAULT 6 NOT NULL,
	"drop_lowest" boolean DEFAULT true NOT NULL,
	"status" "season_status",
	"settings_locked_at" timestamp with time zone,
	"champion_ids" uuid[] DEFAULT '{}' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "seasons_number_per_league" UNIQUE("league_id","number"),
	CONSTRAINT "seasons_planned_rounds_in_bounds" CHECK ("seasons"."planned_rounds" BETWEEN 4 AND 8),
	CONSTRAINT "seasons_ended_at_matches_status" CHECK (("seasons"."status" IS NULL) = ("seasons"."ended_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "seasons" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_replaces_round_id_rounds_id_fk" FOREIGN KEY ("replaces_round_id") REFERENCES "public"."rounds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seasons" ADD CONSTRAINT "seasons_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rounds_replaces_at_most_once" ON "rounds" USING btree ("replaces_round_id") WHERE "rounds"."replaces_round_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "rounds_season_id_idx" ON "rounds" USING btree ("season_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seasons_one_running_per_league" ON "seasons" USING btree ("league_id") WHERE "seasons"."status" IS NULL;