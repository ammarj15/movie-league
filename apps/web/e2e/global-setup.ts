/**
 * Everything the suite needs, started once.
 *
 * Runs in Playwright's own process, which lives for the whole run -- so the fixture
 * servers started here stay up while the workers execute. The workers are separate
 * processes and cannot see any of it; what they need is written to `stack.json`, which
 * `e2e/support/stack.ts` reads back.
 *
 * This takes a minute or so on a cold cache, nearly all of it `next build`. PLAN.md M10
 * asks for the specs to run "against a real build", and that is the price of one.
 */

import { startStack } from './fixtures/stack'
import { running } from './fixtures/running'

export default async function globalSetup(): Promise<void> {
  running.stack = await startStack()
  console.log(`[e2e] stack up on ${running.stack.info.baseUrl}`)
}
