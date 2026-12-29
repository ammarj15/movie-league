import { PageShell } from '@/app/shell'
import { Bar, HeadingSkeleton, Panel, SkeletonPage } from '@/app/skeleton'

/**
 * A round, which reads the round, derives its phase, redacts the lineup for this
 * member and may finalise the round on the way past.
 *
 * Two columns, like the page -- and three film cards, because three is the fewest a
 * visible lineup can hold.
 */
export default function LoadingRound() {
  return (
    <PageShell>
      <SkeletonPage>
        <HeadingSkeleton />

        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-2 lg:items-start lg:gap-10">
          <Panel>
            <Bar className="h-4 w-full" />
            <Bar className="h-4 w-2/3" />
          </Panel>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
            {[0, 1, 2].map((film) => (
              <Panel key={film}>
                <div className="flex gap-3">
                  <Bar className="h-24 w-16 shrink-0" />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Bar className="h-5 w-3/4" />
                    <Bar className="h-3 w-1/2" />
                    <Bar className="h-3 w-2/3" />
                  </div>
                </div>
                <Bar className="h-12 w-full" />
              </Panel>
            ))}
          </div>
        </div>
      </SkeletonPage>
    </PageShell>
  )
}
