"use strict";

const STORAGE_KEY = "fitness_training_space_v2";
const DATA_VERSION = 5;
const PLAN_WEEKS = 5;
const PLAN_DAYS = 30;
const DATABASE_NAME = "fitness-training-space";
const DATABASE_VERSION = 1;
const DATABASE_STORES = ["preferences", "workoutPlans", "exerciseLibrary", "workoutSessions", "exerciseSets", "workoutHistory", "calendarRecords", "personalRecords", "progress", "appData"];
const PALETTES = [
  { id: "winter", name: "Winter" },
  { id: "spring", name: "Spring" },
  { id: "summer", name: "Summer" },
  { id: "autumn", name: "Autumn" },
  { id: "monochrome", name: "Monochrome" }
];

const videos = [
  { title: "Shoulders Workout", description: "Build shoulder strength with focused, controlled movements.", id: "r_sxBBLoLkQ" },
  { title: "Arms Workout", description: "Train your arms with steady, controlled repetitions.", id: "B8welbW2LiE" },
  { title: "Legs Workout", description: "Strengthen your legs with a focused lower-body session.", id: "Wml7psvJBxI" },
  { title: "Abs Workout", description: "Work your core with a focused abdominal session.", id: "rSnPUkLlvRk" },
  { title: "Back Workout", description: "Build back strength with controlled pulling movements.", id: "imRJUblCTjw" },
  { title: "Chest Workout", description: "Train your chest with a focused upper-body session.", id: "qwx1VV9vV1A" }
];

const days = [
  { name: "Sunday", title: "Shoulders Workout", description: "Start the week with a focused shoulder session." },
  { name: "Monday", title: "Arms Workout", description: "Train your arms with steady, controlled repetitions." },
  { name: "Tuesday", title: "Legs Workout", description: "Strengthen your legs with a focused lower-body session." },
  { name: "Wednesday", title: "Abs Workout", description: "Work your core with a focused abdominal session." },
  { name: "Thursday", title: "Back Workout", description: "Build back strength with controlled pulling movements." },
  { name: "Friday", title: "Chest Workout", description: "Finish the training week with a focused chest session." },
  { name: "Saturday", title: "Rest day", description: "Take time to recover and get ready for next week." }
];

let data;
let selectedWeek = 1;
let selectedCycle = 1;
let lastCurrentWeek = 1;
let lastCurrentCycle = 1;
let toastTimer = 0;
let formDirty = false;
let selectedVideoName = "";
let legacyPlanProgressNotice = false;
let sessionTimerSeconds = 0;
let sessionTimerInterval = null;
let restTimerSeconds = 90;
let restTimerRemaining = 90;
let restTimerInterval = null;
let databasePromise = null;
let persistenceQueue = Promise.resolve();


function emptyData() {
  return { version: DATA_VERSION, sessions: [], completed: [], theme: "dark", palette: "winter", sidebarCollapsed: false };
}

function isValidISODate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = parseISODate(value);
  return toISODate(date) === value;
}

function parseISODate(value) {
  const [year, month, day] = String(value).split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function toISODate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function getSessionPlanKey(session) {
  const dayIndex = videos.findIndex(video => video.id === session.videoId);
  if (dayIndex < 0 || !Number.isInteger(session.planWeek)) return null;
  return getDayKey(session.planCycle || 1, session.planWeek, dayIndex);
}

function getCompletedKeys(sessions) {
  return [...new Set(sessions.map(getSessionPlanKey).filter(Boolean))];
}

function validSession(session) {
  if (!session || typeof session !== "object" || typeof session.id !== "string" || !session.id.trim()) return false;
  if (typeof session.name !== "string" || !session.name.trim() || session.name.length > 100 || !isValidISODate(session.date) || session.date > todayISO()) return false;
  if (!Array.isArray(session.exercises) || session.exercises.length < 1 || session.exercises.length > 100) return false;
  if (session.notes != null && (typeof session.notes !== "string" || session.notes.length > 2000)) return false;
  if (session.videoId != null && typeof session.videoId !== "string") return false;
  if (session.videoId) {
    if (!videos.some(video => video.id === session.videoId) || !Number.isInteger(session.planWeek) || session.planWeek < 1 || session.planWeek > PLAN_WEEKS) return false;
    if (session.planCycle != null && (!Number.isSafeInteger(session.planCycle) || session.planCycle < 1)) return false;
  } else if (session.planWeek != null || session.planCycle != null) {
    return false;
  }
  return session.exercises.every(exercise => exercise && typeof exercise.name === "string" && exercise.name.trim() && exercise.name.length <= 100 && Number.isInteger(Number(exercise.sets)) && Number(exercise.sets) >= 1 && Number(exercise.sets) <= 100 && typeof exercise.reps === "string" && exercise.reps.trim() && exercise.reps.length <= 30);
}

function normalizeSession(session) {
  return {
    id: String(session.id),
    name: session.name.trim(),
    date: session.date,
    exercises: session.exercises.map(exercise => ({ name: exercise.name.trim(), sets: String(exercise.sets), reps: exercise.reps.trim() })),
    notes: typeof session.notes === "string" ? session.notes.trim() : "",
    videoId: typeof session.videoId === "string" ? session.videoId : "",
    planCycle: typeof session.videoId === "string" && session.videoId ? Number(session.planCycle || 1) : null,
    planWeek: typeof session.videoId === "string" && session.videoId ? Number(session.planWeek) : null
  };
}

function normalizeData(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyData();
  const sourceSessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  const sessions = sourceSessions.filter(validSession).map(normalizeSession);
  const completed = getCompletedKeys(sessions);
  return {
    version: DATA_VERSION,
    sessions,
    completed,
    theme: raw.theme === "light" ? "light" : "dark",
    palette: PALETTES.some(palette => palette.id === raw.palette) ? raw.palette : "winter",
    sidebarCollapsed: raw.sidebarCollapsed === true
  };
}

function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return emptyData();
    const parsed = JSON.parse(saved);
    const needsMigration = Number(parsed?.version || 0) < DATA_VERSION;
    legacyPlanProgressNotice = Number(parsed?.version || 0) < DATA_VERSION - 1 && Array.isArray(parsed?.completed) && parsed.completed.length > 0;
    const normalized = normalizeData(parsed);
    if (needsMigration) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      } catch (error) {
        console.warn("FORM data was loaded, but its format migration could not be saved.", error);
      }
    }
    return normalized;
  } catch (error) {
    console.warn("Saved FORM data could not be read.", error);
    return emptyData();
  }
}

const localStorageAdapter = {
  load: loadData,
  save(nextData) {
    const next = normalizeData(nextData);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  }
};

data = localStorageAdapter.load();
let persistedData = data;

function openDatabase() {
  if (!("indexedDB" in window)) return Promise.reject(new Error("IndexedDB is not available in this browser."));
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      DATABASE_STORES.forEach(name => {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: "id" });
          if (name === "workoutSessions" || name === "workoutHistory") store.createIndex("date", "date");
          if (name === "exerciseLibrary") store.createIndex("name", "name");
        }
      });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error("Could not open IndexedDB."));
    request.onblocked = () => reject(new Error("IndexedDB upgrade is blocked by another open tab."));
  });
  databasePromise.catch(() => {
    databasePromise = null;
  });
  return databasePromise;
}

async function readDatabaseSnapshot() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction("appData", "readonly").objectStore("appData").get("snapshot");
    request.onsuccess = () => resolve(request.result?.value || null);
    request.onerror = () => reject(request.error || new Error("Could not read saved FORM data."));
  });
}

async function writeDatabaseSnapshot(snapshot) {
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(DATABASE_STORES, "readwrite");
    for (const name of DATABASE_STORES) {
      if (name !== "exerciseLibrary") transaction.objectStore(name).clear();
    }
    transaction.objectStore("appData").put({ id: "snapshot", value: snapshot, updatedAt: new Date().toISOString() });
    transaction.objectStore("preferences").put({
      id: "preferences",
      theme: snapshot.theme,
      palette: snapshot.palette,
      sidebarCollapsed: snapshot.sidebarCollapsed
    });
    snapshot.sessions.forEach(session => {
      transaction.objectStore("workoutSessions").put(session);
      transaction.objectStore("workoutHistory").put(session);
      session.exercises.forEach((exercise, index) => {
        transaction.objectStore("exerciseSets").put({
          id: `${session.id}-${index}`,
          sessionId: session.id,
          exerciseIndex: index,
          name: exercise.name,
          sets: exercise.sets,
          reps: exercise.reps
        });
      });
    });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Could not save FORM data."));
    transaction.onabort = () => reject(transaction.error || new Error("Saving FORM data was aborted."));
  });
}

