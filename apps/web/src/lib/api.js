import { exportUniverSnapshotToXlsx } from "./xlsx.js";

let accessToken = null;
localStorage.removeItem("collab_access_token");
let refreshPromise = null;

const SESSION_ENDED_CODES = new Set([
  "AUTH_REFRESH_REQUIRED",
  "AUTH_REFRESH_INVALID",
  "AUTH_REFRESH_USED",
  "AUTH_ACCOUNT_DISABLED",
  "AUTH_SESSION_EXPIRED",
]);

export function setAccessToken(token) {
  accessToken = token;
}

export function getAccessToken() {
  return accessToken;
}

function sessionError(message, response, body = {}) {
  const error = new Error(message);
  error.status = response?.status;
  error.code = body.error?.code;
  error.details = body.error?.details;
  error.sessionEnded =
    response?.status === 401 && SESSION_ENDED_CODES.has(error.code);
  return error;
}

export async function refreshSession() {
  if (!refreshPromise) {
    const requestRefresh = () =>
      fetch("/api/v1/auth/refresh", { method: "POST", credentials: "include" });

    // Serialize refresh-cookie rotation across tabs when Web Locks is available.
    refreshPromise = (
      navigator.locks
        ? navigator.locks.request("collab-refresh", requestRefresh)
        : requestRefresh()
    )
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw sessionError(
            body.error?.message || "Could not refresh session",
            response,
            body,
          );
        }
        setAccessToken(body.data.accessToken);
        return body.data;
      })
      .catch((error) => {
        if (error.sessionEnded) {
          setAccessToken(null);
          window.dispatchEvent(new Event("collab:session-ended"));
        }
        throw error;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

export async function api(path, options = {}, retry = true) {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && options.body !== undefined)
    headers.set("content-type", "application/json");
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    credentials: "include",
  });
  if (response.status === 401 && retry && !path.startsWith("/auth/")) {
    await refreshSession();
    return api(path, options, false);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error?.message || "Request failed");
    error.code = body.error?.code;
    error.details = body.error?.details;
    error.requestId = body.requestId || response.headers.get("x-request-id") || null;
    throw error;
  }
  return body;
}

export async function uploadFile(file) {
  // Keep the original endpoint for small files and older clients. Chunk large
  // files so one request never exceeds a proxy's body-size limit.
  if (file.size <= 16 * 1024 * 1024) {
    const form = new FormData();
    form.append("file", file);
    return (await api("/files", { method: "POST", body: form })).data;
  }

  const started = await api("/files/uploads", {
    method: "POST",
    body: JSON.stringify({
      name: file.name,
      sizeBytes: file.size,
      mimeType: file.type || "application/octet-stream",
    }),
  });
  const { uploadId, chunkSize } = started.data;
  let completed = false;
  try {
    for (let offset = 0, index = 0; offset < file.size; offset += chunkSize, index++) {
      const form = new FormData();
      form.append("file", file.slice(offset, offset + chunkSize), file.name);
      await api(`/files/uploads/${uploadId}/chunks/${index}`, {
        method: "POST",
        body: form,
      });
    }
    const response = await api(`/files/uploads/${uploadId}/complete`, {
      method: "POST",
    });
    completed = true;
    return response.data;
  } finally {
    if (!completed) {
      await api(`/files/uploads/${uploadId}`, { method: "DELETE" }).catch(() => {});
    }
  }
}

// Opt-in upload transport for interfaces that need real byte progress and cancellation.
// The existing uploadFile() API stays intact for Messages, Tasks and Approvals.
// Upload several attachments with bounded concurrency. Keep successful IDs
// in a per-composer cache so a failed batch can retry without re-uploading
// the files that were already accepted by the server.
export async function uploadFiles(files, uploadedCache = new Map()) {
  const selected = Array.from(files || []);
  if (!selected.length) return [];

  const ids = new Array(selected.length);
  const failed = [];
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < selected.length) {
      const index = nextIndex++;
      const file = selected[index];
      try {
        let id = uploadedCache.get(file);
        if (!id) {
          id = (await uploadFile(file)).id;
          uploadedCache.set(file, id);
        }
        ids[index] = id;
      } catch (error) {
        failed.push({ name: file.name, message: error.message });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(3, selected.length) }, () => worker()),
  );

  if (failed.length) {
    const details = failed.map((entry) => `${entry.name}: ${entry.message}`).join("; ");
    throw new Error(
      `${failed.length} of ${selected.length} attachments could not be uploaded. Nothing was submitted. ${details}`,
    );
  }
  return ids;
}

