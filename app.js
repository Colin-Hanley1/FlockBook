const config = window.FLOCKBOOK_CONFIG || {};
const LOCAL_SIGHTINGS_KEY = "flockbook-local-sightings-v2";
const PHOTO_OVERRIDES_KEY = "flockbook-photo-overrides-v2";
const LEGACY_LOCAL_SIGHTINGS_KEY = "flockbook-local-sightings-v1";
const LEGACY_PHOTO_OVERRIDES_KEY = "flockbook-photo-overrides-v1";
const ANONYMOUS_SCOPE = "anonymous";
const NETWORK_TIMEOUT_MS = 10000;
const JOURNAL_TIMEOUT_MS = 30000;
const JOURNAL_PAGE_SIZE = 200;
const PHOTO_THUMB_MAX_DIMENSION = 480;
const PHOTO_THUMB_QUALITY = .68;
const PHOTO_URL_CACHE_MS = 45 * 60 * 1000;
const PHOTO_BATCH_SIZE = 12;
const PHOTO_BATCH_CONCURRENCY = 2;
const PHOTO_IMAGE_TIMEOUT_MS = 15000;
const FAVORITE_SPECIES_KEY = "flockbook-favorite-species-v1";
const THEME_KEY = "flockbook-theme-v1";
const MAX_FAVORITE_SPECIES = 4;
const SIGHTING_SELECT = "id, client_id, species, scientific_name, family_name, seen_on, location, notes, photo_path, share_photo_path, created_at";

const state = {
  client: null,
  user: null,
  offline: false,
  shareToken: new URLSearchParams(window.location.search).get("share")?.trim() || "",
  sharedView: Boolean(new URLSearchParams(window.location.search).get("share")?.trim()),
  sightings: [],
  speciesExpanded: false,
  speciesFilter: "all",
  familyFilter: "all",
  yearFilter: "all",
  locationFilter: "all",
  firstOnly: false,
  sort: "date-desc",
  search: "",
  favoriteSpecies: [],
  profilePickerOpen: false,
  profileReturnFocus: null,
  photoFile: null,
  previewDataUrl: "",
  photoDataPromise: null,
  authMode: "signin",
  editingId: "",
  ownerShareToken: "",
  loadPromise: null,
  loadUserId: "",
  backgroundSyncPromise: null,
  photoUrlCache: new Map(),
  photoLoadPromises: new Map(),
  photoLoadQueue: [],
  photoLoadQueued: new Set(),
  photoLoadActive: 0,
  photoObserver: null,
  photoPreloadPromises: new Map(),
  photoPreloadObserver: null,
  journalBackgroundPromise: null,
  journalBackgroundUserId: "",
  anonymousImportOffered: false,
  modalReturnFocus: null,
  lightboxRequestId: 0,
  lookupTimer: null,
  lookupController: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function readTheme() {
  try {
    return localStorage.getItem(THEME_KEY) === "purple" ? "purple" : "blue";
  } catch {
    return "blue";
  }
}

function applyTheme(theme = readTheme()) {
  const activeTheme = theme === "purple" ? "purple" : "blue";
  const purple = activeTheme === "purple";
  document.body.classList.toggle("purple-theme", purple);
  const toggle = $("#themeToggle");
  if (toggle) {
    toggle.textContent = purple ? "Blue mode" : "Dark mode";
    toggle.setAttribute("aria-pressed", String(purple));
    toggle.setAttribute("aria-label", purple ? "Switch to blue mode" : "Switch to purple dark mode");
  }
  $("meta[name='theme-color']")?.setAttribute("content", purple ? "#171827" : "#b9e3f4");
}

function toggleTheme() {
  const nextTheme = document.body.classList.contains("purple-theme") ? "blue" : "purple";
  try {
    localStorage.setItem(THEME_KEY, nextTheme);
  } catch {
    // The theme still changes for the current visit if storage is unavailable.
  }
  applyTheme(nextTheme);
}

function isConfigured() {
  const url = String(config.supabaseUrl || "").trim();
  const key = String(config.supabaseAnonKey || "").trim();
  return Boolean(url && key && !url.includes("YOUR_"));
}

function setConnection(label, status = "") {
  const element = $("#connectionStatus");
  element.className = `connection-status ${status}`;
  element.innerHTML = `<i></i><span>${escapeHtml(label)}</span>`;
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>'"]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
}

function randomId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function withTimeout(promise, milliseconds = NETWORK_TIMEOUT_MS, message = "Request timed out") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timer));
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function readStoredJson(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch (error) {
    return fallback;
  }
}

function writeStoredJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    return false;
  }
}

function storageScope() {
  return state.user?.id || ANONYMOUS_SCOPE;
}

function scopedStorageKey(baseKey, scope = storageScope()) {
  return `${baseKey}:${encodeURIComponent(scope)}`;
}

function migrateLegacyAnonymousStorage() {
  const localKey = scopedStorageKey(LOCAL_SIGHTINGS_KEY, ANONYMOUS_SCOPE);
  const photoKey = scopedStorageKey(PHOTO_OVERRIDES_KEY, ANONYMOUS_SCOPE);
  try {
    const localRows = window.localStorage.getItem(localKey);
    const legacyRows = window.localStorage.getItem(LEGACY_LOCAL_SIGHTINGS_KEY);
    if (!localRows && legacyRows) {
      window.localStorage.setItem(localKey, legacyRows);
      window.localStorage.removeItem(LEGACY_LOCAL_SIGHTINGS_KEY);
    }
    const photoOverrides = window.localStorage.getItem(photoKey);
    const legacyOverrides = window.localStorage.getItem(LEGACY_PHOTO_OVERRIDES_KEY);
    if (!photoOverrides && legacyOverrides) {
      window.localStorage.setItem(photoKey, legacyOverrides);
      window.localStorage.removeItem(LEGACY_PHOTO_OVERRIDES_KEY);
    }
  } catch (error) {
    // Keep legacy values if storage is temporarily unavailable.
  }
}

function readLocalSightings(scope = storageScope()) {
  if (scope === ANONYMOUS_SCOPE) migrateLegacyAnonymousStorage();
  const rows = readStoredJson(scopedStorageKey(LOCAL_SIGHTINGS_KEY, scope), []);
  return Array.isArray(rows) ? rows.filter(row => row?.id && row?.species) : [];
}

function writeLocalSightings(rows, scope = storageScope()) {
  return writeStoredJson(scopedStorageKey(LOCAL_SIGHTINGS_KEY, scope), rows);
}

function readPhotoOverrides(scope = storageScope()) {
  if (scope === ANONYMOUS_SCOPE) migrateLegacyAnonymousStorage();
  const overrides = readStoredJson(scopedStorageKey(PHOTO_OVERRIDES_KEY, scope), {});
  return overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {};
}

function writePhotoOverrides(overrides, scope = storageScope()) {
  return writeStoredJson(scopedStorageKey(PHOTO_OVERRIDES_KEY, scope), overrides);
}

function readFavoriteSpecies(scope = storageScope()) {
  const favorites = readStoredJson(scopedStorageKey(FAVORITE_SPECIES_KEY, scope), []);
  return Array.isArray(favorites) ? favorites.filter(value => typeof value === "string").slice(0, MAX_FAVORITE_SPECIES) : [];
}

function writeFavoriteSpecies(favorites, scope = storageScope()) {
  return writeStoredJson(scopedStorageKey(FAVORITE_SPECIES_KEY, scope), favorites.slice(0, MAX_FAVORITE_SPECIES));
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result || "")));
    reader.addEventListener("error", () => reject(reader.error || new Error("Could not read image")));
    reader.readAsDataURL(file);
  });
}

async function resizePhotoDataUrl(dataUrl, maxDimension = 1280, quality = .78) {
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.addEventListener("load", () => resolve(element));
      element.addEventListener("error", reject);
      element.src = dataUrl;
    });
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  } catch (error) {
    return dataUrl;
  }
}

async function preparePhotoDataUrl(file, maxDimension = 1280, quality = .78) {
  const original = await readFileAsDataUrl(file);
  if (!String(file.type || "").startsWith("image/") || file.type === "image/svg+xml") return original;
  return resizePhotoDataUrl(original, maxDimension, quality);
}

async function dataUrlToBlob(dataUrl) {
  const response = await fetch(dataUrl);
  return response.blob();
}

async function photoUploadPayload(file, preparedDataPromise = null, maxDimension = 1280, quality = .78) {
  try {
    const dataUrl = preparedDataPromise ? await preparedDataPromise : await preparePhotoDataUrl(file, maxDimension, quality);
    if (dataUrl) return await dataUrlToBlob(dataUrl);
  } catch (error) {
    // Keep the original file as a safe upload fallback.
  }
  return file;
}

async function thumbnailUploadPayloadFromDataUrl(dataUrl) {
  const thumbnail = await resizePhotoDataUrl(dataUrl, PHOTO_THUMB_MAX_DIMENSION, PHOTO_THUMB_QUALITY);
  return dataUrlToBlob(thumbnail);
}

function normalizeLocalRow(row) {
  return {
    id: row.id,
    clientId: row.clientId || row.id,
    species: row.species,
    scientific: row.scientific || "",
    date: row.date,
    location: row.location,
    family: row.family || "",
    note: row.note || "",
    photoPath: "",
    image: row.photoDataUrl || row.image || "",
    fullImage: row.photoDataUrl || row.image || "",
    photoDataUrl: row.photoDataUrl || row.image || "",
    photoName: row.photoName || "offline-photo.jpg",
    photoLoading: false,
    photoError: false,
    photoRetryCount: 0,
    localOnly: true,
    pendingSync: true,
    createdAt: row.createdAt || ""
  };
}

function localRowsForView() {
  return readLocalSightings().map(normalizeLocalRow);
}

function anonymousPendingCount() {
  return readLocalSightings(ANONYMOUS_SCOPE).length + Object.keys(readPhotoOverrides(ANONYMOUS_SCOPE)).length;
}

function formatDate(dateString) {
  if (!dateString) return "—";
  const [year, month, day] = dateString.split("-").map(Number);
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" }).format(new Date(year, month - 1, day));
}

function monthLabel(dateString) {
  if (!dateString) return "—";
  const [, month, day] = dateString.split("-").map(Number);
  return { month: new Intl.DateTimeFormat("en", { month: "short" }).format(new Date(2024, month - 1, 1)).toUpperCase(), day };
}

async function photoUrlForRow(row, photoOverrides) {
  const override = state.sharedView ? null : photoOverrides[row.id];
  if (override?.dataUrl) return override.dataUrl;
  if (!state.client) return "";
  if (state.sharedView && row.share_photo_path) {
    return state.client.storage.from(config.shareStorageBucket || "field-share-photos").getPublicUrl(row.share_photo_path).data.publicUrl;
  }
  if (state.sharedView) return "";
  if (!row.photo_path) return "";
  try {
    const signed = await withTimeout(
      state.client.storage.from(config.storageBucket || "field-photos").createSignedUrl(row.photo_path, 60 * 60),
      NETWORK_TIMEOUT_MS,
      "Photo request timed out"
    );
    return signed.error ? "" : (signed.data?.signedUrl || "");
  } catch (error) {
    return "";
  }
}

async function normalizeRow(row, photoOverrides = readPhotoOverrides(), options = {}) {
  const override = state.sharedView ? null : photoOverrides[row.id];
  const image = override?.dataUrl || (options.deferRemotePhotos ? "" : await photoUrlForRow(row, photoOverrides));
  return {
    id: row.id,
    clientId: row.client_id || "",
    species: row.species,
    scientific: row.scientific_name || "",
    date: row.seen_on,
    location: row.location,
    family: row.family_name || "",
    note: row.notes || "",
    photoPath: row.photo_path || "",
    sharePhotoPath: row.share_photo_path || "",
    image,
    fullImage: image,
    photoLoading: Boolean(options.deferRemotePhotos && row.photo_path && !override?.dataUrl),
    photoDataUrl: override?.dataUrl || "",
    photoName: override?.photoName || "",
    pendingPhotoSync: Boolean(override),
    photoError: false,
    photoRetryCount: 0,
    localOnly: false,
    createdAt: row.created_at || ""
  };
}

async function normalizeRows(rows, photoOverrides = readPhotoOverrides(), options = {}) {
  return Promise.all((rows || []).map(row => normalizeRow(row, photoOverrides, options)));
}

function photoPlaceholderMarkup(loading = false, error = false, retryId = "") {
  if (loading) return '<div class="photo-placeholder photo-loading" role="status" aria-label="Loading photo"></div>';
  if (error) {
    const retryAttributes = retryId
      ? ' data-photo-retry-id="' + escapeHtml(retryId) + '" role="button" tabindex="0" aria-label="Retry photo"'
      : ' role="status"';
    return '<span class="photo-placeholder photo-error"' + retryAttributes + '><span>photo unavailable</span><span class="photo-retry-label">retry</span></span>';
  }
  return '<div class="photo-placeholder">no photo</div>';
}

function setRenderedPhoto(container, imageUrl, alt = "", speciesCard = false, sightingId = "") {
  if (!container || !imageUrl || container.querySelector("img")) return;
  const image = document.createElement("img");
  image.className = `${speciesCard ? "species-image" : "entry-image"} photo-image-pending`;
  image.alt = alt;
  image.loading = speciesCard ? "lazy" : "eager";
  image.decoding = "async";
  if (sightingId) image.dataset.sightingId = sightingId;
  if (!speciesCard) {
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.setAttribute("aria-label", `Enlarge photo of ${alt}`);
    image.dataset.sightingId = sightingId;
  }
  const placeholder = container.querySelector(".photo-placeholder") || document.createElement("div");
  placeholder.className = "photo-placeholder photo-loading";
  placeholder.textContent = "";
  placeholder.setAttribute("role", "status");
  placeholder.setAttribute("aria-label", "Loading photo");
  if (!placeholder.parentElement) container.append(placeholder);
  container.prepend(image);
  image.src = imageUrl;
  watchRenderedImage(image, container);
}

