import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCompactStars, renderGitHubContributorBannerSvg } from './render-github-banner.mjs';
import {
  buildBannersSection,
  buildOpenOssPrSearchQuery,
  buildPrsSection,
  buildReposSection,
  fetchOpenOssPrCount,
  loadConfig,
  updateReadme,
} from './update-oss-prs.mjs';

test('renderGitHubContributorBannerSvg outputs 840x200 light/dark SVGs matching GitLab banner dimensions', () => {
  assert.equal(formatCompactStars(228540), '228.5k');

  for (const theme of ['light', 'dark']) {
    const svg = renderGitHubContributorBannerSvg({
      username: 'a<b&c',
      stats: {
        mergedPrs: 46,
        prsOpened: 93,
        ossCommits: 65,
        reviews: 0,
        ossRepos: 10,
        issues: 4,
        totalStars: 228540,
      },
      sinceDate: '2026-01-01',
      theme,
    });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="840" height="200"/);
    assert.match(svg, /@a&lt;b&amp;c/);
    assert.match(svg, /228\.5k★ repos · Since 2026-01-01/);
    assert.match(svg, /<\/svg>\n$/);
  }
});

test('mixed GitHub PRs, GitLab MRs, and contributor banners render properly', () => {
  const config = loadConfig({
    GITHUB_USERNAME: 'alice',
    GITLAB_USERNAME: 'alice-gl',
    MERGED_SINCE: '2026-01-01',
  });

  const repos = [
    {
      platform: 'github',
      nameWithOwner: 'org/gh-repo',
      url: 'https://github.com/org/gh-repo',
      stargazerCount: 500,
      prCount: 2,
      commitCount: 3,
      hasDefaultBranchCommits: true,
    },
    {
      platform: 'gitlab',
      nameWithOwner: 'gitlab-org/gl-repo',
      url: 'https://gitlab.com/gitlab-org/gl-repo',
      defaultBranch: 'main',
      stargazerCount: 400,
      prCount: 1,
      commitCount: 1,
      hasDefaultBranchCommits: true,
    },
  ];
  const prs = [
    {
      platform: 'gitlab',
      number: 8185,
      title: 'Fix runner race',
      url: 'https://gitlab.com/gitlab-org/gl-repo/-/merge_requests/8185',
      mergedAt: '2026-12-16T12:00:00Z',
      repository: { nameWithOwner: 'gitlab-org/gl-repo', url: 'https://gitlab.com/gitlab-org/gl-repo' },
      mergeCommit: {
        abbreviatedOid: 'e04789d',
        commitUrl: 'https://gitlab.com/gitlab-org/gl-repo/-/commit/e04789d',
      },
    },
    {
      platform: 'github',
      number: 19911,
      title: 'Fix yaml',
      url: 'https://github.com/org/gh-repo/pull/19911',
      mergedAt: '2026-12-15T12:00:00Z',
      repository: { nameWithOwner: 'org/gh-repo', url: 'https://github.com/org/gh-repo' },
      mergeCommit: {
        abbreviatedOid: '943be8e',
        commitUrl: 'https://github.com/org/gh-repo/commit/943be8e',
      },
    },
  ];

  const reposSection = buildReposSection({ repos, truncated: false }, config).content;
  assert.match(reposSection, /\*\*2 repositories\*\* · \*\*3 merged PRs\/MRs\*\* · \*\*4 commits\*\* across \*\*2 platforms\*\* \(GitHub & GitLab\)/);
  assert.match(reposSection, /<table width="100%">/);
  assert.match(reposSection, /<th align="left" width="440">Repository<\/th><th align="right" width="120">Stars<\/th><th align="right" width="160">Merged PRs\/MRs<\/th><th align="right" width="120">Commits<\/th>/);
  assert.match(reposSection, /<a href="https:\/\/gitlab\.com\/gitlab-org\/gl-repo"><code>gitlab-org\/gl-repo<\/code><\/a> \(GitLab\)/);
  assert.match(reposSection, /\/-\/commits\/main\?author=alice-gl/);

  const prsSection = buildPrsSection({ prs, totalPrs: 2, uniqueRepos: 2, truncated: false }, config).content;
  assert.match(prsSection, /\*\*2 merged PRs\/MRs\*\* across \*\*2 repositories\*\* \(GitHub & GitLab\)/);
  assert.match(prsSection, /<th align="left" width="240">Repository<\/th><th align="left" width="510">PR \/ MR<\/th><th align="right" width="90">Commit<\/th>/);
  assert.doesNotMatch(prsSection, />Merged<\/th>/);
  assert.match(prsSection, />Fix runner race \(!8185\)<\/a>/);
  assert.match(prsSection, />Fix yaml \(#19911\)<\/a>/);

  const banners = buildBannersSection(config);
  assert.match(banners, /github-contributor-banner-dark\.svg/);
  assert.match(banners, /https:\/\/contributors\.gitlab\.com\/users\/alice-gl\/banner\.svg/);

  const readme = updateReadme(
    '<!-- OSS-BANNERS:START -->\n<!-- OSS-BANNERS:END -->\n<!-- OSS-REPOS:START -->\n<!-- OSS-REPOS:END -->\n<!-- OSS-PRS:START -->\n<!-- OSS-PRS:END -->\n',
    reposSection,
    prsSection,
    'README.md',
    banners,
  );
  assert.match(readme, /https:\/\/contributors\.gitlab\.com\/users\/alice-gl\/banner\.svg/);
});

test('fetchOpenOssPrCount counts only eligible open OSS PRs and excludes closed PRs', async () => {
  const config = loadConfig({
    GITHUB_USERNAME: 'alice',
    EXCLUDED_OWNERS: 'bob',
    MIN_STARS: '11',
    MERGED_SINCE: '2026-01-01',
  });

  const searchQuery = buildOpenOssPrSearchQuery(config);
  assert.match(searchQuery, /\bis:pr\b/);
  assert.match(searchQuery, /\bis:open\b/);
  assert.match(searchQuery, /\bis:public\b/);
  assert.match(searchQuery, /\bauthor:alice\b/);
  assert.match(searchQuery, /-user:alice\b/);
  assert.match(searchQuery, /-user:bob\b/);
  assert.match(searchQuery, /\bcreated:>=2026-01-01\b/);

  const calls = [];
  const pages = [
    {
      search: {
        pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
        nodes: [
          {
            url: 'https://github.com/org/repo/pull/1',
            state: 'OPEN',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'org/repo', isPrivate: false, stargazerCount: 100 },
          },
          {
            url: 'https://github.com/org/repo/pull/2',
            state: 'CLOSED',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'org/repo', isPrivate: false, stargazerCount: 100 },
          },
          {
            url: 'https://github.com/org/repo/pull/3',
            state: 'MERGED',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'org/repo', isPrivate: false, stargazerCount: 100 },
          },
          {
            url: 'https://github.com/bob/repo/pull/4',
            state: 'OPEN',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'bob/repo', isPrivate: false, stargazerCount: 500 },
          },
          {
            url: 'https://github.com/org/small/pull/5',
            state: 'OPEN',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'org/small', isPrivate: false, stargazerCount: 5 },
          },
          {
            url: 'https://github.com/org/old/pull/6',
            state: 'OPEN',
            createdAt: '2025-12-31T23:59:59Z',
            repository: { nameWithOwner: 'org/old', isPrivate: false, stargazerCount: 500 },
          },
          {
            url: 'https://github.com/org/priv/pull/7',
            state: 'OPEN',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'org/priv', isPrivate: true, stargazerCount: 500 },
          },
        ],
      },
    },
    {
      search: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            url: 'https://github.com/org/repo/pull/1',
            state: 'OPEN',
            createdAt: '2026-06-01T00:00:00Z',
            repository: { nameWithOwner: 'org/repo', isPrivate: false, stargazerCount: 100 },
          },
          {
            url: 'https://github.com/org/repo/pull/8',
            state: 'OPEN',
            createdAt: '2026-07-01T00:00:00Z',
            repository: { nameWithOwner: 'org/repo', isPrivate: false, stargazerCount: 11 },
          },
        ],
      },
    },
  ];

  const count = await fetchOpenOssPrCount(config, async (_query, variables) => {
    calls.push(variables);
    return pages[calls.length - 1];
  });

  assert.equal(count, 2);
  assert.deepEqual(
    calls.map((c) => c.cursor),
    [null, 'cursor-1'],
  );
});
