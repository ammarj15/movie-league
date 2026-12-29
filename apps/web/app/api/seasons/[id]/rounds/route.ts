import { validatePrompt } from '@movie-league/core'
import { appendRound, getSeasonLeagueId, RoundError } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import {
  badRequest,
  badRequestFrom,
  conflict,
  created,
  forbidden,
  isUuid,
  notFound,
  readJsonBody,
  stringField,
} from '@/lib/api/respond'
import { resolveSeason, serialiseRound } from '@/lib/api/seasons'
import { effectiveDeadlines, roundPhase } from '@movie-league/core'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * The commissioner adding a round mid-season, up to the hard maximum of 8.
 *
 * `planned_rounds` is a minimum, not a ceiling -- SPEC.md § Season lifecycle. Because
 * exactly one round is ever dropped regardless of length, adding one can never
 * retroactively change how an earlier round was scored.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params
  if (!isUuid(id)) return notFound()

  // The league is reached through the season, so a non-member gets the same 404 they
  // get everywhere else -- before anything about the season is read back to them.
  const leagueId = await getSeasonLeagueId(getDb(), id)
  if (!leagueId) return notFound()

  const resolved = await resolveSeason(leagueId)
  if (!resolved.ok) return resolved.response

  const { actorIsCommissioner, league } = resolved.context
  if (!actorIsCommissioner) return forbidden('Only the commissioner can add a round.')

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  // A prompt is optional here: an added round may be scheduled now and worded later,
  // which is the same state a replacement round starts in.
  const raw = stringField(body, 'prompt')
  let prompt: string | null = null
  if (raw !== null) {
    try {
      // `validatePrompt`, not `validateLeagueName`. The two differ by sixty characters
      // and by what they call the thing in the refusal, and this route had the wrong
      // one: a commissioner wording a round in a sentence was told "league name cannot
      // exceed 60 characters", which names something they were not editing and states
      // a limit SPEC.md never set for prompts. M4 fixed `PATCH /api/rounds/:id` and
      // left the other two callers behind; beta walked into one of them.
      prompt = validatePrompt(raw)
    } catch (error) {
      return badRequestFrom(error)
    }
  }

  try {
    const round = await appendRound(getDb(), id, { prompt, now: now() })
    const state = {
      status: round.status,
      prompt: round.prompt,
      timeZone: league.timeZone,
      times: round,
      submittedAt: [],
      // A round that was created a line ago. Nobody has submitted to it, and the
      // roster size is the league's -- which is what the early close will compare
      // against once it does start taking films.
      activeMembers: league.memberCount,
      ballotsCast: 0,
    }

    return created({
      round: serialiseRound(
        round,
        roundPhase(state, now()),
        effectiveDeadlines(state, now()),
        league.timeZone,
        {
          submissionCount: 0,
          activeMembers: league.memberCount,
          mySubmission: null,
          // An appended round is `scheduled` and holds no films at all. `null` is
          // right here rather than `undefined`: this IS a round response, and the
          // lineup really is being withheld because the phase withholds it. The
          // ballot is null for the same reason -- there is nothing to rank yet.
          lineup: null,
          ballot: null,
        },
      ),
    })
  } catch (error) {
    if (error instanceof RoundError) return conflict('cannot_append', error.message)
    throw error
  }
}