function watchRenderedImage(image, container) {
  const settle = () => {
    image.classList.remove("photo-image-pending");
    container?.querySelector(".photo-placeholder.photo-loading")?.remove();
  };
  const fail = () => {
    const sightingId = image.dataset.sightingId || container?.dataset.photoEntryId || "";
    image.remove();
    if (sightingId) markPhotoLoadError(sightingId);
    else setRenderedPhotoPlaceholder(container, false, true);
  };
  image.addEventListener("load", settle, { once: true });
  image.addEventListener("error", fail, { once: true });
  if (image.complete) {
    if (image.naturalWidth) settle();
    else fail();
  }
}

function loadImageUrl(url) {
  return new Promise(resolve => {
    if (!url) {
      resolve(false);
      return;
    }
    const image = new Image();
    let timer = window.setTimeout(() => finish(false), PHOTO_IMAGE_TIMEOUT_MS);
    const finish = loaded => {
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(loaded);
    };
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    image.decoding = "async";
    image.src = url;
  });
}

function setRenderedPhotoPlaceholder(container, loading = false, error = false, retryId = "") {
  if (!container || container.querySelector("img")) return;
  const placeholder = container.querySelector(".photo-placeholder") || document.createElement("div");
  placeholder.className = "photo-placeholder" + (loading ? " photo-loading" : "") + (error ? " photo-error" : "");
  placeholder.innerHTML = loading
    ? ""
    : error
      ? '<span>photo unavailable</span><span class="photo-retry-label">retry</span>'
      : "no photo";
  delete placeholder.dataset.photoRetryId;
  if (loading) {
    placeholder.setAttribute("role", "status");
    placeholder.setAttribute("aria-label", "Loading photo");
    placeholder.removeAttribute("tabindex");
  } else if (error && retryId) {
    placeholder.dataset.photoRetryId = retryId;
    placeholder.setAttribute("role", "button");
    placeholder.setAttribute("tabindex", "0");
    placeholder.setAttribute("aria-label", "Retry photo");
  } else {
    placeholder.removeAttribute("role");
    placeholder.removeAttribute("aria-label");
    placeholder.removeAttribute("tabindex");
  }
  if (!placeholder.parentElement) container.prepend(placeholder);
}

function markPhotoLoadError(id) {
  const current = state.sightings.find(sighting => sighting.id === id);
  if (!current?.photoPath) return;
  const failed = {
    ...current,
    image: "",
    fullImage: "",
    photoLoading: false,
    photoError: true,
    photoRetryCount: (current.photoRetryCount || 0) + 1
  };
  state.sightings = state.sightings.map(sighting => sighting.id === id ? failed : sighting);
  updateRenderedPhoto(failed, "", false, true);
}

function updateRenderedPhoto(item, imageUrl, loading = false, error = false) {
  const speciesKey = item.species.trim().toLowerCase();
  const speciesCard = $$(".species-card", $("#speciesGrid")).find(card => card.dataset.speciesKey === speciesKey);
  const speciesPhoto = speciesCard?.querySelector(".species-card-photo");
  if (imageUrl) setRenderedPhoto(speciesPhoto, imageUrl, "", true, item.id);
  else setRenderedPhotoPlaceholder(speciesPhoto, loading, error, item.id);

  const profileCard = $$(".profile-page-favorite-card", $("#profileFavoriteGrid")).find(card => card.dataset.profileSpeciesKey === item.species.trim().toLowerCase());
  const profilePhoto = profileCard?.querySelector(".profile-page-favorite-photo");
  if (imageUrl) setRenderedPhoto(profilePhoto, imageUrl, "", true, item.id);
  else setRenderedPhotoPlaceholder(profilePhoto, loading, error, item.id);

  const pickerCard = $$(".profile-picker-card", $("#profilePickerGrid")).find(card => card.dataset.profilePinKey === item.species.trim().toLowerCase());
  const pickerPhoto = pickerCard?.querySelector(".profile-picker-photo");
  if (imageUrl) setRenderedPhoto(pickerPhoto, imageUrl, "", true, item.id);
  else setRenderedPhotoPlaceholder(pickerPhoto, loading, error, item.id);
}

function cachedPhotoRecord(path) {
  const cached = state.photoUrlCache.get(path);
  if (!cached || cached.expiresAt <= Date.now()) {
    state.photoUrlCache.delete(path);
    return null;
  }
  return cached;
}

async function signedPhotoUrl(path) {
  if (!path || !state.client) return "";
  const cached = cachedPhotoRecord(path);
  if (cached) return cached.url || "";
  try {
    const result = await withTimeout(
      state.client.storage.from(config.storageBucket || "field-photos").createSignedUrl(path, 60 * 60),
      NETWORK_TIMEOUT_MS,
      "Photo request timed out"
    );
    const url = result.error ? "" : (result.data?.signedUrl || "");
    state.photoUrlCache.set(path, { url, expiresAt: Date.now() + (url ? PHOTO_URL_CACHE_MS : 30 * 1000) });
    return url;
  } catch (error) {
    state.photoUrlCache.set(path, { url: "", expiresAt: Date.now() + 30 * 1000 });
    return "";
  }
}

async function signedPhotoUrls(paths) {
  const urls = new Map();
  const missing = [];
  [...new Set(paths.filter(Boolean))].forEach(path => {
    const cached = cachedPhotoRecord(path);
    if (cached) {
      if (cached.url) urls.set(path, cached.url);
    } else {
      missing.push(path);
    }
  });
  if (!missing.length || !state.client) return urls;

  const bucket = state.client.storage.from(config.storageBucket || "field-photos");
  if (typeof bucket.createSignedUrls !== "function") {
    await mapWithConcurrency(missing, 4, async path => {
      const url = await signedPhotoUrl(path);
      if (url) urls.set(path, url);
    });
    return urls;
  }

  try {
    const result = await withTimeout(
      bucket.createSignedUrls(missing, 60 * 60),
      NETWORK_TIMEOUT_MS,
      "Photo requests timed out"
    );
    if (result.error) throw result.error;
    const returned = new Map((result.data || []).map(value => [value.path, value.signedUrl || ""]));
    missing.forEach(path => {
      const url = returned.get(path) || "";
      state.photoUrlCache.set(path, { url, expiresAt: Date.now() + (url ? PHOTO_URL_CACHE_MS : 30 * 1000) });
      if (url) urls.set(path, url);
    });
  } catch (error) {
    await mapWithConcurrency(missing, 4, async path => {
      const url = await signedPhotoUrl(path);
      if (url) urls.set(path, url);
    });
  }
  return urls;
}

async function resolveRemotePhoto(item, thumbnailUrl = "", originalUrl = "") {
  if (thumbnailUrl && await loadImageUrl(thumbnailUrl)) {
    return { image: thumbnailUrl, fullImage: originalUrl };
  }

  const fallbackUrl = originalUrl || await signedPhotoUrl(item.photoPath);
  if (fallbackUrl && await loadImageUrl(fallbackUrl)) {
    return { image: fallbackUrl, fullImage: fallbackUrl };
  }
  return { image: "", fullImage: "" };
}

async function loadPhotoBatch(ids) {
  if (!state.user || !state.client) return;
  const userId = state.user.id;
  const items = ids.map(id => state.sightings.find(sighting => sighting.id === id)).filter(item => item?.photoPath && !item.localOnly && item.photoLoading);
  if (!items.length) return;
  const thumbnailPaths = items.map(item => thumbnailPathFor(item.photoPath));
  const thumbnailUrls = await signedPhotoUrls(thumbnailPaths);
  const originalItems = items.filter(item => !thumbnailUrls.has(thumbnailPathFor(item.photoPath)));
  const originalUrls = await signedPhotoUrls(originalItems.map(item => item.photoPath));
  if (state.user?.id !== userId) return;

  const resolvedItems = await Promise.all(items.map(async item => ({
    item,
    resolved: await resolveRemotePhoto(
      item,
      thumbnailUrls.get(thumbnailPathFor(item.photoPath)) || "",
      originalUrls.get(item.photoPath) || ""
    )
  })));
  if (state.user?.id !== userId) return;

  resolvedItems.forEach(({ item, resolved }) => {
    const current = state.sightings.find(sighting => sighting.id === item.id);
    if (!current || current.photoPath !== item.photoPath) return;
    if (!resolved.image) {
      const failed = { ...current, photoLoading: false, photoError: true, photoRetryCount: (current.photoRetryCount || 0) + 1 };
      state.sightings = state.sightings.map(sighting => sighting.id === item.id ? failed : sighting);
      updateRenderedPhoto(failed, "", false, true);
      return;
    }
    const updated = {
      ...current,
      image: resolved.image,
      fullImage: resolved.fullImage,
      photoLoading: false,
      photoError: false,
      photoRetryCount: 0
    };
    state.sightings = state.sightings.map(sighting => sighting.id === item.id ? updated : sighting);
    updateRenderedPhoto(updated, resolved.image);
  });
}

function drainPhotoLoadQueue() {
  while (state.photoLoadActive < PHOTO_BATCH_CONCURRENCY && state.photoLoadQueue.length) {
    const ids = [];
    while (ids.length < PHOTO_BATCH_SIZE && state.photoLoadQueue.length) {
      const id = state.photoLoadQueue.shift();
      state.photoLoadQueued.delete(id);
      if (!ids.includes(id)) ids.push(id);
    }
    if (!ids.length) continue;
    state.photoLoadActive += 1;
    const promise = loadPhotoBatch(ids).catch(() => {
      ids.forEach(id => markPhotoLoadError(id));
    }).finally(() => {
      state.photoLoadActive -= 1;
      ids.forEach(id => state.photoLoadPromises.delete(id));
      drainPhotoLoadQueue();
    });
    ids.forEach(id => state.photoLoadPromises.set(id, promise));
  }
}

function queuePhotoLoad(id) {
  if (!id || state.photoLoadPromises.has(id) || state.photoLoadQueued.has(id)) return;
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item?.photoLoading || !item.photoPath) return;
  state.photoLoadQueued.add(id);
  state.photoLoadQueue.push(id);
  drainPhotoLoadQueue();
}

function retryPhotoLoad(id) {
  const current = state.sightings.find(sighting => sighting.id === id);
  if (!current?.photoPath || current.localOnly) return;
  const retrying = { ...current, image: "", fullImage: "", photoLoading: true, photoError: false, photoRetryCount: (current.photoRetryCount || 0) + 1 };
  state.sightings = state.sightings.map(sighting => sighting.id === id ? retrying : sighting);
  updateRenderedPhoto(retrying, "", true);
  queuePhotoLoad(id);
}

function cameraIconMarkup() {
  return '<svg class="photo-camera-icon" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 10h6l2-3h6l2 3h6v16H5V10Z"></path><circle cx="16" cy="18" r="5"></circle><path d="M25 13h.01"></path></svg>';
}

function observePhotoSlots() {
  if (state.photoObserver) state.photoObserver.disconnect();
  const slots = $$("[data-photo-entry-id]");
  if (!slots.length) return;
  if (!("IntersectionObserver" in window)) {
    slots.slice(0, 12).forEach(slot => queuePhotoLoad(slot.dataset.photoEntryId));
    return;
  }
  state.photoObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      state.photoObserver.unobserve(entry.target);
      queuePhotoLoad(entry.target.dataset.photoEntryId);
    });
  }, { rootMargin: "800px 0px", threshold: 0.01 });
  slots.forEach(slot => state.photoObserver.observe(slot));
}

function setEmptyState(title, message) {
  const canRetry = /(sync|unavailable|offline)/i.test(title);
  $("#entriesEmpty").innerHTML = '<span class="empty-mark">⌁</span><h3>' + escapeHtml(title) + '</h3><p>' + escapeHtml(message) + "</p>" + (canRetry ? '<button class="empty-retry" data-empty-retry type="button">Try again</button>' : "");
}

function updateStats() {
  const species = new Set(state.sightings.map(item => item.species.trim().toLowerCase())).size;
  const places = new Set(state.sightings.map(item => item.location.trim().toLowerCase())).size;
  const photos = state.sightings.filter(item => item.image || item.photoPath).length;
  $("#speciesCount").textContent = species;
  $("#placeCount").textContent = places;
  $("#photoCount").textContent = photos;
  $("#entryCount").textContent = state.sightings.length;
}

function firstDateBySpecies() {
  const dates = new Map();
  state.sightings.forEach(item => {
    const key = item.species.trim().toLowerCase();
    const date = item.date || "";
    if (!dates.has(key) || date < dates.get(key)) dates.set(key, date);
  });
  return dates;
}

function visibleSightings() {
  const query = state.search.trim().toLowerCase();
  const firstDates = firstDateBySpecies();
  const filtered = state.sightings.filter(item => {
    const itemSpecies = item.species.trim().toLowerCase();
    const itemFamily = item.family?.trim() || "__none__";
    const itemYear = item.date?.slice(0, 4) || "__none__";
    const itemLocation = item.location?.trim().toLowerCase() || "__none__";
    const searchText = `${item.species} ${item.scientific} ${item.family} ${item.location} ${item.note}`.toLowerCase();
    const speciesMatch = state.speciesFilter === "all" || itemSpecies === state.speciesFilter;
    const familyMatch = state.familyFilter === "all" || itemFamily === state.familyFilter;
    const yearMatch = state.yearFilter === "all" || itemYear === state.yearFilter;
    const locationMatch = state.locationFilter === "all" || itemLocation === state.locationFilter;
    const firstMatch = !state.firstOnly || firstDates.get(itemSpecies) === item.date;
    return speciesMatch && familyMatch && yearMatch && locationMatch && firstMatch && (!query || searchText.includes(query));
  });
  return filtered.sort((first, second) => {
    if (state.sort === "name-asc") return first.species.localeCompare(second.species, undefined, { sensitivity: "base" });
    const dateCompare = (first.date || "").localeCompare(second.date || "");
    return state.sort === "date-asc" ? dateCompare : -dateCompare;
  });
}

