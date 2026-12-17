import { Temporal } from "@js-temporal/polyfill";


/** Calendar-day arithmetic in machine time, including 23/25-hour DST days. */
export function reportingWindow(now: Date, timeZone: string, dayStart: string) {
  const local = Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO(
    timeZone,
  );
  const time = Temporal.PlainTime.from(dayStart);
  let date = local.toPlainDate();
  let start = date.toZonedDateTime({ timeZone, plainTime: time });
  if(Temporal.ZonedDateTime.compare(local, start) < 0) {
    date = date.subtract({ days: 1 });
    start = date.toZonedDateTime({ timeZone, plainTime: time });
  }
  const end = date
    .add({ days: 1 })
    .toZonedDateTime({ timeZone, plainTime: time });

  return {
    start: new Date(start.epochMilliseconds),
    end: new Date(end.epochMilliseconds),
  };
}
