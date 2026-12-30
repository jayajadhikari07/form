"use strict";

const STORAGE_KEY = "fitness_training_space_v2";
const RECOVERY_META_KEY = "fitness_training_space_v2_meta";
const SYNC_SIGNAL_KEY = "fitness_training_space_sync_signal";
const SYNC_CHANNEL_NAME = "form_training_space_sync";
const DATA_VERSION = 6;
const LEGACY_DATA_VERSION = 5;
const PLAN_WEEKS = 5;
const PLAN_DAYS = 30;
const DATABASE_NAME = "fitness-training-space";
const DATABASE_VERSION = 1;
const DATABASE_STORES = ["preferences", "workoutPlans", "exerciseLibrary", "workoutSessions", "exerciseSets", "workoutHistory", "calendarRecords", "personalRecords", "progress", "appData"];
const PALETTES = [
  { id: "monochrome", name: "Monochrome" }
];
const LEGACY_PALETTE_IDS = new Set(["winter", "spring", "summer", "autumn", "monochrome"]);
const WEEKDAYS_SUN_SAT = [
  { id: 7, name: "Sunday", short: "Sun" },
  { id: 1, name: "Monday", short: "Mon" },
  { id: 2, name: "Tuesday", short: "Tue" },
  { id: 3, name: "Wednesday", short: "Wed" },
  { id: 4, name: "Thursday", short: "Thu" },
  { id: 5, name: "Friday", short: "Fri" },
  { id: 6, name: "Saturday", short: "Sat" }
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
let hydrationState = "loading"; // "loading" | "ready" | "error"
let storageMode = "loading"; // "loading" | "indexeddb" | "localstorage" | "blocked"
let knownRevision = null;
let isSavingWorkout = false;
let isSavingLibrarySession = false;
let syncChannel = null;
let syncInProgress = false;
let trackerMode = "library";
let trackerVideoPlaying = false;
let libModalUploadedThumbnail = "";
let scheduleWeekOffset = 0;
let planViewMode = "auto"; // "auto" | "overview" | "detail"
let selectedPlanViewType = null; // "weekly" | "custom" | null
let calendarViewYear = new Date().getFullYear();
let calendarViewMonth = new Date().getMonth();
let selectedCalendarDate = null;
let confirmModalResolver = null;
let lastFocusedBeforeModal = null;
let replacingUnavailableContext = null;
let lastSessionTimerPersistAt = 0;
let lastRestTimerPersistAt = 0;
let timerStorageWarned = false;
const TIMER_PERSIST_INTERVAL_MS = 5000;
const DEFAULT_REST_SECONDS = 90;
const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024;
const TARGET_THUMB_DATA_URL_MAX = 200000; // ~150 KB binary JPEG

const TAB_ID = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
  ? crypto.randomUUID()
  : `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;

class ConflictError extends Error {
  constructor(latestValue, latestRevision) {
    super("Another browser tab saved newer changes.");
    this.name = "ConflictError";
    this.latestValue = latestValue;
    this.latestRevision = latestRevision;
  }
}

class CorruptDataError extends Error {
  constructor(message) {
    super(message);
    this.name = "CorruptDataError";
  }
}

function generateId(prefix = "id") {
  if (typeof window !== "undefined" && window.crypto && typeof window.crypto.randomUUID === "function") {
    return `${prefix}-${window.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function isSafeHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function isSafeImageDataUrl(value) {
  if (typeof value !== "string" || value.length > 600000) return false;
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value);
}

function isSafeThumbnailUrl(value) {
  return isSafeHttpUrl(value) || isSafeImageDataUrl(value);
}

function parseVideoInfo(rawUrl) {
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!isSafeHttpUrl(url)) {
    return { valid: false, provider: "unknown", videoId: "", url: "", thumbnailUrl: "", embedUrl: "" };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { valid: false, provider: "unknown", videoId: "", url: "", thumbnailUrl: "", embedUrl: "" };
  }
  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();

  // YouTube extraction
  let ytId = "";
  if (host === "youtu.be") {
    ytId = parsed.pathname.split("/").filter(Boolean)[0] || "";
  } else if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    if (parsed.pathname === "/watch") {
      ytId = parsed.searchParams.get("v") || "";
    } else if (/^\/(embed|shorts|live)\/([^/?#]+)/.test(parsed.pathname)) {
      ytId = parsed.pathname.split("/")[2] || "";
    }
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(ytId)) {
    return {
      valid: true,
      provider: "youtube",
      videoId: ytId,
      url,
      thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      embedUrl: `https://www.youtube.com/embed/${ytId}?rel=0`
    };
  }

  // Vimeo detection (embed supported; automatic thumbnail requires API so stays blank)
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const match = parsed.pathname.match(/\/(?:video\/)?(\d{5,12})/);
    if (match) {
      return {
        valid: true,
        provider: "vimeo",
        videoId: match[1],
        url,
        thumbnailUrl: "",
        embedUrl: `https://player.vimeo.com/video/${match[1]}`
      };
    }
  }

  return {
    valid: true,
    provider: "other",
    videoId: "",
    url,
    thumbnailUrl: "",
    embedUrl: ""
  };
}

function getEffectiveThumbnail(session) {
  if (!session) return "";
  if (session.customThumbnail && isSafeThumbnailUrl(session.customThumbnail)) return session.customThumbnail;
  if (session.thumbnailUrl && isSafeThumbnailUrl(session.thumbnailUrl)) return session.thumbnailUrl;
  return "";
}

function sortLibrarySessions(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) =>
    String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" }) ||
    String(a.id || "").localeCompare(String(b.id || ""))
  );
}

