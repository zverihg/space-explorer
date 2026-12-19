// Space Explorer — application state, UI and interactions.

import { api, TOKEN } from "./api.js";
import { icon } from "./icons.js";
import { CATEGORY_META, categoryMeta, ACCENT_SWATCHES } from "./palette.js";
import { formatBytes, plural, formatCount, formatDateTime, truncateMiddle } from "./format.js";
import { SpaceScene } from "./scene.js";

const MAX_STARS = 150;
const $ = (id) => document.getElementById(id);

function el(tag, className = "", text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = text;
  return node;
}

function strong(text) {
  return el("strong", "", text);
}

function iconOnlyButton(className, iconName, title, size = 16) {
  const b = el("button", className);
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.innerHTML = icon(iconName, size);
  return b;
}

function textButton(className, label, iconName = null, iconSize = 15) {
  const b = el("button", className);
  b.type = "button";
  b.innerHTML = (iconName ? icon(iconName, iconSize) : "") + `<span>${label}</span>`;
  return b;
}

function storageIconName(info) {
  if (!info) return "hard-drive";
  if (info.kind === "home") return "home";
  if (info.kind === "webdav") return "cloud";
  if (info.kind === "sftp") return "server";
  if ((info.badge || "").includes("Сетевой")) return "server";
  return "hard-drive";
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  storages: [],
  mode: "boot", // boot | galaxy | folder
  storage: null,
  listing: null,
  shownEntries: [],
  filteredCount: 0,
  overflowCount: 0,
  query: "",
  sort: "name",
  showHidden: false,
  selectedPath: null,
  navToken: 0,
  previewToken: 0,
  previewAbort: null,
  uploadsInProgress: 0,
  booted: false,
  busyHidden: false,
  search: {
    active: false, // true while the 3D scene shows results of a whole-storage search
    scope: false, // "Везде" toggle in the top bar
    pattern: "",
    taskId: null,
    status: "idle", // idle | starting | running | done | cancelled | error
    received: 0,
    results: [],
    scanned: 0,
    dirsScanned: 0,
    elapsed: 0,
    matchKind: "substring", // substring | mask
    truncated: false,
    cancelRequested: false,
    error: null,
    runId: 0,
    pollTimer: null,
    statusHideTimer: null,
    panelDismissed: false,
    pollErrors: 0,
  },
};

let scene = null;
let activeModal = null;
let modalSeq = 0;
let panelClearToken = 0;
let dockTimer = null;
let searchTimer = null;
let warpTimer = null;
let dragDepth = 0;
let refreshSpinTimer = null;

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

function toast(message, type = "info", { duration = 4200 } = {}) {
  const container = $("toasts");
  const node = el("div", `toast${type === "info" ? "" : ` is-${type}`}`);
  const ico = el("span", "toast-ico");
  ico.innerHTML = icon(type === "success" ? "check" : type === "error" ? "alert" : type === "loading" ? "sparkles" : "info", 14);
  const txt = el("span", "toast-text", message);
  node.append(ico, txt);
  let timer = null;
  const dismiss = () => {
    if (!node.isConnected) return;
    clearTimeout(timer);
    node.classList.add("is-leaving");
    setTimeout(() => node.remove(), 230);
  };
  node.addEventListener("click", dismiss);
  container.appendChild(node);
  while (container.children.length > 4) container.firstElementChild.remove();
  if (duration > 0) timer = setTimeout(dismiss, duration);
  return { dismiss, update(nextMessage, nextType = type) { txt.textContent = nextMessage; node.className = `toast${nextType === "info" ? "" : ` is-${nextType}`}`; ico.innerHTML = icon(nextType === "success" ? "check" : nextType === "error" ? "alert" : "info", 14); } };
}

// ---------------------------------------------------------------------------
// Scene helpers
// ---------------------------------------------------------------------------

function initScene() {
  scene = new SpaceScene({
    canvas: $("scene"),
    stage: $("stage"),
    labelsEl: $("labels"),
    cardsEl: $("system-cards"),
    callbacks: {
      onItemSelect: (entry) => {
        if (entry) selectEntry(entry);
        else closeDetails();
      },
      onItemHover: () => {},
      onItemOpen: (entry) => openEntry(entry),
      onSystemEnter: (id) => enterSystem(id),
      onSystemDelete: (id) => confirmRemoveStorage(id),
      onSystemHover: () => {},
    },
  });
  // Handy for diagnostics and automated UI checks (read-only usage).
  window.__SPACE_DEBUG__ = { scene, state };
}

function triggerWarp() {
  const elWarp = $("warp-flash");
  if (!elWarp) return;
  clearTimeout(warpTimer);
  elWarp.classList.remove("is-active");
  // Force reflow so the animation restarts even on rapid navigation.
  void elWarp.offsetWidth;
  elWarp.classList.add("is-active");
  warpTimer = setTimeout(() => elWarp.classList.remove("is-active"), 700);
}

// ---------------------------------------------------------------------------
// Global UI chrome
// ---------------------------------------------------------------------------

function initIcons() {
  $("btn-up").innerHTML = icon("arrow-up", 18);
  $("btn-refresh").innerHTML = icon("refresh", 18);
  $("btn-new-folder").innerHTML = icon("folder-plus", 18);
  $("btn-upload").innerHTML = icon("upload", 18);
  $("btn-help").innerHTML = icon("help", 18);
  $("btn-add-storage").querySelector(".btn-plus").innerHTML = icon("plus", 15);
  $("btn-zoom-in").innerHTML = icon("zoom-in", 18);
  $("btn-zoom-out").innerHTML = icon("zoom-out", 18);
  $("btn-reset-view").innerHTML = icon("locate", 18);
  $("search-ico").innerHTML = icon("search", 15);
  $("search-clear").innerHTML = icon("x", 12);
  $("sort-chevron").innerHTML = icon("chevron-down", 13);
  $("scope-ico").innerHTML = icon("globe", 15);
  $("drop-icon").innerHTML = icon("upload", 40);
  updateHiddenButton();
  updateScopeUi();
}

function updateHiddenButton() {
  const btn = $("btn-hidden");
  btn.innerHTML = icon(state.showHidden ? "eye" : "eye-off", 18);
  btn.classList.toggle("is-active", state.showHidden);
  btn.setAttribute("aria-pressed", String(state.showHidden));
  btn.title = state.showHidden ? "Скрыть скрытые файлы" : "Показать скрытые файлы";
  btn.setAttribute("aria-label", btn.title);
}

function updateModeUi() {
  document.body.classList.toggle("mode-folder", state.mode === "folder");
  document.body.classList.toggle("mode-galaxy", state.mode !== "folder");
  document.body.classList.toggle("search-active", Boolean(state.search.active));
}

function findStorage(id) {
  return state.storages.find((s) => s.id === id) || null;
}

function updateSearchUi() {
  const input = $("search-input");
  const has = Boolean(input.value);
  $("search-box").classList.toggle("has-value", has);
  const clear = $("search-clear");
  clear.hidden = !has;
}

function setRefreshSpinning(on) {
  const btn = $("btn-refresh");
  btn.classList.toggle("is-spinning", on);
  clearTimeout(refreshSpinTimer);
  if (on) refreshSpinTimer = setTimeout(() => btn.classList.remove("is-spinning"), 800);
}

// ---------------------------------------------------------------------------
// Recursive search ("Везде")
// ---------------------------------------------------------------------------

function isSearchTerminal(status) {
  return status !== "starting" && status !== "running";
}

function updateScopeUi() {
  const btn = $("btn-search-scope");
  const input = $("search-input");
  if (!btn || !input) return;
  const s = state.search;
  btn.classList.toggle("is-active", s.scope);
  btn.setAttribute("aria-pressed", String(s.scope));
  const name = state.storage?.name || "хранилище";
  btn.title = s.scope
    ? `Поиск по всему хранилищу «${name}» включён. Нажмите, чтобы искать только в текущей папке.`
    : `Сейчас поиск идёт по текущей папке. Нажмите, чтобы искать по всему хранилищу «${name}».`;
  btn.setAttribute("aria-label", btn.title);
  input.placeholder = s.scope ? "Везде: *.torrent, [NNMClub.to]…" : "Найти звезду…";
}

function clearSearchTimers() {
  clearTimeout(state.search.pollTimer);
  state.search.pollTimer = null;
  clearTimeout(state.search.statusHideTimer);
  state.search.statusHideTimer = null;
}

function hideSearchStatus() {
  const statusEl = $("search-status");
  if (statusEl) statusEl.hidden = true;
  state.search.panelDismissed = true;
  clearTimeout(state.search.statusHideTimer);
  state.search.statusHideTimer = null;
}

function resetSearchRun() {
  const s = state.search;
  clearSearchTimers();
  s.active = false;
  s.pattern = "";
  s.taskId = null;
  s.status = "idle";
  s.received = 0;
  s.results = [];
  s.scanned = 0;
  s.dirsScanned = 0;
  s.elapsed = 0;
  s.matchKind = "substring";
  s.truncated = false;
  s.cancelRequested = false;
  s.error = null;
  s.panelDismissed = false;
  s.pollErrors = 0;
  const statusEl = $("search-status");
  if (statusEl) {
    statusEl.hidden = true;
    statusEl.className = "search-status";
  }
}

function updateSearchStatusRunning() {
  const s = state.search;
  if (!s.active || isSearchTerminal(s.status) || s.panelDismissed) return;
  const statusEl = $("search-status");
  statusEl.hidden = false;
  statusEl.className = "search-status";
  $("ss-spinner").hidden = false;
  $("ss-ico").hidden = true;
  $("ss-title").textContent =
    s.status === "starting"
      ? `Запускаю поиск «${s.pattern}»…`
      : `Ищу «${s.pattern}» на «${state.storage?.name || "хранилище"}»…`;
  const parts = [`Проверено: ${formatCount(s.scanned, ["объект", "объекта", "объектов"])}`];
  if (s.dirsScanned) parts.push(formatCount(s.dirsScanned, ["папка", "папки", "папок"]));
  parts.push(`найдено: ${s.results.length}${s.truncated ? " (лимит)" : ""}`);
  $("ss-detail").textContent = parts.join(" · ");
  const action = $("ss-action");
  action.textContent = s.cancelRequested ? "Останавливаю…" : "Остановить";
  action.disabled = Boolean(s.cancelRequested);
}

function updateSearchStatusTerminal() {
  const s = state.search;
  if (!s.active) return;
  const statusEl = $("search-status");
  let title;
  let cls = "search-status is-done";
  let iconName = "check";
  if (s.status === "error") {
    cls = "search-status is-error";
    iconName = "alert";
    title = `Поиск не удался: ${s.error || "неизвестная ошибка"}`;
  } else if (s.status === "cancelled") {
    cls = "search-status is-cancel";
    iconName = "x";
    title = `Поиск остановлен · найдено: ${s.results.length}`;
  } else if (s.results.length) {
    title = `Поиск завершён · найдено: ${s.results.length}${s.truncated ? " (достигнут лимит 500)" : ""}`;
  } else {
    title = "Поиск завершён · ничего не найдено";
  }
  const elapsedText = (Math.round(s.elapsed * 10) / 10).toLocaleString("ru-RU");
  statusEl.hidden = false;
  statusEl.className = cls;
  $("ss-spinner").hidden = true;
  const doneIco = $("ss-ico");
  doneIco.hidden = false;
  doneIco.innerHTML = icon(iconName, 14);
  $("ss-title").textContent = title;
  $("ss-detail").textContent = `Проверено: ${formatCount(s.scanned, ["объект", "объекта", "объектов"])} · ${elapsedText} с`;
  const action = $("ss-action");
  action.disabled = false;
  action.textContent = "Скрыть";
  if (!s.panelDismissed) {
    clearTimeout(s.statusHideTimer);
    s.statusHideTimer = setTimeout(() => {
      if (state.search.active && isSearchTerminal(state.search.status) && state.search.runId === s.runId) hideSearchStatus();
    }, 3200);
  }
}

