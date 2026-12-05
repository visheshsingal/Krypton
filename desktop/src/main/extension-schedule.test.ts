const { isWithinProtectionSchedule } = require('../../extension/protection-schedule') as {
  isWithinProtectionSchedule: (policy: unknown, now?: Date) => boolean;
};

const policy = {
  enabled: true,
  domains: ['chatgpt.com'],
  schedule: {
    enabled: true,
    workDays: [1, 2, 3, 4, 5],
    startTime: '09:00',
    endTime: '18:00',
    timezone: 'UTC',
  },
};

describe('browser extension protection schedule', () => {
  test('runs within the administrator-configured work hours', () => {
    expect(isWithinProtectionSchedule(policy, new Date('2026-12-03T10:00:00Z'))).toBe(true);
    expect(isWithinProtectionSchedule(policy, new Date('2026-12-03T18:00:00Z'))).toBe(false);
    expect(isWithinProtectionSchedule(policy, new Date('2026-12-05T10:00:00Z'))).toBe(false);
  });

  test('applies overnight hours to the configured start day', () => {
    const overnightPolicy = {
      ...policy,
      schedule: { ...policy.schedule, startTime: '22:00', endTime: '06:00' },
    };
    expect(isWithinProtectionSchedule(overnightPolicy, new Date('2026-12-04T02:00:00Z'))).toBe(true);
    expect(isWithinProtectionSchedule(overnightPolicy, new Date('2026-12-06T02:00:00Z'))).toBe(false);
  });

  test('fails closed for malformed configured schedules', () => {
    expect(isWithinProtectionSchedule({
      ...policy,
      schedule: { ...policy.schedule, timezone: 'Not/A_Timezone' },
    }, new Date('2026-12-03T10:00:00Z'))).toBe(false);
  });
});