function speciesGroups() {
  const groups = new Map();
  state.sightings.forEach(item => {
    const key = item.species.trim().toLowerCase();
    const group = groups.get(key) || {
      key,
      species: item.species,
      scientific: item.scientific,
      family: item.family,
      count: 0,
      image: "",
      photoLoading: false,
      photoError: false,
      photoEntryId: "",
      photoPath: "",
      latestDate: item.date,
      firstDate: item.date
    };
    group.count += 1;
    if (!group.scientific && item.scientific) group.scientific = item.scientific;
    if (!group.family && item.family) group.family = item.family;
    if (!group.image && item.image) group.image = item.image;
    if (!group.image && item.photoLoading) group.photoLoading = true;
    if (!group.image && item.photoError) group.photoError = true;
    if (!group.photoEntryId && item.photoPath) {
      group.photoEntryId = item.id;
      group.photoPath = item.photoPath;
    }
    if ((item.date || "") > (group.latestDate || "")) group.latestDate = item.date;
    if ((item.date || "") < (group.firstDate || "")) group.firstDate = item.date;
    groups.set(key, group);
  });
  return [...groups.values()].sort((first, second) => first.species.localeCompare(second.species, undefined, { sensitivity: "base" }));
}

function renderObserverProfile() {
  const groups = speciesGroups();
  const groupByKey = new Map(groups.map(group => [group.key, group]));
  const favorites = state.favoriteSpecies.map(key => groupByKey.get(key)).filter(Boolean);
  const available = favorites.length >= MAX_FAVORITE_SPECIES
    ? []
    : groups.filter(group => !state.favoriteSpecies.includes(group.key));
  const fieldDays = new Set(state.sightings.map(item => item.date).filter(Boolean)).size;
  const families = new Set(state.sightings.map(item => item.family?.trim().toLowerCase()).filter(Boolean)).size;
  const places = new Map();
  const familyCounts = new Map();
  state.sightings.forEach(item => {
    const place = item.location?.trim();
    if (place) places.set(place, (places.get(place) || 0) + 1);
    const family = item.family?.trim();
    if (family) familyCounts.set(family, (familyCounts.get(family) || 0) + 1);
  });
  const mostVisited = [...places.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || "—";
  const leadingFamily = [...familyCounts.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || "—";
  const dates = state.sightings.map(item => item.date).filter(Boolean).sort();
  $("#profilePageEntries").textContent = state.sightings.length;
  $("#profilePageSpecies").textContent = groups.length;
  $("#profilePagePlaces").textContent = places.size;
  $("#profilePageDays").textContent = fieldDays;
  $("#profilePagePhotos").textContent = state.sightings.filter(item => item.image || item.photoPath).length;
  $("#profilePageFamilies").textContent = families;
  $("#profilePagePinCount").textContent = `${favorites.length} / ${MAX_FAVORITE_SPECIES}`;
  $("#profilePagePinnedLabel").textContent = favorites.length ? `${favorites.length} pinned / ${MAX_FAVORITE_SPECIES} slots` : "Choose up to four";
  $("#profileLatestEntry").textContent = dates.length ? formatDate(dates[dates.length - 1]) : "—";
  $("#profileEarliestEntry").textContent = dates.length ? formatDate(dates[0]) : "—";
  $("#profileTopPlace").textContent = mostVisited;
  $("#profileTopFamily").textContent = leadingFamily;

  const grid = $("#profileFavoriteGrid");
  grid.innerHTML = favorites.map((group, index) => {
    const photo = group.image
      ? `<img class="profile-favorite-image photo-image-pending" src="${escapeHtml(group.image)}" alt="" loading="lazy" decoding="async" />`
      : photoPlaceholderMarkup(group.photoLoading, group.photoError, group.photoEntryId);
    const countLabel = `${group.count} ${group.count === 1 ? "sighting" : "sightings"}`;
    return `<article class="profile-page-favorite-card" data-profile-species-key="${escapeHtml(group.key)}">
      <button class="profile-page-favorite-main" type="button" data-profile-select="${escapeHtml(group.key)}" aria-label="Show ${escapeHtml(group.species)} sightings">
        <span class="profile-page-favorite-photo"${group.photoLoading ? ` data-photo-entry-id="${escapeHtml(group.photoEntryId)}"` : ""}>${photo}</span>
        <span class="profile-page-favorite-info"><span class="favorite-rank">0${index + 1}</span><strong>${escapeHtml(group.species)}</strong>${group.scientific ? `<em>${escapeHtml(group.scientific)}</em>` : ""}<span>${countLabel}${group.family ? ` · ${escapeHtml(group.family)}` : ""}</span></span>
      </button>
      <button class="profile-page-unpin" type="button" data-unfavorite-key="${escapeHtml(group.key)}" aria-label="Unpin ${escapeHtml(group.species)}">×</button>
    </article>`;
  }).join("");
  $("#profileFavoriteEmpty").hidden = favorites.length > 0;
  favorites.forEach(group => {
    const card = $$(".profile-page-favorite-card", grid).find(item => item.dataset.profileSpeciesKey === group.key);
    const photo = card?.querySelector(".profile-page-favorite-photo");
    if (photo && group.photoEntryId) photo.dataset.photoEntryId = group.photoEntryId;
  });
  $$(".profile-favorite-image", grid).forEach(image => watchRenderedImage(image, image.closest(".profile-page-favorite-photo")));

  const addButton = $("#profileAddButton");
  const picker = $("#profilePicker");
  const pickerGrid = $("#profilePickerGrid");
  const pickerEmpty = $("#profilePickerEmpty");
  const canAdd = favorites.length < MAX_FAVORITE_SPECIES && available.length > 0;
  addButton.disabled = !canAdd;
  addButton.setAttribute("aria-expanded", String(state.profilePickerOpen));
  addButton.textContent = favorites.length >= MAX_FAVORITE_SPECIES
    ? "4 slots full"
    : !groups.length
      ? "No birds yet"
      : available.length
        ? "Pin a bird"
        : "All birds pinned";
  picker.hidden = !state.profilePickerOpen;
  pickerEmpty.textContent = favorites.length >= MAX_FAVORITE_SPECIES
    ? "Remove a pinned bird first to free a slot."
    : "All available birds are already pinned.";
  pickerEmpty.hidden = available.length > 0;
  pickerGrid.innerHTML = available.map(group => {
    const photo = group.image
      ? '<img class="profile-picker-image photo-image-pending" src="' + escapeHtml(group.image) + '" alt="" loading="lazy" decoding="async" />'
      : photoPlaceholderMarkup(group.photoLoading, group.photoError, group.photoEntryId);
    const countLabel = group.count + " " + (group.count === 1 ? "sighting" : "sightings");
    return '<button class="profile-picker-card" type="button" data-profile-pin-key="' + escapeHtml(group.key) + '" aria-label="Pin ' + escapeHtml(group.species) + '">' +
      '<span class="profile-picker-photo"' + (group.photoLoading ? ' data-photo-entry-id="' + escapeHtml(group.photoEntryId) + '"' : "") + ">" + photo + "</span>" +
      '<span class="profile-picker-info"><strong>' + escapeHtml(group.species) + "</strong>" + (group.scientific ? "<em>" + escapeHtml(group.scientific) + "</em>" : "") + "<span>" + countLabel + "</span></span>" +
      '<span class="profile-picker-mark" aria-hidden="true">+</span></button>';
  }).join("");
  available.forEach(group => {
    const card = $$(".profile-picker-card", pickerGrid).find(item => item.dataset.profilePinKey === group.key);
    const photo = card?.querySelector(".profile-picker-photo");
    if (photo && group.photoEntryId) photo.dataset.photoEntryId = group.photoEntryId;
  });
  $$(".profile-picker-image", pickerGrid).forEach(image => watchRenderedImage(image, image.closest(".profile-picker-photo")));
}

function toggleFavoriteSpecies(key) {
  const favorites = [...state.favoriteSpecies];
  const index = favorites.indexOf(key);
  if (index >= 0) {
    favorites.splice(index, 1);
    state.favoriteSpecies = favorites;
    writeFavoriteSpecies(favorites);
    renderEntries();
    showToast("Favorite bird unpinned");
    return;
  }
  if (favorites.length >= MAX_FAVORITE_SPECIES) {
    showToast("Four favorites max — unpin one first");
    return;
  }
  favorites.push(key);
  state.favoriteSpecies = favorites;
  writeFavoriteSpecies(favorites);
  renderEntries();
  showToast("Bird pinned to your profile");
}

function setProfileView(show) {
  if (state.sharedView) return;
  const profilePage = $("#profilePage");
  if (show) state.profileReturnFocus = document.activeElement;
  profilePage.hidden = !show;
  $("#top").hidden = false;
  $("#profileToggle").textContent = show ? "Journal" : "Profile";
  $("#profileToggle").setAttribute("aria-pressed", String(show));
  document.body.classList.toggle("profile-mode", show);
  if (show) {
    renderObserverProfile();
    observePhotoSlots();
    $("#profileBack").focus();
  } else {
    state.profilePickerOpen = false;
    const returnFocus = state.profileReturnFocus;
    state.profileReturnFocus = null;
    if (returnFocus?.focus) returnFocus.focus();
  }
}

function renderSpeciesIndex() {
  const grid = $("#speciesGrid");
  const empty = $("#speciesEmpty");
  const groups = speciesGroups();
  const validFilters = new Set(["all", ...groups.map(group => group.key)]);
  if (!validFilters.has(state.speciesFilter)) state.speciesFilter = "all";

  grid.innerHTML = groups.map(group => {
    const photo = group.image
      ? '<img class="species-image photo-image-pending" src="' + escapeHtml(group.image) + '" alt="" loading="lazy" decoding="async" /><div class="photo-placeholder photo-loading" role="status" aria-label="Loading photo"></div>'
      : photoPlaceholderMarkup(group.photoLoading, group.photoError, group.photoEntryId);
    const countLabel = `${group.count} ${group.count === 1 ? "sighting" : "sightings"}`;
    const isFavorite = state.favoriteSpecies.includes(group.key);
    return `<article class="species-card${state.speciesFilter === group.key ? " active" : ""}" data-species-key="${escapeHtml(group.key)}">
      <button class="species-card-select" type="button" data-species-key="${escapeHtml(group.key)}" aria-pressed="${state.speciesFilter === group.key}">
        <span class="species-card-photo"${group.photoLoading ? ` data-photo-entry-id="${escapeHtml(group.photoEntryId)}"` : ""}>${photo}</span>
        <span class="species-card-info"><strong>${escapeHtml(group.species)}</strong>${group.scientific ? `<em>${escapeHtml(group.scientific)}</em>` : ""}<span>${countLabel}</span></span>
      </button>
      <button class="species-favorite" type="button" data-favorite-key="${escapeHtml(group.key)}" aria-pressed="${isFavorite}" aria-label="${isFavorite ? "Unpin" : "Pin"} ${escapeHtml(group.species)}">${isFavorite ? "★" : "☆"}</button>
    </article>`;
  }).join("");

  groups.forEach(group => {
    const card = $$(".species-card", grid).find(item => item.dataset.speciesKey === group.key);
    const photo = card?.querySelector(".species-card-photo");
    if (photo && group.photoEntryId) photo.dataset.photoEntryId = group.photoEntryId;
  });
  $$(".species-image", grid).forEach(image => watchRenderedImage(image, image.closest(".species-card-photo")));

  empty.hidden = groups.length > 0;
  $("#speciesCollectionCount").textContent = groups.length;
  const collectionBody = $("#speciesCollectionBody");
  const speciesToggle = $("#speciesToggle");
  collectionBody.hidden = !state.speciesExpanded;
  speciesToggle.setAttribute("aria-expanded", String(state.speciesExpanded));
  speciesToggle.textContent = state.speciesExpanded ? "Hide species" : "Show species";
  $("#clearSpeciesFilter").hidden = state.speciesFilter === "all";
}

function renderEntries() {
  const list = $("#entriesList");
  const empty = $("#entriesEmpty");
  renderObserverProfile();
  renderSpeciesIndex();
  renderFamilyFilter();
  renderYearFilter();
  renderLocationFilter();
  $("#firstOnlyButton").classList.toggle("active", state.firstOnly);
  $("#firstOnlyButton").setAttribute("aria-pressed", String(state.firstOnly));
  const items = visibleSightings();

  list.innerHTML = items.map((item, index) => {
    const date = monthLabel(item.date);
    const hasPhoto = Boolean(item.image || item.photoPath || item.photoDataUrl);
    const localTag = item.localOnly ? '<span class="local-tag">ON DEVICE</span>' : (item.pendingPhotoSync ? '<span class="local-tag">PHOTO QUEUED</span>' : "");
    const photo = hasPhoto
      ? '<div class="entry-photo entry-photo-collapsed" data-photo-preload-id="' + escapeHtml(item.id) + '"><button class="photo-expand-button" data-photo-lightbox-id="' + escapeHtml(item.id) + '" type="button" aria-label="Open photo of ' + escapeHtml(item.species) + '">' + cameraIconMarkup() + "<span>Open photo</span></button></div>"
      : state.sharedView
        ? '<div class="entry-photo entry-photo-collapsed"><span class="photo-expand-button is-disabled" role="status">' + cameraIconMarkup() + "<span>No photo</span></span></div>"
        : '<div class="entry-photo entry-photo-collapsed"><button class="photo-expand-button" data-replace-id="' + escapeHtml(item.id) + '" type="button" aria-label="Add photo to ' + escapeHtml(item.species) + '">' + cameraIconMarkup() + "<span>Add photo</span></button></div>";
    return `<article class="entry-card" data-entry-id="${escapeHtml(item.id)}" style="animation-delay:${Math.min(index * 45, 240)}ms">
      <div class="entry-date">${date.day}<span>${date.month}</span></div>
      <div class="entry-details"><div class="entry-species"><h3>${escapeHtml(item.species)}</h3>${item.scientific ? `<em>${escapeHtml(item.scientific)}</em>` : ""}</div><div class="entry-meta"><span>${escapeHtml(item.location)}</span>${item.family ? `<span class="family-tag">${escapeHtml(item.family)}</span>` : ""}${localTag}</div>${item.note ? `<p class="entry-note">“${escapeHtml(item.note)}”</p>` : ""}</div>
      ${photo}
      ${state.sharedView ? "" : `<div class="entry-card-actions"><button class="edit-entry" data-edit-id="${escapeHtml(item.id)}" type="button">Edit</button><button class="delete-entry" data-delete-id="${escapeHtml(item.id)}" type="button" aria-label="Delete ${escapeHtml(item.species)}">×</button></div>`}
    </article>`;
  }).join("");

  $$(".entry-image", list).forEach(image => watchRenderedImage(image, image.closest(".entry-photo")));
  observePhotoSlots();
  observePhotoPreloads();

  empty.hidden = items.length > 0;
  updateStats();
}

function renderFamilyFilter() {
  const select = $("#familyFilter");
  const families = [...new Set(state.sightings.map(item => item.family?.trim()).filter(Boolean))].sort((first, second) => first.localeCompare(second));
  const options = ['<option value="all">All families</option>', ...families.map(family => `<option value="${escapeHtml(family)}">${escapeHtml(family)}</option>`), ...(state.sightings.some(item => !item.family?.trim()) ? ['<option value="__none__">No family</option>'] : [])];
  select.innerHTML = options.join("");
  const validFilters = new Set(["all", ...families, ...(state.sightings.some(item => !item.family?.trim()) ? ["__none__"] : [])]);
  if (!validFilters.has(state.familyFilter)) state.familyFilter = "all";
  select.value = state.familyFilter;
}

function renderYearFilter() {
  const select = $("#yearFilter");
  const years = [...new Set(state.sightings.map(item => item.date?.slice(0, 4)).filter(Boolean))].sort((first, second) => second.localeCompare(first));
  const options = ['<option value="all">All years</option>', ...years.map(year => `<option value="${escapeHtml(year)}">${escapeHtml(year)}</option>`)];
  select.innerHTML = options.join("");
  if (!["all", ...years].includes(state.yearFilter)) state.yearFilter = "all";
  select.value = state.yearFilter;
}

function renderLocationFilter() {
  const select = $("#locationFilter");
  const locations = [...new Map(state.sightings.map(item => {
    const value = item.location?.trim() || "__none__";
    return [value.toLowerCase(), item.location?.trim() || "No location"];
  })).entries()].sort((first, second) => first[1].localeCompare(second[1]));
  const options = ['<option value="all">All locations</option>', ...locations.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`)];
  select.innerHTML = options.join("");
  if (!["all", ...locations.map(([value]) => value)].includes(state.locationFilter)) state.locationFilter = "all";
  select.value = state.locationFilter;
}

async function resolvePhotoForLightbox(item) {
  if (!item?.photoPath || !state.client) return { image: "", fullImage: "" };
  const thumbnailPath = thumbnailPathFor(item.photoPath);
  const thumbnailUrls = await signedPhotoUrls([thumbnailPath]);
  const thumbnail = thumbnailUrls.get(thumbnailPath) || "";
  const originalUrls = await signedPhotoUrls([item.photoPath]);
  const original = originalUrls.get(item.photoPath) || "";
  return resolveRemotePhoto(item, thumbnail, original);
}

async function preloadPhotoBatch(ids) {
  const items = ids
    .map(id => state.sightings.find(sighting => sighting.id === id))
    .filter(item => item?.photoPath && !item.localOnly && !item.image && !state.photoPreloadPromises.has(item.id));
  if (!items.length) return;
  const userId = state.user?.id || "";
  const promise = (async () => {
    const thumbnailPaths = items.map(item => thumbnailPathFor(item.photoPath));
    const thumbnailUrls = await signedPhotoUrls(thumbnailPaths);
    const originalItems = items.filter(item => !thumbnailUrls.has(thumbnailPathFor(item.photoPath)));
    const originalUrls = await signedPhotoUrls(originalItems.map(item => item.photoPath));
    await Promise.all(items.map(async item => {
      const resolved = await resolveRemotePhoto(
        item,
        thumbnailUrls.get(thumbnailPathFor(item.photoPath)) || "",
        originalUrls.get(item.photoPath) || ""
      );
      const current = state.sightings.find(sighting => sighting.id === item.id);
      if (!current || current.photoPath !== item.photoPath || (userId && state.user?.id !== userId)) return;
      if (!resolved.image) {
        const failed = { ...current, image: "", fullImage: "", photoError: true, photoLoading: false, photoRetryCount: (current.photoRetryCount || 0) + 1 };
        state.sightings = state.sightings.map(sighting => sighting.id === item.id ? failed : sighting);
        updateRenderedPhoto(failed, "", false, true);
        return;
      }
      const updated = { ...current, image: resolved.image, fullImage: resolved.fullImage, photoError: false, photoLoading: false, photoRetryCount: 0 };
      state.sightings = state.sightings.map(sighting => sighting.id === item.id ? updated : sighting);
      updateRenderedPhoto(updated, resolved.image);
    }));
  })().finally(() => {
    items.forEach(item => {
      if (state.photoPreloadPromises.get(item.id) === promise) state.photoPreloadPromises.delete(item.id);
    });
  });
  items.forEach(item => state.photoPreloadPromises.set(item.id, promise));
  return promise;
}

function observePhotoPreloads() {
  if (state.photoPreloadObserver) state.photoPreloadObserver.disconnect();
  const slots = $$("[data-photo-preload-id]");
  if (!slots.length) return;
  const preload = slotsToLoad => { void preloadPhotoBatch(slotsToLoad.map(slot => slot.dataset.photoPreloadId)).catch(() => {}); };
  if (!("IntersectionObserver" in window)) {
    preload(slots.slice(0, 8));
    return;
  }
  state.photoPreloadObserver = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.isIntersecting);
    visible.forEach(entry => state.photoPreloadObserver.unobserve(entry.target));
    if (visible.length) preload(visible.map(entry => entry.target));
  }, { rootMargin: "360px 0px", threshold: 0.01 });
  slots.forEach(slot => state.photoPreloadObserver.observe(slot));
}

function showLightboxImage(url, fallbackUrl, requestId, caption) {
  const image = $("#lightboxImage");
  let triedFallback = false;
  image.onload = () => {
    if (requestId === state.lightboxRequestId && !$("#imageLightbox").hidden) {
      $("#lightboxCaption").textContent = caption;
    }
  };
  image.onerror = () => {
    if (requestId !== state.lightboxRequestId || $("#imageLightbox").hidden) return;
    if (fallbackUrl && !triedFallback && fallbackUrl !== url) {
      triedFallback = true;
      image.src = fallbackUrl;
      return;
    }
    image.removeAttribute("src");
    $("#lightboxCaption").textContent = "Photo unavailable — try again";
  };
  image.src = url;
}

async function openLightboxForSighting(id, trigger) {
  const item = state.sightings.find(sighting => sighting.id === id);
  const requestId = ++state.lightboxRequestId;
  state.modalReturnFocus = trigger || document.activeElement;
  const lightboxImage = $("#lightboxImage");
  lightboxImage.onload = null;
  lightboxImage.onerror = null;
  lightboxImage.removeAttribute("src");
  lightboxImage.alt = item?.species || "Photo";
  $("#lightboxCaption").textContent = item?.image ? item.species : "Loading photo…";
  $("#imageLightbox").hidden = false;
  document.body.style.overflow = "hidden";
  $("#closeLightbox").focus();
  if (!item) return;
  if (item.image) {
    showLightboxImage(item.fullImage || item.image, item.fullImage ? item.image : "", requestId, item.species);
    if (item.fullImage || !item.photoPath || state.sharedView) return;
    const originalUrls = await signedPhotoUrls([item.photoPath]);
    const original = originalUrls.get(item.photoPath) || "";
    if (!original || requestId !== state.lightboxRequestId || $("#imageLightbox").hidden) return;
    state.sightings = state.sightings.map(sighting => sighting.id === id ? { ...sighting, fullImage: original } : sighting);
    showLightboxImage(original, item.image, requestId, item.species);
    return;
  }
  if (!item.photoPath) {
    $("#lightboxCaption").textContent = "No photo attached";
    return;
  }
  try {
    const resolved = await resolvePhotoForLightbox(item);
    if (!resolved.image || requestId !== state.lightboxRequestId || $("#imageLightbox").hidden) {
      if (requestId === state.lightboxRequestId && !resolved.image) $("#lightboxCaption").textContent = "Photo unavailable — try again";
      return;
    }
    state.sightings = state.sightings.map(sighting => sighting.id === id
      ? { ...sighting, image: resolved.image, fullImage: resolved.fullImage, photoError: false, photoLoading: false }
      : sighting);
    showLightboxImage(resolved.fullImage || resolved.image, resolved.fullImage ? resolved.image : "", requestId, item.species);
  } catch (error) {
    if (requestId === state.lightboxRequestId) $("#lightboxCaption").textContent = "Photo unavailable — try again";
  }
}

async function openLightbox(image) {
  const requestId = ++state.lightboxRequestId;
  const item = state.sightings.find(sighting => sighting.id === image.dataset.sightingId);
  state.modalReturnFocus = document.activeElement;
  const imageUrl = image.currentSrc || image.src;
  $("#lightboxImage").alt = image.alt;
  $("#imageLightbox").hidden = false;
  document.body.style.overflow = "hidden";
  $("#closeLightbox").focus();
  showLightboxImage(imageUrl, item?.fullImage && item.fullImage !== imageUrl ? item.fullImage : "", requestId, image.alt);
  if (!item || state.sharedView || item.fullImage || !item.photoPath) return;
  const original = await photoUrlForRow({ id: item.id, photo_path: item.photoPath }, readPhotoOverrides());
  if (!original || requestId !== state.lightboxRequestId || $("#imageLightbox").hidden) return;
  state.sightings = state.sightings.map(sighting => sighting.id === item.id ? { ...sighting, fullImage: original } : sighting);
  showLightboxImage(original, imageUrl, requestId, image.alt);
}

function closeLightbox() {
  state.lightboxRequestId += 1;
  $("#imageLightbox").hidden = true;
  $("#lightboxImage").onload = null;
  $("#lightboxImage").onerror = null;
  $("#lightboxImage").removeAttribute("src");
  document.body.style.overflow = "";
  if (state.modalReturnFocus?.focus) state.modalReturnFocus.focus();
  state.modalReturnFocus = null;
}

function showNewSpeciesAlert(item) {
  state.modalReturnFocus = document.activeElement;
  clearTimeout(showToast.timeout);
  $("#toast").classList.remove("visible");
  $("#speciesAlertTitle").textContent = item.species;
  $("#speciesAlertMessage").textContent = item.scientific
    ? `${item.scientific}${item.family ? ` · ${item.family}` : ""}`
    : "First sighting recorded.";
  $("#speciesAlertCount").textContent = new Set(state.sightings.map(sighting => sighting.species.trim().toLowerCase())).size;
  $("#speciesAlert").hidden = false;
  document.body.style.overflow = "hidden";
  $("#closeSpeciesAlert").focus();
}

function closeSpeciesAlert() {
  $("#speciesAlert").hidden = true;
  document.body.style.overflow = "";
  if (state.modalReturnFocus?.focus) state.modalReturnFocus.focus();
  state.modalReturnFocus = null;
}

function safeFileName(value, fallback = "photo.jpg") {
  const name = String(value || fallback).toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  return name || fallback;
}

function thumbnailPathFor(photoPath) {
  const value = String(photoPath || "");
  const slash = value.lastIndexOf("/");
  const dot = value.lastIndexOf(".");
  return dot > slash ? `${value.slice(0, dot)}-thumb.jpg` : `${value}-thumb.jpg`;
}

async function loadOwnerShareToken() {
  if (!state.client || !state.user || state.sharedView) return "";
  try {
    const { data, error } = await withTimeout(
      state.client.from("collection_shares").select("share_token").eq("user_id", state.user.id).maybeSingle(),
      NETWORK_TIMEOUT_MS,
      "Share settings request timed out"
    );
    if (!error) state.ownerShareToken = data?.share_token || "";
  } catch (error) {
    // Sharing is optional; do not block the journal if this request is unavailable.
  }
  return state.ownerShareToken;
}

async function findSightingByClientId(clientId, userId = state.user?.id) {
  if (!clientId || !state.client || !userId) return null;
  const result = await state.client.from("sightings").select(SIGHTING_SELECT).eq("user_id", userId).eq("client_id", clientId).maybeSingle();
  return result.error ? null : result.data;
}

async function insertSighting(payload, clientId, userId = state.user?.id) {
  const insert = await state.client.from("sightings").insert(payload).select(SIGHTING_SELECT).single();
  if (!insert.error) return insert.data;
  if (insert.error.code === "23505" && clientId) {
    const existing = await findSightingByClientId(clientId, userId);
    if (existing) return existing;
  }
  throw insert.error;
}

async function syncSharedPhotoForRow(item, oldSharePhotoPath = item?.sharePhotoPath || "") {
  if (!item || item.localOnly || !state.ownerShareToken || !state.client || !state.user || state.sharedView) return item;
  const publicBucket = state.client.storage.from(config.shareStorageBucket || "field-share-photos");
  if (!item.photoPath) {
    if (oldSharePhotoPath) await publicBucket.remove([oldSharePhotoPath]);
    const update = await state.client.from("sightings").update({ share_photo_path: null }).eq("id", item.id).select(SIGHTING_SELECT).single();
    if (update.error) throw update.error;
    return update.data;
  }

  const fileName = safeFileName(item.photoPath.split("/").pop(), "photo.jpg");
  const publicPath = `${state.user.id}/${state.ownerShareToken}/${item.id}-${fileName}`;
  const privateBucket = state.client.storage.from(config.storageBucket || "field-photos");
  const download = await privateBucket.download(item.photoPath);
  if (download.error) throw download.error;
  const upload = await publicBucket.upload(publicPath, download.data, { upsert: true, contentType: download.data.type || "image/jpeg" });
  if (upload.error) throw upload.error;

  try {
    const update = await state.client.from("sightings").update({ share_photo_path: publicPath }).eq("id", item.id).select(SIGHTING_SELECT).single();
    if (update.error) throw update.error;
    if (oldSharePhotoPath && oldSharePhotoPath !== publicPath) await publicBucket.remove([oldSharePhotoPath]);
    return update.data;
  } catch (error) {
    if (!isServiceUnavailableError(error)) await publicBucket.remove([publicPath]);
    throw error;
  }
}

async function syncMissingSharedPhotos() {
  if (!state.ownerShareToken) return 0;
  const items = state.sightings.filter(sighting => !sighting.localOnly && sighting.photoPath && !sighting.sharePhotoPath && !sighting.pendingPhotoSync);
  const results = await mapWithConcurrency(items, 3, async item => {
    try {
      const sharedRow = await withTimeout(syncSharedPhotoForRow(item), NETWORK_TIMEOUT_MS * 2, "Shared photo sync timed out");
      return { id: item.id, sharePhotoPath: sharedRow.share_photo_path || "", error: false };
    } catch (error) {
      return { id: item.id, sharePhotoPath: "", error: true };
    }
  });
  const updates = new Map(results.filter(result => result.sharePhotoPath).map(result => [result.id, result.sharePhotoPath]));
  if (updates.size) {
    state.sightings = state.sightings.map(item => updates.has(item.id) ? { ...item, sharePhotoPath: updates.get(item.id) } : item);
  }
  return results.filter(result => result.error).length;
}

async function replacePhoto(id, file) {
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item || !file) return;

  if (item.localOnly || !state.client || !state.user || state.offline) {
    let dataUrl;
    try {
      dataUrl = await preparePhotoDataUrl(file);
    } catch (error) {
      showToast("Could not save photo on this device");
      return;
    }
    let persisted = true;
    if (item.localOnly) {
      const rows = readLocalSightings().map(row => row.id === id ? { ...row, photoDataUrl: dataUrl, photoName: file.name } : row);
      persisted = writeLocalSightings(rows);
    } else {
      const overrides = readPhotoOverrides();
      overrides[id] = { dataUrl, photoName: file.name };
      persisted = writePhotoOverrides(overrides);
    }
    state.sightings = state.sightings.map(sighting => sighting.id === id ? { ...sighting, image: dataUrl, photoDataUrl: dataUrl, photoName: file.name, pendingPhotoSync: !item.localOnly, localOnly: item.localOnly } : sighting);
    renderEntries();
    showToast(persisted ? (item.localOnly ? "Photo saved on this device" : "Photo queued on this device") : "Photo changed for this session only");
    return;
  }

  const safeName = safeFileName(file.name);
  const newPath = `${state.user.id}/${randomId()}-${safeName}`;
  const newThumbnailPath = thumbnailPathFor(newPath);
  showToast("Uploading new photo...");

  try {
    const bucket = state.client.storage.from(config.storageBucket || "field-photos");
    const payload = await photoUploadPayload(file);
    const upload = await bucket.upload(newPath, payload, { upsert: false, contentType: payload.type || file.type || "image/jpeg" });
    if (upload.error) throw upload.error;
    try {
      const thumbnail = await photoUploadPayload(file, null, PHOTO_THUMB_MAX_DIMENSION, PHOTO_THUMB_QUALITY);
      await bucket.upload(newThumbnailPath, thumbnail, { upsert: true, contentType: thumbnail.type || "image/jpeg" });
    } catch (thumbnailError) {
      // The full photo is still usable if thumbnail generation fails.
    }

    const update = await state.client.from("sightings").update({ photo_path: newPath }).eq("id", id).select(SIGHTING_SELECT).single();
    if (update.error) throw update.error;

    let updatedItem = await normalizeRow(update.data);
    try {
      if (state.ownerShareToken) updatedItem = await normalizeRow(await syncSharedPhotoForRow(updatedItem, item.sharePhotoPath));
    } catch (shareError) {
      showToast("Photo updated; shared copy is still pending");
    }
    state.sightings = state.sightings.map(sighting => sighting.id === id ? updatedItem : sighting);
    renderEntries();
    let cleanupError = null;
    if (item.photoPath) {
      try {
        cleanupError = (await bucket.remove([item.photoPath, thumbnailPathFor(item.photoPath)]))?.error || null;
      } catch (cleanupFailure) {
        cleanupError = cleanupFailure;
      }
    }
    showToast(cleanupError ? "Photo updated; old file could not be removed" : "Photo updated");
  } catch (error) {
    if (!isServiceUnavailableError(error)) await state.client.storage.from(config.storageBucket || "field-photos").remove([newPath, newThumbnailPath]);
    showToast(error.message || "Could not update photo");
  }
}

function chooseReplacementPhoto(id) {
  if (state.sharedView) return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.style.position = "fixed";
  input.style.left = "-10000px";
  input.style.width = "1px";
  input.style.height = "1px";
  input.style.opacity = "0";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (file) replacePhoto(id, file);
  }, { once: true });
  document.body.append(input);
  input.click();
}

function configureSharedView() {
  if (!state.sharedView) return;
  document.body.classList.add("shared-view");
  $("#journalTitle").textContent = "Shared life list";
  $(".intro-copy").textContent = "A read-only bird collection.";
  $("#entriesTitle").firstChild.nodeValue = "Sightings ";
  $("#authPanel").hidden = true;
  $("#authToggle").hidden = true;
  $("#shareButton").hidden = true;
  $("#revokeShareButton").hidden = true;
  $("#profileToggle").hidden = true;
  $("#profileLaunch").hidden = true;
  $("#sightingForm").hidden = true;
  $(".lookup-block").hidden = true;
}

async function loadSharedSightings() {
  if (!state.client) {
    setConnection("shared list unavailable", "error");
    setEmptyState("Shared list unavailable.", "This collection needs a connection to load.");
    renderEntries();
    return;
  }
  setConnection("loading shared list", "syncing");
  let result;
  try {
    result = await withTimeout(
      state.client.rpc("get_shared_sightings", { p_share_token: state.shareToken }),
      NETWORK_TIMEOUT_MS,
      "Shared list request timed out"
    );
  } catch (requestError) {
    setConnection("shared list unavailable", "error");
    setEmptyState("Couldn’t open this shared list.", requestError.message || "The service did not respond. Try Refresh.");
    renderEntries();
    return;
  }
  const { data, error } = result;
  if (error) {
    setConnection("shared list unavailable", "error");
    setEmptyState("Couldn’t open this shared list.", "The link may be invalid, revoked, or temporarily unavailable.");
    renderEntries();
    return;
  }
  state.sightings = await normalizeRows(data || []);
  setConnection("shared list", "ready");
  setEmptyState("No sightings yet.", "This shared collection has no sightings yet.");
  renderEntries();
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (error) {
    // Use the text-area fallback below.
  }
  const input = document.createElement("textarea");
  input.value = text;
  input.style.position = "fixed";
  input.style.left = "-10000px";
  document.body.append(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  return copied;
}

async function createShareLink() {
  if (!state.client || !state.user || state.offline || state.sharedView) return;
  let { data, error } = await state.client.from("collection_shares").select("share_token").eq("user_id", state.user.id).maybeSingle();
  if (error) {
    showToast(error.message || "Could not open sharing");
    return;
  }
  if (!data) {
    const created = await state.client.from("collection_shares").insert({ user_id: state.user.id }).select("share_token").single();
    data = created.data;
    error = created.error;
    if (error?.code === "23505") {
      const existing = await state.client.from("collection_shares").select("share_token").eq("user_id", state.user.id).maybeSingle();
      data = existing.data;
      error = existing.error;
    }
  }
  if (error || !data?.share_token) {
    showToast(error?.message || "Could not create share link");
    return;
  }
  state.ownerShareToken = data.share_token;
  let photoErrors = 0;
  for (const item of state.sightings.filter(sighting => !sighting.localOnly && sighting.photoPath)) {
    try {
      const sharedRow = await syncSharedPhotoForRow(item);
      const normalized = await normalizeRow(sharedRow);
      state.sightings = state.sightings.map(sighting => sighting.id === item.id ? normalized : sighting);
    } catch (shareError) {
      photoErrors += 1;
    }
  }
  renderAuthPanel();
  renderEntries();
  const url = new URL(window.location.href);
  url.searchParams.set("share", data.share_token);
  url.hash = "";
  const copied = await copyText(url.toString());
  if (copied) showToast(photoErrors ? "Link copied; some photos are still syncing" : "Read-only share link copied");
  else window.prompt("Copy this read-only collection link", url.toString());
}

async function revokeShareLink() {
  if (!state.client || !state.user || state.offline || !state.ownerShareToken) return;
  if (!window.confirm("Revoke this shared life-list link?")) return;
  const { error } = await state.client.from("collection_shares").delete().eq("user_id", state.user.id);
  if (error) {
    showToast(error.message || "Could not revoke sharing");
    return;
  }
  const paths = state.sightings.map(item => item.sharePhotoPath).filter(Boolean);
  let cleanupError = null;
  if (paths.length) cleanupError = (await state.client.storage.from(config.shareStorageBucket || "field-share-photos").remove(paths))?.error || null;
  state.ownerShareToken = "";
  state.sightings = state.sightings.map(item => ({ ...item, sharePhotoPath: "" }));
  renderAuthPanel();
  renderEntries();
  showToast(cleanupError ? "Share link revoked; some shared photos could not be removed" : "Share link revoked");
}

async function importAnonymousSightings() {
  if (!state.user) return;
  const anonymousRows = readLocalSightings(ANONYMOUS_SCOPE);
  const anonymousOverrides = readPhotoOverrides(ANONYMOUS_SCOPE);
  if (!anonymousRows.length && !Object.keys(anonymousOverrides).length) return;
  const userRows = readLocalSightings(state.user.id);
  const userOverrides = readPhotoOverrides(state.user.id);
  const mergedRows = [...anonymousRows, ...userRows].filter((row, index, rows) => rows.findIndex(candidate => (candidate.clientId || candidate.id) === (row.clientId || row.id)) === index);
  if (!writeLocalSightings(mergedRows, state.user.id)) {
    showToast("Could not move device entries into this account");
    return;
  }
  if (!writePhotoOverrides({ ...anonymousOverrides, ...userOverrides }, state.user.id)) {
    showToast("Could not move queued photos into this account");
    return;
  }
  if (!writeLocalSightings([], ANONYMOUS_SCOPE)) {
    showToast("Entries were copied; the device queue could not be cleared");
    return;
  }
  writePhotoOverrides({}, ANONYMOUS_SCOPE);
  state.anonymousImportOffered = true;
  await loadSightings();
  showToast("Device entries are syncing to this account");
}

function localInsertPayload(item, photoPath, userId = state.user.id) {
  return {
    user_id: userId,
    client_id: item.clientId || item.client_id || item.id,
    species: item.species,
    scientific_name: item.scientific || null,
    family_name: item.family || null,
    seen_on: item.date,
    location: item.location,
    notes: item.note || null,
    photo_path: photoPath || null,
    share_photo_path: null
  };
}

async function syncLocalSightings(userId = state.user?.id) {
  const rows = userId ? readLocalSightings(userId) : [];
  if (!rows.length || !state.client || !userId) return { synced: [], error: null };

  const synced = [];
  const remaining = [];
  const bucket = state.client.storage.from(config.storageBucket || "field-photos");

  for (const row of rows) {
    let photoPath = "";
    let thumbnailPath = "";
    try {
      if (row.photoDataUrl) {
        const blob = await dataUrlToBlob(row.photoDataUrl);
        const fileName = safeFileName(row.photoName || "offline-photo.jpg");
        photoPath = `${userId}/${row.clientId || row.id}-${fileName}`;
        const upload = await bucket.upload(photoPath, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
        if (upload.error) throw upload.error;
        thumbnailPath = thumbnailPathFor(photoPath);
        try {
          const thumbnail = await thumbnailUploadPayloadFromDataUrl(row.photoDataUrl);
          await bucket.upload(thumbnailPath, thumbnail, { upsert: true, contentType: thumbnail.type || "image/jpeg" });
        } catch (thumbnailError) {
          thumbnailPath = "";
        }
      }

      const inserted = await insertSighting(localInsertPayload(row, photoPath, userId), row.clientId || row.id, userId);
      let normalized = await normalizeRow(inserted);
      if (state.ownerShareToken && normalized.photoPath) {
        try {
          normalized = await normalizeRow(await syncSharedPhotoForRow(normalized));
        } catch (shareError) {
          // The private sighting is synced; sharing can retry on the next refresh.
        }
      }
      synced.push(normalized);
    } catch (error) {
      if (photoPath && !isServiceUnavailableError(error)) await bucket.remove([photoPath, thumbnailPath].filter(Boolean));
      remaining.push(row, ...rows.slice(rows.indexOf(row) + 1));
      writeLocalSightings(remaining, userId);
      return { synced, error };
    }
  }

  writeLocalSightings(remaining, userId);
  return { synced, error: null };
}

async function syncPhotoOverrides() {
  const overrides = readPhotoOverrides();
  const ids = Object.keys(overrides);
  if (!ids.length || !state.client || !state.user) return null;

  const bucket = state.client.storage.from(config.storageBucket || "field-photos");
  let firstError = null;
  for (const id of ids) {
    const item = state.sightings.find(sighting => sighting.id === id && !sighting.localOnly);
    const override = overrides[id];
    if (!item || !override?.dataUrl) continue;
    let photoPath = "";
    let thumbnailPath = "";
    let databaseUpdated = false;
    try {
      const blob = await dataUrlToBlob(override.dataUrl);
      const fileName = safeFileName(override.photoName || "offline-photo.jpg");
      photoPath = `${state.user.id}/${id}-override-${fileName}`;
      const upload = await bucket.upload(photoPath, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
      if (upload.error) throw upload.error;
      thumbnailPath = thumbnailPathFor(photoPath);
      try {
        const thumbnail = await thumbnailUploadPayloadFromDataUrl(override.dataUrl);
        await bucket.upload(thumbnailPath, thumbnail, { upsert: true, contentType: thumbnail.type || "image/jpeg" });
      } catch (thumbnailError) {
        // The full photo is still usable if thumbnail generation fails.
      }
      const update = await state.client.from("sightings").update({ photo_path: photoPath }).eq("id", id).select(SIGHTING_SELECT).single();
      if (update.error) throw update.error;
      databaseUpdated = true;
      if (item.photoPath) await bucket.remove([item.photoPath, thumbnailPathFor(item.photoPath)]);
      let normalized = await normalizeRow(update.data, overrides);
      if (state.ownerShareToken) {
        const sharedRow = await syncSharedPhotoForRow(normalized, item.sharePhotoPath);
        normalized = await normalizeRow(sharedRow, overrides);
      }
      delete overrides[id];
      state.sightings = state.sightings.map(sighting => sighting.id === id ? normalized : sighting);
    } catch (error) {
      if (photoPath && !databaseUpdated && !isServiceUnavailableError(error)) await bucket.remove([photoPath, thumbnailPath].filter(Boolean));
      firstError ||= error;
    }
  }
  writePhotoOverrides(overrides);
  return firstError;
}

async function completeBackgroundJournalSync(userId, ownerSharePromise) {
  if (!state.client || !state.user || state.user.id !== userId || state.offline) return;
  try {
    const localSync = await syncLocalSightings(userId);
    if (state.user?.id !== userId || state.offline) return;
    state.sightings = [
      ...state.sightings.filter(item => !item.localOnly),
      ...localSync.synced,
      ...localRowsForView()
    ];
    renderEntries();

    const photoSyncError = await syncPhotoOverrides();
    if (state.user?.id !== userId || state.offline) return;
    if (ownerSharePromise) await ownerSharePromise;
    if (state.user?.id !== userId || state.offline) return;
    const sharePhotoErrors = await syncMissingSharedPhotos();
    if (state.user?.id !== userId || state.offline) return;

    if (localSync.synced.length) {
      showToast(`${localSync.synced.length} offline ${localSync.synced.length === 1 ? "sighting" : "sightings"} synced`);
    } else if (localSync.error || photoSyncError || sharePhotoErrors) {
      showToast("Some local changes or shared photos are still queued");
    }
  } catch (error) {
    if (state.user?.id === userId && !state.offline) showToast("Some local changes are still queued");
  }
}

async function fetchJournalPage(userId, offset = 0) {
  if (!state.client || state.user?.id !== userId) return [];
  const result = await withTimeout(
    state.client.from("sightings")
      .select(SIGHTING_SELECT)
      .order("seen_on", { ascending: false })
      .order("created_at", { ascending: false })
      .range(offset, offset + JOURNAL_PAGE_SIZE - 1),
    JOURNAL_TIMEOUT_MS,
    offset ? "Older journal entries timed out" : "Journal request timed out"
  );
  if (result.error) throw result.error;
  return result.data || [];
}

async function loadOlderJournalPages(userId, offset, photoOverrides, ownerSharePromise) {
  let nextOffset = offset;
  let partialError = null;
  try {
    while (nextOffset >= JOURNAL_PAGE_SIZE) {
      const page = await fetchJournalPage(userId, nextOffset);
      if (state.user?.id !== userId || state.offline) return;
      if (!page.length) break;
      const normalized = await normalizeRows(page, photoOverrides, { deferRemotePhotos: true });
      state.sightings = [
        ...state.sightings.filter(item => !item.localOnly),
        ...normalized,
        ...localRowsForView()
      ];
      renderEntries();
      nextOffset += page.length;
      if (page.length < JOURNAL_PAGE_SIZE) break;
    }
  } catch (error) {
    partialError = error;
  }

  if (state.user?.id !== userId || state.offline) return;
  setConnection(partialError ? "partial journal" : "synced", "ready");
  if (partialError) showToast("Recent sightings loaded; older entries could not sync");
  const backgroundSync = completeBackgroundJournalSync(userId, ownerSharePromise);
  state.backgroundSyncPromise = backgroundSync;
  backgroundSync.finally(() => {
    if (state.backgroundSyncPromise === backgroundSync) state.backgroundSyncPromise = null;
  });
}

async function loadSightings() {
  const requestedUserId = state.user?.id || "";
  if (state.journalBackgroundPromise && state.journalBackgroundUserId === requestedUserId) return state.journalBackgroundPromise;
  if (state.loadPromise) {
    if (state.loadUserId === requestedUserId) return state.loadPromise;
    await state.loadPromise;
  }
  if ((state.user?.id || "") !== requestedUserId) return loadSightings();
  const run = loadSightingsInternal(requestedUserId);
  state.loadPromise = run;
  state.loadUserId = requestedUserId;
  try {
    return await run;
  } finally {
    if (state.loadPromise === run) {
      state.loadPromise = null;
      state.loadUserId = "";
    }
  }
}

async function loadSightingsInternal(userId) {
  if (!state.client || !state.user) {
    state.sightings = localRowsForView();
    state.speciesFilter = "all";
    state.familyFilter = "all";
    setConnection(state.sightings.length ? "local journal" : "offline journal", "offline");
    setEmptyState("No sightings yet.", state.sightings.length ? "Your unsynced sightings are saved on this device." : "Add a sighting now; it will stay here until Supabase is connected.");
    renderEntries();
    return;
  }

  if (state.user.id !== userId) return;
  const ownerSharePromise = loadOwnerShareToken();
  setConnection("syncing journal", "syncing");
  let data;
  try {
    data = await fetchJournalPage(userId);
  } catch (requestError) {
    state.offline = true;
    state.sightings = localRowsForView();
    setConnection("journal unavailable", "error");
    setEmptyState("Couldn’t sync the journal.", requestError.message || "The service did not respond. Check your connection and try Refresh.");
    renderAuthPanel();
    renderEntries();
    showToast("Journal request timed out — working locally");
    return;
  }
  if (state.user?.id !== userId) return;

  state.offline = false;
  const photoOverrides = readPhotoOverrides();
  state.sightings = [
    ...(await normalizeRows(data, photoOverrides, { deferRemotePhotos: true })),
    ...localRowsForView()
  ];
  if (state.user?.id !== userId) return;
  setConnection("synced", "ready");
  renderAuthPanel();
  renderEntries();
  const backgroundJournal = loadOlderJournalPages(userId, data.length, photoOverrides, ownerSharePromise);
  state.journalBackgroundPromise = backgroundJournal;
  state.journalBackgroundUserId = userId;
  backgroundJournal.finally(() => {
    if (state.journalBackgroundPromise === backgroundJournal) {
      state.journalBackgroundPromise = null;
      state.journalBackgroundUserId = "";
    }
  });
}

function renderAuthPanel() {
  if (state.sharedView) {
    $("#authPanel").hidden = true;
    $("#authToggle").hidden = true;
    $("#shareButton").hidden = true;
    $("#revokeShareButton").hidden = true;
    $("#importLocalButton").hidden = true;
    return;
  }
  const signedIn = Boolean(state.user);
  const configured = isConfigured();
  const creatingAccount = state.authMode === "signup";
  const anonymousCount = signedIn ? anonymousPendingCount() : 0;
  const offlineMessage = "Sightings are being saved on this device until the service is available.";
  $("#authHeading").textContent = signedIn ? (state.offline ? "Your journal is working offline" : "Your journal is synced") : (configured && !state.offline ? (creatingAccount ? "Create your journal account" : "Sign in with email + password") : "Offline journal");
  $("#authMessage").textContent = signedIn ? (state.offline ? offlineMessage : state.user.email) : (configured && !state.offline ? (creatingAccount ? "Choose an email and password to keep your sightings private." : "Sign in to sync this journal across devices.") : offlineMessage);
  $("#authForm").hidden = signedIn || !configured || state.offline;
  $("#signoutButton").hidden = !signedIn;
  $("#authPassword").autocomplete = creatingAccount ? "new-password" : "current-password";
  $("#authSubmit").innerHTML = creatingAccount ? "Create account <span>↗</span>" : "Sign in <span>↗</span>";
  $("#authModeToggle").textContent = creatingAccount ? "Already have an account? Sign in" : "Need an account? Create one";
  $("#importLocalButton").hidden = !anonymousCount;
  $("#importLocalButton").textContent = `Sync ${anonymousCount} on-device ${anonymousCount === 1 ? "entry" : "entries"}`;
  $("#authToggle").textContent = signedIn ? (state.offline ? "Offline" : "Signed in") : (configured && !state.offline ? "Sign in to sync" : "Offline journal");
  $("#authToggle").hidden = false;
  $("#shareButton").hidden = !(signedIn && !state.offline);
  $("#revokeShareButton").hidden = !(signedIn && !state.offline && state.ownerShareToken);
}

function applySession(session) {
  const nextUser = session?.user || null;
  if (!nextUser || nextUser.id !== state.user?.id) {
    state.ownerShareToken = "";
    state.anonymousImportOffered = false;
    state.journalBackgroundPromise = null;
    state.journalBackgroundUserId = "";
    state.photoPreloadObserver?.disconnect();
    state.photoPreloadPromises.clear();
    state.speciesFilter = "all";
    state.familyFilter = "all";
    state.yearFilter = "all";
    state.locationFilter = "all";
    state.firstOnly = false;
    state.search = "";
  }
  state.user = nextUser;
  state.favoriteSpecies = readFavoriteSpecies();
  renderAuthPanel();
  if (state.user) {
    if (!state.anonymousImportOffered && anonymousPendingCount()) {
      state.anonymousImportOffered = true;
      $("#authPanel").hidden = false;
      showToast("On-device entries are waiting; choose whether to sync them");
    }
    setConnection("synced", "ready");
    loadSightings();
  } else {
    state.offline = false;
    setConnection(isConfigured() ? "sign in to sync" : "offline journal", isConfigured() ? "" : "offline");
    state.sightings = localRowsForView();
    state.speciesFilter = "all";
    state.familyFilter = "all";
    setEmptyState("No sightings yet.", state.sightings.length ? "Your unsynced sightings are saved on this device." : "Add a sighting now; it will stay here until Supabase is connected.");
    renderEntries();
  }
}

async function initSupabase() {
  if (state.sharedView) {
    configureSharedView();
    state.sightings = [];
    renderAuthPanel();
    if (!isConfigured()) {
      setConnection("shared list unavailable", "error");
      setEmptyState("Shared list unavailable.", "This collection needs Supabase to load.");
      renderEntries();
      return;
    }
    if (!window.supabase?.createClient) {
      setConnection("shared list unavailable", "error");
      setEmptyState("Shared list unavailable.", "The service library is unavailable right now.");
      renderEntries();
      return;
    }
    try {
      state.client = window.supabase.createClient(String(config.supabaseUrl).trim(), String(config.supabaseAnonKey).trim(), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    } catch (error) {
      setConnection("shared list unavailable", "error");
      setEmptyState("Shared list unavailable.", "Supabase could not be opened.");
      renderEntries();
      return;
    }
    await loadSharedSightings();
    return;
  }

  state.sightings = localRowsForView();
  renderAuthPanel();
  if (!isConfigured()) {
    state.offline = true;
    setConnection("offline journal", "offline");
    setEmptyState("No sightings yet.", state.sightings.length ? "Your unsynced sightings are saved on this device." : "Add a sighting now; it will stay here until Supabase is connected.");
    renderAuthPanel();
    renderEntries();
    return;
  }
  if (!window.supabase?.createClient) {
    state.offline = true;
    setConnection("offline journal", "offline");
    setEmptyState("Working offline.", "The service library is unavailable. Your sightings will stay on this device.");
    renderAuthPanel();
    renderEntries();
    return;
  }

  try {
    state.client = window.supabase.createClient(String(config.supabaseUrl).trim(), String(config.supabaseAnonKey).trim(), { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  } catch (error) {
    state.offline = true;
    setConnection("offline journal", "offline");
    setEmptyState("Working offline.", "Supabase could not be opened. Your sightings will stay on this device.");
    renderAuthPanel();
    renderEntries();
    return;
  }
  state.client.auth.onAuthStateChange((_event, session) => { window.setTimeout(() => applySession(session), 0); });
  const { data, error } = await state.client.auth.getSession();
  if (error) {
    state.offline = true;
    state.sightings = localRowsForView();
    setConnection("offline journal", "offline");
    setEmptyState("Working offline.", "Sign-in is unavailable right now. Your sightings will stay on this device.");
    renderAuthPanel();
    renderEntries();
    showToast("Service unavailable — working locally");
    return;
  }
  state.offline = false;
  applySession(data.session);
}

async function retryConnection() {
  if (state.sharedView) {
    await loadSharedSightings();
    return;
  }
  if (!state.offline) {
    await loadSightings();
    return;
  }
  if (!isConfigured()) {
    showToast("Supabase is not configured yet");
    return;
  }
  if (!state.client) {
    await initSupabase();
    return;
  }
  const { data, error } = await state.client.auth.getSession();
  if (error) {
    showToast("Service is still unavailable");
    return;
  }
  state.offline = false;
  applySession(data.session);
}

function openAuthPanel() {
  $("#authPanel").hidden = !$("#authPanel").hidden;
  if (!$("#authPanel").hidden && !state.user && isConfigured() && !state.offline) $("#authEmail").focus();
}

function showToast(message) {
  if (!$("#speciesAlert").hidden) return;
  $("#toastMessage").textContent = message;
  $("#toast").classList.add("visible");
  clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => $("#toast").classList.remove("visible"), 3300);
}

function lookupItem(item) {
  const family = item.ancestors?.find(ancestor => ancestor.rank === "family");
  return {
    id: item.id || "",
    ancestorIds: item.ancestor_ids || [],
    common: item.preferred_common_name || item.name || "Unnamed taxon",
    scientific: item.name || "",
    family: family?.name || "",
    sourcePhoto: item.default_photo?.medium_url || ""
  };
}

function suggestionMarkup(items) {
  return items.slice(0, 8).map(item => { const secondary = [item.scientific, item.family].filter(Boolean).join(" · "); return `<button class="suggestion-item" type="button" data-id="${escapeHtml(item.id)}" data-common="${escapeHtml(item.common)}" data-scientific="${escapeHtml(item.scientific)}" data-family="${escapeHtml(item.family)}"><strong>${escapeHtml(item.common)}</strong><small><i>${escapeHtml(secondary)}</i></small></button>`; }).join("");
}

async function searchWebTaxa(query) {
  if (state.lookupController) state.lookupController.abort();
  state.lookupController = new AbortController();
  const endpoint = new URL(config.lookupEndpoint || "https://api.inaturalist.org/v1/taxa");
  endpoint.searchParams.set("q", query);
  endpoint.searchParams.set("rank", "species");
  endpoint.searchParams.set("per_page", "8");
  endpoint.searchParams.set("locale", "en");
  const response = await fetch(endpoint, { signal: state.lookupController.signal, headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Lookup returned ${response.status}`);
  const payload = await response.json();
  return (payload.results || []).map(lookupItem).filter(item => item.scientific);
}

function taxonFromPayload(payload) {
  if (Array.isArray(payload?.results)) return payload.results[0] || null;
  return payload?.taxon || payload || null;
}

function familyFromAncestors(ancestors = []) {
  return ancestors.find(ancestor => ancestor.rank === "family" || ancestor.rank_level === 30)?.name || "";
}

async function enrichTaxon(item) {
  if (item.family || !item.id) return item;
  const base = (config.lookupEndpoint || "https://api.inaturalist.org/v1/taxa").replace(/\/$/, "");
  try {
    const detailResponse = await fetch(`${base}/${encodeURIComponent(item.id)}`, { headers: { Accept: "application/json" } });
    if (!detailResponse.ok) return item;
    const detail = taxonFromPayload(await detailResponse.json());
    let family = familyFromAncestors(detail?.ancestors);

    if (!family) {
      const rawAncestorIds = detail?.ancestor_ids || item.ancestorIds || [];
      const ancestorIds = Array.isArray(rawAncestorIds) ? rawAncestorIds : String(rawAncestorIds).split(",").filter(Boolean);
      if (ancestorIds.length) {
        const ancestorsResponse = await fetch(`${base}/${ancestorIds.join(",")}`, { headers: { Accept: "application/json" } });
        if (ancestorsResponse.ok) {
          const ancestorsPayload = await ancestorsResponse.json();
          const ancestors = Array.isArray(ancestorsPayload?.results) ? ancestorsPayload.results : [];
          family = familyFromAncestors(ancestors);
        }
      }
    }
    return { ...item, family };
  } catch (error) {
    return item;
  }
}

function selectTaxon(item, onSelect) {
  onSelect(item);
  enrichTaxon(item).then(enriched => {
    if (enriched.family && enriched.family !== item.family) onSelect(enriched);
  });
}

function renderLookupResult(item) {
  const detail = item.family ? `${item.family} · found online` : "Family not returned";
  $("#lookupResult").innerHTML = `<div class="result-common">${escapeHtml(item.common)}</div><div class="result-scientific">${escapeHtml(item.scientific)}</div><div class="result-detail">${escapeHtml(detail)}</div><button class="result-action" type="button" data-use-lookup="${escapeHtml(item.common)}" data-scientific="${escapeHtml(item.scientific)}" data-family="${escapeHtml(item.family)}" data-id="${escapeHtml(item.id)}">Use in form</button>`;
}

function showLookupState(message, className = "") {
  $("#lookupResult").innerHTML = `<span class="${className}">${escapeHtml(message)}</span>`;
}

function isServiceUnavailableError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return error?.status >= 500 || /failed to fetch|network|offline|timeout|unavailable|cors|load failed/.test(message);
}

function scheduleLookup(input, suggestions, onSelect) {
  const query = input.value.trim();
  window.clearTimeout(state.lookupTimer);
  suggestions.hidden = true;
  if (query.length < 2) return;
  state.lookupTimer = window.setTimeout(async () => {
    if (suggestions === $("#lookupSuggestions")) {
      $("#lookupSpinner").hidden = false;
      showLookupState("searching the web...");
    }
    try {
      const items = await searchWebTaxa(query);
      if (suggestions === $("#lookupSuggestions")) $("#lookupSpinner").hidden = true;
      if (!items.length) {
        if (suggestions === $("#lookupSuggestions")) showLookupState("No matches found online.");
        return;
      }
      suggestions.innerHTML = suggestionMarkup(items);
      suggestions.hidden = false;
      suggestions.onclick = event => {
        const button = event.target.closest("[data-common]");
        if (!button) return;
        suggestions.hidden = true;
        const item = { id: button.dataset.id, common: button.dataset.common, scientific: button.dataset.scientific, family: button.dataset.family };
        selectTaxon(item, onSelect);
      };
    } catch (error) {
      if (error.name === "AbortError") return;
      if (suggestions === $("#lookupSuggestions")) {
        $("#lookupSpinner").hidden = true;
        showLookupState("Lookup unavailable right now.", "lookup-error");
      }
    }
  }, 350);
}

function fillEntryFromLookup(item) {
  $("#birdName").value = item.common;
  $("#scientificName").value = item.scientific;
  $("#familyName").value = item.family || "";
  $("#familyName").placeholder = item.family ? "Family" : "Family not returned";
  $("#familyName").title = item.family ? `Family returned by iNaturalist: ${item.family}` : "iNaturalist did not return a family for this taxon.";
  $("#formSuggestions").hidden = true;
  $("#birdName").focus();
}

function beginEdit(id) {
  if (state.sharedView) return;
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item) return;
  if (!item.localOnly && (!state.client || !state.user || state.offline)) {
    showToast("Connect to Supabase before editing a synced entry");
    return;
  }
  state.editingId = id;
  $("#birdName").value = item.species || "";
  $("#scientificName").value = item.scientific || "";
  $("#seenDate").value = item.date || "";
  $("#location").value = item.location || "";
  $("#familyName").value = item.family || "";
  $("#fieldNote").value = item.note || "";
  $("#formDateLabel").textContent = formatDate(item.date).toUpperCase();
  $("#formModeLabel").textContent = "EDIT SIGHTING";
  $("#formHeading").textContent = "Edit sighting";
  $("#sightingForm .save-button").textContent = "Update sighting";
  $("#cancelEdit").hidden = false;
  $("#photoInput").value = "";
  $("#photoPreview").hidden = true;
  state.photoFile = null;
  state.previewDataUrl = "";
  state.photoDataPromise = null;
  $("#sightingForm").scrollIntoView({ behavior: "smooth", block: "start" });
  $("#birdName").focus();
}