function abandonSearch() {
  const s = state.search;
  if (!s.active && !s.taskId) return;
  s.runId += 1;
  const id = s.taskId;
  const wasRunning = !isSearchTerminal(s.status);
  clearSearchTimers();
  if (id && wasRunning) api.cancelSearch(id).catch(() => {});
  resetSearchRun();
}

function exitSearch({ keepQuery = false } = {}) {
  if (!state.search.active && !state.search.taskId) return;
  abandonSearch();
  const input = $("search-input");
  if (keepQuery) {
    state.query = input.value;
  } else {
    state.query = "";
    input.value = "";
  }
  updateSearchUi();
  state.selectedPath = null;
  updateModeUi();
  if (state.mode === "folder" && state.listing) {
    applyFilter({ animate: false, selectPath: null, openPanel: false });
  }
  updateScopeUi();
}

function removeSearchResult(path) {
  const s = state.search;
  s.results = s.results.filter((e) => e.path !== path);
  if (state.selectedPath === path) closeDetails({ refit: true, silent: true });
  if (isSearchTerminal(s.status)) renderSearchResults({ animate: false });
  else {
    renderCrumbs();
    renderHud();
  }
}

function renderSearchResults({ animate = false } = {}) {
  const s = state.search;
  if (!s.active || !state.storage) return;
  const sorted = s.results.slice();
  sortEntries(sorted);
  state.filteredCount = sorted.length;
  const { shown, hiddenCount } = pickForScene(sorted, MAX_STARS);
  state.shownEntries = shown;
  state.overflowCount = hiddenCount;
  state.selectedPath = null;
  scene.setFolder(shown, { storageId: state.storage.id, animate: animate && shown.length > 0 });
  renderCrumbs();
  renderHud();
  updateEmptyState();
  updateTitle();
}

function applySearchTask(task, batch) {
  const s = state.search;
  s.status = task.status || s.status;
  s.scanned = task.scanned || 0;
  s.dirsScanned = task.dirsScanned || 0;
  s.elapsed = task.elapsed || 0;
  s.truncated = Boolean(task.truncated);
  s.cancelRequested = Boolean(task.cancelRequested) || s.cancelRequested;
  s.matchKind = task.matchKind || s.matchKind;
  s.error = task.error || null;
  if (batch && batch.length) {
    s.results.push(...batch);
    s.received += batch.length;
  }
}

function scheduleSearchPoll(runId, delay = 300) {
  const s = state.search;
  clearTimeout(s.pollTimer);
  s.pollTimer = setTimeout(() => pollSearch(runId), delay);
}

async function pollSearch(runId) {
  const s = state.search;
  if (runId !== s.runId || !s.active || !s.taskId) return;
  try {
    const res = await api.searchStatus(s.taskId, s.received);
    if (runId !== s.runId || !s.active) return;
    s.pollErrors = 0;
    applySearchTask(res.task, res.results || []);
    if (isSearchTerminal(s.status)) {
      finalizeSearch(runId);
      return;
    }
    updateSearchStatusRunning();
    renderCrumbs();
    renderHud();
    scheduleSearchPoll(runId, 300);
  } catch (err) {
    if (runId !== s.runId) return;
    s.pollErrors += 1;
    if (s.pollErrors > 4) {
      s.status = "error";
      s.error = err?.message || "Потеряна связь с сервером поиска.";
      finalizeSearch(runId);
      return;
    }
    scheduleSearchPoll(runId, 700);
  }
}

function finalizeSearch(runId) {
  const s = state.search;
  if (runId !== s.runId || !s.active) return;
  clearTimeout(s.pollTimer);
  s.pollTimer = null;
  if (s.status === "error" && s.error) toast(s.error, "error");
  renderSearchResults({ animate: s.status !== "error" && s.results.length > 0 });
  updateSearchStatusTerminal();
}

async function startGlobalSearch(pattern) {
  if (state.mode !== "folder" || !state.storage) return;
  const pat = (pattern || "").trim();
  if (!pat) return;
  const s = state.search;
  const storage = state.storage;
  const prevId = s.taskId;
  if (prevId && !isSearchTerminal(s.status)) api.cancelSearch(prevId).catch(() => {});
  clearSearchTimers();
  s.runId += 1;
  const runId = s.runId;
  Object.assign(s, {
    active: true,
    pattern: pat,
    taskId: null,
    status: "starting",
    received: 0,
    results: [],
    scanned: 0,
    dirsScanned: 0,
    elapsed: 0,
    matchKind: "substring",
    truncated: false,
    cancelRequested: false,
    error: null,
    panelDismissed: false,
    pollErrors: 0,
  });
  state.selectedPath = null;
  closeDetails({ refit: false, silent: true });
  state.query = pat;
  $("search-input").value = pat;
  updateSearchUi();
  state.shownEntries = [];
  state.overflowCount = 0;
  state.filteredCount = 0;
  updateModeUi();
  updateScopeUi();
  scene.setFolder([], { storageId: storage.id, animate: false });
  updateSearchStatusRunning();
  renderCrumbs();
  renderHud();
  updateEmptyState();
  updateTitle();
  try {
    const res = await api.startSearch(storage.id, pat, { hidden: state.showHidden });
    if (runId !== s.runId || !s.active) {
      if (res.task?.id) api.cancelSearch(res.task.id).catch(() => {});
      return;
    }
    s.taskId = res.task.id;
    applySearchTask(res.task, res.results || []);
    if (s.cancelRequested) api.cancelSearch(s.taskId).catch(() => {});
    if (isSearchTerminal(s.status)) {
      finalizeSearch(runId);
      return;
    }
    updateSearchStatusRunning();
    scheduleSearchPoll(runId, 220);
  } catch (err) {
    if (runId !== s.runId || !s.active) return;
    s.status = "error";
    s.error = err?.message || "Не удалось запустить поиск.";
    finalizeSearch(runId);
  }
}

function handleSearchAction() {
  const s = state.search;
  if (!s.active) return;
  if (!isSearchTerminal(s.status)) {
    s.cancelRequested = true;
    if (s.taskId) api.cancelSearch(s.taskId).catch(() => {});
    updateSearchStatusRunning();
    renderHud();
    renderCrumbs();
  } else {
    hideSearchStatus();
  }
}

function handleSearchSubmit() {
  if (state.mode !== "folder") return;
  const input = $("search-input");
  const val = input.value.trim();
  if (!val) {
    if (state.search.active) exitSearch({ keepQuery: false });
    else input.focus();
    return;
  }
  clearTimeout(searchTimer);
  if (state.search.scope) {
    startGlobalSearch(val);
  } else {
    state.query = input.value;
    const panelOpen = document.body.classList.contains("panel-open");
    applyFilter({ animate: false, selectPath: state.selectedPath, openPanel: panelOpen && Boolean(state.selectedPath) });
  }
}

function handleSearchClear() {
  if (state.search.active) {
    exitSearch({ keepQuery: false });
    $("search-input").focus();
    return;
  }
  resetSearchAndFilter();
}

function toggleSearchScope() {
  if (state.mode !== "folder") return;
  const s = state.search;
  s.scope = !s.scope;
  updateScopeUi();
  const input = $("search-input");
  const val = input.value.trim();
  if (s.scope) {
    if (val) startGlobalSearch(val);
    else input.focus();
  } else {
    if (s.active) exitSearch({ keepQuery: true });
    else if (val) applySearchFromInput();
    input.focus();
  }
}

// ---------------------------------------------------------------------------
// Breadcrumbs / HUD / empty state
// ---------------------------------------------------------------------------

function renderCrumbs() {
  const crumbsEl = $("crumbs");
  const upBtn = $("btn-up");
  crumbsEl.replaceChildren();

  if (state.search.active && state.mode === "folder") {
    const s = state.search;
    const current = el("span", "crumb is-current crumb-search");
    current.title = `Поиск по «${state.storage?.name || "хранилищу"}»`;
    const ic = el("span", "crumb-ico");
    ic.innerHTML = icon("search", 14);
    const label = el("span", "crumb-label", `Поиск: «${s.pattern}»`);
    const counter = el("span", "crumb-count", `${s.results.length}${isSearchTerminal(s.status) ? "" : "…"}`);
    current.append(ic, label, counter);
    crumbsEl.append(current);
    upBtn.disabled = false;
    upBtn.title = "Вернуться к папке (Backspace)";
    return;
  }

  if (state.mode !== "folder" || !state.listing) {
    const current = el("span", "crumb is-current");
    const ic = el("span", "crumb-ico");
    ic.innerHTML = icon("galaxy", 15);
    const count = state.storages.length;
    current.append(ic, el("span", "crumb-label", "Галактика хранилищ"), el("span", "crumb-count", `${count} ${plural(count, ["система", "системы", "систем"])}`));
    crumbsEl.append(current);
    upBtn.disabled = true;
    upBtn.title = "Наверх";
    return;
  }

  const storage = state.storage;
  const list = state.listing.crumbs || [];
  list.forEach((crumb, index) => {
    if (index > 0) {
      const sep = el("span", "crumb-sep");
      sep.innerHTML = icon("chevron-right", 12);
      crumbsEl.append(sep);
    }
    const current = index === list.length - 1;
    const node = el(current ? "span" : "button", `crumb${current ? " is-current" : ""}`);
    if (!current) {
      node.type = "button";
      node.title = crumb.path;
      node.addEventListener("click", () => {
        if (state.mode !== "folder" || !state.storage) return;
        if (crumb.path === state.listing.path) return;
        navigateTo(state.storage.id, crumb.path, { warp: true, animate: true });
      });
    }
    if (index === 0) {
      const ic = el("span", "crumb-ico");
      ic.innerHTML = icon(storageIconName(storage), 15);
      node.style.setProperty("--crumb-accent", storage?.accent || "var(--blue)");
      node.append(ic);
    }
    node.append(el("span", "crumb-label", crumb.name));
    if (current) node.title = crumb.path;
    crumbsEl.append(node);
  });
  requestAnimationFrame(() => {
    crumbsEl.scrollLeft = crumbsEl.scrollWidth;
  });
  upBtn.disabled = false;
  upBtn.title = list.length <= 1 ? "В галактику (Backspace)" : "Наверх (Backspace)";
}

