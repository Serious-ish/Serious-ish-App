import Link from 'next/link';
import { redirect } from 'next/navigation';

import { StaffPage } from '@/components/StaffPage';
import { TakeCase } from '@/components/TakeCase';
import { Card, Problem, Tag } from '@/components/ui';
import { caseMessage, needsStepUp } from '@/lib/access/errors';
import { isId } from '@/lib/access/session';
import { caseNumber, dueIn, reasonOf, STATUSES } from '@/lib/cases';
import { caseOf, when, type Evidence } from '@/lib/evidence';
import { staffClient } from '@/lib/supabase/server';

const TITLES = {
  profile: 'Reported profile',
  event: 'Reported event',
  messages: 'Reported message',
  unreadable: 'Saved evidence',
};

function Lines({ lines }: { lines: [string, string][] }) {
  return (
    <dl className="flex flex-col gap-4">
      {lines.map(([name, value], i) => (
        <div key={i}>
          <dt className="text-[12.5px]/[16px] text-muted">{name}</dt>
          <dd className="mt-1 break-words whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Piece({ item }: { item: Evidence }) {
  return (
    <Card>
      <h2 className="mb-4 font-head text-[16px]/[19.2px] font-medium tracking-[-0.24px]">
        {TITLES[item.kind]}
      </h2>
      {item.kind === 'messages' ? (
        <>
          <p className="mb-4 text-[13px]/[19.5px] text-muted">
            The reported message and up to ten around it. The rest of the chat is not shown.
          </p>
          <ol className="flex flex-col gap-3">
            {item.messages.map((m, i) => (
              <li
                key={i}
                className={`max-w-[80%] rounded-2xl px-4 py-3 ${m.fromReported ? 'self-start' : 'self-end'} ${
                  m.reported ? 'border-[1.5px] border-brand bg-surf' : 'bg-elev'
                }`}
              >
                <p className="flex items-center gap-2 text-[12.5px]/[16px] text-muted">
                  {m.fromReported ? 'Reported member' : 'Other member'}
                  {m.sentAt && `, ${when(m.sentAt)}`}
                  {m.reported && <Tag urgent>Reported</Tag>}
                </p>
                <p className="mt-1 break-words whitespace-pre-wrap">{m.body}</p>
              </li>
            ))}
          </ol>
        </>
      ) : item.kind === 'unreadable' ? (
        <p className="text-muted">This piece of evidence can’t be shown.</p>
      ) : (
        <Lines lines={item.lines} />
      )}
    </Card>
  );
}

export default async function CasePage({ params }: PageProps<'/cases/[id]'>) {
  const { id } = await params;
  const supabase = await staffClient();
  // The database writes the audit entry first and returns nothing if it cannot (R06). Each load of
  // this page is one view.
  const { data, error } = isId(id)
    ? await supabase.rpc('case_for_review', { p_report: id })
    : { data: null, error: { message: 'NOT_AVAILABLE' } };
  if (error && needsStepUp(error.message))
    redirect(`/login?next=${encodeURIComponent(`/cases/${id}`)}`);

  // Refused because it is not theirs. If nobody has it, they can take it.
  let free = false;
  if (error?.message === 'CASE_ASSIGNED_ELSEWHERE') {
    const { data: queue } = await supabase.rpc('case_queue');
    free = (queue ?? []).some((row) => row.id === id && !row.assigned_to_me);
  }

  const back = (
    <Link
      href="/queue"
      prefetch={false}
      className="text-[14.5px]/[18px] font-medium text-muted hover:text-ink"
    >
      ← Back to the queue
    </Link>
  );
  if (error) {
    return (
      <StaffPage>
        {back}
        <Card className="mt-6 flex max-w-[520px] flex-col items-start gap-4">
          {free ? (
            <>
              <p>Nobody has taken this case yet. Take it to see what was reported.</p>
              <TakeCase id={id} />
            </>
          ) : (
            <Problem>{caseMessage(error.message)}</Problem>
          )}
        </Card>
      </StaffPage>
    );
  }

  const c = caseOf(data);
  const due = dueIn(c.dueAt);
  return (
    <StaffPage>
      {back}
      <div className="mt-6 flex items-center gap-4">
        <h1 className="font-head text-[28px]/[32px] font-medium tracking-[-0.98px]">
          {reasonOf(c.reason)}
        </h1>
        {c.urgency === 'urgent' && <Tag urgent>Urgent</Tag>}
      </div>
      <div className="mt-6 grid grid-cols-[1fr_280px] items-start gap-6">
        <div className="flex flex-col gap-6">
          {c.hiddenCount !== null ? (
            <Card>
              <p>
                Pieces of evidence: {c.hiddenCount}. Emergency access never shows what is in them.
              </p>
            </Card>
          ) : c.evidence.length === 0 ? (
            <Card>
              <p className="text-muted">There is no evidence left on this case.</p>
            </Card>
          ) : (
            c.evidence.map((item) => <Piece key={item.id} item={item} />)
          )}
        </div>
        <Card>
          <Lines
            lines={[
              ['Case', caseNumber(c.id)],
              ['Status', STATUSES[c.status] ?? ''],
              ['Received', when(c.createdAt)],
              ...(c.status === 'resolved'
                ? []
                : ([['Review by', `${when(c.dueAt)}\n${due.text}`]] as [string, string][])),
            ]}
          />
          <p className="mt-6 border-t border-line pt-4 text-[12.5px]/[18px] text-muted">
            Your view of this case has been logged.
          </p>
        </Card>
      </div>
    </StaffPage>
  );
}
