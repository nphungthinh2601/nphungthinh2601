import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GITHUB_API_URL = 'https://api.github.com/graphql';
const REPOS_START_MARKER = '<!-- OSS-REPOS:START -->';
const REPOS_END_MARKER = '<!-- OSS-REPOS:END -->';
const PRS_START_MARKER = '<!-- OSS-PRS:START -->';
const PRS_END_MARKER = '<!-- OSS-PRS:END -->';

const numberFormatter = new Intl.NumberFormat('en-US');

function parsePositiveInt(rawValue, fallback) {
  const parsed = Number.parseInt(rawValue ?? '', 10);
  return Number.isNaN(parsed) || parsed < 1 ? fallback : parsed;
}

function parseNonNegativeInt(rawValue, fallback) {
  const parsed = Number.parseInt(rawValue ?? '', 10);
  return Number.isNaN(parsed) || parsed < 0 ? fallback : parsed;
}

function loadConfig(env = process.env) {
  const maxPrs = parsePositiveInt(env.MAX_PRS, 10);
  const prPageSize = parsePositiveInt(env.PR_PAGE_SIZE, maxPrs);
  const readmeMaxPrs = parseNonNegativeInt(env.README_MAX_PRS, 100);
  const maxRepos = parsePositiveInt(env.MAX_REPOS, 10);
  const repoPageSize = parsePositiveInt(env.REPO_PAGE_SIZE, maxRepos);
  const readmeMaxRepos = parseNonNegativeInt(env.README_MAX_REPOS, 100);
  const minStars = parseNonNegativeInt(env.MIN_STARS, 11); // > 10 stars
  const rawMergedSince = (env.MERGED_SINCE ?? '2026-01-01').trim();

  return {
    token: env.GITHUB_TOKEN || '',
    username: env.GITHUB_USERNAME || 'nphungthinh2601',
    maxPrs,
    prPageSize,
    readmeMaxPrs,
    maxRepos,
    repoPageSize,
    readmeMaxRepos,
    minStars,
    mergedSince: parseMergedSince(rawMergedSince),
    excludedOwners: (env.EXCLUDED_OWNERS ?? 'trinhxuanvy')
      .split(',')
      .map((owner) => owner.trim().toLowerCase())
      .filter(Boolean),
    readmePath: env.README_PATH || 'README.md',
    contributionsPath: env.CONTRIBUTIONS_PATH || 'CONTRIBUTIONS.md',
  };
}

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