function renderHud() {
  const dot = $("hud-dot");
  const textEl = $("hud-text");
  const chip = $("hud-chip");
  const hint = $("controls-hint");
  chip.hidden = true;
  chip.style.background = "";
  chip.style.borderColor = "";
  chip.style.color = "";

  if (state.mode !== "folder" || !state.listing) {
    dot.style.background = "#ffd166";
    dot.style.boxShadow = "0 0 10px #ffd166";
    const n = state.storages.length;
    textEl.textContent = n
      ? `${n} ${plural(n, ["звёздная система", "звёздные системы", "звёздных систем"])} · выберите, чтобы войти`
      : "Нет доступных хранилищ";
    hint.textContent = "ЛКМ — вращать · колесо — масштаб · ПКМ — сдвиг";
    return;
  }

  const storage = state.storage;
  const accent = storage?.accent || "#ffd166";
  dot.style.background = accent;
  dot.style.boxShadow = `0 0 10px ${accent}`;

  const stats = state.listing.stats;
  const q = state.query.trim();

  if (state.search.active) {
    const s = state.search;
    const found = s.results.length;
    let base;
    if (s.status === "starting") base = `Запускаю поиск «${s.pattern}»…`;
    else if (s.status === "running") base = `Ищу «${s.pattern}» · найдено: ${found}`;
    else if (s.status === "error") base = `Поиск не удался · ${s.error || "ошибка"}`;
    else if (s.status === "cancelled") base = `Поиск остановлен · найдено: ${found}`;
    else base = found ? `Найдено: ${found} по запросу «${s.pattern}»` : `Ничего не найдено по запросу «${s.pattern}»`;
    textEl.textContent = base;
    if (state.overflowCount > 0) {
      chip.hidden = false;
      chip.textContent = `Показаны ${state.shownEntries.length} из ${found}`;
      chip.title = "На сцене показаны не все найденные объекты. Уточните запрос, чтобы увидеть остальные.";
    } else if (isSearchTerminal(s.status) && s.status !== "error" && s.scanned > 0) {
      chip.hidden = false;
      chip.textContent = `${s.matchKind === "mask" ? "Маска" : "Подстрока"} · ${formatCount(s.scanned, ["объект", "объекта", "объектов"])}`;
      chip.title = "Проверено объектов во время поиска";
      chip.style.background = "rgba(125,180,255,.12)";
      chip.style.borderColor = "rgba(125,180,255,.26)";
      chip.style.color = "#bfdcff";
    }
    hint.textContent = "Клик — выбрать · двойной клик — открыть · Backspace — вернуться к папке";
    return;
  }

  let base;
  if (stats.total === 0) base = "В папке нет видимых объектов";
  else if (q) base = `Найдено: ${state.filteredCount} из ${stats.total}`;
  else {
    const parts = [];
    if (stats.folders) parts.push(formatCount(stats.folders, ["папка", "папки", "папок"]));
    if (stats.files) parts.push(formatCount(stats.files, ["файл", "файла", "файлов"]));
    if (stats.size) parts.push(formatBytes(stats.size));
    base = parts.join(" · ");
  }
  textEl.textContent = base;

  if (state.overflowCount > 0) {
    chip.hidden = false;
    chip.textContent = `Показаны ${state.shownEntries.length} из ${state.filteredCount}`;
    chip.title = "В папке слишком много объектов для одной сцены. Уточните поиск, чтобы увидеть остальные.";
  } else if (state.showHidden && stats.total > 0) {
    chip.hidden = false;
    chip.textContent = "Скрытые включены";
    chip.title = "Показаны скрытые и системные файлы";
    chip.style.background = "rgba(125,180,255,.12)";
    chip.style.borderColor = "rgba(125,180,255,.26)";
    chip.style.color = "#bfdcff";
  }
  hint.textContent = "Клик — выбрать · двойной клик — открыть · перетащите файлы, чтобы загрузить";
}

function updateEmptyState() {
  const box = $("empty-state");
  if (state.mode !== "folder" || !state.listing) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  if (state.shownEntries.length > 0) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }

  if (state.search.active) {
    const s = state.search;
    if (!isSearchTerminal(s.status)) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    let title;
    let text;
    const actions = [];
    if (s.status === "error") {
      title = "Поиск не удался";
      text = s.error || "Не удалось выполнить поиск. Попробуйте ещё раз.";
      actions.push({ label: "Повторить", iconName: "refresh", cls: "btn-accent", onClick: () => startGlobalSearch(s.pattern) });
      actions.push({ label: "К папке", iconName: "arrow-up", cls: "btn-ghost", onClick: () => exitSearch({ keepQuery: false }) });
    } else if (s.status === "cancelled") {
      title = "Поиск остановлен";
      text = `Запрос «${s.pattern}» прерван до того, как нашлись совпадения. Можно запустить поиск снова или вернуться к папке.`;
      actions.push({ label: "Искать снова", iconName: "refresh", cls: "btn-accent", onClick: () => startGlobalSearch(s.pattern) });
      actions.push({ label: "К папке", iconName: "arrow-up", cls: "btn-ghost", onClick: () => exitSearch({ keepQuery: false }) });
    } else {
      title = "Ничего не найдено";
      const hiddenHint = state.showHidden ? "" : " Скрытые файлы сейчас не учитываются — попробуйте включить их.";
      text = `По запросу «${s.pattern}» на «${state.storage?.name || "хранилище"}» ничего не нашлось.${hiddenHint} Для масок используйте * и ?, например *.torrent; квадратные скобки считаются обычными символами.`;
      if (!state.showHidden) actions.push({ label: "Искать среди скрытых", iconName: "eye", cls: "btn-accent", onClick: toggleHidden });
      actions.push({ label: "К папке", iconName: "arrow-up", cls: state.showHidden ? "btn-accent" : "btn-ghost", onClick: () => exitSearch({ keepQuery: false }) });
    }
    box.replaceChildren();
    const ic = el("div", "empty-icon");
    ic.innerHTML = icon(s.status === "error" ? "alert" : "search", 24);
    const titleEl = el("h3", "empty-title", title);
    const textEl = el("p", "empty-text", text);
    const act = el("div", "empty-actions");
    for (const a of actions) {
      const b = textButton(`btn ${a.cls}`, a.label, a.iconName);
      b.addEventListener("click", a.onClick);
      act.append(b);
    }
    box.append(ic, titleEl, textEl, act);
    box.hidden = false;
    return;
  }

  const q = state.query.trim();
  let iconName = "sparkles";
  let title = "Здесь пока пусто";
  let text = "";
  const actions = [];
  if (q) {
    iconName = "search";
    title = "Среди звёзд ничего не найдено";
    text = `По запросу «${q}» в этой папке ничего нет. Попробуйте изменить запрос или сбросить поиск.`;
    actions.push({ label: "Сбросить поиск", iconName: "x", cls: "btn-accent", onClick: resetSearchAndFilter });
  } else {
    title = "Здесь пока пусто";
    text = "Зажгите первую звезду: создайте папку или перетащите файлы прямо в это окно.";
    actions.push({ label: "Создать папку", iconName: "folder-plus", cls: "btn-accent", onClick: openNewFolderModal });
    actions.push({ label: "Загрузить файлы", iconName: "upload", cls: "btn-ghost", onClick: pickUploadFiles });
    if (!state.showHidden) {
      actions.push({ label: "Скрытые файлы", iconName: "eye-off", cls: "btn-ghost", onClick: toggleHidden });
    }
  }
  box.replaceChildren();
  const ic = el("div", "empty-icon");
  ic.innerHTML = icon(iconName, 24);
  const titleEl = el("h3", "empty-title", title);
  const textEl = el("p", "empty-text", text);
  const act = el("div", "empty-actions");
  for (const a of actions) {
    const b = textButton(`btn ${a.cls}`, a.label, a.iconName);
    b.addEventListener("click", a.onClick);
    act.append(b);
  }
  box.append(ic, titleEl, textEl, act);
  box.hidden = false;
}

function setLoadErrorHero(message) {
  // Boot-time failures are shown on the boot screen.
  const boot = $("boot");
  boot.classList.add("is-error");
  $("boot-text").textContent = message;
  const wrap = boot.querySelector(".boot-status");
  if (wrap && !wrap.querySelector("button")) {
    const retry = textButton("btn btn-accent", "Повторить");
    retry.style.marginLeft = "10px";
    retry.addEventListener("click", () => location.reload());
    wrap.append(retry);
  }
}

// ---------------------------------------------------------------------------
// Data loading, filtering, rendering
// ---------------------------------------------------------------------------

async function loadStorages({ setScene = true, animate = true } = {}) {
  const data = await api.listStorages();
  state.storages = data.storages || [];
  if (state.storage) {
    const updated = state.storages.find((s) => s.id === state.storage.id);
    if (updated) state.storage = updated;
  }
  if (setScene && state.mode === "galaxy") {
    scene.setGalaxy(state.storages, { animate });
  }
  return state.storages;
}

function sortEntries(list) {
  const byName = (a, b) => a.name.localeCompare(b.name, "ru", { numeric: true, sensitivity: "base" });
  list.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    switch (state.sort) {
      case "size":
        return (b.size || 0) - (a.size || 0) || byName(a, b);
      case "modified":
        return (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0) || byName(a, b);
      case "type":
        return a.category.localeCompare(b.category) || byName(a, b);
      default:
        return byName(a, b);
    }
  });
}

function pickForScene(sorted, max = MAX_STARS) {
  if (sorted.length <= max) return { shown: sorted, hiddenCount: 0 };
  // Keep the golden folder cluster readable in huge directories: at most 48
  // folders, the rest of the stage goes to the largest files. Search still
  // covers every entry in the folder.
  const folders = sorted.filter((e) => e.is_dir).slice(0, Math.min(48, max));
  const folderSet = new Set(folders.map((e) => e.path));
  const files = sorted.filter((e) => !e.is_dir);
  const remaining = max - folders.length;
  const largest = new Set(
    files
      .slice()
      .sort((a, b) => (b.size || 0) - (a.size || 0))
      .slice(0, remaining)
      .map((e) => e.path)
  );
  const shown = sorted.filter((e) => (e.is_dir ? folderSet.has(e.path) : largest.has(e.path)));
  return { shown, hiddenCount: sorted.length - shown.length };
}

function applyFilter({ animate = false, selectPath = undefined, openPanel = true } = {}) {
  if (!state.listing || !state.storage || state.search.active) return;
  let list = state.listing.entries.slice();
  const q = state.query.trim().toLowerCase();
  if (q) list = list.filter((e) => e.name.toLowerCase().includes(q));
  sortEntries(list);
  state.filteredCount = list.length;

  const { shown, hiddenCount } = pickForScene(list, MAX_STARS);
  state.shownEntries = shown;
  state.overflowCount = hiddenCount;

  let targetPath = selectPath === undefined ? state.selectedPath : selectPath;
  if (targetPath && !shown.some((e) => e.path === targetPath)) targetPath = null;

  if (!targetPath) closeDetails({ refit: false, silent: true });
  // The scene is rebuilt below, so the selection has to be re-applied from scratch.
  state.selectedPath = null;

  scene.setFolder(shown, { storageId: state.storage.id, animate });

  renderHud();
  updateEmptyState();

  if (targetPath) {
    const entry = shown.find((e) => e.path === targetPath);
    if (entry) selectEntry(entry, { openPanel });
    else closeDetails({ refit: true, silent: true });
  } else {
    state.selectedPath = null;
  }
}