function queueDatabaseSnapshot(snapshot) {
  const save = persistenceQueue.then(() => writeDatabaseSnapshot(snapshot));
  persistenceQueue = save.catch(() => {});
  return save;
}

async function hydrateIndexedDB() {
  try {
    const legacySnapshot = localStorage.getItem(STORAGE_KEY);
    let legacyData = null;
    if (legacySnapshot) {
      try {
        legacyData = normalizeData(JSON.parse(legacySnapshot));
      } catch (error) {
        console.warn("The LocalStorage recovery copy could not be migrated.", error);
      }
    }
    const snapshot = await readDatabaseSnapshot();
    if (legacyData) {
      data = legacyData;
      await queueDatabaseSnapshot(data);
      persistedData = data;
      localStorage.removeItem(STORAGE_KEY);
    } else if (snapshot) {
      data = normalizeData(snapshot);
      persistedData = data;
      if (legacySnapshot) localStorage.removeItem(STORAGE_KEY);
    } else {
      await queueDatabaseSnapshot(data);
      persistedData = data;
      if (legacySnapshot) localStorage.removeItem(STORAGE_KEY);
    }
  } catch (error) {
    persistedData = data;
    console.error("IndexedDB could not be opened; FORM will use its LocalStorage recovery copy.", error);
    showToast("IndexedDB is unavailable. Changes will use browser storage instead.", "error");
  }
}

async function persist(nextData, message, refresh = renderAll) {
  const next = normalizeData(nextData);
  data = next;
  let usedRecoveryStorage = false;
  try {
    await queueDatabaseSnapshot(next);
    persistedData = next;
  } catch (error) {
    console.error("IndexedDB persistence failed; attempting the LocalStorage recovery copy.", error);
    try {
      localStorageAdapter.save(data);
      persistedData = data;
      usedRecoveryStorage = true;
    } catch (fallbackError) {
      console.error("Unable to save FORM data:", fallbackError);
      if (data === next) data = persistedData;
      if (refresh) refresh();
      showToast("Could not save. Check available browser storage and try again.", "error");
      return false;
    }
  }
  applyTheme();
  applySidebarState();
  if (refresh) refresh();
  if (message) showToast(message);
  if (usedRecoveryStorage) showToast("IndexedDB failed; saved a recovery copy in browser storage.", "error");
  return true;
}

const fitnessService = {
  getSessions() {
    return data.sessions;
  },
  getSession(id) {
    return data.sessions.find(session => session.id === id) || null;
  },
  getCompletedDays() {
    return data.completed;
  },
  getPreferences() {
    return { theme: data.theme, palette: data.palette, sidebarCollapsed: data.sidebarCollapsed };
  },
  async createSession(session) {
    if (data.sessions.some(item => item.id === session.id)) {
      showToast("A workout with this ID already exists.", "error");
      return false;
    }
    const sessions = [...data.sessions, session];
    const dayIndex = videos.findIndex(video => video.id === session.videoId);
    const message = dayIndex >= 0
      ? `Workout saved; Cycle ${session.planCycle} · Week ${session.planWeek} ${days[dayIndex].name} completed`
      : "Workout saved";
    return persist({ ...data, sessions, completed: getCompletedKeys(sessions) }, message);
  },
  async updateSession(session) {
    if (!data.sessions.some(item => item.id === session.id)) {
      showToast("This workout is no longer available.", "error");
      return false;
    }
    const sessions = data.sessions.map(item => item.id === session.id ? session : item);
    const previous = data.sessions.find(item => item.id === session.id);
    const message = previous?.videoId || session.videoId ? "Workout updated; plan progress synced" : "Workout updated";
    return persist({ ...data, sessions, completed: getCompletedKeys(sessions) }, message);
  },
  async deleteSession(id) {
    if (!data.sessions.some(item => item.id === id)) return false;
    const deleted = data.sessions.find(item => item.id === id);
    const sessions = data.sessions.filter(item => item.id !== id);
    const message = deleted?.videoId ? "Workout deleted; plan progress updated" : "Workout deleted";
    return persist({ ...data, sessions, completed: getCompletedKeys(sessions) }, message);
  },
  async setPreference(name, value) {
    if (name === "theme" && (value === "dark" || value === "light")) return persist({ ...data, theme: value }, undefined, null);
    if (name === "palette" && PALETTES.some(palette => palette.id === value)) return persist({ ...data, palette: value }, undefined, null);
    if (name === "sidebarCollapsed" && typeof value === "boolean") return persist({ ...data, sidebarCollapsed: value }, undefined, null);
    showToast("That preference is not valid.", "error");
    return false;
  },
  validateBackup(raw) {
    return validateBackup(raw);
  },
  replaceData(nextData) {
    return persist(nextData);
  },
  resetWorkoutData() {
    return persist({ ...data, sessions: [], completed: [] }, "Workout data reset");
  },
  exportBackup() {
    return {
      ...data,
      version: DATA_VERSION,
      exportedAt: new Date().toISOString(),
      customExercises: JSON.parse(localStorage.getItem("fitness_custom_exercises") || "[]")
    };
  }
};

function validateBackup(imported) {
  if (!imported || typeof imported !== "object" || Array.isArray(imported) || !Array.isArray(imported.sessions) || !Array.isArray(imported.completed)) {
    throw new Error("This file is not a FORM backup.");
  }
  const version = imported.version === undefined ? 0 : imported.version;
  if (!Number.isInteger(version) || version < 0) throw new Error("This backup has an invalid version.");
  if (version > DATA_VERSION) throw new Error("This backup was made by a newer FORM version.");
  if (imported.theme !== undefined && imported.theme !== "dark" && imported.theme !== "light") throw new Error("This backup has an invalid theme.");
  if (imported.palette !== undefined && !PALETTES.some(palette => palette.id === imported.palette)) throw new Error("This backup has an invalid seasonal palette.");
  if (imported.sidebarCollapsed !== undefined && typeof imported.sidebarCollapsed !== "boolean") throw new Error("This backup has an invalid sidebar preference.");
  if (imported.customExercises !== undefined) {
    if (!Array.isArray(imported.customExercises) || imported.customExercises.length > 500) throw new Error("This backup has invalid custom exercises.");
    const validExercise = imported.customExercises.every(exercise =>
      exercise && typeof exercise.id === "string" && typeof exercise.name === "string" &&
      exercise.name.trim() && typeof exercise.muscle === "string" &&
      typeof exercise.equipment === "string" && typeof exercise.description === "string"
    );
    if (!validExercise) throw new Error("This backup contains invalid custom exercise records.");
  }

  const completionPattern = version < 3
    ? /^([1-5])-([0-6])$/
    : version < DATA_VERSION
      ? /^([1-5])-([0-5])$/
      : /^([1-9]\d*)-([1-5])-([0-5])$/;
  if (imported.completed.some(key => typeof key !== "string" || !completionPattern.test(key))) {
    throw new Error("The workout plan progress in this backup is invalid.");
  }
  if (version >= DATA_VERSION && imported.sessions.some(session =>
    session?.videoId && (!Number.isSafeInteger(session.planCycle) || session.planCycle < 1)
  )) {
    throw new Error("One or more workout sessions in this backup have an invalid cycle.");
  }
  const normalized = normalizeData(imported);
  if (normalized.sessions.length !== imported.sessions.length) throw new Error("One or more workout sessions in this backup are invalid.");
  if (new Set(normalized.sessions.map(session => session.id)).size !== normalized.sessions.length) throw new Error("This backup contains duplicate workout IDs.");
  if (version >= 4) {
    const expectedCompleted = new Set(imported.completed.map(key => version < DATA_VERSION ? `1-${key}` : key));
    if (normalized.completed.length !== expectedCompleted.size || normalized.completed.some(key => !expectedCompleted.has(key))) {
      throw new Error("The workout plan progress in this backup is invalid.");
    }
  }
  return normalized;
}

