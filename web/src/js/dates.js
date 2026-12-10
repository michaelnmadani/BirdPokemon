// Date helpers with no browser APIs, so they run under `node --test`.

const DAY = 86400000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Heading for a list of sightings: "Today", "Yesterday", "This week", or "November 2026". */
export function dayGroup(iso, now = new Date()) {
  const date = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This week';
  return `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
}

/** [{ heading, items }] in the order the items come (newest first). */
export function groupByDay(items, dateOf, now = new Date()) {
  const groups = [];
  for (const item of items) {
    const heading = dayGroup(dateOf(item), now);
    if (groups.at(-1)?.heading === heading) groups.at(-1).items.push(item);
    else groups.push({ heading, items: [item] });
  }
  return groups;
}

/** Date -> "YYYY-MM-DDTHH:MM" in local time, for <input type="datetime-local">. */
export function toLocalInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
