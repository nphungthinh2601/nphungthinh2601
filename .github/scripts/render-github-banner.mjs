const numberFormatter = new Intl.NumberFormat('en-US');

const THEMES = {
  light: {
    bg: '#FFFFFF',
    border: '#D1D0D3',
    divider: '#D1D0D3',
    barBg: '#D1D0D3',
    textPrimary: '#171321',
    textSecondary: '#74717A',
    textAccent: '#1F6FEB',
    brandText: '#1F2328',
    shieldOuter: '#2DA44E',
    shieldInner: '#1A7F37',
    gradStart: '#2DA44E',
    gradMid: '#1F6FEB',
    gradEnd: '#8250DF',
  },
  dark: {
    bg: '#18171C',
    border: '#45424D',
    divider: '#45424D',
    barBg: '#45424D',
    textPrimary: '#FFFFFF',
    textSecondary: '#A2A1A6',
    textAccent: '#79C0FF',
    brandText: '#E6EDF3',
    shieldOuter: '#3FB950',
    shieldInner: '#238636',
    gradStart: '#3FB950',
    gradMid: '#58A6FF',
    gradEnd: '#BC8CFF',
  },
};

const ICONS = {
  mergedPr:
    '<path fill="currentColor" fill-rule="evenodd" d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z" clip-rule="evenodd"/>',
  prOpened:
    '<path fill="currentColor" fill-rule="evenodd" d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" clip-rule="evenodd"/>',
  commit:
    '<path fill="currentColor" fill-rule="evenodd" d="M11.93 8.5a4.002 4.002 0 0 1-7.86 0H.75a.75.75 0 0 1 0-1.5h3.32a4.002 4.002 0 0 1 7.86 0h3.32a.75.75 0 0 1 0 1.5Zm-1.43-.75a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z" clip-rule="evenodd"/>',
  review:
    '<path fill="currentColor" fill-rule="evenodd" d="M8 2c1.981 0 3.671.992 4.933 2.078 1.27 1.091 2.187 2.345 2.637 3.023a1.62 1.62 0 0 1 0 1.798c-.45.678-1.367 1.932-2.637 3.023C11.67 13.008 9.981 14 8 14c-1.981 0-3.671-.992-4.933-2.078C1.797 10.83.88 9.576.43 8.898a1.62 1.62 0 0 1 0-1.798c.45-.677 1.367-1.931 2.637-3.022C4.33 2.992 6.019 2 8 2ZM1.679 7.932a.12.12 0 0 0 0 .136c.411.622 1.241 1.75 2.366 2.717C5.176 11.758 6.527 12.5 8 12.5c1.473 0 2.825-.742 3.955-1.715 1.124-.967 1.954-2.096 2.366-2.717a.12.12 0 0 0 0-.136c-.412-.621-1.242-1.75-2.366-2.717C10.824 4.242 9.473 3.5 8 3.5c-1.473 0-2.825.742-3.955 1.715-1.124.967-1.954 2.096-2.366 2.717ZM8 10a2 2 0 1 1-.001-3.999A2 2 0 0 1 8 10Z" clip-rule="evenodd"/>',
  repo:
    '<path fill="currentColor" fill-rule="evenodd" d="M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8Z" clip-rule="evenodd"/>',
  issue:
    '<path fill="currentColor" fill-rule="evenodd" d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" clip-rule="evenodd"/>',
  octocat:
    '<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>',
};

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCompactStars(stars) {
  if (stars >= 1_000_000) {
    return `${(stars / 1_000_000).toFixed(1)}M`;
  }
  if (stars >= 1_000) {
    return `${(stars / 1_000).toFixed(1)}k`;
  }
  return numberFormatter.format(stars);
}

function renderMetricBar({ x, y, label, value, maxVal, color, icon }) {
  const barWidth = 200;
  const fillWidth = maxVal > 0 && value > 0 ? Math.max(4, (value / maxVal) * barWidth) : 0;
  const formatted = numberFormatter.format(value);

  return [
    `    <rect class="bar-background" x="${x}" y="${y}" width="${barWidth}" height="5" rx="2"/>`,
    `    <rect x="${x}" y="${y}" width="${fillWidth.toFixed(1)}" height="5" fill="${color}" rx="2"/>`,
    `    <svg x="${x}" y="${y + 12}" width="12" height="12" viewBox="0 0 16 16" color="${color}">${icon}</svg>`,
    `    <text class="text-primary" x="${x + 20}" y="${y + 20}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="12" font-weight="500">${escapeXml(label)}</text>`,
    `    <text class="text-accent" x="${x + barWidth}" y="${y + 20}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="12" font-weight="700" text-anchor="end">${escapeXml(formatted)}</text>`,
  ].join('\n');
}

