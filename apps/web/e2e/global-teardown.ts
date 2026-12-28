/**
 * Stop the server and the four fixtures, and take the state directory with them.
 *
 * Runs even when specs failed, which is what it is for: a `next start` left holding
 * port 3300 makes the *next* run fail at `refuseIfPortsAreTaken`, with a message about
 * ports rather than about whatever actually broke.
 */

import { running } from './fixtures/running'

export default async function globalTeardown(): Promise<void> {
  await running.stack?.stop()
  running.stack = null
}