export async function uploadFileWithProgress(file, { onProgress, signal } = {}) {
  async function send() {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Upload cancelled", "AbortError"));
        return;
      }
      const xhr = new XMLHttpRequest();
      const data = new FormData();
      data.append("file", file);
      xhr.open("POST", "/api/v1/files");
      xhr.withCredentials = true;
      const token = getAccessToken();
      if (token) xhr.setRequestHeader("authorization", "Bearer " + token);

      const abort = () => xhr.abort();
      const cleanup = () => signal?.removeEventListener("abort", abort);
      signal?.addEventListener("abort", abort, { once: true });
      xhr.upload.onprogress = (event) => {
        onProgress?.(event.loaded, event.lengthComputable ? event.total : file.size);
      };
      xhr.onerror = () => {
        cleanup();
        reject(new Error("Network error while uploading file"));
      };
      xhr.onabort = () => {
        cleanup();
        reject(new DOMException("Upload cancelled", "AbortError"));
      };
      xhr.onload = () => {
        cleanup();
        let response = {};
        try {
          response = JSON.parse(xhr.responseText || "{}");
        } catch {
          // A non-JSON error page is still reported as an HTTP error below.
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(response.data);
          return;
        }
        const error = new Error(
          response.error?.message || "Upload failed (HTTP " + xhr.status + ")",
        );
        error.status = xhr.status;
        error.code = response.error?.code;
        reject(error);
      };
      xhr.send(data);
    });
  }

  try {
    return await send();
  } catch (error) {
    if (error.status !== 401 || signal?.aborted) throw error;
    await refreshSession();
    return send();
  }
}

// Images need a bearer-authenticated fetch: an <img src="/api/..."> cannot
// send the in-memory access token. Return binary bytes for a short-lived blob URL.
export async function fetchImagePreview(id, { signal } = {}) {
  const load = () =>
    fetch(`/api/v1/files/${encodeURIComponent(id)}/preview`, {
      headers: { authorization: `Bearer ${getAccessToken()}` },
      credentials: "include",
      signal,
    });
  let response = await load();
  if (response.status === 401 && !signal?.aborted) {
    await refreshSession();
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    response = await load();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || "Image preview could not be loaded");
  }
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"].includes(type))
    throw new Error("The preview response was not a supported image");
  return response.blob();
}

// Preview bytes are fetched using the same authenticated file access as downloads.
export async function fetchFilePreview(id, { signal } = {}) {
  const load = () => fetch(`/api/v1/files/${encodeURIComponent(id)}/content-preview`, {
    headers: { authorization: `Bearer ${getAccessToken()}` },
    credentials: "include",
    signal,
  });
  let response = await load();
  if (response.status === 401 && !signal?.aborted) {
    await refreshSession();
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    response = await load();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || "File preview could not be loaded");
  }
  if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/octet-stream")
    throw new Error("Unexpected file preview response");
  // Enforce the same hard upper limit even if storage metadata is incorrect.
  const max = 25 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw new Error("This file is too large to preview");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The browser cannot stream this file");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new Error("This file is too large to preview");
      chunks.push(value);
    }
    return new Blob(chunks);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// Profile pictures live behind authenticated API routes, just like attachment
// previews. Never put the in-memory bearer token into an image URL.
export async function fetchAvatarImage(avatarUrl, { signal } = {}) {
  if (!/^\/api\/v1\/users\/[0-9a-f-]+\/avatar\?v=\d+$/i.test(avatarUrl))
    throw new Error("Unexpected profile photo URL");
  const load = () =>
    fetch(avatarUrl, {
      headers: accessToken ? { authorization: "Bearer " + accessToken } : {},
      credentials: "include",
      signal,
    });
  let response = await load();
  if (response.status === 401 && !signal?.aborted) {
    await refreshSession();
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    response = await load();
  }
  if (!response.ok) {
    const error = new Error("Profile photo could not be loaded");
    error.status = response.status;
    throw error;
  }
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(type))
    throw new Error("Unexpected profile photo type");
  return response.blob();
}

// One ZIP per message avoids triggering dozens of simultaneous browser
// downloads. The server verifies membership and builds a streamed archive.
export async function downloadMessageImages(conversationId, messageId) {
  const load = () => fetch(
    `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/images/archive`,
    {
      headers: { authorization: `Bearer ${getAccessToken()}` },
      credentials: "include",
    },
  );
  let response = await load();
  if (response.status === 401) {
    await refreshSession();
    response = await load();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || "Could not download images");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `message-images-${messageId}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The server resolves the current Drive location and verifies each file's
// access before streaming one ZIP. Never trust client-selected file IDs.
export async function downloadDriveArchive(scope, types, filename = "drive-files") {
  const load = () => fetch("/api/v1/drive/archive", {
    method: "POST",
    headers: {
      authorization: `Bearer ${getAccessToken()}`,
      "content-type": "application/json",
    },
    credentials: "include",
    body: JSON.stringify({ ...scope, ...(types ? { types } : {}) }),
  });
  let response = await load();
  if (response.status === 401) {
    await refreshSession();
    response = await load();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || "Could not prepare Drive archive");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filename.replace(/[^\p{L}\p{N} _.-]/gu, "_").slice(0, 100) || "drive-files"}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadFile(id, filename) {
  try {
    const sheetLink = await api(`/drive/sheets/by-file/${id}`);
    if (sheetLink.data?.driveItemId) {
      const sheet = await api(`/drive/sheets/${sheetLink.data.driveItemId}`);
      await exportUniverSnapshotToXlsx(
        sheet.data.snapshot,
        filename || sheet.data.name || "Spreadsheet",
      );
      return;
    }
  } catch (error) {
    if (error.code !== "SHEET_NOT_FOUND") throw error;
  }

  async function get() {
    return fetch(`/api/v1/files/${id}/download`, {
      headers: { authorization: `Bearer ${getAccessToken()}` },
      credentials: "include",
    });
  }
  let response = await get();
  if (response.status === 401) {
    await refreshSession();
    response = await get();
  }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error?.message || "Download failed");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || "download";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
