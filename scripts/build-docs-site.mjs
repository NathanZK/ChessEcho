#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Stages the GitHub Pages documentation site (#820) for actions/jekyll-build-pages.
 * Copies README.md, API_CONTRACT.md and docs/ with their repository paths intact, so existing
 * relative links keep working. Links to repository files outside the site (source code, configs,
 * unpublished docs) are rewritten to GitHub URLs. A relative link to a missing path, or a `#anchor`
 * that matches no heading of a published Markdown file, fails the build.
 *
 * Usage: node scripts/build-docs-site.mjs [--out=build/docs-site] [--baseurl=/ChessEcho]
 *   [--source-url=https://github.com/<owner>/<repo>/blob/<ref>]
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_ROOTS = ['README.md', 'API_CONTRACT.md', 'docs'];
// The site carries the architecture guides and the source-derived references (#820). Left out:
// working drafts (deleted at ship time), historical archives, one-off experiment and audit records,
// the Graphify graph (regenerated only by hand) and the 5 MB demo GIF (served from GitHub instead).
const EXCLUDED = [
  'docs/staging',
  'docs/archive',
  'docs/experiments',
  'docs/engineering/audit',
  'docs/architecture/graphify',
  'docs/assets/chessEcho_demo.gif',
];

const CONFIG = `title: ChessProbe documentation
description: Architecture guides and source-derived references for ChessProbe.
# Staged pages carry front matter, so README.md only becomes its directory's index with this flag.
readme_index:
  with_frontmatter: true
`;

// Pinned with Subresource Integrity. To upgrade, change the version and recompute the hash:
//   curl -sL <url> | openssl dgst -sha384 -binary | openssl base64 -A
const MERMAID = {
  url: 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js',
  integrity: 'sha384-rbtjAdnIQE/aQJGEgXrVUlMibdfTSa4PQju4HDhN3sR2PmaKFzhEafuePsl9H/9I',
};
const MATHJAX = {
  url: 'https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-chtml.js',
  integrity: 'sha384-AHAnt9ZhGeHIrydA1Kp1L7FN+2UosbF7RQg6C+9Is/a7kDpQ1684C2iH2VWil6r4',
};

// The default Pages theme (primer) includes this file in <head>. It renders ```mermaid fences and
// $...$ / $$...$$ math the way GitHub's Markdown view does.
const HEAD_CUSTOM = `<script>
  window.MathJax = { tex: { inlineMath: [['$', '$'], ['\\\\(', '\\\\)']] } };
</script>
<script defer src="${MATHJAX.url}" integrity="${MATHJAX.integrity}" crossorigin="anonymous"></script>
<script defer src="${MERMAID.url}" integrity="${MERMAID.integrity}" crossorigin="anonymous"></script>
<script>
  document.addEventListener('DOMContentLoaded', () => {
    for (const block of document.querySelectorAll('div.language-mermaid, pre > code.language-mermaid')) {
      const diagram = document.createElement('pre');
      diagram.className = 'mermaid';
      diagram.textContent = block.textContent;
      (block.closest('div.language-mermaid') ?? block.parentElement).replaceWith(diagram);
    }
    mermaid.initialize({ startOnLoad: false });
    mermaid.run();
  });
</script>
`;

const isExcluded = (rel) => EXCLUDED.some((e) => rel === e || rel.startsWith(`${e}/`));
const isPublished = (rel) => !isExcluded(rel) && SITE_ROOTS.some((r) => rel === r || rel.startsWith(`${r}/`));

/** A published directory link only resolves on Pages when the directory has an index page. */
function resolvesOnSite(rel, root) {
  if (!isPublished(rel)) return false;
  const abs = path.join(root, rel);
  if (!fs.statSync(abs).isDirectory()) return true;
  return ['README.md', 'index.md', 'index.html'].some((f) => fs.existsSync(path.join(abs, f)));
}

/** Lines outside fenced code blocks, as [index, line] pairs. */
function proseLines(lines) {
  const out = [];
  let fence = null;
  lines.forEach((line, i) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence ? null : marker;
      return;
    }
    if (!fence) out.push([i, line]);
  });
  return out;
}

