import { HeroMock } from "@/components/landing/hero-mock";
import { SiteFooter, SiteHeader } from "@/components/landing/chrome";
import { WaitlistForm } from "@/components/landing/waitlist-form";
import type { ReactNode } from "react";

const steps = [
  { n: "1", title: "Hold Fn and click", body: "Anywhere on your Mac. Glint's radial menu opens right at your cursor, no window switching." },
  { n: "2", title: "Ask about what you're looking at", body: "Selected text, a file in Finder or the screen itself. Type a quick prompt in the Glint pill or pick an action." },
  { n: "3", title: "Watch the notch", body: "Glint works in the background. The notch glows green when it's done, yellow if it needs you, red if it couldn't." },
];

const features = [
  {
    title: "Radial menu",
    body: "Hold Fn and click to fan out actions around your cursor: ask, explain, summarise, rewrite, find a file.",
    icon: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6",
  },
  {
    title: "Glint pill",
    body: "A tiny prompt bar that appears where you're working. It already knows what you selected.",
    icon: "M4 9a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z M8 12h8",
  },
  {
    title: "Notch status",
    body: "Results live in the notch: green for done, yellow when Glint needs input, red when a task failed.",
    icon: "M3 5h18M8 5v2a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V5",
  },
  {
    title: "On-device privacy",
    body: "On the On-device plan the model runs on your Mac. Prompts, files and screenshots never leave it.",
    icon: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6Z M9 12l2 2 4-4",
  },
];

const faqs = [
  {
    q: "Which Macs does Glint support?",
    a: "Apple silicon Macs (M1 or newer) on a recent version of macOS. The On-device plan works best with 16 GB of RAM or more; 8 GB Macs get a smaller model.",
  },
  {
    q: "What does “bring your own key” mean?",
    a: "You paste an API key from Anthropic, OpenAI or Kimi into Glint. Requests go straight from your Mac to that provider, billed to your account. Glint itself is free on this plan.",
  },
  {
    q: "Does anything I ask get sent to Glint's servers?",
    a: "No. Your prompts, selected text, files and screenshots are never sent to us. The app only sends anonymous counts (how many tasks ran, how many failed) and licence checks.",
  },
  {
    q: "What happens after the 7-day trial?",
    a: "The On-device plan becomes a paid subscription. If you don't subscribe, you can switch to Bring your own key for free at any time.",
  },
  {
    q: "When will I get access?",
    a: "We invite people from the waitlist in small batches. Confirm your email to hold your spot and we'll send a download link when it's your turn.",
  },
];

function Section({ id, eyebrow, title, children, className = "" }: { id?: string; eyebrow: string; title: string; children: ReactNode; className?: string }) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={`scroll-mt-20 px-4 py-16 sm:px-6 sm:py-24 ${className}`}>
      <div className="mx-auto max-w-6xl">
        <p className="text-sm font-semibold uppercase tracking-widest text-accent">{eyebrow}</p>
        <h2 id={headingId} className="mt-2 max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">
          {title}
        </h2>
        <div className="mt-10">{children}</div>
      </div>
    </section>
  );
}

function Check({ ok }: { ok: boolean }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden className={`mt-0.5 h-5 w-5 shrink-0 ${ok ? "text-ok" : "text-muted"}`}>
      {ok ? (
        <path d="M5 10.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <path d="M6 6l8 8M14 6l-8 8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      )}
    </svg>
  );
}