async function removeLegacyServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const expectedScript = new URL("./sw.js", location.href).href;
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    const legacyRegistrations = registrations.filter(registration =>
      [registration.active, registration.installing, registration.waiting]
        .some(worker => worker?.scriptURL === expectedScript)
    );
    if (!legacyRegistrations.length) return;
    await Promise.all(legacyRegistrations.map(registration => registration.unregister()));
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter(key => key.startsWith("fitness-static-")).map(key => caches.delete(key)));
    }
  } catch (error) {
    console.warn("The previous FORM offline cache could not be removed.", error);
  }
}

function showToast(message, type = "success") {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.dataset.type = type;
  toast.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 3200);
}

function formatDate(value, options = {}) {
  if (!isValidISODate(value)) return "Date unavailable";
  return parseISODate(value).toLocaleDateString(undefined, {
    month: options.month || "short",
    day: "numeric",
    year: options.year || "numeric",
    ...(options.weekday ? { weekday: options.weekday } : {})
  });
}

function sortNewestFirst(sessions) {
  return sessions
    .map((session, index) => ({ session, index }))
    .sort((a, b) => b.session.date.localeCompare(a.session.date) || b.index - a.index)
    .map(item => item.session);
}

function getDayKey(cycle, week, dayIndex) {
  return `${cycle}-${week}-${dayIndex}`;
}

function belongsToCycle(key, cycle) {
  return key.slice(0, key.indexOf("-")) === String(cycle);
}

function getCompletedDaysForWeek(cycle, week, completedDays = fitnessService.getCompletedDays()) {
  return days.slice(0, 6).filter((_, dayIndex) => completedDays.includes(getDayKey(cycle, week, dayIndex))).length;
}

function isWeekComplete(cycle, week, completedDays = fitnessService.getCompletedDays()) {
  return getCompletedDaysForWeek(cycle, week, completedDays) === 6;
}

function getCompletedCycleNumbers(completedDays = fitnessService.getCompletedDays()) {
  const cycleNumbers = new Set(completedDays.map(key => Number(key.slice(0, key.indexOf("-")))));
  return [...cycleNumbers]
    .filter(cycle => Number.isSafeInteger(cycle) && cycle > 0 && Array.from({ length: PLAN_WEEKS }, (_, index) => index + 1).every(week => isWeekComplete(cycle, week, completedDays)))
    .sort((left, right) => left - right);
}

function getCurrentCycleState(completedDays = fitnessService.getCompletedDays()) {
  const completedCycles = new Set(getCompletedCycleNumbers(completedDays));
  let cycle = 1;
  while (completedCycles.has(cycle)) cycle += 1;
  let week = 1;
  while (week < PLAN_WEEKS && isWeekComplete(cycle, week, completedDays)) week += 1;
  return {
    cycle,
    week,
    completedDays: completedDays.filter(key => belongsToCycle(key, cycle)).length,
    cyclesCompleted: completedCycles.size
  };
}

function getCompletedCount(cycle = getCurrentCycleState().cycle) {
  return fitnessService.getCompletedDays().filter(key => belongsToCycle(key, cycle)).length;
}

function getTodayIndex() {
  return new Date().getDay();
}

function getWeekStart(date = new Date()) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  start.setDate(start.getDate() - start.getDay());
  return start;
}

function getSessionsThisWeek() {
  const start = toISODate(getWeekStart());
  const today = todayISO();
  return fitnessService.getSessions().filter(session => session.date >= start && session.date <= today).length;
}

function todayISO() {
  return toISODate(new Date());
}

