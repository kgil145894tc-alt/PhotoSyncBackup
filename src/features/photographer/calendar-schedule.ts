import type { CalendarTimeSlot } from '@/types/calendar';

export function getTimeMinutes(value: string) {
  const [hour = '0', minute = '0'] = value.split(':');
  return Number(hour) * 60 + Number(minute);
}

export function formatScheduleDuration(totalMinutes: number) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (hours) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes || !hours) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  return parts.join(' ');
}

export function shiftScheduleDate(date: string, days: number) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

export function getScheduleMinutes(slots: CalendarTimeSlot[], closed: boolean) {
  const groups = {
    available: new Int8Array(1440),
    booked: new Int8Array(1440),
    unavailable: new Int8Array(1440),
  };
  for (const { startTime, endTime, status } of slots) {
    groups[status].fill(1, getTimeMinutes(startTime), getTimeMinutes(endTime));
  }

  let booked = 0;
  let available = 0;
  for (let minute = 0; minute < 1440; minute++) {
    booked += groups.booked[minute];
    // A booking can use one photographer while another is still available.
    if (!closed && groups.available[minute] && !groups.unavailable[minute]) available++;
  }
  return { booked, available };
}
