"use client";

import { Document, StartScanButton } from "@/components/ui";
import { useScanContext } from "@/components/scan/scan-provider";
import { scrollToSection } from "./scroll";

export function HeroSection() {
  const { hasResult, source } = useScanContext();

  return (
    <section id="case-file" className="container mx-auto max-w-4xl px-4 py-6 sm:py-10">
      <Document variant="classified" className="text-center sm:p-10">
        <p className="font-mono text-xs uppercase tracking-widest text-ink-200">
          File 01 · Independent privacy test
        </p>
        <h1 className="mx-auto mt-3 max-w-2xl font-serif text-3xl font-bold tracking-tight sm:text-5xl">
          Panopticlick — Browser Fingerprint Test
        </h1>
        <p className="mx-auto mb-5 mt-4 max-w-xl leading-relaxed text-ink-200">
          {hasResult
            ? source === "restored"
              ? "Your last report reopened from this browser. Check its saved storage status below."
              : "Your report is ready. Review the case summary and the signals in your dossier."
            : "Check what this browser reveals and estimate how distinctive it looks. Scan locally by default. You choose whether to store a server copy."}
        </p>
        <div className="interactive-scan">
          <StartScanButton onClick={() => scrollToSection("scan")} />
        </div>
        <noscript>Scanning requires JavaScript. You can still read the guide below.</noscript>
        <div className="mt-5 flex flex-wrap justify-center gap-x-6 gap-y-3 text-sm">
          <a className="marker-link" href="/scan/#storage">Understand your storage status</a>
          <a className="marker-link" href="/scan.md" type="text/markdown">Markdown guide</a>
        </div>
      </Document>
      <p className="mx-auto mt-4 max-w-2xl text-center text-sm leading-relaxed text-ink-200">
        Panopticlick is independent of the Electronic Frontier Foundation (EFF).
        Uniqueness and ad prices are modeled estimates.
      </p>
    </section>
  );
}