function applyTheme() {
  const { theme, palette } = fitnessService.getPreferences();
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.palette = palette;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const select = document.getElementById("themeSelect");
  const button = document.getElementById("themeBtn");
  if (select) select.value = theme;
  syncCustomSelects();
  document.querySelectorAll("[data-palette-choice]").forEach(option => {
    option.setAttribute("aria-pressed", String(option.dataset.paletteChoice === palette));
  });
  if (button) {
    button.innerHTML = theme === "dark"
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2.5 12h2m15 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5a8.5 8.5 0 1 0 12 12Z"/></svg>';
    button.setAttribute("aria-label", theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
    button.title = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  }
}

function applySidebarState() {
  const sidebar = document.getElementById("sidebar");
  const { sidebarCollapsed } = fitnessService.getPreferences();
  const collapsed = sidebarCollapsed === true;
  const button = document.getElementById("collapseBtn");
  const brand = document.querySelector(".brand");
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  sidebar.classList.toggle("collapsed", collapsed);
  brand.title = collapsed ? "FORM dashboard" : "";
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-expanded", String(!collapsed));
  button.title = label;
}

function isMobileNavigation() {
  return window.matchMedia("(max-width: 900px)").matches;
}

function openMobileNav() {
  const sidebar = document.getElementById("sidebar");
  sidebar.inert = false;
  sidebar.classList.add("mobile-open");
  sidebar.setAttribute("role", "dialog");
  sidebar.setAttribute("aria-modal", "true");
  document.getElementById("mainShell").inert = true;
  document.getElementById("sidebarScrim").classList.add("visible");
  document.getElementById("mobileMenu").setAttribute("aria-expanded", "true");
  document.body.classList.add("nav-open");
  document.getElementById("mobileClose").focus();
}

function closeMobileNav({ restoreFocus = true } = {}) {
  const sidebar = document.getElementById("sidebar");
  const wasOpen = sidebar.classList.contains("mobile-open");
  sidebar.classList.remove("mobile-open");
  sidebar.removeAttribute("role");
  sidebar.removeAttribute("aria-modal");
  sidebar.inert = isMobileNavigation();
  document.getElementById("mainShell").inert = false;
  document.getElementById("sidebarScrim").classList.remove("visible");
  document.getElementById("mobileMenu").setAttribute("aria-expanded", "false");
  document.body.classList.remove("nav-open");
  if (wasOpen && restoreFocus) document.getElementById("mobileMenu").focus();
}

function toggleMobileNav() {
  const isOpen = document.getElementById("sidebar").classList.contains("mobile-open");
  if (isOpen) closeMobileNav();
  else openMobileNav();
}

function navigate(page, options = {}) {
  const target = document.getElementById(page);
  if (!target) return;
  const current = document.querySelector(".page.active");
  if (current?.id === "tracker" && page !== "tracker" && formDirty && !options.force) {
    if (!window.confirm("Discard your unsaved workout changes?")) return;
    resetForm(true);
  }
  document.querySelectorAll(".page").forEach(element => {
    element.classList.toggle("active", element === target);
  });
  document.querySelectorAll(".nav-item").forEach(button => {
    const active = button.dataset.page === page;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  const label = document.querySelector(`.nav-item[data-page="${page}"] .nav-text`);
  document.getElementById("breadcrumb").textContent = label?.textContent || "Dashboard";
  const mobileNavWasOpen = document.getElementById("sidebar").classList.contains("mobile-open");
  closeMobileNav({ restoreFocus: false });
  renderAll();
  if (mobileNavWasOpen) {
    const heading = target.querySelector("h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }
  if (!options.keepScroll) window.scrollTo({ top: 0, behavior: "smooth" });
}

document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
document.querySelectorAll("[data-navigate]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.navigate)));
document.querySelector("[data-page-link]").addEventListener("click", event => {
  event.preventDefault();
  navigate(event.currentTarget.dataset.pageLink);
});

document.getElementById("collapseBtn").addEventListener("click", async () => {
  await fitnessService.setPreference("sidebarCollapsed", !fitnessService.getPreferences().sidebarCollapsed);
});

document.getElementById("mobileMenu").addEventListener("click", toggleMobileNav);
document.getElementById("mobileClose").addEventListener("click", () => closeMobileNav());
document.getElementById("sidebarScrim").addEventListener("click", () => closeMobileNav());
document.addEventListener("keydown", event => {
  if (!document.getElementById("sidebar").classList.contains("mobile-open")) return;
  if (event.key === "Escape") {
    closeMobileNav();
    return;
  }
  if (event.key === "Tab") {
    const focusable = [...document.querySelectorAll("#sidebar a[href], #sidebar button:not(:disabled)")]
      .filter(element => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
});
window.matchMedia("(max-width: 900px)").addEventListener("change", event => {
  if (!event.matches) closeMobileNav({ restoreFocus: false });
  else document.getElementById("sidebar").inert = !document.getElementById("sidebar").classList.contains("mobile-open");
});

document.getElementById("themeBtn").addEventListener("click", async () => {
  const nextTheme = fitnessService.getPreferences().theme === "dark" ? "light" : "dark";
  if (await fitnessService.setPreference("theme", nextTheme)) showToast(`${nextTheme === "dark" ? "Dark" : "Light"} theme enabled`);
});
document.getElementById("themeSelect").addEventListener("change", async event => {
  const nextTheme = event.target.value === "light" ? "light" : "dark";
  if (await fitnessService.setPreference("theme", nextTheme)) showToast(`${nextTheme === "dark" ? "Dark" : "Light"} theme enabled`);
});
document.querySelectorAll("[data-palette-choice]").forEach(button => {
  button.addEventListener("click", async () => {
    const palette = PALETTES.find(item => item.id === button.dataset.paletteChoice);
    if (palette && await fitnessService.setPreference("palette", palette.id)) showToast(`${palette.name} palette enabled`);
  });
});

function renderPlan() {
  const currentPosition = getCurrentCycleState();
  const cycleChanged = currentPosition.cycle !== lastCurrentCycle;
  const weekChanged = currentPosition.week !== lastCurrentWeek;
  if (cycleChanged) {
    selectedCycle = currentPosition.cycle;
    selectedWeek = currentPosition.week;
  } else if (weekChanged && selectedWeek === lastCurrentWeek) {
    selectedWeek = currentPosition.week;
  }
  lastCurrentCycle = currentPosition.cycle;
  lastCurrentWeek = currentPosition.week;
  if ((cycleChanged || weekChanged) && !formDirty && !document.getElementById("editId").value) {
    document.getElementById("planWeek").value = String(selectedWeek);
    syncCustomSelects();
  }

  const tabs = document.getElementById("weekTabs");
  const completedDays = fitnessService.getCompletedDays();
  tabs.replaceChildren();
  for (let week = 1; week <= PLAN_WEEKS; week += 1) {
    const weekComplete = getCompletedDaysForWeek(selectedCycle, week, completedDays);
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = `week-tab${selectedWeek === week ? " active" : ""}${weekComplete === 6 ? " week-complete" : ""}`;
    tab.id = `week-tab-${week}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(selectedWeek === week));
    tab.setAttribute("aria-controls", "weekDays");
    tab.tabIndex = selectedWeek === week ? 0 : -1;
    tab.innerHTML = `<span>Week ${week}</span><small>${weekComplete}/6</small>`;
    tab.addEventListener("click", () => {
      selectedWeek = week;
      if (!formDirty && !document.getElementById("editId").value) {
        document.getElementById("planWeek").value = String(week);
        updatePlanLinkFields();
      }
      renderPlan();
      document.getElementById(`week-tab-${week}`).focus();
    });
    tab.addEventListener("keydown", event => {
      let nextWeek = selectedWeek;
      if (event.key === "ArrowRight") nextWeek = selectedWeek === PLAN_WEEKS ? 1 : selectedWeek + 1;
      else if (event.key === "ArrowLeft") nextWeek = selectedWeek === 1 ? PLAN_WEEKS : selectedWeek - 1;
      else if (event.key === "Home") nextWeek = 1;
      else if (event.key === "End") nextWeek = PLAN_WEEKS;
      else return;
      event.preventDefault();
      selectedWeek = nextWeek;
      renderPlan();
      document.getElementById(`week-tab-${nextWeek}`).focus();
    });
    tabs.appendChild(tab);
  }

  const container = document.getElementById("weekDays");
  container.setAttribute("aria-labelledby", `week-tab-${selectedWeek}`);
  container.replaceChildren();
  let weeklyCompleted = 0;
  const todayIndex = getTodayIndex();
  days.forEach((day, dayIndex) => {
    const isRest = dayIndex === 6;
    const key = isRest ? "" : getDayKey(selectedCycle, selectedWeek, dayIndex);
    const isComplete = !isRest && completedDays.includes(key);
    if (isComplete) weeklyCompleted += 1;
    const row = document.createElement("article");
    row.className = `day-row${isRest ? " rest-day" : ""}${isComplete ? " completed" : ""}${todayIndex === dayIndex ? " today" : ""}`;
    if (!isRest) {
      const marker = document.createElement("span");
      marker.className = `completion-mark${isComplete ? " is-complete" : ""}`;
      marker.setAttribute("role", "img");
      marker.setAttribute("aria-label", isComplete
        ? `${day.name} workout completed by a logged session`
        : `Log ${day.title} to complete this ${day.name} plan day`);
      marker.title = isComplete ? "Completed from a saved workout" : "Complete this day by logging its workout";
      if (isComplete) {
        marker.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>';
      }
      row.appendChild(marker);
    } else {
      const restIcon = document.createElement("span");
      restIcon.className = "rest-icon";
      restIcon.setAttribute("aria-hidden", "true");
      restIcon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19.5 15.5A8 8 0 0 1 8.5 4.5a8 8 0 1 0 11 11Z"/><path d="M16.5 4v4m-2-2h4"/></svg>';
      row.appendChild(restIcon);
    }
    const copy = document.createElement("div");
    copy.className = "day-copy";
    const name = document.createElement("strong");
    name.textContent = day.name;
    const description = document.createElement("span");
    description.textContent = isRest ? "Rest and recovery" : day.title;
    copy.append(name, description);
    const status = document.createElement("span");
    status.className = `day-status${isComplete ? " done" : ""}${isRest ? " rest-label" : ""}${todayIndex === dayIndex ? " current-label" : ""}`;
    status.textContent = isRest ? "REST DAY" : isComplete ? "COMPLETED" : todayIndex === dayIndex ? "TODAY" : "PLANNED";
    row.append(copy, status);
    container.appendChild(row);
  });

  document.getElementById("weekTitle").textContent = `Week ${selectedWeek}`;
  document.getElementById("planCycleStatus").textContent = `CURRENT · CYCLE ${currentPosition.cycle} · WEEK ${currentPosition.week}`;
  document.getElementById("weekStatus").textContent = `${weeklyCompleted} / 6`;
  document.getElementById("weekProgressBar").style.width = `${(weeklyCompleted / 6) * 100}%`;
  document.getElementById("overallPlanCount").textContent = `${getCompletedCount()} / ${PLAN_DAYS}`;
}

function renderVideos() {
  const grid = document.getElementById("videoGrid");
  grid.replaceChildren();
  document.getElementById("videoCount").textContent = `${videos.length} sessions`;
  videos.forEach((video, index) => {
    const card = document.createElement("article");
    card.className = "video-card";
    const link = document.createElement("a");
    link.className = "video-thumb";
    link.href = `https://www.youtube.com/watch?v=${video.id}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", `Play ${video.title} on YouTube`);
    const image = document.createElement("img");
    image.src = `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`;
    image.alt = `${video.title} video thumbnail`;
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => {
      image.remove();
      link.classList.add("thumbnail-fallback");
      const fallback = document.createElement("span");
      fallback.className = "thumbnail-fallback-label";
      fallback.textContent = "Video preview unavailable";
      link.prepend(fallback);
    }, { once: true });
    const play = document.createElement("span");
    play.className = "play-overlay";
    play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 10 6-10 6V6Z"/></svg>';
    const number = document.createElement("span");
    number.className = "video-number";
    number.textContent = `SESSION ${String(index + 1).padStart(2, "0")}`;
    link.append(image, number, play);
    const content = document.createElement("div");
    content.className = "video-content";
    const title = document.createElement("h3");
    title.textContent = video.title;
    const description = document.createElement("p");
    description.textContent = video.description;
    const watch = document.createElement("a");
    watch.className = "video-watch";
    watch.href = link.href;
    watch.target = "_blank";
    watch.rel = "noopener noreferrer";
    watch.innerHTML = 'Watch session <span aria-hidden="true">↗</span>';
    content.append(title, description, watch);
    card.append(link, content);
    grid.appendChild(card);
  });
}

function updateRemoveButtons() {
  const rows = [...document.querySelectorAll(".exercise-row")];
  rows.forEach(row => {
    const remove = row.querySelector(".remove-exercise");
    if (remove) remove.disabled = rows.length === 1;
  });
  const addButton = document.getElementById("addExercise");
  addButton.disabled = rows.length >= 100;
  addButton.title = addButton.disabled ? "A workout can contain up to 100 exercises." : "";
}

function populateWorkoutVideoOptions() {
  const select = document.getElementById("workoutVideo");
  videos.forEach((video, index) => {
    const option = document.createElement("option");
    option.value = video.id;
    option.textContent = `${video.title} · ${days[index].name}`;
    select.appendChild(option);
  });
}

function syncCustomSelect(select) {
  const wrapper = select.closest(".select-control");
  if (!wrapper) return;
  const trigger = wrapper.querySelector(".select-trigger");
  const selectedOption = [...select.options].find(option => option.value === select.value);
  if (trigger) {
    const label = trigger.querySelector(".select-trigger-label");
    if (label) label.textContent = selectedOption?.textContent || "";
    trigger.disabled = select.disabled;
    trigger.setAttribute("aria-required", String(select.required));
  }
  wrapper.querySelectorAll(".select-option").forEach(optionButton => {
    const selected = optionButton.dataset.value === select.value;
    optionButton.setAttribute("aria-selected", String(selected));
    optionButton.disabled = select.disabled || optionButton.dataset.disabled === "true";
  });
}

function syncCustomSelects() {
  document.querySelectorAll(".select-control select.select-native").forEach(syncCustomSelect);
}

function closeCustomSelect(select, restoreFocus = false) {
  const wrapper = select.closest(".select-control");
  if (!wrapper) return;
  const trigger = wrapper.querySelector(".select-trigger");
  const menu = wrapper.querySelector(".select-menu");
  wrapper.removeAttribute("data-open");
  wrapper.removeAttribute("data-placement");
  trigger?.setAttribute("aria-expanded", "false");
  if (menu) menu.hidden = true;
  if (restoreFocus) trigger?.focus();
}

function openCustomSelect(select) {
  if (select.disabled) return;
  document.querySelectorAll(".select-control[data-open] select.select-native").forEach(openSelect => {
    if (openSelect !== select) closeCustomSelect(openSelect);
  });
  const wrapper = select.closest(".select-control");
  const trigger = wrapper?.querySelector(".select-trigger");
  const menu = wrapper?.querySelector(".select-menu");
  if (!wrapper || !trigger || !menu) return;
  wrapper.dataset.open = "true";
  menu.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  const menuHeight = menu.getBoundingClientRect().height;
  const triggerRect = trigger.getBoundingClientRect();
  const spaceBelow = window.innerHeight - triggerRect.bottom;
  if (spaceBelow < menuHeight + 12 && triggerRect.top > menuHeight + 12) {
    wrapper.dataset.placement = "top";
  } else {
    wrapper.removeAttribute("data-placement");
  }
  const options = [...menu.querySelectorAll(".select-option:not(:disabled)")];
  const selected = options.find(option => option.dataset.value === select.value);
  (selected || options[0])?.focus();
}

function initializeCustomSelects() {
  document.querySelectorAll(".select-control select").forEach((select, index) => {
    const wrapper = select.closest(".select-control");
    if (!wrapper || wrapper.querySelector(".select-trigger")) return;
    const label = document.getElementById(`${select.id}Label`);
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "select-trigger";
    trigger.id = `${select.id}Trigger`;
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    if (label) trigger.setAttribute("aria-labelledby", label.id);
    else trigger.setAttribute("aria-label", select.getAttribute("aria-label") || "Choose an option");

    const triggerLabel = document.createElement("span");
    triggerLabel.className = "select-trigger-label";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.classList.add("select-trigger-icon");
    icon.setAttribute("viewBox", "0 0 20 20");
    icon.setAttribute("aria-hidden", "true");
    const chevron = document.createElementNS("http://www.w3.org/2000/svg", "path");
    chevron.setAttribute("d", "m5 7.5 5 5 5-5");
    icon.appendChild(chevron);
    trigger.append(triggerLabel, icon);

    const menu = document.createElement("div");
    menu.className = "select-menu";
    menu.id = `select-options-${select.id || index}`;
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-labelledby", label?.id || trigger.id);
    menu.hidden = true;
    trigger.setAttribute("aria-controls", menu.id);

    [...select.options].forEach(option => {
      const optionButton = document.createElement("button");
      optionButton.type = "button";
      optionButton.className = "select-option";
      optionButton.setAttribute("role", "option");
      optionButton.setAttribute("aria-selected", "false");
      optionButton.tabIndex = -1;
      optionButton.dataset.value = option.value;
      optionButton.dataset.disabled = String(option.disabled);
      optionButton.textContent = option.textContent;
      optionButton.disabled = option.disabled || select.disabled;
      optionButton.addEventListener("click", () => {
        if (select.disabled || option.disabled) return;
        select.value = option.value;
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
        syncCustomSelect(select);
        closeCustomSelect(select, true);
      });
      menu.appendChild(optionButton);
    });

    select.classList.add("select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    wrapper.insertBefore(trigger, select);
    wrapper.appendChild(menu);
    syncCustomSelect(select);

    trigger.addEventListener("click", () => {
      if (wrapper.dataset.open === "true") closeCustomSelect(select);
      else openCustomSelect(select);
    });
    trigger.addEventListener("keydown", event => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        openCustomSelect(select);
      } else if (event.key === "Escape" && wrapper.dataset.open === "true") {
        event.preventDefault();
        closeCustomSelect(select);
      }
    });
    menu.addEventListener("keydown", event => {
      const options = [...menu.querySelectorAll(".select-option:not(:disabled)")];
      const currentIndex = options.indexOf(document.activeElement);
      let nextIndex = currentIndex;
      if (event.key === "ArrowDown") nextIndex = Math.min(currentIndex + 1, options.length - 1);
      else if (event.key === "ArrowUp") nextIndex = Math.max(currentIndex - 1, 0);
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = options.length - 1;
      else if (event.key === "Escape") {
        event.preventDefault();
        closeCustomSelect(select, true);
        return;
      } else if (event.key === "Tab") {
        closeCustomSelect(select);
        return;
      } else {
        return;
      }
      event.preventDefault();
      options[nextIndex]?.focus();
    });
    select.addEventListener("change", () => syncCustomSelect(select));
  });

  document.addEventListener("pointerdown", event => {
    if (event.target instanceof Element && event.target.closest(".select-control[data-open]")) return;
    document.querySelectorAll(".select-control[data-open] select.select-native").forEach(select => closeCustomSelect(select));
  });
  window.addEventListener("resize", () => {
    document.querySelectorAll(".select-control[data-open] select.select-native").forEach(select => closeCustomSelect(select));
  });
}

function updatePlanLinkFields() {
  const video = videos.find(item => item.id === document.getElementById("workoutVideo").value);
  const weekField = document.getElementById("planWeekField");
  const weekSelect = document.getElementById("planWeek");
  const weekHint = document.getElementById("planWeekHint");
  const cycleInput = document.getElementById("planCycle");
  const workoutHint = document.getElementById("workoutVideoHint");
  const editId = document.getElementById("editId").value;
  const editingSession = editId ? fitnessService.getSession(editId) : null;
  const currentPosition = getCurrentCycleState();
  const cycle = video
    ? editingSession?.videoId ? editingSession.planCycle || 1 : currentPosition.cycle
    : null;
  weekField.hidden = !video;
  weekSelect.disabled = !video;
  weekSelect.required = Boolean(video);
  cycleInput.value = cycle ? String(cycle) : "";
  syncCustomSelect(weekSelect);
  workoutHint.textContent = video
    ? `Cycle ${cycle} is active. Select the week this workout belongs to.`
    : `Current position: Cycle ${currentPosition.cycle} · Week ${currentPosition.week}. Choose a FORM video to link this workout to the plan.`;
  if (video) {
    const dayIndex = videos.indexOf(video);
    weekHint.textContent = `Saving completes Cycle ${cycle} · Week ${weekSelect.value} · ${days[dayIndex].name} ${days[dayIndex].title}.`;
  } else {
    weekHint.textContent = "";
  }
}

document.getElementById("workoutVideo").addEventListener("change", () => {
  const selectedVideo = videos.find(video => video.id === document.getElementById("workoutVideo").value);
  const nameInput = document.getElementById("workoutName");
  if (!nameInput.value.trim() || nameInput.value === selectedVideoName) {
    nameInput.value = selectedVideo?.title || "";
  }
  selectedVideoName = selectedVideo?.title || "";
  updatePlanLinkFields();
});
document.getElementById("planWeek").addEventListener("change", updatePlanLinkFields);

function addExerciseRow(name = "", sets = "", reps = "") {
  if (document.querySelectorAll(".exercise-row").length >= 100) return;
  const row = document.createElement("div");
  row.className = "exercise-row";
  const exercise = document.createElement("input");
  exercise.type = "text";
  exercise.placeholder = "e.g. Goblet squat";
  exercise.value = name;
  exercise.required = true;
  exercise.maxLength = 100;
  exercise.setAttribute("aria-label", "Exercise name");
  const setInput = document.createElement("input");
  setInput.type = "number";
  setInput.placeholder = "3";
  setInput.min = "1";
  setInput.max = "100";
  setInput.step = "1";
  setInput.value = sets;
  setInput.required = true;
  setInput.setAttribute("aria-label", "Number of sets");
  const repsInput = document.createElement("input");
  repsInput.type = "text";
  repsInput.placeholder = "8–12";
  repsInput.value = reps;
  repsInput.maxLength = 30;
  repsInput.required = true;
  repsInput.setAttribute("aria-label", "Repetitions");
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove-exercise";
  remove.setAttribute("aria-label", "Remove exercise");
  remove.title = "Remove exercise";
  remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>';
  remove.addEventListener("click", () => {
    row.remove();
    formDirty = true;
    updateRemoveButtons();
  });
  row.append(exercise, setInput, repsInput, remove);
  document.getElementById("exerciseRows").appendChild(row);
  updateRemoveButtons();
}

document.getElementById("addExercise").addEventListener("click", () => {
  addExerciseRow();
  formDirty = true;
  document.querySelector(".exercise-row:last-child input")?.focus();
});

function resetForm(force = false) {
  if (formDirty && !force && !window.confirm("Discard your unsaved workout changes?")) return false;
  document.getElementById("workoutForm").reset();
  document.getElementById("editId").value = "";
  selectedVideoName = "";
  document.getElementById("planWeek").value = String(selectedWeek);
  updatePlanLinkFields();
  syncCustomSelects();
  const date = document.getElementById("workoutDate");
  date.value = todayISO();
  date.max = todayISO();
  document.getElementById("exerciseRows").replaceChildren();
  addExerciseRow();
  document.getElementById("saveWorkout").textContent = "Save workout";
  document.getElementById("cancelEdit").hidden = true;
  document.getElementById("formHeading").textContent = "Log a workout";
  formDirty = false;
  return true;
}

document.getElementById("cancelEdit").addEventListener("click", () => {
  if (resetForm()) showToast("Editing canceled");
});

document.getElementById("workoutForm").addEventListener("input", event => {
  if (event.target.id !== "editId") formDirty = true;
});
document.getElementById("workoutForm").addEventListener("change", event => {
  if (event.target.id !== "editId") formDirty = true;
});

document.getElementById("workoutForm").addEventListener("submit", async event => {
  event.preventDefault();
  const name = document.getElementById("workoutName").value.trim();
  const date = document.getElementById("workoutDate").value;
  const editId = document.getElementById("editId").value;
  const videoId = document.getElementById("workoutVideo").value;
  const planCycle = videoId ? Number(document.getElementById("planCycle").value) : null;
  const planWeek = videoId ? Number(document.getElementById("planWeek").value) : null;
  const rows = [...document.querySelectorAll(".exercise-row")];
  const exercises = rows.map(row => {
    const inputs = row.querySelectorAll("input");
    return { name: inputs[0].value.trim(), sets: inputs[1].value, reps: inputs[2].value.trim() };
  });
  const nameInput = document.getElementById("workoutName");
  const dateInput = document.getElementById("workoutDate");
  nameInput.setCustomValidity(name ? "" : "Enter a name for this workout.");
  dateInput.setCustomValidity(date && isValidISODate(date) ? "" : "Choose a valid workout date.");
  if (!name || name.length > 100) {
    nameInput.focus();
    showToast("Enter a workout name up to 100 characters.", "error");
    return;
  }
  if (!date || !isValidISODate(date) || date > todayISO()) {
    dateInput.focus();
    showToast("Choose a valid date that is not in the future.", "error");
    return;
  }
  if (videoId && (!videos.some(video => video.id === videoId) || !Number.isSafeInteger(planCycle) || planCycle < 1 || !Number.isInteger(planWeek) || planWeek < 1 || planWeek > PLAN_WEEKS)) {
    document.getElementById("planWeek").focus();
    showToast("Choose a valid cycle and plan week for this workout video.", "error");
    return;
  }
  if (!exercises.length || exercises.some(exercise => !exercise.name || !exercise.sets || !Number.isInteger(Number(exercise.sets)) || Number(exercise.sets) < 1 || Number(exercise.sets) > 100 || !exercise.reps)) {
    const firstInvalid = rows.find(row => {
      const fields = row.querySelectorAll("input");
      return !fields[0].value.trim() || !fields[1].value || !Number.isInteger(Number(fields[1].value)) || Number(fields[1].value) < 1 || Number(fields[1].value) > 100 || !fields[2].value.trim();
    });
    firstInvalid?.querySelector("input")?.focus();
    showToast("Complete each exercise name, sets, and reps.", "error");
    return;
  }
  const previousPosition = getCurrentCycleState();
  const session = { id: editId || (window.crypto?.randomUUID ? window.crypto.randomUUID() : `session-${Date.now()}-${Math.random().toString(16).slice(2)}`), name, date, exercises, notes: document.getElementById("workoutNotes").value.trim(), videoId, planCycle, planWeek };
  const saved = await (editId ? fitnessService.updateSession(session) : fitnessService.createSession(session));
  if (saved) {
    const currentPosition = getCurrentCycleState();
    if (currentPosition.cycle !== previousPosition.cycle || currentPosition.week !== previousPosition.week) {
      selectedCycle = currentPosition.cycle;
      selectedWeek = currentPosition.week;
    } else if (videoId) {
      selectedWeek = planWeek;
    }
    resetForm(true);
  }
});

function editSession(id) {
  const session = fitnessService.getSession(id);
  if (!session) return;
  if (formDirty && !window.confirm("Discard your current unsaved changes and edit this workout?")) return;
  resetForm(true);
  navigate("tracker", { force: true });
  document.getElementById("editId").value = session.id;
  document.getElementById("workoutName").value = session.name;
  document.getElementById("workoutDate").value = session.date;
  document.getElementById("workoutNotes").value = session.notes || "";
  document.getElementById("workoutVideo").value = session.videoId || "";
  document.getElementById("planCycle").value = String(session.planCycle || "");
  document.getElementById("planWeek").value = String(session.planWeek || 1);
  if (session.planWeek) selectedWeek = session.planWeek;
  selectedVideoName = videos.find(video => video.id === session.videoId)?.title || "";
  updatePlanLinkFields();
  syncCustomSelects();
  document.getElementById("exerciseRows").replaceChildren();
  session.exercises.forEach(exercise => addExerciseRow(exercise.name, exercise.sets, exercise.reps));
  document.getElementById("saveWorkout").textContent = "Update workout";
  document.getElementById("cancelEdit").hidden = false;
  document.getElementById("formHeading").textContent = "Edit workout";
  formDirty = false;
  document.getElementById("workoutName").focus({ preventScroll: true });
}

async function deleteSession(id) {
  const session = fitnessService.getSession(id);
  if (!session || !window.confirm(`Delete “${session.name}” from your workout history?`)) return;
  if (await fitnessService.deleteSession(id) && document.getElementById("editId").value === id) resetForm(true);
}

function renderHistory() {
  const list = document.getElementById("historyList");
  const sessions = sortNewestFirst(fitnessService.getSessions());
  document.getElementById("historyCount").textContent = `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`;
  list.replaceChildren();
  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = '<span class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 8v8M3.5 10v4M17.5 8v8M20.5 10v4M6.5 12h11"/></svg></span><h3>No workouts recorded yet</h3><p>Your saved sessions will show up here, newest first.</p><button class="primary-button" type="button" data-navigate="tracker"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Log your first workout</button>';
    empty.querySelector("[data-navigate]").addEventListener("click", () => navigate("tracker"));
    list.appendChild(empty);
    return;
  }
  const fragment = document.createDocumentFragment();
  sessions.forEach(session => {
    const item = document.createElement("article");
    item.className = "history-item";
    const badge = document.createElement("span");
    badge.className = "history-badge";
    badge.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 8v8M3.5 10v4M17.5 8v8M20.5 10v4M6.5 12h11"/></svg>';
    const details = document.createElement("div");
    details.className = "history-info";
    const title = document.createElement("h3");
    title.textContent = session.name;
    const meta = document.createElement("p");
    const count = session.exercises.length;
    meta.textContent = `${formatDate(session.date, { weekday: "short" })} · ${count} ${count === 1 ? "exercise" : "exercises"}`;
    const linkedVideo = videos.find(video => video.id === session.videoId);
    if (linkedVideo && session.planWeek) {
      const dayIndex = videos.indexOf(linkedVideo);
      meta.textContent += ` · Cycle ${session.planCycle || 1} · Week ${session.planWeek} · ${days[dayIndex].name}`;
    }
    details.append(title, meta);
    const exerciseLine = document.createElement("p");
    exerciseLine.className = "history-exercises";
    exerciseLine.textContent = session.exercises.map(exercise => exercise.name).join(" · ");
    const actions = document.createElement("div");
    actions.className = "history-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "row-action";
    edit.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16.5-.8 4.3 4.3-.8L19.8 7.7a2.1 2.1 0 0 0-3-3L4 16.5Z"/><path d="m15.5 6 3 3"/></svg><span>Edit</span>';
    edit.setAttribute("aria-label", `Edit ${session.name}`);
    edit.addEventListener("click", () => editSession(session.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "row-action delete-action";
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14m-9 0V4h4v3m3 0-.8 13H7.8L7 7m3.5 3v6m3-6v6"/></svg><span>Delete</span>';
    remove.setAttribute("aria-label", `Delete ${session.name}`);
    remove.addEventListener("click", () => deleteSession(session.id));
    actions.append(edit, remove);
    item.append(badge, details, exerciseLine, actions);
    fragment.appendChild(item);
  });
  list.appendChild(fragment);
}

function getDailyActivity(daysBack = 7) {
  const result = [];
  const today = new Date();
  const sessions = fitnessService.getSessions();
  for (let offset = daysBack - 1; offset >= 0; offset -= 1) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset, 12);
    const iso = toISODate(date);
    result.push({ label: date.toLocaleDateString(undefined, { weekday: "short" }), fullLabel: formatDate(iso, { weekday: "long", month: "long" }), date: iso, count: sessions.filter(session => session.date === iso).length });
  }
  return result;
}

function renderChart(id, values, emptyLabel = "No sessions logged") {
  const chart = document.getElementById(id);
  chart.replaceChildren();
  const max = Math.max(1, ...values.map(item => item.count));
  values.forEach(item => {
    const column = document.createElement("div");
    column.className = `chart-column${item.date === todayISO() ? " chart-today" : ""}`;
    const value = document.createElement("span");
    value.className = "chart-value";
    value.textContent = String(item.count);
    const track = document.createElement("div");
    track.className = "chart-bar-track";
    const bar = document.createElement("div");
    bar.className = `chart-bar${item.count ? " has-value" : ""}`;
    bar.style.height = item.count ? `${Math.max(10, item.count / max * 100)}%` : "5px";
    bar.title = `${item.fullLabel || item.label}: ${item.count} ${item.count === 1 ? "session" : "sessions"}`;
    track.appendChild(bar);
    const label = document.createElement("span");
    label.className = "chart-label";
    label.textContent = item.label;
    column.append(value, track, label);
    chart.appendChild(column);
  });
  chart.dataset.empty = String(values.every(item => item.count === 0));
  chart.setAttribute("aria-label", values.map(item => `${item.fullLabel || item.label}: ${item.count} ${item.count === 1 ? "session" : "sessions"}`).join("; ") || emptyLabel);
}

function getMonthActivity(date = new Date()) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const firstDay = new Date(year, month, 1, 12);
  const lastDay = new Date(year, month + 1, 0, 12);
  const groups = [];
  const sessions = fitnessService.getSessions();
  let weekStart = getWeekStart(firstDay);
  while (weekStart <= lastDay) {
    const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6, 12);
    const first = weekStart < firstDay ? firstDay : weekStart;
    const last = weekEnd > lastDay ? lastDay : weekEnd;
    const startISO = toISODate(first);
    const endISO = toISODate(last);
    const count = sessions.filter(session => session.date >= startISO && session.date <= endISO).length;
    groups.push({ label: `${first.getDate()}–${last.getDate()}`, fullLabel: `${first.getDate()}–${last.getDate()} ${date.toLocaleDateString(undefined, { month: "long" })}`, count });
    weekStart = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7, 12);
  }
  return groups;
}

function countThisMonth() {
  const now = new Date();
  const start = toISODate(new Date(now.getFullYear(), now.getMonth(), 1, 12));
  const end = toISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0, 12));
  return fitnessService.getSessions().filter(session => session.date >= start && session.date <= end).length;
}

