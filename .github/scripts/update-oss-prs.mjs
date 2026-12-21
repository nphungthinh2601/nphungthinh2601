import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCompactStars, renderGitHubContributorBannerSvg } from './render-github-banner.mjs';

const GITHUB_API_URL = 'https://api.github.com/graphql';
const BANNERS_START_MARKER = '<!-- OSS-BANNERS:START -->';
const BANNERS_END_MARKER = '<!-- OSS-BANNERS:END -->';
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

  const username = env.GITHUB_USERNAME || 'nphungthinh2601';
  const gitlabUsername =
    env.GITLAB_USERNAME !== undefined ? env.GITLAB_USERNAME.trim() : username;

  return {
    token: env.GITHUB_TOKEN || '',
    username,
    gitlabUsername,
    gitlabToken: env.GITLAB_TOKEN || '',
    gitlabBaseUrl: (env.GITLAB_BASE_URL || 'https://gitlab.com').replace(/\/+$/, ''),
    assetsDir: env.ASSETS_DIR || 'assets',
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

const USER_INFO_QUERY = `
  query ($login: String!, $from: DateTime) {
    user(login: $login) {
      id
      contributionsCollection(from: $from) {
        totalPullRequestReviewContributions
        totalIssueContributions
      }
    }
  }
`;

const OPEN_PRS_QUERY = `
  query ($searchQuery: String!, $cursor: String) {
    search(query: $searchQuery, type: ISSUE, first: 100, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        ... on PullRequest {
          url
          state
          createdAt
          repository {
            nameWithOwner
            isPrivate
            stargazerCount
          }
        }
      }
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
            owner {
              __typename
              avatarUrl(size: 40)
            }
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

async function fetchUserInfo(login, config) {
  // GitHub contributionsCollection spans at most 1 year from `from`; omit if older
  const oneYearMs = 365 * 24 * 60 * 60 * 1000;
  const from =
    config.mergedSince && Date.now() - config.mergedSince.ms <= oneYearMs
      ? config.mergedSince.iso
      : null;
  const data = await graphql(USER_INFO_QUERY, { login, from }, config);
  return {
    userId: data?.user?.id ?? null,
    contributions: data?.user?.contributionsCollection ?? null,
  };
}

async function gitlabFetch(url, config) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': `${config.username}-profile-readme-updater`,
  };
  if (config.gitlabToken) {
    headers['PRIVATE-TOKEN'] = config.gitlabToken;
  }
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitLab API failed (${response.status}) for ${url}: ${body.slice(0, 300)}`);
  }
  return response;
}

async function fetchGitLabRepoCommitCount(project, config) {
  const params = new URLSearchParams({
    ref_name: project.defaultBranch,
    author: config.gitlabUsername,
    per_page: '100',
  });
  if (config.mergedSince) {
    params.set('since', config.mergedSince.iso);
  }

  let total = 0;
  let page = '1';
  const maxPages = 10;

  for (let i = 0; i < maxPages && page; i += 1) {
    params.set('page', page);
    const url = `${config.gitlabBaseUrl}/api/v4/projects/${project.id}/repository/commits?${params}`;
    try {
      const response = await gitlabFetch(url, config);
      const commits = await response.json();
      if (!Array.isArray(commits) || commits.length === 0) {
        break;
      }
      total += commits.length;
      page = response.headers.get('x-next-page') || '';
    } catch {
      return 0;
    }
  }

  return total;
}