function defaultLibrarySessions() {
  return sortLibrarySessions(videos.map(video => ({
    id: video.id,
    title: video.title,
    description: video.description,
    videoUrl: `https://www.youtube.com/watch?v=${video.id}`,
    provider: "youtube",
    videoId: video.id,
    thumbnailUrl: `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
    customThumbnail: "",
    updatedAt: "2026-01-01T00:00:00.000Z"
  })));
}

function emptyWeeklyPlan(id = "weekly-default", name = "Weekly Workout Routine") {
  const daysMap = {};
  for (let wd = 1; wd <= 7; wd += 1) {
    daysMap[String(wd)] = { isRest: false, items: [] };
  }
  return {
    id,
    name,
    startDate: todayISO(),
    updatedAt: new Date().toISOString(),
    days: daysMap
  };
}

function emptyCustomPlan(id = "custom-default", name = "Custom Workout Schedule") {
  return {
    id,
    name,
    updatedAt: new Date().toISOString(),
    entries: []
  };
}

function emptyData() {
  return {
    version: DATA_VERSION,
    sessions: [],
    completed: [],
    theme: "dark",
    palette: "monochrome",
    sidebarCollapsed: false,
    setupCompleted: false,
    librarySessions: defaultLibrarySessions(),
    activePlan: null,
    weeklyPlan: null,
    customPlan: null,
    scheduledOccurrences: []
  };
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

function addDaysISO(iso, offsetDays) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() + offsetDays);
  return toISODate(d);
}

function getISOWeekday(isoDate) {
  const day = parseISODate(isoDate).getDay();
  return day === 0 ? 7 : day; // 1=Mon ... 7=Sun
}

function getSundayOfWeekISO(isoDate = todayISO()) {
  const day = parseISODate(isoDate).getDay(); // 0=Sun ... 6=Sat
  return addDaysISO(isoDate, -day);
}

function getWeekRangeISO(isoDate = todayISO()) {
  const start = getSundayOfWeekISO(isoDate);
  return { start, end: addDaysISO(start, 6) };
}

function getWeekdayName(wd) {
  return WEEKDAYS_SUN_SAT.find(item => item.id === Number(wd))?.name || "Day";
}

function getSessionPlanKey(session) {
  const dayIndex = videos.findIndex(video => video.id === session.videoId);
  if (dayIndex < 0 || !Number.isInteger(session.planWeek)) return null;
  return getDayKey(session.planCycle || 1, session.planWeek, dayIndex);
}

function getCompletedKeys(sessions) {
  return [...new Set(sessions.map(getSessionPlanKey).filter(Boolean))];
}

function normalizeExerciseItem(exercise, fallbackIndex = 0) {
  return {
    id: (exercise && typeof exercise.id === "string" && exercise.id.trim()) ? exercise.id.trim() : generateId("ex"),
    name: String(exercise?.name || "").trim(),
    sets: String(exercise?.sets ?? "").trim(),
    reps: String(exercise?.reps || "").trim()
  };
}

function validExerciseItem(exercise) {
  return Boolean(
    exercise &&
    typeof exercise.name === "string" && exercise.name.trim() && exercise.name.length <= 100 &&
    Number.isInteger(Number(exercise.sets)) && Number(exercise.sets) >= 1 && Number(exercise.sets) <= 100 &&
    typeof exercise.reps === "string" && exercise.reps.trim() && exercise.reps.length <= 30
  );
}

function validLibrarySessionItem(item) {
  if (!item || typeof item !== "object") return false;
  if (typeof item.id !== "string" || !item.id.trim()) return false;
  if (typeof item.title !== "string" || !item.title.trim() || item.title.length > 100) return false;
  if (!isSafeHttpUrl(item.videoUrl)) return false;
  return true;
}

function normalizeLibrarySession(item) {
  const info = parseVideoInfo(item.videoUrl);
  const customThumbnail = (typeof item.customThumbnail === "string" && isSafeThumbnailUrl(item.customThumbnail))
    ? item.customThumbnail.trim()
    : "";
  const thumbnailUrl = info.thumbnailUrl || ((typeof item.thumbnailUrl === "string" && isSafeThumbnailUrl(item.thumbnailUrl)) ? item.thumbnailUrl.trim() : "");
  return {
    id: String(item.id).trim(),
    title: item.title.trim(),
    description: typeof item.description === "string" ? item.description.trim().slice(0, 240) : "",
    videoUrl: info.url,
    provider: info.provider,
    videoId: info.videoId,
    thumbnailUrl,
    customThumbnail,
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString()
  };
}

function validSession(session, options = {}) {
  const allowFutureDate = options.allowFutureDate !== false;
  if (!session || typeof session !== "object" || typeof session.id !== "string" || !session.id.trim()) return false;
  if (typeof session.name !== "string" || !session.name.trim() || session.name.length > 100 || !isValidISODate(session.date)) return false;
  if (!allowFutureDate && session.date > todayISO()) return false;
  if (session.notes != null && (typeof session.notes !== "string" || session.notes.length > 2000)) return false;
  if (session.durationSeconds != null && (!Number.isFinite(Number(session.durationSeconds)) || Number(session.durationSeconds) < 0 || Number(session.durationSeconds) > 86400)) return false;

  const wType = session.workoutType === "library" ? "library" : "custom";

  if (wType === "library") {
    if (typeof session.librarySessionId !== "string" || !session.librarySessionId.trim()) return false;
    // Library workouts do NOT require exercises, sets, or repetitions.
    if (session.exercises != null && !Array.isArray(session.exercises)) return false;
    return true;
  }

  // Custom Workout Mode: exercises, sets, and reps are compulsory.
  if (!Array.isArray(session.exercises) || session.exercises.length < 1 || session.exercises.length > 100) return false;
  if (session.videoId != null && typeof session.videoId !== "string") return false;
  if (session.videoId) {
    if (!videos.some(video => video.id === session.videoId) || !Number.isInteger(session.planWeek) || session.planWeek < 1 || session.planWeek > PLAN_WEEKS) return false;
    if (session.planCycle != null && (!Number.isSafeInteger(session.planCycle) || session.planCycle < 1)) return false;
  } else if (session.planWeek != null || session.planCycle != null) {
    return false;
  }
  return session.exercises.every(validExerciseItem);
}

function normalizeSession(session) {
  const workoutType = session.workoutType === "library" ? "library" : "custom";
  const exercises = workoutType === "library"
    ? []
    : (Array.isArray(session.exercises) ? session.exercises.map((ex, i) => normalizeExerciseItem(ex, i)) : []);
  const durationSeconds = session.durationSeconds != null && Number.isFinite(Number(session.durationSeconds))
    ? Math.max(0, Math.round(Number(session.durationSeconds)))
    : null;
  const legacyVideoId = workoutType === "custom" && typeof session.videoId === "string" ? session.videoId : "";
  return {
    id: String(session.id),
    workoutType,
    name: session.name.trim(),
    date: session.date,
    exercises,
    notes: typeof session.notes === "string" ? session.notes.trim() : "",
    durationSeconds,
    librarySessionId: workoutType === "library"
      ? String(session.librarySessionId || "").trim()
      : null,
    plannedWorkoutId: typeof session.plannedWorkoutId === "string" && session.plannedWorkoutId.trim()
      ? session.plannedWorkoutId.trim()
      : null,
    videoId: legacyVideoId,
    planCycle: legacyVideoId ? Number(session.planCycle || 1) : null,
    planWeek: legacyVideoId ? Number(session.planWeek) : null
  };
}

function normalizePlanTemplateItem(item) {
  if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id.trim()) return null;
  const effectiveFrom = isValidISODate(item.effectiveFrom) ? item.effectiveFrom : "";
  const workoutType = item.workoutType === "library" ? "library" : "custom";
  if (workoutType === "library") {
    if (typeof item.librarySessionId !== "string" || !item.librarySessionId.trim()) return null;
    return {
      id: item.id.trim(),
      workoutType: "library",
      librarySessionId: item.librarySessionId.trim(),
      name: typeof item.name === "string" ? item.name.trim() : "",
      exercises: [],
      unavailableSessionName: typeof item.unavailableSessionName === "string" ? item.unavailableSessionName.trim() : "",
      ...(effectiveFrom ? { effectiveFrom } : {})
    };
  }
  const exercises = Array.isArray(item.exercises) ? item.exercises.filter(validExerciseItem).map((ex, i) => normalizeExerciseItem(ex, i)) : [];
  if (!item.name || !String(item.name).trim() || !exercises.length) return null;
  return {
    id: item.id.trim(),
    workoutType: "custom",
    librarySessionId: null,
    name: String(item.name).trim().slice(0, 100),
    exercises,
    unavailableSessionName: "",
    ...(effectiveFrom ? { effectiveFrom } : {})
  };
}

function normalizeWeeklyPlan(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const plan = emptyWeeklyPlan(
    typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId("wplan"),
    typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : "Weekly Workout Routine"
  );
  plan.startDate = isValidISODate(raw.startDate) ? raw.startDate : todayISO();
  plan.updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString();
  for (let wd = 1; wd <= 7; wd += 1) {
    const srcDay = raw.days && raw.days[String(wd)];
    if (!srcDay || typeof srcDay !== "object") continue;
    const items = Array.isArray(srcDay.items)
      ? srcDay.items.map(normalizePlanTemplateItem).filter(Boolean)
      : [];
    const seen = new Set();
    const deduped = items.filter(it => {
      if (seen.has(it.id)) return false;
      seen.add(it.id);
      return true;
    });
    plan.days[String(wd)] = {
      isRest: srcDay.isRest === true,
      items: deduped
    };
  }
  return plan;
}

function normalizeCustomPlanEntry(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id.trim()) return null;
  if (!isValidISODate(entry.date)) return null;
  const workoutType = entry.workoutType === "library" ? "library" : "custom";
  const allowedStatuses = new Set(["upcoming", "completed", "skipped"]);
  const rawStatus = entry.status === "missed" ? "upcoming" : entry.status;
  const status = allowedStatuses.has(rawStatus) ? rawStatus : "upcoming";
  const originalDate = isValidISODate(entry.originalDate) ? entry.originalDate : entry.date;
  if (workoutType === "library") {
    if (typeof entry.librarySessionId !== "string" || !entry.librarySessionId.trim()) return null;
    return {
      id: entry.id.trim(),
      date: entry.date,
      originalDate,
      workoutType: "library",
      librarySessionId: entry.librarySessionId.trim(),
      name: typeof entry.name === "string" ? entry.name.trim() : "",
      exercises: [],
      status,
      completedDate: isValidISODate(entry.completedDate) ? entry.completedDate : null,
      workoutRecordId: typeof entry.workoutRecordId === "string" && entry.workoutRecordId.trim() ? entry.workoutRecordId.trim() : null,
      unavailableSessionName: typeof entry.unavailableSessionName === "string" ? entry.unavailableSessionName.trim() : ""
    };
  }
  const exercises = Array.isArray(entry.exercises) ? entry.exercises.filter(validExerciseItem).map((ex, i) => normalizeExerciseItem(ex, i)) : [];
  if (!entry.name || !String(entry.name).trim() || !exercises.length) return null;
  return {
    id: entry.id.trim(),
    date: entry.date,
    originalDate,
    workoutType: "custom",
    librarySessionId: null,
    name: String(entry.name).trim().slice(0, 100),
    exercises,
    status,
    completedDate: isValidISODate(entry.completedDate) ? entry.completedDate : null,
    workoutRecordId: typeof entry.workoutRecordId === "string" && entry.workoutRecordId.trim() ? entry.workoutRecordId.trim() : null,
    unavailableSessionName: ""
  };
}

function normalizeCustomPlan(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entries = Array.isArray(raw.entries) ? raw.entries.map(normalizeCustomPlanEntry).filter(Boolean) : [];
  const seen = new Set();
  const deduped = entries.filter(e => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId("cplan"),
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : "Custom Workout Schedule",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    entries: deduped
  };
}

function normalizeOccurrence(occ) {
  if (!occ || typeof occ !== "object" || typeof occ.id !== "string" || !occ.id.trim()) return null;
  if (!isValidISODate(occ.date)) return null;
  const originalDate = isValidISODate(occ.originalDate) ? occ.originalDate : occ.date;
  const workoutType = occ.workoutType === "library" ? "library" : "custom";
  const allowedStatuses = new Set(["upcoming", "completed", "skipped"]);
  const rawStatus = occ.status === "missed" ? "upcoming" : occ.status;
  const status = allowedStatuses.has(rawStatus) ? rawStatus : "upcoming";
  return {
    id: occ.id.trim(),
    planId: typeof occ.planId === "string" ? occ.planId.trim() : "",
    planType: "weekly",
    templateItemId: typeof occ.templateItemId === "string" ? occ.templateItemId.trim() : "",
    date: occ.date,
    originalDate,
    workoutType,
    librarySessionId: workoutType === "library" && typeof occ.librarySessionId === "string" ? occ.librarySessionId.trim() : null,
    name: typeof occ.name === "string" ? occ.name.trim() : "",
    exercises: workoutType === "custom" && Array.isArray(occ.exercises) ? occ.exercises.filter(validExerciseItem).map((ex, i) => normalizeExerciseItem(ex, i)) : [],
    status,
    completedDate: isValidISODate(occ.completedDate) ? occ.completedDate : null,
    workoutRecordId: typeof occ.workoutRecordId === "string" && occ.workoutRecordId.trim() ? occ.workoutRecordId.trim() : null,
    unavailableSessionName: typeof occ.unavailableSessionName === "string" ? occ.unavailableSessionName.trim() : ""
  };
}

function normalizeActivePlan(raw, weeklyPlan, customPlan) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.type !== "weekly" && raw.type !== "custom") return null;
  if (raw.type === "weekly" && !weeklyPlan) return null;
  if (raw.type === "custom" && !customPlan) return null;
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : (raw.type === "weekly" ? weeklyPlan.id : customPlan.id),
    type: raw.type,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : (raw.type === "weekly" ? weeklyPlan.name : customPlan.name),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString()
  };
}

function normalizeData(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyData();
  const sourceSessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  // Preserve historical records even if a device clock or timezone shift makes dates appear future-dated.
  const sessions = sourceSessions.filter(session => validSession(session, { allowFutureDate: true })).map(normalizeSession);
  const completed = getCompletedKeys(sessions);

  // Only seed default library sessions when migrating from older versions where librarySessions never existed.
  const librarySessions = Array.isArray(raw.librarySessions)
    ? sortLibrarySessions(raw.librarySessions.filter(validLibrarySessionItem).map(normalizeLibrarySession))
    : defaultLibrarySessions();

  const weeklyPlan = normalizeWeeklyPlan(raw.weeklyPlan);
  const customPlan = normalizeCustomPlan(raw.customPlan);
  const activePlan = normalizeActivePlan(raw.activePlan, weeklyPlan, customPlan);
  const occSeen = new Set();
  const scheduledOccurrences = (Array.isArray(raw.scheduledOccurrences) ? raw.scheduledOccurrences.map(normalizeOccurrence).filter(Boolean) : [])
    .filter(occ => {
      if (occSeen.has(occ.id)) return false;
      occSeen.add(occ.id);
      return true;
    });

  return {
    version: DATA_VERSION,
    sessions,
    completed,
    theme: raw.theme === "light" ? "light" : "dark",
    palette: "monochrome",
    sidebarCollapsed: raw.sidebarCollapsed === true,
    setupCompleted: raw.setupCompleted === true,
    librarySessions,
    activePlan,
    weeklyPlan,
    customPlan,
    scheduledOccurrences
  };
}

function readRecoveryStorageState() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    return { exists: false, data: null, meta: null, error };
  }
  if (raw === null) {
    return { exists: false, data: null, meta: null, error: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new CorruptDataError("The LocalStorage recovery copy has an invalid structure.");
    }
  } catch (error) {
    return { exists: true, data: null, meta: null, error };
  }
  let meta = null;
  try {
    const rawMeta = localStorage.getItem(RECOVERY_META_KEY);
    if (rawMeta) {
      const parsedMeta = JSON.parse(rawMeta);
      if (parsedMeta && typeof parsedMeta === "object" && !Array.isArray(parsedMeta)) {
        meta = parsedMeta;
      }
    }
  } catch (error) {
    console.warn("Could not read LocalStorage recovery metadata.", error);
  }
  const needsLegacyNotice = Number(parsed?.version || 0) < LEGACY_DATA_VERSION && Array.isArray(parsed?.completed) && parsed.completed.length > 0;
  return { exists: true, data: normalizeData(parsed), rawVersion: Number(parsed?.version || 0), needsLegacyNotice, meta, error: null };
}

function clearRecoveryStorage() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.warn("Could not remove obsolete LocalStorage recovery copy.", error);
  }
  try {
    localStorage.removeItem(RECOVERY_META_KEY);
  } catch (error) {
    console.warn("Could not remove obsolete LocalStorage recovery metadata.", error);
  }
}

function loadData() {
  const recovery = readRecoveryStorageState();
  if (recovery.error) {
    console.warn("Saved FORM data could not be read.", recovery.error);
    return emptyData();
  }
  if (!recovery.exists || !recovery.data) return emptyData();
  legacyPlanProgressNotice = Boolean(recovery.needsLegacyNotice);
  return recovery.data;
}

const localStorageAdapter = {
  load: loadData,
  save(nextData, baseRevision = null) {
    const next = normalizeData(nextData);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    try {
      localStorage.setItem(RECOVERY_META_KEY, JSON.stringify({
        baseRevision: Number.isSafeInteger(baseRevision) && baseRevision >= 0 ? baseRevision : null,
        savedAt: new Date().toISOString()
      }));
    } catch (error) {
      console.warn("Could not save LocalStorage recovery metadata.", error);
    }
    return next;
  }
};

// Keep in-memory state empty and blocked until hydrateIndexedDB() verifies storage.
data = emptyData();
let persistedData = data;

function isValidSnapshotValue(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function getRecordRevision(record) {
  if (!record || typeof record !== "object") return 0;
  return Number.isSafeInteger(record.revision) && record.revision >= 0 ? record.revision : 0;
}

function setDatabaseStatusBanner(message, { showRetry = false, visible = true } = {}) {
  const banner = document.getElementById("dbStatusBanner");
  const text = document.getElementById("dbStatusMessage");
  const retry = document.getElementById("dbRetryBtn");
  if (!banner || !text || !retry) return;
  text.textContent = message || "";
  retry.hidden = !showRetry;
  banner.hidden = !visible;
}

function broadcastDataRevision(revision) {
  const payload = { revision, sourceTabId: TAB_ID, at: Date.now() };
  try {
    syncChannel?.postMessage(payload);
  } catch (error) {
    console.warn("Could not broadcast update via BroadcastChannel.", error);
  }
  try {
    localStorage.setItem(SYNC_SIGNAL_KEY, JSON.stringify(payload));
  } catch (error) {
    console.warn("Could not broadcast update via storage signal.", error);
  }
}

function openDatabase() {
  if (!("indexedDB" in window)) return Promise.reject(Object.assign(new Error("IndexedDB is not available in this browser."), { code: "IDB_UNAVAILABLE" }));
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      reject(error || new Error("Could not open IndexedDB."));
      return;
    }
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
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        databasePromise = null;
      };
      db.onclose = () => {
        databasePromise = null;
      };
      resolve(db);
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
    let settled = false;
    const rejectOnce = error => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
    let transaction;
    try {
      transaction = db.transaction("appData", "readonly");
    } catch (error) {
      rejectOnce(error || new Error("Could not start IndexedDB read transaction."));
      return;
    }
    let requestSucceeded = false;
    let resultPayload = null;
    let request;
    try {
      request = transaction.objectStore("appData").get("snapshot");
    } catch (error) {
      rejectOnce(error || new Error("Could not read saved FORM data."));
      return;
    }
    request.onsuccess = () => {
      const record = request.result;
      if (record === undefined) {
        requestSucceeded = true;
        resultPayload = { found: false, value: null, revision: 0 };
        return;
      }
      if (!record || typeof record !== "object" || !isValidSnapshotValue(record.value)) {
        rejectOnce(new CorruptDataError("Saved FORM data in IndexedDB is invalid or unreadable."));
        return;
      }
      requestSucceeded = true;
      resultPayload = {
        found: true,
        value: record.value,
        revision: getRecordRevision(record)
      };
    };
    request.onerror = () => rejectOnce(request.error || new Error("Could not read saved FORM data."));
    transaction.onerror = () => rejectOnce(transaction.error || new Error("Could not read saved FORM data."));
    transaction.onabort = () => rejectOnce(transaction.error || new Error("Reading saved FORM data was aborted."));
    transaction.oncomplete = () => {
      if (!settled) {
        if (!requestSucceeded || !resultPayload) {
          rejectOnce(new Error("Database read completed without returning a verified result."));
          return;
        }
        settled = true;
        resolve(resultPayload);
      }
    };
  });
}

function areNonPreferenceFieldsEqual(a, b) {
  if (!a || !b) return false;
  return (
    a.version === b.version &&
    a.setupCompleted === b.setupCompleted &&
    JSON.stringify(a.sessions) === JSON.stringify(b.sessions) &&
    JSON.stringify(a.completed) === JSON.stringify(b.completed) &&
    JSON.stringify(a.librarySessions) === JSON.stringify(b.librarySessions) &&
    JSON.stringify(a.activePlan) === JSON.stringify(b.activePlan) &&
    JSON.stringify(a.weeklyPlan) === JSON.stringify(b.weeklyPlan) &&
    JSON.stringify(a.customPlan) === JSON.stringify(b.customPlan) &&
    JSON.stringify(a.scheduledOccurrences) === JSON.stringify(b.scheduledOccurrences)
  );
}

async function writeDatabaseSnapshot(snapshot, expectedRevision, options = {}) {
  const preferenceOnly = options?.preferenceOnly === true;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let settled = false;
    let failureError = null;
    let committedRevision = null;
    const rejectOnce = error => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
    const storesToOpen = preferenceOnly ? ["appData", "preferences"] : DATABASE_STORES;
    let transaction;
    try {
      transaction = db.transaction(storesToOpen, "readwrite");
    } catch (error) {
      rejectOnce(error || new Error("Could not start IndexedDB write transaction."));
      return;
    }
    const appDataStore = transaction.objectStore("appData");
    const getRequest = appDataStore.get("snapshot");
    getRequest.onerror = () => {
      failureError = getRequest.error || new Error("Could not verify current saved FORM data before writing.");
      try { transaction.abort(); } catch {}
    };
    getRequest.onsuccess = () => {
      const existing = getRequest.result;
      if (existing !== undefined && (!existing || typeof existing !== "object" || !isValidSnapshotValue(existing.value))) {
        failureError = new CorruptDataError("Existing saved FORM data in IndexedDB is invalid or unreadable.");
        try { transaction.abort(); } catch {}
        return;
      }
      const currentRevision = existing ? getRecordRevision(existing) : 0;
      const expected = Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 ? expectedRevision : 0;
      // Atomic check inside the readwrite transaction prevents stale tabs from overwriting newer commits.
      if ((existing && expectedRevision === null) || currentRevision !== expected) {
        failureError = new ConflictError(existing ? existing.value : null, currentRevision);
        try { transaction.abort(); } catch {}
        return;
      }
      // If caller asked for a preference-only write, verify nothing else changed; otherwise escalate to full snapshot write.
      if (preferenceOnly && (!existing || !areNonPreferenceFieldsEqual(existing.value, snapshot))) {
        const retryErr = new Error("PREFERENCE_WRITE_ESCALATE");
        retryErr.code = "PREFERENCE_WRITE_ESCALATE";
        failureError = retryErr;
        try { transaction.abort(); } catch {}
        return;
      }
      const nextRevision = currentRevision + 1;
      committedRevision = nextRevision;
      try {
        if (preferenceOnly) {
          appDataStore.put({ id: "snapshot", value: snapshot, revision: nextRevision, updatedAt: new Date().toISOString() });
          transaction.objectStore("preferences").put({
            id: "preferences",
            theme: snapshot.theme,
            palette: snapshot.palette,
            sidebarCollapsed: snapshot.sidebarCollapsed,
            setupCompleted: snapshot.setupCompleted === true
          });
          return;
        }
        for (const name of DATABASE_STORES) {
          if (name !== "exerciseLibrary") transaction.objectStore(name).clear();
        }
        appDataStore.put({ id: "snapshot", value: snapshot, revision: nextRevision, updatedAt: new Date().toISOString() });
        transaction.objectStore("preferences").put({
          id: "preferences",
          theme: snapshot.theme,
          palette: snapshot.palette,
          sidebarCollapsed: snapshot.sidebarCollapsed,
          setupCompleted: snapshot.setupCompleted === true
        });
        transaction.objectStore("workoutPlans").put({
          id: "plans",
          activePlan: snapshot.activePlan || null,
          weeklyPlan: snapshot.weeklyPlan || null,
          customPlan: snapshot.customPlan || null
        });
        if (Array.isArray(snapshot.scheduledOccurrences)) {
          snapshot.scheduledOccurrences.forEach(occ => {
            transaction.objectStore("calendarRecords").put(occ);
          });
        }
        const uniqueDates = new Set(snapshot.sessions.map(s => s.date));
        transaction.objectStore("progress").put({
          id: "summary",
          totalWorkouts: snapshot.sessions.length,
          uniqueWorkoutDays: uniqueDates.size,
          setupCompleted: snapshot.setupCompleted === true,
          updatedAt: new Date().toISOString()
        });
        snapshot.sessions.forEach(session => {
          transaction.objectStore("workoutSessions").put(session);
          transaction.objectStore("workoutHistory").put(session);
          if (Array.isArray(session.exercises)) {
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
          }
        });
      } catch (writeError) {
        failureError = writeError || new Error("Could not queue FORM data writes.");
        try { transaction.abort(); } catch {}
      }
    };
    transaction.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve({ revision: committedRevision });
      }
    };
    transaction.onerror = () => rejectOnce(failureError || transaction.error || new Error("Could not save FORM data."));
    transaction.onabort = () => rejectOnce(failureError || transaction.error || new Error("Saving FORM data was aborted."));
  });
}

function queueDatabaseOperation(operation) {
  const run = persistenceQueue.then(operation);
  persistenceQueue = run.catch(() => {});
  return run;
}

async function hydrateIndexedDB() {
  hydrationState = "loading";
  storageMode = "loading";
  const recovery = readRecoveryStorageState();

  if (!("indexedDB" in window)) {
    if (recovery.error) {
      hydrationState = "error";
      storageMode = "blocked";
      console.error("IndexedDB is unavailable and LocalStorage could not be read safely.", recovery.error);
      setDatabaseStatusBanner("Your browser storage could not be read safely. Saving is blocked to protect your workout history.", { showRetry: true, visible: true });
      showToast("Storage could not be read. Saving is blocked to protect your data.", "error");
      return { ok: false, status: "corrupt-recovery", error: recovery.error };
    }
    data = recovery.data ? normalizeData(recovery.data) : emptyData();
    persistedData = data;
    legacyPlanProgressNotice = Boolean(recovery.needsLegacyNotice);
    knownRevision = null;
    storageMode = "localstorage";
    hydrationState = "ready";
    setDatabaseStatusBanner("", { visible: false });
    showToast("IndexedDB is unavailable. Changes will use browser storage instead.", "error");
    return { ok: true, status: "unavailable" };
  }

  let dbResult;
  try {
    dbResult = await readDatabaseSnapshot();
  } catch (error) {
    hydrationState = "error";
    storageMode = "blocked";
    console.error("IndexedDB read failed; saving is blocked to protect existing workout history.", error);
    setDatabaseStatusBanner("Could not read your saved workout database. Saving is blocked to protect your history.", { showRetry: true, visible: true });
    showToast("Could not read saved workout data. Saving is blocked to protect your history.", "error");
    return { ok: false, status: "read-error", error };
  }

  const recoveryBaseRevision = recovery.meta && Number.isSafeInteger(recovery.meta.baseRevision) && recovery.meta.baseRevision >= 0
    ? recovery.meta.baseRevision
    : null;
  const shouldApplyRecovery = Boolean(
    recovery.exists && recovery.data && (
      !dbResult.found ||
      (recoveryBaseRevision !== null && recoveryBaseRevision >= dbResult.revision)
    )
  );

  if (shouldApplyRecovery) {
    try {
      const writeResult = await queueDatabaseOperation(() => writeDatabaseSnapshot(recovery.data, dbResult.revision));
      data = normalizeData(recovery.data);
      persistedData = data;
      knownRevision = writeResult.revision;
      legacyPlanProgressNotice = Boolean(recovery.needsLegacyNotice);
      storageMode = "indexeddb";
      hydrationState = "ready";
      // Only remove the LocalStorage recovery copy after the IndexedDB transaction commits.
      clearRecoveryStorage();
      setDatabaseStatusBanner("", { visible: false });
      broadcastDataRevision(knownRevision);
      return { ok: true, status: "migrated" };
    } catch (error) {
      if (error instanceof ConflictError) {
        try {
          const latest = await readDatabaseSnapshot();
          if (latest.found && latest.value) {
            data = normalizeData(latest.value);
            persistedData = data;
            knownRevision = latest.revision;
            storageMode = "indexeddb";
            hydrationState = "ready";
            setDatabaseStatusBanner("", { visible: false });
            showToast("Another tab updated your data while loading. Showing the latest saved version.", "error");
            return { ok: true, status: "loaded" };
          }
        } catch (reloadError) {
          error = reloadError;
        }
      }
      hydrationState = "error";
      storageMode = "blocked";
      console.error("Could not migrate LocalStorage recovery copy into IndexedDB.", error);
      setDatabaseStatusBanner("Could not finish loading your saved data. Saving is blocked to protect your history.", { showRetry: true, visible: true });
      showToast("Could not load saved data safely. Saving is blocked.", "error");
      return { ok: false, status: "read-error", error };
    }
  }

  if (dbResult.found) {
    data = normalizeData(dbResult.value);
    persistedData = data;
    knownRevision = dbResult.revision;
    storageMode = "indexeddb";
    hydrationState = "ready";
    if (recovery.exists && recovery.data && (recoveryBaseRevision === null || recoveryBaseRevision < dbResult.revision)) {
      console.warn("Ignored an older LocalStorage recovery copy because IndexedDB holds newer data.");
      clearRecoveryStorage();
    }
    setDatabaseStatusBanner("", { visible: false });
    return { ok: true, status: "loaded" };
  }

  if (recovery.error) {
    hydrationState = "error";
    storageMode = "blocked";
    console.error("IndexedDB is empty, but a LocalStorage recovery copy could not be parsed safely.", recovery.error);
    setDatabaseStatusBanner("A saved recovery copy could not be read safely. Saving is blocked to protect your history.", { showRetry: true, visible: true });
    showToast("Saved recovery data could not be read. Saving is blocked.", "error");
    return { ok: false, status: "corrupt-recovery", error: recovery.error };
  }

  // Genuine empty database: do not write empty defaults until the user actually saves something.
  data = emptyData();
  persistedData = data;
  knownRevision = 0;
  storageMode = "indexeddb";
  hydrationState = "ready";
  setDatabaseStatusBanner("", { visible: false });
  return { ok: true, status: "empty" };
}

async function syncFromOtherTab(incomingRevision) {
  if (hydrationState !== "ready" || storageMode !== "indexeddb") return;
  if (Number.isSafeInteger(incomingRevision) && knownRevision !== null && incomingRevision <= knownRevision) return;
  if (syncInProgress) return;
  syncInProgress = true;
  try {
    const latest = await readDatabaseSnapshot();
    if (!latest.found || !latest.value) return;
    if (knownRevision !== null && latest.revision <= knownRevision) return;
    data = normalizeData(latest.value);
    persistedData = data;
    knownRevision = latest.revision;
    applyTheme();
    applySidebarState();
    renderAll();
    showToast("Synced newer changes from another tab.");
  } catch (error) {
    console.warn("Could not refresh newer changes from another tab.", error);
  } finally {
    syncInProgress = false;
  }
}

function setupMultiTabSync() {
  if (typeof BroadcastChannel === "function" && !syncChannel) {
    try {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      syncChannel.addEventListener("message", event => {
        const message = event.data;
        if (!message || message.sourceTabId === TAB_ID) return;
        syncFromOtherTab(message.revision);
      });
    } catch (error) {
      console.warn("BroadcastChannel could not be initialized.", error);
    }
  }
  window.addEventListener("storage", event => {
    if (event.key !== SYNC_SIGNAL_KEY || !event.newValue) return;
    try {
      const message = JSON.parse(event.newValue);
      if (!message || message.sourceTabId === TAB_ID) return;
      syncFromOtherTab(message.revision);
    } catch {}
  });
}

async function persist(nextDataOrUpdater, message, refresh = renderAll, options = {}) {
  if (hydrationState !== "ready" || storageMode === "blocked") {
    showToast("Data is still loading or unavailable. Saving is blocked to protect your history.", "error");
    return false;
  }
  return queueDatabaseOperation(async () => {
    if (hydrationState !== "ready" || storageMode === "blocked") {
      showToast("Data is still loading or unavailable. Saving is blocked to protect your history.", "error");
      return false;
    }
    const baseData = persistedData;
    const rawNext = typeof nextDataOrUpdater === "function" ? nextDataOrUpdater(baseData) : nextDataOrUpdater;
    if (rawNext === null) return false;
    const next = normalizeData(rawNext);
    let usedRecoveryStorage = false;

    if (storageMode === "localstorage") {
      try {
        localStorageAdapter.save(next, knownRevision);
        data = next;
        persistedData = next;
      } catch (fallbackError) {
        console.error("Unable to save FORM data:", fallbackError);
        if (refresh) refresh();
        showToast("Could not save. Check available browser storage and try again.", "error");
        return false;
      }
    } else {
      const expectedRevision = knownRevision === null ? 0 : knownRevision;
      try {
        let writeResult;
        try {
          writeResult = await writeDatabaseSnapshot(next, expectedRevision, options);
        } catch (prefErr) {
          if (prefErr && prefErr.code === "PREFERENCE_WRITE_ESCALATE") {
            writeResult = await writeDatabaseSnapshot(next, expectedRevision, { preferenceOnly: false });
          } else {
            throw prefErr;
          }
        }
        data = next;
        persistedData = next;
        knownRevision = writeResult.revision;
        // Clear any obsolete LocalStorage recovery copy strictly after the IndexedDB transaction commits.
        clearRecoveryStorage();
        broadcastDataRevision(knownRevision);
      } catch (error) {
        if (error instanceof ConflictError) {
          console.warn("Blocked stale tab write to preserve newer data.", error);
          try {
            const latest = await readDatabaseSnapshot();
            if (latest.found && latest.value) {
              data = normalizeData(latest.value);
              persistedData = data;
              knownRevision = latest.revision;
            } else if (error.latestValue) {
              data = normalizeData(error.latestValue);
              persistedData = data;
              knownRevision = error.latestRevision;
            }
          } catch (reloadError) {
            console.error("Failed to reload newer snapshot after conflict.", reloadError);
            if (error.latestValue) {
              data = normalizeData(error.latestValue);
              persistedData = data;
              knownRevision = error.latestRevision;
            }
          }
          applyTheme();
          applySidebarState();
          if (refresh) refresh();
          else renderAll();
          showToast("Another tab saved newer changes. Your view has been updated—please try again.", "error");
          return false;
        }
        console.error("IndexedDB persistence failed; attempting the LocalStorage recovery copy.", error);
        try {
          localStorageAdapter.save(next, expectedRevision);
          data = next;
          persistedData = next;
          usedRecoveryStorage = true;
        } catch (fallbackError) {
          console.error("Unable to save FORM data:", fallbackError);
          data = persistedData;
          if (refresh) refresh();
          showToast("Could not save. Check available browser storage and try again.", "error");
          return false;
        }
      }
    }

    applyTheme();
    applySidebarState();
    if (refresh) refresh();
    if (message) showToast(message);
    if (usedRecoveryStorage) showToast("IndexedDB failed; saved a recovery copy in browser storage.", "error");
    return true;
  });
}

let activeScheduledSnapshot = null;

function formatDuration(seconds) {
  const num = Number(seconds);
  if (!Number.isFinite(num) || num <= 0) return "";
  const totalSec = Math.round(num);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.round(totalSec / 60);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins} min`;
}

function getLibrarySessionById(id, list = data?.librarySessions || []) {
  if (!id) return null;
  return list.find(item => item.id === id) || null;
}

function isScheduledLibraryUnavailable(item, libraryList = data?.librarySessions || []) {
  if (!item || item.workoutType !== "library") return false;
  return !getLibrarySessionById(item.librarySessionId, libraryList);
}

function getScheduledDisplayName(item, libraryList = data?.librarySessions || []) {
  if (!item) return "Workout";
  if (item.workoutType === "library") {
    const lib = getLibrarySessionById(item.librarySessionId, libraryList);
    if (lib) return lib.title;
    return item.unavailableSessionName || item.name || "Unavailable session";
  }
  return item.name || "Custom workout";
}

function getOccurrenceId(planId, templateItemId, originalDate) {
  return `occ-${planId}-${templateItemId}-${originalDate}`;
}

function getEffectiveItemStatus(item, today = todayISO()) {
  if (!item) return "upcoming";
  if (item.status === "completed") return "completed";
  if (item.status === "skipped") return "skipped";
  if (item.date < today) return "missed";
  return "upcoming";
}

function materializeOccurrenceFromItem(item, overrides = {}) {
  return normalizeOccurrence({
    id: item.id,
    planId: item.planId || (data.weeklyPlan ? data.weeklyPlan.id : ""),
    planType: "weekly",
    templateItemId: item.templateItemId || "",
    date: item.date,
    originalDate: item.originalDate || item.date,
    workoutType: item.workoutType,
    librarySessionId: item.librarySessionId || null,
    name: item.name || "",
    exercises: item.exercises || [],
    status: item.status === "missed" ? "upcoming" : (item.status || "upcoming"),
    completedDate: item.completedDate || null,
    workoutRecordId: item.workoutRecordId || null,
    unavailableSessionName: item.unavailableSessionName || "",
    ...overrides
  });
}

// Freeze past virtual occurrences into scheduledOccurrences before a weekly template edit/move/remove/rest toggle
// so historical scheduled and missed records stay unchanged.
function materializePastWeeklyItems(current, weekdayStr, matcherFn = () => true, today = todayISO()) {
  const weeklyPlan = current?.weeklyPlan;
  if (!weeklyPlan) return Array.isArray(current?.scheduledOccurrences) ? [...current.scheduledOccurrences] : [];
  const dayTpl = weeklyPlan.days?.[weekdayStr];
  const existing = Array.isArray(current.scheduledOccurrences) ? [...current.scheduledOccurrences] : [];
  if (!dayTpl || dayTpl.isRest || !Array.isArray(dayTpl.items) || !dayTpl.items.length) return existing;

  const occIds = new Set(existing.map(o => o.id));
  const yesterday = addDaysISO(today, -1);
  const startBase = weeklyPlan.startDate;
  if (!isValidISODate(startBase) || startBase > yesterday) return existing;

  dayTpl.items.forEach(tpl => {
    if (!matcherFn(tpl)) return;
    const itemStart = isValidISODate(tpl.effectiveFrom) && tpl.effectiveFrom > startBase ? tpl.effectiveFrom : startBase;
    if (itemStart > yesterday) return;
    let cursor = itemStart;
    while (cursor <= yesterday) {
      if (String(getISOWeekday(cursor)) === weekdayStr) {
        const occId = getOccurrenceId(weeklyPlan.id, tpl.id, cursor);
        if (!occIds.has(occId)) {
          const occ = normalizeOccurrence({
            id: occId,
            planId: weeklyPlan.id,
            planType: "weekly",
            templateItemId: tpl.id,
            date: cursor,
            originalDate: cursor,
            workoutType: tpl.workoutType,
            librarySessionId: tpl.librarySessionId,
            name: tpl.name,
            exercises: tpl.exercises,
            status: "upcoming",
            completedDate: null,
            workoutRecordId: null,
            unavailableSessionName: tpl.unavailableSessionName || ""
          });
          if (occ) {
            existing.push(occ);
            occIds.add(occId);
          }
        }
      }
      cursor = addDaysISO(cursor, 1);
    }
  });
  return existing;
}

function syncOccurrencesWithSession(current, session, previousSession = null, linkSnapshot = null) {
  const customPlan = current.customPlan ? { ...current.customPlan, entries: current.customPlan.entries.map(e => ({ ...e })) } : null;
  let scheduledOccurrences = Array.isArray(current.scheduledOccurrences)
    ? current.scheduledOccurrences.map(o => ({ ...o }))
    : [];

  const allSessionsAfter = session
    ? (previousSession ? current.sessions.map(s => s.id === session.id ? session : s) : [...current.sessions, session])
    : current.sessions.filter(s => !previousSession || s.id !== previousSession.id);

  // If previous link is being removed (deleted or detached or changed to a different plannedWorkoutId), revert it if no other session links to it.
  const prevPlannedId = previousSession?.plannedWorkoutId || null;
  const nextPlannedId = session?.plannedWorkoutId || null;
  if (prevPlannedId && prevPlannedId !== nextPlannedId) {
    const otherLinked = allSessionsAfter.find(s => s.plannedWorkoutId === prevPlannedId);
    if (customPlan) {
      customPlan.entries = customPlan.entries.map(entry => {
        if (entry.id !== prevPlannedId) return entry;
        if (otherLinked) return { ...entry, status: "completed", completedDate: otherLinked.date, workoutRecordId: otherLinked.id };
        return { ...entry, status: "upcoming", completedDate: null, workoutRecordId: null };
      });
    }
    scheduledOccurrences = scheduledOccurrences.map(occ => {
      if (occ.id !== prevPlannedId) return occ;
      if (otherLinked) return { ...occ, status: "completed", completedDate: otherLinked.date, workoutRecordId: otherLinked.id };
      return { ...occ, status: "upcoming", completedDate: null, workoutRecordId: null };
    });
  }

  // If the saved session explicitly links to a planned workout, mark that exact occurrence/entry completed.
  if (session && nextPlannedId) {
    let matched = false;
    if (customPlan) {
      const idx = customPlan.entries.findIndex(entry => entry.id === nextPlannedId);
      if (idx >= 0) {
        customPlan.entries[idx] = {
          ...customPlan.entries[idx],
          status: "completed",
          completedDate: session.date,
          workoutRecordId: session.id
        };
        matched = true;
      }
    }
    if (!matched) {
      const occIdx = scheduledOccurrences.findIndex(occ => occ.id === nextPlannedId);
      if (occIdx >= 0) {
        scheduledOccurrences[occIdx] = {
          ...scheduledOccurrences[occIdx],
          status: "completed",
          completedDate: session.date,
          workoutRecordId: session.id
        };
        matched = true;
      }
    }
    if (!matched && current.weeklyPlan) {
      let baseItem = null;
      if (linkSnapshot && linkSnapshot.id === nextPlannedId && linkSnapshot.planType === "weekly") {
        baseItem = linkSnapshot;
      } else {
        // Fallback: look for a matching deterministic occurrence ID across the weekly plan templates and target date.
        const dateMatch = nextPlannedId.match(/(\d{4}-\d{2}-\d{2})$/);
        const origDate = dateMatch && isValidISODate(dateMatch[1]) ? dateMatch[1] : session.date;
        for (let wd = 1; wd <= 7 && !baseItem; wd += 1) {
          const dayTpl = current.weeklyPlan.days[String(wd)];
          if (!dayTpl) continue;
          const foundTpl = dayTpl.items.find(tpl => getOccurrenceId(current.weeklyPlan.id, tpl.id, origDate) === nextPlannedId);
          if (foundTpl) {
            baseItem = {
              id: nextPlannedId,
              planId: current.weeklyPlan.id,
              planType: "weekly",
              templateItemId: foundTpl.id,
              date: origDate,
              originalDate: origDate,
              workoutType: foundTpl.workoutType,
              librarySessionId: foundTpl.librarySessionId,
              name: foundTpl.name,
              exercises: foundTpl.exercises,
              unavailableSessionName: foundTpl.unavailableSessionName || ""
            };
          }
        }
      }
      if (baseItem) {
        const materialized = normalizeOccurrence({
          ...baseItem,
          status: "completed",
          completedDate: session.date,
          workoutRecordId: session.id
        });
        if (materialized) scheduledOccurrences.push(materialized);
      }
    }
  }

  return { customPlan, scheduledOccurrences };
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
  getLibrarySessions() {
    return sortLibrarySessions(data.librarySessions || []);
  },
  getLibrarySession(id) {
    return getLibrarySessionById(id, data.librarySessions || []);
  },
  getPreferences() {
    return { theme: data.theme, palette: data.palette, sidebarCollapsed: data.sidebarCollapsed };
  },
  async createSession(session, linkSnapshot = activeScheduledSnapshot) {
    const dayIndex = session.videoId ? videos.findIndex(video => video.id === session.videoId) : -1;
    const message = session.plannedWorkoutId
      ? "Workout saved & scheduled workout completed"
      : dayIndex >= 0
        ? `Workout saved; Cycle ${session.planCycle} · Week ${session.planWeek} ${days[dayIndex].name} completed`
        : "Workout saved";
    return persist(current => {
      if (current.sessions.some(item => item.id === session.id)) {
        showToast("A workout with this ID already exists.", "error");
        return null;
      }
      const sessions = [...current.sessions, session];
      const { customPlan, scheduledOccurrences } = syncOccurrencesWithSession(current, session, null, linkSnapshot);
      return { ...current, sessions, completed: getCompletedKeys(sessions), customPlan, scheduledOccurrences };
    }, message);
  },
  async updateSession(session, linkSnapshot = activeScheduledSnapshot) {
    let message = "Workout updated";
    return persist(current => {
      const previous = current.sessions.find(item => item.id === session.id);
      if (!previous) {
        showToast("This workout is no longer available.", "error");
        return null;
      }
      const hasPlanSync = Boolean(previous.plannedWorkoutId || session.plannedWorkoutId || previous.videoId || session.videoId);
      message = hasPlanSync ? "Workout updated; plan progress synced" : "Workout updated";
      const sessions = current.sessions.map(item => item.id === session.id ? session : item);
      const { customPlan, scheduledOccurrences } = syncOccurrencesWithSession(current, session, previous, linkSnapshot);
      return { ...current, sessions, completed: getCompletedKeys(sessions), customPlan, scheduledOccurrences };
    }, message);
  },
  async deleteSession(id) {
    const existing = data.sessions.find(item => item.id === id);
    if (!existing) return false;
    const message = (existing.videoId || existing.plannedWorkoutId) ? "Workout deleted; plan progress updated" : "Workout deleted";
    return persist(current => {
      const previous = current.sessions.find(item => item.id === id);
      if (!previous) return null;
      const sessions = current.sessions.filter(item => item.id !== id);
      const { customPlan, scheduledOccurrences } = syncOccurrencesWithSession(current, null, previous, null);
      return { ...current, sessions, completed: getCompletedKeys(sessions), customPlan, scheduledOccurrences };
    }, message);
  },
  async completeSetup() {
    return persist(current => ({ ...current, setupCompleted: true }), "Setup completed! You can revisit it anytime in Settings.");
  },
  async saveLibrarySession(rawItem) {
    const normalized = normalizeLibrarySession(rawItem);
    const isEdit = data.librarySessions.some(item => item.id === normalized.id);
    return persist(current => {
      const exists = current.librarySessions.some(item => item.id === normalized.id);
      const librarySessions = sortLibrarySessions(
        exists
          ? current.librarySessions.map(item => item.id === normalized.id ? normalized : item)
          : [...current.librarySessions, normalized]
      );
      return { ...current, librarySessions };
    }, isEdit ? "Workout library session updated" : "Workout session added to library");
  },
  async deleteLibrarySession(id) {
    const target = getLibrarySessionById(id, data.librarySessions);
    if (!target) return false;
    return persist(current => {
      const removed = getLibrarySessionById(id, current.librarySessions);
      if (!removed) return null;
      const librarySessions = current.librarySessions.filter(item => item.id !== id);
      // Preserve ALL completed workout history intact.
      // Mark uncompleted/future scheduled references unavailable so users can replace or remove them.
      let weeklyPlan = current.weeklyPlan;
      if (weeklyPlan) {
        const nextDays = {};
        for (let wd = 1; wd <= 7; wd += 1) {
          const day = weeklyPlan.days[String(wd)];
          nextDays[String(wd)] = {
            ...day,
            items: day.items.map(item => item.workoutType === "library" && item.librarySessionId === id
              ? { ...item, unavailableSessionName: removed.title, name: removed.title }
              : item)
          };
        }
        weeklyPlan = { ...weeklyPlan, days: nextDays, updatedAt: new Date().toISOString() };
      }
      let customPlan = current.customPlan;
      if (customPlan) {
        customPlan = {
          ...customPlan,
          updatedAt: new Date().toISOString(),
          entries: customPlan.entries.map(entry => (entry.workoutType === "library" && entry.librarySessionId === id && entry.status !== "completed")
            ? { ...entry, unavailableSessionName: removed.title, name: removed.title }
            : entry)
        };
      }
      const scheduledOccurrences = (current.scheduledOccurrences || []).map(occ =>
        (occ.workoutType === "library" && occ.librarySessionId === id && occ.status !== "completed")
          ? { ...occ, unavailableSessionName: removed.title, name: removed.title }
          : occ
      );
      return { ...current, librarySessions, weeklyPlan, customPlan, scheduledOccurrences };
    }, `Deleted "${target.title}". Completed history preserved.`);
  },
  async createPlan(type, name) {
    const cleanName = String(name || "").trim().slice(0, 80) || (type === "weekly" ? "Weekly Workout Routine" : "Custom Workout Schedule");
    const nowIso = new Date().toISOString();
    const today = todayISO();
    return persist(current => {
      const validSessionIds = new Set(current.sessions.map(s => s.id));
      const dedupeById = list => {
        const seen = new Set();
        return (Array.isArray(list) ? list : []).filter(item => {
          if (!item || !item.id || seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        });
      };
      if (type === "weekly") {
        const wasInactive = current.activePlan?.type !== "weekly";
        let weeklyPlan;
        if (current.weeklyPlan) {
          const nextDays = { ...current.weeklyPlan.days };
          if (wasInactive) {
            for (let wd = 1; wd <= 7; wd += 1) {
              const day = nextDays[String(wd)];
              if (!day) continue;
              nextDays[String(wd)] = {
                ...day,
                items: day.items.map(it => (!isValidISODate(it.effectiveFrom) || it.effectiveFrom < today)
                  ? { ...it, effectiveFrom: today }
                  : it)
              };
            }
          }
          weeklyPlan = { ...current.weeklyPlan, name: cleanName, days: nextDays, updatedAt: nowIso };
        } else {
          weeklyPlan = { ...emptyWeeklyPlan(generateId("wplan"), cleanName), startDate: today, updatedAt: nowIso };
        }
        const scheduledOccurrences = dedupeById(current.scheduledOccurrences).map(occ =>
          occ.workoutRecordId && !validSessionIds.has(occ.workoutRecordId)
            ? { ...occ, status: occ.status === "completed" ? "upcoming" : occ.status, completedDate: null, workoutRecordId: null }
            : occ
        );
        const activePlan = { id: weeklyPlan.id, type: "weekly", name: cleanName, createdAt: nowIso, updatedAt: nowIso };
        return { ...current, weeklyPlan, activePlan, scheduledOccurrences };
      }
      const customPlan = current.customPlan
        ? {
            ...current.customPlan,
            name: cleanName,
            updatedAt: nowIso,
            entries: dedupeById(current.customPlan.entries).map(e =>
              e.workoutRecordId && !validSessionIds.has(e.workoutRecordId)
                ? { ...e, status: e.status === "completed" ? "upcoming" : e.status, completedDate: null, workoutRecordId: null }
                : e
            )
          }
        : { ...emptyCustomPlan(generateId("cplan"), cleanName), updatedAt: nowIso };
      const activePlan = { id: customPlan.id, type: "custom", name: cleanName, createdAt: nowIso, updatedAt: nowIso };
      return { ...current, customPlan, activePlan };
    }, `${type === "weekly" ? "Weekly" : "Custom"} plan ready`);
  },
  async activatePlan(type) {
    const targetPlan = type === "weekly" ? data.weeklyPlan : type === "custom" ? data.customPlan : null;
    if (!targetPlan) return false;
    return this.createPlan(type, targetPlan.name);
  },
  async deactivatePlan() {
    if (!data.activePlan) return false;
    return persist(current => ({
      ...current,
      activePlan: null
    }), "Plan deactivated. Your schedule and workout history are saved.");
  },
  async updatePlanMeta(name, targetType = null) {
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!cleanName) return false;
    const nowIso = new Date().toISOString();
    return persist(current => {
      const effectiveType = targetType || current.activePlan?.type || null;
      if (!effectiveType) return null;
      const weeklyPlan = effectiveType === "weekly" && current.weeklyPlan
        ? { ...current.weeklyPlan, name: cleanName, updatedAt: nowIso }
        : current.weeklyPlan;
      const customPlan = effectiveType === "custom" && current.customPlan
        ? { ...current.customPlan, name: cleanName, updatedAt: nowIso }
        : current.customPlan;
      const activePlan = current.activePlan && current.activePlan.type === effectiveType
        ? { ...current.activePlan, name: cleanName, updatedAt: nowIso }
        : current.activePlan;
      return { ...current, activePlan, weeklyPlan, customPlan };
    }, "Plan name updated");
  },
  async deletePlanByType(deletingType) {
    if (deletingType !== "weekly" && deletingType !== "custom") return false;
    return persist(current => {
      const target = deletingType === "weekly" ? current.weeklyPlan : current.customPlan;
      if (!target) return null;
      const deletingId = target.id;
      return {
        ...current,
        activePlan: current.activePlan?.type === deletingType ? null : current.activePlan,
        weeklyPlan: deletingType === "weekly" ? null : current.weeklyPlan,
        customPlan: deletingType === "custom" ? null : current.customPlan,
        scheduledOccurrences: deletingType === "weekly"
          ? (current.scheduledOccurrences || []).filter(occ => occ.planId !== deletingId)
          : (current.scheduledOccurrences || [])
      };
    }, "Workout plan deleted. Completed workout history preserved.");
  },
  async deleteActivePlan() {
    if (!data.activePlan) return false;
    return this.deletePlanByType(data.activePlan.type);
  },
  async deleteAllPlans() {
    return persist(current => ({
      ...current,
      activePlan: null,
      weeklyPlan: null,
      customPlan: null,
      scheduledOccurrences: []
    }), "All workout plans deleted. History and Library preserved.");
  },
  async toggleWeeklyRestDay(weekday) {
    const wd = String(weekday);
    if (!WEEKDAYS_SUN_SAT.some(d => String(d.id) === wd)) return false;
    const willBeRest = !(data.weeklyPlan?.days?.[wd]?.isRest);
    const today = todayISO();
    return persist(current => {
      if (!current.weeklyPlan) return null;
      const prevDay = current.weeklyPlan.days[wd];
      let scheduledOccurrences = Array.isArray(current.scheduledOccurrences) ? [...current.scheduledOccurrences] : [];
      let nextItems = prevDay.items;
      if (!prevDay.isRest) {
        // Turning a training day into a rest day: freeze past scheduled days so history stays intact.
        scheduledOccurrences = materializePastWeeklyItems(current, wd, () => true, today);
      } else {
        // Removing a rest day: ensure items only take effect from today forward (never retroactively creating past misses).
        nextItems = prevDay.items.map(it => ({ ...it, effectiveFrom: today }));
      }
      const weeklyPlan = {
        ...current.weeklyPlan,
        updatedAt: new Date().toISOString(),
        days: {
          ...current.weeklyPlan.days,
          [wd]: { ...prevDay, isRest: !prevDay.isRest, items: nextItems }
        }
      };
      return { ...current, weeklyPlan, scheduledOccurrences };
    }, willBeRest ? "Marked as rest day" : "Rest day removed");
  },
  async saveWeeklyTemplateItem(weekday, item, originalWeekday = null, options = {}) {
    const targetWd = String(weekday);
    const sourceWd = originalWeekday != null ? String(originalWeekday) : targetWd;
    if (!WEEKDAYS_SUN_SAT.some(d => String(d.id) === targetWd)) return false;
    const normalized = normalizePlanTemplateItem(item);
    if (!normalized) {
      showToast("Please complete all required workout fields.", "error");
      return false;
    }
    if (!options.allowDuplicate && normalized.workoutType === "library") {
      const targetItems = data.weeklyPlan?.days?.[targetWd]?.items || [];
      const hasDup = targetItems.some(it => it.id !== normalized.id && it.workoutType === "library" && it.librarySessionId === normalized.librarySessionId);
      if (hasDup) {
        showToast(`This Library session is already scheduled on ${getWeekdayName(Number(targetWd))}.`, "error");
        return false;
      }
    }
    const today = todayISO();
    return persist(current => {
      if (!current.weeklyPlan) return null;
      const nextDays = { ...current.weeklyPlan.days };
      const sourceDay = nextDays[sourceWd];
      const existingPrevItem = sourceDay?.items.find(it => it.id === normalized.id) || null;
      // Freeze any past virtual occurrences of the item being edited or moved before changing the template.
      const scheduledOccurrences = existingPrevItem
        ? materializePastWeeklyItems(current, sourceWd, it => it.id === normalized.id, today)
        : (Array.isArray(current.scheduledOccurrences) ? [...current.scheduledOccurrences] : []);
      // If moved or edited, remove old reference from sourceWd first.
      if (nextDays[sourceWd]) {
        nextDays[sourceWd] = {
          ...nextDays[sourceWd],
          items: nextDays[sourceWd].items.filter(it => it.id !== normalized.id)
        };
      }
      // Stamp effectiveFrom so newly added/edited/moved weekly items only apply from today forward.
      const effectiveItem = {
        ...normalized,
        effectiveFrom: (!existingPrevItem && isValidISODate(normalized.effectiveFrom))
          ? normalized.effectiveFrom
          : today
      };
      const targetDay = nextDays[targetWd];
      const existingIdx = targetDay.items.findIndex(it => it.id === effectiveItem.id);
      const updatedItems = existingIdx >= 0
        ? targetDay.items.map(it => it.id === effectiveItem.id ? effectiveItem : it)
        : [...targetDay.items, effectiveItem];
      // If target weekday was previously a rest day, ensure any other items dormant on that day don't turn past rest days into misses.
      const finalItems = targetDay.isRest
        ? updatedItems.map(it => it.id === effectiveItem.id ? it : { ...it, effectiveFrom: today })
        : updatedItems;
      nextDays[targetWd] = {
        ...targetDay,
        isRest: false,
        items: finalItems
      };
      const weeklyPlan = { ...current.weeklyPlan, days: nextDays, updatedAt: new Date().toISOString() };
      return { ...current, weeklyPlan, scheduledOccurrences };
    }, originalWeekday != null && sourceWd !== targetWd ? `Moved to ${getWeekdayName(Number(targetWd))}` : "Weekly workout saved");
  },
  async removeWeeklyTemplateItem(weekday, itemId) {
    const wd = String(weekday);
    const today = todayISO();
    return persist(current => {
      if (!current.weeklyPlan || !current.weeklyPlan.days[wd]) return null;
      // Freeze past virtual occurrences of the removed template item so history/missed records stay intact.
      const scheduledOccurrences = materializePastWeeklyItems(current, wd, it => it.id === itemId, today);
      const nextDays = {
        ...current.weeklyPlan.days,
        [wd]: {
          ...current.weeklyPlan.days[wd],
          items: current.weeklyPlan.days[wd].items.filter(it => it.id !== itemId)
        }
      };
      return { ...current, weeklyPlan: { ...current.weeklyPlan, days: nextDays, updatedAt: new Date().toISOString() }, scheduledOccurrences };
    }, "Removed from future weekly routine");
  },
  async saveCustomPlanEntry(entry) {
    const normalized = normalizeCustomPlanEntry(entry);
    if (!normalized) {
      showToast("Please complete all required fields for this scheduled workout.", "error");
      return false;
    }
    const exists = Boolean(data.customPlan?.entries.some(e => e.id === normalized.id));
    return persist(current => {
      if (!current.customPlan) return null;
      const already = current.customPlan.entries.some(e => e.id === normalized.id);
      const entries = already
        ? current.customPlan.entries.map(e => e.id === normalized.id ? { ...e, ...normalized } : e)
        : [...current.customPlan.entries, normalized];
      return { ...current, customPlan: { ...current.customPlan, entries, updatedAt: new Date().toISOString() } };
    }, exists ? "Scheduled workout updated" : "Workout added to schedule");
  },
  async removeCustomPlanEntry(entryId) {
    return persist(current => {
      if (!current.customPlan) return null;
      const entries = current.customPlan.entries.filter(e => e.id !== entryId);
      return { ...current, customPlan: { ...current.customPlan, entries, updatedAt: new Date().toISOString() } };
    }, "Scheduled workout removed. History preserved.");
  },
  async setScheduledItemStatus(planType, item, status) {
    if (status !== "skipped" && status !== "upcoming") return false;
    const msg = status === "skipped" ? "Workout marked as skipped" : "Skipped status cleared";
    return persist(current => {
      if (planType === "custom") {
        if (!current.customPlan) return null;
        const entries = current.customPlan.entries.map(e => e.id === item.id && e.status !== "completed" ? { ...e, status } : e);
        return { ...current, customPlan: { ...current.customPlan, entries, updatedAt: new Date().toISOString() } };
      }
      const list = Array.isArray(current.scheduledOccurrences) ? [...current.scheduledOccurrences] : [];
      const idx = list.findIndex(o => o.id === item.id);
      if (idx >= 0) {
        if (list[idx].status === "completed") return null;
        list[idx] = { ...list[idx], status };
      } else {
        const occ = materializeOccurrenceFromItem(item, { status });
        if (occ) list.push(occ);
      }
      return { ...current, scheduledOccurrences: list };
    }, msg);
  },
  async rescheduleScheduledItem(planType, item, newDate) {
    if (!isValidISODate(newDate)) {
      showToast("Choose a valid date.", "error");
      return false;
    }
    return persist(current => {
      if (planType === "custom") {
        if (!current.customPlan) return null;
        const entries = current.customPlan.entries.map(e => {
          if (e.id !== item.id || e.status === "completed") return e;
          return { ...e, date: newDate, originalDate: e.originalDate || e.date, status: "upcoming" };
        });
        return { ...current, customPlan: { ...current.customPlan, entries, updatedAt: new Date().toISOString() } };
      }
      const list = Array.isArray(current.scheduledOccurrences) ? [...current.scheduledOccurrences] : [];
      const idx = list.findIndex(o => o.id === item.id);
      if (idx >= 0) {
        if (list[idx].status === "completed") return null;
        list[idx] = { ...list[idx], date: newDate, originalDate: list[idx].originalDate || list[idx].date, status: "upcoming" };
      } else {
        const occ = materializeOccurrenceFromItem(item, { date: newDate, originalDate: item.originalDate || item.date, status: "upcoming" });
        if (occ) list.push(occ);
      }
      return { ...current, scheduledOccurrences: list };
    }, `Rescheduled to ${formatDate(newDate)}`);
  },
  async removeScheduledOccurrence(item) {
    return persist(current => {
      // For weekly occurrence that is already skipped/rescheduled/unavailable, we can mark it skipped (preserving history) or remove template if user chooses.
      const list = Array.isArray(current.scheduledOccurrences) ? [...current.scheduledOccurrences] : [];
      const idx = list.findIndex(o => o.id === item.id);
      if (idx >= 0) {
        if (list[idx].status === "completed") return null;
        list[idx] = { ...list[idx], status: "skipped" };
      } else {
        const occ = materializeOccurrenceFromItem(item, { status: "skipped" });
        if (occ) list.push(occ);
      }
      return { ...current, scheduledOccurrences: list };
    }, "Occurrence skipped and removed from missed list");
  },
  async replaceUnavailableReference(planType, item, newLibrarySessionId) {
    const replacement = getLibrarySessionById(newLibrarySessionId, data.librarySessions);
    if (!replacement) {
      showToast("Choose a valid Workout Library session.", "error");
      return false;
    }
    return persist(current => {
      const lib = getLibrarySessionById(newLibrarySessionId, current.librarySessions);
      if (!lib) return null;
      if (planType === "custom") {
        if (!current.customPlan) return null;
        const entries = current.customPlan.entries.map(e => e.id === item.id
          ? { ...e, librarySessionId: lib.id, name: lib.title, unavailableSessionName: "" }
          : e);
        return { ...current, customPlan: { ...current.customPlan, entries, updatedAt: new Date().toISOString() } };
      }
      let weeklyPlan = current.weeklyPlan;
      if (weeklyPlan && item.templateItemId) {
        const nextDays = {};
        for (let wd = 1; wd <= 7; wd += 1) {
          const day = weeklyPlan.days[String(wd)];
          nextDays[String(wd)] = {
            ...day,
            items: day.items.map(tpl => tpl.id === item.templateItemId
              ? { ...tpl, librarySessionId: lib.id, name: lib.title, unavailableSessionName: "" }
              : tpl)
          };
        }
        weeklyPlan = { ...weeklyPlan, days: nextDays, updatedAt: new Date().toISOString() };
      }
      const scheduledOccurrences = (current.scheduledOccurrences || []).map(occ =>
        occ.id === item.id || (item.templateItemId && occ.templateItemId === item.templateItemId && occ.status !== "completed")
          ? { ...occ, librarySessionId: lib.id, name: lib.title, unavailableSessionName: "" }
          : occ
      );
      return { ...current, weeklyPlan, scheduledOccurrences };
    }, `Replaced with "${replacement.title}"`);
  },
  async setPreference(name, value) {
    if (name === "theme" && (value === "dark" || value === "light")) return persist(current => ({ ...current, theme: value }), undefined, null, { preferenceOnly: true });
    if (name === "palette" && value === "monochrome") return persist(current => ({ ...current, palette: "monochrome" }), undefined, null, { preferenceOnly: true });
    if (name === "sidebarCollapsed" && typeof value === "boolean") return persist(current => ({ ...current, sidebarCollapsed: value }), undefined, null, { preferenceOnly: true });
    showToast("That preference is not valid.", "error");
    return false;
  },
  validateBackup(raw) {
    return validateBackup(raw);
  },
  replaceData(nextData) {
    return persist(() => nextData);
  },
  resetWorkoutData() {
    const today = todayISO();
    return persist(current => {
      let weeklyPlan = current.weeklyPlan;
      if (weeklyPlan) {
        const nextDays = { ...weeklyPlan.days };
        for (let wd = 1; wd <= 7; wd += 1) {
          const day = nextDays[String(wd)];
          if (!day) continue;
          nextDays[String(wd)] = {
            ...day,
            items: day.items.map(it => ({ ...it, effectiveFrom: today }))
          };
        }
        weeklyPlan = {
          ...weeklyPlan,
          startDate: weeklyPlan.startDate < today ? today : weeklyPlan.startDate,
          days: nextDays,
          updatedAt: new Date().toISOString()
        };
      }
      return {
        ...current,
        sessions: [],
        completed: [],
        scheduledOccurrences: [],
        weeklyPlan,
        customPlan: current.customPlan ? {
          ...current.customPlan,
          entries: current.customPlan.entries.map(e => ({ ...e, status: "upcoming", completedDate: null, workoutRecordId: null }))
        } : null
      };
    }, "Workout data reset. Plans, Library, and Setup preserved.");
  },
  async fullReset() {
    const ok = await persist(() => emptyData(), "All FORM data reset to defaults");
    if (ok) {
      try { localStorage.removeItem("fitness_custom_exercises"); } catch {}
      try { localStorage.removeItem("fitness_live_session"); } catch {}
      try { localStorage.removeItem("fitness_rest_timer"); } catch {}
      resetSessionTimer();
      restTimerSeconds = DEFAULT_REST_SECONDS;
      resetRestTimer();
      planViewMode = "auto";
      selectedPlanViewType = null;
      applyTheme();
      applySetupVisibility();
    }
    return ok;
  },
  exportBackup() {
    const payload = {
      ...data,
      version: DATA_VERSION,
      backupFormat: BACKUP_FORMAT_ID,
      exportedAt: new Date().toISOString(),
      customExercises: readSafeCustomExercises(),
      timers: readSafeTimerBackup()
    };
    validateBackup(payload);
    return payload;
  }
};

const BACKUP_FORMAT_ID = "form-complete-backup";
const CUSTOM_EXERCISES_KEY = "fitness_custom_exercises";
const LIVE_TIMER_KEY = "fitness_live_session";
const REST_TIMER_KEY = "fitness_rest_timer";

function getAllowedRestDurations() {
  const restSelect = document.getElementById("restDuration");
  const options = restSelect
    ? [...restSelect.options].map(opt => Number(opt.value)).filter(n => Number.isFinite(n) && n > 0)
    : [];
  return options.length ? options : [60, 90, 120, 180, 300];
}

function isValidCustomExerciseRecord(exercise) {
  return Boolean(
    exercise &&
    typeof exercise === "object" &&
    !Array.isArray(exercise) &&
    typeof exercise.id === "string" &&
    exercise.id.trim() &&
    typeof exercise.name === "string" &&
    exercise.name.trim() &&
    typeof exercise.muscle === "string" &&
    typeof exercise.equipment === "string" &&
    typeof exercise.description === "string"
  );
}

function validateCustomExercisesArray(list) {
  if (!Array.isArray(list) || list.length > 500) {
    throw new Error("This backup has invalid custom exercises.");
  }
  const seen = new Set();
  for (const exercise of list) {
    if (!isValidCustomExerciseRecord(exercise)) {
      throw new Error("This backup contains invalid custom exercise records.");
    }
    const id = exercise.id.trim();
    if (seen.has(id)) {
      throw new Error("This backup contains duplicate custom exercise IDs.");
    }
    seen.add(id);
  }
  return list;
}

function readSafeCustomExercises() {
  let raw = null;
  try {
    raw = localStorage.getItem(CUSTOM_EXERCISES_KEY);
  } catch (error) {
    console.warn("Could not read custom exercises during backup export.", error);
    return [];
  }
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn("Custom exercises in browser storage are corrupted and were skipped from backup export.", error);
    return [];
  }
  if (!Array.isArray(parsed)) {
    console.warn("Custom exercises in browser storage are not an array and were skipped from backup export.");
    return [];
  }
  const seen = new Set();
  const safe = [];
  for (const item of parsed) {
    if (safe.length >= 500) break;
    if (!isValidCustomExerciseRecord(item)) {
      console.warn("Skipped an invalid custom exercise record during backup export.");
      continue;
    }
    const id = item.id.trim();
    if (seen.has(id)) {
      console.warn("Skipped a duplicate custom exercise record during backup export.");
      continue;
    }
    seen.add(id);
    safe.push({
      ...item,
      id,
      name: item.name.trim()
    });
  }
  return safe;
}

function readSafeTimerBackup() {
  const allowedRestDurations = getAllowedRestDurations();
  let liveSessionTimer = null;
  let restTimer = null;
  try {
    const rawLive = localStorage.getItem(LIVE_TIMER_KEY);
    if (rawLive) {
      const live = JSON.parse(rawLive);
      if (
        live &&
        typeof live === "object" &&
        !Array.isArray(live) &&
        typeof live.seconds === "number" &&
        Number.isFinite(live.seconds) &&
        live.seconds >= 0 &&
        live.seconds <= 86400 * 30
      ) {
        const hasValidUpdatedAt = typeof live.updatedAt === "number" && Number.isFinite(live.updatedAt) && live.updatedAt > 0 && live.updatedAt <= Date.now() + 60000;
        const elapsed = live.running === true && hasValidUpdatedAt
          ? Math.max(0, Math.floor((Date.now() - live.updatedAt) / 1000))
          : 0;
        liveSessionTimer = {
          seconds: Math.min(86400 * 30, Math.floor(live.seconds) + elapsed),
          running: false,
          updatedAt: Date.now()
        };
      }
    }
  } catch (error) {
    console.warn("Live session timer state was skipped during backup export.", error);
  }
  try {
    const rawRest = localStorage.getItem(REST_TIMER_KEY);
    if (rawRest) {
      const rest = JSON.parse(rawRest);
      if (rest && typeof rest === "object" && !Array.isArray(rest)) {
        const parsedDuration = typeof rest.duration === "number" ? rest.duration : NaN;
        const parsedRemaining = typeof rest.remaining === "number" ? rest.remaining : NaN;
        const safeDuration = Number.isFinite(parsedDuration) && allowedRestDurations.includes(parsedDuration)
          ? parsedDuration
          : DEFAULT_REST_SECONDS;
        if (Number.isFinite(parsedRemaining) && parsedRemaining >= 0 && parsedRemaining <= 3600) {
          const hasValidUpdatedAt = typeof rest.updatedAt === "number" && Number.isFinite(rest.updatedAt) && rest.updatedAt > 0 && rest.updatedAt <= Date.now() + 60000;
          const elapsed = rest.running === true && hasValidUpdatedAt
            ? Math.max(0, Math.floor((Date.now() - rest.updatedAt) / 1000))
            : 0;
          restTimer = {
            duration: safeDuration,
            remaining: Math.max(0, Math.min(safeDuration, Math.floor(parsedRemaining)) - elapsed),
            running: false,
            updatedAt: Date.now()
          };
        }
      }
    }
  } catch (error) {
    console.warn("Rest timer state was skipped during backup export.", error);
  }
  return { liveSessionTimer, restTimer };
}

function normalizeTimersBackup(rawTimers) {
  if (rawTimers === undefined || rawTimers === null) return null;
  if (typeof rawTimers !== "object" || Array.isArray(rawTimers)) {
    throw new Error("This backup has invalid timer settings.");
  }
  const allowedRestDurations = getAllowedRestDurations();
  let liveSessionTimer = null;
  if (rawTimers.liveSessionTimer !== undefined && rawTimers.liveSessionTimer !== null) {
    const live = rawTimers.liveSessionTimer;
    if (
      typeof live !== "object" ||
      Array.isArray(live) ||
      typeof live.seconds !== "number" ||
      !Number.isFinite(live.seconds) ||
      live.seconds < 0 ||
      live.seconds > 86400 * 30
    ) {
      throw new Error("This backup has an invalid live session timer state.");
    }
    liveSessionTimer = {
      seconds: Math.floor(live.seconds),
      running: false,
      updatedAt: typeof live.updatedAt === "number" && Number.isFinite(live.updatedAt) && live.updatedAt > 0
        ? Math.floor(live.updatedAt)
        : Date.now()
    };
  }
  let restTimer = null;
  if (rawTimers.restTimer !== undefined && rawTimers.restTimer !== null) {
    const rest = rawTimers.restTimer;
    if (
      typeof rest !== "object" ||
      Array.isArray(rest) ||
      typeof rest.duration !== "number" ||
      !Number.isFinite(rest.duration) ||
      !allowedRestDurations.includes(rest.duration) ||
      typeof rest.remaining !== "number" ||
      !Number.isFinite(rest.remaining) ||
      rest.remaining < 0 ||
      rest.remaining > rest.duration
    ) {
      throw new Error("This backup has an invalid rest timer state.");
    }
    restTimer = {
      duration: rest.duration,
      remaining: Math.floor(rest.remaining),
      running: false,
      updatedAt: typeof rest.updatedAt === "number" && Number.isFinite(rest.updatedAt) && rest.updatedAt > 0
        ? Math.floor(rest.updatedAt)
        : Date.now()
    };
  }
  return { liveSessionTimer, restTimer };
}

function snapshotLocalStorageKeys(keys) {
  return keys.map(key => {
    try {
      const value = localStorage.getItem(key);
      return { key, exists: value !== null, value };
    } catch {
      return { key, exists: false, value: null, unreadable: true };
    }
  });
}

function restoreLocalStorageSnapshot(snapshot) {
  for (const entry of snapshot) {
    if (entry.unreadable) continue;
    try {
      if (entry.exists && entry.value !== null) {
        localStorage.setItem(entry.key, entry.value);
      } else {
        localStorage.removeItem(entry.key);
      }
    } catch (error) {
      console.warn(`Could not restore browser storage key "${entry.key}".`, error);
    }
  }
}

function validateBackup(imported) {
  if (!imported || typeof imported !== "object" || Array.isArray(imported) || !Array.isArray(imported.sessions) || !Array.isArray(imported.completed)) {
    throw new Error("This file is not a FORM backup.");
  }
  const version = imported.version === undefined ? 0 : imported.version;
  if (!Number.isInteger(version) || version < 0) throw new Error("This backup has an invalid version.");
  if (version > DATA_VERSION) throw new Error("This backup was made by a newer FORM version.");
  if (imported.backupFormat !== undefined && (typeof imported.backupFormat !== "string" || !imported.backupFormat.trim())) {
    throw new Error("This backup has an invalid format identifier.");
  }
  if (imported.exportedAt !== undefined && (typeof imported.exportedAt !== "string" || Number.isNaN(Date.parse(imported.exportedAt)))) {
    throw new Error("This backup has an invalid export timestamp.");
  }
  if (imported.theme !== undefined && imported.theme !== "dark" && imported.theme !== "light") throw new Error("This backup has an invalid theme.");
  if (imported.palette !== undefined && !LEGACY_PALETTE_IDS.has(imported.palette)) throw new Error("This backup has an invalid palette setting.");
  if (imported.sidebarCollapsed !== undefined && typeof imported.sidebarCollapsed !== "boolean") throw new Error("This backup has an invalid sidebar preference.");
  if (imported.setupCompleted !== undefined && typeof imported.setupCompleted !== "boolean") throw new Error("This backup has an invalid setup state.");
  if (imported.librarySessions !== undefined) {
    if (!Array.isArray(imported.librarySessions) || imported.librarySessions.length > 500) throw new Error("This backup has invalid workout library records.");
    if (!imported.librarySessions.every(validLibrarySessionItem)) throw new Error("One or more workout library sessions in this backup are invalid.");
    const libIds = new Set();
    for (const item of imported.librarySessions) {
      const id = item.id.trim();
      if (libIds.has(id)) throw new Error("This backup contains duplicate workout library IDs.");
      libIds.add(id);
    }
  }
  if (imported.weeklyPlan !== undefined && imported.weeklyPlan !== null) {
    const wp = imported.weeklyPlan;
    if (typeof wp !== "object" || Array.isArray(wp)) {
      throw new Error("This backup has an invalid weekly workout plan.");
    }
    if (wp.id !== undefined && (typeof wp.id !== "string" || !wp.id.trim())) {
      throw new Error("This backup has an invalid weekly plan ID.");
    }
    if (wp.name !== undefined && typeof wp.name !== "string") {
      throw new Error("This backup has an invalid weekly plan name.");
    }
    if (wp.startDate !== undefined && wp.startDate !== "" && !isValidISODate(wp.startDate)) {
      throw new Error("This backup has an invalid weekly plan start date.");
    }
    if (wp.days !== undefined) {
      if (!wp.days || typeof wp.days !== "object" || Array.isArray(wp.days)) {
        throw new Error("This backup has invalid weekly plan days.");
      }
      const templateIds = new Set();
      for (let wd = 1; wd <= 7; wd += 1) {
        const day = wp.days[String(wd)];
        if (day === undefined) continue;
        if (!day || typeof day !== "object" || Array.isArray(day)) {
          throw new Error("This backup has an invalid weekly plan day entry.");
        }
        if (day.isRest !== undefined && typeof day.isRest !== "boolean") {
          throw new Error("This backup has an invalid rest day setting.");
        }
        if (day.items !== undefined) {
          if (!Array.isArray(day.items)) {
            throw new Error("This backup has invalid weekly plan workouts.");
          }
          for (const rawItem of day.items) {
            const normalizedItem = normalizePlanTemplateItem(rawItem);
            if (!normalizedItem) {
              throw new Error("One or more weekly plan workouts in this backup are invalid.");
            }
            if (templateIds.has(normalizedItem.id)) {
              throw new Error("This backup contains duplicate weekly plan workout IDs.");
            }
            templateIds.add(normalizedItem.id);
          }
        }
      }
    }
  }
  if (imported.customPlan !== undefined && imported.customPlan !== null) {
    const cp = imported.customPlan;
    if (typeof cp !== "object" || Array.isArray(cp)) {
      throw new Error("This backup has an invalid custom workout plan.");
    }
    if (cp.id !== undefined && (typeof cp.id !== "string" || !cp.id.trim())) {
      throw new Error("This backup has an invalid custom plan ID.");
    }
    if (cp.name !== undefined && typeof cp.name !== "string") {
      throw new Error("This backup has an invalid custom plan name.");
    }
    if (cp.entries !== undefined) {
      if (!Array.isArray(cp.entries)) {
        throw new Error("This backup has invalid custom plan entries.");
      }
      const entryIds = new Set();
      for (const rawEntry of cp.entries) {
        const normalizedEntry = normalizeCustomPlanEntry(rawEntry);
        if (!normalizedEntry) {
          throw new Error("One or more custom plan workouts in this backup are invalid.");
        }
        if (entryIds.has(normalizedEntry.id)) {
          throw new Error("This backup contains duplicate custom plan entry IDs.");
        }
        entryIds.add(normalizedEntry.id);
      }
    }
  }
  if (imported.activePlan !== undefined && imported.activePlan !== null) {
    const ap = imported.activePlan;
    if (typeof ap !== "object" || Array.isArray(ap) || (ap.type !== "weekly" && ap.type !== "custom")) {
      throw new Error("This backup has an invalid active plan reference.");
    }
    if (ap.type === "weekly" && !imported.weeklyPlan) {
      throw new Error("This backup references a missing weekly plan.");
    }
    if (ap.type === "custom" && !imported.customPlan) {
      throw new Error("This backup references a missing custom plan.");
    }
  }
  if (imported.scheduledOccurrences !== undefined) {
    if (!Array.isArray(imported.scheduledOccurrences)) {
      throw new Error("This backup has invalid scheduled workout occurrences.");
    }
    const occIds = new Set();
    for (const rawOcc of imported.scheduledOccurrences) {
      const normalizedOcc = normalizeOccurrence(rawOcc);
      if (!normalizedOcc) {
        throw new Error("One or more scheduled workout occurrences in this backup are invalid.");
      }
      if (occIds.has(normalizedOcc.id)) {
        throw new Error("This backup contains duplicate scheduled occurrence IDs.");
      }
      occIds.add(normalizedOcc.id);
    }
  }
  if (imported.customExercises !== undefined) {
    validateCustomExercisesArray(imported.customExercises);
  }
  if (imported.timers !== undefined) {
    normalizeTimersBackup(imported.timers);
  }

  const completionPattern = version < 3
    ? /^([1-5])-([0-6])$/
    : version < LEGACY_DATA_VERSION
      ? /^([1-5])-([0-5])$/
      : /^([1-9]\d*)-([1-5])-([0-5])$/;
  if (imported.completed.some(key => typeof key !== "string" || !completionPattern.test(key))) {
    throw new Error("The workout plan progress in this backup is invalid.");
  }
  if (version >= LEGACY_DATA_VERSION && imported.sessions.some(session =>
    session?.videoId && (!Number.isSafeInteger(session.planCycle) || session.planCycle < 1)
  )) {
    throw new Error("One or more workout sessions in this backup have an invalid cycle.");
  }
  const normalized = normalizeData(imported);
  if (normalized.sessions.length !== imported.sessions.length) throw new Error("One or more workout sessions in this backup are invalid.");
  if (new Set(normalized.sessions.map(session => session.id)).size !== normalized.sessions.length) throw new Error("This backup contains duplicate workout IDs.");
  if (version >= 4) {
    const expectedCompleted = new Set(imported.completed.map(key => version < LEGACY_DATA_VERSION ? `1-${key}` : key));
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
  return parseISODate(getSundayOfWeekISO(toISODate(date)));
}

function getSessionsThisWeek() {
  const { start, end } = getWeekRangeISO(todayISO());
  return fitnessService.getSessions().filter(session => session.date >= start && session.date <= end).length;
}

function todayISO() {
  return toISODate(new Date());
}

function applyTheme() {
  const { theme } = fitnessService.getPreferences();
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.palette = "monochrome";
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const select = document.getElementById("themeSelect");
  const button = document.getElementById("themeBtn");
  if (select) select.value = theme;
  syncCustomSelects();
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
    confirmAction({
      title: "Discard unsaved changes?",
      message: "Discard your unsaved workout changes?",
      confirmLabel: "Discard",
      danger: true
    }).then(confirmed => {
      if (!confirmed) return;
      resetForm(true);
      navigate(page, { ...options, force: true });
    });
    return;
  }
  if (current?.id === "tracker" && page !== "tracker" && trackerVideoPlaying) {
    trackerVideoPlaying = false;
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
  document.getElementById("breadcrumb").textContent = page === "setup" ? "Setup" : (label?.textContent || "Dashboard");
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

/* ---- Reusable Accessible Modal Manager ---- */
const openModalStack = [];
const modalFocusRestoreMap = new Map();

function syncModalStackZIndexes() {
  openModalStack.forEach((modalId, index) => {
    const el = document.getElementById(modalId);
    if (!el) return;
    const baseZ = modalId === "confirmModal" ? 220 : 160;
    el.style.zIndex = String(Math.max(baseZ, 160 + (index + 1) * 15));
  });
}

function getModalInitialFocusTarget(modal) {
  if (modal.id === "confirmModal") {
    const cancelBtn = modal.querySelector("#confirmModalCancel:not(:disabled)");
    if (cancelBtn) return cancelBtn;
  }
  const preferredInput = modal.querySelector("input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)");
  if (preferredInput && preferredInput.getClientRects().length > 0) return preferredInput;
  const preferredButton = modal.querySelector("button:not(.modal-close-btn):not(:disabled), a[href]");
  if (preferredButton && preferredButton.getClientRects().length > 0) return preferredButton;
  return modal.querySelector("button:not(:disabled), a[href]");
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  const prevFocused = document.activeElement;
  if (prevFocused && !modal.contains(prevFocused)) {
    modalFocusRestoreMap.set(id, prevFocused);
  }
  if (!lastFocusedBeforeModal) lastFocusedBeforeModal = prevFocused;
  const existingIdx = openModalStack.indexOf(id);
  if (existingIdx >= 0) openModalStack.splice(existingIdx, 1);
  openModalStack.push(id);
  modal.hidden = false;
  syncModalStackZIndexes();
  document.body.style.overflow = "hidden";
  const focusable = getModalInitialFocusTarget(modal);
  if (focusable) window.setTimeout(() => {
    if (!modal.hidden) focusable.focus();
  }, 10);
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  if (id === "videoPreviewModal") {
    const container = document.getElementById("videoPreviewContainer");
    if (container) container.replaceChildren();
  }
  if (id === "scheduleWorkoutModal") {
    delete modal.dataset.replaceItemJson;
  }
  if (id === "rescheduleModal") {
    delete modal.dataset.itemJson;
  }
  if (id === "confirmModal" && confirmModalResolver) {
    const resolve = confirmModalResolver;
    confirmModalResolver = null;
    resolve(false);
  }
  modal.hidden = true;
  modal.style.zIndex = "";
  const stackIdx = openModalStack.indexOf(id);
  if (stackIdx >= 0) openModalStack.splice(stackIdx, 1);
  syncModalStackZIndexes();

  const savedFocus = modalFocusRestoreMap.get(id);
  modalFocusRestoreMap.delete(id);

  if (!openModalStack.length) {
    document.body.style.overflow = "";
    const toFocus = savedFocus || lastFocusedBeforeModal;
    lastFocusedBeforeModal = null;
    if (toFocus && toFocus.isConnected && typeof toFocus.focus === "function") toFocus.focus();
  } else if (savedFocus && savedFocus.isConnected && typeof savedFocus.focus === "function") {
    savedFocus.focus();
  }
}

function confirmAction({ title = "Confirm action", message = "Are you sure?", confirmLabel = "Confirm", danger = true } = {}) {
  return new Promise(resolve => {
    confirmModalResolver = resolve;
    document.getElementById("confirmModalTitle").textContent = title;
    document.getElementById("confirmModalMessage").textContent = message;
    const confirmBtn = document.getElementById("confirmModalConfirm");
    confirmBtn.textContent = confirmLabel;
    confirmBtn.className = danger ? "danger-button" : "primary-button";
    openModal("confirmModal");
  });
}

function bindModalChrome() {
  document.querySelectorAll("[data-close-modal]").forEach(btn => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll(".modal-backdrop").forEach(backdrop => {
    backdrop.addEventListener("click", event => {
      if (event.target === backdrop) closeModal(backdrop.id);
    });
  });
  document.getElementById("confirmModalCancel")?.addEventListener("click", () => {
    if (confirmModalResolver) {
      const resolve = confirmModalResolver;
      confirmModalResolver = null;
      resolve(false);
    }
    closeModal("confirmModal");
  });
  document.getElementById("confirmModalConfirm")?.addEventListener("click", () => {
    if (confirmModalResolver) {
      const resolve = confirmModalResolver;
      confirmModalResolver = null;
      resolve(true);
    }
    closeModal("confirmModal");
  });
  document.addEventListener("keydown", event => {
    const topId = openModalStack[openModalStack.length - 1];
    const topModal = topId ? document.getElementById(topId) : null;
    if (!topModal || topModal.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal(topModal.id);
      return;
    }
    if (event.key === "Tab") {
      const focusable = [...topModal.querySelectorAll("a[href], button:not(:disabled), input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])")]
        .filter(el => el.getClientRects().length > 0);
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
    }
  });
}

/* ---- Video Preview Modal (Safe Embed Only) ---- */
function openVideoPreview(rawUrl, title = "Workout video") {
  const info = parseVideoInfo(rawUrl);
  document.getElementById("videoPreviewTitle").textContent = title;
  const externalLink = document.getElementById("videoPreviewExternalLink");
  const container = document.getElementById("videoPreviewContainer");
  container.replaceChildren();

  if (info.url && isSafeHttpUrl(info.url)) {
    externalLink.href = info.url;
    externalLink.hidden = false;
  } else {
    externalLink.href = "#";
    externalLink.hidden = true;
  }

  if (info.embedUrl) {
    const iframe = document.createElement("iframe");
    iframe.src = info.embedUrl;
    iframe.title = title;
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    container.appendChild(iframe);
  } else if (info.url && isSafeHttpUrl(info.url)) {
    const box = document.createElement("div");
    box.className = "empty-state";
    box.style.padding = "32px 20px";
    const msg = document.createElement("p");
    msg.textContent = "This video link cannot be embedded inline. Open it externally to watch.";
    const openBtn = document.createElement("a");
    openBtn.className = "primary-button";
    openBtn.href = info.url;
    openBtn.target = "_blank";
    openBtn.rel = "noopener noreferrer";
    openBtn.textContent = "Open video link ↗";
    box.append(msg, openBtn);
    container.appendChild(box);
  } else {
    const msg = document.createElement("p");
    msg.style.padding = "24px";
    msg.textContent = "Enter a valid video URL (YouTube, Vimeo, or HTTPS link) to preview.";
    container.appendChild(msg);
  }
  openModal("videoPreviewModal");
}

/* ---- Setup Visibility & Workout Library CRUD ---- */
function applySetupVisibility() {
  const done = data.setupCompleted === true;
  const topbarBtn = document.getElementById("setupTopbarBtn");
  if (topbarBtn) topbarBtn.hidden = done;

  const badge = document.getElementById("setupStatusBadge");
  if (badge) {
    badge.textContent = done ? "Completed" : "Not completed";
    badge.className = `status-pill${done ? " is-complete" : ""}`;
  }
  const finishTitle = document.getElementById("setupFinishTitle");
  const finishCopy = document.getElementById("setupFinishCopy");
  const finishBtn = document.getElementById("finishSetupBtn");
  if (finishTitle) finishTitle.textContent = done ? "Setup complete" : "Finish initial setup";
  if (finishCopy) {
    finishCopy.textContent = done
      ? "Your Workout Library is configured. Changes save automatically, and you can revisit Setup anytime from Settings."
      : "Opening Setup does not mark it complete. Click below once your Workout Library is ready to move Setup into Settings.";
  }
  if (finishBtn) finishBtn.textContent = done ? "Done · Return to Dashboard" : "Complete Setup";

  const settingsStatus = document.getElementById("settingsSetupStatusText");
  if (settingsStatus) {
    settingsStatus.textContent = done
      ? "Setup completed · Revisit Setup anytime to manage your Workout Library sessions, videos, and thumbnails."
      : "Not completed yet · Open Setup to configure your Workout Library and finish onboarding.";
  }
}

function createSafeThumbElement(src, alt, className = "setup-session-thumb", { lazy = true } = {}) {
  if (src && isSafeThumbnailUrl(src)) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = alt;
    img.className = className;
    if (lazy) img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      const placeholder = document.createElement("span");
      placeholder.className = `${className} thumbnail-fallback`;
      placeholder.setAttribute("aria-hidden", "true");
      placeholder.textContent = "No preview";
      img.replaceWith(placeholder);
    }, { once: true });
    return img;
  }
  const placeholder = document.createElement("span");
  placeholder.className = `${className} thumbnail-fallback`;
  placeholder.setAttribute("aria-hidden", "true");
  placeholder.textContent = "No preview";
  return placeholder;
}

function renderSetup() {
  const list = document.getElementById("setupLibraryList");
  const countEl = document.getElementById("setupLibraryCount");
  if (!list || !countEl) return;
  const sessions = fitnessService.getLibrarySessions();
  countEl.textContent = `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`;
  list.replaceChildren();

  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "Your Workout Library is empty";
    const p = document.createElement("p");
    p.textContent = "Add a workout session with a YouTube, Vimeo, or video link to use in Workout Plans and Tracker.";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "primary-button";
    btn.textContent = "Add first session";
    btn.addEventListener("click", () => openLibrarySessionModal(null));
    empty.append(h3, p, btn);
    list.appendChild(empty);
    return;
  }

  sessions.forEach(session => {
    const row = document.createElement("article");
    row.className = "setup-session-row";
    const thumb = createSafeThumbElement(getEffectiveThumbnail(session), `${session.title} thumbnail`, "setup-session-thumb");

    const info = document.createElement("div");
    info.className = "setup-session-info";
    const titleRow = document.createElement("div");
    titleRow.className = "setup-session-title-row";
    const title = document.createElement("strong");
    title.textContent = session.title;
    const prov = document.createElement("span");
    prov.className = "provider-badge";
    prov.textContent = session.provider === "youtube" ? "YouTube" : session.provider === "vimeo" ? "Vimeo" : "Video link";
    titleRow.append(title, prov);

    const urlLine = document.createElement("span");
    urlLine.className = "setup-session-url";
    urlLine.textContent = session.description ? `${session.description} · ${session.videoUrl}` : session.videoUrl;
    info.append(titleRow, urlLine);

    const actions = document.createElement("div");
    actions.className = "setup-session-actions";

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "row-action";
    previewBtn.textContent = "Preview";
    previewBtn.addEventListener("click", () => openVideoPreview(session.videoUrl, session.title));

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "row-action";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openLibrarySessionModal(session));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "row-action delete-action";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      const ok = await confirmAction({
        title: "Delete library session?",
        message: `Delete "${session.title}" from your Workout Library? Completed workout history will be preserved. Any uncompleted scheduled workouts using it will be flagged as unavailable so you can replace or remove them.`,
        confirmLabel: "Delete session",
        danger: true
      });
      if (ok) await fitnessService.deleteLibrarySession(session.id);
    });

    actions.append(previewBtn, editBtn, delBtn);
    row.append(thumb, info, actions);
    list.appendChild(row);
  });
}

