import Link from 'next/link';
import { redirect } from 'next/navigation';

import { StaffPage } from '@/components/StaffPage';
import { TakeCase } from '@/components/TakeCase';
import { buttonStyles, Card, Problem, Tag } from '@/components/ui';
import { needsStepUp } from '@/lib/access/errors';
import { caseNumber, dueIn, filterOf, matches, reasonOf, STATUSES, type Filter } from '@/lib/cases';
import { when } from '@/lib/evidence';
import { staffClient } from '@/lib/supabase/server';

const URGENCY = { all: 'Any urgency', urgent: 'Urgent only' };
const STATUS = { all: 'All open', free: 'Not taken', mine: 'Mine' };

function Choice({
  filter,
  change,
  on,
  label,
}: {
  filter: Filter;
  change: Partial<Filter>;
  on: boolean;
  label: string;
}) {
  return (
    <Link
      href={{ pathname: '/queue', query: { ...filter, ...change } }}
      prefetch={false}
      aria-current={on ? 'true' : undefined}
      className={`rounded-full px-4 py-2 text-[13.5px]/[18px] ${on ? 'bg-brand text-onbrand' : 'bg-raise shadow-pill hover:bg-surf'}`}
    >
      {label}
    </Link>
  );
}

export default async function Queue({ searchParams }: PageProps<'/queue'>) {
  const filter = filterOf(await searchParams);
  const supabase = await staffClient();
  // Only what this reviewer may take or already holds, urgent first, as the database orders it.
  const { data, error } = await supabase.rpc('case_queue');
  if (error && needsStepUp(error.message)) redirect('/login');
  const rows = (data ?? []).filter((row) => matches(row, filter));
  const urgent = (data ?? []).filter((row) => row.urgency === 'urgent').length;

  return (
    <StaffPage>
      <h1 className="font-head text-[28px]/[32px] font-medium tracking-[-0.98px]">Review queue</h1>
      {error ? (
        <div className="mt-6 max-w-[520px]">
          <Problem>
            {error.message === 'NOT_ALLOWED'
              ? 'Your role has no cases to review here.'
              : 'We couldn’t load the queue right now. Please try again.'}
          </Problem>
        </div>
      ) : (
        <>
          <p className="mt-1 text-muted">
            {data.length} open, {urgent} urgent
          </p>
          <nav aria-label="Filter the queue" className="mt-6 flex flex-wrap items-center gap-2">
            {(['all', 'urgent'] as const).map((urgency) => (
              <Choice
                key={urgency}
                filter={filter}
                change={{ urgency }}
                on={filter.urgency === urgency}
                label={URGENCY[urgency]}
              />
            ))}
            <span aria-hidden className="mx-2 h-6 w-px bg-line" />
            {(['all', 'free', 'mine'] as const).map((status) => (
              <Choice
                key={status}
                filter={filter}
                change={{ status }}
                on={filter.status === status}
                label={STATUS[status]}
              />
            ))}
          </nav>
          {rows.length === 0 ? (
            <Card className="mt-6 text-center">
              <p className="font-head text-[16px]/[22px] font-medium">Nothing to review</p>
              <p className="mt-1 text-muted">
                {data.length === 0
                  ? 'There are no open cases.'
                  : 'No open case matches these filters.'}
              </p>
            </Card>
          ) : (
            <Card className="mt-6 px-0 py-2">
              <table className="w-full text-left">
                <thead className="text-[12.5px]/[16px] text-muted">
                  <tr>
                    {['Case', 'Reason', 'Status', 'Received', 'Due'].map((name) => (
                      <th key={name} scope="col" className="px-6 py-3 font-normal">
                        {name}
                      </th>
                    ))}
                    <th scope="col" className="px-6 py-3">
                      <span className="sr-only">Action</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const due = dueIn(row.sla_due_at);
                    return (
                      <tr key={row.id} className="border-t border-line">
                        <th
                          id={`case-${row.id}`}
                          scope="row"
                          className="px-6 py-4 font-normal text-muted tabular-nums"
                        >
                          {caseNumber(row.id)}
                        </th>
                        <td className="px-6 py-4">
                          <span className="flex items-center gap-3 font-medium">
                            {reasonOf(row.reason)}
                            {row.urgency === 'urgent' && <Tag urgent>Urgent</Tag>}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          {STATUSES[row.status]}
                          {row.assigned_to_me && ', yours'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">{when(row.created_at)}</td>
                        <td
                          className={`px-6 py-4 whitespace-nowrap ${due.late ? 'font-medium text-brandink' : ''}`}
                        >
                          {due.text}
                        </td>
                        <td className="px-6 py-3 text-right">
                          {row.assigned_to_me ? (
                            // Opening a case is written to the audit log, so it is never fetched ahead.
                            <Link
                              href={`/cases/${row.id}`}
                              prefetch={false}
                              aria-describedby={`case-${row.id}`}
                              className={buttonStyles.quiet}
                            >
                              Open case
                            </Link>
                          ) : (
                            <TakeCase id={row.id} describedBy={`case-${row.id}`} />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}
    </StaffPage>
  );
}
