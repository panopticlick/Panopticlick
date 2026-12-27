import { SITE_URL } from '@/lib/site';

export const dynamic = 'force-static';

const readers = [
  'OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'Claude-Web',
  'PerplexityBot', 'Perplexity-User', 'GPTBot', 'ClaudeBot', 'anthropic-ai',
  'Google-Extended', 'CCBot', 'Applebot-Extended',
];

export function GET() {
  // Public discovery does not grant training rights or access to private reports.
  const text = [
    `# Page index and citation guidance: ${SITE_URL}/llms.txt`,
    'User-agent: *',
    'Content-Signal: search=yes,ai-train=no,use=reference',
    'Allow: /',
    'Disallow: /api/',
    '',
    ...readers.map(name => `User-agent: ${name}`),
    'Allow: /',
    'Disallow: /api/',
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    '',
  ].join('\n');
  return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