export default function Home() {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-card focus:px-3 focus:py-2">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main">
        {/* Hero */}
        <section className="relative overflow-hidden px-4 pb-16 pt-12 sm:px-6 sm:pb-24 sm:pt-20">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-40 mx-auto h-96 max-w-3xl rounded-full bg-accent/20 blur-3xl" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-3 py-1 text-xs font-medium text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden /> Private Beta for macOS
              </p>
              <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-5xl lg:text-6xl">
                Private, on-device AI <span className="text-accent">at your cursor.</span>
              </h1>
              <p className="mt-5 max-w-xl text-lg leading-8 text-muted">
                Hold <kbd className="rounded border border-line bg-card px-1.5 py-0.5 font-mono text-sm">fn</kbd> and click to ask Glint about
                the text you selected, a file, or what&apos;s on your screen. Answers show up in the notch, and on the On-device plan nothing ever
                leaves your Mac.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <a href="#waitlist" className="rounded-full bg-accent px-6 py-3 text-base font-semibold text-accent-fg shadow-lg shadow-accent/25 hover:opacity-90">
                  Join the waitlist
                </a>
                <a href="#how" className="rounded-full border border-line bg-card px-6 py-3 text-base font-medium hover:bg-subtle">
                  How it works
                </a>
              </div>
              <p className="mt-4 text-sm text-muted">Free with your own API key · On-device plan free for 7 days</p>
            </div>
            <HeroMock />
          </div>
        </section>

        {/* How it works */}
        <Section id="how" eyebrow="How it works" title="Three moves. No new app to switch to." className="bg-subtle/60">
          <ol className="grid gap-6 md:grid-cols-3">
            {steps.map((s) => (
              <li key={s.n} className="rounded-2xl border border-line bg-card p-6">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent" aria-hidden>
                  {s.n}
                </span>
                <h3 className="mt-4 text-lg font-semibold">{s.title}</h3>
                <p className="mt-2 leading-7 text-muted">{s.body}</p>
              </li>
            ))}
          </ol>
        </Section>

        {/* Features */}
        <Section id="features" eyebrow="Features" title="Built to stay out of your way.">
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {features.map((f) => (
              <li key={f.title} className="rounded-2xl border border-line bg-card p-6">
                <svg viewBox="0 0 24 24" aria-hidden className="h-7 w-7 text-accent">
                  <path d={f.icon} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <h3 className="mt-4 font-semibold">{f.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{f.body}</p>
              </li>
            ))}
          </ul>
        </Section>

        {/* Beta scope */}
        <Section id="beta" eyebrow="Beta" title="What the Beta does, and what it doesn't do yet." className="bg-subtle/60">
          <div className="grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-line bg-card p-6">
              <h3 className="font-semibold">Good at simple, short tasks</h3>
              <ul className="mt-4 space-y-3 text-muted">
                {[
                  "Explain, summarise or rewrite selected text",
                  "Answer a quick question about what's on screen",
                  "Find, open or rename a file (always asks before changing anything)",
                  "Point at where something is on screen",
                ].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-2xl border border-line bg-card p-6">
              <h3 className="font-semibold">Not yet</h3>
              <ul className="mt-4 space-y-3 text-muted">
                {[
                  "Long, multi-step jobs or anything that runs for minutes",
                  "Clicking around apps on your behalf",
                  "Working across more than two files at once",
                  "Sending emails or messages for you",
                ].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok={false} />
                    {t}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-sm text-muted">If a task is too big, the notch turns red and Glint tells you, instead of guessing.</p>
            </div>
          </div>
        </Section>

        {/* Pricing */}
        <Section id="pricing" eyebrow="Pricing" title="Two simple plans.">
          <div className="grid gap-6 md:grid-cols-2">
            <div className="flex flex-col rounded-2xl border border-line bg-card p-6 sm:p-8">
              <h3 className="text-lg font-semibold">Bring your own key</h3>
              <p className="mt-1 text-sm text-muted">Use your Anthropic, OpenAI or Kimi API key.</p>
              <p className="mt-6 text-4xl font-semibold">Free</p>
              <ul className="mt-6 space-y-3 text-sm text-muted">
                {["All Glint features", "Requests go directly from your Mac to your provider", "You pay your provider for usage"].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="relative flex flex-col rounded-2xl border-2 border-accent bg-card p-6 sm:p-8">
              <span className="absolute -top-3 right-6 rounded-full bg-accent px-3 py-0.5 text-xs font-semibold text-accent-fg">Most private</span>
              <h3 className="text-lg font-semibold">On-device</h3>
              <p className="mt-1 text-sm text-muted">A local model that runs entirely on your Mac.</p>
              <p className="mt-6 text-4xl font-semibold">
                7 days free <span className="text-base font-normal text-muted">then paid</span>
              </p>
              <ul className="mt-6 space-y-3 text-sm text-muted">
                {["Prompts, files and screenshots stay on your Mac", "Works offline after the model downloads", "No API key needed", "Price announced before your trial ends"].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Section>

        {/* Privacy */}
        <Section id="privacy" eyebrow="Privacy" title="Your prompts, files and screenshots stay on your Mac." className="bg-subtle/60">
          <div className="grid gap-6 md:grid-cols-3">
            {[
              { t: "Processed locally", b: "On the On-device plan the model runs on your Mac's Neural Engine and GPU. Nothing to upload." },
              { t: "No content on our servers", b: "We never receive what you ask or what Glint reads. Only anonymous counts and licence checks." },
              { t: "You're in control", b: "File changes always ask first. Delete your account and data from the app or by emailing us." },
            ].map((x) => (
              <div key={x.t} className="rounded-2xl border border-line bg-card p-6">
                <h3 className="font-semibold">{x.t}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{x.b}</p>
              </div>
            ))}
          </div>
        </Section>

        {/* FAQ */}
        <Section id="faq" eyebrow="FAQ" title="Questions, answered.">
          <div className="max-w-3xl divide-y divide-line rounded-2xl border border-line bg-card">
            {faqs.map((f) => (
              <details key={f.q} className="group px-5 py-4 sm:px-6">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium">
                  {f.q}
                  <span aria-hidden className="text-muted transition group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="mt-3 leading-7 text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </Section>

        {/* Waitlist */}
        <section id="waitlist" aria-labelledby="waitlist-title" className="scroll-mt-20 bg-subtle/60 px-4 py-16 sm:px-6 sm:py-24">
          <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-2">
            <div>
              <p className="text-sm font-semibold uppercase tracking-widest text-accent">Join the Beta</p>
              <h2 id="waitlist-title" className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
                Get Glint on your Mac.
              </h2>
              <p className="mt-4 max-w-md leading-7 text-muted">
                We&apos;re letting people in a few at a time. Tell us a little about your Mac so we can send the right model, and we&apos;ll email
                your invite when it&apos;s ready.
              </p>
            </div>
            <WaitlistForm />
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
