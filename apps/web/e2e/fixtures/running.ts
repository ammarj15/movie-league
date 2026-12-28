/**
 * The stack that is up, held where both ends of a run can reach it.
 *
 * Playwright runs `globalSetup` and `globalTeardown` in the same process but as two
 * separate modules, so the thing one starts has to be put somewhere the other can find.
 * A mutable binding in a module both import is the whole of it.
 *
 * Not a global on `globalThis`, which would be the same trick with none of the typing
 * and a name anything could collide with.
 */

import type { Stack } from './stack'

export const running: { stack: Stack | null } = { stack: null }