function renderGitHubContributorBannerSvg({ username, stats, sinceDate = null, theme = 'light' }) {
  const t = THEMES[theme];
  if (!t) {
    throw new Error(`Unsupported theme "${theme}".`);
  }

  const mergedPrs = stats?.mergedPrs ?? 0;
  const prsOpened = stats?.prsOpened ?? mergedPrs;
  const ossCommits = stats?.ossCommits ?? 0;
  const reviews = stats?.reviews ?? 0;
  const ossRepos = stats?.ossRepos ?? 0;
  const issues = stats?.issues ?? 0;
  const totalStars = stats?.totalStars ?? 0;

  const metrics = [
    { x: 165, y: 72, label: 'Merged PRs', value: mergedPrs, color: '#2DA44E', icon: ICONS.mergedPr },
    { x: 165, y: 112, label: 'PRs Opened', value: prsOpened, color: '#8250DF', icon: ICONS.prOpened },
    { x: 390, y: 72, label: 'OSS Commits', value: ossCommits, color: '#1F6FEB', icon: ICONS.commit },
    { x: 390, y: 112, label: 'Reviews', value: reviews, color: '#D29922', icon: ICONS.review },
    { x: 620, y: 72, label: 'OSS Repos', value: ossRepos, color: '#39C5CF', icon: ICONS.repo },
    { x: 620, y: 112, label: 'Issues', value: issues, color: '#DB61A2', icon: ICONS.issue },
  ];

  const maxVal = Math.max(...metrics.map((m) => m.value), 1);
  const bars = metrics.map((m) => renderMetricBar({ ...m, maxVal })).join('\n');

  const footerMetaParts = [];
  if (totalStars > 0) {
    footerMetaParts.push(`${formatCompactStars(totalStars)}★ repos`);
  }
  if (sinceDate) {
    footerMetaParts.push(`Since ${sinceDate}`);
  }
  const footerMeta = footerMetaParts.join(' · ');

  const safeUser = escapeXml(`@${username}`);
  const mergedText = escapeXml(numberFormatter.format(mergedPrs));

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="200" viewBox="0 0 840 200" role="img" aria-label="GitHub Contributor Stats for ${safeUser}">`,
    `  <title>GitHub Contributor Stats</title>`,
    '  <defs>',
    '    <linearGradient id="github-gradient" x1="0%" y1="0%" x2="100%" y2="0%">',
    `      <stop offset="0%" style="stop-color:${t.gradStart};stop-opacity:1"/>`,
    `      <stop offset="50%" style="stop-color:${t.gradMid};stop-opacity:1"/>`,
    `      <stop offset="100%" style="stop-color:${t.gradEnd};stop-opacity:1"/>`,
    '    </linearGradient>',
    '    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">',
    '      <feGaussianBlur in="SourceAlpha" stdDeviation="3"/>',
    '      <feOffset dx="0" dy="2" result="offsetblur"/>',
    '      <feComponentTransfer><feFuncA type="linear" slope="0.2"/></feComponentTransfer>',
    '      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>',
    '    </filter>',
    '  </defs>',
    '  <style>',
    `    .background { fill: ${t.bg}; }`,
    `    .text-primary { fill: ${t.textPrimary}; }`,
    `    .text-secondary { fill: ${t.textSecondary}; }`,
    `    .divider { stroke: ${t.divider}; }`,
    `    .bar-background { fill: ${t.barBg}; }`,
    `    .border { stroke: ${t.border}; }`,
    `    .text-accent { fill: ${t.textAccent}; }`,
    '  </style>',
    '  <rect class="background" width="840" height="200" rx="8"/>',
    '  <rect class="border" x="0.5" y="0.5" width="839" height="199" rx="8" fill="none" stroke-width="1"/>',
    '  <rect width="840" height="5" fill="url(#github-gradient)" rx="8" ry="0"/>',
    '  <g>',
    '    <svg x="38" y="20" width="70" height="70" viewBox="0 0 200 200" filter="url(#shadow)">',
    `      <path d="M52 15C40.954 15 32 23.954 32 35v71.77c0 10.408 4.057 20.406 11.309 27.871l42.345 43.591c7.855 8.086 20.837 8.086 28.692 0l42.345-43.591C163.943 127.176 168 117.178 168 106.77V35c0-11.046-8.954-20-20-20H52Z" fill="${t.shieldOuter}"/>`,
    `      <circle cx="100" cy="90" r="44" fill="${t.shieldInner}"/>`,
    `      <g transform="translate(68, 58) scale(4)" fill="#FFFFFF">${ICONS.octocat}</g>`,
    '    </svg>',
    `    <text class="text-secondary" x="73" y="102" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="11" font-weight="600" text-anchor="middle">Merged PRs</text>`,
    `    <text class="text-primary" x="73" y="130" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="28" font-weight="700" text-anchor="middle">${mergedText}</text>`,
    '  </g>',
    '  <line class="divider" x1="145" y1="20" x2="145" y2="140" stroke-width="1"/>',
    `  <text class="text-primary" x="820" y="42" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="14" text-decoration="underline" font-weight="600" text-anchor="end">${safeUser}</text>`,
    '  <g>',
    bars,
    '  </g>',
    '  <line class="divider" x1="20" y1="150" x2="820" y2="150" stroke-width="1"/>',
    `  <g transform="translate(20, 163) scale(1.1)" fill="${t.brandText}">${ICONS.octocat}</g>`,
    `  <text x="44" y="176" fill="${t.brandText}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="12" font-weight="700">GitHub Open Source Contributor</text>`,
    footerMeta
      ? `  <text class="text-secondary" x="820" y="176" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="11" text-anchor="end">${escapeXml(footerMeta)}</text>`
      : '',
    '</svg>',
    '',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export { formatCompactStars, renderGitHubContributorBannerSvg };
