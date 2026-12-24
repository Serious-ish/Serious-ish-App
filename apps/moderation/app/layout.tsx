import type { Metadata } from 'next';
import { Outfit, Prata, Sora } from 'next/font/google';
import './globals.css';

// Same typefaces as the app, through next/font (Frontend Specification 3.3).
const prata = Prata({ weight: '400', subsets: ['latin'], variable: '--font-prata' });
const sora = Sora({ weight: ['500', '600'], subsets: ['latin'], variable: '--font-sora' });
const outfit = Outfit({
  weight: ['400', '500', '600'],
  subsets: ['latin'],
  variable: '--font-outfit',
});

export const metadata: Metadata = {
  title: 'Serious-ish Moderation',
  description: 'Staff-only moderation page',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en"
      className={`${prata.variable} ${sora.variable} ${outfit.variable} h-full antialiased`}
    >
      <body className="font-sans text-[15px]/[22px]">
        <div className="hidden min-h-dvh flex-col lg:flex">{children}</div>
        {/* Case material needs a private, full-size screen. */}
        <main className="flex min-h-dvh flex-col items-center justify-center gap-2 p-8 text-center lg:hidden">
          <p className="font-head text-[22px]/[28px] font-medium tracking-[-0.66px]">
            Please use a desktop browser
          </p>
          <p className="text-muted">The moderation page needs a wider window than this one.</p>
        </main>
      </body>
    </html>
  );
}
