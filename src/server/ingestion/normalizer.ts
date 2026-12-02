import { DayOfWeek } from "@prisma/client";

export function normalizeText(value: string): string {
  return value.normalize("NFC").replace(/\uFEFF/g, "").replace(/\s+/g, " ").trim();
}

export function normalizeEntityKey(value: string): string {
  return normalizeText(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function stripHonorifics(value: string): string {
  return normalizeText(value)
    .replace(/\b(prof|professor|dr|doctor|mr|mrs|ms|miss|rev|eng|sir)\b\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeDay(value: string): DayOfWeek | null {
  const normalized = normalizeText(value).toLowerCase().replace(/[^a-z]/g, "");
  const days: Record<string, DayOfWeek> = {
    m: DayOfWeek.MONDAY,
    mon: DayOfWeek.MONDAY,
    monday: DayOfWeek.MONDAY,
    tu: DayOfWeek.TUESDAY,
    tue: DayOfWeek.TUESDAY,
    tues: DayOfWeek.TUESDAY,
    tuesday: DayOfWeek.TUESDAY,
    w: DayOfWeek.WEDNESDAY,
    wed: DayOfWeek.WEDNESDAY,
    weds: DayOfWeek.WEDNESDAY,
    wednesday: DayOfWeek.WEDNESDAY,
    th: DayOfWeek.THURSDAY,
    thu: DayOfWeek.THURSDAY,
    thur: DayOfWeek.THURSDAY,
    thurs: DayOfWeek.THURSDAY,
    thursday: DayOfWeek.THURSDAY,
    f: DayOfWeek.FRIDAY,
    fri: DayOfWeek.FRIDAY,
    friday: DayOfWeek.FRIDAY,
    sa: DayOfWeek.SATURDAY,
    sat: DayOfWeek.SATURDAY,
    saturday: DayOfWeek.SATURDAY,
    su: DayOfWeek.SUNDAY,
    sun: DayOfWeek.SUNDAY,
    sunday: DayOfWeek.SUNDAY,
  };
  return days[normalized] ?? null;
}

function timeToMinutes(hourText: string, minuteText: string, meridiem?: string): number | null {
  let hour = Number(hourText);
  const minute = Number(minuteText);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59 || minute < 0) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour %= 12;
    if (meridiem.toLowerCase() === "pm") hour += 12;
  }
  if (hour < 0 || hour > 23) return null;
  return hour * 60 + minute;
}

function formatTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function parseSingleTime(value: string): number | null {
  const trimmed = normalizeText(value);
  const match = trimmed.match(/^\s*(\d{1,2})[:.]?(\d{2})?\s*(am|pm)?\s*$/i);
  if (match) {
    return timeToMinutes(match[1], match[2] ?? "0", match[3]);
  }
  const military = trimmed.match(/^\s*(\d{2})(\d{2})\s*$/);
  if (military) {
    return timeToMinutes(military[1], military[2]);
  }
  return null;
}

export function normalizeTimeRange(
  value: string,
  endValue?: string | null,
): { startTime: string; endTime: string } | null {
  if (endValue !== undefined && endValue !== null && normalizeText(endValue).length > 0) {
    const start = parseSingleTime(value);
    const end = parseSingleTime(endValue);
    if (start !== null && end !== null && end > start) {
      return { startTime: formatTime(start), endTime: formatTime(end) };
    }
    return null;
  }

  const trimmed = normalizeText(value);
  const match = trimmed.match(
    /^\s*(\d{1,2})[:.]?(\d{2})?\s*(am|pm)?\s*(?:[-–—]|to)\s*(\d{1,2})[:.]?(\d{2})?\s*(am|pm)?\s*$/i,
  );
  if (match) {
    const sharedMeridiem = match[6] ?? match[3];
    const start = timeToMinutes(match[1], match[2] ?? "0", match[3] ?? sharedMeridiem);
    const end = timeToMinutes(match[4], match[5] ?? "0", match[6] ?? sharedMeridiem);
    if (start !== null && end !== null && end > start) {
      return { startTime: formatTime(start), endTime: formatTime(end) };
    }
  }

  const militaryMatch = trimmed.match(/^\s*(\d{2})(\d{2})\s*[-–—]\s*(\d{2})(\d{2})\s*$/);
  if (militaryMatch) {
    const start = timeToMinutes(militaryMatch[1], militaryMatch[2]);
    const end = timeToMinutes(militaryMatch[3], militaryMatch[4]);
    if (start !== null && end !== null && end > start) {
      return { startTime: formatTime(start), endTime: formatTime(end) };
    }
  }

  return null;
}
