const resetFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/** The UTC day the quota resets, such as "Dec 1". */
export function resetDate(resetsAt: string) {
  return resetFormat.format(new Date(resetsAt));
}