function updateLibraryModalPreview() {
  const urlVal = document.getElementById("libVideoUrl").value.trim();
  const manualThumb = document.getElementById("libThumbnailUrl").value.trim();
  const info = parseVideoInfo(urlVal);
  const badge = document.getElementById("libModalProviderBadge");
  const hint = document.getElementById("libProviderHint");
  const thumbHint = document.getElementById("libThumbHint");
  const previewBox = document.getElementById("libModalThumbPreview");

  if (!urlVal) {
    badge.textContent = "Waiting for URL";
    hint.textContent = "Paste a YouTube link to automatically extract its thumbnail.";
  } else if (info.provider === "youtube") {
    badge.textContent = "YouTube detected";
    hint.textContent = `YouTube ID: ${info.videoId} · Auto thumbnail ready.`;
  } else if (info.provider === "vimeo") {
    badge.textContent = "Vimeo detected";
    hint.textContent = "Vimeo embed supported. Add a custom thumbnail URL or upload if desired.";
  } else if (info.url) {
    badge.textContent = "External video link";
    hint.textContent = "Link will open externally. Add a thumbnail URL or upload an image if desired.";
  } else {
    badge.textContent = "Invalid URL";
    hint.textContent = "Enter a valid https:// or http:// video URL.";
  }

  let effectiveThumb = "";
  let thumbSource = "Auto thumbnail";
  if (libModalUploadedThumbnail && isSafeImageDataUrl(libModalUploadedThumbnail)) {
    effectiveThumb = libModalUploadedThumbnail;
    thumbSource = "Uploaded custom thumbnail";
  } else if (manualThumb && isSafeThumbnailUrl(manualThumb)) {
    effectiveThumb = manualThumb;
    thumbSource = "Custom thumbnail URL";
  } else if (info.thumbnailUrl) {
    effectiveThumb = info.thumbnailUrl;
    thumbSource = "Automatic YouTube thumbnail";
  }

  thumbHint.textContent = effectiveThumb ? `Showing: ${thumbSource}` : "No thumbnail available yet — paste a YouTube URL, image URL, or upload one.";
  const clearBtn = document.getElementById("libClearCustomThumbBtn");
  const previewVideoBtn = document.getElementById("libPreviewVideoBtn");
  if (clearBtn) clearBtn.hidden = !(libModalUploadedThumbnail || manualThumb);
  if (previewVideoBtn) previewVideoBtn.hidden = !info.url;
  previewBox.replaceChildren();
  previewBox.appendChild(createSafeThumbElement(effectiveThumb, "Session thumbnail preview", "lib-preview-img"));
}

