export const commandCopy = {
  pending:
    'This change is still processing. Check its status before starting another change.',
  unknown:
    'The result has not been confirmed. Check its status before starting another change.',
  check: 'Check status',
  refreshingConfirmed: 'The change is confirmed. Finishing the updated view…',
  refreshFailed:
    'The change was saved, but the updated view could not be loaded. Refresh to finish without repeating the change.',
  retryRefresh: 'Refresh to finish',
  processing: 'Processing…',
} as const;
