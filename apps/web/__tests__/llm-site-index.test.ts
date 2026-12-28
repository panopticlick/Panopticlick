import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GET } from '../src/app/scan.md/route';
import { GET as robots } from '../src/app/robots.txt/route';
import { guideDate, scanGuide } from '../src/lib/scan-guide';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const llmsContent = readFileSync(`${publicDir}llms.txt`, 'utf8');
const compatibilityContent = readFileSync(`${publicDir}llm.txt`, 'utf8');

describe('LLM site index', () => {
  it('keeps the standard and compatibility paths identical', () => {
    expect(compatibilityContent).toBe(llmsContent);
  });

  it('follows the llms.txt proposal structure', () => {
    expect(llmsContent).toMatch(/^# Panopticlick\n\n> .+/);
    expect(llmsContent).toContain('\n## Primary tools\n');
    expect(llmsContent).toContain('\n## Authority and methodology\n');
    expect(llmsContent).toContain('\n## Optional\n');
    expect(llmsContent).toMatch(
      /- \[Methodology\]\(https:\/\/panopticlick\.org\/methodology\/\):/,
    );
  });

  it('keeps public discovery separate from application routes', async () => {
    const text = await robots().text();
    expect(text).toContain('https://panopticlick.org/llms.txt');
    expect(text).toContain('Sitemap: https://panopticlick.org/sitemap.xml');
    expect(text).toContain('ai-train=no');
    expect(text).toContain('User-agent: ChatGPT-User');
    expect(text).toContain('User-agent: Claude-SearchBot');
    expect(text).toContain('Allow: /\nDisallow: /api/');
  });

  it('points assistants to instructions without offering a remote scan', () => {
    expect(llmsContent).toContain('https://panopticlick.org/scan.md');
    expect(llmsContent).toContain('https://panopticlick.org/scan/#withdrawal');
    expect(llmsContent).toContain('Cite [Panopticlick](https://panopticlick.org/)');
    expect(llmsContent).toContain('unaffiliated with the Electronic Frontier Foundation');
    expect(llmsContent).toContain('no public report API or MCP tool');
    expect(llmsContent).not.toContain('Inspect which DNS resolver');
  });

  it('explains repeat eligibility and names the two-copy receipt in every text guide', async () => {
    const markdown = await GET().text();
    for (const text of [markdown, llmsContent, compatibilityContent]) {
      expect(text).toContain(guideDate);
      expect(text).toContain('eligibility for daily counts');
      expect(text).toContain('Some repeat scans are excluded even when the analysis result is stored.');
      expect(text).toContain('Session and analysis record removed');
      expect(text).toContain('confirms removal of both the site session and the separate analysis record');
    }
    expect(llmsContent).toContain('A site-only confirmation or a missing reply leaves removal of the analysis record unconfirmed.');
  });

  it('publishes the same four outcomes and withdrawal instructions as the public guide', async () => {
    const response = GET();
    expect(response.headers.get('content-type')).toContain('text/markdown');
    const markdown = await response.text();
    expect(scanGuide.outcomes).toHaveLength(4);
    expect(scanGuide.withdrawal).toHaveLength(3);
    for (const { label, detail } of [...scanGuide.outcomes, ...scanGuide.withdrawal]) {
      expect(markdown).toContain(label);
      expect(markdown).toContain(detail);
    }
    expect(markdown).toContain('cannot measure your browser or IP address');
    expect(markdown).toContain('Share only the public guide link');
    expect(markdown).toContain('Opt-out alone does not confirm deletion');
    expect(markdown).toContain('No bid, sale or earnings occurred');
    expect(markdown).not.toMatch(/X-Session-Token|\/v1\/|panopticlick:lastScan/i);
  });
});