async function graphql(query, variables, config) {
  const response = await fetch(GITHUB_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json',
      'User-Agent': `${config.username}-profile-readme-updater`,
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

async function fetchUserId(login, config) {
  const data = await graphql(USER_ID_QUERY, { login }, config);
  return data?.user?.id ?? null;
}

async function fetchRepoCommitCounts(repos, userId, config) {
  const commitCounts = new Map();
  if (!userId || repos.length === 0) {
    return commitCounts;
  }

  const chunkSize = 20;
  for (let i = 0; i < repos.length; i += chunkSize) {
    const chunk = repos.slice(i, i + chunkSize);
    const variableDefs = ['$userId: ID!'];
    const variables = { userId };
    if (config.mergedSince) {
      variableDefs.push('$since: GitTimestamp!');
      variables.since = config.mergedSince.iso;
    }
    const historyArgs = config.mergedSince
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
    const data = await graphql(query, variables, config);

    chunk.forEach((repo, index) => {
      const count = data?.[`r${index}`]?.defaultBranchRef?.target?.history?.totalCount;
      if (typeof count === 'number') {
        commitCounts.set(repo.nameWithOwner, count);
      }
    });
  }

  return commitCounts;
}

async function fetchMergedOssPrs(config) {
  const user = config.username;
  const excludedOwnerSet = new Set([user.toLowerCase(), ...config.excludedOwners]);
  const ownerExclusions = [...excludedOwnerSet].map((owner) => `-user:${owner}`).join(' ');
  const mergedFilter = config.mergedSince ? `merged:>=${config.mergedSince.date}` : '';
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
    const data = await graphql(QUERY, { searchQuery, cursor }, config);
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
      if ((node.repository.stargazerCount ?? 0) < config.minStars) {
        continue;
      }
      if (config.mergedSince && Date.parse(node.mergedAt) < config.mergedSince.ms) {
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
  const userId = await fetchUserId(user, config);
  const commitCounts = await fetchRepoCommitCounts(repoList, userId, config);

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

function formatCount(value, truncated) {
  const formatted = numberFormatter.format(value);
  return truncated ? `${formatted}+` : formatted;
}

function toPosixRelative(fromFile, toFile) {
  const rel = path.relative(path.dirname(path.resolve(fromFile)), path.resolve(toFile));
  return rel.split(path.sep).join('/');
}

function renderReposTable(repos, config) {
  const encodedUser = encodeURIComponent(config.username);
  const sinceQueryParam = config.mergedSince
    ? `&since=${encodeURIComponent(config.mergedSince.date)}`
    : '';
  const sincePullsQualifier = config.mergedSince
    ? `+merged%3A%3E%3D${encodeURIComponent(config.mergedSince.date)}`
    : '';

  const lines = [
    '| Repository | Stars | Commits |',
    '| :--- | ---: | ---: |',
  ];

  for (const repo of repos) {
    const repoCell = `[\`${repo.nameWithOwner}\`](${repo.url})`;
    const starsCell = numberFormatter.format(repo.stargazerCount);
    const commitsUrl = repo.hasDefaultBranchCommits
      ? `${repo.url}/commits?author=${encodedUser}${sinceQueryParam}`
      : `${repo.url}/pulls?q=is%3Apr+is%3Amerged+author%3A${encodedUser}${sincePullsQualifier}`;
    const commitsCell = `[${numberFormatter.format(repo.commitCount)}](${commitsUrl})`;

    lines.push(`| ${repoCell} | ${starsCell} | ${commitsCell} |`);
  }

  return lines.join('\n');
}

function renderPrsTable(prs) {
  const lines = [
    '| Repository | Pull Request | Commit | Merged |',
    '| :--- | :--- | :--- | :--- |',
  ];

  for (const pr of prs) {
    const repoCell = `[\`${pr.repository.nameWithOwner}\`](${pr.repository.url})`;
    const title = formatPrTitle(pr.title);
    const prCell = `[${title} (#${pr.number})](${pr.url})`;
    const commitCell = formatCommitCell(pr);
    const mergedDate = pr.mergedAt.slice(0, 10);

    lines.push(`| ${repoCell} | ${prCell} | ${commitCell} | ${mergedDate} |`);
  }

  return lines.join('\n');
}

function formatMoreSummary(chunk, totalText, singularLabel, pluralLabel) {
  const count = chunk.items.length;
  const label = count === 1 ? singularLabel : pluralLabel;
  const range =
    chunk.start === chunk.end
      ? numberFormatter.format(chunk.start)
      : `${numberFormatter.format(chunk.start)}–${numberFormatter.format(chunk.end)}`;
  return `Show ${numberFormatter.format(count)} more ${label} (${range} of ${totalText})`;
}

function buildNestedDetails(items, startOffset, pageSize, renderTable, formatSummary) {
  if (items.length === 0) {
    return '';
  }

  const chunks = [];
  for (let i = 0; i < items.length; i += pageSize) {
    const slice = items.slice(i, i + pageSize);
    const start = startOffset + i + 1;
    const end = start + slice.length - 1;
    chunks.push({ start, end, items: slice });
  }

  let nestedBlock = '';
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    const chunk = chunks[i];
    const parts = [
      '<details>',
      `<summary>${formatSummary(chunk)}</summary>`,
      '',
      renderTable(chunk.items),
    ];
    if (nestedBlock) {
      parts.push('', nestedBlock);
    }
    parts.push('', '</details>');
    nestedBlock = parts.join('\n');
  }

  return nestedBlock;
}

function buildReposSection({ repos, truncated }, config) {
  if (repos.length === 0) {
    return {
      content: '_No merged open-source repositories found yet._',
      hasOverflow: false,
      readmeCount: 0,
    };
  }

  const effectiveReadmeMax =
    config.readmeMaxRepos > 0 ? Math.max(config.maxRepos, config.readmeMaxRepos) : repos.length;
  const readmeRepos = repos.slice(0, effectiveReadmeMax);
  const initialRepos = readmeRepos.slice(0, config.maxRepos);
  const remainingRepos = readmeRepos.slice(config.maxRepos);
  const hasOverflow = repos.length > readmeRepos.length;

  const totalCommits = repos.reduce((sum, repo) => sum + repo.commitCount, 0);
  const repoLabel = repos.length === 1 ? 'repository' : 'repositories';
  const commitLabel = totalCommits === 1 ? 'commit' : 'commits';
  const repoCountText = formatCount(repos.length, truncated);
  const commitCountText = formatCount(totalCommits, truncated);
  const suffix = hasOverflow
    ? ` *(showing top ${numberFormatter.format(readmeRepos.length)} by stars)*`
    : '';

  const parts = [
    `**${repoCountText} ${repoLabel}** · **${commitCountText} ${commitLabel}**${suffix}`,
    '',
    renderReposTable(initialRepos, config),
  ];

  if (remainingRepos.length > 0) {
    const details = buildNestedDetails(
      remainingRepos,
      initialRepos.length,
      config.repoPageSize,
      (slice) => renderReposTable(slice, config),
      (chunk) => formatMoreSummary(chunk, repoCountText, 'repository', 'repositories'),
    );
    parts.push('', details);
  }

  if (hasOverflow) {
    const contributionsHref = toPosixRelative(config.readmePath, config.contributionsPath);
    parts.push('', `[View all ${repoCountText} ${repoLabel} →](${contributionsHref}#contributed-repositories)`);
  }

  return {
    content: parts.join('\n'),
    hasOverflow,
    readmeCount: readmeRepos.length,
  };
}

function buildPrsSection({ prs, totalPrs, uniqueRepos, truncated }, config) {
  if (totalPrs === 0 || prs.length === 0) {
    return {
      content: '_No merged open-source pull requests found yet._',
      hasOverflow: false,
      readmeCount: 0,
    };
  }

  const effectiveReadmeMax =
    config.readmeMaxPrs > 0 ? Math.max(config.maxPrs, config.readmeMaxPrs) : prs.length;
  const readmePrs = prs.slice(0, effectiveReadmeMax);
  const initialPrs = readmePrs.slice(0, config.maxPrs);
  const remainingPrs = readmePrs.slice(config.maxPrs);
  const hasOverflow = prs.length > readmePrs.length;

  const prLabel = totalPrs === 1 ? 'merged PR' : 'merged PRs';
  const repoLabel = uniqueRepos === 1 ? 'repository' : 'repositories';
  const prCountText = formatCount(totalPrs, truncated);
  const repoCountText = formatCount(uniqueRepos, truncated);
  const suffix = hasOverflow
    ? ` *(showing ${numberFormatter.format(readmePrs.length)} most recent)*`
    : '';

  const parts = [
    `**${prCountText} ${prLabel}** across **${repoCountText} ${repoLabel}**${suffix}`,
    '',
    renderPrsTable(initialPrs),
  ];

  if (remainingPrs.length > 0) {
    const details = buildNestedDetails(
      remainingPrs,
      initialPrs.length,
      config.prPageSize,
      renderPrsTable,
      (chunk) => formatMoreSummary(chunk, prCountText, 'PR', 'PRs'),
    );
    parts.push('', details);
  }

  if (hasOverflow) {
    const contributionsHref = toPosixRelative(config.readmePath, config.contributionsPath);
    parts.push('', `[View all ${prCountText} ${prLabel} →](${contributionsHref}#merged-pull-requests)`);
  }

  return {
    content: parts.join('\n'),
    hasOverflow,
    readmeCount: readmePrs.length,
  };
}

function buildContributionsDocument(stats, config) {
  const { repos, prs, totalPrs, uniqueRepos, truncated } = stats;
  const readmeHref = toPosixRelative(config.contributionsPath, config.readmePath);
  const totalCommits = repos.reduce((sum, repo) => sum + repo.commitCount, 0);
  const repoLabel = repos.length === 1 ? 'repository' : 'repositories';
  const commitLabel = totalCommits === 1 ? 'commit' : 'commits';
  const prLabel = totalPrs === 1 ? 'merged PR' : 'merged PRs';
  const prRepoLabel = uniqueRepos === 1 ? 'repository' : 'repositories';
  const repoCountText = formatCount(repos.length, truncated);
  const commitCountText = formatCount(totalCommits, truncated);
  const prCountText = formatCount(totalPrs, truncated);
  const uniqueRepoCountText = formatCount(uniqueRepos, truncated);

  const reposBody =
    repos.length === 0
      ? '_No merged open-source repositories found yet._'
      : [
          `**${repoCountText} ${repoLabel}** · **${commitCountText} ${commitLabel}**`,
          '',
          renderReposTable(repos, config),
        ].join('\n');

  const prsBody =
    totalPrs === 0 || prs.length === 0
      ? '_No merged open-source pull requests found yet._'
      : [
          `**${prCountText} ${prLabel}** across **${uniqueRepoCountText} ${prRepoLabel}**`,
          '',
          renderPrsTable(prs),
        ].join('\n');

  return [
    '# All Open Source Contributions',
    '',
    `[← Back to profile](${readmeHref})`,
    '',
    '## Contributed Repositories',
    '',
    reposBody,
    '',
    '## Merged Pull Requests',
    '',
    prsBody,
    '',
  ].join('\n');
}

function replaceMarkerSection(content, startMarker, endMarker, section, filePath = 'README.md') {
  const startIdx = content.indexOf(startMarker);
  const endIdx = content.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Markers "${startMarker}" and "${endMarker}" were not found in ${filePath}.`,
    );
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalizedSection = section.replace(/\r?\n/g, eol);
  const before = content.slice(0, startIdx + startMarker.length);
  const after = content.slice(endIdx);
  return `${before}${eol}${normalizedSection}${eol}${after}`;
}

function updateReadme(content, reposSection, prsSection, filePath = 'README.md') {
  const withRepos = replaceMarkerSection(content, REPOS_START_MARKER, REPOS_END_MARKER, reposSection, filePath);
  return replaceMarkerSection(withRepos, PRS_START_MARKER, PRS_END_MARKER, prsSection, filePath);
}

async function main() {
  const config = loadConfig(process.env);
  if (!config.token) {
    console.error('Error: GITHUB_TOKEN environment variable is required.');
    process.exit(1);
  }

  const stats = await fetchMergedOssPrs(config);
  const reposResult = buildReposSection(stats, config);
  const prsResult = buildPrsSection(stats, config);
  const currentReadme = fs.readFileSync(config.readmePath, 'utf8');
  const updatedReadme = updateReadme(currentReadme, reposResult.content, prsResult.content, config.readmePath);

  let readmeChanged = false;
  if (updatedReadme !== currentReadme) {
    fs.writeFileSync(config.readmePath, updatedReadme, 'utf8');
    readmeChanged = true;
  }

  const shouldWriteContributions =
    reposResult.hasOverflow || prsResult.hasOverflow || fs.existsSync(config.contributionsPath);
  let contributionsChanged = false;

  if (shouldWriteContributions) {
    const existingContributions = fs.existsSync(config.contributionsPath)
      ? fs.readFileSync(config.contributionsPath, 'utf8')
      : null;
    const eol = existingContributions?.includes('\r\n')
      ? '\r\n'
      : currentReadme.includes('\r\n')
        ? '\r\n'
        : '\n';
    const nextContributions = buildContributionsDocument(stats, config).replace(/\r?\n/g, eol);

    if (nextContributions !== existingContributions) {
      fs.writeFileSync(config.contributionsPath, nextContributions, 'utf8');
      contributionsChanged = true;
    }
  }

  if (!readmeChanged && !contributionsChanged) {
    console.log(`No changes needed (${stats.totalPrs} merged OSS PRs across ${stats.uniqueRepos} repos).`);
    return;
  }

  const updatedFiles = [
    readmeChanged ? config.readmePath : null,
    contributionsChanged ? config.contributionsPath : null,
  ].filter(Boolean);

  console.log(
    `Updated ${updatedFiles.join(', ')}: ${stats.totalPrs} merged OSS PRs (${prsResult.readmeCount} in README) across ${stats.uniqueRepos} repos (${reposResult.readmeCount} in README).`,
  );
}

export {
  buildContributionsDocument,
  buildNestedDetails,
  buildPrsSection,
  buildReposSection,
  loadConfig,
  parseMergedSince,
  updateReadme,
};

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
