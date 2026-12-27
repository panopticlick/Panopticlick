import type { Metadata } from "next";
import { JsonLd, scanPageJsonLd } from "@/components/seo/json-ld";
import { SITE_URL } from "@/lib/site";
import { guideDate } from "@/lib/scan-guide";
import { EvidenceCabinet } from "@/components/home/evidence-cabinet";
import { HomeExperience } from "@/components/home/home-experience";

const title = "Panopticlick — Browser Fingerprint Test";
const description = "Check what this browser reveals, estimate how distinctive it looks and review your storage choices. Panopticlick is an independent privacy tool.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  keywords: [
    "browser fingerprint test",
    "browser fingerprinting",
    "browser uniqueness test",
    "online privacy test",
    "digital fingerprint",
    "tracking protection test",
    "ad blocker test",
    "RTB simulator",
  ],
  alternates: {
    canonical: "https://panopticlick.org/",
  },
  openGraph: {
    type: "website",
    url: "https://panopticlick.org/",
    title,
    description,
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Panopticlick browser fingerprint investigation",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/og-image.png"],
  },
};

/**
 * Server shell for the home investigation. EvidenceCabinet stays a server
 * component and is passed through the client experience as a React node, so its
 * long-form editorial is present in the static export rather than injected
 * after hydration.
 */
export default function HomePage() {
  return (
    <>
      <HomeExperience editorial={<EvidenceCabinet />} />
      <JsonLd data={scanPageJsonLd(`${SITE_URL}/`, title, description, guideDate)} />
    </>
  );
}