function renderRecentActivity() {
  const target = document.getElementById("recentActivity");
  const sessions = fitnessService.getSessions();
  target.replaceChildren();
  const recent = sortNewestFirst(sessions).slice(0, 3);
  if (!recent.length) {
    const empty = document.createElement("div");
    empty.className = "recent-empty";
    empty.innerHTML = '<span class="recent-empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 8v8M3.5 10v4M17.5 8v8M20.5 10v4M6.5 12h11"/></svg></span><div><strong>Your first session goes here</strong><span>Log a workout to start your history.</span></div>';
    target.appendChild(empty);
    return;
  }
  recent.forEach(session => {
    const row = document.createElement("div");
    row.className = "recent-row";
    const marker = document.createElement("span");
    marker.className = "recent-marker";
    marker.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 8v8M3.5 10v4M17.5 8v8M20.5 10v4M6.5 12h11"/></svg>';
    const copy = document.createElement("div");
    copy.className = "recent-copy";
    const name = document.createElement("strong");
    name.textContent = session.name;
    const meta = document.createElement("span");
    meta.textContent = `${formatDate(session.date)} · ${session.exercises.length} ${session.exercises.length === 1 ? "exercise" : "exercises"}`;
    copy.append(name, meta);
    const arrow = document.createElement("span");
    arrow.className = "recent-arrow";
    arrow.textContent = "↗";
    row.append(marker, copy, arrow);
    target.appendChild(row);
  });
}

