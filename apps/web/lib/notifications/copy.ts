/**
 * What each of the eleven notifications actually says.
 *
 * Product copy, deliberately not in `packages/core`. It carries a site URL, it renders
 * HTML, and it is the one part of a notification that a designer would change without
 * changing a rule. What is *due*, and to whom, is `dueNotifications` in core; this
 * turns one of its answers into an email.
 *
 * **Dates are rendered in the LEAGUE's zone, named.** SPEC.md § Durations says a
 * deadline is "displayed to each member in their own local time", and a page can do
 * that because a browser knows where it is. An email cannot: the server renders it
 * once, hours before anybody opens it, with no way to ask. The league's zone is the
 * one every deadline was generated in, so it is the honest answer -- and it is named
 * beside the time rather than left implicit, because a member reading "8:00 pm" from
 * two zones over would otherwise read it as their own.
 */

import type { DueNotification, RoundSchedule } from '@movie-league/core'
import type { SubjectLabel } from '@movie-league/db'

export interface CopyContext {
  readonly siteUrl: string
  readonly leagueId: string
  readonly leagueName: string
  readonly timeZone: string
  /** Index and prompt for every round, and the number for every season, it may name. */
  readonly labels: ReadonlyMap<string, SubjectLabel>
  /** The current round's **effective** deadlines. Null when the league has no round. */
  readonly schedule: RoundSchedule | null
}

export interface RenderedEmail {
  readonly subject: string
  readonly text: string
  readonly html: string
}

/**
 * HTML-escape. Every value interpolated into the markup below goes through it.
 *
 * League names and prompts are member-written, and an email is rendered on the server
 * and read in a client we do not control -- this is the only place in the app where
 * one member's text reaches another's screen without React escaping it first.
 */
const escape = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/**
 * `Thu 7 Jan, 8:00 pm Eastern Standard Time`, in the league's own zone.
 *
 * A fixed locale, unlike `formatLocal` in the round panel -- which passes `undefined`
 * because a browser knows the reader's locale and a server rendering an email does
 * not. The zone name is the part that cannot be left off: the same deadline reaches
 * five members, and without it a reader two zones over has no way to know whose 8 pm
 * this is.
 *
 * `'long'` rather than `'short'`, which is a trap here. A short zone name is rendered
 * in the LOCALE's terms, so `en-GB` calls New York "GMT-5" and `en-US` calls London
 * "GMT+1" -- each knows the abbreviations of its own region and falls back to an
 * offset for everywhere else. The long name is spelt out in full for every zone.
 */
const when = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'long',
    timeZone,
  }).format(instant)

/** The three deadline names, as `deadline_extended`'s occurrence spells them. */
const deadlineNames: Record<string, string> = {
  submissionCloses: 'the submission deadline',
  votingOpens: 'the date voting opens',
  votingCloses: 'the voting deadline',
}

interface Body {
  readonly subject: string
  /** The sentences, in order. Rendered as paragraphs in HTML and as lines in text. */
  readonly lines: readonly string[]
  readonly action: { readonly label: string; readonly path: string }
}

/**
 * The body for one due notification.
 *
 * Returns null when the context cannot support it -- a subject whose label was not
 * read, or a deadline-shaped email with no schedule. The tick drops those rather than
 * sending "Round undefined is open", which is the failure mode worth designing for: a
 * missing label is a bug in the read, and an email is where a bug becomes permanent.
 */
