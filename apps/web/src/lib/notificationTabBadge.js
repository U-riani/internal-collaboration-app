// The tab uses the same server-provided count as the Inbox, not chat activity.
export function notificationTabLabel(count) {
  if (!Number.isSafeInteger(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

// Only change the document title. The original favicon stays untouched.
// React calls the cleanup before updating the count and on logout/unmount.
export function applyNotificationTabBadge(count, doc = document) {
  const label = notificationTabLabel(count);
  if (!label) return undefined;

  const originalTitle = doc.title;
  doc.title = `(${label}) ${originalTitle}`;

  return () => {
    doc.title = originalTitle;
  };
}