function updateTitle() {
  if (state.mode === "folder" && state.search.active) {
    document.title = `Поиск: ${state.search.pattern} — Space Explorer`;
  } else if (state.mode === "folder" && state.listing) {
    const crumbs = state.listing.crumbs || [];
    const last = crumbs[crumbs.length - 1]?.name || state.storage?.short || "Папка";
    document.title = `${last} — Space Explorer`;
  } else {
    document.title = "Space Explorer — 3D-проводник";
  }
}

async function navigateTo(storageId, path, { warp = true, selectPath = null, animate = true } = {}) {
  const token = ++state.navToken;
  const fromSearch = state.search.active;
  if (fromSearch) {
    abandonSearch();
    state.query = "";
    $("search-input").value = "";
    updateSearchUi();
    updateModeUi();
    updateScopeUi();
  }
  // Leaving a folder: close the details panel right away so the stage never
  // docks while a double-click navigation is still in flight.
  if (state.mode === "folder") closeDetails({ refit: false, silent: true });
  if (warp) triggerWarp();
  let data;
  try {
    data = await api.listDir(storageId, path, { hidden: state.showHidden });
  } catch (err) {
    if (token === state.navToken) {
      // The navigation failed after leaving search results: restore the
      // folder view so the scene and the interface do not get out of sync.
      if (fromSearch && state.mode === "folder" && state.listing) {
        renderCrumbs();
        applyFilter({ animate: false, selectPath: null, openPanel: false });
      }
      toast(err.message || "Не удалось открыть папку.", "error");
    }
    return false;
  }
  if (token !== state.navToken) return false;

  const info = findStorage(storageId);
  if (!info) {
    toast("Хранилище больше недоступно.", "error");
    return false;
  }

  state.mode = "folder";
  state.storage = info;
  state.listing = data;
  state.query = "";
  $("search-input").value = "";
  updateSearchUi();
  state.selectedPath = null;
  closeDetails({ refit: false, silent: true });
  updateModeUi();
  updateScopeUi();
  renderCrumbs();
  updateTitle();

  applyFilter({ animate, selectPath, openPanel: Boolean(selectPath) });
  return true;
}

async function enterSystem(storageId) {
  if (!findStorage(storageId)) {
    toast("Система не найдена. Обновите галактику.", "error");
    return;
  }
  await navigateTo(storageId, null, { warp: true, animate: true });
}

async function goUp() {
  if (state.search.active) {
    exitSearch({ keepQuery: false });
    return;
  }
  if (state.mode !== "folder" || !state.listing || !state.storage) return;
  const parent = state.listing.parent;
  if (parent !== null && parent !== undefined) {
    await navigateTo(state.storage.id, parent, { warp: true, animate: true });
  } else {
    await showGalaxy({ warp: true, animate: true, refetch: true });
  }
}

async function showGalaxy({ warp = false, animate = true, refetch = false } = {}) {
  if (state.search.active) abandonSearch();
  state.mode = "galaxy";
  state.navToken += 1;
  state.storage = null;
  state.listing = null;
  state.shownEntries = [];
  state.selectedPath = null;
  state.overflowCount = 0;
  state.filteredCount = 0;
  state.query = "";
  $("search-input").value = "";
  updateSearchUi();
  closeDetails({ refit: false, silent: true });
  updateModeUi();
  if (warp) triggerWarp();
  if (refetch) {
    try {
      const data = await api.listStorages();
      if (state.mode !== "galaxy") return;
      state.storages = data.storages || [];
    } catch (err) {
      if (state.mode !== "galaxy") return;
      toast(err.message || "Не удалось обновить список хранилищ.", "error");
    }
  }
  if (state.mode !== "galaxy") return;
  updateScopeUi();
  scene.setGalaxy(state.storages, { animate });
  renderCrumbs();
  renderHud();
  updateEmptyState();
  updateTitle();
}

async function refreshCurrent({ selectPath = undefined, animate = false } = {}) {
  if (state.search.active) return false;
  if (state.mode === "galaxy") {
    try {
      await loadStorages({ setScene: true, animate: false });
      renderCrumbs();
      renderHud();
      return true;
    } catch (err) {
      toast(err.message || "Не удалось обновить галактику.", "error");
      return false;
    }
  }
  if (!state.storage || !state.listing) return false;
  const token = ++state.navToken;
  const prevSelected = state.selectedPath;
  const panelWasOpen = document.body.classList.contains("panel-open");
  let data;
  try {
    data = await api.listDir(state.storage.id, state.listing.path, { hidden: state.showHidden });
  } catch (err) {
    if (token === state.navToken) toast(err.message || "Не удалось обновить папку.", "error");
    return false;
  }
  if (token !== state.navToken) return false;
  state.listing = data;
  renderCrumbs();
  const explicit = selectPath !== undefined;
  const target = explicit ? selectPath : prevSelected;
  const reopen = Boolean(target && (explicit || (prevSelected && panelWasOpen)));
  applyFilter({ animate, selectPath: target, openPanel: reopen });
  return true;
}

function resetSearch({ apply = true } = {}) {
  clearTimeout(searchTimer);
  state.query = "";
  $("search-input").value = "";
  updateSearchUi();
  if (apply && state.mode === "folder" && !state.search.active) {
    const panelOpen = document.body.classList.contains("panel-open");
    applyFilter({ animate: false, selectPath: state.selectedPath, openPanel: panelOpen && Boolean(state.selectedPath) });
  }
}

function resetSearchAndFilter() {
  resetSearch({ apply: true });
  $("search-input").focus();
}

function applySearchFromInput() {
  if (state.mode !== "folder" || state.search.active) return;
  state.query = $("search-input").value;
  const panelOpen = document.body.classList.contains("panel-open");
  applyFilter({ animate: false, selectPath: state.selectedPath, openPanel: panelOpen && Boolean(state.selectedPath) });
}

async function toggleHidden() {
  if (state.mode !== "folder" || !state.storage) return;
  if (state.search.active) {
    state.showHidden = !state.showHidden;
    updateHiddenButton();
    const pat = state.search.pattern || $("search-input").value.trim();
    if (pat) await startGlobalSearch(pat);
    else exitSearch({ keepQuery: false });
    return;
  }
  if (!state.listing || state.busyHidden) return;
  state.busyHidden = true;
  const next = !state.showHidden;
  const prevSelected = state.selectedPath;
  const panelOpen = document.body.classList.contains("panel-open");
  try {
    const data = await api.listDir(state.storage.id, state.listing.path, { hidden: next });
    state.showHidden = next;
    state.listing = data;
    updateHiddenButton();
    applyFilter({ animate: false, selectPath: prevSelected, openPanel: panelOpen && Boolean(prevSelected) });
  } catch (err) {
    toast(err.message || "Не удалось изменить видимость скрытых файлов.", "error");
  } finally {
    state.busyHidden = false;
  }
}

// ---------------------------------------------------------------------------
// Selection & details panel
// ---------------------------------------------------------------------------

function selectEntry(entry, { openPanel = true } = {}) {
  if (!entry) {
    closeDetails();
    return;
  }
  if (openPanel && entry.path === state.selectedPath && document.body.classList.contains("panel-open")) {
    return;
  }
  state.selectedPath = entry.path;
  scene.setSelectedKey(entry.path);
  if (!openPanel) return;
  openDetails(entry);
}

// The panel appears immediately, but the 3D stage only narrows after a short
// pause. This keeps the star under the cursor during a double-click, so
// double-click navigation never misses.
function armDockTimer() {
  clearTimeout(dockTimer);
  dockTimer = setTimeout(() => {
    dockTimer = null;
    if (!document.body.classList.contains("panel-open")) return;
    document.body.classList.add("panel-docked");
    if (!window.matchMedia("(max-width: 1040px)").matches) {
      requestAnimationFrame(() => {
        if (document.body.classList.contains("panel-docked")) scene.refit({ animate: true });
      });
    }
  }, 560);
}

function openDetails(entry) {
  const wasOpen = document.body.classList.contains("panel-open");
  const panel = $("details-panel");
  renderDetails(entry);
  document.body.classList.add("panel-open");
  panel.setAttribute("aria-hidden", "false");
  if (!wasOpen) armDockTimer();
}

function closeDetails({ refit = true, silent = false } = {}) {
  panelClearToken += 1;
  clearTimeout(dockTimer);
  dockTimer = null;
  if (state.previewAbort) {
    try {
      state.previewAbort.abort();
    } catch {
      /* ignore */
    }
    state.previewAbort = null;
  }
  state.previewToken += 1;
  state.selectedPath = null;
  if (scene) scene.setSelectedKey(null);
  const panel = $("details-panel");
  const wasOpen = document.body.classList.contains("panel-open");
  const wasDocked = document.body.classList.contains("panel-docked");
  if (!wasOpen && !wasDocked) return;
  document.body.classList.remove("panel-open", "panel-docked");
  panel.setAttribute("aria-hidden", "true");
  if (wasDocked && refit) scene.refit({ animate: true });
  const token = panelClearToken;
  setTimeout(() => {
    if (token === panelClearToken && !document.body.classList.contains("panel-open")) panel.replaceChildren();
  }, 360);
  if (!silent) {
    // Keep focus in a sensible place after closing with the keyboard.
  }
}

function addMetaRow(dl, label, value, mono = false) {
  dl.append(el("dt", "", label));
  dl.append(el("dd", mono ? "mono" : "", value));
}

