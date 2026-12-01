import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openUrlWith, type OpenUrlDeps } from '../src/shared/utils/open-url-logic';

function deps(overrides: Partial<OpenUrlDeps> = {}) {
  const calls: string[] = [];
  const d: OpenUrlDeps = {
    canOpenURL: async () => {
      calls.push('can');
      return false;
    },
    openURL: async () => {
      calls.push('open');
    },
    openInAppBrowser: async () => {
      calls.push('tab');
    },
    ...overrides,
  };
  return { d, calls };
}

describe('openUrl', () => {
  it('opens web links in an in-app tab without asking canOpenURL, which Android can answer false for https', async () => {
    const { d, calls } = deps();
    assert.equal(await openUrlWith('https://www.tuneonus.com/onusfit/terms', d), 'opened');
    assert.deepEqual(calls, ['tab']);
  });

  it('falls back to the system browser, then reports failure', async () => {
    const fail = async () => {
      throw new Error('no activity');
    };
    const browser = deps({ openInAppBrowser: fail });
    assert.equal(await openUrlWith('https://example.com', browser.d), 'opened');
    assert.deepEqual(browser.calls, ['open']);
    assert.equal(await openUrlWith('https://example.com', deps({ openURL: fail, openInAppBrowser: fail }).d), 'failed');
  });

  it('still checks other schemes first', async () => {
    const { d, calls } = deps();
    assert.equal(await openUrlWith('mailto:support@example.com', d), 'unsupported');
    assert.deepEqual(calls, ['can']);
  });
});