function renderDashboard() {
  const currentPosition = getCurrentCycleState();
  const completed = getCompletedCount();
  const sessions = fitnessService.getSessions();
  const percent = Math.round(completed / PLAN_DAYS * 100);
  document.getElementById("totalWorkouts").textContent = String(sessions.length);
  document.getElementById("weekWorkouts").textContent = String(getSessionsThisWeek());
  document.getElementById("completedDays").innerHTML = `${completed}<span class="stat-suffix">/ 30</span>`;
  document.getElementById("planPercent").textContent = `${percent}%`;
  document.getElementById("planCount").textContent = `${completed} of ${PLAN_DAYS} days this cycle`;
  document.getElementById("dashboardCycleStatus").textContent = `Cycle ${currentPosition.cycle} · Week ${currentPosition.week} · active`;
  document.getElementById("planBar").style.width = `${percent}%`;
  document.getElementById("planRing").style.setProperty("--progress", `${percent * 3.6}deg`);
  document.getElementById("planRing").setAttribute("aria-label", `${percent} percent of Cycle ${currentPosition.cycle} complete`);
  const todayIndex = getTodayIndex();
  const today = days[todayIndex];
  document.getElementById("todayTag").textContent = today.name.toUpperCase();
  document.getElementById("todayTitle").textContent = today.title;
  document.getElementById("todayDescription").textContent = today.description;
  document.getElementById("todayDate").textContent = formatDate(todayISO(), { weekday: "long", month: "long" });
  document.getElementById("welcomeSubtitle").textContent = todayIndex === 6 ? "Take a moment to recover. Your next training day is Sunday." : "A little progress each day adds up.";
  renderChart("dashboardChart", getDailyActivity());
  renderRecentActivity();
}

