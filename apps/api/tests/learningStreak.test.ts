import { describe, expect, it } from 'vitest';
import {
  computeLearningStreakFromTimestamps,
  toVietnamDateKey,
} from '../src/modules/learning/learningStreak.helper.js';

describe('computeLearningStreakFromTimestamps (Asia/Ho_Chi_Minh UTC+7)', () => {
  it('groups timestamps by Vietnam calendar day (UTC+7) accurately', () => {
    // 2026-12-09 23:30 VN time = 2026-12-09T16:30:00Z -> '2026-12-09'
    expect(toVietnamDateKey('2026-12-09T16:30:00.000Z')).toBe('2026-12-09');
    // 2026-12-10 00:30 VN time = 2026-12-09T17:30:00Z -> '2026-12-10'
    expect(toVietnamDateKey('2026-12-09T17:30:00.000Z')).toBe('2026-12-10');
  });

  it('computes consecutive daily streak when student studied today and previous days', () => {
    const now = new Date('2026-12-10T06:00:00.000Z'); // 13:00 VN on 2026-12-10
    const summary = computeLearningStreakFromTimestamps(
      [
        '2026-12-10T03:00:00.000Z', // 10/12
        '2026-12-10T05:00:00.000Z', // same day 10/12 (deduplicated)
        '2026-12-09T10:00:00.000Z', // 09/12
        '2026-12-08T12:00:00.000Z', // 08/12
        '2026-12-04T12:00:00.000Z', // older isolated day 04/12
      ],
      now
    );

    expect(summary.streakDays).toBe(3);
    expect(summary.studiedToday).toBe(true);
    expect(summary.streakAtRiskToday).toBe(false);
    expect(summary.longestStreakDays).toBe(3);
    expect(summary.totalActiveDays).toBe(4);
    expect(summary.last7Days).toHaveLength(7);
    expect(summary.last7Days[6]).toMatchObject({
      date: '2026-12-10',
      active: true,
      isToday: true,
    });
  });

  it('keeps yesterday streak alive during today (streakAtRiskToday) and resets to 0 when missing >= 2 days', () => {
    const now = new Date('2026-12-10T06:00:00.000Z'); // 10/12 VN

    const aliveFromYesterday = computeLearningStreakFromTimestamps(
      ['2026-12-09T08:00:00.000Z', '2026-12-08T08:00:00.000Z'],
      now
    );
    expect(aliveFromYesterday.streakDays).toBe(2);
    expect(aliveFromYesterday.studiedToday).toBe(false);
    expect(aliveFromYesterday.streakAtRiskToday).toBe(true);

    const brokenStreak = computeLearningStreakFromTimestamps(
      ['2026-12-08T08:00:00.000Z', '2026-12-07T08:00:00.000Z', '2026-12-06T08:00:00.000Z'],
      now
    );
    expect(brokenStreak.streakDays).toBe(0);
    expect(brokenStreak.studiedToday).toBe(false);
    expect(brokenStreak.streakAtRiskToday).toBe(false);
    expect(brokenStreak.longestStreakDays).toBe(3);
  });
});
