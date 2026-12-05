import fs from 'node:fs';

const GITHUB_API_URL = 'https://api.github.com/graphql';
const START_MARKER = '<!-- OSS-PRS:START -->';
const END_MARKER = '<!-- OSS-PRS:END -->';

const token = process.env.GITHUB_TOKEN;
const username = process.env.GITHUB_USERNAME || 'nphungthinh2601';
const maxPrs = Math.max(1, Number.parseInt(process.env.MAX_PRS || '10', 10) || 10);
const rawMinStars = Number.parseInt(process.env.MIN_STARS ?? '11', 10);
const minStars = Number.isNaN(rawMinStars) ? 11 : Math.max(0, rawMinStars); // > 10 stars
const excludedOwners = (process.env.EXCLUDED_OWNERS ?? 'trinhxuanvy')
  .split(',')
  .map((owner) => owner.trim().toLowerCase())
  .filter(Boolean);
const readmePath = process.env.README_PATH || 'README.md';

if (!token) {
  console.error('Error: GITHUB_TOKEN environment variable is required.');
  process.exit(1);
}

const QUERY = `
  query ($searchQuery: String!, $cursor: String) {
    search(query: $searchQuery, type: ISSUE, first: 100, after: $cursor) {
      issueCount
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        ... on PullRequest {
          number
          title
          url
          mergedAt
          repository {
            nameWithOwner
            url
            isPrivate
            stargazerCount
          }
          mergeCommit {
            abbreviatedOid
            commitUrl
          }
          commits(last: 1) {
            nodes {
              commit {
                abbreviatedOid
                commitUrl
              }
            }
          }
        }
      }
    }
  }
`;

async function graphql(query, variables) {
  const response = await fetch(GITHUB_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': `${username}-profile-readme-updater`,
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub GraphQL API failed (${response.status}): ${body}`);
  }

  const payload = await response.json();
  if (payload.errors?.length) {
    if (!payload.data?.search) {
      throw new Error(`GitHub GraphQL errors: ${JSON.stringify(payload.errors)}`);
    }
    console.warn(`GitHub GraphQL partial errors: ${JSON.stringify(payload.errors)}`);
  }

  return payload.data;
}

async function fetchMergedOssPrs(user) {
  const excludedOwnerSet = new Set([user.toLowerCase(), ...excludedOwners]);
  const ownerExclusions = [...excludedOwnerSet].map((owner) => `-user:${owner}`).join(' ');
  const searchQuery = `is:pr is:merged is:public author:${user} ${ownerExclusions} sort:updated-desc`;
  const byUrl = new Map();
  let cursor = null;
  let issueCount = 0;
  let rawCount = 0;
  let pages = 0;
  const maxPages = 10; // GitHub Search API caps results at 1,000 items

  while (pages < maxPages) {
    const data = await graphql(QUERY, { searchQuery, cursor });
    const search = data.search;
    issueCount = search.issueCount;
    rawCount += search.nodes.length;

    for (const node of search.nodes) {
      if (!node?.url || !node.mergedAt || !node.repository || node.repository.isPrivate) {
        continue;
      }
      const owner = node.repository.nameWithOwner.split('/')[0].toLowerCase();
      if (excludedOwnerSet.has(owner)) {
        continue;
      }
      if ((node.repository.stargazerCount ?? 0) < minStars) {
        continue;
      }
      byUrl.set(node.url, node);
    }

    pages += 1;
    if (!search.pageInfo.hasNextPage || !search.pageInfo.endCursor) {
      break;
    }
    cursor = search.pageInfo.endCursor;
  }

  const prs = [...byUrl.values()].sort(
    (a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt),
  );

  const totalPrs = prs.length;
  const uniqueRepos = new Set(prs.map((pr) => pr.repository.nameWithOwner)).size;
  const truncated = issueCount > rawCount;

  return { prs, totalPrs, uniqueRepos, truncated };
}

function formatPrTitle(text, maxLength = 68) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = [...normalized];
  const truncated =
    chars.length <= maxLength
      ? normalized
      : `${chars.slice(0, maxLength - 1).join('').trimEnd()}…`;

  return truncated
    .replace(/([|\\[\]])/g, '\\$1')
    .replace(/`/g, '&#96;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatCommitCell(pr) {
  const commit = pr.mergeCommit ?? pr.commits?.nodes?.[0]?.commit ?? null;
  if (!commit?.abbreviatedOid || !commit?.commitUrl) {
    return '—';
  }
  return `[\`${commit.abbreviatedOid}\`](${commit.commitUrl})`;
}

function buildSection({ prs, totalPrs, uniqueRepos, truncated }) {
  if (totalPrs === 0 || prs.length === 0) {
    return '_No merged open-source pull requests found yet._';
  }

  const recentPrs = prs.slice(0, maxPrs);
  const prLabel = totalPrs === 1 ? 'merged PR' : 'merged PRs';
  const repoLabel = uniqueRepos === 1 ? 'repository' : 'repositories';
  const prCountText = truncated ? `${totalPrs}+` : `${totalPrs}`;
  const repoCountText = truncated ? `${uniqueRepos}+` : `${uniqueRepos}`;
  const suffix = totalPrs > recentPrs.length ? ` *(showing ${recentPrs.length} most recent)*` : '';

  const lines = [
    `**${prCountText} ${prLabel}** across **${repoCountText} ${repoLabel}**${suffix}`,
    '',
    '| Repository | Pull Request | Commit | Merged |',
    '| :--- | :--- | :--- | :--- |',
  ];

  for (const pr of recentPrs) {
    const repoCell = `[\`${pr.repository.nameWithOwner}\`](${pr.repository.url})`;
    const title = formatPrTitle(pr.title);
    const prCell = `[${title} (#${pr.number})](${pr.url})`;
    const commitCell = formatCommitCell(pr);
    const mergedDate = pr.mergedAt.slice(0, 10);

    lines.push(`| ${repoCell} | ${prCell} | ${commitCell} | ${mergedDate} |`);
  }

  return lines.join('\n');
}

function updateReadme(content, section) {
  const startIdx = content.indexOf(START_MARKER);
  const endIdx = content.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Markers "${START_MARKER}" and "${END_MARKER}" were not found in ${readmePath}.`,
    );
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalizedSection = section.replace(/\r?\n/g, eol);
  const before = content.slice(0, startIdx + START_MARKER.length);
  const after = content.slice(endIdx);
  return `${before}${eol}${normalizedSection}${eol}${after}`;
}

async function main() {
  const stats = await fetchMergedOssPrs(username);
  const section = buildSection(stats);
  const currentReadme = fs.readFileSync(readmePath, 'utf8');
  const updatedReadme = updateReadme(currentReadme, section);

  if (updatedReadme === currentReadme) {
    console.log(`No changes needed (${stats.totalPrs} merged OSS PRs across ${stats.uniqueRepos} repos).`);
    return;
  }

  fs.writeFileSync(readmePath, updatedReadme, 'utf8');
  console.log(
    `Updated ${readmePath}: ${stats.totalPrs} merged OSS PRs across ${stats.uniqueRepos} repos (showing top ${Math.min(maxPrs, stats.prs.length)}).`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
