function isWithinProtectionSchedule(aiSiteBlock, now = new Date()) {
  if (
    !aiSiteBlock?.enabled ||
    !Array.isArray(aiSiteBlock.domains) ||
    aiSiteBlock.domains.length === 0
  ) return true;

  const schedule = aiSiteBlock.schedule;
  if (!schedule || schedule.enabled !== true) return true;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: schedule.timezone || 'Asia/Kolkata',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(now);
    const weekdays = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    const weekday = parts.find((part) => part.type === 'weekday')?.value;
    const currentDay = weekdays[weekday];
    const currentHour = Number(parts.find((part) => part.type === 'hour')?.value);
    const currentMinute = Number(parts.find((part) => part.type === 'minute')?.value);
    const currentMinutes = currentHour * 60 + currentMinute;
    const parseTime = (value) => {
      const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
      if (!match) throw new Error('Invalid protection schedule time.');
      return Number(match[1]) * 60 + Number(match[2]);
    };
    const start = parseTime(schedule.startTime);
    const end = parseTime(schedule.endTime);
    const overnight = start > end;
    const scheduledDay = overnight && currentMinutes < end
      ? currentDay === 1 ? 7 : currentDay - 1
      : currentDay;
    return Array.isArray(schedule.workDays) &&
      schedule.workDays.includes(scheduledDay) &&
      (start === end
        ? false
        : !overnight
          ? currentMinutes >= start && currentMinutes < end
          : currentMinutes >= start || currentMinutes < end);
  } catch {
    return false;
  }
}

globalThis.isWithinProtectionSchedule = isWithinProtectionSchedule;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { isWithinProtectionSchedule };
}
