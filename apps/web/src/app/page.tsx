import { NotchMoods, ProductScene, RadialDisc } from "@/components/landing/product-scene";
import { SiteFooter, SiteHeader } from "@/components/landing/chrome";
import { WaitlistForm } from "@/components/landing/waitlist-form";
import type { ReactNode } from "react";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site";

const steps = [
  {
    n: "1",
    title: "Press ⌥Space",
    body: "Anywhere on your Mac. Glint's radial opens at your cursor: ask, dictate, or jot a note. No window to switch to.",
  },
  {
    n: "2",
    title: "Say what you need",
    body: "“Reply to Priya that I'll join at 11.” “Open YouTube in Brave.” Type it in the pill or say it out loud.",
  },
  {
    n: "3",
    title: "Watch it happen",
    body: "Glint's own cursor glides to each button and types for you. The notch glows while it works and asks before anything risky.",
  },
];

const features = [
  {
    title: "Does it in your apps",
    body: "Clicks buttons, fills fields, types and presses shortcuts in Mail, Safari, Brave, Notes, Finder and other Mac apps.",
    icon: "M4 5h16v11H4Z M9 20h6 M12 16v4",
  },
  {
    title: "Its own cursor",
    body: "A cyan cursor shows every move before it happens. Your own pointer stays where you left it, and touching the keyboard stops Glint.",
    icon: "M5 3v15l4.2-3.9 2.8 6.4 2.8-1.2-2.7-6.2H18Z",
  },
  {
    title: "Asks before it sends",
    body: "Send, delete, pay, Return: Glint stops and asks in the notch first. It never types passwords or card details.",
    icon: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6Z M9 12l2 2 4-4",
  },
  {
    title: "Your choice of brain",
    body: "A free local model with Ollama, or your own Claude, OpenAI or Kimi key. Swap it in Settings at any time.",
    icon: "M9 4a3 3 0 0 0-3 3v1a3 3 0 0 0-2 5 3 3 0 0 0 3 5 3 3 0 0 0 5 1V5a3 3 0 0 0-3-1Z M15 4a3 3 0 0 1 3 3v1a3 3 0 0 1 2 5 3 3 0 0 1-3 5 3 3 0 0 1-5 1",
  },
  {
    title: "Claude Auto",
    body: "Quick jobs go to Claude Haiku, writing to Sonnet, analysis to Opus. Glint moves up a model only if a task needs it, so you pay less.",
    icon: "M4 18h4V12H4Z M10 18h4V8h-4Z M16 18h4V4h-4Z",
  },
  {
    title: "Remembers the steps",
    body: "Do a task once and Glint saves its steps. Ask again and it replays them instantly, with no model call and no tokens spent.",
    icon: "M12 8v4l3 2 M21 12a9 9 0 1 1-3-6.7L21 8 M21 3v5h-5",
  },
];

const faqs = [
  {
    q: "Which Macs does Glint support?",
    a: "Apple silicon Macs (M1 or newer) on a recent version of macOS. Glint needs the Accessibility permission to click and type in other apps; it asks the first time.",
  },
  {
    q: "Do I need to pay for an AI model?",
    a: "No. Glint can run on a free local model with Ollama, entirely on your Mac. For harder tasks you can paste your own Claude, OpenAI or Kimi API key and pay that provider for what you use. Claude Auto and saved steps keep that bill small.",
  },
  {
    q: "Can Glint do something I didn't want?",
    a: "Glint asks before every change by default, and always before anything that sends, deletes, pays or presses Return, even in automatic mode. It never types into password fields. Touch your mouse or keyboard and it stops.",
  },
  {
    q: "What leaves my Mac?",
    a: "With the local model, nothing. With your own key, your request and the text of the window Glint is working in go straight from your Mac to that provider. Glint has no server in between, and saved steps stay on your Mac.",
  },
  {
    q: "When can I get it?",
    a: "Glint is in a private beta. Join the waitlist and we'll email you a download link when it's your turn.",
  },
];