async function handleEdit(data, id, saveButton) {
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item) return;
  const values = {
    species: String(data.get("birdName") || "").trim(),
    scientific: String(data.get("scientificName") || "").trim(),
    date: String(data.get("seenDate") || ""),
    location: String(data.get("location") || "").trim(),
    family: String(data.get("familyName") || "").trim(),
    note: String(data.get("fieldNote") || "").trim()
  };
  saveButton.disabled = true;
  saveButton.textContent = "Updating...";
  try {
    if (item.localOnly) {
      const rows = readLocalSightings().map(row => row.id === id ? { ...row, ...values } : row);
      if (!writeLocalSightings(rows)) throw new Error("Could not save the edited entry on this device");
      const updatedRow = rows.find(row => row.id === id);
      state.sightings = state.sightings.map(sighting => sighting.id === id ? normalizeLocalRow(updatedRow) : sighting);
      renderEntries();
      resetForm();
      showToast("Entry updated on this device");
      return;
    }

    if (!state.client || !state.user || state.offline) throw new Error("Connect to Supabase before editing a synced entry");
    const update = await state.client.from("sightings").update({
      species: values.species,
      scientific_name: values.scientific || null,
      family_name: values.family || null,
      seen_on: values.date,
      location: values.location,
      notes: values.note || null
    }).eq("id", id).select(SIGHTING_SELECT).single();
    if (update.error) throw update.error;
    const updatedItem = await normalizeRow(update.data);
    state.sightings = state.sightings.map(sighting => sighting.id === id ? updatedItem : sighting);
    renderEntries();
    resetForm();
    showToast("Entry updated");
  } catch (error) {
    showToast(error.message || "Could not update entry");
  } finally {
    saveButton.disabled = false;
    if (state.editingId === id) saveButton.textContent = "Update sighting";
  }
}

