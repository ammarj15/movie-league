import { PageShell } from '@/app/shell'
import { Bar, HeadingSkeleton, Panel, SkeletonPage } from '@/app/skeleton'

/**
 * The league page, which is the slowest in the app: it resolves the current round --
 * a read that may also materialise a replacement round or finalise one -- and then
 * builds a standings table on top of it.
 *
 * Laid out in the same two columns as the page it stands in for, so the skeleton does
 * not reflow into a different shape the moment the real thing arrives.
 */
export default function LoadingLeague() {
  return (
    <PageShell>
      <SkeletonPage>
        <HeadingSkeleton />

        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start lg:gap-10">
          <div className="flex flex-col gap-8">
            <Panel>
              <Bar className="h-5 w-32" />
              <Bar className="h-4 w-full" />
              <Bar className="h-4 w-3/4" />
              <Bar className="h-12 w-full" />
            </Panel>
            <div className="flex flex-col gap-3">
              <Bar className="h-5 w-40" />
              {[0, 1, 2].map((row) => (
                <Bar key={row} className="h-6 w-full" />
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-8">
            <div className="flex flex-col gap-3">
              <Bar className="h-5 w-24" />
              {[0, 1, 2].map((row) => (
                <Bar key={row} className="h-6 w-full" />
              ))}
            </div>
            <Bar className="h-12 w-full" />
          </div>
        </div>
      </SkeletonPage>
    </PageShell>
  )
}
