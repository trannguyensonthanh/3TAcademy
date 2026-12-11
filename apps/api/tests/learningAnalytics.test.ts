import { describe, expect, it } from 'vitest';
import { aiServiceClient } from '../src/integrations/aiService.client.js';
import { evaluateDropoutRiskDeterministic } from '../src/integrations/learningAnalytics.service.js';
import { isAiServiceUp } from './helpers/aiService.js';

const aiUp = await isAiServiceUp();

describe('Learning Analytics & Explainable Early-Warning Dropout Model (V1 Fallback + V2 LightGBM TreeSHAP)', () => {
  it('keeps newly opened cohorts with 0 REPLAY_READY sessions at LOW risk (zero false alarm) across TS V1 & Python V2', async () => {
    const newOpeningInput = {
      enrollmentId: '901',
      status: 'ACTIVE',
      finalExamPassed: false,
      totalSessionsCount: 6,
      replayReadySessionsCount: 0,
      completedSessionsCount: 0,
      daysSinceLastActivity: 12,
      daysSinceEnrolled: 12,
      failedQuizAttemptsCount: 0,
      totalQuizAttemptsCount: 0,
      bestFailedQuizScorePct: null,
      passScorePct: 70,
      uncompletedSessionsWithEarlyPauseCount: 0,
      startedUncompletedSessionsCount: 0,
    };

    const localPred = evaluateDropoutRiskDeterministic(newOpeningInput);
    expect(localPred.riskLevel).toBe('LOW');
    expect(localPred.dropoutRiskScore).toBeLessThan(0.1);

    // Local deterministic model was verified above; Python parity needs the AI Service.
    if (!aiUp) return ctx.skip();
    const pyResp = await aiServiceClient.scoreEnrollmentsDropoutRisk([newOpeningInput]);
    const pyPred = pyResp.predictions[0]!;
    expect(pyPred.riskLevel).toBe('LOW');
    expect(pyPred.dropoutRiskScore).toBeLessThan(0.1);
  }, 15000);

  it('detects active academic strugglers early (recent login + repeated failed quizzes + behind pace) with Vietnamese explanations', async (ctx) => {
    const strugglerInput = {
      enrollmentId: '902',
      status: 'ACTIVE',
      finalExamPassed: false,
      totalSessionsCount: 6,
      replayReadySessionsCount: 4,
      completedSessionsCount: 1,
      daysSinceLastActivity: 1,
      daysSinceEnrolled: 18,
      failedQuizAttemptsCount: 3,
      totalQuizAttemptsCount: 4,
      bestFailedQuizScorePct: 45,
      passScorePct: 70,
      uncompletedSessionsWithEarlyPauseCount: 2,
      startedUncompletedSessionsCount: 2,
      strugglingQuizLabel: 'Buổi 2 (45%)',
      pausedVideoLabel: 'Buổi 3 [08:20]',
    };

    const localPred = evaluateDropoutRiskDeterministic(strugglerInput);
    expect(localPred.riskLevel).toBe('HIGH');
    expect(localPred.dropoutRiskScore).toBeGreaterThanOrEqual(0.65);
    expect(localPred.riskReasonsVi.some((r) => r.includes('Buổi 2'))).toBe(true);

    // Local deterministic model was verified above; Python parity needs the AI Service.
    if (!aiUp) return ctx.skip();
    const pyResp = await aiServiceClient.scoreEnrollmentsDropoutRisk([strugglerInput]);
    const pyPred = pyResp.predictions[0]!;
    expect(pyPred.riskLevel).toBe('HIGH');
    expect(pyPred.dropoutRiskScore).toBeGreaterThanOrEqual(0.65);
    expect(pyPred.riskReasonsVi.some((r) => r.includes('Buổi 2'))).toBe(true);
  }, 15000);

  it('always assigns LOW risk (0.02) to completed or graduated enrollments', () => {
    const completedPred = evaluateDropoutRiskDeterministic({
      enrollmentId: '903',
      status: 'COMPLETED',
      finalExamPassed: true,
      totalSessionsCount: 6,
      replayReadySessionsCount: 6,
      completedSessionsCount: 6,
      daysSinceLastActivity: 30,
      daysSinceEnrolled: 60,
      failedQuizAttemptsCount: 1,
      totalQuizAttemptsCount: 7,
      bestFailedQuizScorePct: null,
      passScorePct: 70,
      uncompletedSessionsWithEarlyPauseCount: 0,
      startedUncompletedSessionsCount: 0,
    });

    expect(completedPred.riskLevel).toBe('LOW');
    expect(completedPred.dropoutRiskScore).toBe(0.02);
  });
});