function renderDetails(entry) {
  panelClearToken += 1;
  const panel = $("details-panel");
  const storage = state.storage;
  const meta = categoryMeta(entry.category);

  const card = el("div", "details-card");
  card.style.setProperty("--cat", meta.color);
  const scroll = el("div", "details-scroll");

  // Header
  const head = el("div", "d-head");
  const iconBox = el("div", "d-icon");
  iconBox.innerHTML = icon(meta.icon, 22);
  const titleWrap = el("div", "d-title-wrap");
  const nameEl = el("h2", "d-name", entry.name);
  nameEl.title = entry.name;
  const typeRow = el("div", "d-type-row");
  typeRow.append(el("span", "d-badge", meta.label + (entry.ext ? ` · ${entry.ext.toUpperCase()}` : "")));
  if (storage) typeRow.append(el("span", "d-badge is-muted", storage.short || storage.name));
  if (entry.hidden) typeRow.append(el("span", "d-badge is-muted", "Скрытый"));
  titleWrap.append(nameEl, typeRow);
  const closeBtn = iconOnlyButton("d-close", "x", "Закрыть сведения", 16);
  closeBtn.addEventListener("click", () => closeDetails());
  head.append(iconBox, titleWrap, closeBtn);

  // Preview
  const preview = el("div", `d-preview${entry.is_dir ? " is-folder" : ""}`);
  preview.id = "d-preview";
  const note = el("div", "d-preview-note");
  note.id = "d-preview-note";
  note.hidden = true;

  // Meta
  const dl = el("dl", "d-meta");
  if (entry.is_dir) {
    let childText = "—";
    if (entry.children !== null && entry.children !== undefined) {
      childText = `${entry.children}${entry.children_more ? "+" : ""} ${plural(entry.children, ["объект", "объекта", "объектов"])}`;
    }
    addMetaRow(dl, "Содержимое", childText);
  } else {
    addMetaRow(dl, "Размер", formatBytes(entry.size, { precise: true }));
  }
  addMetaRow(dl, "Изменён", formatDateTime(entry.modified));
  if (entry.created) addMetaRow(dl, "Создан", formatDateTime(entry.created));
  if (storage) addMetaRow(dl, "Хранилище", storage.name);
  addMetaRow(dl, "Тип", entry.is_dir ? "Папка" : meta.label + (entry.mime ? ` · ${entry.mime}` : ""));

  // Full path
  const pathBox = el("div", "d-path");
  pathBox.append(el("div", "d-path-label", "Полный путь"), el("div", "d-path-value", entry.path));

  scroll.append(head, preview, note, dl, pathBox);

  // Actions
  const actions = el("div", "d-actions");
  const primary = el("button", "btn btn-primary-action btn-wide");
  primary.type = "button";
  primary.id = "d-primary";
  primary.innerHTML = `${icon(entry.is_dir ? "arrow-right" : "external", 17)}<span>${entry.is_dir ? "Войти в папку" : "Открыть"}</span>`;
  primary.addEventListener("click", () => openEntry(entry));
  actions.append(primary);

  const row = el("div", "d-actions-row");
  const addAction = (label, iconName, cls, handler, tag = "button", attrs = {}) => {
    let b;
    if (tag === "a") {
      b = el("a", `btn ${cls}`);
      b.href = attrs.href;
      if (attrs.download !== undefined) b.download = attrs.download;
    } else {
      b = el("button", `btn ${cls}`);
      b.type = "button";
      b.addEventListener("click", handler);
    }
    b.innerHTML = icon(iconName, 15) + `<span>${label}</span>`;
    row.append(b);
    return b;
  };

  if (!entry.is_dir) {
    addAction("Скачать", "download", "btn-ghost", null, "a", {
      href: api.rawUrl(storage.id, entry.path, { download: true }),
      download: entry.name,
    });
  }
  if (state.search.active && entry.parent !== null && entry.parent !== undefined) {
    addAction("Перейти к папке", "arrow-up", "btn-ghost", () => goToParentEntry(entry));
  }
  if (storage && !storage.remote) {
    addAction("В проводнике", "folder", "btn-ghost", () => revealEntry(entry));
  }
  addAction("Копировать путь", "copy", "btn-ghost", () => copyPath(entry.path));
  addAction("Переименовать", "pencil", "btn-ghost", () => openRenameModal(entry));
  addAction("Удалить", "trash", "btn-danger", () => openDeleteModal(entry));
  actions.append(row);

  card.append(scroll, actions);
  panel.replaceChildren(card);

  loadPreview(entry, preview, note);
}

function previewLoading(text = "Заглядываем в звезду…") {
  const box = el("div", "d-preview-loading");
  box.append(el("span", "spinner"), el("span", "", text));
  return box;
}

function previewFallback(iconName, title, text) {
  const box = el("div", "d-preview-fallback");
  const ic = el("span");
  ic.innerHTML = icon(iconName, 28);
  box.append(ic, el("b", "", title), el("span", "", text));
  return box;
}

function folderPreview(entry) {
  const wrap = el("div", "folder-visual");
  wrap.append(el("div", "fv-ring"), el("div", "fv-ring r2"));
  const caption =
    entry.children !== null && entry.children !== undefined
      ? `${entry.children}${entry.children_more ? "+" : ""} ${plural(entry.children, ["объект", "объекта", "объектов"])} внутри`
      : "Папка-звезда";
  wrap.append(el("div", "fv-star"), el("span", "fv-mini m1"), el("span", "fv-mini m2"), el("span", "fv-mini m3"), el("div", "fv-caption", caption));
  return wrap;
}

function setPreviewNote(noteEl, text, code = null) {
  if (!text) {
    noteEl.hidden = true;
    noteEl.replaceChildren();
    return;
  }
  noteEl.replaceChildren(el("span", "", text));
  if (code) noteEl.append(el("code", "", code));
  noteEl.hidden = false;
}

async function loadPreview(entry, previewEl, noteEl) {
  if (state.previewAbort) {
    try {
      state.previewAbort.abort();
    } catch {
      /* ignore */
    }
    state.previewAbort = null;
  }
  const token = ++state.previewToken;
  setPreviewNote(noteEl, null);

  if (entry.is_dir) {
    previewEl.replaceChildren(folderPreview(entry));
    return;
  }

  const meta = categoryMeta(entry.category);
  previewEl.replaceChildren(previewLoading());
  const controller = new AbortController();
  state.previewAbort = controller;

  try {
    const data = await api.preview(state.storage.id, entry.path, controller.signal);
    if (token !== state.previewToken) return;
    previewEl.replaceChildren();

    if (data.kind === "text") {
      if (!data.text) {
        previewEl.append(previewFallback("file", "Файл пуст", "В этом файле нет текстового содержимого."));
        return;
      }
      const pre = el("pre");
      pre.append(el("code", "", data.text));
      previewEl.append(pre);
      if (data.truncated) setPreviewNote(noteEl, "Показаны первые 48 КБ файла", data.ext ? data.ext.toUpperCase() : null);
    } else if (data.kind === "image") {
      const img = new Image();
      img.alt = entry.name;
      img.draggable = false;
      img.className = "is-clickable";
      img.title = "Нажмите, чтобы увеличить";
      img.addEventListener("click", () => openLightbox(data.url, entry.name));
      img.addEventListener("error", () => {
        if (token !== state.previewToken) return;
        previewEl.replaceChildren(previewFallback(meta.icon, "Не удалось показать изображение", "Файл повреждён или формат не поддерживается."));
      });
      img.src = data.url;
      previewEl.append(img);
    } else if (data.kind === "video") {
      const video = document.createElement("video");
      video.controls = true;
      video.preload = "metadata";
      video.playsInline = true;
      video.src = data.url;
      video.addEventListener("error", () => {
        if (token !== state.previewToken) return;
        previewEl.replaceChildren(previewFallback("video", "Не удалось воспроизвести видео", "Кодек не поддерживается встроенным плеером. Откройте файл в системном приложении."));
      });
      previewEl.append(video);
    } else if (data.kind === "audio") {
      const audio = document.createElement("audio");
      audio.controls = true;
      audio.preload = "metadata";
      audio.src = data.url;
      audio.addEventListener("error", () => {
        if (token === state.previewToken) setPreviewNote(noteEl, "Не удалось воспроизвести аудио встроенным плеером", data.ext ? data.ext.toUpperCase() : null);
      });
      previewEl.append(audio);
    } else if (data.kind === "pdf") {
      const frame = document.createElement("iframe");
      frame.src = data.url;
      frame.title = entry.name;
      previewEl.append(frame);
    } else {
      previewEl.append(previewFallback(meta.icon, "Предпросмотр недоступен", data.reason || "Для этого типа файлов предпросмотр не поддерживается."));
    }
  } catch (err) {
    if (err && err.name === "AbortError") return;
    if (token !== state.previewToken) return;
    previewEl.replaceChildren(previewFallback("alert", "Не удалось загрузить предпросмотр", err?.message || "Неизвестная ошибка."));
  } finally {
    if (state.previewAbort === controller) state.previewAbort = null;
  }
}

// ---------------------------------------------------------------------------
// Actions on entries
// ---------------------------------------------------------------------------

async function goToParentEntry(entry) {
  if (!entry || !state.storage) return;
  if (entry.parent === null || entry.parent === undefined) return;
  await navigateTo(state.storage.id, entry.parent, { warp: true, animate: true, selectPath: entry.path });
}

async function openEntry(entry) {
  if (!entry || !state.storage || state.mode !== "folder") return;
  const storage = state.storage;
  if (entry.is_dir) {
    await navigateTo(storage.id, entry.path, { warp: true, animate: true });
    return;
  }
  const btn = $("d-primary");
  if (btn) {
    btn.classList.add("is-busy");
    btn.disabled = true;
  }
  let pending = null;
  if (storage.remote) pending = toast("Скачиваю файл с сервера для открытия…", "loading", { duration: 0 });
  try {
    await api.open(storage.id, entry.path);
    if (pending) pending.dismiss();
  } catch (err) {
    if (pending) pending.dismiss();
    toast(err.message || "Не удалось открыть объект.", "error");
  } finally {
    if (btn) {
      btn.classList.remove("is-busy");
      btn.disabled = false;
    }
  }
}

async function revealEntry(entry) {
  if (!state.storage) return;
  try {
    await api.reveal(state.storage.id, entry.path);
  } catch (err) {
    toast(err.message || "Не удалось показать объект в проводнике.", "error");
  }
}

async function copyPath(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (!ok) throw new Error("copy failed");
    }
    toast("Путь скопирован в буфер обмена", "success");
  } catch {
    toast("Не удалось скопировать путь.", "error");
  }
}

function pickUploadFiles() {
  if (state.search.active) {
    toast("Сначала вернитесь в папку (Backspace), чтобы загрузить файлы.", "info");
    return;
  }
  if (state.mode !== "folder") {
    toast("Сначала откройте папку, в которую хотите загрузить файлы.", "info");
    return;
  }
  const input = $("file-input");
  input.value = "";
  input.click();
}

async function uploadFiles(files) {
  if (state.search.active) {
    toast("Сначала вернитесь в папку (Backspace), чтобы загрузить файлы.", "info");
    return;
  }
  if (state.mode !== "folder" || !state.storage || !state.listing) {
    toast("Сначала откройте папку, в которую хотите загрузить файлы.", "info");
    return;
  }
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  const storageId = state.storage.id;
  const parent = state.listing.path;

  state.uploadsInProgress += 1;
  const pill = $("upload-pill");
  pill.hidden = false;
  $("upload-pill-text").textContent = `Загружаю: ${formatCount(list.length, ["файл", "файла", "файлов"])}…`;

  try {
    const res = await api.upload(storageId, parent, list);
    const uploaded = res.uploaded || [];
    if (uploaded.length === 1) toast(`Файл «${truncateMiddle(uploaded[0].name, 40)}» загружен`, "success");
    else toast(`Загружено файлов: ${uploaded.length}`, "success");
    const samePlace = !state.search.active && state.mode === "folder" && state.storage && state.storage.id === storageId && state.listing && state.listing.path === parent;
    if (samePlace) {
      resetSearch({ apply: false });
      await refreshCurrent({ selectPath: uploaded[0]?.path ?? null, animate: true });
    }
  } catch (err) {
    toast(err.message || "Не удалось загрузить файлы.", "error", { duration: 6000 });
  } finally {
    state.uploadsInProgress = Math.max(0, state.uploadsInProgress - 1);
    if (state.uploadsInProgress === 0) pill.hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Drag & drop
// ---------------------------------------------------------------------------

function dragHasFiles(e) {
  return Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));
}

function showDropOverlay() {
  const crumbs = state.listing?.crumbs || [];
  const name = crumbs[crumbs.length - 1]?.name || "текущую папку";
  $("drop-sub").textContent = `Файлы будут загружены в «${name}»`;
  $("drop-overlay").classList.add("is-active");
}

function hideDropOverlay() {
  $("drop-overlay").classList.remove("is-active");
}

