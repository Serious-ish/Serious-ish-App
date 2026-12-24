'use client';

import { useActionState } from 'react';

import { takeCase } from '@/app/queue/actions';

import { Button } from './ui';

export function TakeCase({ id, describedBy }: { id: string; describedBy?: string }) {
  const [state, action, busy] = useActionState(takeCase, null);
  return (
    <form action={action} className="flex items-center justify-end gap-3">
      {state && (
        <p role="alert" className="text-[13px]/[18px]">
          {state.problem}
        </p>
      )}
      <input type="hidden" name="id" value={id} />
      <Button look="small" disabled={busy} aria-describedby={describedBy}>
        Take case
      </Button>
    </form>
  );
}
