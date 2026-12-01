import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampScrollOffset,
  followTabBarHidden,
  nextDirectionRun,
  shouldLockTabBarShown,
  tabBarSettleTarget,
  TAB_BAR_BOTTOM_REVEAL,
  TAB_BAR_HIDE_AFTER,
} from '../src/app/navigation/tabBarScrollMotion';

const base = { delta: 10, maxY: 2000, contentStable: true, reducedMotion: false };

describe('Bottom tab bar scroll hide/show', () => {
  it('clamps elastic overscroll to the content range', () => {
    assert.deepEqual(clampScrollOffset(-40, 3000, 800), { y: 0, maxY: 2200 });
    assert.deepEqual(clampScrollOffset(2300, 3000, 800), { y: 2200, maxY: 2200 });
    assert.deepEqual(clampScrollOffset(100, 500, 800), { y: 0, maxY: 0 });
  });

  it('keeps the bar shown at the top and inside the hide threshold', () => {
    assert.equal(shouldLockTabBarShown({ ...base, y: 0 }), true);
    assert.equal(shouldLockTabBarShown({ ...base, y: TAB_BAR_HIDE_AFTER }), true);
    assert.equal(shouldLockTabBarShown({ ...base, y: TAB_BAR_HIDE_AFTER + 1 }), false);
  });

  it('reveals the bar on reaching the end of stable content', () => {
    const y = base.maxY - TAB_BAR_BOTTOM_REVEAL;
    assert.equal(shouldLockTabBarShown({ ...base, y }), true);
    assert.equal(shouldLockTabBarShown({ ...base, y, contentStable: false }), false);
    assert.equal(shouldLockTabBarShown({ ...base, y, delta: -10 }), false);
  });

  it('never hides with reduced motion', () => {
    assert.equal(shouldLockTabBarShown({ ...base, y: 600, reducedMotion: true }), true);
    assert.equal(tabBarSettleTarget(600, 1, true), 0);
  });

  it('follows the finger and stays within 0..1', () => {
    assert.equal(followTabBarHidden(0, 70, 140), 0.5);
    assert.equal(followTabBarHidden(0.5, -70, 140), 0);
    assert.equal(followTabBarHidden(0.9, 500, 140), 1);
    assert.equal(followTabBarHidden(0.1, -500, 140), 0);
    assert.equal(followTabBarHidden(0, 5, 0), 1);
  });

  it('restarts the direction run when the direction changes', () => {
    assert.equal(nextDirectionRun(6, 4), 10);
    assert.equal(nextDirectionRun(6, -3), -3);
    assert.equal(nextDirectionRun(-6, -3), -9);
  });

  it('settles to the last direction, or shown near the top', () => {
    assert.equal(tabBarSettleTarget(600, 1, false), 1);
    assert.equal(tabBarSettleTarget(600, 0, false), 0);
    assert.equal(tabBarSettleTarget(TAB_BAR_HIDE_AFTER, 1, false), 0);
  });
});