async function saveLocalSighting(data, message = "Saved on this device", clientId = randomId()) {
  const species = String(data.get("birdName") || "").trim();
  const speciesKey = species.toLowerCase();
  const isNewSpecies = !state.sightings.some(item => item.species.trim().toLowerCase() === speciesKey);
  let photoDataUrl = state.previewDataUrl;
  if (!photoDataUrl && state.photoDataPromise) {
    try {
      photoDataUrl = await state.photoDataPromise;
    } catch (error) {
      photoDataUrl = "";
    }
  }
  const local = {
    id: `local-${clientId}`,
    clientId,
    species,
    scientific: String(data.get("scientificName") || "").trim(),
    family: String(data.get("familyName") || "").trim(),
    date: String(data.get("seenDate") || ""),
    location: String(data.get("location") || "").trim(),
    note: String(data.get("fieldNote") || "").trim(),
    photoDataUrl: photoDataUrl || "",
    photoName: state.photoFile?.name || "offline-photo.jpg",
    createdAt: new Date().toISOString()
  };
  const rows = readLocalSightings();
  let storedRow = local;
  let persisted = writeLocalSightings([local, ...rows]);
  if (!persisted && local.photoDataUrl) {
    storedRow = { ...local, photoDataUrl: "" };
    persisted = writeLocalSightings([storedRow, ...rows]);
  }

  const item = normalizeLocalRow(storedRow);
  state.sightings.unshift(item);
  state.speciesFilter = "all";
  state.familyFilter = "all";
  renderEntries();
  resetForm();
  if (isNewSpecies) showNewSpeciesAlert(item);
  else showToast(persisted ? message : "Saved for this session only");
  return { item, persisted };
}