function openLibrarySessionModal(session = null, replaceContext = null) {
  replacingUnavailableContext = replaceContext;
  document.getElementById("librarySessionForm").reset();
  libModalUploadedThumbnail = "";
  document.getElementById("libEditId").value = session ? session.id : "";
  document.getElementById("libraryModalTitle").textContent = replaceContext
    ? "Add replacement session"
    : session ? "Edit workout session" : "Add workout session";
  document.getElementById("saveLibrarySessionBtn").textContent = session ? "Update session" : "Save session";
  document.getElementById("libTitle").value = session ? session.title : "";
  document.getElementById("libDescription").value = session ? session.description : "";
  document.getElementById("libVideoUrl").value = session ? session.videoUrl : "";
  if (session?.customThumbnail) {
    if (isSafeImageDataUrl(session.customThumbnail)) {
      libModalUploadedThumbnail = session.customThumbnail;
      document.getElementById("libThumbnailUrl").value = "";
    } else {
      document.getElementById("libThumbnailUrl").value = session.customThumbnail;
    }
  } else {
    document.getElementById("libThumbnailUrl").value = "";
  }
  const saveBtn = document.getElementById("saveLibrarySessionBtn");
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.removeAttribute("aria-busy");
    saveBtn.textContent = session ? "Update session" : "Save session";
  }
  updateLibraryModalPreview();
  openModal("librarySessionModal");
}

function resizeImageFileToDataUrl(file, maxWidth = 640, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
      reject(new Error("Image file is too large (max 10 MB before compression)."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid or corrupted image file."));
      img.onload = () => {
        const attempts = [
          { width: maxWidth, q: quality },
          { width: maxWidth, q: 0.68 },
          { width: 480, q: 0.62 },
          { width: 480, q: 0.5 },
          { width: 360, q: 0.45 }
        ];
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Could not prepare image encoder."));
          return;
        }
        for (const step of attempts) {
          const scale = Math.min(1, step.width / (img.naturalWidth || step.width));
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL("image/jpeg", step.q);
          if (dataUrl.length <= TARGET_THUMB_DATA_URL_MAX && isSafeImageDataUrl(dataUrl)) {
            resolve(dataUrl);
            return;
          }
        }
        reject(new Error("Image is still over ~150 KB after compression. Try a smaller or simpler image."));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function bindLibraryAndSetupEvents() {
  document.getElementById("setupTopbarBtn")?.addEventListener("click", () => navigate("setup"));
  document.getElementById("openSetupFromSettings")?.addEventListener("click", () => navigate("setup"));
  document.getElementById("manageLibraryFromLibraryBtn")?.addEventListener("click", () => navigate("setup"));
  document.getElementById("addLibrarySessionBtn")?.addEventListener("click", () => openLibrarySessionModal(null));

  document.getElementById("finishSetupBtn")?.addEventListener("click", async () => {
    if (!data.setupCompleted) {
      const ok = await fitnessService.completeSetup();
      if (!ok) return;
      applySetupVisibility();
    }
    navigate("dashboard");
  });

  document.getElementById("libVideoUrl")?.addEventListener("input", updateLibraryModalPreview);
  document.getElementById("libThumbnailUrl")?.addEventListener("input", () => {
    if (document.getElementById("libThumbnailUrl").value.trim()) libModalUploadedThumbnail = "";
    updateLibraryModalPreview();
  });
  document.getElementById("libThumbnailFile")?.addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const allowedTypes = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
    if (!allowedTypes.includes(file.type)) {
      showToast("Choose a PNG, JPEG, WebP, or GIF image file.", "error");
      event.target.value = "";
      return;
    }
    if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
      showToast("Image exceeds the 10 MB upload limit. Choose a smaller image.", "error");
      event.target.value = "";
      return;
    }
    try {
      libModalUploadedThumbnail = await resizeImageFileToDataUrl(file);
      document.getElementById("libThumbnailUrl").value = "";
      updateLibraryModalPreview();
      const approxKb = Math.round((libModalUploadedThumbnail.length * 0.75) / 1024);
      showToast(`Thumbnail ready (~${approxKb} KB)`);
    } catch (error) {
      showToast(error.message || "Could not process image.", "error");
    } finally {
      event.target.value = "";
    }
  });
  document.getElementById("libClearCustomThumbBtn")?.addEventListener("click", () => {
    libModalUploadedThumbnail = "";
    document.getElementById("libThumbnailUrl").value = "";
    updateLibraryModalPreview();
  });
  document.getElementById("libPreviewVideoBtn")?.addEventListener("click", () => {
    const url = document.getElementById("libVideoUrl").value.trim();
    const title = document.getElementById("libTitle").value.trim() || "Session preview";
    openVideoPreview(url, title);
  });

  document.getElementById("librarySessionForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (isSavingLibrarySession) return;
    const title = document.getElementById("libTitle").value.trim();
    const description = document.getElementById("libDescription").value.trim();
    const videoUrl = document.getElementById("libVideoUrl").value.trim();
    const manualThumb = document.getElementById("libThumbnailUrl").value.trim();
    const editId = document.getElementById("libEditId").value.trim();

    if (!title || title.length > 100) {
      showToast("Enter a session name up to 100 characters.", "error");
      document.getElementById("libTitle").focus();
      return;
    }
    if (!isSafeHttpUrl(videoUrl)) {
      showToast("Enter a valid https:// or http:// video URL.", "error");
      document.getElementById("libVideoUrl").focus();
      return;
    }
    if (manualThumb && !isSafeThumbnailUrl(manualThumb)) {
      showToast("Enter a valid thumbnail image URL (http/https).", "error");
      document.getElementById("libThumbnailUrl").focus();
      return;
    }

    const customThumbnail = libModalUploadedThumbnail || manualThumb || "";
    const sessionId = editId || generateId("lib");
    const saveBtn = document.getElementById("saveLibrarySessionBtn");
    const origLabel = saveBtn ? saveBtn.textContent : (editId ? "Update session" : "Save session");
    isSavingLibrarySession = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.setAttribute("aria-busy", "true");
      saveBtn.textContent = editId ? "Updating…" : "Saving…";
    }
    try {
      const saved = await fitnessService.saveLibrarySession({
        id: sessionId,
        title,
        description,
        videoUrl,
        customThumbnail
      });
      if (saved) {
        if (replacingUnavailableContext) {
          const ctx = replacingUnavailableContext;
          replacingUnavailableContext = null;
          await fitnessService.replaceUnavailableReference(ctx.planType, ctx.item, sessionId);
        }
        populateLibrarySessionSelect();
        closeModal("librarySessionModal");
      } else if (customThumbnail.startsWith("data:image/")) {
        showToast("Could not save session thumbnail. Storage may be full — try a smaller image.", "error");
      }
    } catch (error) {
      console.error("Failed to save library session:", error);
      showToast("Could not save library session. Try again or use a smaller thumbnail.", "error");
    } finally {
      isSavingLibrarySession = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.removeAttribute("aria-busy");
        saveBtn.textContent = origLabel;
      }
    }
  });
}

/* ---- Workout Plan (Weekly + Custom + Overview + Missed) ---- */
function getWeeklyOccurrencesForWeek(weekStartISO, state = data) {
  const result = [];
  if (!state.weeklyPlan) return result;
  const planId = state.weeklyPlan.id;
  const allOccs = Array.isArray(state.scheduledOccurrences) ? state.scheduledOccurrences : [];
  const occById = new Map(allOccs.map(occ => [occ.id, occ]));

  for (let offset = 0; offset < 7; offset += 1) {
    const date = addDaysISO(weekStartISO, offset);
    const wd = getISOWeekday(date);
    const dayTpl = state.weeklyPlan.days[String(wd)] || { isRest: false, items: [] };
    const dayItems = [];

    // Persisted occurrences moved onto (or originally on) this exact date.
    allOccs.forEach(occ => {
      if (occ.planId === planId && occ.date === date) {
        dayItems.push({ ...occ, isVirtual: false });
      }
    });

    // Virtual recurring occurrences from the weekday template (only on/after startDate and item effectiveFrom, and if not a rest day).
    if (date >= state.weeklyPlan.startDate && !dayTpl.isRest) {
      dayTpl.items.forEach(tpl => {
        const itemEffectiveFrom = isValidISODate(tpl.effectiveFrom) ? tpl.effectiveFrom : state.weeklyPlan.startDate;
        if (date < itemEffectiveFrom) return;
        const occId = getOccurrenceId(planId, tpl.id, date);
        if (!occById.has(occId)) {
          dayItems.push({
            id: occId,
            planId,
            planType: "weekly",
            templateItemId: tpl.id,
            date,
            originalDate: date,
            workoutType: tpl.workoutType,
            librarySessionId: tpl.librarySessionId,
            name: tpl.name,
            exercises: tpl.exercises,
            status: "upcoming",
            completedDate: null,
            workoutRecordId: null,
            unavailableSessionName: tpl.unavailableSessionName || "",
            isVirtual: true
          });
        }
      });
    }

    result.push({
      date,
      weekday: wd,
      dayName: getWeekdayName(wd),
      isRest: dayTpl.isRest && dayItems.length === 0,
      templateIsRest: dayTpl.isRest,
      items: dayItems
    });
  }
  return result;
}

function getAllScheduledItemsForRange(startISO, endISO, state = data) {
  if (!state.activePlan) return [];
  const items = [];
  if (state.activePlan.type === "custom" && state.customPlan) {
    state.customPlan.entries.forEach(entry => {
      if (entry.date >= startISO && entry.date <= endISO) {
        items.push({ ...entry, planType: "custom" });
      }
    });
    return items.sort((a, b) => a.date.localeCompare(b.date));
  }
  if (state.activePlan.type === "weekly" && state.weeklyPlan) {
    let cursor = getSundayOfWeekISO(startISO);
    while (cursor <= endISO) {
      const week = getWeeklyOccurrencesForWeek(cursor, state);
      week.forEach(day => {
        day.items.forEach(it => {
          if (it.date >= startISO && it.date <= endISO) items.push(it);
        });
      });
      cursor = addDaysISO(cursor, 7);
    }
    return items.sort((a, b) => a.date.localeCompare(b.date));
  }
  return items;
}

function getMissedWorkouts(state = data, today = todayISO()) {
  if (!state.activePlan) return [];
  if (state.activePlan.type === "custom" && state.customPlan) {
    return state.customPlan.entries
      .filter(entry => getEffectiveItemStatus(entry, today) === "missed")
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(entry => ({ ...entry, planType: "custom" }));
  }
  if (state.activePlan.type === "weekly" && state.weeklyPlan) {
    const earliestCheck = state.weeklyPlan.startDate > addDaysISO(today, -90)
      ? state.weeklyPlan.startDate
      : addDaysISO(today, -90);
    const yesterday = addDaysISO(today, -1);
    const items = earliestCheck <= yesterday ? getAllScheduledItemsForRange(earliestCheck, yesterday, state) : [];
    // Also catch any persisted older occurrence still uncompleted and not skipped.
    const seen = new Set(items.map(i => i.id));
    (state.scheduledOccurrences || []).forEach(occ => {
      if (occ.planId === state.weeklyPlan.id && occ.date < today && getEffectiveItemStatus(occ, today) === "missed" && !seen.has(occ.id)) {
        items.push(occ);
      }
    });
    return items
      .filter(it => getEffectiveItemStatus(it, today) === "missed")
      .sort((a, b) => a.date.localeCompare(b.date));
  }
  return [];
}

function getPlanOverviewMetrics() {
  const today = todayISO();
  const { start: thisWeekStart, end: thisWeekEnd } = getWeekRangeISO(today);
  const todayItems = getAllScheduledItemsForRange(today, today);
  const todayCompleted = todayItems.filter(it => getEffectiveItemStatus(it) === "completed").length;
  const weekItems = getAllScheduledItemsForRange(thisWeekStart, thisWeekEnd);
  const weekCompleted = weekItems.filter(it => getEffectiveItemStatus(it) === "completed").length;
  const missed = getMissedWorkouts();
  const upcomingPool = getAllScheduledItemsForRange(today, addDaysISO(today, 90))
    .filter(it => getEffectiveItemStatus(it) === "upcoming");
  const nextUpcoming = upcomingPool[0] || null;
  let restDaysCount = 0;
  if (data.activePlan?.type === "weekly" && data.weeklyPlan) {
    for (let i = 0; i < 7; i += 1) {
      const d = addDaysISO(today, i);
      const wd = getISOWeekday(d);
      if (data.weeklyPlan.days[String(wd)]?.isRest) restDaysCount += 1;
    }
  }
  const totalCompleted = data.sessions.length;
  return { todayItems, todayCompleted, weekItems, weekCompleted, missed, nextUpcoming, restDaysCount, totalCompleted };
}

function buildStatusBadge(status) {
  const span = document.createElement("span");
  const map = {
    upcoming: ["upcoming", "Upcoming"],
    completed: ["completed", "Completed"],
    missed: ["missed", "Missed"],
    skipped: ["skipped", "Skipped"],
    rest: ["rest", "Rest Day"]
  };
  const [cls, label] = map[status] || ["upcoming", "Upcoming"];
  span.className = `plan-status-badge ${cls}`;
  span.textContent = label;
  return span;
}

function buildTypeBadge(workoutType, unavailable = false) {
  const span = document.createElement("span");
  if (unavailable) {
    span.className = "type-badge is-unavailable";
    span.textContent = "Session unavailable";
  } else if (workoutType === "library") {
    span.className = "type-badge is-library";
    span.textContent = "Library";
  } else {
    span.className = "type-badge is-custom";
    span.textContent = "Custom";
  }
  return span;
}