function bindDragAndDrop() {
  window.addEventListener("dragenter", (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    if (state.mode === "folder" && !state.search.active) showDropOverlay();
  });
  window.addEventListener("dragover", (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = state.mode === "folder" && !state.search.active ? "copy" : "none";
  });
  window.addEventListener("dragleave", (e) => {
    if (!dragHasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hideDropOverlay();
  });
  window.addEventListener("drop", (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    hideDropOverlay();
    const files = Array.from(e.dataTransfer.files || []);
    if (state.search.active) {
      if (files.length) toast("Сначала вернитесь в папку (Backspace), чтобы загрузить файлы.", "info");
      return;
    }
    if (state.mode !== "folder") {
      if (files.length) toast("Сначала откройте нужную папку, затем перетащите файлы в окно.", "info");
      return;
    }
    if (files.length) uploadFiles(files);
  });
}

// ---------------------------------------------------------------------------
// Modal system
// ---------------------------------------------------------------------------

function focusModal(ctx) {
  requestAnimationFrame(() => {
    if (activeModal !== ctx) return;
    let target = ctx.initialFocus;
    if (!target || !ctx.modal.contains(target)) {
      target = ctx.modal.querySelector("input:not([type=hidden]):not([disabled]), button.btn-accent, button.btn-danger, button.btn-ghost, button");
    }
    if (target && typeof target.focus === "function") {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  });
}

function openModalShell({ title = "", subtitle = "", iconName = "info", iconClass = "", size = "", plain = false, dismissible = true } = {}) {
  if (activeModal) activeModal.close(true);
  const prevFocus = document.activeElement;
  const backdrop = el("div", "modal-backdrop");
  const modal = el("div", `modal${size ? ` is-${size}` : ""}`);
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");

  const ctx = {
    backdrop,
    modal,
    prevFocus,
    busy: false,
    dismissible,
    initialFocus: null,
    close(force = false) {
      if (activeModal !== ctx) return;
      if (ctx.busy && !force) return;
      activeModal = null;
      ctx.busy = false;
      backdrop.remove();
      if (prevFocus && document.contains(prevFocus) && typeof prevFocus.focus === "function") {
        try {
          prevFocus.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
    },
    requestClose() {
      if (ctx.busy) return;
      ctx.close();
    },
  };

  if (!plain) {
    const head = el("div", "modal-head");
    const ic = el("div", `modal-icon${iconClass ? ` ${iconClass}` : ""}`);
    ic.innerHTML = icon(iconName, 20);
    const heading = el("div", "modal-heading");
    const titleEl = el("h2", "modal-title", title);
    titleEl.id = `modal-title-${++modalSeq}`;
    modal.setAttribute("aria-labelledby", titleEl.id);
    heading.append(titleEl);
    if (subtitle) heading.append(el("p", "modal-sub", subtitle));
    const closeBtn = iconOnlyButton("modal-close", "x", "Закрыть", 16);
    closeBtn.addEventListener("click", () => ctx.requestClose());
    head.append(ic, heading, closeBtn);
    modal.append(head);
  }

  backdrop.append(modal);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) ctx.requestClose();
  });
  activeModal = ctx;
  $("modal-root").appendChild(backdrop);
  return ctx;
}

function makeErrorBox() {
  const box = el("div", "modal-error");
  box.hidden = true;
  box.setAttribute("role", "alert");
  const ic = el("span");
  ic.innerHTML = icon("alert", 15);
  box.append(ic, el("span", "", ""));
  return box;
}

function showErrorBox(box, message) {
  if (!box) return;
  box.hidden = false;
  box.lastElementChild.textContent = message;
}

function hideErrorBox(box) {
  if (!box) return;
  box.hidden = true;
}

function setButtonLoading(btn, loading, label = "Подождите…") {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
    btn.innerHTML = `<span class="spinner"></span><span>${label}</span>`;
    btn.classList.add("is-loading");
    btn.disabled = true;
  } else {
    if (btn.dataset.originalHtml) {
      btn.innerHTML = btn.dataset.originalHtml;
      delete btn.dataset.originalHtml;
    }
    btn.classList.remove("is-loading");
    btn.disabled = false;
  }
}

