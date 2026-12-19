// Tiny API client around the local Space Explorer backend.

const meta = document.querySelector('meta[name="space-token"]');
export const TOKEN = meta ? meta.getAttribute("content") : "";

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request(path, { method = "GET", body, signal } = {}) {
  const opts = { method, headers: { "X-Space-Token": TOKEN }, signal };
  if (body instanceof FormData) {
    opts.body = body;
  } else if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  let resp;
  try {
    resp = await fetch(path, opts);
  } catch (err) {
    if (err && err.name === "AbortError") throw err;
    throw new ApiError("Нет связи с локальным сервером Space Explorer. Попробуйте перезапустить приложение.", 0);
  }
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  if (!resp.ok || !data || data.ok === false) {
    const message = (data && data.error) || `Ошибка запроса (код ${resp.status}).`;
    throw new ApiError(message, resp.status);
  }
  return data;
}

function rawUrl(storage, path, { download = false, inline = false } = {}) {
  const q = new URLSearchParams({
    storage: storage || "",
    path: path || "",
    token: TOKEN,
  });
  if (download) q.set("download", "1");
  if (inline) q.set("inline", "1");
  return `/api/raw?${q.toString()}`;
}

export const api = {
  listStorages: () => request("/api/storages"),
  addStorage: (payload) => request("/api/storages", { method: "POST", body: payload }),
  removeStorage: (storageId) =>
    request(`/api/storages/${encodeURIComponent(storageId)}`, { method: "DELETE" }),
  listDir: (storage, path, { hidden = false, signal } = {}) => {
    const q = new URLSearchParams({ storage });
    if (path) q.set("path", path);
    if (hidden) q.set("hidden", "1");
    return request(`/api/list?${q.toString()}`, { signal });
  },
  mkdir: (storage, path, name) =>
    request("/api/mkdir", { method: "POST", body: { storage, path, name } }),
  rename: (storage, path, newName) =>
    request("/api/rename", { method: "POST", body: { storage, path, new_name: newName } }),
  remove: (storage, path) =>
    request("/api/delete", { method: "POST", body: { storage, path } }),
  open: (storage, path) => request("/api/open", { method: "POST", body: { storage, path } }),
  reveal: (storage, path) => request("/api/reveal", { method: "POST", body: { storage, path } }),
  upload: (storage, path, files) => {
    const fd = new FormData();
    fd.append("storage", storage);
    fd.append("path", path || "");
    for (const file of files) fd.append("files", file, file.name);
    return request("/api/upload", { method: "POST", body: fd });
  },
  preview: (storage, path, signal) => {
    const q = new URLSearchParams({ storage, path });
    return request(`/api/preview?${q.toString()}`, { signal });
  },
  startSearch: (storage, pattern, { hidden = false, path = null } = {}) => {
    const body = { storage, pattern, hidden };
    if (path) body.path = path;
    return request("/api/search/start", { method: "POST", body });
  },
  searchStatus: (id, offset = 0) => {
    const q = new URLSearchParams({ id, offset: String(offset) });
    return request(`/api/search/status?${q.toString()}`);
  },
  cancelSearch: (id) => request("/api/search/cancel", { method: "POST", body: { id } }),
  rawUrl,
  ping: () => request("/api/ping", { method: "POST" }),
};