/** Plain text of heading Markdown: link and image text kept; backticks, asterisks and tags dropped. */
const headingText = (md) => {
  let text = md.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Repeat until stable so removing one tag cannot expose another (e.g. `<scr<b>ipt>`).
  let previous;
  do {
    previous = text;
    text = text.replace(/<[^>]+>/g, '');
  } while (text !== previous);
  return text.replace(/[`*]/g, '').trim();
};

/** GitHub-style heading anchors (kramdown's GFM parser generates the same ids on Pages). */
export function headingAnchors(text) {
  const anchors = new Set();
  const counts = new Map();
  for (const [, line] of proseLines(text.split('\n'))) {
    for (const m of line.matchAll(/\b(?:id|name)="([^"]+)"/g)) anchors.add(m[1]);
    const h = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (!h) continue;
    const base = headingText(h[1])
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .replace(/ /g, '-');
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    anchors.add(n ? `${base}-${n}` : base);
  }
  return anchors;
}

export function firstHeading(text) {
  for (const [, line] of proseLines(text.split('\n'))) {
    const h = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (h) return headingText(h[1]);
  }
  return null;
}

const LINK_PATTERNS = [
  /(!?\[[^\]]*\]\()(<[^>]+>|[^)\s]+)/g, // inline [text](target) and ![alt](target)
  /^(\s*\[[^\]]+\]:\s*)(\S+)/gm, // reference definitions
  /(\b(?:href|src)=")([^"]+)/g, // raw HTML
];

/**
 * Rewrites one Markdown file's relative links. Returns { text, broken }.
 * Fenced code blocks and inline code spans are left alone.
 */
export function rewriteLinks(text, file, { root, sourceUrl }) {
  const broken = [];
  const anchorCache = new Map();
  const anchorsOf = (rel) => {
    if (!anchorCache.has(rel)) anchorCache.set(rel, headingAnchors(rel === file ? text : fs.readFileSync(path.join(root, rel), 'utf8')));
    return anchorCache.get(rel);
  };
  const checkAnchor = (rel, anchor, target) => {
    if (!anchor || anchor === '#' || !rel.endsWith('.md')) return;
    let id;
    try {
      id = decodeURIComponent(anchor.slice(1)).toLowerCase();
    } catch {
      id = anchor.slice(1).toLowerCase();
    }
    if (![...anchorsOf(rel)].some((a) => a.toLowerCase() === id)) broken.push(`${target} (no heading for ${anchor})`);
  };
  const rewrite = (target, isImage) => {
    const bare = target.replace(/^<|>$/g, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(bare) || bare.startsWith('//')) return target;
    const hash = bare.indexOf('#');
    const rawPath = hash < 0 ? bare : bare.slice(0, hash);
    const anchor = hash < 0 ? undefined : bare.slice(hash);
    if (!rawPath) {
      checkAnchor(file, bare, target);
      return target;
    }
    let rel;
    try {
      rel = path.posix
        .normalize(rawPath.startsWith('/') ? decodeURI(rawPath.slice(1)) : path.posix.join(path.posix.dirname(file), decodeURI(rawPath)))
        .replace(/\/$/, '');
    } catch {
      broken.push(target);
      return target;
    }
    if (rel.startsWith('..') || !fs.existsSync(path.join(root, rel))) {
      broken.push(target);
      return target;
    }
    if (resolvesOnSite(rel, root)) {
      checkAnchor(rel, anchor, target);
      return target;
    }
    const kind = isImage ? 'raw' : fs.statSync(path.join(root, rel)).isDirectory() ? 'tree' : 'blob';
    return `${sourceUrl.replace('/blob/', `/${kind}/`)}/${encodeURI(rel)}${anchor ?? ''}`;
  };

  const lines = text.split('\n');
  for (const [i, line] of proseLines(lines)) {
    // Inline code spans are masked so example links inside them are neither checked nor rewritten.
    const spans = [];
    let l = line.replace(/(`+)[^`]*?\1/g, (s) => `\u0000${spans.push(s) - 1}\u0000`);
    l = LINK_PATTERNS.reduce(
      (acc, re) => acc.replace(re, (_, prefix, target) => prefix + rewrite(target, prefix.startsWith('!') || prefix.startsWith('src'))),
      l,
    );
    lines[i] = l.replace(/\u0000(\d+)\u0000/g, (_, n) => spans[Number(n)]);
  }
  return { text: lines.join('\n'), broken };
}

function walk(rel, root) {
  if (isExcluded(rel)) return [];
  const abs = path.join(root, rel);
  if (!fs.statSync(abs).isDirectory()) return [rel];
  return fs
    .readdirSync(abs)
    .sort()
    .flatMap((name) => walk(`${rel}/${name}`, root));
}

export function buildSite({ root = REPO_ROOT, out, sourceUrl, baseurl = '' }) {
  fs.rmSync(out, { recursive: true, force: true });
  const broken = [];
  for (const rel of SITE_ROOTS.flatMap((r) => walk(r, root))) {
    const dest = path.join(out, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!rel.endsWith('.md')) {
      fs.copyFileSync(path.join(root, rel), dest);
      continue;
    }
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    const result = rewriteLinks(source, rel, { root, sourceUrl });
    broken.push(...result.broken.map((t) => `${rel}: ${t}`));
    // Explicit title: jekyll-titles-from-headings would otherwise read the {% raw %} line below.
    const title = firstHeading(source) ?? path.posix.basename(rel, '.md');
    // {% raw %}: docs contain Mermaid `{{...}}` shapes that Jekyll's Liquid pass would otherwise swallow.
    fs.writeFileSync(dest, `---\ntitle: ${JSON.stringify(title)}\n---\n{% raw %}\n${result.text}\n{% endraw %}\n`);
  }
  // An explicit baseurl keeps theme assets and links working under the project-site path (/<repo>/).
  fs.writeFileSync(path.join(out, '_config.yml'), `${CONFIG}baseurl: ${JSON.stringify(baseurl)}\n`);
  fs.mkdirSync(path.join(out, '_includes'), { recursive: true });
  fs.writeFileSync(path.join(out, '_includes', 'head-custom.html'), HEAD_CUSTOM);
  return broken;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
  const sourceUrl =
    arg('source-url') ??
    (GITHUB_REPOSITORY ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/blob/${GITHUB_SHA}` : 'https://github.com/NathanZK/ChessEcho/blob/main');
  const out = path.resolve(arg('out') ?? path.join(REPO_ROOT, 'build/docs-site'));
  const broken = buildSite({ out, sourceUrl, baseurl: arg('baseurl') ?? '' });
  if (broken.length) {
    console.error(`Broken relative links (${broken.length}):\n${broken.map((b) => `  ${b}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Staged documentation site in ${out}`);
}
