import { describe, expect, it, vi } from 'vitest';
import {
  buildProjectSearchUrl,
  createCloudApiClient,
  createSyncController,
  parseProjectIdFromSearch,
} from '../src/core/cloudSync';
import { buildFeedbackIssueUrl } from '../src/core/feedback';
import { formatAppVersion } from '../src/core/version';

describe('SchaltFlow Digital — Suite integration utilities', () => {
  it('formats version and builds privacy-safe Digital feedback URL', () => {
    const v = formatAppVersion('0.1.0-r0.0');
    expect(v.short).toBe('v0.1');
    expect(v.full).toBe('v0.1-r0.0');

    const url = buildFeedbackIssueUrl(v.full, {
      viewportWidth: 1440,
      viewportHeight: 900,
      devicePixelRatio: 2,
      inputMode: 'trackpad',
      isTouchUi: false,
    });
    expect(url).toContain('github.com/jj1urg/SchaltFlow-Digital/issues/new');
    expect(url).toContain('SchaltFlow+Digital');
    expect(url).toContain('trackpad');
  });

  it('parses ?project= query and communicates with app=digital API', async () => {
    expect(parseProjectIdFromSearch('?project=dig_123')).toBe('dig_123');
    expect(buildProjectSearchUrl('/digital/', '', '', 'dig_123')).toBe('/digital/?project=dig_123');

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/api/projects?app=digital') {
        return new Response(JSON.stringify({ projects: [], quota: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ user: null, quota: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const api = createCloudApiClient(mockFetch);
    const listRes = await api.listProjects('digital');
    expect(listRes.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/projects?app=digital',
      expect.objectContaining({ method: 'GET' }),
    );

    const ctrl = createSyncController({
      appType: 'digital',
      api,
      getCurrentPayload: () => ({ name: 'Demo', data: { files: [] } }),
      isOnline: () => true,
    });
    expect(ctrl.getState().status).toBe('local');
    ctrl.dispose();
  });
});
