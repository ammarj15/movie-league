CREATE TABLE "films" (
	"tmdb_id" integer PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"release_year" integer,
	"runtime" integer,
	"overview" text DEFAULT '' NOT NULL,
	"poster_path" text,
	"backdrop_path" text,
	"director" text,
	"lead_actor" text,
	"collection_id" integer,
	"collection_name" text,
	"trailer_key" text,
	"cached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "films_collection_id_matches_name" CHECK (("films"."collection_id" IS NULL) = ("films"."collection_name" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "films" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"round_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tmdb_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submissions_one_per_member_per_round" UNIQUE("round_id","user_id"),
	CONSTRAINT "submissions_one_film_per_round" UNIQUE("round_id","tmdb_id")
);
--> statement-breakpoint
ALTER TABLE "submissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_round_id_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_tmdb_id_films_tmdb_id_fk" FOREIGN KEY ("tmdb_id") REFERENCES "public"."films"("tmdb_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "submissions_round_created_idx" ON "submissions" USING btree ("round_id","created_at");--> statement-breakpoint
CREATE INDEX "submissions_tmdb_id_idx" ON "submissions" USING btree ("tmdb_id");