function createScheduledItemRow(item, planType, options = {}) {
  const status = getEffectiveItemStatus(item);
  const unavailable = isScheduledLibraryUnavailable(item);
  const lib = item.workoutType === "library" ? getLibrarySessionById(item.librarySessionId) : null;
  const displayName = getScheduledDisplayName(item);

  const row = document.createElement("div");
  row.className = `scheduled-item-row${unavailable ? " is-unavailable" : ""}`;

  if (item.workoutType === "library") {
    const thumb = createSafeThumbElement(lib ? getEffectiveThumbnail(lib) : "", `${displayName} thumbnail`, "scheduled-thumb");
    row.appendChild(thumb);
  }

  const info = document.createElement("div");
  info.className = "scheduled-item-info";
  const titleRow = document.createElement("div");
  titleRow.className = "scheduled-item-title-row";
  const title = document.createElement("strong");
  title.textContent = displayName;
  titleRow.append(title, buildTypeBadge(item.workoutType, unavailable), buildStatusBadge(status));

  const meta = document.createElement("span");
  meta.className = "scheduled-item-meta";
  const parts = [];
  if (item.workoutType === "custom" && Array.isArray(item.exercises) && item.exercises.length) {
    parts.push(`${item.exercises.length} ${item.exercises.length === 1 ? "exercise" : "exercises"}: ${item.exercises.slice(0, 3).map(ex => ex.name).join(", ")}${item.exercises.length > 3 ? "…" : ""}`);
  } else if (unavailable) {
    parts.push("Deleted from Workout Library — replace or remove");
  } else if (lib) {
    parts.push(lib.provider === "youtube" ? "YouTube session" : lib.provider === "vimeo" ? "Vimeo session" : "Video session");
  }
  if (item.originalDate && item.originalDate !== item.date) {
    parts.push(`Moved from ${formatDate(item.originalDate, { month: "short", year: undefined })}`);
  }
  if (status === "completed" && item.completedDate) {
    parts.push(`Completed ${formatDate(item.completedDate, { month: "short" })}`);
  }
  meta.textContent = parts.join(" · ");
  info.append(titleRow, meta);

  const actions = document.createElement("div");
  actions.className = "scheduled-item-actions";

  if (unavailable && status !== "completed") {
    const replaceBtn = document.createElement("button");
    replaceBtn.type = "button";
    replaceBtn.className = "row-action";
    replaceBtn.textContent = "Replace";
    replaceBtn.addEventListener("click", () => openReplaceUnavailableModal(planType, item));
    actions.appendChild(replaceBtn);
  } else if (status !== "completed" && status !== "skipped") {
    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "primary-button";
    startBtn.style.padding = "7px 12px";
    startBtn.style.fontSize = "12px";
    startBtn.textContent = "Start";
    startBtn.addEventListener("click", () => startScheduledWorkout(planType, item));
    actions.appendChild(startBtn);
  }

  if (lib && isSafeHttpUrl(lib.videoUrl)) {
    const videoBtn = document.createElement("button");
    videoBtn.type = "button";
    videoBtn.className = "row-action";
    videoBtn.textContent = "Video";
    videoBtn.addEventListener("click", () => openVideoPreview(lib.videoUrl, lib.title));
    actions.appendChild(videoBtn);
  }

  if (status === "completed" && item.workoutRecordId) {
    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "row-action";
    viewBtn.textContent = "Edit log";
    viewBtn.addEventListener("click", () => editSession(item.workoutRecordId));
    actions.appendChild(viewBtn);
  }

  if (status !== "completed") {
    if (options.showEditTemplate && !unavailable) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "row-action";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => openScheduleWorkoutModal(planType, { weekday: options.weekday, item }));
      actions.appendChild(editBtn);
    }

    const reschedBtn = document.createElement("button");
    reschedBtn.type = "button";
    reschedBtn.className = "row-action";
    reschedBtn.textContent = status === "missed" ? "Reschedule" : "Move";
    reschedBtn.addEventListener("click", () => openRescheduleModal(planType, item));
    actions.appendChild(reschedBtn);

    if (status === "skipped") {
      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "row-action";
      undoBtn.textContent = "Restore";
      undoBtn.addEventListener("click", () => fitnessService.setScheduledItemStatus(planType, item, "upcoming"));
      actions.appendChild(undoBtn);
    } else {
      const skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "row-action";
      skipBtn.textContent = "Skip";
      skipBtn.addEventListener("click", () => fitnessService.setScheduledItemStatus(planType, item, "skipped"));
      actions.appendChild(skipBtn);
    }
  }

  if (options.canRemove) {
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "row-action delete-action";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", async () => {
      const ok = await confirmAction({
        title: "Remove scheduled workout?",
        message: planType === "weekly"
          ? `Remove "${displayName}" from ${getWeekdayName(options.weekday)} going forward? Completed history stays intact.`
          : `Remove "${displayName}" scheduled for ${formatDate(item.date)}? Completed history stays intact.`,
        confirmLabel: "Remove",
        danger: true
      });
      if (!ok) return;
      if (planType === "weekly") {
        await fitnessService.removeWeeklyTemplateItem(options.weekday, item.templateItemId || item.id);
      } else {
        await fitnessService.removeCustomPlanEntry(item.id);
      }
    });
    actions.appendChild(removeBtn);
  }

  row.append(info, actions);
  return row;
}

function renderMissedWorkoutsPanel(missed) {
  const panel = document.getElementById("missedWorkoutsPanel");
  const list = document.getElementById("missedWorkoutsList");
  if (!panel || !list) return;
  if (!missed.length) {
    panel.hidden = true;
    list.replaceChildren();
    return;
  }
  panel.hidden = false;
  list.replaceChildren();
  const planType = data.activePlan.type;
  missed.forEach(item => {
    const row = document.createElement("div");
    row.className = "missed-row";
    const info = document.createElement("div");
    info.className = "missed-row-info";
    const title = document.createElement("strong");
    title.className = "missed-row-title";
    title.textContent = getScheduledDisplayName(item);
    const meta = document.createElement("span");
    meta.className = "missed-row-meta";
    meta.textContent = `Scheduled for ${formatDate(item.date, { weekday: "short" })}${item.originalDate && item.originalDate !== item.date ? ` (originally ${formatDate(item.originalDate, { month: "short" })})` : ""}`;
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "missed-row-actions";
    const unavailable = isScheduledLibraryUnavailable(item);
    if (unavailable) {
      const replaceBtn = document.createElement("button");
      replaceBtn.type = "button";
      replaceBtn.className = "row-action";
      replaceBtn.textContent = "Replace";
      replaceBtn.addEventListener("click", () => openReplaceUnavailableModal(planType, item));
      actions.appendChild(replaceBtn);
    } else {
      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "primary-button";
      startBtn.style.padding = "7px 12px";
      startBtn.style.fontSize = "12px";
      startBtn.textContent = "Start";
      startBtn.addEventListener("click", () => startScheduledWorkout(planType, item));
      actions.appendChild(startBtn);
    }

    const reschedBtn = document.createElement("button");
    reschedBtn.type = "button";
    reschedBtn.className = "row-action";
    reschedBtn.textContent = "Reschedule";
    reschedBtn.addEventListener("click", () => openRescheduleModal(planType, item));

    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "row-action";
    skipBtn.textContent = "Skip";
    skipBtn.addEventListener("click", () => fitnessService.setScheduledItemStatus(planType, item, "skipped"));

    actions.append(reschedBtn, skipBtn);
    row.append(info, actions);
    list.appendChild(row);
  });
}

function renderWeeklyPlanView() {
  const grid = document.getElementById("weeklyPlanGrid");
  if (!grid || !data.weeklyPlan) return;
  const baseWeekStart = getSundayOfWeekISO(todayISO());
  const viewWeekStart = addDaysISO(baseWeekStart, scheduleWeekOffset * 7);
  const viewWeekEnd = addDaysISO(viewWeekStart, 6);
  document.getElementById("scheduleWeekRange").textContent = `${formatDate(viewWeekStart, { month: "short", year: undefined })} – ${formatDate(viewWeekEnd, { month: "short" })}`;
  document.getElementById("scheduleWeekSub").textContent = scheduleWeekOffset === 0
    ? "Current week"
    : scheduleWeekOffset > 0 ? `${scheduleWeekOffset} week${scheduleWeekOffset === 1 ? "" : "s"} ahead` : `${Math.abs(scheduleWeekOffset)} week${scheduleWeekOffset === -1 ? "" : "s"} ago`;

  const today = todayISO();
  const weekDays = getWeeklyOccurrencesForWeek(viewWeekStart);
  grid.replaceChildren();

  weekDays.forEach(day => {
    const card = document.createElement("article");
    card.className = `weekday-card${day.date === today ? " is-today" : ""}${day.isRest ? " is-rest" : ""}`;

    const head = document.createElement("div");
    head.className = "weekday-card-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "weekday-title";
    const strong = document.createElement("strong");
    strong.textContent = `${day.dayName}${day.date === today ? " · Today" : ""}`;
    const sub = document.createElement("span");
    sub.textContent = formatDate(day.date, { month: "short", year: undefined });
    titleWrap.append(strong, sub);

    const headActions = document.createElement("div");
    headActions.className = "weekday-actions";
    const restBtn = document.createElement("button");
    restBtn.type = "button";
    restBtn.className = "row-action";
    restBtn.textContent = day.templateIsRest ? "Active day" : "Rest day";
    restBtn.addEventListener("click", () => fitnessService.toggleWeeklyRestDay(day.weekday));

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "row-action";
    addBtn.textContent = "+ Add";
    addBtn.addEventListener("click", () => openScheduleWorkoutModal("weekly", { weekday: day.weekday }));
    headActions.append(restBtn, addBtn);
    head.append(titleWrap, headActions);

    const itemsWrap = document.createElement("div");
    itemsWrap.className = "weekday-items";
    if (day.items.length) {
      day.items.forEach(item => {
        const canEditTpl = Boolean(item.templateItemId && data.weeklyPlan.days[String(day.weekday)]?.items.some(t => t.id === item.templateItemId));
        itemsWrap.appendChild(createScheduledItemRow(item, "weekly", {
          weekday: day.weekday,
          showEditTemplate: canEditTpl,
          canRemove: canEditTpl
        }));
      });
    } else if (day.isRest) {
      const restLine = document.createElement("div");
      restLine.className = "weekday-empty";
      restLine.append(buildStatusBadge("rest"), document.createTextNode(" Recovery day — never counted as missed."));
      itemsWrap.appendChild(restLine);
    } else {
      const empty = document.createElement("p");
      empty.className = "weekday-empty";
      empty.textContent = day.date < data.weeklyPlan.startDate
        ? "Before plan start date."
        : "No workout scheduled yet.";
      itemsWrap.appendChild(empty);
    }

    card.append(head, itemsWrap);
    grid.appendChild(card);
  });
}

function renderCustomPlanView() {
  const list = document.getElementById("customPlanList");
  if (!list || !data.customPlan) return;
  list.replaceChildren();
  const entries = [...data.customPlan.entries].sort((a, b) => a.date.localeCompare(b.date));

  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "No dated workouts scheduled yet";
    const p = document.createElement("p");
    p.textContent = "Schedule individual Library or Custom workouts on specific dates.";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "primary-button";
    btn.textContent = "Schedule first workout";
    btn.addEventListener("click", () => openScheduleWorkoutModal("custom", { date: todayISO() }));
    empty.append(h3, p, btn);
    list.appendChild(empty);
    return;
  }

  const byDate = new Map();
  entries.forEach(entry => {
    if (!byDate.has(entry.date)) byDate.set(entry.date, []);
    byDate.get(entry.date).push(entry);
  });

  const today = todayISO();
  byDate.forEach((dateEntries, date) => {
    const group = document.createElement("article");
    group.className = "custom-date-group";
    const head = document.createElement("div");
    head.className = "custom-date-group-head";
    const label = document.createElement("strong");
    label.textContent = `${formatDate(date, { weekday: "long", month: "long" })}${date === today ? " · Today" : ""}`;
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "row-action";
    addBtn.textContent = "+ Add another";
    addBtn.addEventListener("click", () => openScheduleWorkoutModal("custom", { date }));
    head.append(label, addBtn);

    const itemsWrap = document.createElement("div");
    itemsWrap.className = "custom-date-group-items";
    dateEntries.forEach(entry => {
      itemsWrap.appendChild(createScheduledItemRow(entry, "custom", {
        showEditTemplate: true,
        canRemove: true
      }));
    });

    group.append(head, itemsWrap);
    list.appendChild(group);
  });
}

function renderLegacyPlanArchive() {
  const archive = document.getElementById("legacyPlanArchive");
  if (!archive) return;
  const hasLegacyData = data.sessions.some(s => s.videoId) || data.completed.length > 0;
  archive.hidden = !hasLegacyData;
  if (!hasLegacyData) return;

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
      renderLegacyPlanArchive();
      document.getElementById(`week-tab-${week}`).focus();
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
      if (isComplete) marker.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>';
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

function getCurrentViewedPlanType() {
  if (selectedPlanViewType === "weekly" && data.weeklyPlan) return "weekly";
  if (selectedPlanViewType === "custom" && data.customPlan) return "custom";
  if (data.activePlan?.type === "weekly" && data.weeklyPlan) return "weekly";
  if (data.activePlan?.type === "custom" && data.customPlan) return "custom";
  return null;
}

function renderPlanDirectory() {
  const grid = document.getElementById("planDirectoryGrid");
  if (!grid) return;
  grid.replaceChildren();

  const savedTypes = [];
  if (data.weeklyPlan) savedTypes.push("weekly");
  if (data.customPlan) savedTypes.push("custom");

  savedTypes.forEach(type => {
    const isWeekly = type === "weekly";
    const plan = isWeekly ? data.weeklyPlan : data.customPlan;
    const isActive = data.activePlan?.type === type;
    const card = document.createElement("article");
    card.className = `card plan-dir-card${isActive ? " is-active" : ""}`;

    const top = document.createElement("div");
    top.className = "plan-dir-card-top";
    const typeBadge = document.createElement("span");
    typeBadge.className = "plan-type-badge";
    typeBadge.textContent = isWeekly ? "WEEKLY ROUTINE" : "CUSTOM PLAN";
    const statusBadge = document.createElement("span");
    statusBadge.className = `status-pill${isActive ? " is-complete" : ""}`;
    statusBadge.textContent = isActive ? "Active" : "Inactive";
    top.append(typeBadge, statusBadge);

    const h3 = document.createElement("h3");
    h3.textContent = plan.name;
    const meta = document.createElement("p");
    meta.className = "card-description";
    if (isWeekly) {
      let workoutCount = 0;
      let restCount = 0;
      for (let wd = 1; wd <= 7; wd += 1) {
        const d = plan.days[String(wd)];
        if (d?.isRest) restCount += 1;
        else workoutCount += d?.items?.length || 0;
      }
      meta.textContent = `${workoutCount} repeating ${workoutCount === 1 ? "workout" : "workouts"} · ${restCount} rest ${restCount === 1 ? "day" : "days"} · Started ${formatDate(plan.startDate || todayISO())}`;
    } else {
      const count = plan.entries?.length || 0;
      meta.textContent = `${count} dated ${count === 1 ? "workout" : "workouts"} scheduled`;
    }

    const actions = document.createElement("div");
    actions.className = "plan-dir-actions";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "primary-button";
    openBtn.textContent = "Open plan";
    openBtn.addEventListener("click", () => {
      selectedPlanViewType = type;
      planViewMode = "detail";
      renderPlan();
    });

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "secondary-button";
    toggleBtn.textContent = isActive ? "Deactivate" : "Activate";
    toggleBtn.addEventListener("click", async () => {
      if (isActive) await fitnessService.deactivatePlan();
      else await fitnessService.activatePlan(type);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "danger-button";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      const ok = await confirmAction({
        title: `Delete ${isWeekly ? "Weekly Routine" : "Custom Plan"}?`,
        message: `Delete "${plan.name}"? All completed workout history stays safe in History and Progress.`,
        confirmLabel: "Delete plan",
        danger: true
      });
      if (ok) {
        const deleted = await fitnessService.deletePlanByType(type);
        if (deleted && selectedPlanViewType === type) {
          selectedPlanViewType = null;
          planViewMode = "overview";
        }
      }
    });

    actions.append(openBtn, toggleBtn, delBtn);
    card.append(top, h3, meta, actions);
    grid.appendChild(card);
  });

  if (!data.weeklyPlan || !data.customPlan) {
    const addCard = document.createElement("article");
    addCard.className = "card plan-dir-card plan-dir-add";
    const missing = !data.weeklyPlan && !data.customPlan
      ? "Create a Weekly Routine or Custom Plan"
      : !data.weeklyPlan ? "Add a Weekly Routine" : "Add a Custom Plan";
    const h3 = document.createElement("h3");
    h3.textContent = missing;
    const p = document.createElement("p");
    p.className = "card-description";
    p.textContent = !data.weeklyPlan
      ? "Build a repeating Sunday–Saturday schedule with rest days."
      : "Schedule individual workouts on specific calendar dates.";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "secondary-button";
    addBtn.textContent = !data.weeklyPlan ? "Create Weekly Routine" : "Create Custom Plan";
    addBtn.addEventListener("click", () => {
      document.getElementById("newPlanNameInput").value = "";
      openModal("planTypeModal");
    });
    addCard.append(h3, p, addBtn);
    grid.appendChild(addCard);
  }
}

function renderPlan() {
  const emptyState = document.getElementById("planEmptyState");
  const directory = document.getElementById("planOverviewDirectory");
  const activeContent = document.getElementById("planActiveContent");
  const headerActions = document.getElementById("planHeaderActions");
  const addCustomBtn = document.getElementById("addCustomPlanEntryBtn");
  const switchBtn = document.getElementById("switchPlanBtn");
  const toggleActiveBtn = document.getElementById("togglePlanActiveBtn");
  const subtitle = document.getElementById("planSubtitle");
  const statusBadge = document.getElementById("viewedPlanStatusBadge");

  const hasAnyPlan = Boolean(data.weeklyPlan || data.customPlan);
  if (!hasAnyPlan) {
    emptyState.hidden = false;
    if (directory) directory.hidden = true;
    activeContent.hidden = true;
    if (headerActions) headerActions.hidden = true;
    addCustomBtn.hidden = true;
    planViewMode = "auto";
    selectedPlanViewType = null;
    subtitle.textContent = "Create a Weekly Routine or Custom Plan to schedule your workouts.";
    renderLegacyPlanArchive();
    return;
  }

  emptyState.hidden = true;
  const viewedType = getCurrentViewedPlanType();
  const showOverview = planViewMode === "overview" || (!viewedType);

  if (showOverview) {
    if (directory) directory.hidden = false;
    activeContent.hidden = true;
    if (headerActions) headerActions.hidden = true;
    subtitle.textContent = "Select a saved plan to edit its schedule, or switch which plan is active. Leaving a plan never deletes or deactivates it.";
    renderPlanDirectory();
    renderLegacyPlanArchive();
    return;
  }

  if (directory) directory.hidden = true;
  activeContent.hidden = false;
  if (headerActions) headerActions.hidden = false;
  selectedPlanViewType = viewedType;

  const isViewedActive = data.activePlan?.type === viewedType;
  const viewedPlan = viewedType === "weekly" ? data.weeklyPlan : data.customPlan;

  addCustomBtn.hidden = false;
  addCustomBtn.textContent = viewedType === "weekly" ? "Add to routine" : "Schedule workout";
  if (switchBtn) switchBtn.hidden = true;
  if (toggleActiveBtn) toggleActiveBtn.textContent = isViewedActive ? "Deactivate" : "Activate";
  if (statusBadge) {
    statusBadge.textContent = isViewedActive ? "Active" : "Inactive";
    statusBadge.className = `status-pill${isViewedActive ? " is-complete" : ""}`;
  }

  subtitle.textContent = viewedType === "weekly"
    ? "Repeating Sunday–Saturday workout routine. Use All plans to return without deleting or deactivating."
    : "Individual workouts scheduled on specific dates. Use All plans to return without deleting or deactivating.";

  document.getElementById("activePlanTypeBadge").textContent = viewedType === "weekly" ? "WEEKLY ROUTINE" : "CUSTOM PLAN";
  document.getElementById("activePlanTitle").textContent = viewedPlan.name;
  document.getElementById("activePlanMeta").textContent = viewedType === "weekly"
    ? `Started ${formatDate(data.weeklyPlan?.startDate || todayISO())}${isViewedActive ? " · Active on Dashboard" : " · Inactive (saved)"}`
    : `${data.customPlan?.entries.length || 0} scheduled ${(data.customPlan?.entries.length || 0) === 1 ? "workout" : "workouts"}${isViewedActive ? " · Active on Dashboard" : " · Inactive (saved)"}`;

  const ov = getPlanOverviewMetrics();
  document.getElementById("ovTodayCount").textContent = isViewedActive ? `${ov.todayCompleted} / ${ov.todayItems.length}` : "—";
  document.getElementById("ovTodayDetail").textContent = !isViewedActive
    ? "Activate to track today"
    : ov.todayItems.length
      ? ov.todayCompleted === ov.todayItems.length ? "All done for today" : "Scheduled today"
      : "No workout due";
  document.getElementById("ovNextTitle").textContent = isViewedActive ? (ov.nextUpcoming ? getScheduledDisplayName(ov.nextUpcoming) : "None") : "—";
  document.getElementById("ovNextDetail").textContent = !isViewedActive
    ? "Plan inactive"
    : ov.nextUpcoming
      ? `${formatDate(ov.nextUpcoming.date, { weekday: "short", month: "short", year: undefined })}`
      : "All caught up";
  document.getElementById("ovWeekSummary").textContent = isViewedActive ? `${ov.weekCompleted} / ${ov.weekItems.length}` : "—";
  document.getElementById("ovWeekDetail").textContent = !isViewedActive ? "Plan inactive" : (ov.weekItems.length ? "This week completed" : "No scheduled workouts");
  document.getElementById("ovTotalCompleted").textContent = String(ov.totalCompleted);
  document.getElementById("ovRestDays").textContent = String(isViewedActive ? ov.restDaysCount : 0);
  document.getElementById("ovMissedCount").textContent = String(isViewedActive ? ov.missed.length : 0);
  document.getElementById("ovMissedDetail").textContent = isViewedActive ? (ov.missed.length ? "Action needed" : "Up to date") : "Plan inactive";
  document.getElementById("ovMissedCard").classList.toggle("has-missed", isViewedActive && ov.missed.length > 0);

  renderMissedWorkoutsPanel(isViewedActive ? ov.missed : []);

  const weeklyView = document.getElementById("weeklyPlanView");
  const customView = document.getElementById("customPlanView");
  if (viewedType === "weekly") {
    weeklyView.hidden = false;
    customView.hidden = true;
    renderWeeklyPlanView();
  } else {
    weeklyView.hidden = true;
    customView.hidden = false;
    renderCustomPlanView();
  }

  renderLegacyPlanArchive();
}

function setScheduleModalType(type) {
  const mode = type === "custom" ? "custom" : "library";
  document.getElementById("schedWorkoutType").value = mode;
  const libBtn = document.getElementById("schedTypeLibraryBtn");
  const customBtn = document.getElementById("schedTypeCustomBtn");
  libBtn.classList.toggle("active", mode === "library");
  libBtn.setAttribute("aria-selected", String(mode === "library"));
  customBtn.classList.toggle("active", mode === "custom");
  customBtn.setAttribute("aria-selected", String(mode === "custom"));
  document.getElementById("schedLibraryFields").hidden = mode !== "library";
  document.getElementById("schedCustomFields").hidden = mode !== "custom";
}

function populateScheduleLibrarySelect(selectedId = "") {
  const select = document.getElementById("schedLibrarySelect");
  if (!select) return;
  const sessions = fitnessService.getLibrarySessions();
  select.replaceChildren();
  if (!sessions.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No library sessions yet — add one in Setup";
    select.appendChild(opt);
    rebuildCustomSelectOptions(select);
    return;
  }
  sessions.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.title;
    select.appendChild(opt);
  });
  if (selectedId && sessions.some(s => s.id === selectedId)) select.value = selectedId;
  rebuildCustomSelectOptions(select);
}

function addSchedExerciseRow(name = "", sets = "", reps = "") {
  const container = document.getElementById("schedExerciseRows");
  if (!container || container.querySelectorAll(".exercise-row").length >= 100) return;
  const row = document.createElement("div");
  row.className = "exercise-row";
  const exInput = document.createElement("input");
  exInput.type = "text";
  exInput.placeholder = "Exercise name";
  exInput.value = name;
  exInput.maxLength = 100;
  exInput.setAttribute("aria-label", "Exercise name");
  const setInput = document.createElement("input");
  setInput.type = "number";
  setInput.placeholder = "3";
  setInput.min = "1";
  setInput.max = "100";
  setInput.step = "1";
  setInput.value = sets;
  setInput.setAttribute("aria-label", "Sets");
  const repInput = document.createElement("input");
  repInput.type = "text";
  repInput.placeholder = "8–12";
  repInput.value = reps;
  repInput.maxLength = 30;
  repInput.setAttribute("aria-label", "Reps");
  const remBtn = document.createElement("button");
  remBtn.type = "button";
  remBtn.className = "remove-exercise";
  remBtn.setAttribute("aria-label", "Remove exercise");
  remBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>';
  remBtn.addEventListener("click", () => {
    if (container.querySelectorAll(".exercise-row").length > 1) row.remove();
  });
  row.append(exInput, setInput, repInput, remBtn);
  container.appendChild(row);
}

function openScheduleWorkoutModal(planType, { weekday = 1, date = todayISO(), item = null } = {}) {
  document.getElementById("scheduleWorkoutForm").reset();
  document.getElementById("schedPlanType").value = planType;
  document.getElementById("schedEditId").value = item ? (planType === "weekly" ? (item.templateItemId || item.id) : item.id) : "";
  document.getElementById("schedOriginalWeekday").value = planType === "weekly" && item ? String(weekday) : "";
  document.getElementById("schedWeekdayField").hidden = planType !== "weekly";
  document.getElementById("schedDateField").hidden = planType !== "custom";
  document.getElementById("schedWeekday").value = String(weekday);
  syncCustomSelect(document.getElementById("schedWeekday"));
  document.getElementById("schedDate").value = item?.date || date || todayISO();
  document.getElementById("scheduleModalTitle").textContent = item ? "Edit scheduled workout" : "Schedule workout";
  document.getElementById("saveScheduleBtn").textContent = item ? "Save changes" : "Add to plan";

  populateScheduleLibrarySelect(item?.librarySessionId || "");
  document.getElementById("schedCustomName").value = item?.workoutType === "custom" ? (item.name || "") : "";
  const exRows = document.getElementById("schedExerciseRows");
  exRows.replaceChildren();
  if (item?.workoutType === "custom" && Array.isArray(item.exercises) && item.exercises.length) {
    item.exercises.forEach(ex => addSchedExerciseRow(ex.name, ex.sets, ex.reps));
  } else {
    addSchedExerciseRow();
  }
  setScheduleModalType(item ? item.workoutType : (fitnessService.getLibrarySessions().length ? "library" : "custom"));
  openModal("scheduleWorkoutModal");
}

function openRescheduleModal(planType, item) {
  document.getElementById("rescheduleForm").reset();
  document.getElementById("reschedTargetType").value = planType;
  document.getElementById("reschedTargetId").value = item.id;
  document.getElementById("reschedOriginalDate").value = item.originalDate || item.date;
  document.getElementById("reschedNewDate").value = item.date >= todayISO() ? item.date : todayISO();
  document.getElementById("rescheduleModalTitle").textContent = "Reschedule workout";
  document.getElementById("rescheduleModalCopy").textContent = `Move "${getScheduledDisplayName(item)}" to a new date. Its original date (${formatDate(item.originalDate || item.date)}) will be preserved.`;
  document.getElementById("rescheduleModal").dataset.itemJson = JSON.stringify(item);
  openModal("rescheduleModal");
}

async function openReplaceUnavailableModal(planType, item) {
  const sessions = fitnessService.getLibrarySessions();
  if (!sessions.length) {
    const createNow = await confirmAction({
      title: "Library is empty",
      message: "Your Workout Library has no sessions to replace this with. Would you like to add a new session now?",
      confirmLabel: "Add session",
      danger: false
    });
    if (createNow) openLibrarySessionModal(null, { planType, item });
    return;
  }
  // Open schedule modal in library mode? Better: reuse a clean confirm/select or open schedule modal directly?
  // Let's use schedule modal in locked library-replace mode for crystal-clear UX!
  openScheduleWorkoutModal(planType, { weekday: getISOWeekday(item.date), date: item.date, item });
  setScheduleModalType("library");
  document.getElementById("scheduleModalTitle").textContent = "Replace unavailable session";
  document.getElementById("scheduleWorkoutModal").dataset.replaceItemJson = JSON.stringify(item);
}

