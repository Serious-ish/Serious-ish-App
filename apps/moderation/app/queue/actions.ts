'use server';

import { redirect } from 'next/navigation';

import { caseMessage, needsStepUp } from '@/lib/access/errors';
import { isId } from '@/lib/access/session';
import { staffClient } from '@/lib/supabase/server';

export type TakeState = { problem: string } | null;

export async function takeCase(_: TakeState, form: FormData): Promise<TakeState> {
  const id = String(form.get('id') ?? '');
  if (!isId(id)) return { problem: caseMessage('NOT_AVAILABLE') };
  const supabase = await staffClient();
  const { error } = await supabase.rpc('claim_case', { p_report: id });
  if (error && !needsStepUp(error.message)) return { problem: caseMessage(error.message) };
  redirect(error ? `/login?next=${encodeURIComponent(`/cases/${id}`)}` : `/cases/${id}`);
}