function renderProgress() {
  const currentPosition = getCurrentCycleState();
  const completed = getCompletedCount();
  const sessions = fitnessService.getSessions();
  document.getElementById("progressTotal").textContent = String(sessions.length);
  document.getElementById("progressPlan").textContent = `${Math.round(completed / PLAN_DAYS * 100)}%`;
  document.getElementById("progressPlanNote").textContent = `${completed} of ${PLAN_DAYS} days in current cycle`;
  document.getElementById("cyclesCompleted").textContent = String(currentPosition.cyclesCompleted);
  document.getElementById("cyclesCompletedNote").textContent = `Cycle ${currentPosition.cycle} · Week ${currentPosition.week} in progress`;
  const monthCount = countThisMonth();
  renderChart("progressChart", getDailyActivity());
  const month = new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const monthly = getMonthActivity();
  document.getElementById("monthlyTitle").textContent = month;
  document.getElementById("monthlyTotal").textContent = `${monthCount} ${monthCount === 1 ? "session" : "sessions"}`;
  renderChart("monthlyChart", monthly);
  const title = document.getElementById("progressSummaryTitle");
  const body = document.getElementById("progressSummaryText");
  title.textContent = `Cycle ${currentPosition.cycle} · Week ${currentPosition.week}`;
  body.textContent = `${completed} of ${PLAN_DAYS} workout days completed in this cycle. ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"} are preserved across all cycles.`;
}