function bodyFor(due: DueNotification, context: CopyContext): Body | null {
  const label = context.labels.get(due.subjectId)
  if (!label) return null

  const league = context.leagueName
  const roundPath = `/rounds/${due.subjectId}`
  const leaguePath = `/leagues/${context.leagueId}`
  const round = `Round ${label.number}`
  const prompt = label.prompt
  const schedule = context.schedule
  const zone = context.timeZone

  switch (due.kind) {
    case 'round_opened':
      if (!schedule) return null
      return {
        subject: `${round} is open — ${league}`,
        lines: [
          prompt === null
            ? `${round} of ${league} is open for submissions.`
            : `${round} of ${league} is open. The prompt is: ${prompt}`,
          `Pick your film by ${when(schedule.submissionCloses, zone)}.`,
        ],
        action: { label: 'Pick a film', path: roundPath },
      }

    case 'submission_48h':
      if (!schedule) return null
      return {
        subject: `48 hours to pick a film — ${round}`,
        lines: [
          `You haven't submitted a film for ${round} of ${league} yet.`,
          `Submissions close ${when(schedule.submissionCloses, zone)}.`,
        ],
        action: { label: 'Pick a film', path: roundPath },
      }

    case 'round_extended':
      if (!schedule) return null
      return {
        subject: `${round} needs more films — ${league}`,
        lines: [
          `${round} doesn't have enough films yet, so the deadline has moved.`,
          `Submissions now close ${when(schedule.submissionCloses, zone)}.`,
          'A round needs three films to go ahead.',
        ],
        action: { label: 'Pick a film', path: roundPath },
      }

    case 'deadline_extended': {
      const separator = due.occurrence.indexOf(':')
      const name = deadlineNames[due.occurrence.slice(0, separator)]
      const moved = new Date(due.occurrence.slice(separator + 1))
      if (name === undefined || Number.isNaN(moved.getTime())) return null
      return {
        subject: `A deadline moved in ${round} — ${league}`,
        lines: [
          `The commissioner of ${league} has pushed out ${name} for ${round}.`,
          `It is now ${when(moved, zone)}.`,
        ],
        action: { label: 'Open the round', path: roundPath },
      }
    }

    case 'lineup_revealed':
      if (!schedule) return null
      return {
        subject: `${round}: the lineup is out — ${league}`,
        lines: [
          `Submissions for ${round} have closed and the films are up. Who picked what stays hidden until the round finalises.`,
          `Watch them and leave a line about each one. Voting opens ${when(schedule.votingOpens, zone)}.`,
        ],
        action: { label: 'See the lineup', path: roundPath },
      }

    case 'voting_opened':
      if (!schedule) return null
      return {
        subject: `${round}: voting is open — ${league}`,
        lines: [
          `Voting is open for ${round} of ${league}.`,
          `Rank the films you watched by ${when(schedule.votingCloses, zone)}. Leaving one off costs you two points, and a ballot is final once you send it.`,
        ],
        action: { label: 'Vote', path: roundPath },
      }

    case 'voting_48h':
      if (!schedule) return null
      return {
        subject: `48 hours to vote — ${round}`,
        lines: [
          `You haven't voted in ${round} of ${league} yet.`,
          `Voting closes ${when(schedule.votingCloses, zone)}.`,
        ],
        action: { label: 'Vote', path: roundPath },
      }

    case 'results_published':
      return {
        subject: `${round} results are in — ${league}`,
        lines: [
          `${round} of ${league} has finalised. Scores are frozen, and who picked what is no longer a secret.`,
          'Every reaction is up too.',
        ],
        action: { label: 'See the results', path: roundPath },
      }

    // Deliberately says only what is true of BOTH ways a round ends here. The earlier
    // wording was "never reached three films", which is the expiry case -- and
    // `canCancelRound` lets the commissioner cancel throughout `submitting`, including
    // a round that already has three films and is waiting on a fourth member. M9's
    // pre-review rendered that email and it told the whole league something false.
    case 'round_cancelled':
      return {
        subject: `${round} is over — ${league}`,
        lines: [
          `${round} of ${league} ended without being played, so it does not count toward the season.`,
          'A replacement round has been added to the end of the season.',
        ],
        action: { label: 'Open the league', path: leaguePath },
      }

    case 'prompt_needed':
      return {
        subject: `${round} needs a prompt — ${league}`,
        lines: [
          `${league} is waiting on you. ${round} cannot open until it has a prompt.`,
          'Nobody can submit a film until you set one, and this is a daily reminder until you do.',
        ],
        action: { label: 'Set the prompt', path: roundPath },
      }

    // No sentence about drop-lowest. It is a per-season choice this function cannot
    // see, so the line that was here asserted a rule that had not been applied to half
    // the leagues reading it -- and a scoring rule explained in an email is a scoring
    // rule that will be wrong the day it changes. The standings page states it, next to
    // the table it was applied to.
    case 'season_ended':
      return {
        subject: `Season ${label.number}: final standings — ${league}`,
        lines: [
          `Season ${label.number} of ${league} is over and the final table is up.`,
          'Scores are frozen, and so is whoever came out on top.',
        ],
        action: { label: 'See the standings', path: `${leaguePath}/seasons` },
      }
  }
}

/**
 * One due notification, as an email.
 *
 * Both bodies are built from the same sentences, so the plain-text version can never
 * drift into being a worse description of the same thing -- it is the same description.
 */
export function renderNotification(
  due: DueNotification,
  context: CopyContext,
): RenderedEmail | null {
  const body = bodyFor(due, context)
  if (!body) return null

  const href = `${context.siteUrl.replace(/\/$/u, '')}${body.action.path}`
  const text = [...body.lines, `${body.action.label}: ${href}`].join('\n\n')

  // Inline styles and a single column, because an email client is not a browser: there
  // is no stylesheet, no cascade worth relying on, and the window may be 320px wide.
  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#111;max-width:34rem;margin:0 auto;padding:1.5rem">',
    ...body.lines.map((line) => `<p style="margin:0 0 1rem">${escape(line)}</p>`),
    `<p style="margin:1.5rem 0 0"><a href="${escape(href)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:0.75rem 1.25rem;border-radius:0.5rem">${escape(body.action.label)}</a></p>`,
    `<p style="margin:2rem 0 0;font-size:0.8125rem;color:#666">${escape(context.leagueName)} on Movie League</p>`,
    '</div>',
  ].join('')

  return { subject: body.subject, text, html }
}