async function fetchGitLabMergedOssPrs(config) {
  if (!config.gitlabUsername) {
    return { prs: [], repos: [], truncated: false };
  }

  const excludedOwnerSet = new Set([
    config.username.toLowerCase(),
    config.gitlabUsername.toLowerCase(),
    ...config.excludedOwners,
  ]);
  const rawMrs = [];
  let page = '1';
  let truncated = false;
  const maxPages = 10;

  for (let i = 0; i < maxPages && page; i += 1) {
    const params = new URLSearchParams({
      author_username: config.gitlabUsername,
      state: 'merged',
      scope: 'all',
      order_by: 'updated_at',
      sort: 'desc',
      per_page: '100',
      page,
    });
    const url = `${config.gitlabBaseUrl}/api/v4/merge_requests?${params}`;
    const response = await gitlabFetch(url, config);
    const items = await response.json();
    if (!Array.isArray(items) || items.length === 0) {
      break;
    }

    let allBeforeSince = Boolean(config.mergedSince);
    for (const mr of items) {
      if (config.mergedSince && mr.updated_at && Date.parse(mr.updated_at) >= config.mergedSince.ms) {
        allBeforeSince = false;
      }
      if (!mr?.web_url || !mr.merged_at || !mr.project_id) {
        continue;
      }
      if (config.mergedSince && Date.parse(mr.merged_at) < config.mergedSince.ms) {
        continue;
      }
      rawMrs.push(mr);
    }

    const nextPage = response.headers.get('x-next-page') || '';
    if (allBeforeSince || !nextPage) {
      break;
    }
    if (i === maxPages - 1 && nextPage) {
      truncated = true;
    }
    page = nextPage;
  }

  const projectCache = new Map();
  const uniqueProjectIds = [...new Set(rawMrs.map((mr) => mr.project_id))];
  for (const projectId of uniqueProjectIds) {
    const url = `${config.gitlabBaseUrl}/api/v4/projects/${projectId}`;
    const response = await gitlabFetch(url, config);
    const project = await response.json();
    projectCache.set(projectId, project);
  }

  const byUrl = new Map();
  const repoMap = new Map();

  for (const mr of rawMrs) {
    const project = projectCache.get(mr.project_id);
    if (!project || project.visibility !== 'public' || !project.path_with_namespace || !project.web_url) {
      continue;
    }
    const owner = project.path_with_namespace.split('/')[0].toLowerCase();
    if (excludedOwnerSet.has(owner)) {
      continue;
    }
    const stars = project.star_count ?? 0;
    if (stars < config.minStars) {
      continue;
    }

    const sha = mr.merge_commit_sha || mr.squash_commit_sha || mr.sha || null;
    const avatarUrl = resolveGitLabAvatarUrl(project, config.gitlabBaseUrl);
    const normalizedPr = {
      platform: 'gitlab',
      number: mr.iid,
      title: mr.title,
      url: mr.web_url,
      mergedAt: mr.merged_at,
      repository: {
        nameWithOwner: project.path_with_namespace,
        url: project.web_url,
        avatarUrl,
        isPrivate: false,
        stargazerCount: stars,
      },
      mergeCommit: sha
        ? {
            abbreviatedOid: sha.slice(0, 7),
            commitUrl: `${project.web_url}/-/commit/${sha}`,
          }
        : null,
      commits: null,
    };

    if (byUrl.has(normalizedPr.url)) {
      continue;
    }
    byUrl.set(normalizedPr.url, normalizedPr);

    const existing = repoMap.get(project.path_with_namespace);
    if (existing) {
      existing.prCount += 1;
      existing.stargazerCount = Math.max(existing.stargazerCount, stars);
      if (!existing.avatarUrl && avatarUrl) {
        existing.avatarUrl = avatarUrl;
      }
    } else {
      repoMap.set(project.path_with_namespace, {
        id: project.id,
        platform: 'gitlab',
        nameWithOwner: project.path_with_namespace,
        url: project.web_url,
        avatarUrl,
        defaultBranch: project.default_branch || 'main',
        stargazerCount: stars,
        prCount: 1,
      });
    }
  }

  const repos = [];
  for (const repo of repoMap.values()) {
    const defaultBranchCommits = await fetchGitLabRepoCommitCount(repo, config);
    const hasDefaultBranchCommits = defaultBranchCommits > 0;
    repos.push({
      platform: 'gitlab',
      nameWithOwner: repo.nameWithOwner,
      url: repo.url,
      avatarUrl: repo.avatarUrl,
      defaultBranch: repo.defaultBranch,
      stargazerCount: repo.stargazerCount,
      prCount: repo.prCount,
      commitCount: hasDefaultBranchCommits ? defaultBranchCommits : repo.prCount,
      hasDefaultBranchCommits,
    });
  }

  return { prs: [...byUrl.values()], repos, truncated };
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

function buildOpenOssPrSearchQuery(config) {
  const user = config.username;
  const excludedOwnerSet = new Set([user.toLowerCase(), ...config.excludedOwners]);
  const ownerExclusions = [...excludedOwnerSet].map((owner) => `-user:${owner}`).join(' ');
  const createdFilter = config.mergedSince ? `created:>=${config.mergedSince.date}` : '';
  return [
    'is:pr',
    'is:open',
    'is:public',
    `author:${user}`,
    ownerExclusions,
    createdFilter,
    'sort:updated-desc',
  ]
    .filter(Boolean)
    .join(' ');
}

async function fetchOpenOssPrCount(config, graphqlFn = graphql) {
  const excludedOwnerSet = new Set([config.username.toLowerCase(), ...config.excludedOwners]);
  const searchQuery = buildOpenOssPrSearchQuery(config);
  const openUrls = new Set();
  let cursor = null;
  let pages = 0;
  const maxPages = 10; // GitHub Search API caps results at 1,000 items

  while (pages < maxPages) {
    const data = await graphqlFn(OPEN_PRS_QUERY, { searchQuery, cursor }, config);
    const search = data?.search;
    if (!search) {
      throw new Error('GitHub GraphQL search response was empty.');
    }

    for (const node of search.nodes) {
      if (!node?.url || !node.repository || node.repository.isPrivate) {
        continue;
      }
      if (node.state && node.state !== 'OPEN') {
        continue;
      }
      const owner = node.repository.nameWithOwner.split('/')[0].toLowerCase();
      if (excludedOwnerSet.has(owner)) {
        continue;
      }
      if ((node.repository.stargazerCount ?? 0) < config.minStars) {
        continue;
      }
      if (config.mergedSince && (!node.createdAt || Date.parse(node.createdAt) < config.mergedSince.ms)) {
        continue;
      }
      openUrls.add(node.url);
    }

    pages += 1;
    if (!search.pageInfo.hasNextPage || !search.pageInfo.endCursor) {
      break;
    }
    cursor = search.pageInfo.endCursor;
  }

  return openUrls.size;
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
      byUrl.set(node.url, { ...node, platform: 'github' });
    }

    pages += 1;
    if (!search.pageInfo.hasNextPage || !search.pageInfo.endCursor) {
      break;
    }
    cursor = search.pageInfo.endCursor;
  }

  const githubPrs = [...byUrl.values()];

  const repoMap = new Map();
  for (const pr of githubPrs) {
    const key = pr.repository.nameWithOwner;
    const avatarUrl = resolveGitHubAvatarUrl(pr.repository);
    const existing = repoMap.get(key);
    if (existing) {
      existing.prCount += 1;
      existing.stargazerCount = Math.max(existing.stargazerCount, pr.repository.stargazerCount ?? 0);
      if (!existing.avatarUrl && avatarUrl) {
        existing.avatarUrl = avatarUrl;
      }
    } else {
      repoMap.set(key, {
        platform: 'github',
        nameWithOwner: key,
        url: pr.repository.url,
        avatarUrl,
        stargazerCount: pr.repository.stargazerCount ?? 0,
        prCount: 1,
      });
    }
  }

  const repoList = [...repoMap.values()];
  const [{ userId, contributions }, openOssPrCount, gitlabData] = await Promise.all([
    fetchUserInfo(user, config),
    fetchOpenOssPrCount(config),
    fetchGitLabMergedOssPrs(config),
  ]);
  const commitCounts = await fetchRepoCommitCounts(repoList, userId, config);

  const githubRepos = repoList.map((repo) => {
    const defaultBranchCommits = commitCounts.get(repo.nameWithOwner);
    const hasDefaultBranchCommits = typeof defaultBranchCommits === 'number' && defaultBranchCommits > 0;
    return {
      ...repo,
      commitCount: hasDefaultBranchCommits ? defaultBranchCommits : repo.prCount,
      hasDefaultBranchCommits,
    };
  });

  const githubStats = {
    mergedPrs: githubPrs.length,
    prsOpened: openOssPrCount,
    ossCommits: githubRepos.reduce((sum, repo) => sum + repo.commitCount, 0),
    reviews: contributions?.totalPullRequestReviewContributions ?? 0,
    ossRepos: githubRepos.length,
    issues: contributions?.totalIssueContributions ?? 0,
    totalStars: githubRepos.reduce((sum, repo) => sum + repo.stargazerCount, 0),
  };

  const prs = [...githubPrs, ...gitlabData.prs].sort(
    (a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt),
  );

  const repos = [...githubRepos, ...gitlabData.repos].sort((a, b) => {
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
  const truncated = issueCount > rawCount || gitlabData.truncated;

  return {
    prs,
    repos,
    totalPrs,
    uniqueRepos,
    truncated,
    githubStats,
  };
}

function resolveGitHubAvatarUrl(repository) {
  if (!repository) {
    return null;
  }
  if (repository.avatarUrl) {
    return repository.avatarUrl;
  }
  const owner = repository.owner;
  if (!owner?.avatarUrl) {
    return null;
  }
  // Skip personal user avatars/identicons; only show organization project icons
  if (owner.__typename && owner.__typename !== 'Organization') {
    return null;
  }
  return owner.avatarUrl;
}

function resolveGitLabAvatarUrl(project, baseUrl = 'https://gitlab.com') {
  const namespaceAvatar =
    project?.namespace?.kind === 'user' ? null : project?.namespace?.avatar_url || null;
  const raw = project?.avatar_url || namespaceAvatar;
  if (!raw) {
    return null;
  }
  try {
    return new URL(raw, `${baseUrl.replace(/\/+$/, '')}/`).href;
  } catch {
    return null;
  }
}

function renderAvatarCell(avatarUrl) {
  if (!avatarUrl) {
    return '';
  }
  return `<img src="${escapeHtml(avatarUrl)}" width="20" height="20" alt="">`;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPrTitle(text, maxLength = 76) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = [...normalized];
  const truncated =
    chars.length <= maxLength
      ? normalized
      : `${chars.slice(0, maxLength - 1).join('').trimEnd()}…`;

  return escapeHtml(truncated);
}

function formatCommitCell(pr) {
  const commit = pr.mergeCommit ?? pr.commits?.nodes?.[0]?.commit ?? null;
  if (!commit?.abbreviatedOid || !commit?.commitUrl) {
    return '—';
  }
  return `<a href="${escapeHtml(commit.commitUrl)}"><code>${escapeHtml(commit.abbreviatedOid)}</code></a>`;
}

function formatPlatformSummary(items) {
  const platforms = [];
  if (items.some((item) => item.platform !== 'gitlab')) {
    platforms.push('GitHub');
  }
  if (items.some((item) => item.platform === 'gitlab')) {
    platforms.push('GitLab');
  }
  if (platforms.length <= 1) {
    return '';
  }
  return ` across **${platforms.length} platforms** (${platforms.join(' & ')})`;
}

function formatCount(value, truncated) {
  const formatted = numberFormatter.format(value);
  return truncated ? `${formatted}+` : formatted;
}

function toPosixRelative(fromFile, toFile) {
  const rel = path.relative(path.dirname(path.resolve(fromFile)), path.resolve(toFile));
  return rel.split(path.sep).join('/');
}

function renderReposTable(repos, config, hasGitLab = repos.some((repo) => repo.platform === 'gitlab')) {
  const encodedUser = encodeURIComponent(config.username);
  const encodedGitLabUser = encodeURIComponent(config.gitlabUsername || config.username);
  const sinceQueryParam = config.mergedSince
    ? `&since=${encodeURIComponent(config.mergedSince.date)}`
    : '';
  const sincePullsQualifier = config.mergedSince
    ? `+merged%3A%3E%3D${encodeURIComponent(config.mergedSince.date)}`
    : '';

  const rows = repos.map((repo) => {
    const isGitLab = repo.platform === 'gitlab';
    const avatarCell = renderAvatarCell(repo.avatarUrl);
    const repoLink = `<a href="${escapeHtml(repo.url)}"><code>${escapeHtml(repo.nameWithOwner)}</code></a>`;
    const repoCell = isGitLab ? `${repoLink} (GitLab)` : repoLink;
    const starsCell = formatCompactStars(repo.stargazerCount);
    const mergedPrsUrl = isGitLab
      ? `${repo.url}/-/merge_requests?scope=all&state=merged&author_username=${encodedGitLabUser}`
      : `${repo.url}/pulls?q=is%3Apr+is%3Amerged+author%3A${encodedUser}${sincePullsQualifier}`;
    const mergedPrsCell = `<a href="${escapeHtml(mergedPrsUrl)}">${numberFormatter.format(repo.prCount)}</a>`;
    let commitsUrl;
    if (isGitLab) {
      commitsUrl = repo.hasDefaultBranchCommits
        ? `${repo.url}/-/commits/${encodeURIComponent(repo.defaultBranch || 'main')}?author=${encodedGitLabUser}`
        : mergedPrsUrl;
    } else {
      commitsUrl = repo.hasDefaultBranchCommits
        ? `${repo.url}/commits?author=${encodedUser}${sinceQueryParam}`
        : mergedPrsUrl;
    }
    const commitsCell = `<a href="${escapeHtml(commitsUrl)}">${numberFormatter.format(repo.commitCount)}</a>`;

    return `    <tr><td align="center">${avatarCell}</td><td>${repoCell}</td><td align="right">${starsCell}</td><td align="right">${mergedPrsCell}</td><td align="right">${commitsCell}</td></tr>`;
  });

  // Explicit pixel widths (sum = 840, matching banners) keep GitHub's display:block tables full-width and aligned
  return [
    '<table width="100%">',
    '  <thead>',
    `    <tr><th align="center" width="40"></th><th align="left" width="400">Repository</th><th align="right" width="120">⭐ Stars</th><th align="right" width="160">${hasGitLab ? 'Merged PRs/MRs' : 'Merged PRs'}</th><th align="right" width="120">Commits</th></tr>`,
    '  </thead>',
    '  <tbody>',
    ...rows,
    '  </tbody>',
    '</table>',
  ].join('\n');
}

function renderPrsTable(prs, hasGitLab = prs.some((pr) => pr.platform === 'gitlab')) {
  const rows = prs.map((pr) => {
    const avatarUrl =
      pr.platform === 'gitlab'
        ? pr.repository.avatarUrl ?? null
        : resolveGitHubAvatarUrl(pr.repository);
    const avatarCell = renderAvatarCell(avatarUrl);
    const repoCell = `<a href="${escapeHtml(pr.repository.url)}"><code>${escapeHtml(pr.repository.nameWithOwner)}</code></a>`;
    const title = formatPrTitle(pr.title);
    const refPrefix = pr.platform === 'gitlab' ? '!' : '#';
    const prCell = `<a href="${escapeHtml(pr.url)}">${title} (${refPrefix}${pr.number})</a>`;
    const commitCell = formatCommitCell(pr);

    return `    <tr><td align="center">${avatarCell}</td><td>${repoCell}</td><td>${prCell}</td><td align="right">${commitCell}</td></tr>`;
  });

  return [
    '<table width="100%">',
    '  <thead>',
    `    <tr><th align="center" width="40"></th><th align="left" width="240">Repository</th><th align="left" width="470">${hasGitLab ? 'PR / MR' : 'Pull Request'}</th><th align="right" width="90">Commit</th></tr>`,
    '  </thead>',
    '  <tbody>',
    ...rows,
    '  </tbody>',
    '</table>',
  ].join('\n');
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

  const hasGitLab = repos.some((repo) => repo.platform === 'gitlab');
  const totalMergedPrs = repos.reduce((sum, repo) => sum + repo.prCount, 0);
  const totalCommits = repos.reduce((sum, repo) => sum + repo.commitCount, 0);
  const repoLabel = repos.length === 1 ? 'repository' : 'repositories';
  const mergedPrLabel = hasGitLab
    ? totalMergedPrs === 1
      ? 'merged PR/MR'
      : 'merged PRs/MRs'
    : totalMergedPrs === 1
      ? 'merged PR'
      : 'merged PRs';
  const commitLabel = totalCommits === 1 ? 'commit' : 'commits';
  const repoCountText = formatCount(repos.length, truncated);
  const mergedPrCountText = formatCount(totalMergedPrs, truncated);
  const commitCountText = formatCount(totalCommits, truncated);
  const suffix = hasOverflow
    ? ` *(showing top ${numberFormatter.format(readmeRepos.length)} by stars)*`
    : '';

  const platformSummary = formatPlatformSummary(repos);
  const parts = [
    `**${repoCountText} ${repoLabel}** · **${mergedPrCountText} ${mergedPrLabel}** · **${commitCountText} ${commitLabel}**${platformSummary}${suffix}`,
    '',
    renderReposTable(initialRepos, config, hasGitLab),
  ];

  if (remainingRepos.length > 0) {
    const details = buildNestedDetails(
      remainingRepos,
      initialRepos.length,
      config.repoPageSize,
      (slice) => renderReposTable(slice, config, hasGitLab),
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

  const hasGitLab = prs.some((pr) => pr.platform === 'gitlab');
  const prLabel = hasGitLab
    ? totalPrs === 1
      ? 'merged PR/MR'
      : 'merged PRs/MRs'
    : totalPrs === 1
      ? 'merged PR'
      : 'merged PRs';
  const moreSingular = hasGitLab ? 'PR/MR' : 'PR';
  const morePlural = hasGitLab ? 'PRs/MRs' : 'PRs';
  const repoLabel = uniqueRepos === 1 ? 'repository' : 'repositories';
  const prCountText = formatCount(totalPrs, truncated);
  const repoCountText = formatCount(uniqueRepos, truncated);
  const suffix = hasOverflow
    ? ` *(showing ${numberFormatter.format(readmePrs.length)} most recent)*`
    : '';

  const platformNames = hasGitLab && prs.some((pr) => pr.platform !== 'gitlab')
    ? ' (GitHub & GitLab)'
    : '';
  const parts = [
    `**${prCountText} ${prLabel}** across **${repoCountText} ${repoLabel}**${platformNames}${suffix}`,
    '',
    renderPrsTable(initialPrs, hasGitLab),
  ];

  if (remainingPrs.length > 0) {
    const details = buildNestedDetails(
      remainingPrs,
      initialPrs.length,
      config.prPageSize,
      (slice) => renderPrsTable(slice, hasGitLab),
      (chunk) => formatMoreSummary(chunk, prCountText, moreSingular, morePlural),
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
  const hasGitLab = prs.some((pr) => pr.platform === 'gitlab');
  const prLabel = hasGitLab
    ? totalPrs === 1
      ? 'merged PR/MR'
      : 'merged PRs/MRs'
    : totalPrs === 1
      ? 'merged PR'
      : 'merged PRs';
  const prRepoLabel = uniqueRepos === 1 ? 'repository' : 'repositories';
  const repoCountText = formatCount(repos.length, truncated);
  const commitCountText = formatCount(totalCommits, truncated);
  const prCountText = formatCount(totalPrs, truncated);
  const uniqueRepoCountText = formatCount(uniqueRepos, truncated);

  const platformSummary = formatPlatformSummary(repos);
  const platformNames = hasGitLab && prs.some((pr) => pr.platform !== 'gitlab')
    ? ' (GitHub & GitLab)'
    : '';

  const reposBody =
    repos.length === 0
      ? '_No merged open-source repositories found yet._'
      : [
          `**${repoCountText} ${repoLabel}** · **${prCountText} ${prLabel}** · **${commitCountText} ${commitLabel}**${platformSummary}`,
          '',
          renderReposTable(repos, config, hasGitLab),
        ].join('\n');

  const prsBody =
    totalPrs === 0 || prs.length === 0
      ? '_No merged open-source pull requests found yet._'
      : [
          `**${prCountText} ${prLabel}** across **${uniqueRepoCountText} ${prRepoLabel}**${platformNames}`,
          '',
          renderPrsTable(prs, hasGitLab),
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

function transformGitLabBannerSvg(svg, theme) {
  let next = svg
    .replace(/\s*<linearGradient\b[^>]*id="gitlab-gradient"[^>]*>[\s\S]*?<\/linearGradient>\s*/g, '\n')
    .replace(/\s*<rect\b[^>]*fill="url\(#gitlab-gradient\)"[^>]*\/>\s*/g, '\n');

  const darkMediaRegex = /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{([\s\S]*?)\n\s*\}/;
  if (theme === 'dark') {
    next = next.replace(darkMediaRegex, (_match, inner) => inner.trim());
  } else if (theme === 'light') {
    next = next.replace(darkMediaRegex, '');
  }

  return next.endsWith('\n') ? next : `${next}\n`;
}

function normalizeGitLabBannerForCompare(svg) {
  return svg.replace(/Updated\s+[A-Za-z]+\s+\d{1,2},\s+\d{4}/g, 'Updated DATE');
}

async function syncGitLabBannerSvgs(config) {
  const written = [];
  if (!config.gitlabUsername || config.gitlabBaseUrl !== 'https://gitlab.com') {
    return { written, hasLocal: false };
  }

  const lightPath = path.join(config.assetsDir, 'gitlab-contributor-banner-light.svg');
  const darkPath = path.join(config.assetsDir, 'gitlab-contributor-banner-dark.svg');
  const encodedGitLabUser = encodeURIComponent(config.gitlabUsername);
  const bannerUrl = `https://contributors.gitlab.com/users/${encodedGitLabUser}/banner.svg`;

  try {
    const response = await fetch(bannerUrl, {
      headers: {
        Accept: 'image/svg+xml, */*',
        'User-Agent': `${config.username}-profile-readme-updater`,
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const rawSvg = await response.text();
    if (!rawSvg.includes('<svg')) {
      throw new Error('Unexpected non-SVG response');
    }

    fs.mkdirSync(config.assetsDir, { recursive: true });
    for (const [theme, filePath] of [
      ['light', lightPath],
      ['dark', darkPath],
    ]) {
      const transformed = transformGitLabBannerSvg(rawSvg, theme);
      const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
      const changed =
        !existing ||
        normalizeGitLabBannerForCompare(transformed) !== normalizeGitLabBannerForCompare(existing);
      if (changed) {
        fs.writeFileSync(filePath, transformed, 'utf8');
        written.push(filePath);
      }
    }

    return { written, hasLocal: true };
  } catch (error) {
    console.warn(`Warning: failed to fetch GitLab contributor banner (${error.message}); using fallback.`);
    return { written, hasLocal: fs.existsSync(lightPath) && fs.existsSync(darkPath) };
  }
}

function buildBannersSection(config, { hasLocalGitLabBanner = false } = {}) {
  const blocks = [];
  const relAssets = toPosixRelative(config.readmePath, config.assetsDir);
  const prefix = relAssets ? `${relAssets}/` : '';

  blocks.push(
    [
      `<a href="https://github.com/${encodeURIComponent(config.username)}">`,
      '  <picture>',
      `    <source media="(prefers-color-scheme: dark)" srcset="${prefix}github-contributor-banner-dark.svg">`,
      `    <source media="(prefers-color-scheme: light)" srcset="${prefix}github-contributor-banner-light.svg">`,
      `    <img alt="GitHub Contributor Stats for @${config.username}" src="${prefix}github-contributor-banner-light.svg">`,
      '  </picture>',
      '</a>',
    ].join('\n'),
  );

  if (config.gitlabUsername && config.gitlabBaseUrl === 'https://gitlab.com') {
    const encodedGitLabUser = encodeURIComponent(config.gitlabUsername);
    if (hasLocalGitLabBanner) {
      blocks.push(
        [
          `<a href="https://contributors.gitlab.com/users/${encodedGitLabUser}">`,
          '  <picture>',
          `    <source media="(prefers-color-scheme: dark)" srcset="${prefix}gitlab-contributor-banner-dark.svg">`,
          `    <source media="(prefers-color-scheme: light)" srcset="${prefix}gitlab-contributor-banner-light.svg">`,
          `    <img alt="GitLab Contributor Stats for @${config.gitlabUsername}" src="${prefix}gitlab-contributor-banner-light.svg">`,
          '  </picture>',
          '</a>',
        ].join('\n'),
      );
    } else {
      blocks.push(
        [
          `<a href="https://contributors.gitlab.com/users/${encodedGitLabUser}">`,
          `  <img alt="GitLab Contributor Stats for @${config.gitlabUsername}" src="https://contributors.gitlab.com/users/${encodedGitLabUser}/banner.svg">`,
          '</a>',
        ].join('\n'),
      );
    }
  }

  return blocks.join('\n\n');
}

function writeBannerSvgs(githubStats, config) {
  const written = [];
  if (!githubStats) {
    return written;
  }

  fs.mkdirSync(config.assetsDir, { recursive: true });
  const sinceDate = config.mergedSince?.date ?? null;

  for (const theme of ['light', 'dark']) {
    const filePath = path.join(config.assetsDir, `github-contributor-banner-${theme}.svg`);
    const svg = renderGitHubContributorBannerSvg({
      username: config.username,
      stats: githubStats,
      sinceDate,
      theme,
    });
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    if (svg !== existing) {
      fs.writeFileSync(filePath, svg, 'utf8');
      written.push(filePath);
    }
  }

  return written;
}

function updateReadme(content, reposSection, prsSection, filePath = 'README.md', bannersSection = null) {
  let next = content;
  if (bannersSection !== null && next.includes(BANNERS_START_MARKER) && next.includes(BANNERS_END_MARKER)) {
    next = replaceMarkerSection(next, BANNERS_START_MARKER, BANNERS_END_MARKER, bannersSection, filePath);
  }
  const withRepos = replaceMarkerSection(next, REPOS_START_MARKER, REPOS_END_MARKER, reposSection, filePath);
  return replaceMarkerSection(withRepos, PRS_START_MARKER, PRS_END_MARKER, prsSection, filePath);
}

async function main() {
  const config = loadConfig(process.env);
  if (!config.token) {
    console.error('Error: GITHUB_TOKEN environment variable is required.');
    process.exit(1);
  }

  const stats = await fetchMergedOssPrs(config);
  const updatedBanners = writeBannerSvgs(stats.githubStats, config);
  const gitlabBanner = await syncGitLabBannerSvgs(config);
  updatedBanners.push(...gitlabBanner.written);
  const bannersSection = buildBannersSection(config, {
    hasLocalGitLabBanner: gitlabBanner.hasLocal,
  });
  const reposResult = buildReposSection(stats, config);
  const prsResult = buildPrsSection(stats, config);
  const currentReadme = fs.readFileSync(config.readmePath, 'utf8');
  const updatedReadme = updateReadme(
    currentReadme,
    reposResult.content,
    prsResult.content,
    config.readmePath,
    bannersSection,
  );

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

  const updatedFiles = [
    readmeChanged ? config.readmePath : null,
    contributionsChanged ? config.contributionsPath : null,
    ...updatedBanners,
  ].filter(Boolean);

  if (updatedFiles.length === 0) {
    console.log(`No changes needed (${stats.totalPrs} merged OSS PRs/MRs across ${stats.uniqueRepos} repos).`);
    return;
  }

  console.log(
    `Updated ${updatedFiles.join(', ')}: ${stats.totalPrs} merged OSS PRs/MRs (${prsResult.readmeCount} in README) across ${stats.uniqueRepos} repos (${reposResult.readmeCount} in README).`,
  );
}

export {
  buildBannersSection,
  buildContributionsDocument,
  buildNestedDetails,
  buildOpenOssPrSearchQuery,
  buildPrsSection,
  buildReposSection,
  fetchOpenOssPrCount,
  loadConfig,
  parseMergedSince,
  resolveGitHubAvatarUrl,
  resolveGitLabAvatarUrl,
  transformGitLabBannerSvg,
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