function formatTimer(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function updateSessionTimer() {
  document.getElementById("sessionTimer").textContent = formatTimer(sessionTimerSeconds);
  document.getElementById("pauseSessionTimer").disabled = !sessionTimerInterval;
  document.getElementById("startSessionTimer").disabled = Boolean(sessionTimerInterval);
  localStorage.setItem("fitness_live_session", JSON.stringify({ seconds: sessionTimerSeconds, running: Boolean(sessionTimerInterval), updatedAt: Date.now() }));
}

function startSessionTimer() {
  if (sessionTimerInterval) return;
  sessionTimerInterval = window.setInterval(() => {
    sessionTimerSeconds += 1;
    updateSessionTimer();
  }, 1000);
  updateSessionTimer();
}

function pauseSessionTimer() {
  window.clearInterval(sessionTimerInterval);
  sessionTimerInterval = null;
  updateSessionTimer();
}

function resetSessionTimer() {
  pauseSessionTimer();
  sessionTimerSeconds = 0;
  updateSessionTimer();
}

function updateRestTimer() {
  const display = document.getElementById("restTimerDisplay");
  display.textContent = `${String(Math.floor(restTimerRemaining / 60)).padStart(2, "0")}:${String(restTimerRemaining % 60).padStart(2, "0")}`;
  document.getElementById("pauseRestTimer").disabled = !restTimerInterval;
  document.getElementById("startRestTimer").disabled = Boolean(restTimerInterval);
  if (restTimerRemaining === 0) {
    window.clearInterval(restTimerInterval);
    restTimerInterval = null;
    showToast("Rest timer complete");
  }
  localStorage.setItem("fitness_rest_timer", JSON.stringify({ remaining: restTimerRemaining, running: Boolean(restTimerInterval), duration: restTimerSeconds, updatedAt: Date.now() }));
}

function startRestTimer() {
  if (restTimerInterval) return;
  if (restTimerRemaining <= 0) restTimerRemaining = restTimerSeconds;
  restTimerInterval = window.setInterval(() => {
    restTimerRemaining = Math.max(0, restTimerRemaining - 1);
    updateRestTimer();
  }, 1000);
  updateRestTimer();
}

function pauseRestTimer() {
  window.clearInterval(restTimerInterval);
  restTimerInterval = null;
  updateRestTimer();
}

function resetRestTimer() {
  window.clearInterval(restTimerInterval);
  restTimerInterval = null;
  restTimerRemaining = restTimerSeconds;
  updateRestTimer();
}

function restoreTimers() {
  try {
    const live = JSON.parse(localStorage.getItem("fitness_live_session") || "null");
    if (live && Number.isFinite(live.seconds)) {
      const elapsed = live.running ? Math.max(0, Math.floor((Date.now() - live.updatedAt) / 1000)) : 0;
      sessionTimerSeconds = live.seconds + elapsed;
      if (live.running) startSessionTimer();
      else updateSessionTimer();
    }
    const rest = JSON.parse(localStorage.getItem("fitness_rest_timer") || "null");
    if (rest) {
      restTimerSeconds = rest.duration || 90;
      document.getElementById("restDuration").value = String(restTimerSeconds);
      syncCustomSelect(document.getElementById("restDuration"));
      restTimerRemaining = Math.max(0, rest.remaining - (rest.running ? Math.max(0, Math.floor((Date.now() - rest.updatedAt) / 1000)) : 0));
      if (rest.running && restTimerRemaining > 0) startRestTimer();
      else updateRestTimer();
    }
  } catch (error) {
    console.warn("Timer state could not be restored.", error);
  }
}

function renderAll() {
  renderPlan();
  renderDashboard();
  renderHistory();
  renderProgress();
}
document.getElementById("startSessionTimer").addEventListener("click", startSessionTimer);
document.getElementById("pauseSessionTimer").addEventListener("click", pauseSessionTimer);
document.getElementById("resetSessionTimer").addEventListener("click", resetSessionTimer);
document.getElementById("startRestTimer").addEventListener("click", startRestTimer);
document.getElementById("pauseRestTimer").addEventListener("click", pauseRestTimer);
document.getElementById("resetRestTimer").addEventListener("click", resetRestTimer);
document.getElementById("restDuration").addEventListener("change", event => {
  restTimerSeconds = Number(event.target.value);
  pauseRestTimer();
  restTimerRemaining = restTimerSeconds;
  updateRestTimer();
});

document.getElementById("exportBtn").addEventListener("click", () => {
  const backup = fitnessService.exportBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `form-backup-${todayISO()}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Workout backup exported");
});

document.getElementById("importFile").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("The selected file is larger than 5 MB.");
    const imported = JSON.parse(await file.text());
    const normalized = fitnessService.validateBackup(imported);
    const resetLegacyProgress = Number(imported.version || 0) < DATA_VERSION && imported.completed.length > 0;
    if (formDirty && !window.confirm("Import this backup and discard your unsaved workout changes?")) return;
    if (!window.confirm("Import this backup? It will replace the workout data saved in this browser.")) return;
    localStorage.setItem("fitness_custom_exercises", JSON.stringify(Array.isArray(imported.customExercises) ? imported.customExercises : []));
    if (await fitnessService.replaceData(normalized)) {
      resetForm(true);
      showToast(resetLegacyProgress
        ? "Backup imported; plan progress now follows logged workout videos."
        : "Backup imported successfully");
    }
  } catch (error) {
    showToast(error instanceof SyntaxError ? "This file is not valid JSON." : error.message || "Unable to import this backup.", "error");
  } finally {
    event.target.value = "";
  }
});

document.getElementById("resetBtn").addEventListener("click", async () => {
  if (!window.confirm("Reset all workout sessions and plan completion? This cannot be undone.")) return;
  if (formDirty && !window.confirm("You also have unsaved changes in the workout tracker. Discard them and reset your saved data?")) return;
  if (await fitnessService.resetWorkoutData()) {
    resetForm(true);
  }
});

async function initializeApp() {
  document.documentElement.classList.remove("unlock-pending");
  document.body.classList.remove("unlock-pending");
  document.getElementById("unlockScreen")?.remove();
  document.querySelector(".app-shell").inert = false;
  try {
    localStorage.removeItem("fitness_access_unlocked");
  } catch (error) {
    console.warn("The obsolete FORM access state could not be cleared.", error);
  }

  const now = new Date();
  document.getElementById("currentDate").textContent = now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  document.getElementById("workoutDate").max = todayISO();
  populateWorkoutVideoOptions();
  initializeCustomSelects();
  await hydrateIndexedDB();
  await removeLegacyServiceWorker();
  applyTheme();
  applySidebarState();
  closeMobileNav({ restoreFocus: false });
  resetForm(true);
  renderVideos();
  renderAll();
  restoreTimers();
  if (legacyPlanProgressNotice) {
    showToast("Plan progress now comes from logged workouts; previous manual checkmarks were cleared.");
  }
}

initializeApp();