async function handleAdd(event) {
  event.preventDefault();
  if (state.sharedView) return;
  const form = event.currentTarget;
  const data = new FormData(form);
  const saveButton = form.querySelector(".save-button");
  if (state.editingId) {
    await handleEdit(data, state.editingId, saveButton);
    return;
  }
  if (!state.client || !state.user || state.offline) {
    saveButton.disabled = true;
    saveButton.innerHTML = "Saving locally...";
    try {
      await saveLocalSighting(data, state.offline ? "Saved locally — it will sync later" : "Saved on this device");
    } catch (error) {
      showToast(error.message || "Could not save locally");
    } finally {
      saveButton.disabled = false;
      saveButton.innerHTML = "Save sighting <span>↗</span>";
    }
    return;
  }

  const species = String(data.get("birdName") || "").trim();
  const speciesKey = species.toLowerCase();
  const isNewSpecies = !state.sightings.some(item => item.species.trim().toLowerCase() === speciesKey);
  let photoPath = "";
  let thumbnailPath = "";
  const clientId = randomId();
  saveButton.disabled = true;
  saveButton.innerHTML = "Saving...";

  try {
    if (state.photoFile) {
      const fileName = safeFileName(state.photoFile.name);
      photoPath = `${state.user.id}/${clientId}-${fileName}`;
      const payload = await photoUploadPayload(state.photoFile, state.photoDataPromise);
      const upload = await state.client.storage.from(config.storageBucket || "field-photos").upload(photoPath, payload, { upsert: true, contentType: payload.type || state.photoFile.type || "image/jpeg" });
      if (upload.error) throw upload.error;
      thumbnailPath = thumbnailPathFor(photoPath);
      try {
        const thumbnail = await photoUploadPayload(state.photoFile, null, PHOTO_THUMB_MAX_DIMENSION, PHOTO_THUMB_QUALITY);
        await state.client.storage.from(config.storageBucket || "field-photos").upload(thumbnailPath, thumbnail, { upsert: true, contentType: thumbnail.type || "image/jpeg" });
      } catch (thumbnailError) {
        // The full photo is still usable if thumbnail generation fails.
      }
    }

    const inserted = await insertSighting({ user_id: state.user.id, client_id: clientId, species, scientific_name: String(data.get("scientificName") || "").trim() || null, family_name: String(data.get("familyName") || "").trim() || null, seen_on: String(data.get("seenDate")), location: String(data.get("location") || "").trim(), notes: String(data.get("fieldNote") || "").trim() || null, photo_path: photoPath || null, share_photo_path: null }, clientId, state.user.id);
    let savedItem = await normalizeRow(inserted);
    let sharePhotoError = null;
    if (state.ownerShareToken && savedItem.photoPath) {
      try {
        savedItem = await normalizeRow(await syncSharedPhotoForRow(savedItem));
      } catch (shareError) {
        sharePhotoError = shareError;
      }
    }
    state.sightings.unshift(savedItem);
    state.speciesFilter = "all";
    state.familyFilter = "all";
    renderEntries();
    resetForm();
    if (isNewSpecies) showNewSpeciesAlert(savedItem);
    else showToast(sharePhotoError ? `${species} saved; shared photo is pending` : `${species} saved to your notebook`);
  } catch (error) {
    const unavailable = isServiceUnavailableError(error);
    if (photoPath && !unavailable) await state.client.storage.from(config.storageBucket || "field-photos").remove([photoPath, thumbnailPath].filter(Boolean));
    if (unavailable) {
      state.offline = true;
      setConnection("offline journal", "offline");
      renderAuthPanel();
      try {
        await saveLocalSighting(data, "Service unavailable — saved locally", clientId);
      } catch (localError) {
        showToast(localError.message || "Could not save locally");
      }
    } else {
      showToast(error.message || "Could not save sighting");
    }
  } finally {
    saveButton.disabled = false;
    saveButton.innerHTML = "Save sighting <span>↗</span>";
  }
}