/** Structured data for search engines: a free macOS app, plus the FAQ. */
const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    image: `${SITE_URL}/icons/icon-512.png`,
    applicationCategory: "ProductivityApplication",
    operatingSystem: "macOS",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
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
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <SiteHeader />
      <main id="main">
        {/* Hero */}
        <section className="relative overflow-hidden px-4 pb-16 pt-12 sm:px-6 sm:pb-24 sm:pt-16">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-48 mx-auto h-96 max-w-4xl rounded-full bg-accent/15 blur-3xl" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[0.9fr_1.1fr]">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-3 py-1 text-xs font-medium text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-yellow glint-pulse" aria-hidden /> Private beta for macOS
              </p>
              <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-5xl lg:text-6xl">
                Tell your Mac what to do. <span className="text-accent">Glint does it.</span>
              </h1>
              <p className="mt-5 max-w-xl text-lg leading-8 text-muted">
                Press <kbd className="rounded border border-line bg-card px-1.5 py-0.5 font-mono text-sm text-fg">⌥ Space</kbd> and ask. Glint opens
                apps, clicks, types and finds files with its own cursor, so you can watch every step. It asks before anything that sends or deletes.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <a href="#waitlist" className="rounded-full bg-accent px-6 py-3 text-base font-semibold text-accent-fg shadow-lg shadow-accent/25 hover:opacity-90">
                  Join the waitlist
                </a>
                <a href="#how" className="rounded-full border border-line bg-card px-6 py-3 text-base font-medium hover:bg-subtle">
                  How it works
                </a>
              </div>
              <p className="mt-4 text-sm text-muted">Free on a local model · or bring your own Claude, OpenAI or Kimi key</p>
            </div>
            <ProductScene />
          </div>
        </section>

        {/* How it works */}
        <Section id="how" eyebrow="How it works" title="Ask once. Watch it happen." className="bg-subtle/60">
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
          <div className="mt-6 grid gap-6 md:grid-cols-2">
            <div className="flex flex-col items-center gap-4 rounded-2xl border border-line bg-card p-6 sm:flex-row">
              <RadialDisc />
              <div>
                <h3 className="font-semibold">The radial</h3>
                <p className="mt-2 text-sm leading-6 text-muted">⌥Space opens it at your cursor. Ask Glint, dictate a request, or start a sticky note.</p>
              </div>
            </div>
            <div className="rounded-2xl border border-line bg-card p-6">
              <h3 className="font-semibold">The notch tells you where things stand</h3>
              <p className="mt-2 text-sm leading-6 text-muted">Hover it to see every task, what Glint did, and how long it took.</p>
              <div className="mt-6">
                <NotchMoods />
              </div>
            </div>
          </div>
        </Section>

        {/* Features */}
        <Section id="features" eyebrow="Features" title="An agent that works where you work.">
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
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
              <h3 className="font-semibold">Good at</h3>
              <ul className="mt-4 space-y-3 text-muted">
                {[
                  "Open apps and websites, and get around inside them",
                  "Write and reply to short emails and messages (you confirm Send)",
                  "Fill in fields and forms, press shortcuts",
                  "Find, rename and organise files, run quick terminal jobs",
                  "Look things up on the web and answer with sources",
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
                  "Apps that hide their buttons from Accessibility (some games and canvases)",
                  "Seeing images on screen (screenshots for vision models are next)",
                  "Anything that runs longer than 10 minutes",
                  "Passwords and payments: never, by design",
                ].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok={false} />
                    {t}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-sm text-muted">If a task is beyond it, the notch turns red and Glint says so, instead of guessing.</p>
            </div>
          </div>
        </Section>

        {/* Pricing */}
        <Section id="pricing" eyebrow="Pricing" title="Free while it's in beta.">
          <div className="grid gap-6 md:grid-cols-2">
            <div className="flex flex-col rounded-2xl border border-line bg-card p-6 sm:p-8">
              <h3 className="text-lg font-semibold">On your Mac</h3>
              <p className="mt-1 text-sm text-muted">A local model through Ollama.</p>
              <p className="mt-6 text-4xl font-semibold">Free</p>
              <ul className="mt-6 space-y-3 text-sm text-muted">
                {["Nothing leaves your Mac", "Works offline", "Best for quick, simple tasks"].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="relative flex flex-col rounded-2xl border-2 border-accent bg-card p-6 sm:p-8">
              <span className="absolute -top-3 right-6 rounded-full bg-accent px-3 py-0.5 text-xs font-semibold text-accent-fg">Most capable</span>
              <h3 className="text-lg font-semibold">Your own key</h3>
              <p className="mt-1 text-sm text-muted">Claude, OpenAI or Kimi, billed by them.</p>
              <p className="mt-6 text-4xl font-semibold">
                Free <span className="text-base font-normal text-muted">during the beta</span>
              </p>
              <ul className="mt-6 space-y-3 text-sm text-muted">
                {["Claude Auto picks Haiku, Sonnet or Opus per task", "Saved steps replay repeat tasks with no tokens", "Requests go straight to your provider"].map((t) => (
                  <li key={t} className="flex gap-2">
                    <Check ok />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <p className="mt-6 text-sm text-muted">A paid Pro plan comes after the beta. Beta users hear the price first.</p>
        </Section>

        {/* Privacy */}
        <Section id="privacy" eyebrow="Privacy" title="Glint has no server between you and your model." className="bg-subtle/60">
          <div className="grid gap-6 md:grid-cols-3">
            {[
              { t: "Local means local", b: "With Ollama, the model runs on your Mac. Your requests and what Glint reads never leave it." },
              { t: "Your key, your provider", b: "With your own key, requests go from your Mac straight to Claude, OpenAI or Kimi. Never through us." },
              { t: "You're in control", b: "Changes ask first, risky steps always ask, and saved steps can be cleared in Settings at any time." },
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
                We&apos;re letting people in a few at a time. Tell us a little about your Mac and what you&apos;d have Glint do, and we&apos;ll email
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
