import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CURRENT_LEGAL_VERSIONS } from '../../../src/modules/profile/index.js';
import { createTestContext, login, seedUser, type TestContext } from '../../helpers/test-app.js';

/** YYYY-MM-DD for someone `years` old today (UTC), shifted by `dayOffset` days. */
const bornYearsAgo = (years: number, dayOffset = 0): string => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate() + dayOffset))
    .toISOString()
    .slice(0, 10);
};

describe('three-screen onboarding, age eligibility and consents', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({ MEMBER_MIN_AGE: '18' });
  });
  afterAll(() => ctx.close());

  const member = async () => (await login(ctx.app, await seedUser(ctx.db.pool))).auth;
  const step = (auth: Record<string, string>, body: object) =>
    request(ctx.app).post('/api/v1/profile/onboarding/step').set(auth).send(body);

  it('saves About You, Body & Goal and completes with Training skipped', async () => {
    const auth = await member();
    const about = await step(auth, { step: 'about', data: { name: 'Asha', sex: 'female', dob: '1995-07-21' } });
    expect(about.status).toBe(200);
    expect(about.body.data).toMatchObject({ name: 'Asha', dateOfBirth: '1995-07-21', currentOnboardingStep: 'about' });

    const body = await step(auth, { step: 'bodyGoal', data: { heightCm: 162, weightKg: 58, goal: 'lose' } });
    expect(body.status).toBe(200);
    expect(body.body.data.calculatedTargets).not.toBeNull();

    const done = await request(ctx.app).post('/api/v1/profile/onboarding/complete').set(auth).send({});
    expect(done.status).toBe(200);
    const me = await request(ctx.app).get('/api/v1/profile/me').set(auth);
    expect(me.body.data).toMatchObject({ onboardingCompleted: true, experienceLevel: null, workoutDaysPerWeek: null });
  });

  it('refuses members younger than the policy with AGE_NOT_ELIGIBLE and bad values with 400', async () => {
    const auth = await member();
    const young = await step(auth, { step: 'about', data: { dob: bornYearsAgo(18, 1) } });
    expect(young.status).toBe(422);
    expect(young.body.error).toMatchObject({ code: 'AGE_NOT_ELIGIBLE', details: { minimumAge: 18 } });

    // Previously a database CHECK violation (500); now rejected by validation.
    const badGoal = await step(auth, { step: 'bodyGoal', data: { goal: 'teleport' } });
    expect(badGoal.status).toBe(400);
    const badDate = await step(auth, { step: 'about', data: { dob: '1919-06-01' } });
    expect(badDate.status).toBe(400);

    const me = await request(ctx.app).get('/api/v1/profile/me').set(auth);
    expect(me.body.data.dateOfBirth).toBeNull();
    const patch = await request(ctx.app)
      .patch('/api/v1/profile/me')
      .set(auth)
      .send({ version: me.body.data.version, dateOfBirth: bornYearsAgo(16) });
    expect(patch.status).toBe(422);
  });

  it('cannot complete onboarding without a date of birth (no assumed age)', async () => {
    const auth = await member();
    await step(auth, { step: 'bodyGoal', data: { heightCm: 175, weightKg: 70, goal: 'maintain' } });
    const me = await request(ctx.app).get('/api/v1/profile/me').set(auth);
    expect(me.body.data.calculatedTargets).toBeNull();
    const done = await request(ctx.app).post('/api/v1/profile/onboarding/complete').set(auth).send({});
    expect(done.status).toBe(400);
    expect(done.body.error.details.missing).toEqual(['dateOfBirth']);
  });

  it('records versioned consents separately and gates health syncing on health-data consent', async () => {
    const auth = await member();
    const versions = CURRENT_LEGAL_VERSIONS;

    const initial = await request(ctx.app).get('/api/v1/profile/consents').set(auth);
    expect(initial.body.data).toEqual({
      terms: { currentVersion: versions.terms, acceptedVersion: null, acceptedAt: null, upToDate: false },
      healthData: { currentVersion: versions.healthData, version: null, recordedAt: null, granted: false },
    });

    const blocked = await request(ctx.app).patch('/api/v1/profile/settings').set(auth).send({ healthConnectEnabled: true });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('HEALTH_CONSENT_REQUIRED');

    const stale = await request(ctx.app)
      .post('/api/v1/profile/consents')
      .set(auth)
      .send({ type: 'health_data', version: '2020-01-01', granted: true });
    expect(stale.status).toBe(409);

    const granted = await request(ctx.app)
      .post('/api/v1/profile/consents')
      .set(auth)
      .send({ type: 'health_data', version: versions.healthData, granted: true });
    expect(granted.status).toBe(200);
    expect(granted.body.data.healthData.granted).toBe(true);
    expect(granted.body.data.terms.upToDate).toBe(false);

    const on = await request(ctx.app).patch('/api/v1/profile/settings').set(auth).send({ healthConnectEnabled: true });
    expect(on.status).toBe(200);

    const withdrawn = await request(ctx.app)
      .post('/api/v1/profile/consents')
      .set(auth)
      .send({ type: 'health_data', version: versions.healthData, granted: false });
    expect(withdrawn.body.data.healthData.granted).toBe(false);
    const settings = await request(ctx.app).get('/api/v1/profile/settings').set(auth);
    expect(settings.body.data.healthConnectEnabled).toBe(false);

    const terms = await request(ctx.app).post('/api/v1/profile/consents').set(auth).send({ type: 'terms', version: versions.terms });
    expect(terms.body.data.terms).toMatchObject({ acceptedVersion: versions.terms, upToDate: true });

    // A Terms row can never be a refusal, even written directly.
    await expect(
      ctx.db.pool.query(
        `INSERT INTO member_consents (user_id, consent_type, document_version, granted, source)
         SELECT user_id, 'terms', $1, false, 'app' FROM member_consents LIMIT 1`,
        [versions.terms],
      ),
    ).rejects.toThrow(/member_consents_terms_granted/);
  });
});