function bindPlanEvents() {
  document.getElementById("createPlanBtn")?.addEventListener("click", () => {
    document.getElementById("newPlanNameInput").value = "";
    openModal("planTypeModal");
  });
  document.getElementById("directoryCreatePlanBtn")?.addEventListener("click", () => {
    document.getElementById("newPlanNameInput").value = "";
    openModal("planTypeModal");
  });
  document.getElementById("switchPlanBtn")?.addEventListener("click", () => {
    document.getElementById("newPlanNameInput").value = "";
    openModal("planTypeModal");
  });
  document.getElementById("backToPlansBtn")?.addEventListener("click", () => {
    planViewMode = "overview";
    selectedPlanViewType = null;
    renderPlan();
  });
  document.getElementById("togglePlanActiveBtn")?.addEventListener("click", async () => {
    const viewedType = getCurrentViewedPlanType();
    if (!viewedType) return;
    if (data.activePlan?.type === viewedType) {
      await fitnessService.deactivatePlan();
    } else {
      await fitnessService.activatePlan(viewedType);
    }
  });
  document.querySelectorAll("[data-select-plan-type]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const type = btn.dataset.selectPlanType;
      const name = document.getElementById("newPlanNameInput").value.trim();
      const ok = await fitnessService.createPlan(type, name);
      if (ok) {
        scheduleWeekOffset = 0;
        selectedPlanViewType = type;
        planViewMode = "detail";
        closeModal("planTypeModal");
        renderPlan();
      }
    });
  });

  document.getElementById("editPlanMetaBtn")?.addEventListener("click", () => {
    const viewedType = getCurrentViewedPlanType();
    if (!viewedType) return;
    const plan = viewedType === "weekly" ? data.weeklyPlan : data.customPlan;
    const input = document.getElementById("renamePlanInput");
    if (input) input.value = plan?.name || "";
    openModal("renamePlanModal");
    window.setTimeout(() => input?.select(), 20);
  });

  document.getElementById("renamePlanForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const input = document.getElementById("renamePlanInput");
    const nextName = input ? input.value.trim() : "";
    if (!nextName) {
      showToast("Enter a plan name.", "error");
      input?.focus();
      return;
    }
    const viewedType = getCurrentViewedPlanType();
    if (await fitnessService.updatePlanMeta(nextName, viewedType)) {
      closeModal("renamePlanModal");
    }
  });

  document.getElementById("deletePlanBtn")?.addEventListener("click", async () => {
    const viewedType = getCurrentViewedPlanType();
    if (!viewedType) return;
    const plan = viewedType === "weekly" ? data.weeklyPlan : data.customPlan;
    if (!plan) return;
    const ok = await confirmAction({
      title: "Delete workout plan?",
      message: `Delete "${plan.name}"? All completed workout history will remain completely safe in History and Progress.`,
      confirmLabel: "Delete plan",
      danger: true
    });
    if (ok) {
      const deleted = await fitnessService.deletePlanByType(viewedType);
      if (deleted) {
        selectedPlanViewType = null;
        planViewMode = (data.weeklyPlan || data.customPlan) ? "overview" : "auto";
        renderPlan();
      }
    }
  });

  document.getElementById("addCustomPlanEntryBtn")?.addEventListener("click", () => {
    const viewedType = getCurrentViewedPlanType();
    if (!viewedType) return;
    openScheduleWorkoutModal(viewedType, { weekday: getISOWeekday(todayISO()), date: todayISO() });
  });

  document.getElementById("prevScheduleWeekBtn")?.addEventListener("click", () => {
    scheduleWeekOffset -= 1;
    renderWeeklyPlanView();
  });
  document.getElementById("thisScheduleWeekBtn")?.addEventListener("click", () => {
    scheduleWeekOffset = 0;
    renderWeeklyPlanView();
  });
  document.getElementById("nextScheduleWeekBtn")?.addEventListener("click", () => {
    scheduleWeekOffset += 1;
    renderWeeklyPlanView();
  });

  document.getElementById("schedTypeLibraryBtn")?.addEventListener("click", () => setScheduleModalType("library"));
  document.getElementById("schedTypeCustomBtn")?.addEventListener("click", () => setScheduleModalType("custom"));
  document.getElementById("schedAddExerciseBtn")?.addEventListener("click", () => {
    addSchedExerciseRow();
    document.querySelector("#schedExerciseRows .exercise-row:last-child input")?.focus();
  });

  document.getElementById("scheduleWorkoutForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const modal = document.getElementById("scheduleWorkoutModal");
    const planType = document.getElementById("schedPlanType").value;
    const editId = document.getElementById("schedEditId").value.trim();
    const workoutType = document.getElementById("schedWorkoutType").value;
    const weekday = Number(document.getElementById("schedWeekday").value);
    const origWdRaw = document.getElementById("schedOriginalWeekday").value;
    const origWd = origWdRaw ? Number(origWdRaw) : null;
    const date = document.getElementById("schedDate").value;

    // Special path: replacing an unavailable deleted Library session reference.
    if (modal.dataset.replaceItemJson) {
      const replaceItem = JSON.parse(modal.dataset.replaceItemJson);
      const newLibId = document.getElementById("schedLibrarySelect").value;
      if (!newLibId) {
        showToast("Select a replacement Workout Library session.", "error");
        return;
      }
      delete modal.dataset.replaceItemJson;
      const ok = await fitnessService.replaceUnavailableReference(planType, replaceItem, newLibId);
      if (ok) closeModal("scheduleWorkoutModal");
      return;
    }

    let item;
    if (workoutType === "library") {
      const libId = document.getElementById("schedLibrarySelect").value;
      const lib = getLibrarySessionById(libId);
      if (!lib) {
        showToast("Select a Workout Library session (or add one in Setup first).", "error");
        return;
      }
      item = {
        id: editId || generateId(planType === "weekly" ? "wtpl" : "cent"),
        workoutType: "library",
        librarySessionId: lib.id,
        name: lib.title,
        exercises: [],
        unavailableSessionName: ""
      };
    } else {
      const name = document.getElementById("schedCustomName").value.trim();
      const rows = [...document.querySelectorAll("#schedExerciseRows .exercise-row")];
      const exercises = rows.map(row => {
        const inputs = row.querySelectorAll("input");
        return { name: inputs[0].value.trim(), sets: inputs[1].value, reps: inputs[2].value.trim() };
      });
      if (!name || name.length > 100) {
        showToast("Enter a workout name up to 100 characters.", "error");
        return;
      }
      if (!exercises.length || exercises.some(ex => !validExerciseItem(ex))) {
        showToast("Complete each exercise name, sets (1–100), and reps.", "error");
        return;
      }
      item = {
        id: editId || generateId(planType === "weekly" ? "wtpl" : "cent"),
        workoutType: "custom",
        librarySessionId: null,
        name,
        exercises,
        unavailableSessionName: ""
      };
    }

    let ok = false;
    if (planType === "weekly") {
      let allowDuplicate = false;
      if (item.workoutType === "library") {
        const dayItems = data.weeklyPlan?.days?.[String(weekday)]?.items || [];
        const duplicate = dayItems.some(it => it.id !== item.id && it.workoutType === "library" && it.librarySessionId === item.librarySessionId);
        if (duplicate) {
          allowDuplicate = await confirmAction({
            title: "Duplicate workout on same day?",
            message: `"${item.name}" is already scheduled on ${getWeekdayName(weekday)}. Add another copy to ${getWeekdayName(weekday)}?`,
            confirmLabel: "Add duplicate",
            danger: false
          });
          if (!allowDuplicate) return;
        }
      }
      ok = await fitnessService.saveWeeklyTemplateItem(weekday, item, origWd, { allowDuplicate });
    } else {
      if (!isValidISODate(date)) {
        showToast("Choose a valid date.", "error");
        return;
      }
      ok = await fitnessService.saveCustomPlanEntry({
        ...item,
        date,
        originalDate: date,
        status: "upcoming"
      });
    }
    if (ok) closeModal("scheduleWorkoutModal");
  });

  document.getElementById("rescheduleForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const modal = document.getElementById("rescheduleModal");
    const planType = document.getElementById("reschedTargetType").value;
    const newDate = document.getElementById("reschedNewDate").value;
    const rawItem = modal.dataset.itemJson;
    if (!rawItem) return;
    const item = JSON.parse(rawItem);
    const ok = await fitnessService.rescheduleScheduledItem(planType, item, newDate);
    if (ok) {
      delete modal.dataset.itemJson;
      closeModal("rescheduleModal");
    }
  });
}

/* ---- Dynamic Workout Library Gallery ---- */
function renderVideos() {
  const grid = document.getElementById("videoGrid");
  const sessions = fitnessService.getLibrarySessions();
  document.getElementById("videoCount").textContent = `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`;
  grid.replaceChildren();

  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.style.gridColumn = "1 / -1";
    const h3 = document.createElement("h3");
    h3.textContent = "No library sessions yet";
    const p = document.createElement("p");
    p.textContent = "Add your guided workout videos in Setup to preview and start them here.";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "primary-button";
    btn.textContent = "Open Setup";
    btn.addEventListener("click", () => navigate("setup"));
    empty.append(h3, p, btn);
    grid.appendChild(empty);
    return;
  }

  sessions.forEach((session, index) => {
    const card = document.createElement("article");
    card.className = "video-card";

    const thumbBtn = document.createElement("button");
    thumbBtn.type = "button";
    thumbBtn.className = "video-thumb video-thumb-btn";
    thumbBtn.setAttribute("aria-label", `Preview ${session.title}`);
    const thumbSrc = getEffectiveThumbnail(session);
    if (thumbSrc && isSafeThumbnailUrl(thumbSrc)) {
      const image = document.createElement("img");
      image.src = thumbSrc;
      image.alt = `${session.title} video thumbnail`;
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => {
        image.remove();
        thumbBtn.classList.add("thumbnail-fallback");
        const fallback = document.createElement("span");
        fallback.className = "thumbnail-fallback-label";
        fallback.textContent = "Video preview unavailable";
        thumbBtn.prepend(fallback);
      }, { once: true });
      thumbBtn.appendChild(image);
    } else {
      thumbBtn.classList.add("thumbnail-fallback");
      const fallback = document.createElement("span");
      fallback.className = "thumbnail-fallback-label";
      fallback.textContent = "Video link";
      thumbBtn.appendChild(fallback);
    }

    const play = document.createElement("span");
    play.className = "play-overlay";
    play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 10 6-10 6V6Z"/></svg>';
    const number = document.createElement("span");
    number.className = "video-number";
    number.textContent = `SESSION ${String(index + 1).padStart(2, "0")}`;
    thumbBtn.append(number, play);
    thumbBtn.addEventListener("click", () => openVideoPreview(session.videoUrl, session.title));

    const content = document.createElement("div");
    content.className = "video-content";
    const title = document.createElement("h3");
    title.textContent = session.title;
    const description = document.createElement("p");
    description.textContent = session.description || (session.provider === "youtube" ? "Guided YouTube workout session." : "Guided workout session.");

    const actions = document.createElement("div");
    actions.className = "video-card-actions";
    const watch = document.createElement("button");
    watch.type = "button";
    watch.className = "video-watch";
    watch.innerHTML = 'Watch <span aria-hidden="true">↗</span>';
    watch.addEventListener("click", () => openVideoPreview(session.videoUrl, session.title));

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "primary-button video-start-btn";
    startBtn.textContent = "Start workout";
    startBtn.addEventListener("click", () => startLibraryWorkout(session.id));

    actions.append(watch, startBtn);
    content.append(title, description, actions);
    card.append(thumbBtn, content);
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

function rebuildCustomSelectOptions(select) {
  if (!select) return;
  const wrapper = select.closest(".select-control");
  const menu = wrapper?.querySelector(".select-menu");
  if (!wrapper || !menu) return;
  menu.replaceChildren();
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
  syncCustomSelect(select);
}

function syncCustomSelect(select) {
  if (!select) return;
  const wrapper = select.closest(".select-control");
  if (!wrapper) return;
  const trigger = wrapper.querySelector(".select-trigger");
  const selectedOption = [...select.options].find(option => option.value === select.value);
  if (trigger) {
    const label = trigger.querySelector(".select-trigger-label");
    if (label) label.textContent = selectedOption?.textContent || select.options[0]?.textContent || "";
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

/* ---- Two-Mode Workout Tracker (Library Mode & Custom Mode) ---- */
function syncTrackerModeLock() {
  const editId = document.getElementById("editId")?.value.trim() || "";
  const existingSession = editId ? fitnessService.getSession(editId) : null;
  const lockedType = existingSession
    ? (existingSession.workoutType === "library" ? "library" : "custom")
    : "";
  const libTab = document.getElementById("modeLibraryTab");
  const customTab = document.getElementById("modeCustomTab");
  const lockMsg = "Workout type cannot be changed while editing an existing record.";
  if (libTab) {
    const lockLib = Boolean(lockedType && lockedType !== "library");
    libTab.disabled = lockLib;
    libTab.setAttribute("aria-disabled", String(lockLib));
    libTab.title = lockLib ? lockMsg : "";
  }
  if (customTab) {
    const lockCustom = Boolean(lockedType && lockedType !== "custom");
    customTab.disabled = lockCustom;
    customTab.setAttribute("aria-disabled", String(lockCustom));
    customTab.title = lockCustom ? lockMsg : "";
  }
}

function setTrackerMode(mode) {
  const nextMode = mode === "custom" ? "custom" : "library";
  const editId = document.getElementById("editId")?.value.trim() || "";
  const existingSession = editId ? fitnessService.getSession(editId) : null;
  if (existingSession) {
    const existingType = existingSession.workoutType === "library" ? "library" : "custom";
    if (nextMode !== existingType) {
      syncTrackerModeLock();
      showToast("Workout type cannot be changed while editing an existing workout.", "error");
      return false;
    }
  }
  trackerMode = nextMode;
  trackerVideoPlaying = false;
  const modeInput = document.getElementById("trackerMode");
  if (modeInput) modeInput.value = trackerMode;

  const libTab = document.getElementById("modeLibraryTab");
  const customTab = document.getElementById("modeCustomTab");
  if (libTab) {
    libTab.classList.toggle("active", trackerMode === "library");
    libTab.setAttribute("aria-selected", String(trackerMode === "library"));
  }
  if (customTab) {
    customTab.classList.toggle("active", trackerMode === "custom");
    customTab.setAttribute("aria-selected", String(trackerMode === "custom"));
  }
  syncTrackerModeLock();

  const libFields = document.getElementById("libraryModeFields");
  const customFields = document.getElementById("customModeFields");
  const customExSection = document.getElementById("customExerciseSection");
  const nameInput = document.getElementById("workoutName");

  if (libFields) libFields.hidden = trackerMode !== "library";
  if (customFields) customFields.hidden = trackerMode !== "custom";
  if (customExSection) customExSection.hidden = trackerMode !== "custom";

  // Toggle HTML required flags so native browser validation never blocks Library mode!
  if (nameInput) nameInput.required = trackerMode === "custom";
  document.querySelectorAll("#exerciseRows input").forEach(input => {
    input.required = trackerMode === "custom";
  });

  if (trackerMode === "library") {
    populateLibrarySessionSelect(document.getElementById("librarySessionSelect")?.value || "");
    renderTrackerLibraryPreview();
  } else {
    const legacyLinkRow = document.getElementById("legacyPlanLinkRow");
    if (legacyLinkRow) legacyLinkRow.hidden = !(data.sessions.some(s => s.videoId) || data.completed.length > 0 || document.getElementById("workoutVideo")?.value);
    if (!document.querySelectorAll("#exerciseRows .exercise-row").length) addExerciseRow();
  }
  return true;
}

function populateLibrarySessionSelect(selectedId = "", options = {}) {
  const select = document.getElementById("librarySessionSelect");
  if (!select) return;
  const currentVal = selectedId || select.value;
  const sessions = fitnessService.getLibrarySessions();
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = sessions.length ? "Select a Workout Library session" : "No sessions in Library — add one in Setup";
  select.appendChild(placeholder);
  sessions.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.title;
    select.appendChild(opt);
  });
  if (currentVal && !sessions.some(s => s.id === currentVal) && options.preserveMissing) {
    const missingOpt = document.createElement("option");
    missingOpt.value = currentVal;
    missingOpt.textContent = options.missingLabel
      ? `${options.missingLabel} — Deleted session (preserved)`
      : "Deleted session (preserved)";
    missingOpt.dataset.deleted = "true";
    select.appendChild(missingOpt);
    select.value = currentVal;
  } else if (currentVal && sessions.some(s => s.id === currentVal)) {
    select.value = currentVal;
  } else if (!currentVal && sessions.length === 1) {
    select.value = sessions[0].id;
  }
  rebuildCustomSelectOptions(select);
}

function renderTrackerLibraryPreview() {
  const preview = document.getElementById("trackerLibraryPreview");
  const select = document.getElementById("librarySessionSelect");
  if (!preview || !select) return;
  const session = getLibrarySessionById(select.value);
  const selectedOpt = select.options[select.selectedIndex];
  const isDeletedPreserved = Boolean(!session && select.value && selectedOpt?.dataset?.deleted === "true");
  if (!session && !isDeletedPreserved) {
    preview.hidden = true;
    trackerVideoPlaying = false;
    document.getElementById("trackerPreviewMedia").replaceChildren();
    return;
  }

  preview.hidden = false;
  const media = document.getElementById("trackerPreviewMedia");
  media.replaceChildren();
  const playBtn = document.getElementById("trackerPlayVideoBtn");
  const extLink = document.getElementById("trackerOpenExternalLink");

  if (isDeletedPreserved) {
    media.classList.remove("is-playing");
    media.appendChild(createSafeThumbElement("", "Deleted session", "tracker-preview-thumb"));
    extLink.hidden = true;
    playBtn.hidden = true;
    document.getElementById("trackerPreviewProvider").textContent = "Archived";
    document.getElementById("trackerPreviewTitle").textContent = selectedOpt.textContent;
    document.getElementById("trackerPreviewDesc").textContent = "This Workout Library session was deleted. Your historical workout record is preserved safely.";
    return;
  }

  const info = parseVideoInfo(session.videoUrl);
  extLink.href = isSafeHttpUrl(session.videoUrl) ? session.videoUrl : "#";
  extLink.hidden = !isSafeHttpUrl(session.videoUrl);

  if (trackerVideoPlaying && info.embedUrl) {
    media.classList.add("is-playing");
    const iframe = document.createElement("iframe");
    iframe.src = info.embedUrl;
    iframe.title = session.title;
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    media.appendChild(iframe);
    playBtn.textContent = "Stop video";
    playBtn.hidden = false;
  } else {
    media.classList.remove("is-playing");
    const thumb = getEffectiveThumbnail(session);
    media.appendChild(createSafeThumbElement(thumb, `${session.title} thumbnail`, "tracker-preview-thumb", { lazy: false }));
    playBtn.textContent = info.embedUrl ? "Play video" : "Open video";
    playBtn.hidden = false;
  }

  document.getElementById("trackerPreviewProvider").textContent = session.provider === "youtube" ? "YouTube" : session.provider === "vimeo" ? "Vimeo" : "Video link";
  document.getElementById("trackerPreviewTitle").textContent = session.title;
  document.getElementById("trackerPreviewDesc").textContent = session.description || "Follow along with this guided session — no exercise logging required.";
}

function showScheduledLinkBanner(item) {
  const banner = document.getElementById("scheduledLinkBanner");
  const text = document.getElementById("scheduledLinkText");
  const hiddenInput = document.getElementById("linkedPlannedWorkoutId");
  if (!banner || !text || !hiddenInput) return;
  if (!item) {
    banner.hidden = true;
    hiddenInput.value = "";
    activeScheduledSnapshot = null;
    return;
  }
  banner.hidden = false;
  hiddenInput.value = item.id;
  activeScheduledSnapshot = { ...item };
  const scheduledDate = item.originalDate || item.date;
  const completedDate = item.completedDate || "";
  const label = getScheduledDisplayName(item);
  if (completedDate && scheduledDate && completedDate !== scheduledDate) {
    text.textContent = `Linked to scheduled workout: ${label} · Scheduled ${formatDate(scheduledDate)} · Completed ${formatDate(completedDate)}`;
  } else if (item.originalDate && item.currentScheduledDate && item.originalDate !== item.currentScheduledDate) {
    text.textContent = `Completing scheduled workout: ${label} · Originally ${formatDate(item.originalDate)} · Moved to ${formatDate(item.currentScheduledDate)}`;
  } else {
    text.textContent = `Completing scheduled workout: ${label} (${formatDate(scheduledDate)})`;
  }
}

async function startLibraryWorkout(librarySessionId) {
  const session = getLibrarySessionById(librarySessionId);
  if (!session) return;
  if (formDirty) {
    const ok = await confirmAction({
      title: "Discard unsaved changes?",
      message: "Discard your current unsaved changes and start this session?",
      confirmLabel: "Discard & start",
      danger: true
    });
    if (!ok) return;
  }
  resetForm(true);
  setTrackerMode("library");
  populateLibrarySessionSelect(session.id);
  document.getElementById("librarySessionSelect").value = session.id;
  renderTrackerLibraryPreview();
  navigate("tracker", { force: true });
}

async function startScheduledWorkout(planType, item) {
  if (!item) return;
  if (formDirty) {
    const ok = await confirmAction({
      title: "Discard unsaved changes?",
      message: "Discard your current unsaved changes and start this scheduled workout?",
      confirmLabel: "Discard & start",
      danger: true
    });
    if (!ok) return;
  }
  resetForm(true);
  const mode = item.workoutType === "library" ? "library" : "custom";
  setTrackerMode(mode);
  showScheduledLinkBanner({ ...item, planType });

  const dateInput = document.getElementById("workoutDate");
  const today = todayISO();
  dateInput.max = today;
  dateInput.value = item.date <= today ? item.date : today;

  if (mode === "library") {
    populateLibrarySessionSelect(item.librarySessionId || "");
    document.getElementById("librarySessionSelect").value = item.librarySessionId || "";
    renderTrackerLibraryPreview();
  } else {
    document.getElementById("workoutName").value = item.name || "";
    document.getElementById("exerciseRows").replaceChildren();
    if (Array.isArray(item.exercises) && item.exercises.length) {
      item.exercises.forEach(ex => addExerciseRow(ex.name, ex.sets, ex.reps));
    } else {
      addExerciseRow();
    }
  }
  formDirty = false;
  navigate("tracker", { force: true });
}

function bindTrackerModeEvents() {
  document.getElementById("modeLibraryTab")?.addEventListener("click", () => {
    if (setTrackerMode("library") && trackerMode !== "custom") formDirty = true;
  });
  document.getElementById("modeCustomTab")?.addEventListener("click", () => {
    if (setTrackerMode("custom") && trackerMode !== "library") formDirty = true;
  });
  document.getElementById("librarySessionSelect")?.addEventListener("change", () => {
    trackerVideoPlaying = false;
    renderTrackerLibraryPreview();
  });
  document.getElementById("trackerPlayVideoBtn")?.addEventListener("click", () => {
    const session = getLibrarySessionById(document.getElementById("librarySessionSelect").value);
    if (!session) return;
    const info = parseVideoInfo(session.videoUrl);
    if (info.embedUrl) {
      trackerVideoPlaying = !trackerVideoPlaying;
      renderTrackerLibraryPreview();
    } else {
      openVideoPreview(session.videoUrl, session.title);
    }
  });
  document.getElementById("detachScheduleBtn")?.addEventListener("click", () => {
    showScheduledLinkBanner(null);
    showToast("Detached from scheduled workout. Will save as unscheduled.");
  });
  document.getElementById("useTimerDurationBtn")?.addEventListener("click", () => {
    if (sessionTimerSeconds <= 0) {
      showToast("Start the live session timer first to pull duration.", "error");
      return;
    }
    const mins = Math.max(1, Math.round(sessionTimerSeconds / 60));
    document.getElementById("workoutDuration").value = String(mins);
    formDirty = true;
    showToast(`Filled ${mins} min from session timer`);
  });
}

function resetForm(force = false) {
  if (formDirty && !force) return false;
  document.getElementById("workoutForm").reset();
  document.getElementById("editId").value = "";
  selectedVideoName = "";
  trackerVideoPlaying = false;
  showScheduledLinkBanner(null);
  document.getElementById("planWeek").value = String(selectedWeek);
  updatePlanLinkFields();
  syncCustomSelects();
  const date = document.getElementById("workoutDate");
  date.value = todayISO();
  date.max = todayISO();
  document.getElementById("workoutDuration").value = "";
  document.getElementById("exerciseRows").replaceChildren();
  addExerciseRow();
  populateLibrarySessionSelect("");
  setTrackerMode(fitnessService.getLibrarySessions().length ? "library" : "custom");
  document.getElementById("saveWorkout").textContent = "Save workout";
  document.getElementById("cancelEdit").hidden = true;
  document.getElementById("formHeading").textContent = "Log a workout";
  formDirty = false;
  return true;
}

document.getElementById("cancelEdit").addEventListener("click", async () => {
  if (formDirty) {
    const ok = await confirmAction({
      title: "Discard unsaved changes?",
      message: "Discard your unsaved workout changes?",
      confirmLabel: "Discard",
      danger: true
    });
    if (!ok) return;
  }
  resetForm(true);
  showToast("Editing canceled");
});

document.getElementById("workoutForm").addEventListener("input", event => {
  if (event.target.id !== "editId") formDirty = true;
});
document.getElementById("workoutForm").addEventListener("change", event => {
  if (event.target.id !== "editId") formDirty = true;
});

document.getElementById("workoutForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (isSavingWorkout) return;
  if (hydrationState !== "ready") {
    showToast("Data is still loading or unavailable. Saving is blocked to protect your history.", "error");
    return;
  }

  const mode = trackerMode === "library" ? "library" : "custom";
  const date = document.getElementById("workoutDate").value;
  const editId = document.getElementById("editId").value;
  const existingSession = editId ? fitnessService.getSession(editId) : null;
  if (existingSession) {
    const existingType = existingSession.workoutType === "library" ? "library" : "custom";
    if (mode !== existingType) {
      setTrackerMode(existingType);
      showToast("Workout type cannot be changed while editing an existing workout.", "error");
      return;
    }
  }
  const plannedWorkoutId = document.getElementById("linkedPlannedWorkoutId").value.trim() || null;
  const durationRaw = document.getElementById("workoutDuration").value.trim();
  const durationMin = durationRaw === "" ? null : Number(durationRaw);
  const notes = document.getElementById("workoutNotes").value.trim();

  const dateInput = document.getElementById("workoutDate");
  const keepingOriginalFutureDate = Boolean(existingSession && existingSession.date === date);
  if (!date || !isValidISODate(date) || (!keepingOriginalFutureDate && date > todayISO())) {
    dateInput.focus();
    showToast("Choose a valid date that is not in the future.", "error");
    return;
  }
  if (durationMin !== null && (!Number.isFinite(durationMin) || durationMin < 0 || durationMin > 1440)) {
    document.getElementById("workoutDuration").focus();
    showToast("Enter a duration between 0 and 1440 minutes.", "error");
    return;
  }
  const durationSeconds = durationMin !== null && durationMin > 0 ? Math.round(durationMin * 60) : null;

  let session;
  let videoId = "";
  let planCycle = null;
  let planWeek = null;

  if (mode === "library") {
    const librarySessionId = document.getElementById("librarySessionSelect").value.trim()
      || (existingSession?.workoutType === "library" ? existingSession.librarySessionId : "");
    const libSession = getLibrarySessionById(librarySessionId);
    const keepingDeletedLibrarySession = Boolean(existingSession && existingSession.workoutType === "library" && existingSession.librarySessionId === librarySessionId);
    if (!librarySessionId || (!libSession && !keepingDeletedLibrarySession)) {
      document.getElementById("librarySessionSelect").focus();
      showToast("Select a Workout Library session.", "error");
      return;
    }
    const name = existingSession?.workoutType === "library" && !libSession
      ? existingSession.name
      : libSession.title;
    session = {
      id: editId || generateId("session"),
      workoutType: "library",
      name,
      date,
      exercises: [],
      notes,
      durationSeconds,
      librarySessionId,
      plannedWorkoutId,
      videoId: "",
      planCycle: null,
      planWeek: null
    };
  } else {
    const nameInput = document.getElementById("workoutName");
    const name = nameInput.value.trim();
    videoId = document.getElementById("workoutVideo").value;
    planCycle = videoId ? Number(document.getElementById("planCycle").value) : null;
    planWeek = videoId ? Number(document.getElementById("planWeek").value) : null;
    const rows = [...document.querySelectorAll("#exerciseRows .exercise-row")];
    const exercises = rows.map(row => {
      const inputs = row.querySelectorAll("input");
      return { name: inputs[0].value.trim(), sets: inputs[1].value, reps: inputs[2].value.trim() };
    });

    if (!name || name.length > 100) {
      nameInput.focus();
      showToast("Enter a workout name up to 100 characters.", "error");
      return;
    }
    if (videoId && (!videos.some(video => video.id === videoId) || !Number.isSafeInteger(planCycle) || planCycle < 1 || !Number.isInteger(planWeek) || planWeek < 1 || planWeek > PLAN_WEEKS)) {
      document.getElementById("planWeek").focus();
      showToast("Choose a valid cycle and plan week for this workout video.", "error");
      return;
    }
    if (!exercises.length || exercises.some(exercise => !validExerciseItem(exercise))) {
      const firstInvalid = rows.find(row => {
        const fields = row.querySelectorAll("input");
        return !validExerciseItem({ name: fields[0].value.trim(), sets: fields[1].value, reps: fields[2].value.trim() });
      });
      firstInvalid?.querySelector("input")?.focus();
      showToast("Complete each exercise name, sets (1–100), and reps.", "error");
      return;
    }
    session = {
      id: editId || generateId("session"),
      workoutType: "custom",
      name,
      date,
      exercises,
      notes,
      durationSeconds,
      librarySessionId: null,
      plannedWorkoutId,
      videoId,
      planCycle,
      planWeek
    };
  }

  const saveButton = document.getElementById("saveWorkout");
  const cancelButton = document.getElementById("cancelEdit");
  const originalLabel = saveButton.textContent;
  isSavingWorkout = true;
  saveButton.disabled = true;
  saveButton.setAttribute("aria-busy", "true");
  saveButton.textContent = editId ? "Updating…" : "Saving…";
  if (cancelButton) cancelButton.disabled = true;

  let saved = false;
  try {
    const previousPosition = getCurrentCycleState();
    const linkSnapshot = activeScheduledSnapshot ? { ...activeScheduledSnapshot } : null;
    saved = await (editId
      ? fitnessService.updateSession(session, linkSnapshot)
      : fitnessService.createSession(session, linkSnapshot));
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
  } catch (error) {
    console.error("Unexpected error while saving workout:", error);
    showToast("Could not save workout. Your entries are still on screen.", "error");
  } finally {
    isSavingWorkout = false;
    saveButton.disabled = false;
    saveButton.removeAttribute("aria-busy");
    if (!saved) {
      saveButton.textContent = originalLabel;
    }
    if (cancelButton) cancelButton.disabled = false;
  }
});

