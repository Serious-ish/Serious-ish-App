import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

// The app's own buttons, fields and cards (its contact screens), in CSS. Colours, shadows and type
// sizes are the design tokens'.
const button =
  'inline-flex cursor-pointer items-center justify-center rounded-full font-medium disabled:cursor-default disabled:bg-surf disabled:text-muted disabled:shadow-none';
export const buttonStyles = {
  large: `${button} h-14 w-full bg-brand px-8 text-[16px]/[20px] text-onbrand shadow-button hover:bg-brandh dark:hover:text-bg`,
  small: `${button} h-10 bg-brand px-5 text-[13px]/[18px] whitespace-nowrap text-onbrand hover:bg-brandh dark:hover:text-bg`,
  quiet: `${button} h-10 bg-raise px-5 text-[13px]/[18px] whitespace-nowrap text-ink shadow-pill hover:bg-surf`,
};

export function Button({
  look = 'large',
  ...props
}: { look?: keyof typeof buttonStyles } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} className={buttonStyles[look]} />;
}

export function Field({
  label,
  name,
  ...props
}: { label: string; name: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex flex-col gap-2 text-left">
      <span className="pl-1 text-[12.5px]/[16px] text-muted">{label}</span>
      <input
        {...props}
        name={name}
        className="h-[54px] rounded-full bg-raise px-5 text-[15px] text-ink shadow-pillField outline-none focus:shadow-focus"
      />
    </label>
  );
}

// Something that went wrong, read out as soon as it appears.
export function Problem({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-xl border-[1.5px] border-err bg-elev px-4 py-3 text-left text-[13.5px]/[20px]"
    >
      {children}
    </p>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-3xl bg-raise p-6 shadow-section ${className}`}>{children}</section>
  );
}

// Urgent says so in words as well as in red.
export function Tag({ children, urgent = false }: { children: ReactNode; urgent?: boolean }) {
  return (
    <span
      className={`inline-flex rounded-full px-3 py-1 text-[12.5px]/[16px] font-medium whitespace-nowrap ${
        urgent ? 'bg-brand text-onbrand' : 'bg-surf text-ink'
      }`}
    >
      {children}
    </span>
  );
}
