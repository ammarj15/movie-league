import { skipPenalty } from '@movie-league/core'
import type { MemberResult, RoundResults } from '@/lib/api/results'

/**
 * The round's table, with the arithmetic SPEC.md § Results step 2 asks for by example:
 * *"each score shows its arithmetic: 13 from votes − 4 for 2 skipped films = 9"*.
 *
 * A server component, like the lineup: there is nothing to do here, only to read. It
 * renders what `buildResults` returned and adds no rule of its own -- in particular it
 * does not recompute a score from the awards beside it, which would be a second
 * opinion about a number that is deliberately frozen.
 *
 * Mobile-first, and a table is the wrong shape at 375px: five members with four
 * numbers each is twenty cells across a phone. Each member is a block instead, with
 * the score on the same line as their name and the working underneath.
 */
export function Results({ results }: { results: RoundResults }) {
  // Score order, which is the order a result is read in. `buildResults` returns roster
  // order on purpose, so both are available and neither is baked into the API.
  const ordered = [...results.results].sort(
    (left, right) =>
      right.score - left.score || left.displayName.localeCompare(right.displayName, 'en'),
  )

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">Results</h2>
        <p className="text-sm opacity-70">
          {results.eligibleFilms === 0
            ? 'Nobody had anything to rank.'
            : `First place was worth ${results.eligibleFilms} ${
                results.eligibleFilms === 1 ? 'point' : 'points'
              }, and every film a member skipped took ${skipPenalty} off their own score.`}
        </p>
      </div>

      <ol className="flex flex-col gap-3">
        {ordered.map((member) => (
          <li key={member.userId} className="border-ink/15 rounded-xl border p-4">
            <MemberLine member={member} eligibleFilms={results.eligibleFilms} />
          </li>
        ))}
      </ol>
    </section>
  )
}

function MemberLine({ member, eligibleFilms }: { member: MemberResult; eligibleFilms: number }) {
  const working = workingOut(member, eligibleFilms)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-medium">
          {member.displayName}
          {member.isRoundWinner && (
            <span className="ml-2 text-xs font-normal uppercase tracking-wide opacity-70">
              round win
            </span>
          )}
        </p>
        <p className="text-xl font-semibold tabular-nums">{member.score}</p>
      </div>

      {member.film ? (
        <p className="text-sm opacity-70">
          {member.film.film.title}
          {member.film.film.releaseYear ? ` (${member.film.film.releaseYear})` : ''}
        </p>
      ) : (
        // SPEC.md § Scoring: "No submission | Cannot vote. Scores 0." Said in words
        // rather than left as a 0 with nothing beside it, which reads as a bad month
        // rather than as not having played.
        <p className="text-sm opacity-70">No film this round, so no score.</p>
      )}

      {working !== null && <p className="text-sm">{working}</p>}

      {member.awards.length > 0 && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs opacity-70">
          {member.awards.map((award) => (
            <li key={award.voterId}>
              {award.displayName}{' '}
              {award.rank === null ? 'skipped it' : `put it ${ordinal(award.rank)}`} ·{' '}
              {award.points}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * The sentence SPEC.md writes as "13 from votes − 4 for 2 skipped films = 9".
 *
 * Null for a member with no film in the round: the line above already says they had
 * none, and "0 from votes = 0" beside it would read as a bad month rather than as not
 * having played.
 *
 * The two cases that are not that sentence are the ones worked examples C, E and F
 * exist for, and both would otherwise print arithmetic that does not add up:
 *
 * - a member who **ranked nothing** is forced to 0 *before* the floor, so their real
 *   `points_received` can exceed their penalty and still score 0 -- "3 − 6 = 0" is
 *   accidentally true there, but "7 − 6 = 0" would not be, and both are reachable;
 * - a member whose subtraction goes **negative** is floored, and "3 − 4 = 0" is simply
 *   wrong arithmetic to put on a page.
 */
function workingOut(member: MemberResult, eligibleFilms: number): string | null {
  if (member.film === null) return null

  const votes = `${member.pointsReceived} from votes`
  if (member.filmsSkipped === 0) return `${votes} = ${member.score}.`

  const skipped = `${member.penalty} for ${member.filmsSkipped} skipped film${
    member.filmsSkipped === 1 ? '' : 's'
  }`

  // Skipping every eligible film is exactly "ranked nothing": a ballot that ranks at
  // least one film skips at most E − 1, and a member who never voted skips all E.
  if (member.filmsSkipped === eligibleFilms) {
    return `${votes} − ${skipped}, and 0 for ranking nothing at all.`
  }

  if (member.pointsReceived - member.penalty < 0) {
    return `${votes} − ${skipped}, floored at 0.`
  }

  return `${votes} − ${skipped} = ${member.score}.`
}

const ordinal = (place: number): string => {
  const suffix =
    place % 100 >= 11 && place % 100 <= 13
      ? 'th'
      : ({ 1: 'st', 2: 'nd', 3: 'rd' }[place % 10] ?? 'th')
  return `${place}${suffix}`
}
