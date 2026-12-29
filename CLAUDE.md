# Movie League

Music League for films. 3–5 friends, a monthly prompt, everyone submits a film, the group
watches and ranks them, points go on a season leaderboard.

Read `SPEC.md` for behaviour, `PLAN.md` for the current milestone, `DECISIONS.md` for why
things are the way they are.

## Repo

- `apps/web` — Next.js
- `apps/mobile` — Expo, added later. **Do not create it yet.**
- `packages/core` — league rules and scoring
- `packages/db` — Drizzle tables and queries

Stack: TypeScript, pnpm monorepo, Next.js on Vercel, Supabase (Postgres + auth), Drizzle,
TMDB, Resend.

## Architecture rules

- **League logic lives in `packages/core`** — rounds, deadlines, voting, scoring. No React,
  no Next, no database, no `new Date()`. Time arrives through a `Clock` port.
- **The web app calls an API that a mobile app could also call.** No league logic in route
  handlers or components.
- **All data access goes through our API**, which checks league membership on every request.
  RLS is enabled on every table with no permissive policies. The browser cannot reach the
  database. The service-role key never leaves the server.
- **TMDB calls are proxied server-side.** The key never reaches the browser. Follow TMDB's
  current attribution terms.
- **Round phase is derived**, never stored — a pure function of `(prompt presence, deadlines,
  submissions ordered by created_at, now)`. Timestamps, not a count: the extension rule needs
  to know when the third film arrived. The scheduler only persists what is already derivable.
- **Finalised rounds are immutable.** `round_results` is written once. Recomputing a finalised
  round is a bug.
- **Scoring values live in config**, not scattered through the code: league size, points,
  skip penalty, floor, season length, phase durations.
- **Secrets are never committed.** Never ask the user to paste a key into chat — name the env
  file and the variable (see `SETUP.md`).

## Scoring invariants

These are tested, and must not regress:

1. A **ranked** film never *receives* less than a skipped one from the same voter. The
   predicate is ranked-vs-skipped, NOT watched-vs-skipped: a film you watched but left off
   your ballot is a skip. Note it is often *more* — "a skip is worth the same as last place"
   is only true on a full ballot.
2. Ranking a film never lowers the voter's own score.
3. A member who ranked ≥1 film never scores below a no-show. They can tie one at 0.

Round score is `max(0, points − 2 × skips)`, with "no submission" and "ranked nothing" forced
to 0 before the floor applies. A round where everyone scores 0 has no winner.

**Known and accepted:** measured as a margin against one rival, skipping sometimes beats
ranking, when the skipper is already pinned at 0. No penalty value removes it; penalty 2
minimises it. Don't "fix" this — see DECISIONS.md. If `skipped = 1` or `penalty = 2` changes,
re-run the search varying **every** voter's ballot, not just one — exhaustive at 3 and 4 films,
sampled at 5 (the full space there is 1.16 billion).

Submitter identity and reactions are hidden until a round **finalises** — not merely until
voting closes. That is a **security property**, not a UX flourish: it's what prevents
strategic down-ranking of the leader. Test it at the API level, on raw JSON.

## Verification

- **A milestone isn't done until it's been run and proven.** Test output for logic,
  screenshots for anything visual. Never claim something works without having run it.
- `pnpm verify` runs typecheck, lint, and all tests. It must pass before every commit, and
  GitHub runs it on every PR.
- `packages/core`: **tests first.** The worked examples in `SPEC.md` are the fixtures.
- API tests must cover: non-members cannot read or change league data (404, not 403), and
  submitters stay hidden in responses until the round finalises.
- Playwright covers sign in, create a league, submit, vote, see results.
- The clock is controllable in tests, so a full season runs in seconds.
- **Never delete, skip, or weaken a test to make it pass.** If a test looks wrong, stop and ask.
- Before the user reviews a milestone, have a fresh read-only subagent check the changes
  against `SPEC.md` and report gaps.

## Pushing and pull requests

You may push branches and open PRs yourself, without asking each time. The standing
conditions, all of which must hold first:

- `pnpm verify` green, and Playwright green when the change touches anything a browser
  renders. Pasted output, not "should pass".
- A fresh read-only subagent has reviewed the diff against `SPEC.md` and its findings have
  been fixed or explicitly recorded as accepted.
- `SPEC.md`, `PLAN.md` and `DECISIONS.md` updated where the change makes them wrong.
- **Never push to `main`.** Branch, push, open a PR, and let CI and the user merge it.

Two things still need asking, because neither is undone by closing a PR:

- **Applying a migration to the live database.** Say what the migration does and what
  breaks if code and schema land out of order.
- **Anything that mails real people, rotates a credential, or changes a deployment
  setting.**

If a condition above cannot be met, push nothing and say which one and why.

## Working style

- Keep `DECISIONS.md` current: each major choice, the alternatives, the tradeoffs, and
  anything we got wrong and had to fix. The mistakes section is the valuable part.
- Mobile-first. Every page works at 375px before it's considered done.
- Challenge choices that look wrong, including the user's. Check current docs rather than
  relying on memory — several platform limits in this project contradicted assumptions.

## Learning

The user is using this project to prepare for interviews.

After each milestone: briefly explain the key parts, then ask **3 interview-style questions,
one at a time**, waiting for each answer. Be honest when an answer is weak — say what was
missing rather than affirming it.