function trapFocus(e) {
  if (!activeModal) return;
  const focusables = Array.from(
    activeModal.modal.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((n) => n.offsetParent !== null);
  if (!focusables.length) {
    e.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (e.shiftKey) {
    if (active === first || !activeModal.modal.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (active === last || !activeModal.modal.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

function openInputModal({ title, subtitle, iconName = "pencil", iconClass = "", label, value = "", placeholder = "", hint = "", confirmText = "Сохранить", selectStem = false, validate = null, onSubmit }) {
  const ctx = openModalShell({ title, subtitle, iconName, iconClass });
  const form = el("form", "modal-form");
  form.noValidate = true;
  const body = el("div", "modal-body");

  const field = el("label", "field");
  field.append(el("span", "field-label", label));
  const input = el("input", "input");
  input.type = "text";
  input.value = value;
  input.placeholder = placeholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  field.append(input);
  if (hint) field.append(el("span", "field-hint", hint));

  const errorBox = makeErrorBox();
  body.append(field, errorBox);

  const foot = el("div", "modal-foot");
  const cancel = textButton("btn btn-ghost", "Отмена");
  const ok = textButton("btn btn-accent", confirmText);
  ok.type = "submit";
  foot.append(cancel, ok);
  form.append(body, foot);
  ctx.modal.append(form);

  const setBusy = (busy) => {
    ctx.busy = busy;
    input.disabled = busy;
    cancel.disabled = busy;
    setButtonLoading(ok, busy, "Секунду…");
  };
  cancel.addEventListener("click", () => ctx.requestClose());
  input.addEventListener("input", () => hideErrorBox(errorBox));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (ctx.busy) return;
    const raw = input.value;
    const val = raw.trim();
    if (validate) {
      const message = validate(val, raw);
      if (message) {
        showErrorBox(errorBox, message);
        input.focus();
        return;
      }
    }
    hideErrorBox(errorBox);
    setBusy(true);
    try {
      await onSubmit(val);
      if (activeModal === ctx) setBusy(false);
    } catch (err) {
      if (activeModal === ctx) {
        setBusy(false);
        showErrorBox(errorBox, err?.message || "Не удалось выполнить действие.");
        input.focus();
        if (typeof input.select === "function") input.select();
      }
    }
  });

  ctx.initialFocus = input;
  focusModal(ctx);
  requestAnimationFrame(() => {
    if (activeModal !== ctx) return;
    input.focus();
    if (selectStem) {
      const dot = input.value.lastIndexOf(".");
      if (dot > 0) input.setSelectionRange(0, dot);
      else input.select();
    } else {
      input.select();
    }
  });
}

function openConfirmModal({ title, iconName = "trash", iconClass = "is-danger", messageNode, note = "", noteWarn = false, confirmText = "Удалить", confirmClass = "btn-danger", onConfirm }) {
  const ctx = openModalShell({ title, iconName, iconClass });
  const body = el("div", "modal-body");
  const p = el("p", "modal-message");
  p.append(messageNode);
  const errorBox = makeErrorBox();
  body.append(p);
  if (note) {
    const n = el("div", `modal-note${noteWarn ? " is-warn" : ""}`);
    n.innerHTML = icon(noteWarn ? "alert" : "info", 15);
    n.append(el("span", "", note));
    body.append(n);
  }
  body.append(errorBox);

  const foot = el("div", "modal-foot");
  const cancel = textButton("btn btn-ghost", "Отмена");
  const ok = textButton(`btn ${confirmClass}`, confirmText);
  foot.append(cancel, ok);
  ctx.modal.append(body, foot);

  const setBusy = (busy) => {
    ctx.busy = busy;
    cancel.disabled = busy;
    ok.disabled = busy;
    setButtonLoading(ok, busy, "Выполняю…");
  };
  cancel.addEventListener("click", () => ctx.requestClose());
  ok.addEventListener("click", async () => {
    if (ctx.busy) return;
    hideErrorBox(errorBox);
    setBusy(true);
    try {
      await onConfirm();
      if (activeModal === ctx) setBusy(false);
    } catch (err) {
      if (activeModal === ctx) {
        setBusy(false);
        showErrorBox(errorBox, err?.message || "Не удалось выполнить действие.");
      }
    }
  });

  ctx.initialFocus = cancel;
  focusModal(ctx);
}

// ---------------------------------------------------------------------------
// CRUD dialogs
// ---------------------------------------------------------------------------

function openNewFolderModal() {
  if (state.mode !== "folder" || state.search.active || !state.storage || !state.listing) return;
  const storage = state.storage;
  const parent = state.listing.path;
  openInputModal({
    title: "Новая папка",
    subtitle: "Она станет золотой звездой с собственной орбитой и спутниками.",
    iconName: "folder-plus",
    iconClass: "is-gold",
    label: "Имя папки",
    value: "Новая папка",
    placeholder: "Например, «Проекты»",
    hint: "Папка появится в текущем расположении.",
    confirmText: "Создать",
    validate: (val) => (!val ? "Имя не может быть пустым." : ""),
    onSubmit: async (name) => {
      const res = await api.mkdir(storage.id, parent, name);
      resetSearch({ apply: false });
      closeActiveModal(true);
      toast("Папка создана", "success");
      await refreshCurrent({ selectPath: res.path, animate: true });
    },
  });
}

function openRenameModal(entry) {
  if (!state.storage) return;
  const storage = state.storage;
  openInputModal({
    title: "Переименовать",
    subtitle: entry.is_dir ? "Золотая звезда получит новое имя." : "Звезда получит новое имя. Расширение можно изменить вместе с именем.",
    iconName: "pencil",
    label: "Новое имя",
    value: entry.name,
    confirmText: "Сохранить",
    selectStem: !entry.is_dir,
    validate: (val) => {
      if (!val) return "Имя не может быть пустым.";
      if (val === entry.name) return "Имя не изменилось.";
      return "";
    },
    onSubmit: async (name) => {
      const wasSearch = state.search.active;
      const parent = entry.parent;
      const res = await api.rename(storage.id, entry.path, name);
      closeActiveModal(true);
      toast("Переименовано", "success");
      if (wasSearch) {
        // Leave the results and show the renamed object in its folder.
        if (parent !== null && parent !== undefined) {
          await navigateTo(storage.id, parent, { warp: true, animate: true, selectPath: res.path });
        } else {
          navigateTo(storage.id, null, { warp: true, animate: true });
        }
        return;
      }
      resetSearch({ apply: false });
      await refreshCurrent({ selectPath: res.path, animate: false });
    },
  });
}

function openDeleteModal(entry) {
  if (!state.storage) return;
  const storage = state.storage;
  const recycle = Boolean(storage.recycle);
  const msg = document.createDocumentFragment();
  const quoted = strong(`«${entry.name}»`);
  if (entry.is_dir) {
    if (recycle) {
      msg.append("Папка ", quoted, " будет перемещена в корзину Windows вместе со всем содержимым. Её можно будет восстановить, пока корзина не очищена.");
    } else {
      msg.append("Папка ", quoted, " будет удалена без возможности восстановления вместе со всем содержимым.");
    }
  } else if (recycle) {
    msg.append("Файл ", quoted, " будет перемещён в корзину Windows. Его можно будет восстановить, пока корзина не очищена.");
  } else if (storage.remote) {
    msg.append("Файл ", quoted, " будет удалён с сервера без возможности восстановления.");
  } else {
    msg.append("Файл ", quoted, " будет удалён с сетевого диска без возможности восстановления.");
  }
  openConfirmModal({
    title: entry.is_dir ? "Удалить папку?" : "Удалить файл?",
    iconName: "trash",
    iconClass: "is-danger",
    messageNode: msg,
    note: recycle ? "Объект отправится в корзину — при необходимости его можно вернуть." : "Это действие нельзя отменить.",
    noteWarn: !recycle,
    confirmText: "Удалить",
    onConfirm: async () => {
      const wasSearch = state.search.active;
      const res = await api.remove(storage.id, entry.path);
      closeActiveModal(true);
      toast(res.how === "recycle" ? "Перемещено в корзину" : "Удалено", "success");
      if (wasSearch) {
        removeSearchResult(entry.path);
        return;
      }
      await refreshCurrent({ selectPath: null, animate: false });
    },
  });
}

function confirmRemoveStorage(storageId) {
  const info = findStorage(storageId);
  if (!info || !info.remote) return;
  const msg = document.createDocumentFragment();
  msg.append("Хранилище ", strong(`«${info.name}»`), " будет отключено. Сохранённые логин и пароль удалятся с этого компьютера, а файлы на сервере останутся нетронутыми.");
  openConfirmModal({
    title: "Отключить хранилище?",
    iconName: "trash",
    iconClass: "is-danger",
    messageNode: msg,
    note: "Вы сможете подключить это хранилище снова в любой момент.",
    confirmText: "Отключить",
    onConfirm: async () => {
      await api.removeStorage(storageId);
      state.storages = state.storages.filter((s) => s.id !== storageId);
      closeActiveModal(true);
      toast(`Хранилище «${info.name}» отключено`, "success");
      if (state.mode === "galaxy") {
        scene.setGalaxy(state.storages, { animate: true });
        renderCrumbs();
        renderHud();
      }
      try {
        await loadStorages({ setScene: false });
      } catch {
        /* the local list is already updated */
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Add storage modal
// ---------------------------------------------------------------------------

function openAddStorageModal() {
  const ctx = openModalShell({
    title: "Подключить хранилище",
    subtitle: "Облако или сервер станет новой звёздной системой в вашей галактике.",
    iconName: "cloud",
    size: "wide",
  });

  let kind = "webdav";
  let accent = "#f472d0";
  let accentTouched = false;

  const form = el("form", "modal-form");
  form.noValidate = true;
  const body = el("div", "modal-body");
  const errorBox = makeErrorBox();

  // Kind chooser
  const kindField = el("div", "field");
  kindField.append(el("span", "field-label", "Тип подключения"));
  const kindGrid = el("div", "kind-grid");
  const kinds = [
    { id: "webdav", name: "WebDAV", desc: "Nextcloud, ownCloud, Я.Диск…", icon: "cloud" },
    { id: "sftp", name: "SFTP", desc: "SSH-сервер, NAS или VPS", icon: "server" },
  ];
  const kindBtns = {};
  for (const k of kinds) {
    const b = el("button", "kind-card");
    b.type = "button";
    b.dataset.kind = k.id;
    const ic = el("span", "kind-ico");
    ic.innerHTML = icon(k.icon, 18);
    const tx = el("span");
    tx.append(el("div", "kind-name", k.name), el("div", "kind-desc", k.desc));
    b.append(ic, tx);
    b.addEventListener("click", () => setKind(k.id));
    kindBtns[k.id] = b;
    kindGrid.append(b);
  }
  kindField.append(kindGrid);
  body.append(kindField);

  // Name
  const nameField = el("label", "field");
  nameField.append(el("span", "field-label", "Название"));
  const nameInput = el("input", "input");
  nameInput.type = "text";
  nameInput.placeholder = "Например, «Облако» или «Домашний сервер»";
  nameInput.autocomplete = "off";
  nameInput.maxLength = 60;
  nameField.append(nameInput, el("span", "field-hint", "Так система будет подписана в галактике. Можно оставить пустым."));
  body.append(nameField);

  function makeField(label, required = false) {
    const f = el("label", "field");
    const l = el("span", "field-label", label);
    if (required) l.append(el("span", "req", "*"));
    f.append(l);
    return f;
  }

  function makePasswordField(label) {
    const f = makeField(label);
    const wrap = el("div", "input-wrap");
    const input = el("input", "input");
    input.type = "password";
    input.autocomplete = "new-password";
    input.placeholder = "Пароль";
    const eye = iconOnlyButton("input-eye", "eye", "Показать пароль", 16);
    eye.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      eye.innerHTML = icon(show ? "eye-off" : "eye", 16);
      eye.title = show ? "Скрыть пароль" : "Показать пароль";
      eye.setAttribute("aria-label", eye.title);
      input.focus();
    });
    wrap.append(input, eye);
    f.append(wrap);
    return { field: f, input };
  }

  // WebDAV fields
  const davFields = el("div", "field-stack");
  const urlField = makeField("URL WebDAV-корня", true);
  const urlInput = el("input", "input");
  urlInput.type = "url";
  urlInput.placeholder = "https://cloud.example.com/remote.php/dav/files/username/";
  urlInput.autocomplete = "off";
  urlInput.spellcheck = false;
  urlField.append(urlInput, el("span", "field-hint", "Адрес папки, которая станет корнем хранилища. Для Nextcloud он обычно заканчивается на /remote.php/dav/files/логин/."));
  const davUserField = makeField("Логин");
  const davUser = el("input", "input");
  davUser.type = "text";
  davUser.placeholder = "Имя пользователя (если требуется)";
  davUser.autocomplete = "off";
  davUserField.append(davUser);
  const davPassField = makePasswordField("Пароль");
  const verifyLabel = el("label", "checkbox");
  const verifyTls = document.createElement("input");
  verifyTls.type = "checkbox";
  verifyTls.checked = true;
  verifyLabel.append(verifyTls, el("span", "", "Проверять SSL-сертификат"));
  const verifyHint = el("span", "field-hint", "Снимайте галочку только для сервера с самоподписанным сертификатом.");
  const verifyField = el("div", "field");
  verifyField.append(verifyLabel, verifyHint);
  davFields.append(urlField, davUserField, davPassField.field, verifyField);

  // SFTP fields
  const sftpFields = el("div", "field-stack");
  const hostPort = el("div", "form-grid-2");
  const hostField = makeField("Адрес сервера", true);
  const hostInput = el("input", "input");
  hostInput.type = "text";
  hostInput.placeholder = "sftp.example.com или 192.168.1.10";
  hostInput.autocomplete = "off";
  hostInput.spellcheck = false;
  hostField.append(hostInput);
  const portField = makeField("Порт", true);
  const portInput = el("input", "input");
  portInput.type = "text";
  portInput.inputMode = "numeric";
  portInput.value = "22";
  portInput.placeholder = "22";
  portField.append(portInput);
  hostPort.append(hostField, portField);
  const sftpUserField = makeField("Имя пользователя", true);
  const sftpUser = el("input", "input");
  sftpUser.type = "text";
  sftpUser.placeholder = "username";
  sftpUser.autocomplete = "off";
  sftpUserField.append(sftpUser);
  const sftpPassField = makePasswordField("Пароль");
  const rootField = makeField("Корневая папка");
  const rootInput = el("input", "input");
  rootInput.type = "text";
  rootInput.value = "/";
  rootInput.placeholder = "/";
  rootInput.autocomplete = "off";
  rootInput.spellcheck = false;
  rootField.append(rootInput, el("span", "field-hint", "Путь на сервере, который станет корнем хранилища: например, /home/user или /mnt/data."));
  sftpFields.append(hostPort, sftpUserField, sftpPassField.field, rootField);

  body.append(davFields, sftpFields);

  // Accent
  const accentField = el("div", "field");
  accentField.append(el("span", "field-label", "Цвет системы"));
  const swatches = el("div", "swatches");
  const swatchBtns = [];
  for (const c of ACCENT_SWATCHES) {
    const b = el("button", "swatch");
    b.type = "button";
    b.style.setProperty("--sw", c);
    b.title = `Цвет ${c}`;
    b.setAttribute("aria-label", `Выбрать цвет ${c}`);
    b.addEventListener("click", () => {
      accent = c;
      accentTouched = true;
      paintAccent();
    });
    swatchBtns.push({ btn: b, color: c });
    swatches.append(b);
  }
  accentField.append(swatches);
  body.append(accentField, errorBox);

  const foot = el("div", "modal-foot");
  const cancel = textButton("btn btn-ghost", "Отмена");
  const ok = textButton("btn btn-accent", "Проверить и подключить", "lock", 15);
  ok.type = "submit";
  foot.append(cancel, ok);
  form.append(body, foot);
  ctx.modal.append(form);

  function paintAccent() {
    for (const { btn, color } of swatchBtns) btn.classList.toggle("is-active", color.toLowerCase() === accent.toLowerCase());
  }

  function setKind(next) {
    kind = next;
    for (const [id, btn] of Object.entries(kindBtns)) btn.classList.toggle("is-active", id === kind);
    davFields.hidden = kind !== "webdav";
    sftpFields.hidden = kind !== "sftp";
    if (!accentTouched) accent = kind === "webdav" ? "#f472d0" : "#34e3b0";
    paintAccent();
    hideErrorBox(errorBox);
  }

  setKind("webdav");

  const setBusy = (busy) => {
    ctx.busy = busy;
    cancel.disabled = busy;
    setButtonLoading(ok, busy, "Проверяем соединение…");
    for (const b of Object.values(kindBtns)) b.disabled = busy;
  };
  cancel.addEventListener("click", () => ctx.requestClose());
  for (const inp of [nameInput, urlInput, davUser, davPassField.input, hostInput, portInput, sftpUser, sftpPassField.input, rootInput]) {
    inp.addEventListener("input", () => hideErrorBox(errorBox));
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (ctx.busy) return;
    hideErrorBox(errorBox);
    const name = nameInput.value.trim();
    let config;
    if (kind === "webdav") {
      const url = urlInput.value.trim();
      if (!url) {
        showErrorBox(errorBox, "Укажите URL WebDAV-сервера.");
        urlInput.focus();
        return;
      }
      if (!/^https?:\/\//i.test(url)) {
        showErrorBox(errorBox, "URL должен начинаться с http:// или https://.");
        urlInput.focus();
        return;
      }
      config = { url, username: davUser.value.trim(), password: davPassField.input.value, verify_tls: verifyTls.checked };
    } else {
      const host = hostInput.value.trim();
      if (!host) {
        showErrorBox(errorBox, "Укажите адрес SFTP-сервера.");
        hostInput.focus();
        return;
      }
      const port = Number(portInput.value.trim());
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        showErrorBox(errorBox, "Порт должен быть целым числом от 1 до 65535.");
        portInput.focus();
        return;
      }
      const username = sftpUser.value.trim();
      if (!username) {
        showErrorBox(errorBox, "Укажите имя пользователя SFTP.");
        sftpUser.focus();
        return;
      }
      config = { host, port, username, password: sftpPassField.input.value, root: rootInput.value.trim() || "/" };
    }

    setBusy(true);
    try {
      const res = await api.addStorage({ kind, name, accent, config });
      const added = res.storage;
      closeActiveModal(true);
      toast(`Хранилище «${added?.name || name || kind}» подключено`, "success");
      if (state.mode === "galaxy") {
        await loadStorages({ setScene: true, animate: true });
        renderCrumbs();
        renderHud();
      } else {
        await loadStorages({ setScene: false });
      }
    } catch (err) {
      if (activeModal === ctx) {
        setBusy(false);
        showErrorBox(errorBox, err?.message || "Не удалось подключиться к хранилищу.");
      } else {
        toast(err?.message || "Хранилище подключено, но не удалось обновить галактику.", "error");
      }
    }
  });

  ctx.initialFocus = urlInput;
  focusModal(ctx);
}

// ---------------------------------------------------------------------------
// Help & lightbox
// ---------------------------------------------------------------------------

function openHelpModal() {
  const ctx = openModalShell({
    title: "Как управлять кораблём",
    subtitle: "Space Explorer превращает файлы в звёзды, а хранилища — в звёздные системы.",
    iconName: "help",
    size: "help",
  });
  const body = el("div", "modal-body");
  const grid = el("div", "help-grid");

  const cards = [
    { dot: "#ffd166", title: "Папки — золотые звёзды", text: "Яркие звёзды с тонкими орбитами и спутниками. Двойной клик — войти внутрь, как в гиперпрыжок." },
    { dot: "#ff6fd8", title: "Файлы — цветные звёзды", text: "Цвет подсказывает тип, а размер — вес файла: чем тяжелее файл, тем ярче звезда. Один клик открывает сведения и предпросмотр." },
    { dot: "#a78bfa", title: "Хранилища — системы", text: "Диски, домашняя папка, сетевые диски, WebDAV и SFTP. В галактике каждая система — солнце с планетами и карточкой занятости." },
    { dot: "#4ff0b7", title: "Поиск и загрузка", text: "Поле поиска ищет по текущей папке. Кнопка «Везде» запускает рекурсивный поиск по всему диску (Enter — старт, * и ? — маска, квадратные скобки — обычные символы). Файлы можно перетаскивать прямо в окно." },
  ];
  for (const c of cards) {
    const card = el("div", "help-card");
    const b = el("b");
    const dot = el("i");
    dot.style.setProperty("--dot", c.dot);
    b.append(dot, document.createTextNode(c.title));
    card.append(b, document.createTextNode(c.text));
    grid.append(card);
  }
  body.append(grid);

  // Legend
  const legendCard = el("div", "help-card");
  const legendTitle = el("b");
  legendTitle.textContent = "Цвета звёзд";
  const legendRow = el("div", "legend-row");
  for (const [key, meta] of Object.entries(CATEGORY_META)) {
    const item = el("span", "legend-item");
    const dot = el("i");
    dot.style.setProperty("--dot", meta.color);
    item.append(dot, document.createTextNode(meta.label));
    legendRow.append(item);
  }
  legendCard.append(legendTitle, legendRow);
  body.append(legendCard);

  body.append(el("div", "help-section-title", "Горячие клавиши"));
  const shortcuts = [
    ["Выбрать / открыть", "Клик / 2 клика"],
    ["Наверх", "Backspace"],
    ["Обновить", "F5"],
    ["Поиск по папке", "/"],
    ["Поиск по всему диску", "Везде + Enter"],
    ["Остановить поиск / выйти", "Backspace"],
    ["Закрыть панель", "Esc"],
    ["Открыть выбранное", "Enter"],
    ["Сбросить ракурс", "R"],
    ["Масштаб", "+ / −"],
  ];
  const scList = el("div", "shortcut-list");
  for (const [label, keys] of shortcuts) {
    const row = el("div", "shortcut-row");
    row.append(el("span", "", label), el("kbd", "", keys));
    scList.append(row);
  }
  body.append(scList);

  const note = el("div", "modal-note");
  note.innerHTML = icon("lock", 15);
  note.append(el("span", "", "Логины и пароли удалённых хранилищ хранятся только на этом компьютере в папке %APPDATA%\\SpaceExplorer. Приложение слушает только локальный адрес 127.0.0.1."));
  body.append(note);

  const foot = el("div", "modal-foot");
  const ok = textButton("btn btn-accent", "Понятно");
  ok.addEventListener("click", () => ctx.requestClose());
  foot.append(ok);
  ctx.modal.append(body, foot);

  ctx.initialFocus = ok;
  focusModal(ctx);
}

function openLightbox(url, name) {
  const ctx = openModalShell({ plain: true, size: "image" });
  ctx.modal.classList.add("is-image");
  const closeBtn = iconOnlyButton("modal-close lightbox-close", "x", "Закрыть просмотр", 16);
  const img = new Image();
  img.className = "lightbox-img";
  img.src = url;
  img.alt = name;
  img.draggable = false;
  const cap = el("div", "lightbox-name", name);
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    ctx.close(true);
  });
  ctx.modal.append(closeBtn, img, cap);
  ctx.modal.addEventListener("click", (e) => {
    if (e.target === ctx.modal || e.target === img) ctx.close(true);
  });
  ctx.initialFocus = closeBtn;
  focusModal(ctx);
}

function closeActiveModal(force = false) {
  if (activeModal) activeModal.close(force);
}

// ---------------------------------------------------------------------------
// Presence heartbeat
// ---------------------------------------------------------------------------

function setupPresence() {
  const ping = () => {
    api.ping().catch(() => {});
  };
  ping();
  setInterval(ping, 4000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) ping();
  });
  window.addEventListener("pagehide", () => {
    try {
      navigator.sendBeacon(`/api/bye?token=${encodeURIComponent(TOKEN)}`);
    } catch {
      /* ignore */
    }
  });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function triggerRefresh() {
  setRefreshSpinning(true);
  if (state.search.active) {
    const pat = state.search.pattern || $("search-input").value.trim();
    if (pat) startGlobalSearch(pat);
    return;
  }
  refreshCurrent({ animate: false });
}

function bindEvents() {
  $("brand").addEventListener("click", () => {
    if (state.mode === "folder") showGalaxy({ warp: true, animate: true, refetch: true });
  });
  $("brand").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (state.mode === "folder") showGalaxy({ warp: true, animate: true, refetch: true });
    }
  });

  $("btn-up").addEventListener("click", () => goUp());
  $("btn-refresh").addEventListener("click", triggerRefresh);
  $("btn-hidden").addEventListener("click", toggleHidden);
  $("btn-new-folder").addEventListener("click", openNewFolderModal);
  $("btn-upload").addEventListener("click", pickUploadFiles);
  $("btn-add-storage").addEventListener("click", openAddStorageModal);
  $("btn-help").addEventListener("click", openHelpModal);
  $("btn-zoom-in").addEventListener("click", () => scene.zoomBy(0.82));
  $("btn-zoom-out").addEventListener("click", () => scene.zoomBy(1.22));
  $("btn-reset-view").addEventListener("click", () => scene.resetView());

  const searchInput = $("search-input");
  searchInput.addEventListener("input", () => {
    updateSearchUi();
    clearTimeout(searchTimer);
    // Whole-storage scans are explicit: they start on Enter or on the "Везде" button.
    if (state.search.scope) return;
    searchTimer = setTimeout(applySearchFromInput, 110);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSearchSubmit();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (state.search.active) {
        exitSearch({ keepQuery: false });
        searchInput.blur();
      } else if (searchInput.value) {
        resetSearchAndFilter();
      } else {
        searchInput.blur();
      }
    }
  });
  $("search-clear").addEventListener("click", handleSearchClear);
  $("btn-search-scope").addEventListener("click", toggleSearchScope);
  $("ss-action").addEventListener("click", handleSearchAction);

  $("sort-select").addEventListener("change", (e) => {
    state.sort = e.target.value;
    if (state.mode !== "folder") return;
    if (state.search.active) {
      if (isSearchTerminal(state.search.status)) {
        closeDetails({ refit: false, silent: true });
        renderSearchResults({ animate: false });
      }
      return;
    }
    const panelOpen = document.body.classList.contains("panel-open");
    applyFilter({ animate: false, selectPath: state.selectedPath, openPanel: panelOpen && Boolean(state.selectedPath) });
  });

  const fileInput = $("file-input");
  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = "";
    if (files.length) uploadFiles(files);
  });

  bindDragAndDrop();
  document.addEventListener("keydown", handleGlobalKeydown);
}

