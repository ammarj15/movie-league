/**
 * The Notifier port.
 *
 * SPEC.md § Notifications: "Email only in v1, through a `Notifier` port so Expo push
 * can be added later without touching league logic." This is that port, and it is
 * deliberately the whole of it -- an interface and the three answers a send can give.
 *
 * It sits beside `Clock` for the same reason `Clock` does: the thing the league rules
 * cannot do for themselves is reach the outside world, so the outside world arrives as
 * an argument. There is no adapter in this package. The Resend one lives in
 * `apps/web/lib/notifier.ts`, where `fetch` and the environment are.
 */

/**
 * One email, rendered.
 *
 * Both bodies, always. `text` is not a fallback nobody reads: it is what a mail client
 * with images off shows, what a spam filter scores, and what a screen reader gets
 * first. A message with only `html` is a message some members receive blank.
 */
export interface EmailMessage {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

/**
 * What came of a send, in the only three flavours the caller can act on differently.
 *
 * - `sent` -- the provider took it. Keep the claimed `notifications` row.
 * - `rejected` -- the provider refused it, and will refuse it identically in five
 *   minutes: a malformed address, a blocked recipient, a quota. Keep the row too, or
 *   the tick retries the same refusal forever.
 * - `unavailable` -- the provider never answered, or answered 5xx. It did not take the
 *   message, so the row is released and the next tick tries again.
 *
 * A boolean would collapse the last two, and the difference between them is the whole
 * question of whether a retry is a second chance or an infinite loop.
 */
export type SendOutcome = 'sent' | 'rejected' | 'unavailable'

export interface Notifier {
  send(message: EmailMessage): Promise<SendOutcome>
}
