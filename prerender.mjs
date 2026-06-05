/**
 * prerender.mjs
 *
 * Post-build static pre-rendering for CacheU.
 *
 * WHY THIS EXISTS:
 *   React SPA deployments serve a bare index.html for every URL.
 *   Crawlers (Googlebot, Bing, ad-network bots) see only that empty shell —
 *   no title, no description, no article content. This blocks SEO and
 *   ad-network approval.
 *
 * WHAT IT DOES:
 *   After `vite build`, this script:
 *     1. Reads the built dist/index.html as an HTML template
 *     2. Reads every .md file from src/content/ (article, practice, mindmap)
 *     3. For each route (/docs/:slug, /practice/:slug, /mindmap/:slug),
 *        injects correct <title>, <meta>, canonical, JSON-LD, and the full
 *        article body as plain text inside a <noscript> block (for crawlers)
 *     4. Writes dist/<route>/index.html so Cloudflare serves pre-filled HTML
 *        for every URL
 *
 * HOW IT STAYS STATIC:
 *   The dist/ output is still 100% static files — no server, no workers,
 *   no runtime code. React still hydrates on the client exactly as before.
 *   The only change is that *crawlers and first-paint* get real content
 *   instead of an empty shell.
 *
 * ROUTE COVERAGE:
 *   /                    → landing page
 *   /home                → home page
 *   /docs/:slug          → one HTML file per article
 *   /practice/:slug      → one HTML file per practice set
 *   /mindmap/:slug       → one HTML file per mindmap
 *   /privacy-policy      → static
 *   /terms               → static
 *
 * Run via: node prerender.mjs
 * Called automatically from: npm run build (see package.json)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.chdir(__dirname); // ensure cwd is always the project root

const DIST      = path.join(__dirname, 'dist');
const CONTENT   = path.join(__dirname, 'src', 'content');
const SITE_URL  = 'https://cacheu.dev';
const SITE_NAME = 'CacheU';
const OG_IMAGE  = `${SITE_URL}/og-image.webp`;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function readFile(filePath) {
  try { return fs.readFileSync(filePath, 'utf-8'); }
  catch { return null; }
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const meta = {};
  match[1].split('\n').forEach((line) => {
    const i = line.indexOf(':');
    if (i === -1) return;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  });
  return { meta, body: match[2] };
}

/** Strip markdown syntax — leave plain readable text for crawlers */
function markdownToPlainText(md) {
  return md
    .replace(/```[\s\S]*?```/g, '')           // fenced code blocks
    .replace(/`[^`]+`/g, '')                  // inline code
    .replace(/!\[.*?\]\(.*?\)/g, '')          // images
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // links → text
    .replace(/^#{1,6}\s+/gm, '')             // headings
    .replace(/\*\*(.+?)\*\*/g, '$1')         // bold
    .replace(/\*(.+?)\*/g, '$1')             // italic
    .replace(/^[-*+]\s+/gm, '')              // unordered list bullets
    .replace(/^\d+\.\s+/gm, '')              // ordered list numbers
    .replace(/^>\s+/gm, '')                  // blockquotes
    .replace(/\|.*\|/g, '')                  // table rows
    .replace(/[-=]{3,}/g, '')                // horizontal rules / table separators
    .replace(/\n{3,}/g, '\n\n')              // collapse extra blank lines
    .trim();
}

/** Write file, creating parent directories as needed */
function writeHtml(routePath, html) {
  const dir = path.join(DIST, ...routePath.split('/').filter(Boolean));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf-8');
}

// ─── HTML builder ─────────────────────────────────────────────────────────────

function buildHtml(template, {
  title,
  description,
  canonical,
  ogType = 'article',
  keywords = '',
  jsonLd = null,
  bodyText = '',
}) {
  const fullTitle = title.includes(SITE_NAME) ? title : `${title} | ${SITE_NAME}`;

  // Replace <title>
  let html = template.replace(/<title>[^<]*<\/title>/, `<title>${esc(fullTitle)}</title>`);

  // Replace description meta (handles both single-line and multi-line)
  html = html.replace(
    /<meta\s[^>]*name="description"[^>]*\/>/s,
    `<meta name="description" content="${esc(description)}" />`
  );

  // Replace canonical
  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/,
    `<link rel="canonical" href="${esc(canonical)}" />`
  );

  // og:type
  html = html.replace(
    /(<meta\s+property="og:type"\s+content=")[^"]*(")/,
    `$1${esc(ogType)}$2`
  );
  // og:title
  html = html.replace(
    /(<meta\s+property="og:title"\s+content=")[^"]*(")/,
    `$1${esc(fullTitle)}$2`
  );
  // og:description (may be multi-line)
  html = html.replace(
    /<meta\s[^>]*property="og:description"[^>]*\/>/s,
    `<meta property="og:description" content="${esc(description)}" />`
  );
  // og:url
  html = html.replace(
    /(<meta\s+property="og:url"\s+content=")[^"]*(")/,
    `$1${esc(canonical)}$2`
  );

  // twitter:title
  html = html.replace(
    /(<meta\s+name="twitter:title"\s+content=")[^"]*(")/,
    `$1${esc(fullTitle)}$2`
  );
  // twitter:description (may be multi-line)
  html = html.replace(
    /<meta\s[^>]*name="twitter:description"[^>]*\/>/s,
    `<meta name="twitter:description" content="${esc(description)}" />`
  );

  // keywords
  if (keywords) {
    if (html.includes('name="keywords"')) {
      html = html.replace(
        /(<meta\s+name="keywords"\s+content=")[^"]*(")/,
        `$1${esc(keywords)}$2`
      );
    } else {
      html = html.replace('</head>', `  <meta name="keywords" content="${esc(keywords)}" />\n</head>`);
    }
  }

  // JSON-LD
  if (jsonLd) {
    html = html.replace(
      /<script\s+id="page-jsonld"[^>]*>[\s\S]*?<\/script>/,
      `<script id="page-jsonld" type="application/ld+json">${JSON.stringify(jsonLd)}</script>`
    );
  }

  // Inject <noscript> with plain text content — what crawlers read
  if (bodyText) {
    const noscript = `\n<noscript id="prerender-content" aria-hidden="true" style="display:none">\n${esc(bodyText)}\n</noscript>`;
    html = html.replace('</body>', `${noscript}\n</body>`);
  }

  return html;
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ─── JSON-LD builders ─────────────────────────────────────────────────────────

function articleJsonLd({ title, description, canonical }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: title,
    description,
    url: canonical,
    image: OG_IMAGE,
    author: { '@type': 'Organization', name: SITE_NAME, url: SITE_URL },
    publisher: {
      '@type': 'Organization',
      name: SITE_NAME,
      logo: { '@type': 'ImageObject', url: `${SITE_URL}/cacheu_logo.webp` },
    },
  };
}

function quizJsonLd({ title, description, canonical, difficulty }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Quiz',
    name: title,
    description,
    url: canonical,
    educationalLevel: difficulty || 'Intermediate',
    author: { '@type': 'Organization', name: SITE_NAME, url: SITE_URL },
  };
}

function learningResourceJsonLd({ title, description, canonical }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'LearningResource',
    name: title,
    description,
    url: canonical,
    author: { '@type': 'Organization', name: SITE_NAME, url: SITE_URL },
  };
}

function websiteJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: SITE_URL,
    description: `${SITE_NAME} is the fastest way to learn Low-Level Design, High-Level Design, Backend Architecture, and Web Security — with interactive mind-maps and practice quizzes.`,
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: `${SITE_URL}/docs/{search_term_string}` },
      'query-input': 'required name=search_term_string',
    },
  };
}

// ─── Category → keywords ──────────────────────────────────────────────────────

function buildKeywords(title, category) {
  const base = [title, category, 'system design', 'software engineering', 'interview prep'];
  if (category === 'Low Level Design')
    base.push('LLD', 'design patterns', 'object oriented design', 'SOLID principles');
  if (category === 'High Level Design')
    base.push('HLD', 'distributed systems', 'scalability', 'microservices');
  if (category === 'Backend Design')
    base.push('backend', 'API design', 'databases', 'REST');
  if (category === 'Web Security')
    base.push('CORS', 'XSS', 'CSRF', 'OAuth', 'JWT', 'web security');
  return base.join(', ');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('🚀  Starting pre-render...\n');

  // 1. Load the built index.html as template
  const templatePath = path.join(DIST, 'index.html');
  if (!fs.existsSync(templatePath)) {
    console.error('❌  dist/index.html not found. Run `vite build` first.');
    process.exit(1);
  }
  const template = readFile(templatePath);
  console.log('✅  Loaded dist/index.html as template\n');

  // 2. Load manifest
  const manifestPath = path.join(CONTENT, '_manifest.json');
  const manifest = JSON.parse(readFile(manifestPath) || '[]');
  console.log(`📋  Manifest: ${manifest.length} articles\n`);

  let count = 0;

  // 3. Root route — overwrite dist/index.html directly
  console.log('🏠  Pre-rendering / (root)...');
  const rootHtml = buildHtml(template, {
    title: `${SITE_NAME} — Master System Design | LLD, HLD, Backend & Web Security`,
    description: `${SITE_NAME} is the fastest way to learn Low-Level Design, High-Level Design, Backend Architecture, and Web Security — with interactive mind-maps and practice quizzes.`,
    canonical: SITE_URL,
    ogType: 'website',
    keywords: 'low level design, high level design, system design, backend architecture, web security, LLD, HLD, software engineering interview, design patterns',
    jsonLd: websiteJsonLd(),
  });
  fs.writeFileSync(path.join(DIST, 'index.html'), rootHtml, 'utf-8');
  console.log('  ✓  /\n');
  count++;

  // 4. Static routes
  console.log('📃  Pre-rendering static routes...');
  const staticRoutes = [
    {
      route: '/home',
      title: `${SITE_NAME} — Master System Design | LLD, HLD, Backend & Web Security`,
      description: `${SITE_NAME} is the fastest way to learn Low-Level Design, High-Level Design, Backend Architecture, and Web Security — with interactive mind-maps and practice quizzes.`,
      canonical: `${SITE_URL}/home`,
      ogType: 'website',
      keywords: 'low level design, high level design, system design, backend architecture, web security, LLD, HLD',
      jsonLd: websiteJsonLd(),
    },
    {
      route: '/privacy-policy',
      title: `Privacy Policy | ${SITE_NAME}`,
      description: `Read the privacy policy for ${SITE_NAME}, the system design learning platform.`,
      canonical: `${SITE_URL}/privacy-policy`,
      ogType: 'website',
    },
    {
      route: '/terms',
      title: `Terms and Conditions | ${SITE_NAME}`,
      description: `Read the terms and conditions for using ${SITE_NAME}.`,
      canonical: `${SITE_URL}/terms`,
      ogType: 'website',
    },
  ];

  for (const route of staticRoutes) {
    const html = buildHtml(template, route);
    writeHtml(route.route, html);
    console.log(`  ✓  ${route.route}`);
    count++;
  }

  // 5. Docs routes — /docs/:slug
  console.log('\n📄  Pre-rendering /docs/* routes...');
  for (const item of manifest) {
    const mdPath = path.join(CONTENT, `${item.slug}.md`);
    const raw = readFile(mdPath);
    let bodyText = '';
    if (raw) {
      const { body } = parseFrontmatter(raw);
      bodyText = markdownToPlainText(body);
    }

    const canonical = `${SITE_URL}/docs/${item.slug}`;
    const description = item.description ||
      `Learn ${item.title} — in-depth guide covering concepts, patterns, and real-world examples.`;

    const html = buildHtml(template, {
      title: item.title,
      description,
      canonical,
      ogType: 'article',
      keywords: buildKeywords(item.title, item.category),
      jsonLd: articleJsonLd({ title: item.title, description, canonical }),
      bodyText,
    });

    writeHtml(`/docs/${item.slug}`, html);
    count++;
  }
  console.log(`  ✓  ${manifest.length} docs pages`);

  // 6. Practice routes — /practice/:slug
  const practiceItems = manifest.filter(m => m.hasPractice);
  console.log(`\n🧠  Pre-rendering /practice/* routes (${practiceItems.length})...`);
  for (const item of practiceItems) {
    const mdPath = path.join(CONTENT, 'practice', `${item.slug}.md`);
    const raw = readFile(mdPath);
    let bodyText = '';
    let difficulty = 'Intermediate';
    if (raw) {
      const { meta, body } = parseFrontmatter(raw);
      difficulty = meta.difficulty || 'Intermediate';
      bodyText = markdownToPlainText(body);
    }

    const canonical = `${SITE_URL}/practice/${item.slug}`;
    const title = `${item.title} — Practice Quiz`;
    const description = `Practice quiz for "${item.title}" — test your knowledge with questions at Easy, Medium, and Hard difficulty. Track your progress on this ${SITE_NAME} topic.`;

    const html = buildHtml(template, {
      title,
      description,
      canonical,
      ogType: 'article',
      keywords: `${item.title} quiz, system design practice, interview questions, ${item.category}`,
      jsonLd: quizJsonLd({ title, description, canonical, difficulty }),
      bodyText,
    });

    writeHtml(`/practice/${item.slug}`, html);
    count++;
  }
  console.log(`  ✓  ${practiceItems.length} practice pages`);

  // 7. Mindmap routes — /mindmap/:slug
  const mindmapItems = manifest.filter(m => m.hasMindmap);
  console.log(`\n🗺️   Pre-rendering /mindmap/* routes (${mindmapItems.length})...`);
  for (const item of mindmapItems) {
    const mdPath = path.join(CONTENT, 'mindmap', `${item.slug}.md`);
    const raw = readFile(mdPath);
    let bodyText = '';
    if (raw) {
      const { body } = parseFrontmatter(raw);
      bodyText = markdownToPlainText(body);
    }

    const canonical = `${SITE_URL}/mindmap/${item.slug}`;
    const title = `${item.title} — Mind Map`;
    const description = `Interactive mind-map for "${item.title}" — visualise key concepts, relationships, and patterns at a glance. Part of ${SITE_NAME}'s system design learning platform.`;

    const html = buildHtml(template, {
      title,
      description,
      canonical,
      ogType: 'article',
      keywords: `${item.title} mind map, system design diagram, visual learning, ${item.category}`,
      jsonLd: learningResourceJsonLd({ title, description, canonical }),
      bodyText,
    });

    writeHtml(`/mindmap/${item.slug}`, html);
    count++;
  }
  console.log(`  ✓  ${mindmapItems.length} mindmap pages`);

  console.log(`\n✨  Pre-render complete! ${count} HTML files written to dist/\n`);
  console.log('📊  Summary:');
  console.log(`    Root + static : 4`);
  console.log(`    Docs pages    : ${manifest.length}`);
  console.log(`    Practice pages: ${practiceItems.length}`);
  console.log(`    Mindmap pages : ${mindmapItems.length}`);
  console.log(`    Total         : ${count}\n`);
}

main().catch((err) => {
  console.error('Pre-render failed:', err);
  process.exit(1);
});