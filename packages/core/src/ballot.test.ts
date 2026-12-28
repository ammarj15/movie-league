import { describe, expect, it } from 'vitest'
import {
  ballotCost,
  canSubmitBallot,
  validateBallot,
  type BallotInput,
  type RankedFilm,
} from './ballot'
import { scoreRound, type Submission } from './scoring'
import { skipPenalty } from './config'
import type { RoundPhase } from './round'

/**
 * SPEC.md § Vote, and the five rejections PLAN.md M7 names: ranking your own film,
 * ranking a film from another round, duplicate ranks, voting without having submitted,
 * and voting after the deadline.
 *
 * The sixth is not in that list and is argued in DECISIONS.md: a ballot that ranks
 * **nothing** is refused. An empty ballot writes no `votes` rows, so it is
 * indistinguishable from never having voted -- and "every eligible voter has balloted"
 * is the condition the round ends on. It also buys the member nothing: SPEC.md
 * § Scoring scores "submitted but ranked nothing" at 0 either way.
 */
const ada = 'member-ada'
const grace = 'member-grace'
const alan = 'member-alan'

/** Three films, one each. `s-ada` is Ada's own pick and she may never rank it. */
const submissions: readonly Submission[] = [
  { id: 's-ada', userId: ada },
  { id: 's-grace', userId: grace },
  { id: 's-alan', userId: alan },
]

const ranked = (...ids: string[]): RankedFilm[] =>
  ids.map((submissionId, index) => ({ submissionId, rank: index + 1 }))

const ballot = (overrides: Partial<BallotInput> = {}): BallotInput => ({
  voterId: ada,
  ranked: ranked('s-grace', 's-alan'),
  submissions,
  alreadyVoted: false,
  phase: 'voting',
  ...overrides,
})

const phases: readonly RoundPhase[] = [
  'scheduled',
  'submitting',
  'watching',
  'voting',
  'awaiting_finalisation',
  'finalised',
  'cancelled',
  'expired',
]

describe('when a ballot may be cast at all', () => {
  it('is only while voting is open', () => {
    expect(phases.filter(canSubmitBallot)).toEqual(['voting'])
  })

  it('refuses one the instant the voting deadline passes', () => {
    // `awaiting_finalisation` is "voting closed, results not yet written". A ballot
    // arriving in that window would be scored by a finalisation that may already have
    // read the votes table, and SPEC.md § Vote makes a ballot final precisely so that
    // "everyone has voted" has an answer.
    const decision = validateBallot(ballot({ phase: 'awaiting_finalisation' }))
    expect(decision).toEqual({ allowed: false, refusal: 'not_voting' })
  })

  it('refuses one before voting opens, while the films are still being watched', () => {
    expect(validateBallot(ballot({ phase: 'watching' }))).toEqual({
      allowed: false,
      refusal: 'not_voting',
    })
  })
})

describe('a well-formed ballot', () => {
  it('becomes the ordered ranking scoring takes, best first', () => {
    const decision = validateBallot(ballot({ ranked: ranked('s-alan', 's-grace') }))

    expect(decision.allowed).toBe(true)
    if (!decision.allowed) return
    expect(decision.ranking).toEqual(['s-alan', 's-grace'])
  })

  it('reads the ranks, not the order they arrived in', () => {
    // The client sends an array; the ranks are what it means. A list arriving in a
    // different order than its own numbers must be scored by the numbers, or a client
    // bug silently reverses somebody's ballot.
    const decision = validateBallot(
      ballot({
        ranked: [
          { submissionId: 's-alan', rank: 2 },
          { submissionId: 's-grace', rank: 1 },
        ],
      }),
    )

    expect(decision.allowed).toBe(true)
    if (!decision.allowed) return
    expect(decision.ranking).toEqual(['s-grace', 's-alan'])
  })

  it('allows a partial ballot, which is what a skip is', () => {
    const decision = validateBallot(ballot({ ranked: ranked('s-grace') }))

    expect(decision.allowed).toBe(true)
    if (!decision.allowed) return
    expect(decision.ranking).toEqual(['s-grace'])
    expect(decision.cost.skipped).toBe(1)
  })

  it('says nothing about whether the films were watched', () => {
    // SPEC.md § Edge cases: "Member ranks a film they never marked watched -- allowed;
    // prompts for the reaction inline." The prompt is the UI's job and the watch is a
    // separate write; nothing here may refuse the ballot over it.
    expect(validateBallot(ballot()).allowed).toBe(true)
  })
})