function handleGlobalKeydown(e) {
  if (activeModal) {
    if (e.key === "Escape") {
      e.preventDefault();
      activeModal.requestClose();
      return;
    }
    if (e.key === "Tab") {
      trapFocus(e);
    }
    return;
  }

  const target = e.target;
  const tag = target && target.tagName ? target.tagName : "";
  const inField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable);
  if (inField) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const isButtonLike = tag === "BUTTON" || tag === "A" || (target && typeof target.getAttribute === "function" && target.getAttribute("role") === "button");

  switch (e.key) {
    case "Backspace":
      if (state.mode === "folder") {
        e.preventDefault();
        goUp();
      }
      break;
    case "F5":
      e.preventDefault();
      triggerRefresh();
      break;
    case "Escape":
      if (document.body.classList.contains("panel-open")) {
        e.preventDefault();
        closeDetails();
      } else if (state.search.active) {
        e.preventDefault();
        exitSearch({ keepQuery: false });
      } else if (state.mode === "folder" && state.query) {
        e.preventDefault();
        resetSearchAndFilter();
      }
      break;
    case "Enter":
      // A focused button/link should be activated natively, not treated as "open selected".
      if (isButtonLike) break;
      if (state.mode === "folder" && state.selectedPath) {
        const entry = state.shownEntries.find((x) => x.path === state.selectedPath);
        if (entry) {
          e.preventDefault();
          openEntry(entry);
        }
      }
      break;
    case "r":
    case "R":
    case "к":
    case "К":
      e.preventDefault();
      scene.resetView();
      break;
    case "+":
    case "=":
      e.preventDefault();
      scene.zoomBy(0.82);
      break;
    case "-":
    case "_":
      e.preventDefault();
      scene.zoomBy(1.22);
      break;
    case "/":
      if (state.mode === "folder") {
        e.preventDefault();
        $("search-input").focus();
        $("search-input").select();
      }
      break;
    case "?":
      e.preventDefault();
      openHelpModal();
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  initIcons();
  try {
    initScene();
  } catch (err) {
    setLoadErrorHero(`Не удалось запустить 3D-сцену: ${err?.message || "WebGL недоступен"}. Обновите драйвер видеокарты или откройте приложение в другом браузере.`);
    return;
  }
  bindEvents();
  setupPresence();
  updateModeUi();
  renderCrumbs();
  renderHud();

  try {
    const data = await api.listStorages();
    state.storages = data.storages || [];
    state.mode = "galaxy";
    updateModeUi();
    renderCrumbs();
    renderHud();
    updateEmptyState();
    scene.setGalaxy(state.storages, { animate: true });
    updateTitle();
    await new Promise((resolve) => setTimeout(resolve, 480));
    state.booted = true;
    document.body.classList.remove("is-booting");
  } catch (err) {
    setLoadErrorHero(`Не удалось запустить приложение: ${err?.message || "неизвестная ошибка"}`);
  }
}

boot();
