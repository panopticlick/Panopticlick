import { guideDate, scanGuide as guide } from '@/lib/scan-guide';
import { SITE_NAME, SITE_URL } from '@/lib/site';

export const dynamic = 'force-static';

export function GET() {
  const markdown = [
    `# ${SITE_NAME} — ${guide.title}`,
    `Independent browser privacy tool. Panopticlick is unaffiliated with the Electronic Frontier Foundation (EFF). Updated ${guideDate}.`,
    `[Browser Fingerprint Scanner](${SITE_URL}/scan/)`,
    '## What a local scan can establish',
    guide.local, guide.evidence, guide.limits,
    '## Four storage outcomes',
    guide.location,
    ...guide.outcomes.map(({ label, detail }) => `### ${label}\n\n${detail}`),
    '## After Delete server copy',
    ...guide.withdrawal.map(({ label, detail }) => `### ${label}\n\n${detail}`),
    guide.controls,
    '## What to share',
    guide.sharing,
    `[Privacy and contact](${SITE_URL}/privacy/) · [Methodology](${SITE_URL}/methodology/)`,
    `Cite [${SITE_NAME}](${SITE_URL}/) and the [storage guide](${SITE_URL}/scan/#storage).\n`,
  ].join('\n\n');

  return new Response(markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