function resetForm() {
  $("#sightingForm").reset();
  state.editingId = "";
  const today = new Date();
  const localMonth = String(today.getMonth() + 1).padStart(2, "0");
  const localDay = String(today.getDate()).padStart(2, "0");
  $("#seenDate").value = `${today.getFullYear()}-${localMonth}-${localDay}`;
  $("#formDateLabel").textContent = formatDate($("#seenDate").value).toUpperCase();
  $("#formModeLabel").textContent = "ADD SIGHTING";
  $("#formHeading").textContent = "New sighting";
  $("#sightingForm .save-button").textContent = "Save sighting";
  $("#cancelEdit").hidden = true;
  $("#familyName").placeholder = "Filled from lookup";
  $("#familyName").title = "Family is filled from the iNaturalist lookup when available.";
  $("#photoPreview").hidden = true;
  $("#previewImage").removeAttribute("src");
  state.photoFile = null;
  state.previewDataUrl = "";
  state.photoDataPromise = null;
}

async function deleteSighting(id) {
  if (state.sharedView) return;
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item) return;
  if (item.localOnly) {
    writeLocalSightings(readLocalSightings().filter(row => row.id !== id));
    state.sightings = state.sightings.filter(sighting => sighting.id !== id);
    renderEntries();
    showToast("Local entry removed");
    return;
  }
  if (!state.client || !state.user || state.offline) {
    showToast("Connect to Supabase before removing a synced entry");
    return;
  }
  const { error } = await state.client.from("sightings").delete().eq("id", id);
  if (error) { showToast(error.message); return; }
  if (item.photoPath) await state.client.storage.from(config.storageBucket || "field-photos").remove([item.photoPath, thumbnailPathFor(item.photoPath)]);
  if (item.sharePhotoPath) await state.client.storage.from(config.shareStorageBucket || "field-share-photos").remove([item.sharePhotoPath]);
  const overrides = readPhotoOverrides();
  if (overrides[id]) {
    delete overrides[id];
    writePhotoOverrides(overrides);
  }
  state.sightings = state.sightings.filter(sighting => sighting.id !== id);
  renderEntries();
  showToast("Entry removed from your notebook");
}

