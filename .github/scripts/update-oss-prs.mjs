import fs from 'node:fs';

const GITHUB_API_URL = 'https://api.github.com/graphql';
const REPOS_START_MARKER = '<!-- OSS-REPOS:START -->';
const REPOS_END_MARKER = '<!-- OSS-REPOS:END -->';
const PRS_START_MARKER = '<!-- OSS-PRS:START -->';
const PRS_END_MARKER = '<!-- OSS-PRS:END -->';

const token = process.env.GITHUB_TOKEN;
const username = process.env.GITHUB_USERNAME || 'nphungthinh2601';
const maxPrs = Math.max(1, Number.parseInt(process.env.MAX_PRS || '10', 10) || 10);
const rawMaxRepos = Number.parseInt(process.env.MAX_REPOS || '0', 10);
const maxRepos = Number.isNaN(rawMaxRepos) || rawMaxRepos <= 0 ? 0 : rawMaxRepos; // 0 = show all
const rawMinStars = Number.parseInt(process.env.MIN_STARS ?? '11', 10);
const minStars = Number.isNaN(rawMinStars) ? 11 : Math.max(0, rawMinStars); // > 10 stars
const rawMergedSince = (process.env.MERGED_SINCE ?? '2026-01-01').trim();
const mergedSince = parseMergedSince(rawMergedSince);
const excludedOwners = (process.env.EXCLUDED_OWNERS ?? 'trinhxuanvy')
  .split(',')
  .map((owner) => owner.trim().toLowerCase())
  .filter(Boolean);
const readmePath = process.env.README_PATH || 'README.md';
const numberFormatter = new Intl.NumberFormat('en-US');

function parseMergedSince(value) {
  if (!value) {
    return null;
  }
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value;
  const ms = Date.parse(isoCandidate);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid MERGED_SINCE value "${value}". Expected YYYY-MM-DD or ISO-8601 timestamp.`);
  }
  const iso = new Date(ms).toISOString();
  return {
    ms,
    iso,
    date: /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : iso.slice(0, 10),
  };
}

if (!token) {
  console.error('Error: GITHUB_TOKEN environment variable is required.');
  process.exit(1);
}

const USER_ID_QUERY = `
  query ($login: String!) {
    user(login: $login) {
      id
    }
  }
`;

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
    if (!payload.data) {
      throw new Error(`GitHub GraphQL errors: ${JSON.stringify(payload.errors)}`);
    }
    console.warn(`GitHub GraphQL partial errors: ${JSON.stringify(payload.errors)}`);
  }

  return payload.data;
}

async function fetchUserId(login) {
  const data = await graphql(USER_ID_QUERY, { login });
  return data?.user?.id ?? null;
}

async function fetchRepoCommitCounts(repos, userId) {
  const commitCounts = new Map();
  if (!userId || repos.length === 0) {
    return commitCounts;
  }

  const chunkSize = 20;
  for (let i = 0; i < repos.length; i += chunkSize) {
    const chunk = repos.slice(i, i + chunkSize);
    const variableDefs = ['$userId: ID!'];
    const variables = { userId };
    if (mergedSince) {
      variableDefs.push('$since: GitTimestamp!');
      variables.since = mergedSince.iso;
    }
    const historyArgs = mergedSince
      ? 'author: { id: $userId }, since: $since'
      : 'author: { id: $userId }';
    const fields = [];

    chunk.forEach((repo, index) => {
      const [owner, name] = repo.nameWithOwner.split('/');
      const ownerVar = `o${index}`;
      const nameVar = `n${index}`;
      variableDefs.push(`$${ownerVar}: String!`, `$${nameVar}: String!`);
      variables[ownerVar] = owner;
      variables[nameVar] = name;
      fields.push(`
        r${index}: repository(owner: $${ownerVar}, name: $${nameVar}) {
          defaultBranchRef {
            target {
              ... on Commit {
                history(${historyArgs}) {
                  totalCount
                }
              }
            }
          }
        }
      `);
    });

    const query = `query (${variableDefs.join(', ')}) { ${fields.join('\n')} }`;
    const data = await graphql(query, variables);

    chunk.forEach((repo, index) => {
      const count = data?.[`r${index}`]?.defaultBranchRef?.target?.history?.totalCount;
      if (typeof count === 'number') {
        commitCounts.set(repo.nameWithOwner, count);
      }
    });
  }

  return commitCounts;
}

async function fetchMergedOssPrs(user) {
  const excludedOwnerSet = new Set([user.toLowerCase(), ...excludedOwners]);
  const ownerExclusions = [...excludedOwnerSet].map((owner) => `-user:${owner}`).join(' ');
  const mergedFilter = mergedSince ? `merged:>=${mergedSince.date}` : '';
  const searchQuery = [
    'is:pr',
    'is:merged',
    'is:public',
    `author:${user}`,
    ownerExclusions,
    mergedFilter,
    'sort:updated-desc',
  ]
    .filter(Boolean)
    .join(' ');
  const byUrl = new Map();
  let cursor = null;
  let issueCount = 0;
  let rawCount = 0;
  let pages = 0;
  const maxPages = 10; // GitHub Search API caps results at 1,000 items

  while (pages < maxPages) {
    const data = await graphql(QUERY, { searchQuery, cursor });
    const search = data?.search;
    if (!search) {
      throw new Error('GitHub GraphQL search response was empty.');
    }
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
      if (mergedSince && Date.parse(node.mergedAt) < mergedSince.ms) {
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

  const repoMap = new Map();
  for (const pr of prs) {
    const key = pr.repository.nameWithOwner;
    const existing = repoMap.get(key);
    if (existing) {
      existing.prCount += 1;
      existing.stargazerCount = Math.max(existing.stargazerCount, pr.repository.stargazerCount ?? 0);
    } else {
      repoMap.set(key, {
        nameWithOwner: key,
        url: pr.repository.url,
        stargazerCount: pr.repository.stargazerCount ?? 0,
        prCount: 1,
      });
    }
  }

  const repoList = [...repoMap.values()];
  const userId = await fetchUserId(user);
  const commitCounts = await fetchRepoCommitCounts(repoList, userId);

  const repos = repoList
    .map((repo) => {
      const defaultBranchCommits = commitCounts.get(repo.nameWithOwner);
      const hasDefaultBranchCommits = typeof defaultBranchCommits === 'number' && defaultBranchCommits > 0;
      return {
        ...repo,
        commitCount: hasDefaultBranchCommits ? defaultBranchCommits : repo.prCount,
        hasDefaultBranchCommits,
      };
    })
    .sort((a, b) => {
      if (b.stargazerCount !== a.stargazerCount) {
        return b.stargazerCount - a.stargazerCount;
      }
      if (b.commitCount !== a.commitCount) {
        return b.commitCount - a.commitCount;
      }
      return a.nameWithOwner.localeCompare(b.nameWithOwner);
    });

  const totalPrs = prs.length;
  const uniqueRepos = repos.length;
  const truncated = issueCount > rawCount;

  return { prs, repos, totalPrs, uniqueRepos, truncated };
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

function buildReposSection({ repos, truncated }) {
  if (repos.length === 0) {
    return '_No merged open-source repositories found yet._';
  }

  const displayedRepos = maxRepos > 0 ? repos.slice(0, maxRepos) : repos;
  const totalCommits = repos.reduce((sum, repo) => sum + repo.commitCount, 0);
  const repoLabel = repos.length === 1 ? 'repository' : 'repositories';
  const commitLabel = totalCommits === 1 ? 'commit' : 'commits';
  const repoCountText = truncated ? `${repos.length}+` : `${repos.length}`;
  const commitCountText = truncated ? `${totalCommits}+` : `${totalCommits}`;
  const suffix =
    repos.length > displayedRepos.length ? ` *(showing top ${displayedRepos.length} by stars)*` : '';
  const encodedUser = encodeURIComponent(username);

  const lines = [
    `**${repoCountText} ${repoLabel}** · **${commitCountText} ${commitLabel}**${suffix}`,
    '',
    '| Repository | Stars | Commits |',
    '| :--- | ---: | ---: |',
  ];

  for (const repo of displayedRepos) {
    const repoCell = `[\`${repo.nameWithOwner}\`](${repo.url})`;
    const starsCell = numberFormatter.format(repo.stargazerCount);
    const sinceQueryParam = mergedSince ? `&since=${encodeURIComponent(mergedSince.date)}` : '';
    const sincePullsQualifier = mergedSince ? `+merged%3A%3E%3D${encodeURIComponent(mergedSince.date)}` : '';
    const commitsUrl = repo.hasDefaultBranchCommits
      ? `${repo.url}/commits?author=${encodedUser}${sinceQueryParam}`
      : `${repo.url}/pulls?q=is%3Apr+is%3Amerged+author%3A${encodedUser}${sincePullsQualifier}`;
    const commitsCell = `[${numberFormatter.format(repo.commitCount)}](${commitsUrl})`;

    lines.push(`| ${repoCell} | ${starsCell} | ${commitsCell} |`);
  }

  return lines.join('\n');
}

