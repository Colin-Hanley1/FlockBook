const config = window.FLOCKBOOK_CONFIG || {};

const state = {
  client: null,
  user: null,
  sightings: [],
  speciesFilter: "all",
  familyFilter: "all",
  sort: "date-desc",
  search: "",
  photoFile: null,
  previewDataUrl: "",
  authMode: "signin",
  lookupTimer: null,
  lookupController: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function isConfigured() {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey && !config.supabaseUrl.includes("YOUR_"));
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

function normalizeRow(row) {
  let image = "";
  if (row.photo_path && state.client) {
    image = state.client.storage.from(config.storageBucket || "field-photos").getPublicUrl(row.photo_path).data.publicUrl;
  }
  return {
    id: row.id,
    species: row.species,
    scientific: row.scientific_name || "",
    date: row.seen_on,
    location: row.location,
    family: row.family_name || "",
    note: row.notes || "",
    photoPath: row.photo_path || "",
    image
  };
}

function setEmptyState(title, message) {
  $("#entriesEmpty").innerHTML = `<span class="empty-mark">⌁</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p>`;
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

function visibleSightings() {
  const query = state.search.trim().toLowerCase();
  const filtered = state.sightings.filter(item => {
    const itemSpecies = item.species.trim().toLowerCase();
    const itemFamily = item.family?.trim() || "__none__";
    const searchText = `${item.species} ${item.scientific} ${item.family} ${item.location} ${item.note}`.toLowerCase();
    const speciesMatch = state.speciesFilter === "all" || itemSpecies === state.speciesFilter;
    const familyMatch = state.familyFilter === "all" || itemFamily === state.familyFilter;
    return speciesMatch && familyMatch && (!query || searchText.includes(query));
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
      latestDate: item.date,
      firstDate: item.date
    };
    group.count += 1;
    if (!group.scientific && item.scientific) group.scientific = item.scientific;
    if (!group.family && item.family) group.family = item.family;
    if (!group.image && item.image) group.image = item.image;
    if ((item.date || "") > (group.latestDate || "")) group.latestDate = item.date;
    if ((item.date || "") < (group.firstDate || "")) group.firstDate = item.date;
    groups.set(key, group);
  });
  return [...groups.values()].sort((first, second) => first.species.localeCompare(second.species, undefined, { sensitivity: "base" }));
}

function renderSpeciesIndex() {
  const grid = $("#speciesGrid");
  const empty = $("#speciesEmpty");
  const groups = speciesGroups();
  const validFilters = new Set(["all", ...groups.map(group => group.key)]);
  if (!validFilters.has(state.speciesFilter)) state.speciesFilter = "all";

  grid.innerHTML = groups.map(group => {
    const photo = group.image
      ? `<img class="species-image" src="${escapeHtml(group.image)}" alt="" loading="lazy" />`
      : `<div class="photo-placeholder">no photo</div>`;
    const countLabel = `${group.count} ${group.count === 1 ? "sighting" : "sightings"}`;
    return `<button class="species-card${state.speciesFilter === group.key ? " active" : ""}" type="button" data-species-key="${escapeHtml(group.key)}" aria-pressed="${state.speciesFilter === group.key}">
      <span class="species-card-photo">${photo}</span>
      <span class="species-card-info"><strong>${escapeHtml(group.species)}</strong>${group.scientific ? `<em>${escapeHtml(group.scientific)}</em>` : ""}<span>${countLabel}</span></span>
    </button>`;
  }).join("");

  $$(".species-image", grid).forEach(image => image.addEventListener("error", () => {
    image.closest(".species-card-photo").innerHTML = '<div class="photo-placeholder">no photo</div>';
  }, { once: true }));

  empty.hidden = groups.length > 0;
  $("#speciesCollectionCount").textContent = groups.length;
  $("#clearSpeciesFilter").hidden = state.speciesFilter === "all";
}

function renderEntries() {
  const list = $("#entriesList");
  const empty = $("#entriesEmpty");
  renderSpeciesIndex();
  renderFamilyFilter();
  const items = visibleSightings();

  list.innerHTML = items.map((item, index) => {
    const date = monthLabel(item.date);
    const photoAction = `<button class="photo-action" data-replace-id="${escapeHtml(item.id)}" type="button">${item.image ? "Replace" : "Add photo"}</button>`;
    const photo = item.image
      ? `<div class="entry-photo"><img class="entry-image" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.species)}" loading="lazy" />${photoAction}</div>`
      : `<div class="entry-photo"><div class="photo-placeholder">no photo</div>${photoAction}</div>`;
    return `<article class="entry-card" style="animation-delay:${Math.min(index * 45, 240)}ms">
      <div class="entry-date">${date.day}<span>${date.month}</span></div>
      <div class="entry-details"><div class="entry-species"><h3>${escapeHtml(item.species)}</h3>${item.scientific ? `<em>${escapeHtml(item.scientific)}</em>` : ""}</div><div class="entry-meta"><span>${escapeHtml(item.location)}</span>${item.family ? `<span class="family-tag">${escapeHtml(item.family)}</span>` : ""}</div>${item.note ? `<p class="entry-note">“${escapeHtml(item.note)}”</p>` : ""}</div>
      ${photo}
      <button class="delete-entry" data-delete-id="${escapeHtml(item.id)}" type="button" aria-label="Delete ${escapeHtml(item.species)}">×</button>
    </article>`;
  }).join("");

  $$(".entry-image", list).forEach(image => image.addEventListener("error", () => {
    const placeholder = document.createElement("div");
    placeholder.className = "photo-placeholder";
    placeholder.textContent = "no photo";
    image.replaceWith(placeholder);
  }, { once: true }));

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

function openLightbox(image) {
  $("#lightboxImage").src = image.currentSrc || image.src;
  $("#lightboxImage").alt = image.alt;
  $("#lightboxCaption").textContent = image.alt;
  $("#imageLightbox").hidden = false;
  document.body.style.overflow = "hidden";
}

function closeLightbox() {
  $("#imageLightbox").hidden = true;
  $("#lightboxImage").removeAttribute("src");
  document.body.style.overflow = "";
}

function showNewSpeciesAlert(item) {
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
}

async function replacePhoto(id, file) {
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item || !state.client || !state.user || !file) return;

  const safeFileName = file.name.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  const newPath = `${state.user.id}/${randomId()}-${safeFileName}`;
  showToast("Uploading new photo...");

  try {
    const bucket = state.client.storage.from(config.storageBucket || "field-photos");
    const upload = await bucket.upload(newPath, file, { upsert: false, contentType: file.type || "image/jpeg" });
    if (upload.error) throw upload.error;

    const update = await state.client.from("sightings").update({ photo_path: newPath }).eq("id", id).select("id, species, scientific_name, family_name, seen_on, location, notes, photo_path, created_at").single();
    if (update.error) throw update.error;

    const updatedItem = normalizeRow(update.data);
    state.sightings = state.sightings.map(sighting => sighting.id === id ? updatedItem : sighting);
    renderEntries();
    let cleanupError = null;
    if (item.photoPath) {
      try {
        cleanupError = (await bucket.remove([item.photoPath]))?.error || null;
      } catch (cleanupFailure) {
        cleanupError = cleanupFailure;
      }
    }
    showToast(cleanupError ? "Photo updated; old file could not be removed" : "Photo updated");
  } catch (error) {
    await state.client.storage.from(config.storageBucket || "field-photos").remove([newPath]);
    showToast(error.message || "Could not update photo");
  }
}

function chooseReplacementPhoto(id) {
  if (!state.client || !state.user) {
    showToast(isConfigured() ? "Sign in before replacing a photo" : "Add Supabase details before replacing a photo");
    return;
  }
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

async function loadSightings() {
  if (!state.client || !state.user) {
    state.sightings = [];
    state.speciesFilter = "all";
    state.familyFilter = "all";
    setEmptyState(isConfigured() ? "No sightings yet." : "Connect Supabase first.", isConfigured() ? "Sign in to load or add sightings." : "Add your Supabase details to supabase-config.js to begin.");
    renderEntries();
    return;
  }

  setConnection("loading journal");
  const { data, error } = await state.client.from("sightings").select("id, species, scientific_name, family_name, seen_on, location, notes, photo_path, created_at").order("seen_on", { ascending: false }).order("created_at", { ascending: false });
  if (error) {
    setConnection("sync error", "error");
    setEmptyState("Couldn’t open the notebook.", error.message);
    showToast("Could not load your sightings");
    return;
  }
  state.sightings = (data || []).map(normalizeRow);
  setConnection("synced", "ready");
  renderEntries();
}

function renderAuthPanel() {
  const signedIn = Boolean(state.user);
  const configured = isConfigured();
  const creatingAccount = state.authMode === "signup";
  $("#authHeading").textContent = signedIn ? "Your journal is synced" : (configured ? (creatingAccount ? "Create your journal account" : "Sign in with email + password") : "Connect Supabase first");
  $("#authMessage").textContent = signedIn ? state.user.email : (configured ? (creatingAccount ? "Choose an email and password to keep your sightings private." : "Sign in to see and add your field notes.") : "Add your project URL and publishable/anon key in supabase-config.js, then reload.");
  $("#authForm").hidden = signedIn || !configured;
  $("#signoutButton").hidden = !signedIn;
  $("#authPassword").autocomplete = creatingAccount ? "new-password" : "current-password";
  $("#authSubmit").innerHTML = creatingAccount ? "Create account <span>↗</span>" : "Sign in <span>↗</span>";
  $("#authModeToggle").textContent = creatingAccount ? "Already have an account? Sign in" : "Need an account? Create one";
  $("#authToggle").textContent = signedIn ? "Signed in" : (configured ? "Sign in to sync" : "Set up sync");
}

function applySession(session) {
  state.user = session?.user || null;
  renderAuthPanel();
  if (state.user) {
    setConnection("synced", "ready");
    loadSightings();
  } else if (isConfigured()) {
    setConnection("sign in to sync");
    state.sightings = [];
    state.speciesFilter = "all";
    state.familyFilter = "all";
    setEmptyState("No sightings yet.", "Sign in to load or add sightings.");
    renderEntries();
  }
}

async function initSupabase() {
  renderAuthPanel();
  if (!isConfigured()) {
    setConnection("add Supabase config", "error");
    setEmptyState("Connect Supabase first.", "Add your Supabase details to supabase-config.js to begin.");
    renderEntries();
    return;
  }
  if (!window.supabase?.createClient) {
    setConnection("Supabase library unavailable", "error");
    setEmptyState("Couldn’t connect to Supabase.", "Check your network connection and try again.");
    renderEntries();
    return;
  }

  state.client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  state.client.auth.onAuthStateChange((_event, session) => { window.setTimeout(() => applySession(session), 0); });
  const { data, error } = await state.client.auth.getSession();
  if (error) {
    setConnection("auth unavailable", "error");
    showToast(error.message);
    return;
  }
  applySession(data.session);
}

function openAuthPanel() {
  $("#authPanel").hidden = !$("#authPanel").hidden;
  if (!$("#authPanel").hidden && !state.user && isConfigured()) $("#authEmail").focus();
}

function showToast(message) {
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

async function handleAdd(event) {
  event.preventDefault();
  if (!state.client || !state.user) {
    showToast(isConfigured() ? "Sign in before saving a sighting" : "Add Supabase details before saving");
    $("#authPanel").hidden = false;
    if (isConfigured()) $("#authEmail").focus();
    return;
  }

  const form = event.currentTarget;
  const data = new FormData(form);
  const species = String(data.get("birdName") || "").trim();
  const speciesKey = species.toLowerCase();
  const isNewSpecies = !state.sightings.some(item => item.species.trim().toLowerCase() === speciesKey);
  let photoPath = "";
  const saveButton = form.querySelector(".save-button");
  saveButton.disabled = true;
  saveButton.innerHTML = "Saving...";

  try {
    if (state.photoFile) {
      const safeFileName = state.photoFile.name.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
      photoPath = `${state.user.id}/${randomId()}-${safeFileName}`;
      const upload = await state.client.storage.from(config.storageBucket || "field-photos").upload(photoPath, state.photoFile, { upsert: false, contentType: state.photoFile.type || "image/jpeg" });
      if (upload.error) throw upload.error;
    }

    const insert = await state.client.from("sightings").insert({ user_id: state.user.id, species, scientific_name: String(data.get("scientificName") || "").trim() || null, family_name: String(data.get("familyName") || "").trim() || null, seen_on: String(data.get("seenDate")), location: String(data.get("location") || "").trim(), notes: String(data.get("fieldNote") || "").trim() || null, photo_path: photoPath || null }).select("id, species, scientific_name, family_name, seen_on, location, notes, photo_path, created_at").single();
    if (insert.error) throw insert.error;
    const savedItem = normalizeRow(insert.data);
    state.sightings.unshift(savedItem);
    state.speciesFilter = "all";
    state.familyFilter = "all";
    renderEntries();
    resetForm();
    if (isNewSpecies) showNewSpeciesAlert(savedItem);
    else showToast(`${species} saved to your notebook`);
  } catch (error) {
    if (photoPath) await state.client.storage.from(config.storageBucket || "field-photos").remove([photoPath]);
    showToast(error.message || "Could not save sighting");
  } finally {
    saveButton.disabled = false;
    saveButton.innerHTML = "Save sighting <span>↗</span>";
  }
}

function resetForm() {
  $("#sightingForm").reset();
  const today = new Date();
  $("#seenDate").value = today.toISOString().slice(0, 10);
  $("#formDateLabel").textContent = formatDate($("#seenDate").value).toUpperCase();
  $("#familyName").placeholder = "Filled from lookup";
  $("#familyName").title = "Family is filled from the iNaturalist lookup when available.";
  $("#photoPreview").hidden = true;
  $("#previewImage").removeAttribute("src");
  state.photoFile = null;
  state.previewDataUrl = "";
}

async function deleteSighting(id) {
  const item = state.sightings.find(sighting => sighting.id === id);
  if (!item || !state.client || !state.user) return;
  const { error } = await state.client.from("sightings").delete().eq("id", id);
  if (error) { showToast(error.message); return; }
  if (item.photoPath) await state.client.storage.from(config.storageBucket || "field-photos").remove([item.photoPath]);
  state.sightings = state.sightings.filter(sighting => sighting.id !== id);
  renderEntries();
  showToast("Entry removed from your notebook");
}

function init() {
  resetForm();
  renderEntries();

  $("#authToggle").addEventListener("click", openAuthPanel);
  $("#authForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.client) { showToast("Add Supabase details before signing in"); return; }
    const email = $("#authEmail").value.trim();
    const password = $("#authPassword").value;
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
    const file = event.target.files[0];
    if (!file) return;
    state.photoFile = file;
    const reader = new FileReader();
    reader.addEventListener("load", () => { state.previewDataUrl = reader.result; $("#previewImage").src = state.previewDataUrl; $("#photoPreview").hidden = false; });
    reader.readAsDataURL(file);
  });
  $("#removePhoto").addEventListener("click", () => { $("#photoInput").value = ""; $("#photoPreview").hidden = true; state.photoFile = null; state.previewDataUrl = ""; });
  $("#sightingForm").addEventListener("submit", handleAdd);
  $("#refreshButton").addEventListener("click", loadSightings);
  $("#listSearch").addEventListener("input", event => { state.search = event.target.value; renderEntries(); });
  $("#familyFilter").addEventListener("change", event => { state.familyFilter = event.target.value; renderEntries(); });
  $("#sortSelect").addEventListener("change", event => { state.sort = event.target.value; renderEntries(); });
  $("#speciesGrid").addEventListener("click", event => {
    const card = event.target.closest("[data-species-key]");
    if (!card) return;
    state.speciesFilter = card.dataset.speciesKey;
    renderEntries();
    $("#entriesTitle").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#clearSpeciesFilter").addEventListener("click", () => { state.speciesFilter = "all"; renderEntries(); });
  $("#entriesList").addEventListener("click", event => {
    const replaceButton = event.target.closest("[data-replace-id]");
    if (replaceButton) { chooseReplacementPhoto(replaceButton.dataset.replaceId); return; }
    const image = event.target.closest(".entry-image");
    if (image) { openLightbox(image); return; }
    const button = event.target.closest("[data-delete-id]");
    if (button) deleteSighting(button.dataset.deleteId);
  });
  $("#closeLightbox").addEventListener("click", closeLightbox);
  $("#imageLightbox").addEventListener("click", event => { if (event.target === $("#imageLightbox")) closeLightbox(); });
  $("#closeSpeciesAlert").addEventListener("click", closeSpeciesAlert);
  $("#speciesAlert").addEventListener("click", event => { if (event.target === $("#speciesAlert")) closeSpeciesAlert(); });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (!$("#speciesAlert").hidden) closeSpeciesAlert();
    else if (!$("#imageLightbox").hidden) closeLightbox();
  });
  document.addEventListener("click", event => {
    if (!event.target.closest(".lookup-block")) $("#lookupSuggestions").hidden = true;
    if (!event.target.closest(".bird-input")) $("#formSuggestions").hidden = true;
  });

  initSupabase();
}

init();