async function editSession(id) {
  const session = fitnessService.getSession(id);
  if (!session) return;
  if (formDirty) {
    const ok = await confirmAction({
      title: "Discard unsaved changes?",
      message: "Discard your current unsaved changes and edit this workout?",
      confirmLabel: "Discard & edit",
      danger: true
    });
    if (!ok) return;
  }
  resetForm(true);
  navigate("tracker", { force: true });
  document.getElementById("editId").value = session.id;
  const dateInput = document.getElementById("workoutDate");
  dateInput.max = session.date > todayISO() ? "" : todayISO();
  dateInput.value = session.date;
  document.getElementById("workoutDuration").value = session.durationSeconds ? String(Math.round(session.durationSeconds / 60)) : "";
  document.getElementById("workoutNotes").value = session.notes || "";

  if (session.plannedWorkoutId) {
    const linkedCustom = data.customPlan?.entries?.find(e => e.id === session.plannedWorkoutId) || null;
    const linkedOcc = (data.scheduledOccurrences || []).find(o => o.id === session.plannedWorkoutId) || null;
    const linked = linkedCustom || linkedOcc;
    const origDateMatch = !linked && typeof session.plannedWorkoutId === "string"
      ? session.plannedWorkoutId.match(/(\d{4}-\d{2}-\d{2})$/)
      : null;
    const scheduledDate = linked?.originalDate || linked?.date || (origDateMatch && isValidISODate(origDateMatch[1]) ? origDateMatch[1] : session.date);
    showScheduledLinkBanner({
      id: session.plannedWorkoutId,
      name: linked?.name || session.name,
      workoutType: session.workoutType,
      librarySessionId: session.librarySessionId,
      date: linked?.date || scheduledDate,
      originalDate: scheduledDate,
      currentScheduledDate: linked?.date || scheduledDate,
      completedDate: session.date
    });
  }

  if (session.workoutType === "library") {
    setTrackerMode("library");
    populateLibrarySessionSelect(session.librarySessionId || "", {
      preserveMissing: true,
      missingLabel: session.name
    });
    document.getElementById("librarySessionSelect").value = session.librarySessionId || "";
    syncCustomSelect(document.getElementById("librarySessionSelect"));
    renderTrackerLibraryPreview();
  } else {
    setTrackerMode("custom");
    document.getElementById("workoutName").value = session.name;
    document.getElementById("workoutVideo").value = session.videoId || "";
    document.getElementById("planCycle").value = String(session.planCycle || "");
    document.getElementById("planWeek").value = String(session.planWeek || 1);
    if (session.planWeek) selectedWeek = session.planWeek;
    selectedVideoName = videos.find(video => video.id === session.videoId)?.title || "";
    updatePlanLinkFields();
    syncCustomSelects();
    document.getElementById("exerciseRows").replaceChildren();
    (session.exercises || []).forEach(exercise => addExerciseRow(exercise.name, exercise.sets, exercise.reps));
    if (!session.exercises?.length) addExerciseRow();
  }

  document.getElementById("saveWorkout").textContent = "Update workout";
  document.getElementById("cancelEdit").hidden = false;
  document.getElementById("formHeading").textContent = "Edit workout";
  formDirty = false;
}

async function deleteSession(id) {
  const session = fitnessService.getSession(id);
  if (!session) return;
  const ok = await confirmAction({
    title: "Delete workout?",
    message: `Delete “${session.name}” from your workout history? Linked plan schedules and Progress calendar stats will update automatically.`,
    confirmLabel: "Delete workout",
    danger: true
  });
  if (!ok) return;
  if (await fitnessService.deleteSession(id) && document.getElementById("editId").value === id) resetForm(true);
}

let historySearchQuery = "";
let historyFilterMode = "all";

function csvCell(value) {
  let str = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return `"${str.replace(/"/g, '""')}"`;
}

function exportHistoryCsv() {
  const sessions = sortNewestFirst(fitnessService.getSessions());
  if (!sessions.length) {
    showToast("No workouts recorded to export yet.", "error");
    return;
  }
  const rows = [
    ["Date", "Mode", "Workout", "Duration (min)", "Exercises", "Notes"].map(csvCell).join(",")
  ];
  sessions.forEach(session => {
    const mode = session.workoutType === "library" ? "Library" : "Custom";
    const mins = session.durationSeconds ? Math.round(session.durationSeconds / 60) : "";
    const exercises = session.workoutType === "library"
      ? ""
      : (session.exercises || []).map(e => `${e.name} (${e.sets}x${e.reps})`).join("; ");
    rows.push([session.date, mode, session.name, mins, exercises, session.notes || ""].map(csvCell).join(","));
  });
  try {
    const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `form-history-${todayISO()}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"} to CSV`);
  } catch (error) {
    console.warn("CSV export failed.", error);
    showToast("Unable to export history CSV.", "error");
  }
}

async function repeatSession(id) {
  const session = fitnessService.getSession(id);
  if (!session) return;
  if (formDirty) {
    const ok = await confirmAction({
      title: "Discard unsaved changes?",
      message: "Discard your current unsaved changes and start a repeat of this workout?",
      confirmLabel: "Discard & repeat",
      danger: true
    });
    if (!ok) return;
  }
  resetForm(true);
  navigate("tracker", { force: true });
  document.getElementById("editId").value = "";
  const dateInput = document.getElementById("workoutDate");
  dateInput.max = todayISO();
  dateInput.value = todayISO();
  document.getElementById("workoutDuration").value = session.durationSeconds ? String(Math.round(session.durationSeconds / 60)) : "";
  document.getElementById("workoutNotes").value = session.notes || "";

  if (session.workoutType === "library") {
    setTrackerMode("library");
    const libRef = getLibrarySessionById(session.librarySessionId);
    populateLibrarySessionSelect(libRef ? libRef.id : "");
    if (libRef) {
      document.getElementById("librarySessionSelect").value = libRef.id;
      syncCustomSelect(document.getElementById("librarySessionSelect"));
      renderTrackerLibraryPreview();
    }
  } else {
    setTrackerMode("custom");
    document.getElementById("workoutName").value = session.name;
    document.getElementById("exerciseRows").replaceChildren();
    (session.exercises || []).forEach(exercise => addExerciseRow(exercise.name, exercise.sets, exercise.reps));
    if (!session.exercises?.length) addExerciseRow();
  }
  formDirty = true;
  document.getElementById("formHeading").textContent = "Repeat workout";
  document.getElementById("saveWorkout").textContent = "Complete workout";
  document.getElementById("cancelEdit").hidden = false;
  showToast(`Loaded "${session.name}" as a new session`);
}

function renderHistory() {
  const list = document.getElementById("historyList");
  const allSessions = sortNewestFirst(fitnessService.getSessions());
  const q = historySearchQuery.trim().toLowerCase();
  const toolbar = document.getElementById("historyToolbar");
  const csvBtn = document.getElementById("exportHistoryCsvBtn");
  if (toolbar) toolbar.hidden = !allSessions.length;
  if (csvBtn) csvBtn.disabled = !allSessions.length;

  const sessions = allSessions.filter(session => {
    if (historyFilterMode === "library" && session.workoutType !== "library") return false;
    if (historyFilterMode === "custom" && session.workoutType === "library") return false;
    if (!q) return true;
    const exerciseText = (session.exercises || []).map(e => e.name).join(" ").toLowerCase();
    return (
      String(session.name || "").toLowerCase().includes(q) ||
      String(session.notes || "").toLowerCase().includes(q) ||
      String(session.date || "").toLowerCase().includes(q) ||
      exerciseText.includes(q)
    );
  });

  const countEl = document.getElementById("historyCount");
  if (countEl) {
    if (allSessions.length && (q || historyFilterMode !== "all")) {
      countEl.textContent = `${sessions.length} of ${allSessions.length} ${allSessions.length === 1 ? "session" : "sessions"}`;
    } else {
      countEl.textContent = `${allSessions.length} ${allSessions.length === 1 ? "session" : "sessions"}`;
    }
  }
  list.replaceChildren();
  if (!allSessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = '<span class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 8v8M3.5 10v4M17.5 8v8M20.5 10v4M6.5 12h11"/></svg></span><h3>No workouts recorded yet</h3><p>Your saved sessions will show up here, newest first.</p><button class="primary-button" type="button" data-navigate="tracker"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Log your first workout</button>';
    empty.querySelector("[data-navigate]").addEventListener("click", () => navigate("tracker"));
    list.appendChild(empty);
    return;
  }
  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "secondary-button";
    clearBtn.textContent = "Clear filters";
    clearBtn.addEventListener("click", () => {
      historySearchQuery = "";
      historyFilterMode = "all";
      const input = document.getElementById("historySearchInput");
      if (input) input.value = "";
      document.querySelectorAll("[data-history-filter]").forEach(btn => {
        const active = btn.dataset.historyFilter === "all";
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
      });
      renderHistory();
    });
    empty.innerHTML = '<h3>No matching workouts</h3><p>Try a different search term or switch the filter back to All.</p>';
    empty.appendChild(clearBtn);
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
    const titleLine = document.createElement("div");
    titleLine.className = "history-title-line";
    const title = document.createElement("h3");
    title.textContent = session.name;
    titleLine.append(title, buildTypeBadge(session.workoutType));
    const meta = document.createElement("p");
    const metaParts = [formatDate(session.date, { weekday: "short" })];
    if (session.workoutType === "library") {
      metaParts.push("Guided video session");
    } else {
      const count = session.exercises.length;
      metaParts.push(`${count} ${count === 1 ? "exercise" : "exercises"}`);
    }
    if (session.durationSeconds) metaParts.push(formatDuration(session.durationSeconds));
    const linkedVideo = session.videoId ? videos.find(video => video.id === session.videoId) : null;
    if (linkedVideo && session.planWeek) {
      const dayIndex = videos.indexOf(linkedVideo);
      metaParts.push(`Cycle ${session.planCycle || 1} · Week ${session.planWeek} · ${days[dayIndex].name}`);
    }
    if (session.plannedWorkoutId) metaParts.push("From plan");
    meta.textContent = metaParts.join(" · ");
    details.append(titleLine, meta);

    const exerciseLine = document.createElement("p");
    exerciseLine.className = "history-exercises";
    if (session.workoutType === "library") {
      const libRef = getLibrarySessionById(session.librarySessionId);
      exerciseLine.textContent = session.notes || (libRef ? libRef.description || "Library workout completed." : "Original library session removed — history preserved.");
    } else {
      exerciseLine.textContent = session.exercises.map(exercise => `${exercise.name} (${exercise.sets}×${exercise.reps})`).join(" · ");
    }

    const actions = document.createElement("div");
    actions.className = "history-actions";
    if (session.workoutType === "library") {
      const libRef = getLibrarySessionById(session.librarySessionId);
      if (libRef) {
        const watchBtn = document.createElement("button");
        watchBtn.type = "button";
        watchBtn.className = "row-action";
        watchBtn.textContent = "Video";
        watchBtn.addEventListener("click", () => openVideoPreview(libRef.videoUrl, libRef.title));
        actions.appendChild(watchBtn);
      }
    }
    const repeat = document.createElement("button");
    repeat.type = "button";
    repeat.className = "row-action";
    repeat.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg><span>Repeat</span>';
    repeat.setAttribute("aria-label", `Repeat ${session.name}`);
    repeat.addEventListener("click", () => repeatSession(session.id));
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
    actions.append(repeat, edit, remove);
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
    if (session.workoutType === "library") {
      meta.textContent = `${formatDate(session.date)} · Library${session.durationSeconds ? ` · ${formatDuration(session.durationSeconds)}` : ""}`;
    } else {
      meta.textContent = `${formatDate(session.date)} · ${session.exercises.length} ${session.exercises.length === 1 ? "exercise" : "exercises"}`;
    }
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
  const today = todayISO();

  document.getElementById("totalWorkouts").textContent = String(sessions.length);
  document.getElementById("weekWorkouts").textContent = String(getSessionsThisWeek());

  const daysCaption = document.getElementById("completedDaysCaption");
  const cadenceCaption = document.getElementById("planCadenceCaption");
  const heroCreateBtn = document.getElementById("heroCreatePlanBtn");
  const heroScheduleBtn = document.getElementById("heroViewScheduleBtn");
  if (heroCreateBtn) heroCreateBtn.hidden = Boolean(data.activePlan);
  if (heroScheduleBtn) {
    if (data.activePlan) {
      heroScheduleBtn.hidden = false;
      heroScheduleBtn.innerHTML = 'View schedule <span aria-hidden="true">↗</span>';
    } else {
      const hasSaved = Boolean(data.weeklyPlan || data.customPlan);
      heroScheduleBtn.hidden = !hasSaved;
      heroScheduleBtn.innerHTML = 'View saved plans <span aria-hidden="true">↗</span>';
    }
  }
  if (data.activePlan) {
    const ov = getPlanOverviewMetrics();
    const weekDenom = ov.weekItems.length;
    const percent = weekDenom ? Math.round((ov.weekCompleted / weekDenom) * 100) : 0;
    document.getElementById("completedDays").innerHTML = `${ov.weekCompleted}<span class="stat-suffix">/ ${weekDenom}</span>`;
    if (daysCaption) {
      daysCaption.textContent = weekDenom
        ? `${data.activePlan.type === "weekly" ? "Weekly routine" : "Custom plan"} · this week`
        : "No workouts scheduled this week";
    }
    document.getElementById("planPercent").textContent = `${percent}%`;
    document.getElementById("planCount").textContent = weekDenom
      ? `${ov.weekCompleted} of ${weekDenom} scheduled this week`
      : "No scheduled workouts this week";
    document.getElementById("dashboardCycleStatus").textContent = `${data.activePlan.type === "weekly" ? "Weekly Plan" : "Custom Plan"} · ${data.activePlan.name}`;
    if (cadenceCaption) {
      if (data.activePlan.type === "weekly" && data.weeklyPlan) {
        let trainingDays = 0;
        let restDays = 0;
        for (let wd = 1; wd <= 7; wd += 1) {
          const day = data.weeklyPlan.days[String(wd)];
          if (day?.isRest) restDays += 1;
          else if (day?.items?.length) trainingDays += 1;
        }
        if (trainingDays || restDays) {
          cadenceCaption.textContent = `${trainingDays} training ${trainingDays === 1 ? "day" : "days"} · ${restDays} rest ${restDays === 1 ? "day" : "days"} each week`;
        } else {
          cadenceCaption.textContent = "Sunday–Saturday routine · no workouts yet";
        }
      } else if (data.activePlan.type === "custom" && data.customPlan) {
        const entryCount = (data.customPlan.entries || []).length;
        cadenceCaption.textContent = entryCount
          ? `${entryCount} dated ${entryCount === 1 ? "workout" : "workouts"} scheduled`
          : "No dated workouts scheduled yet";
      }
    }
    document.getElementById("planBar").style.width = `${percent}%`;
    document.getElementById("planRing").style.setProperty("--progress", `${percent * 3.6}deg`);
    document.getElementById("planRing").setAttribute("aria-label", `${percent} percent of this week's plan complete`);

    const isRestToday = data.activePlan.type === "weekly" && data.weeklyPlan?.days[String(getISOWeekday(today))]?.isRest && !ov.todayItems.length;
    if (ov.todayItems.length) {
      const next = ov.todayItems.find(it => getEffectiveItemStatus(it) !== "completed") || ov.todayItems[0];
      document.getElementById("todayTag").textContent = `${ov.todayCompleted}/${ov.todayItems.length} TODAY`;
      document.getElementById("todayTitle").textContent = getScheduledDisplayName(next);
      document.getElementById("todayDescription").textContent = ov.todayCompleted === ov.todayItems.length
        ? "All scheduled workouts completed for today."
        : `${next.workoutType === "library" ? "Library workout" : "Custom workout"} scheduled today.`;
      document.getElementById("welcomeSubtitle").textContent = "Stay consistent with today's plan.";
    } else if (isRestToday) {
      document.getElementById("todayTag").textContent = "REST DAY";
      document.getElementById("todayTitle").textContent = "Recovery & Rest";
      document.getElementById("todayDescription").textContent = "Your weekly plan marks today as a rest day.";
      document.getElementById("welcomeSubtitle").textContent = "Take a moment to recover.";
    } else {
      document.getElementById("todayTag").textContent = "OPEN DAY";
      document.getElementById("todayTitle").textContent = ov.nextUpcoming ? `Next: ${getScheduledDisplayName(ov.nextUpcoming)}` : "No workout scheduled";
      document.getElementById("todayDescription").textContent = ov.nextUpcoming
        ? `Upcoming on ${formatDate(ov.nextUpcoming.date, { weekday: "short", month: "short" })}. Log an extra session anytime.`
        : "Log a Library or Custom workout whenever you're ready.";
      document.getElementById("welcomeSubtitle").textContent = "A little progress each day adds up.";
    }
  } else {
    const hasSavedPlans = Boolean(data.weeklyPlan || data.customPlan);
    const hasLegacyHistory = data.completed.length > 0 || sessions.some(s => Boolean(s.videoId));
    const percent = Math.round(completed / PLAN_DAYS * 100);
    document.getElementById("completedDays").innerHTML = `${completed}<span class="stat-suffix">/ 30</span>`;
    if (daysCaption) daysCaption.textContent = hasLegacyHistory ? "Legacy cycle days completed" : "Set up a routine to track";
    document.getElementById("planPercent").textContent = `${percent}%`;
    document.getElementById("planCount").textContent = hasLegacyHistory
      ? `${completed} of ${PLAN_DAYS} legacy cycle days`
      : hasSavedPlans
        ? "Saved plans ready to activate"
        : "Ready for your first plan";
    document.getElementById("dashboardCycleStatus").textContent = hasSavedPlans
      ? "Inactive · saved plans available"
      : hasLegacyHistory
        ? `Legacy Cycle ${currentPosition.cycle} · Week ${currentPosition.week}`
        : "Choose Weekly Routine or Custom Plan";
    if (cadenceCaption) {
      cadenceCaption.textContent = hasSavedPlans
        ? "Activate a saved plan to track weekly goals"
        : "Tracks completion automatically once active";
    }
    document.getElementById("planBar").style.width = `${percent}%`;
    document.getElementById("planRing").style.setProperty("--progress", `${percent * 3.6}deg`);
    document.getElementById("planRing").setAttribute("aria-label", hasLegacyHistory ? `${percent} percent of legacy Cycle ${currentPosition.cycle} complete` : "No active plan");
    document.getElementById("todayTag").textContent = hasSavedPlans ? "PLAN INACTIVE" : "OPEN DAY";
    document.getElementById("todayTitle").textContent = hasSavedPlans ? "Pick a plan to resume" : "Ready when you are";
    document.getElementById("todayDescription").textContent = hasSavedPlans
      ? "Activate one of your saved plans or build a new schedule anytime."
      : "Create a repeating Sunday–Saturday routine or schedule workouts on specific dates.";
    document.getElementById("welcomeSubtitle").textContent = "A little progress each day adds up.";
  }

  document.getElementById("todayDate").textContent = formatDate(today, { weekday: "long", month: "long" });
  renderChart("dashboardChart", getDailyActivity());
  renderRecentActivity();
}

/* ---- Progress: Workout Consistency Calendar & Stats ---- */
function getDateCalendarState(isoDate, today = todayISO()) {
  const completedSessions = data.sessions.filter(s => s.date === isoDate);
  const scheduledOnDate = getAllScheduledItemsForRange(isoDate, isoDate);
  const hasMissed = isoDate < today && scheduledOnDate.some(it => getEffectiveItemStatus(it, today) === "missed");
  const isRestDay = Boolean(
    data.activePlan?.type === "weekly" &&
    data.weeklyPlan &&
    isoDate >= data.weeklyPlan.startDate &&
    data.weeklyPlan.days[String(getISOWeekday(isoDate))]?.isRest &&
    scheduledOnDate.length === 0
  );
  return { completedSessions, scheduledOnDate, hasMissed, isRestDay };
}

function selectCalendarDate(isoDate) {
  selectedCalendarDate = isoDate;
  const inspector = document.getElementById("calendarDayInspector");
  const titleEl = document.getElementById("inspectorDateTitle");
  const badgeEl = document.getElementById("inspectorDateBadge");
  const listEl = document.getElementById("inspectorWorkoutList");
  if (!inspector || !titleEl || !badgeEl || !listEl) return;

  inspector.hidden = false;
  titleEl.textContent = formatDate(isoDate, { weekday: "long", month: "long" });
  const { completedSessions, scheduledOnDate, hasMissed, isRestDay } = getDateCalendarState(isoDate);

  if (completedSessions.length) {
    badgeEl.textContent = `${completedSessions.length} completed`;
    badgeEl.className = "plan-status-badge completed";
  } else if (hasMissed) {
    badgeEl.textContent = "Missed scheduled workout";
    badgeEl.className = "plan-status-badge missed";
  } else if (isRestDay) {
    badgeEl.textContent = "Rest day";
    badgeEl.className = "plan-status-badge rest";
  } else {
    badgeEl.textContent = "No workouts";
    badgeEl.className = "plan-status-badge skipped";
  }

  listEl.replaceChildren();
  if (!completedSessions.length) {
    const empty = document.createElement("p");
    empty.className = "inspector-empty";
    if (hasMissed) {
      const missedNames = scheduledOnDate.filter(it => getEffectiveItemStatus(it) === "missed").map(it => getScheduledDisplayName(it)).join(", ");
      empty.textContent = `No workouts completed. Missed: ${missedNames}.`;
    } else if (isRestDay) {
      empty.textContent = "Scheduled rest and recovery day — no workouts logged.";
    } else {
      empty.textContent = "No workouts completed on this day.";
    }
    listEl.appendChild(empty);
  } else {
    completedSessions.forEach(session => {
      const row = document.createElement("div");
      row.className = "inspector-workout-row";
      const left = document.createElement("div");
      const nameRow = document.createElement("div");
      nameRow.className = "scheduled-item-title-row";
      const strong = document.createElement("strong");
      strong.textContent = session.name;
      nameRow.append(strong, buildTypeBadge(session.workoutType));
      const meta = document.createElement("span");
      meta.className = "inspector-workout-meta";
      const parts = [session.workoutType === "library" ? "Guided library session" : `${session.exercises.length} ${session.exercises.length === 1 ? "exercise" : "exercises"}`];
      if (session.durationSeconds) parts.push(formatDuration(session.durationSeconds));
      if (session.notes) parts.push(session.notes);
      meta.textContent = parts.join(" · ");
      left.append(nameRow, meta);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "row-action";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => editSession(session.id));
      row.append(left, editBtn);
      listEl.appendChild(row);
    });
  }

  document.querySelectorAll("#consistencyCalendarGrid .calendar-day[data-date]").forEach(btn => {
    btn.classList.toggle("selected", btn.dataset.date === isoDate);
    btn.setAttribute("aria-pressed", String(btn.dataset.date === isoDate));
  });
}

function renderConsistencyCalendar() {
  const grid = document.getElementById("consistencyCalendarGrid");
  const title = document.getElementById("calendarMonthTitle");
  if (!grid || !title) return;

  const firstDay = new Date(calendarViewYear, calendarViewMonth, 1, 12);
  const lastDay = new Date(calendarViewYear, calendarViewMonth + 1, 0, 12);
  title.textContent = firstDay.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  // Sunday-first leading blank offset (Sun=0 .. Sat=6)
  const leadingBlanks = firstDay.getDay();
  const today = todayISO();
  grid.replaceChildren();

  for (let b = 0; b < leadingBlanks; b += 1) {
    const blank = document.createElement("span");
    blank.className = "calendar-day empty";
    blank.setAttribute("aria-hidden", "true");
    grid.appendChild(blank);
  }

  let monthCompletedCount = 0;
  for (let dayNum = 1; dayNum <= lastDay.getDate(); dayNum += 1) {
    const d = new Date(calendarViewYear, calendarViewMonth, dayNum, 12);
    const iso = toISODate(d);
    const { completedSessions, hasMissed, isRestDay } = getDateCalendarState(iso, today);
    const count = completedSessions.length;
    monthCompletedCount += count;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.date = iso;
    const classes = ["calendar-day"];
    if (iso === today) classes.push("is-today");
    if (iso === selectedCalendarDate) classes.push("selected");
    if (count === 1) classes.push("lv1", "has-completed");
    else if (count === 2) classes.push("lv2", "has-completed");
    else if (count >= 3) classes.push("lv3", "has-completed");
    if (isRestDay && count === 0) classes.push("is-rest-day");
    if (hasMissed) classes.push("has-missed");
    btn.className = classes.join(" ");
    btn.setAttribute("aria-pressed", String(iso === selectedCalendarDate));
    btn.setAttribute("aria-label", `${formatDate(iso)}: ${count} ${count === 1 ? "workout" : "workouts"}${isRestDay ? ", rest day" : ""}${hasMissed ? ", missed scheduled workout" : ""}`);

    const numSpan = document.createElement("span");
    numSpan.className = "calendar-day-number";
    numSpan.textContent = String(dayNum);

    const bottom = document.createElement("span");
    bottom.className = "calendar-day-bottom";
    if (count > 0) {
      const pill = document.createElement("span");
      pill.className = "cal-count-pill";
      pill.textContent = String(count);
      bottom.appendChild(pill);
    }
    if (isRestDay && count === 0) {
      const dot = document.createElement("span");
      dot.className = "cal-marker-dot rest";
      dot.title = "Rest day";
      bottom.appendChild(dot);
    } else if (hasMissed) {
      const dot = document.createElement("span");
      dot.className = "cal-marker-dot missed";
      dot.title = "Missed scheduled workout";
      bottom.appendChild(dot);
    }

    btn.append(numSpan, bottom);
    btn.addEventListener("click", () => selectCalendarDate(iso));
    grid.appendChild(btn);
  }

  document.getElementById("calMonthCompleted").textContent = String(monthCompletedCount);
  document.getElementById("calMonthNote").textContent = firstDay.toLocaleDateString(undefined, { month: "short", year: "numeric" });

  if (selectedCalendarDate && selectedCalendarDate.startsWith(`${calendarViewYear}-${String(calendarViewMonth + 1).padStart(2, "0")}`)) {
    selectCalendarDate(selectedCalendarDate);
  } else if (!selectedCalendarDate) {
    selectCalendarDate(today);
  }
}

function renderCalendarStats() {
  const sessions = fitnessService.getSessions();
  const uniqueDates = new Set(sessions.map(s => s.date));
  document.getElementById("calTotalDays").textContent = String(uniqueDates.size);

  const today = todayISO();
  const { start: weekStart, end: weekEnd } = getWeekRangeISO(today);
  const weekSessions = sessions.filter(s => s.date >= weekStart && s.date <= weekEnd);
  document.getElementById("calWeekCompleted").textContent = String(weekSessions.length);
  document.getElementById("calWeekNote").textContent = `${formatDate(weekStart, { month: "short", year: undefined })} – ${formatDate(weekEnd, { month: "short", year: undefined })}`;

  const weekScheduled = getAllScheduledItemsForRange(weekStart, weekEnd);
  const scheduledCompleted = weekScheduled.filter(it => getEffectiveItemStatus(it, today) === "completed").length;
  const scheduledIds = new Set(weekScheduled.map(it => it.id));
  const unscheduledCount = weekSessions.filter(s => !s.plannedWorkoutId || !scheduledIds.has(s.plannedWorkoutId)).length;

  const pctEl = document.getElementById("calWeekConsistency");
  const noteEl = document.getElementById("calWeekConsistencyNote");
  if (!data.activePlan || weekScheduled.length === 0) {
    pctEl.textContent = "—";
    noteEl.textContent = unscheduledCount
      ? `No scheduled · ${unscheduledCount} unscheduled`
      : "No scheduled workouts";
  } else {
    const pct = Math.round((scheduledCompleted / weekScheduled.length) * 100);
    pctEl.textContent = `${pct}%`;
    noteEl.textContent = `${scheduledCompleted} of ${weekScheduled.length} scheduled${unscheduledCount ? ` · +${unscheduledCount} extra` : ""}`;
  }
}