function buildPrsSection({ prs, totalPrs, uniqueRepos, truncated }) {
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

function replaceMarkerSection(content, startMarker, endMarker, section) {
  const startIdx = content.indexOf(startMarker);
  const endIdx = content.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Markers "${startMarker}" and "${endMarker}" were not found in ${readmePath}.`,
    );
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalizedSection = section.replace(/\r?\n/g, eol);
  const before = content.slice(0, startIdx + startMarker.length);
  const after = content.slice(endIdx);
  return `${before}${eol}${normalizedSection}${eol}${after}`;
}

function updateReadme(content, reposSection, prsSection) {
  const withRepos = replaceMarkerSection(content, REPOS_START_MARKER, REPOS_END_MARKER, reposSection);
  return replaceMarkerSection(withRepos, PRS_START_MARKER, PRS_END_MARKER, prsSection);
}

async function main() {
  const stats = await fetchMergedOssPrs(username);
  const reposSection = buildReposSection(stats);
  const prsSection = buildPrsSection(stats);
  const currentReadme = fs.readFileSync(readmePath, 'utf8');
  const updatedReadme = updateReadme(currentReadme, reposSection, prsSection);

  if (updatedReadme === currentReadme) {
    console.log(`No changes needed (${stats.totalPrs} merged OSS PRs across ${stats.uniqueRepos} repos).`);
    return;
  }

  fs.writeFileSync(readmePath, updatedReadme, 'utf8');
  console.log(
    `Updated ${readmePath}: ${stats.totalPrs} merged OSS PRs across ${stats.uniqueRepos} repos (showing top ${Math.min(maxPrs, stats.prs.length)} PRs).`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
