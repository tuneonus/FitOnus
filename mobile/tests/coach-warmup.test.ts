import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { CoachApi } from '../src/features/ai-coach/services/coach-api';
import {
  isCoachWarm,
  resetCoachWarmUpForTests,
  warmUpCoach,
} from '../src/features/ai-coach/services/coach-warmup';
import { useCoachStore } from '../src/features/ai-coach/store/coachStore';
import { useHealthStore } from '../src/features/health-integration/store/healthStore';
import { setAiCoachStreamingEnabledForTests } from '../src/shared/constants/featureFlags';

const origWarmUp = CoachApi.warmUp;
const origSendMessage = CoachApi.sendMessage;
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const reply = { text: 'Hi!', followUps: [], sources: [], conversationId: 'conv-warm-1' };

describe('AI Coach warm-up (sleeping AI backend)', () => {
  beforeEach(() => {
    resetCoachWarmUpForTests();
    useHealthStore.setState({ status: 'connected' });
    setAiCoachStreamingEnabledForTests(false);
    useCoachStore.getState().newConversation();
  });

  afterEach(() => {
    CoachApi.warmUp = origWarmUp;
    CoachApi.sendMessage = origSendMessage;
    setAiCoachStreamingEnabledForTests(null);
    resetCoachWarmUpForTests();
    useCoachStore.getState().newConversation();
  });

  it('shares one warm-up request and remembers a ready backend', async () => {
    let calls = 0;
    CoachApi.warmUp = async () => {
      calls += 1;
      return true;
    };

    await Promise.all([warmUpCoach(), warmUpCoach()]);
    await warmUpCoach();
    assert.equal(calls, 1);
    assert.equal(isCoachWarm(), true);
  });

  it('does not remember a failed or not-ready warm-up', async () => {
    CoachApi.warmUp = async () => false;
    await warmUpCoach();
    assert.equal(isCoachWarm(), false);

    CoachApi.warmUp = async () => {
      throw new Error('Network Error');
    };
    await assert.doesNotReject(warmUpCoach());
    assert.equal(isCoachWarm(), false);
  });

  it('holds the message until the backend is awake, showing a wake-up notice when the wait is long', async () => {
    const wake = deferred<boolean>();
    CoachApi.warmUp = () => wake.promise;
    let sendCalls = 0;
    CoachApi.sendMessage = async () => {
      sendCalls += 1;
      return reply;
    };

    useCoachStore.getState().send('Hello coach');
    await tick(900);
    assert.equal(sendCalls, 0, 'nothing is sent while the backend is still waking');
    const waiting = useCoachStore.getState().messages[1];
    assert.equal(waiting?.status, 'thinking');
    assert.match(waiting?.statusMessage ?? '', /Waking up your coach/);

    wake.resolve(true);
    await tick(20);
    assert.equal(sendCalls, 1);
    const done = useCoachStore.getState().messages[1];
    assert.equal(done?.status, 'done');
    assert.equal(done?.text, 'Hi!');
    assert.equal(done?.statusMessage, undefined);
  });

  it('still sends the message when the warm-up fails (for example an older backend without the route)', async () => {
    CoachApi.warmUp = async () => {
      throw new Error('Request failed with status code 404');
    };
    let sendCalls = 0;
    CoachApi.sendMessage = async () => {
      sendCalls += 1;
      return reply;
    };

    useCoachStore.getState().send('Hello coach');
    await tick(20);
    assert.equal(sendCalls, 1);
    assert.equal(useCoachStore.getState().messages[1]?.status, 'done');
  });

  it('sends without waiting while the backend is known to be awake', async () => {
    let warmCalls = 0;
    CoachApi.warmUp = async () => {
      warmCalls += 1;
      return true;
    };
    await warmUpCoach();
    let sendCalls = 0;
    CoachApi.sendMessage = async () => {
      sendCalls += 1;
      return reply;
    };

    useCoachStore.getState().send('Hello again');
    await tick(5);
    assert.equal(sendCalls, 1);
    assert.equal(warmCalls, 1);
  });
});
