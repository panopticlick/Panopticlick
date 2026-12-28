import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd, scanPageJsonLd, breadcrumbJsonLd } from "@/components/seo/json-ld";
import { ScanExperience } from "@/components/scan/scan-experience";
import { guideDate, scanGuide as guide } from "@/lib/scan-guide";
import { SITE_URL } from "@/lib/site";

const url = `${SITE_URL}/scan/`;
const title = "Browser Fingerprint Scanner";
const description =
  "Check what your browser reveals locally. Read the four storage outcomes, verify what deletion confirmed and learn what you can safely share.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: url, types: { "text/markdown": `${SITE_URL}/scan.md` } },
  openGraph: {
    type: "website", url, title, description,
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "Panopticlick browser fingerprint test" }],
  },
  twitter: { card: "summary_large_image", title, description, images: ["/og-image.png"] },
};

export default function ScanPage() {
  return (
    <div className="min-h-screen bg-paper grid-bg">
      <header className="container mx-auto max-w-4xl px-4 pt-7 sm:pt-10">
        <p className="font-mono text-xs uppercase tracking-widest text-ink-200">
          Panopticlick · Independent of EFF
        </p>
        <h1 className="mt-2 font-serif text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
        <p className="mt-3 max-w-2xl leading-relaxed text-ink-200">
          See which signals this browser exposes and estimate how distinctive they are.
          The scan starts only when you authorize it. Server storage is optional.
        </p>
        <nav aria-label="Scan help" className="mt-4 flex flex-wrap gap-x-5 gap-y-3 text-sm">
          <a href="#storage" className="marker-link">Read your storage status</a>
          <a href="#withdrawal" className="marker-link">Check a deletion</a>
          <a href="/scan.md" type="text/markdown" className="marker-link">Markdown guide</a>
        </nav>
        <noscript>
          <p className="mt-5 border-l-4 border-ink bg-highlight p-3">
            Scanning requires JavaScript. The guide below works without it.
          </p>
        </noscript>
      </header>

      <div className="interactive-scan"><ScanExperience /></div>

      <article id="storage" aria-labelledby="guide-title" className="mx-auto max-w-4xl scroll-mt-24 px-4 py-10 sm:py-14">
        <header className="border-t-2 border-ink pt-4">
          <p className="font-mono text-xs uppercase tracking-widest text-ink-200">
            Field guide · Updated <time dateTime={guideDate}>{new Date(guideDate).toLocaleDateString("en-GB", {
              day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
            })}</time>
          </p>
          <h2 id="guide-title" className="mt-3 font-serif text-3xl font-bold">{guide.title}</h2>
        </header>
        <div className="mt-5 max-w-3xl space-y-4 leading-7">
          <p>{guide.local}</p>
          <p>{guide.evidence}</p>
          <p className="border-l-4 border-ink pl-4">{guide.limits}</p>
        </div>
        <h3 className="mt-9 font-serif text-2xl font-bold">Four storage outcomes</h3>
        <p className="mt-2 max-w-3xl leading-7">{guide.location}</p>
        <dl className="mt-5 divide-y divide-ink/25 border-y border-ink">
          {guide.outcomes.map(({ label, detail }, index) => (
            <div key={label} className="grid gap-2 py-5 sm:grid-cols-[2fr_3fr] sm:gap-8">
              <dt className="flex items-start gap-3 font-bold">
                <span aria-hidden="true" className="bg-highlight px-1.5 font-mono text-sm leading-6">0{index + 1}</span>
                {label}
              </dt>
              <dd className="leading-relaxed text-ink-200">{detail}</dd>
            </div>
          ))}
        </dl>
        <section id="withdrawal" className="mt-9 scroll-mt-24">
          <h3 className="font-serif text-2xl font-bold">After Delete server copy</h3>
          <dl className="mt-4 max-w-3xl space-y-4">
            {guide.withdrawal.map(({ label, detail }) => (
              <div key={label}>
                <dt className="font-bold">{label}</dt>
                <dd className="mt-1 leading-relaxed text-ink-200">{detail}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-5 max-w-3xl leading-7">{guide.controls}</p>
        </section>
        <aside className="mt-8 border-l-4 border-ink bg-paper-200 p-5">
          <h3 className="font-serif text-lg font-bold">What you can safely share</h3>
          <p className="mt-2 max-w-3xl leading-7">{guide.sharing}</p>
          <a href={url + "#storage"} className="mt-2 inline-block break-all font-mono text-sm underline">{url}#storage</a>
        </aside>
        <nav aria-label="Further reading" className="mt-7 flex flex-wrap gap-x-6 gap-y-3 text-sm">
          <Link prefetch={false} href="/privacy/" className="marker-link">Privacy and contact</Link>
          <Link prefetch={false} href="/methodology/" className="marker-link">Methodology</Link>
          <Link prefetch={false} href="/" className="marker-link">Full investigation</Link>
        </nav>
      </article>

      <JsonLd data={scanPageJsonLd(url, title, description, guideDate)} />
      <JsonLd data={breadcrumbJsonLd([{ name: "Home", path: "/" }, { name: title, path: "/scan/" }])} />
    </div>
  );
}
