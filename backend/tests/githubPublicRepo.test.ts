import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/config/database';
import { env } from '../src/config/env';

vi.mock('../src/config/database', () => ({
  prisma: {
    user: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    project: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    activityLog: {
      create: vi.fn(),
    },
  },
}));

function signTestJwt(userId: string, email: string, role: Role = Role.DEVELOPER): string {
  return jwt.sign({ sub: userId, email, role, isGuest: false }, env.JWT_SECRET, { expiresIn: '1h' });
}

describe('Public GitHub Repository Linking vs Private Repository Authorization', () => {
  const devToken = signTestJwt('user-dev-1', 'dev1@devflow.test', Role.DEVELOPER);
  const otherToken = signTestJwt('user-dev-2', 'dev2@devflow.test', Role.DEVELOPER);
  const clientToken = signTestJwt('user-client-1', 'client1@devflow.test', Role.CLIENT);
  const adminToken = signTestJwt('user-admin-1', 'admin1@devflow.test', Role.ADMIN);

  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('links a public repository using unauthenticated public metadata without claiming ownership', async () => {
    const personalProject = {
      id: 'proj-personal-1',
      title: 'Solo Public Notes',
      createdById: 'user-dev-1',
      clientId: null,
      leadDeveloperId: null,
      budget: null,
      isArchived: false,
      githubRepoOwner: null,
      githubRepoName: null,
      githubDefaultBranch: null,
      githubVisibility: null,
      githubInstallationRecordId: null,
      githubSyncedAt: null,
      githubSyncStatus: 'NOT_CONNECTED',
      githubSyncError: null,
      githubLastCommitSha: null,
      githubLastCommitMessage: null,
      githubLastCommitAt: null,
      githubCachedData: null,
      members: [{ userId: 'user-dev-1', role: 'OWNER' }],
    };

    const updatedProject = {
      ...personalProject,
      githubRepoOwner: 'octocat',
      githubRepoName: 'hello-world',
      githubDefaultBranch: 'main',
      githubVisibility: 'public',
      githubSyncStatus: 'SYNCED',
      githubSyncedAt: new Date(),
      githubLastCommitSha: 'abcdef1234567890',
      githubLastCommitMessage: 'Initial public commit',
      githubLastCommitAt: new Date('2026-12-01T12:00:00Z'),
      githubCachedData: {
        repoUrl: 'https://github.com/octocat/hello-world',
        commits: [],
        pullRequests: [],
        issues: [],
      },
    };

    let syncStage = false;
    (prisma.project.findUnique as any).mockImplementation(async () =>
      syncStage
        ? { ...personalProject, githubRepoOwner: 'octocat', githubRepoName: 'hello-world', githubVisibility: 'public' }
        : personalProject
    );
    (prisma.project.update as any).mockImplementation(async () => {
      syncStage = true;
      return updatedProject;
    });
    (prisma.user.findMany as any).mockResolvedValue([]);
    (prisma.activityLog.create as any).mockResolvedValue({ id: 'act-1' });

    const seenAuthHeaders: Array<string | null> = [];
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get('Authorization'));

      if (url === 'https://api.github.com/repos/octocat/hello-world') {
        return new Response(
          JSON.stringify({
            id: 1001,
            name: 'hello-world',
            full_name: 'octocat/hello-world',
            private: false,
            default_branch: 'main',
            html_url: 'https://github.com/octocat/hello-world',
            description: 'Public example',
            language: 'TypeScript',
            open_issues_count: 1,
            pushed_at: '2026-12-01T12:00:00Z',
            owner: { login: 'octocat' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/commits?')) {
        return new Response(
          JSON.stringify([
            {
              sha: 'abcdef1234567890',
              html_url: 'https://github.com/octocat/hello-world/commit/abcdef1234567890',
              commit: { message: 'Initial public commit', author: { name: 'Octo', date: '2026-12-01T12:00:00Z' } },
              author: { login: 'octocat', avatar_url: null },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/commits/abcdef1234567890')) {
        return new Response(JSON.stringify({ stats: { additions: 5, deletions: 1 }, files: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/pulls?') || url.includes('/issues?')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    const res = await request(app)
      .post('/api/github/projects/proj-personal-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/hello-world' });

    expect(res.status).toBe(200);
    expect(res.body.authMethod).toBe('PUBLIC_METADATA');
    expect(res.body.ownershipVerified).toBe(false);
    expect(seenAuthHeaders.every((h) => h === null)).toBe(true);
    expect(prisma.project.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          githubRepoOwner: 'octocat',
          githubRepoName: 'hello-world',
          githubVisibility: 'public',
          githubInstallationRecordId: null,
        }),
      })
    );
  });

  it('distinguishes 404 not-found/not-publicly-accessible from private flag and leaves existing links untouched', async () => {
    (prisma.project.findUnique as any).mockResolvedValue({
      id: 'proj-personal-1',
      title: 'Solo Notes',
      createdById: 'user-dev-1',
      clientId: null,
      leadDeveloperId: null,
      budget: null,
      isArchived: false,
      githubRepoOwner: 'octocat',
      githubRepoName: 'existing-public',
      githubVisibility: 'public',
      githubInstallationRecordId: null,
      members: [{ userId: 'user-dev-1', role: 'OWNER' }],
    });

    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    ) as any;

    const notFoundRes = await request(app)
      .post('/api/github/projects/proj-personal-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/unknown-or-private' });

    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body.error.code).toBe('GITHUB_PUBLIC_REPO_NOT_FOUND');
    expect(notFoundRes.body.error.message).toMatch(/not found or is not publicly accessible/i);
    expect(prisma.project.update).not.toHaveBeenCalled();

    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 2002,
          name: 'private-flag',
          full_name: 'octocat/private-flag',
          private: true,
          default_branch: 'main',
          owner: { login: 'octocat' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    ) as any;

    const privateFlagRes = await request(app)
      .post('/api/github/projects/proj-personal-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/private-flag' });

    expect(privateFlagRes.status).toBe(403);
    expect(privateFlagRes.body.error.code).toBe('GITHUB_PRIVATE_REPO_REQUIRES_AUTH');
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('refuses unsafe repo targets, handles rate limits cleanly, and cannot replace an existing private or App link', async () => {
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy as any;

    (prisma.project.findUnique as any).mockResolvedValue({
      id: 'proj-personal-1',
      title: 'Solo Notes',
      createdById: 'user-dev-1',
      clientId: null,
      leadDeveloperId: null,
      budget: null,
      isArchived: false,
      githubRepoOwner: null,
      githubRepoName: null,
      githubVisibility: null,
      githubInstallationRecordId: null,
      members: [{ userId: 'user-dev-1', role: 'OWNER' }],
    });

    for (const badTarget of ['../users', 'https://evil.example/octocat/repo', './repo']) {
      const badRes = await request(app)
        .post('/api/github/projects/proj-personal-1/connect-public')
        .set('Authorization', `Bearer ${devToken}`)
        .send({ repoFullName: badTarget });
      expect(badRes.status).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // Rate limit during snapshot fetch must fail 429 without writing project link
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url === 'https://api.github.com/repos/octocat/hello-world') {
        return new Response(
          JSON.stringify({
            id: 1001,
            name: 'hello-world',
            full_name: 'octocat/hello-world',
            private: false,
            default_branch: 'main',
            html_url: 'https://github.com/octocat/hello-world',
            owner: { login: 'octocat' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }) as any;

    const rateRes = await request(app)
      .post('/api/github/projects/proj-personal-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/hello-world' });
    expect(rateRes.status).toBe(429);
    expect(rateRes.body.error.code).toBe('GITHUB_RATE_LIMITED');
    expect(prisma.project.update).not.toHaveBeenCalled();

    // Existing private / App-backed link cannot be overwritten by a public link
    (prisma.project.findUnique as any).mockResolvedValue({
      id: 'proj-app-1',
      title: 'Protected Repo',
      createdById: 'user-dev-1',
      clientId: null,
      leadDeveloperId: null,
      budget: null,
      isArchived: false,
      githubRepoOwner: 'octocat',
      githubRepoName: 'secret-app-repo',
      githubVisibility: 'private',
      githubInstallationRecordId: 'inst-rec-1',
      members: [{ userId: 'user-dev-1', role: 'OWNER' }],
    });

    const overwriteRes = await request(app)
      .post('/api/github/projects/proj-app-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/hello-world' });
    expect(overwriteRes.status).toBe(409);
    expect(overwriteRes.body.error.code).toBe('GITHUB_EXISTING_PRIVATE_OR_APP_LINK');
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('enforces owner-only isolation on personal projects and blocks client public-repo linking', async () => {
    (prisma.project.findUnique as any).mockResolvedValue({
      id: 'proj-personal-1',
      title: 'Solo Notes',
      createdById: 'user-dev-1',
      clientId: null,
      leadDeveloperId: null,
      budget: null,
      isArchived: false,
      members: [],
    });

    for (const token of [otherToken, adminToken, clientToken]) {
      const res = await request(app)
        .post('/api/github/projects/proj-personal-1/connect-public')
        .set('Authorization', `Bearer ${token}`)
        .send({ repoFullName: 'octocat/hello-world' });
      expect(res.status).toBe(403);
    }
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('never falls back to unauthenticated sync for private projects', async () => {
    (prisma.project.findUnique as any).mockResolvedValue({
      id: 'proj-priv-1',
      title: 'Private Work',
      createdById: 'user-dev-1',
      clientId: 'user-client-1',
      leadDeveloperId: 'user-dev-1',
      budget: 1000,
      isArchived: false,
      githubRepoOwner: 'octocat',
      githubRepoName: 'secret-repo',
      githubVisibility: 'private',
      githubInstallationRecordId: null,
      githubSyncedAt: null,
      githubSyncStatus: 'PENDING',
      members: [{ userId: 'user-dev-1', role: 'LEAD_DEVELOPER' }],
    });
    (prisma.user.findMany as any).mockResolvedValue([]);
    (prisma.project.update as any).mockResolvedValue({});

    const res = await request(app)
      .post('/api/github/projects/proj-priv-1/sync')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ force: true });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('GITHUB_NOT_CONNECTED');
  });

  it('never follows unapproved redirects automatically and leaves existing links unchanged', async () => {
    const existingPublicProject = {
      id: 'proj-personal-1',
      title: 'Existing Public Link',
      createdById: 'user-dev-1',
      clientId: null,
      leadDeveloperId: null,
      budget: null,
      isArchived: false,
      githubRepoOwner: 'octocat',
      githubRepoName: 'existing-public',
      githubVisibility: 'public',
      githubInstallationRecordId: null,
      githubSyncedAt: null,
      githubSyncStatus: 'SYNCED',
      members: [{ userId: 'user-dev-1', role: 'OWNER' }],
    };
    (prisma.project.findUnique as any).mockResolvedValue(existingPublicProject);
    (prisma.user.findMany as any).mockResolvedValue([]);

    for (const maliciousTarget of [
      'https://evil.example/steal-repo',
      'http://api.github.com/repos/octocat/downgraded',
      'https://api.github.com/users/admin',
      'https://api.github.com/repos/../users/admin',
    ]) {
      const requested: Array<{ url: string; redirect?: RequestRedirect }> = [];
      global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        requested.push({ url, redirect: init?.redirect });
        return new Response(null, { status: 302, headers: { location: maliciousTarget } });
      }) as any;

      const linkRes = await request(app)
        .post('/api/github/projects/proj-personal-1/connect-public')
        .set('Authorization', `Bearer ${devToken}`)
        .send({ repoFullName: 'octocat/target-repo' });

      expect(linkRes.status).toBe(400);
      expect(requested).toEqual([
        { url: 'https://api.github.com/repos/octocat/target-repo', redirect: 'manual' },
      ]);
      expect(prisma.project.update).not.toHaveBeenCalled();

      // Verify public sync also rejects unapproved redirect targets before contacting them
      const syncRequested: Array<{ url: string; redirect?: RequestRedirect }> = [];
      global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        syncRequested.push({ url, redirect: init?.redirect });
        return new Response(null, { status: 302, headers: { location: maliciousTarget } });
      }) as any;

      const syncRes = await request(app)
        .post('/api/github/projects/proj-personal-1/sync')
        .set('Authorization', `Bearer ${devToken}`)
        .send({ force: true });

      expect(syncRes.status).toBe(400);
      expect(syncRequested.length).toBeGreaterThanOrEqual(1);
      expect(syncRequested.every((entry) => entry.redirect === 'manual')).toBe(true);
      expect(
        syncRequested.every((entry) =>
          entry.url.startsWith('https://api.github.com/repos/octocat/existing-public')
        )
      ).toBe(true);
      expect(
        syncRequested.some(
          (entry) =>
            entry.url === maliciousTarget ||
            entry.url.includes('evil.example') ||
            entry.url.includes('/users/admin')
        )
      ).toBe(false);
      expect(prisma.project.update).not.toHaveBeenCalled();
    }

    // Exceeding max hop count stops cleanly without infinite redirects
    let loopCalls = 0;
    global.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      loopCalls++;
      expect(init?.redirect).toBe('manual');
      return new Response(null, {
        status: 307,
        headers: { location: `https://api.github.com/repos/octocat/hop-${loopCalls}` },
      });
    }) as any;

    const loopRes = await request(app)
      .post('/api/github/projects/proj-personal-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/hop-0' });
    expect(loopRes.status).toBe(400);
    expect(loopCalls).toBe(4); // initial request + 3 allowed hops
    expect(prisma.project.update).not.toHaveBeenCalled();

    // Legitimate single-hop https://api.github.com/repos/... redirect succeeds without auth header
    (prisma.project.update as any).mockResolvedValue({
      ...existingPublicProject,
      githubRepoOwner: 'octocat',
      githubRepoName: 'renamed-repo',
      githubDefaultBranch: 'main',
      githubSyncedAt: new Date(),
      githubSyncStatus: 'SYNCED',
      githubCachedData: { commits: [], pullRequests: [], issues: [] },
    });
    (prisma.activityLog.create as any).mockResolvedValue({ id: 'act-redir' });

    const seen: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      seen.push(url);
      expect(init?.redirect).toBe('manual');
      expect(new Headers(init?.headers).get('Authorization')).toBeNull();
      if (url === 'https://api.github.com/repos/octocat/old-repo') {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://api.github.com/repos/octocat/renamed-repo' },
        });
      }
      if (url === 'https://api.github.com/repos/octocat/renamed-repo') {
        return new Response(
          JSON.stringify({
            id: 3003,
            name: 'renamed-repo',
            full_name: 'octocat/renamed-repo',
            private: false,
            default_branch: 'main',
            html_url: 'https://github.com/octocat/renamed-repo',
            owner: { login: 'octocat' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as any;

    const okRedirectRes = await request(app)
      .post('/api/github/projects/proj-personal-1/connect-public')
      .set('Authorization', `Bearer ${devToken}`)
      .send({ repoFullName: 'octocat/old-repo' });
    expect(okRedirectRes.status).toBe(200);
    expect(seen).toContain('https://api.github.com/repos/octocat/old-repo');
    expect(seen).toContain('https://api.github.com/repos/octocat/renamed-repo');
  });
});