function exportRows() {
  return state.sightings.map(item => ({
    species: item.species,
    scientific: item.scientific || "",
    family: item.family || "",
    date: item.date || "",
    location: item.location || "",
    note: item.note || "",
    createdAt: item.createdAt || ""
  }));
}

function downloadFile(fileName, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function exportJson() {
  if (state.sharedView) return;
  const payload = { version: 1, exportedAt: new Date().toISOString(), sightings: exportRows() };
  downloadFile(`flockbook-life-list-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2), "application/json");
  showToast(`${state.sightings.length} sightings exported`);
}

function csvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function exportCsv() {
  if (state.sharedView) return;
  const headers = ["species", "scientific", "family", "date", "location", "note", "createdAt"];
  const csv = [headers, ...exportRows().map(row => headers.map(header => row[header]))]
    .map(row => row.map(csvCell).join(","))
    .join("\r\n");
  downloadFile(`flockbook-life-list-${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv;charset=utf-8");
  showToast(`${state.sightings.length} sightings exported`);
}

async function importJson(file) {
  if (state.sharedView || !file) return;
  try {
    const payload = JSON.parse(await file.text());
    const sourceRows = Array.isArray(payload) ? payload : payload?.sightings;
    if (!Array.isArray(sourceRows)) throw new Error("The file does not contain a sightings list");
    const importedRows = sourceRows.map(row => ({
      id: `local-${randomId()}`,
      clientId: randomId(),
      species: String(row?.species || "").trim(),
      scientific: String(row?.scientific || row?.scientific_name || "").trim(),
      family: String(row?.family || row?.family_name || "").trim(),
      date: String(row?.date || row?.seen_on || "").trim(),
      location: String(row?.location || "").trim(),
      note: String(row?.note || row?.notes || "").trim(),
      photoDataUrl: "",
      photoName: "",
      createdAt: String(row?.createdAt || row?.created_at || new Date().toISOString())
    })).filter(row => row.species && row.date && row.location);
    if (!importedRows.length) throw new Error("No valid sightings were found");
    const scope = storageScope();
    const existingRows = readLocalSightings(scope);
    if (!writeLocalSightings([...importedRows, ...existingRows], scope)) throw new Error("Could not save imported sightings on this device");
    const localItems = importedRows.map(normalizeLocalRow);
    state.sightings.unshift(...localItems);
    renderEntries();
    if (state.client && state.user && !state.offline) await loadSightings();
    else showToast(`${importedRows.length} sightings imported on this device`);
  } catch (error) {
    showToast(error.message || "Could not import JSON");
  } finally {
    $("#importInput").value = "";
  }
}

function init() {
  applyTheme();
  configureSharedView();
  resetForm();
  renderEntries();

  $("#themeToggle").addEventListener("click", toggleTheme);
  $("#authToggle").addEventListener("click", openAuthPanel);
  $("#shareButton").addEventListener("click", createShareLink);
  $("#revokeShareButton").addEventListener("click", revokeShareLink);
  $("#importLocalButton").addEventListener("click", importAnonymousSightings);
  $("#authForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.client || state.offline) { showToast("Service unavailable — working locally"); return; }
    const email = $("#authEmail").value.trim();
    const password = $("#authPassword").value;
    try {
      const result = state.authMode === "signup"
        ? await state.client.auth.signUp({ email, password })
        : await state.client.auth.signInWithPassword({ email, password });
      if (result.error) { showToast(result.error.message); return; }
      if (state.authMode === "signup" && !result.data.session) {
        $("#authMessage").textContent = "Account created. Check your email to confirm it, then sign in.";
        showToast("Account created — check your email");
      } else {
        showToast("Signed in to your notebook");
      }
    } catch (error) {
      if (isServiceUnavailableError(error)) {
        state.offline = true;
        setConnection("offline journal", "offline");
        renderAuthPanel();
      }
      showToast(error.message || "Could not connect to Supabase");
    }
  });
  $("#authModeToggle").addEventListener("click", () => { state.authMode = state.authMode === "signin" ? "signup" : "signin"; renderAuthPanel(); });
  $("#signoutButton").addEventListener("click", async () => {
    const { error } = await state.client.auth.signOut();
    if (error) showToast(error.message);
    else { $("#authPanel").hidden = true; showToast("Signed out"); }
  });

  $("#lookupInput").addEventListener("input", event => scheduleLookup(event.currentTarget, $("#lookupSuggestions"), renderLookupResult));
  $("#birdName").addEventListener("input", event => scheduleLookup(event.currentTarget, $("#formSuggestions"), fillEntryFromLookup));
  $("#lookupResult").addEventListener("click", event => {
    const button = event.target.closest("[data-use-lookup]");
    if (button) selectTaxon({ id: button.dataset.id, common: button.dataset.useLookup, scientific: button.dataset.scientific, family: button.dataset.family }, fillEntryFromLookup);
  });
  $("#photoInput").addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (!file) return;
    state.photoFile = file;
    state.photoDataPromise = preparePhotoDataUrl(file);
    state.photoDataPromise.then(dataUrl => {
      if (state.photoFile !== file) return;
      state.previewDataUrl = dataUrl;
      $("#previewImage").src = state.previewDataUrl;
      $("#photoPreview").hidden = false;
    }).catch(() => showToast("Could not preview photo"));
  });
  $("#removePhoto").addEventListener("click", () => { $("#photoInput").value = ""; $("#photoPreview").hidden = true; state.photoFile = null; state.previewDataUrl = ""; state.photoDataPromise = null; });
  $("#seenDate").addEventListener("change", event => {
    if (event.currentTarget.value) $("#formDateLabel").textContent = formatDate(event.currentTarget.value).toUpperCase();
  });
  $("#cancelEdit").addEventListener("click", resetForm);
  $("#sightingForm").addEventListener("submit", handleAdd);
  $("#refreshButton").addEventListener("click", retryConnection);
  $("#entriesEmpty").addEventListener("click", event => {
    if (event.target.closest("[data-empty-retry]")) retryConnection();
  });
  $("#profileToggle").addEventListener("click", () => setProfileView($("#profilePage").hidden));
  $("#profileLaunch").addEventListener("click", () => setProfileView(true));
  $("#profileBack").addEventListener("click", () => setProfileView(false));
  $("#profilePage").addEventListener("click", event => {
    if (event.target.closest("[data-profile-close]")) setProfileView(false);
  });
  $("#profileAddButton").addEventListener("click", () => {
    if ($("#profileAddButton").disabled) return;
    state.profilePickerOpen = !state.profilePickerOpen;
    renderObserverProfile();
    observePhotoSlots();
  });
  $("#profilePickerClose").addEventListener("click", () => {
    state.profilePickerOpen = false;
    renderObserverProfile();
    observePhotoSlots();
  });
  $("#profilePickerGrid").addEventListener("click", event => {
    const pin = event.target.closest("[data-profile-pin-key]");
    if (pin) toggleFavoriteSpecies(pin.dataset.profilePinKey);
  });
  document.addEventListener("click", event => {
    const retry = event.target.closest("[data-photo-retry-id]");
    if (!retry) return;
    event.preventDefault();
    event.stopPropagation();
    retryPhotoLoad(retry.dataset.photoRetryId);
  });
  document.addEventListener("keydown", event => {
    if ((event.key !== "Enter" && event.key !== " ") || !event.target?.matches?.("[data-photo-retry-id]")) return;
    event.preventDefault();
    retryPhotoLoad(event.target.dataset.photoRetryId);
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || $("#profilePage").hidden) return;
    if (state.profilePickerOpen) {
      state.profilePickerOpen = false;
      renderObserverProfile();
      observePhotoSlots();
      return;
    }
    setProfileView(false);
  });
  $("#listSearch").addEventListener("input", event => { state.search = event.target.value; renderEntries(); });
  $("#familyFilter").addEventListener("change", event => { state.familyFilter = event.target.value; renderEntries(); });
  $("#yearFilter").addEventListener("change", event => { state.yearFilter = event.target.value; renderEntries(); });
  $("#locationFilter").addEventListener("change", event => { state.locationFilter = event.target.value; renderEntries(); });
  $("#firstOnlyButton").addEventListener("click", () => { state.firstOnly = !state.firstOnly; renderEntries(); });
  $("#sortSelect").addEventListener("change", event => { state.sort = event.target.value; renderEntries(); });
  $("#exportJsonButton").addEventListener("click", exportJson);
  $("#exportCsvButton").addEventListener("click", exportCsv);
  $("#importButton").addEventListener("click", () => $("#importInput").click());
  $("#importInput").addEventListener("change", event => importJson(event.currentTarget.files?.[0]));
  $("#speciesGrid").addEventListener("click", event => {
    const favorite = event.target.closest("[data-favorite-key]");
    if (favorite) {
      toggleFavoriteSpecies(favorite.dataset.favoriteKey);
      return;
    }
    const card = event.target.closest("[data-species-key]");
    if (!card) return;
    state.speciesFilter = card.dataset.speciesKey;
    renderEntries();
    $("#entriesTitle").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#profileFavoriteGrid").addEventListener("click", event => {
    const unpin = event.target.closest("[data-unfavorite-key]");
    if (unpin) {
      toggleFavoriteSpecies(unpin.dataset.unfavoriteKey);
      return;
    }
    const select = event.target.closest("[data-profile-select]");
    if (!select) return;
    state.speciesFilter = select.dataset.profileSelect;
    setProfileView(false);
    renderEntries();
    $("#entriesTitle").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#clearSpeciesFilter").addEventListener("click", () => { state.speciesFilter = "all"; renderEntries(); });
  $("#speciesToggle").addEventListener("click", () => { state.speciesExpanded = !state.speciesExpanded; renderEntries(); });
  $("#entriesList").addEventListener("click", event => {
    const photoButton = event.target.closest("[data-photo-lightbox-id]");
    if (photoButton) {
      openLightboxForSighting(photoButton.dataset.photoLightboxId, photoButton);
      return;
    }
    const replaceButton = event.target.closest("[data-replace-id]");
    if (replaceButton) { chooseReplacementPhoto(replaceButton.dataset.replaceId); return; }
    const editButton = event.target.closest("[data-edit-id]");
    if (editButton) { beginEdit(editButton.dataset.editId); return; }
    const image = event.target.closest(".entry-image");
    if (image) { openLightbox(image); return; }
    const button = event.target.closest("[data-delete-id]");
    if (button) deleteSighting(button.dataset.deleteId);
  });
  $("#closeLightbox").addEventListener("click", closeLightbox);
  $("#imageLightbox").addEventListener("click", event => { if (event.target === $("#imageLightbox")) closeLightbox(); });
  $("#closeSpeciesAlert").addEventListener("click", closeSpeciesAlert);
  $("#speciesAlert").addEventListener("click", event => { if (event.target === $("#speciesAlert")) closeSpeciesAlert(); });
  window.addEventListener("offline", () => {
    state.offline = true;
    setConnection("offline journal", "offline");
    renderAuthPanel();
  });
  window.addEventListener("online", retryConnection);
  document.addEventListener("keydown", event => {
    const dialog = !$("#speciesAlert").hidden ? $("#speciesAlert") : (!$("#imageLightbox").hidden ? $("#imageLightbox") : null);
    if (event.key === "Escape") {
      if (!$("#speciesAlert").hidden) closeSpeciesAlert();
      else if (!$("#imageLightbox").hidden) closeLightbox();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      const image = event.target.closest?.(".entry-image");
      if (image) {
        event.preventDefault();
        openLightbox(image);
        return;
      }
    }
    if (event.key !== "Tab" || !dialog) return;
    const focusable = $$('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', dialog);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  document.addEventListener("click", event => {
    if (!event.target.closest(".lookup-block")) $("#lookupSuggestions").hidden = true;
    if (!event.target.closest(".bird-input")) $("#formSuggestions").hidden = true;
  });

  initSupabase();
}

init();
