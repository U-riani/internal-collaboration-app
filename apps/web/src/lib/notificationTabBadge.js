// The tab uses the same server-provided count as the Inbox, not chat activity.
export function notificationTabLabel(count) {
  if (!Number.isSafeInteger(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

// Return an effect cleanup so logout/unmount and rapid count changes cannot
// leave a stale title or allow an old image load to overwrite a newer badge.
export function applyNotificationTabBadge(count, doc = document) {
  const label = notificationTabLabel(count);
  if (!label) return undefined;

  const originalTitle = doc.title;
  const icon = doc.querySelector('link[rel="icon"]');
  const originalHref = icon?.getAttribute("href");
  doc.title = `(${label}) ${originalTitle}`;

  let active = true;
  let image;
  if (icon && originalHref) {
    image = doc.createElement("img");
    image.onload = () => {
      if (!active) return;
      try {
        const canvas = doc.createElement("canvas");
        canvas.width = canvas.height = 64;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        // Keep the original brand icon underneath a high-contrast count.
        ctx.drawImage(image, 0, 0, 64, 64);
        ctx.beginPath();
        ctx.arc(40, 24, 22, 0, Math.PI * 2);
        ctx.fillStyle = "#dc2626";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.font = `bold ${label.length === 1 ? 32 : label.length === 2 ? 25 : 18}px Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, 40, 25, 39);
        icon.setAttribute("href", canvas.toDataURL("image/png"));
      } catch {
        // The title remains useful when a browser blocks canvas/icon updates.
      }
    };
    image.src = originalHref;
  }

  return () => {
    active = false;
    if (image) image.onload = null;
    doc.title = originalTitle;
    if (icon && originalHref) icon.setAttribute("href", originalHref);
  };
}