describe('the five rejections', () => {
  it('refuses a voter ranking their own film', () => {
    expect(validateBallot(ballot({ ranked: ranked('s-grace', 's-ada') }))).toEqual({
      allowed: false,
      refusal: 'own_film',
    })
  })

  it('refuses a film that is not in this round', () => {
    expect(validateBallot(ballot({ ranked: ranked('s-grace', 's-from-round-2') }))).toEqual({
      allowed: false,
      refusal: 'not_in_round',
    })
  })

  it('refuses the same film twice, whatever ranks it was given', () => {
    expect(
      validateBallot(
        ballot({
          ranked: [
            { submissionId: 's-grace', rank: 1 },
            { submissionId: 's-grace', rank: 2 },
          ],
        }),
      ),
    ).toEqual({ allowed: false, refusal: 'duplicate_film' })
  })

  it('refuses two films sharing one rank', () => {
    expect(
      validateBallot(
        ballot({
          ranked: [
            { submissionId: 's-grace', rank: 1 },
            { submissionId: 's-alan', rank: 1 },
          ],
        }),
      ),
    ).toEqual({ allowed: false, refusal: 'duplicate_rank' })
  })

  it('refuses a gap in the ranks', () => {
    // SPEC.md § Edge cases: "Ballot submitted with non-contiguous ranks -- rejected at
    // the API. Ranks must be 1..k with no gaps." A ballot of {1,3} is ambiguous: it
    // could mean "second place left empty" or "two films ranked", and scoring awards
    // `E - rank + 1`, so the two answers differ.
    expect(
      validateBallot(
        ballot({
          ranked: [
            { submissionId: 's-grace', rank: 1 },
            { submissionId: 's-alan', rank: 3 },
          ],
        }),
      ),
    ).toEqual({ allowed: false, refusal: 'ranks_not_contiguous' })
  })

  it('refuses ranks that do not start at 1', () => {
    expect(
      validateBallot(
        ballot({
          ranked: [
            { submissionId: 's-grace', rank: 2 },
            { submissionId: 's-alan', rank: 3 },
          ],
        }),
      ),
    ).toEqual({ allowed: false, refusal: 'ranks_not_contiguous' })
  })

  it('refuses a rank that is not a whole number', () => {
    // 1.5 is how a client inserts a film "between" two others without renumbering.
    // `votes.rank` is an integer column; letting this through would be a 500.
    expect(validateBallot(ballot({ ranked: [{ submissionId: 's-grace', rank: 1.5 }] }))).toEqual({
      allowed: false,
      refusal: 'ranks_not_contiguous',
    })
  })

  it('refuses a voter who never submitted a film', () => {
    // SPEC.md § Scoring: "No submission -- cannot vote. Scores 0." An eligible voter is
    // a member with a submission in this round, which is also why the round does not
    // wait for anybody else.
    expect(validateBallot(ballot({ voterId: 'member-who-never-picked' }))).toEqual({
      allowed: false,
      refusal: 'no_submission',
    })
  })

  it('refuses a second ballot, because the first was final', () => {
    // SPEC.md § Vote step 4, and DECISIONS.md: "Making ballots final is what makes
    // automatic advancement safe." A second PUT is a rejection, not an update.
    expect(validateBallot(ballot({ alreadyVoted: true }))).toEqual({
      allowed: false,
      refusal: 'already_voted',
    })
  })

  it('refuses a ballot that ranks nothing', () => {
    expect(validateBallot(ballot({ ranked: [] }))).toEqual({
      allowed: false,
      refusal: 'ranked_nothing',
    })
  })
})

describe('the order the refusals are decided in', () => {
  it('answers "you have already voted" before anything about the ballot', () => {
    // A member whose ballot is in cannot be asked to fix it -- there is nothing to fix.
    // Reporting a malformed ranking first would invite them to correct and resend
    // something that was never going to be stored.
    expect(
      validateBallot(ballot({ alreadyVoted: true, ranked: ranked('s-grace', 's-ada') })),
    ).toEqual({ allowed: false, refusal: 'already_voted' })
  })

  it('answers "voting is not open" before "you have already voted"', () => {
    expect(validateBallot(ballot({ phase: 'finalised', alreadyVoted: true }))).toEqual({
      allowed: false,
      refusal: 'not_voting',
    })
  })

  it('answers "you did not submit" before anything about the ballot', () => {
    expect(
      validateBallot(ballot({ voterId: 'member-who-never-picked', ranked: ranked('s-nope') })),
    ).toEqual({ allowed: false, refusal: 'no_submission' })
  })
})

describe('the cost of skipping, which has to be on screen before the button', () => {
  /**
   * SPEC.md § Vote step 3, and the reason it is load-bearing rather than a courtesy:
   * a ballot cannot be revised, so the skip cost is the last thing a member sees
   * before a decision they cannot take back.
   */
  it('counts the films left off the ballot, and what they cost', () => {
    const cost = ballotCost(4, 1)

    expect(cost).toEqual({ eligibleFilms: 4, ranked: 1, skipped: 3, penalty: 3 * skipPenalty })
  })

  it('costs nothing at all when every film is ranked', () => {
    expect(ballotCost(4, 4)).toEqual({ eligibleFilms: 4, ranked: 4, skipped: 0, penalty: 0 })
  })

  it('agrees with what scoring will actually charge', () => {
    // The number shown beside the button and the number `scoreRound` subtracts are the
    // same number. They are computed by different functions, and this is the test that
    // keeps them from drifting -- a warning that under-states the cost is worse than
    // no warning.
    const five: readonly Submission[] = [
      { id: 's1', userId: 'a' },
      { id: 's2', userId: 'b' },
      { id: 's3', userId: 'c' },
      { id: 's4', userId: 'd' },
      { id: 's5', userId: 'e' },
    ]
    const shown = ballotCost(five.length - 1, 2)

    const scored = scoreRound({
      members: ['a', 'b', 'c', 'd', 'e'],
      submissions: five,
      ballots: [{ voterId: 'a', ranking: ['s2', 's3'] }],
    })
    const ada = scored.results.find((row) => row.userId === 'a')!

    expect(shown.eligibleFilms).toBe(scored.eligibleFilms)
    expect(shown.skipped).toBe(ada.filmsSkipped)
    expect(shown.penalty).toBe(ada.penalty)
  })

  it('is reported on an accepted ballot, so the route need not recompute it', () => {
    const decision = validateBallot(ballot({ ranked: ranked('s-grace') }))

    expect(decision.allowed).toBe(true)
    if (!decision.allowed) return
    expect(decision.cost).toEqual({
      eligibleFilms: 2,
      ranked: 1,
      skipped: 1,
      penalty: skipPenalty,
    })
  })
})