function bindCalendarEvents() {
  document.getElementById("calPrevMonthBtn")?.addEventListener("click", () => {
    calendarViewMonth -= 1;
    if (calendarViewMonth < 0) {
      calendarViewMonth = 11;
      calendarViewYear -= 1;
    }
    renderConsistencyCalendar();
  });
  document.getElementById("calNextMonthBtn")?.addEventListener("click", () => {
    calendarViewMonth += 1;
    if (calendarViewMonth > 11) {
      calendarViewMonth = 0;
      calendarViewYear += 1;
    }
    renderConsistencyCalendar();
  });
  document.getElementById("calTodayBtn")?.addEventListener("click", () => {
    const now = new Date();
    calendarViewYear = now.getFullYear();
    calendarViewMonth = now.getMonth();
    selectedCalendarDate = todayISO();
    renderConsistencyCalendar();
    selectCalendarDate(selectedCalendarDate);
  });
}

function parseMaxPositiveNumber(value) {
  const matches = String(value ?? "").match(/\d+(?:\.\d+)?/g);
  if (!matches) return 0;
  return Math.max(...matches.map(Number).filter(n => Number.isFinite(n) && n > 0), 0);
}

function buildPersonalRecordsMap() {
  const map = new Map();
  const customSessions = fitnessService.getSessions()
    .filter(s => s.workoutType !== "library" && Array.isArray(s.exercises) && s.exercises.length)
    .sort((a, b) => a.date.localeCompare(b.date));

  customSessions.forEach(session => {
    session.exercises.forEach(ex => {
      const rawName = String(ex.name || "").trim();
      if (!rawName) return;
      const key = rawName.toLowerCase();
      const sets = Math.max(0, Math.round(parseMaxPositiveNumber(ex.sets)));
      const reps = parseMaxPositiveNumber(ex.reps);
      const volume = sets && reps ? Math.round(sets * reps) : 0;
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: rawName,
          sessionsCount: 0,
          bestReps: 0,
          bestRepsDate: session.date,
          bestSets: 0,
          bestVolume: 0,
          bestVolumeDetail: "",
          bestVolumeDate: session.date,
          lastDate: session.date,
          history: []
        });
      }
      const entry = map.get(key);
      entry.name = rawName;
      entry.sessionsCount += 1;
      entry.lastDate = session.date;
      if (reps > entry.bestReps) {
        entry.bestReps = reps;
        entry.bestRepsDate = session.date;
      }
      if (sets > entry.bestSets) entry.bestSets = sets;
      if (volume > entry.bestVolume) {
        entry.bestVolume = volume;
        entry.bestVolumeDetail = `${sets}×${ex.reps}`;
        entry.bestVolumeDate = session.date;
      }
      entry.history.push({ date: session.date, sets, reps, rawReps: String(ex.reps || ""), volume });
    });
  });
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

let selectedPrKey = "";

function renderPersonalRecords() {
  const records = buildPersonalRecordsMap();
  const selectWrap = document.getElementById("prSelectWrap");
  const select = document.getElementById("prExerciseSelect");
  const statsRow = document.getElementById("prStatsRow");
  const trendWrap = document.getElementById("prTrendWrap");
  const trendChart = document.getElementById("prTrendChart");
  const list = document.getElementById("prList");
  if (!list || !select) return;

  list.replaceChildren();
  if (!records.length) {
    if (selectWrap) selectWrap.hidden = true;
    if (statsRow) statsRow.hidden = true;
    if (trendWrap) trendWrap.hidden = true;
    const empty = document.createElement("div");
    empty.className = "empty-state pr-empty";
    empty.innerHTML = '<h3>No exercise records yet</h3><p>Log a Custom workout with sets and reps to track personal records and progression trends.</p><button class="secondary-button" type="button" id="prLogCustomBtn">Log custom workout</button>';
    empty.querySelector("#prLogCustomBtn").addEventListener("click", () => {
      navigate("tracker");
      setTrackerMode("custom");
    });
    list.appendChild(empty);
    return;
  }

  if (selectWrap) selectWrap.hidden = false;
  if (statsRow) statsRow.hidden = false;

  if (!records.some(r => r.key === selectedPrKey)) {
    selectedPrKey = records[0].key;
  }
  select.replaceChildren();
  records.forEach(r => {
    const opt = document.createElement("option");
    opt.value = r.key;
    opt.textContent = r.name;
    select.appendChild(opt);
  });
  select.value = selectedPrKey;
  if (typeof syncCustomSelect === "function") syncCustomSelect(select);

  const active = records.find(r => r.key === selectedPrKey) || records[0];
  document.getElementById("prBestVolume").textContent = active.bestVolume ? `${active.bestVolume}` : "—";
  document.getElementById("prBestVolumeMeta").textContent = active.bestVolume
    ? `${active.bestVolumeDetail} · ${formatDate(active.bestVolumeDate, { month: "short" })}`
    : "Total reps";
  document.getElementById("prBestReps").textContent = active.bestReps ? `${active.bestReps}` : "—";
  document.getElementById("prBestRepsMeta").textContent = active.bestReps
    ? `Max reps · ${formatDate(active.bestRepsDate, { month: "short" })}`
    : "Single set max";
  document.getElementById("prSessionCount").textContent = String(active.sessionsCount);
  document.getElementById("prLastDate").textContent = `Last ${formatDate(active.lastDate, { month: "short" })}`;

  if (trendWrap && trendChart) {
    const recent = active.history.slice(-10);
    const maxVol = Math.max(...recent.map(h => h.volume || h.reps || 1), 1);
    trendWrap.hidden = recent.length < 1;
    trendChart.replaceChildren();
    recent.forEach(pt => {
      const val = pt.volume || pt.reps;
      const pct = Math.max(12, Math.round((val / maxVol) * 100));
      const col = document.createElement("div");
      col.className = "pr-trend-col";
      col.title = `${formatDate(pt.date, { month: "short" })}: ${pt.sets}×${pt.rawReps}${pt.volume ? ` (${pt.volume} total reps)` : ""}`;
      const num = document.createElement("span");
      num.className = "pr-trend-val";
      num.textContent = String(val || "0");
      const track = document.createElement("div");
      track.className = "chart-bar-track pr-bar-track";
      const bar = document.createElement("div");
      bar.className = "chart-bar";
      bar.style.height = `${pct}%`;
      track.appendChild(bar);
      const lbl = document.createElement("span");
      lbl.className = "pr-trend-date";
      lbl.textContent = formatDate(pt.date, { month: "short" }).replace(/,\s*\d{4}$/, "");
      col.append(num, track, lbl);
      trendChart.appendChild(col);
    });
  }

  const fragment = document.createDocumentFragment();
  records.slice(0, 8).forEach(r => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `pr-row${r.key === selectedPrKey ? " active" : ""}`;
    row.innerHTML = `<span class="pr-row-name"></span><span class="pr-row-meta"></span><strong class="pr-row-vol"></strong>`;
    row.querySelector(".pr-row-name").textContent = r.name;
    row.querySelector(".pr-row-meta").textContent = `${r.sessionsCount} ${r.sessionsCount === 1 ? "log" : "logs"} · ${r.bestVolumeDetail ? `best ${r.bestVolumeDetail}` : (r.bestReps ? `best ${r.bestReps} reps` : "logged")}`;
    row.querySelector(".pr-row-vol").textContent = r.bestVolume ? `${r.bestVolume} reps` : "—";
    row.addEventListener("click", () => {
      selectedPrKey = r.key;
      renderPersonalRecords();
    });
    fragment.appendChild(row);
  });
  list.appendChild(fragment);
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

  renderCalendarStats();
  renderConsistencyCalendar();

  const monthCount = countThisMonth();
  renderChart("progressChart", getDailyActivity());
  const month = new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const monthly = getMonthActivity();
  document.getElementById("monthlyTitle").textContent = month;
  document.getElementById("monthlyTotal").textContent = `${monthCount} ${monthCount === 1 ? "session" : "sessions"}`;
  renderChart("monthlyChart", monthly);
  renderPersonalRecords();

  const legacySummary = document.getElementById("legacyProgressSummary");
  const hasLegacy = sessions.some(s => s.videoId) || data.completed.length > 0;
  if (legacySummary) legacySummary.hidden = !hasLegacy;
  const title = document.getElementById("progressSummaryTitle");
  const body = document.getElementById("progressSummaryText");
  title.textContent = `Cycle ${currentPosition.cycle} · Week ${currentPosition.week}`;
  body.textContent = `${completed} of ${PLAN_DAYS} workout days completed in this cycle. ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"} are preserved across all cycles.`;
}

function formatTimer(seconds) {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function safePersistTimer(key, payload) {
  try {
    localStorage.setItem(key, JSON.stringify(payload));
    timerStorageWarned = false;
    return true;
  } catch (error) {
    if (!timerStorageWarned) {
      timerStorageWarned = true;
      console.warn("Timer state could not be saved to browser storage.", error);
    }
    return false;
  }
}

function persistSessionTimerState(force = false) {
  const now = Date.now();
  if (!force && now - lastSessionTimerPersistAt < TIMER_PERSIST_INTERVAL_MS) return;
  if (safePersistTimer("fitness_live_session", {
    seconds: sessionTimerSeconds,
    running: Boolean(sessionTimerInterval),
    updatedAt: now
  })) {
    lastSessionTimerPersistAt = now;
  } else {
    lastSessionTimerPersistAt = now;
  }
}

function persistRestTimerState(force = false) {
  const now = Date.now();
  if (!force && now - lastRestTimerPersistAt < TIMER_PERSIST_INTERVAL_MS) return;
  if (safePersistTimer("fitness_rest_timer", {
    remaining: restTimerRemaining,
    running: Boolean(restTimerInterval),
    duration: restTimerSeconds,
    updatedAt: now
  })) {
    lastRestTimerPersistAt = now;
  } else {
    lastRestTimerPersistAt = now;
  }
}

const REST_SOUND_KEY = "fitness_rest_sound";
const LAST_BACKUP_EXPORT_KEY = "fitness_last_backup_export";
let restSoundEnabled = (() => {
  try { return localStorage.getItem(REST_SOUND_KEY) !== "false"; } catch { return true; }
})();
let wakeLockSentinel = null;
let sharedAudioCtx = null;

function playRestCompleteChime() {
  if (!restSoundEnabled) return;
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtor();
    if (sharedAudioCtx.state === "suspended") sharedAudioCtx.resume().catch(() => {});
    const now = sharedAudioCtx.currentTime;
    [660, 880].forEach((freq, i) => {
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.16);
      gain.gain.setValueAtTime(0.001, now + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.16 + 0.22);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + i * 0.16);
      osc.stop(now + i * 0.16 + 0.24);
    });
  } catch {
    // Ignore autoplay/audio restrictions gracefully
  }
}

function updateRestSoundButton() {
  const btn = document.getElementById("restSoundToggle");
  if (!btn) return;
  btn.setAttribute("aria-pressed", String(restSoundEnabled));
  btn.setAttribute("aria-label", restSoundEnabled ? "Rest timer sound on" : "Rest timer sound muted");
  btn.title = restSoundEnabled ? "Mute rest timer chime" : "Unmute rest timer chime";
  btn.innerHTML = restSoundEnabled
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.8 5.8a9 9 0 0 1 0 12.4"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m22 9-6 6m0-6 6 6"/></svg>';
}

async function syncWakeLock() {
  const shouldHold = Boolean(sessionTimerInterval || restTimerInterval) && document.visibilityState === "visible";
  const hint = document.getElementById("wakeLockHint");
  if (!("wakeLock" in navigator)) {
    if (hint) hint.hidden = true;
    return;
  }
  if (shouldHold) {
    if (wakeLockSentinel) {
      if (hint) hint.hidden = false;
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      const stillActive = Boolean(sessionTimerInterval || restTimerInterval) && document.visibilityState === "visible";
      if (!stillActive) {
        try { await sentinel.release(); } catch {}
        if (hint) hint.hidden = true;
        return;
      }
      wakeLockSentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
        if (hint) hint.hidden = true;
      });
      if (hint) hint.hidden = false;
    } catch {
      if (hint) hint.hidden = true;
    }
  } else if (wakeLockSentinel) {
    try { await wakeLockSentinel.release(); } catch {}
    wakeLockSentinel = null;
    if (hint) hint.hidden = true;
  } else if (hint) {
    hint.hidden = true;
  }
}

document.addEventListener("visibilitychange", () => {
  syncWakeLock();
});

function renderLastBackupNote() {
  const note = document.getElementById("lastBackupExportNote");
  if (!note) return;
  try {
    const raw = localStorage.getItem(LAST_BACKUP_EXPORT_KEY);
    if (!raw || Number.isNaN(Date.parse(raw))) {
      note.textContent = "No backup exported in this browser yet.";
      return;
    }
    const formatted = new Date(raw).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    note.textContent = `Last exported: ${formatted}`;
  } catch {
    note.textContent = "No backup exported in this browser yet.";
  }
}

function updateSessionTimer({ forcePersist = false } = {}) {
  document.getElementById("sessionTimer").textContent = formatTimer(sessionTimerSeconds);
  document.getElementById("pauseSessionTimer").disabled = !sessionTimerInterval;
  document.getElementById("startSessionTimer").disabled = Boolean(sessionTimerInterval);
  persistSessionTimerState(forcePersist);
}

function startSessionTimer() {
  if (sessionTimerInterval) return;
  sessionTimerInterval = window.setInterval(() => {
    sessionTimerSeconds += 1;
    updateSessionTimer();
  }, 1000);
  updateSessionTimer({ forcePersist: true });
  syncWakeLock();
}

function pauseSessionTimer() {
  window.clearInterval(sessionTimerInterval);
  sessionTimerInterval = null;
  updateSessionTimer({ forcePersist: true });
  syncWakeLock();
}

function resetSessionTimer() {
  pauseSessionTimer();
  sessionTimerSeconds = 0;
  updateSessionTimer({ forcePersist: true });
}

function updateRestTimer({ forcePersist = false } = {}) {
  const display = document.getElementById("restTimerDisplay");
  const safeRemaining = Number.isFinite(restTimerRemaining) && restTimerRemaining >= 0
    ? Math.floor(restTimerRemaining)
    : DEFAULT_REST_SECONDS;
  restTimerRemaining = safeRemaining;
  display.textContent = `${String(Math.floor(safeRemaining / 60)).padStart(2, "0")}:${String(safeRemaining % 60).padStart(2, "0")}`;
  let completedNow = false;
  if (restTimerRemaining === 0 && restTimerInterval) {
    window.clearInterval(restTimerInterval);
    restTimerInterval = null;
    completedNow = true;
    playRestCompleteChime();
    showToast("Rest timer complete");
    syncWakeLock();
  }
  document.getElementById("pauseRestTimer").disabled = !restTimerInterval;
  document.getElementById("startRestTimer").disabled = Boolean(restTimerInterval);
  persistRestTimerState(forcePersist || completedNow);
}

function startRestTimer() {
  if (restTimerInterval) return;
  if (restTimerRemaining <= 0) restTimerRemaining = restTimerSeconds;
  restTimerInterval = window.setInterval(() => {
    restTimerRemaining = Math.max(0, restTimerRemaining - 1);
    updateRestTimer();
  }, 1000);
  updateRestTimer({ forcePersist: true });
  syncWakeLock();
}

function pauseRestTimer() {
  window.clearInterval(restTimerInterval);
  restTimerInterval = null;
  updateRestTimer({ forcePersist: true });
  syncWakeLock();
}

function resetRestTimer() {
  window.clearInterval(restTimerInterval);
  restTimerInterval = null;
  restTimerRemaining = restTimerSeconds;
  updateRestTimer({ forcePersist: true });
  syncWakeLock();
}

function restoreTimers({ resetIfMissing = false } = {}) {
  const restSelect = document.getElementById("restDuration");
  const allowedRestDurations = getAllowedRestDurations();
  if (sessionTimerInterval) {
    window.clearInterval(sessionTimerInterval);
    sessionTimerInterval = null;
  }
  if (restTimerInterval) {
    window.clearInterval(restTimerInterval);
    restTimerInterval = null;
  }
  try {
    const rawLive = localStorage.getItem(LIVE_TIMER_KEY);
    if (rawLive) {
      const live = JSON.parse(rawLive);
      if (
        live &&
        typeof live === "object" &&
        typeof live.seconds === "number" &&
        Number.isFinite(live.seconds) &&
        live.seconds >= 0 &&
        live.seconds <= 86400 * 30
      ) {
        const hasValidUpdatedAt = typeof live.updatedAt === "number" && Number.isFinite(live.updatedAt) && live.updatedAt > 0 && live.updatedAt <= Date.now() + 60000;
        const elapsed = live.running === true && hasValidUpdatedAt
          ? Math.max(0, Math.floor((Date.now() - live.updatedAt) / 1000))
          : 0;
        sessionTimerSeconds = Math.floor(live.seconds) + elapsed;
        if (live.running === true) startSessionTimer();
        else updateSessionTimer();
      } else {
        sessionTimerSeconds = 0;
        updateSessionTimer({ forcePersist: true });
      }
    } else if (resetIfMissing) {
      sessionTimerSeconds = 0;
      updateSessionTimer();
    }
  } catch (error) {
    sessionTimerSeconds = 0;
    updateSessionTimer();
    console.warn("Live session timer state could not be restored.", error);
  }
  try {
    const rawRest = localStorage.getItem(REST_TIMER_KEY);
    if (rawRest) {
      const rest = JSON.parse(rawRest);
      const validObject = rest && typeof rest === "object" && !Array.isArray(rest);
      const parsedDuration = validObject && typeof rest.duration === "number" ? rest.duration : NaN;
      const safeDuration = Number.isFinite(parsedDuration) && allowedRestDurations.includes(parsedDuration)
        ? parsedDuration
        : DEFAULT_REST_SECONDS;
      const parsedRemaining = validObject && typeof rest.remaining === "number" ? rest.remaining : NaN;
      const validRemaining = Number.isFinite(parsedRemaining) && parsedRemaining >= 0 && parsedRemaining <= 3600;
      const hasValidUpdatedAt = validObject && typeof rest.updatedAt === "number" && Number.isFinite(rest.updatedAt) && rest.updatedAt > 0 && rest.updatedAt <= Date.now() + 60000;
      restTimerSeconds = safeDuration;
      if (restSelect) {
        restSelect.value = String(restTimerSeconds);
        syncCustomSelect(restSelect);
      }
      if (validRemaining) {
        const elapsed = rest.running === true && hasValidUpdatedAt
          ? Math.max(0, Math.floor((Date.now() - rest.updatedAt) / 1000))
          : 0;
        restTimerRemaining = Math.max(0, Math.min(safeDuration, Math.floor(parsedRemaining)) - elapsed);
        if (rest.running === true && restTimerRemaining > 0) startRestTimer();
        else updateRestTimer();
      } else {
        restTimerRemaining = DEFAULT_REST_SECONDS;
        restTimerSeconds = DEFAULT_REST_SECONDS;
        if (restSelect) {
          restSelect.value = String(DEFAULT_REST_SECONDS);
          syncCustomSelect(restSelect);
        }
        updateRestTimer({ forcePersist: true });
      }
    } else if (resetIfMissing) {
      restTimerSeconds = DEFAULT_REST_SECONDS;
      restTimerRemaining = DEFAULT_REST_SECONDS;
      if (restSelect) {
        restSelect.value = String(DEFAULT_REST_SECONDS);
        syncCustomSelect(restSelect);
      }
      updateRestTimer();
    }
  } catch (error) {
    restTimerSeconds = DEFAULT_REST_SECONDS;
    restTimerRemaining = DEFAULT_REST_SECONDS;
    if (restSelect) {
      restSelect.value = String(DEFAULT_REST_SECONDS);
      syncCustomSelect(restSelect);
    }
    updateRestTimer();
    console.warn("Rest timer state could not be restored.", error);
  }
}

function renderAll() {
  applySetupVisibility();
  renderSetup();
  renderVideos();
  populateLibrarySessionSelect();
  renderPlan();
  renderDashboard();
  renderHistory();
  renderProgress();
  renderLastBackupNote();
  updateRestSoundButton();
}
document.getElementById("heroCreatePlanBtn")?.addEventListener("click", () => {
  navigate("plan");
});
document.getElementById("restSoundToggle")?.addEventListener("click", () => {
  restSoundEnabled = !restSoundEnabled;
  try { localStorage.setItem(REST_SOUND_KEY, String(restSoundEnabled)); } catch {}
  updateRestSoundButton();
  if (restSoundEnabled) playRestCompleteChime();
  showToast(restSoundEnabled ? "Rest timer chime enabled" : "Rest timer chime muted");
});
document.getElementById("historySearchInput")?.addEventListener("input", event => {
  historySearchQuery = event.target.value;
  renderHistory();
});
document.querySelectorAll("[data-history-filter]").forEach(btn => {
  btn.addEventListener("click", () => {
    historyFilterMode = btn.dataset.historyFilter || "all";
    document.querySelectorAll("[data-history-filter]").forEach(item => {
      const active = item === btn;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    });
    renderHistory();
  });
});
document.getElementById("prExerciseSelect")?.addEventListener("change", event => {
  selectedPrKey = event.target.value;
  renderPersonalRecords();
});
document.getElementById("exportHistoryCsvBtn")?.addEventListener("click", exportHistoryCsv);
document.getElementById("settingsExportCsvBtn")?.addEventListener("click", exportHistoryCsv);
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
  updateRestTimer({ forcePersist: true });
});
window.addEventListener("pagehide", () => {
  if (sessionTimerInterval || sessionTimerSeconds > 0) persistSessionTimerState(true);
  if (restTimerInterval || restTimerRemaining !== restTimerSeconds) persistRestTimerState(true);
  if (wakeLockSentinel) {
    wakeLockSentinel.release().catch(() => {});
    wakeLockSentinel = null;
  }
});

document.getElementById("exportBtn").addEventListener("click", () => {
  try {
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
    try { localStorage.setItem(LAST_BACKUP_EXPORT_KEY, new Date().toISOString()); } catch {}
    renderLastBackupNote();
    showToast("Complete FORM backup exported");
  } catch (error) {
    console.warn("Backup export failed.", error);
    showToast(error?.message || "Unable to export backup.", "error");
  }
});

document.getElementById("importFile").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("The selected file is larger than 5 MB.");
    const imported = JSON.parse(await file.text());
    const normalized = fitnessService.validateBackup(imported);
    const normalizedTimers = imported.timers !== undefined ? normalizeTimersBackup(imported.timers) : null;
    const hasCustomExercises = Array.isArray(imported.customExercises);
    const resetLegacyProgress = Number(imported.version || 0) < LEGACY_DATA_VERSION && imported.completed.length > 0;
    if (formDirty) {
      const discardOk = await confirmAction({
        title: "Discard unsaved changes?",
        message: "Import this backup and discard your unsaved workout changes?",
        confirmLabel: "Discard & continue",
        danger: true
      });
      if (!discardOk) return;
    }
    const importOk = await confirmAction({
      title: "Import backup?",
      message: "Import this backup? It will replace all FORM workout, plan, library, setup, preference, and timer data saved in this browser.",
      confirmLabel: "Import backup",
      danger: true
    });
    if (!importOk) return;
    const previousDataSnapshot = JSON.parse(JSON.stringify(data));
    const localSnapshot = snapshotLocalStorageKeys([CUSTOM_EXERCISES_KEY, LIVE_TIMER_KEY, REST_TIMER_KEY]);
    if (await fitnessService.replaceData(normalized)) {
      let localSyncError = null;
      try {
        if (hasCustomExercises) {
          localStorage.setItem(CUSTOM_EXERCISES_KEY, JSON.stringify(imported.customExercises));
        }
        if (imported.timers !== undefined) {
          if (normalizedTimers?.liveSessionTimer) {
            localStorage.setItem(LIVE_TIMER_KEY, JSON.stringify(normalizedTimers.liveSessionTimer));
          } else {
            localStorage.removeItem(LIVE_TIMER_KEY);
          }
          if (normalizedTimers?.restTimer) {
            localStorage.setItem(REST_TIMER_KEY, JSON.stringify(normalizedTimers.restTimer));
          } else {
            localStorage.removeItem(REST_TIMER_KEY);
          }
        }
      } catch (storageError) {
        localSyncError = storageError;
        restoreLocalStorageSnapshot(localSnapshot);
        await fitnessService.replaceData(previousDataSnapshot);
        console.warn("Could not save imported browser storage state; previous data was restored.", storageError);
      }
      if (localSyncError) {
        applyTheme();
        applySidebarState();
        restoreTimers({ resetIfMissing: true });
        renderAll();
        showToast("Backup restore was rolled back because browser storage could not be updated.", "error");
        return;
      }
      planViewMode = "auto";
      selectedPlanViewType = null;
      applyTheme();
      applySidebarState();
      restoreTimers({ resetIfMissing: imported.timers !== undefined });
      resetForm(true);
      renderAll();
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
  const resetOk = await confirmAction({
    title: "Reset workout data?",
    message: "Deletes: all recorded workout sessions, legacy cycle checkmarks, and completion history inside plans.\n\nPreserves: saved Weekly Routine & Custom Plan definitions, Workout Library sessions, Setup status, appearance preferences, and custom exercises.\n\nExport a JSON backup first if you want a copy.",
    confirmLabel: "Reset workouts",
    danger: true
  });
  if (!resetOk) return;
  if (formDirty) {
    const discardOk = await confirmAction({
      title: "Discard unsaved changes?",
      message: "You also have unsaved changes in the workout tracker. Discard them and reset your workout data?",
      confirmLabel: "Discard & reset",
      danger: true
    });
    if (!discardOk) return;
  }
  if (await fitnessService.resetWorkoutData()) {
    resetForm(true);
  }
});

document.getElementById("deleteAllPlansBtn")?.addEventListener("click", async () => {
  if (!data.weeklyPlan && !data.customPlan) {
    showToast("No saved workout plans to delete.");
    return;
  }
  const ok = await confirmAction({
    title: "Delete all workout plans?",
    message: "Deletes: saved Weekly Routine and Custom Plan schedules and future scheduled occurrences.\n\nPreserves: all completed workout History, Progress stats, Workout Library sessions, Setup status, and appearance preferences.",
    confirmLabel: "Delete plans",
    danger: true
  });
  if (ok) {
    if (await fitnessService.deleteAllPlans()) {
      selectedPlanViewType = null;
      planViewMode = "auto";
      renderPlan();
    }
  }
});

document.getElementById("fullResetBtn")?.addEventListener("click", async () => {
  const firstOk = await confirmAction({
    title: "Full reset of FORM?",
    message: "Deletes: ALL workout sessions, ALL saved plans, custom Workout Library additions, custom exercises, and live timers.\n\nRestores: the 6 built-in default Workout Library sessions and resets Setup completion back to pending.\n\nExport a JSON backup first — this cannot be undone.",
    confirmLabel: "Continue to full reset",
    danger: true
  });
  if (!firstOk) return;
  const secondOk = await confirmAction({
    title: "Confirm complete wipe",
    message: "Are you sure you want to reset all local FORM data, remove custom Workout Library additions, and restore the 6 built-in default sessions and pending Setup state?",
    confirmLabel: "Wipe everything",
    danger: true
  });
  if (!secondOk) return;
  if (await fitnessService.fullReset()) {
    resetForm(true);
    navigate("dashboard", { force: true });
  }
});

async function completeStartupAfterHydration() {
  await removeLegacyServiceWorker();
  applyTheme();
  applySidebarState();
  applySetupVisibility();
  closeMobileNav({ restoreFocus: false });
  resetForm(true);
  renderVideos();
  renderAll();
  restoreTimers();
  setupMultiTabSync();
  document.querySelector(".app-shell").inert = false;
  if (legacyPlanProgressNotice) {
    showToast("Plan progress now comes from logged workouts; previous manual checkmarks were cleared.");
  }
}

async function retryHydration() {
  const retryButton = document.getElementById("dbRetryBtn");
  if (retryButton) retryButton.disabled = true;
  setDatabaseStatusBanner("Retrying database connection…", { showRetry: false, visible: true });
  databasePromise = null;
  try {
    const hydration = await hydrateIndexedDB();
    if (hydration.ok) {
      await completeStartupAfterHydration();
      showToast("Saved workout data loaded successfully.");
    }
  } finally {
    if (retryButton) retryButton.disabled = false;
  }
}

async function initializeApp() {
  document.documentElement.classList.remove("unlock-pending");
  document.body.classList.remove("unlock-pending");
  document.getElementById("unlockScreen")?.remove();
  // Keep the app shell inert until database hydration is explicitly verified.
  document.querySelector(".app-shell").inert = true;
  setDatabaseStatusBanner("Loading your saved workout data…", { showRetry: false, visible: true });
  document.getElementById("dbRetryBtn")?.addEventListener("click", retryHydration);
  try {
    localStorage.removeItem("fitness_access_unlocked");
  } catch (error) {
    console.warn("The obsolete FORM access state could not be cleared.", error);
  }

  const now = new Date();
  document.getElementById("currentDate").textContent = now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  document.getElementById("workoutDate").max = todayISO();
  bindModalChrome();
  bindLibraryAndSetupEvents();
  bindPlanEvents();
  bindTrackerModeEvents();
  bindCalendarEvents();
  populateWorkoutVideoOptions();
  initializeCustomSelects();
  const hydration = await hydrateIndexedDB();
  if (hydration.ok) {
    await completeStartupAfterHydration();
  }
}

initializeApp();
