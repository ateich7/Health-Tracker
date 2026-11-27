// ─────────────────────────────────────────────────────────────────────────────
// GLOBAL STATE
// All data arrays are loaded once on sign-in and kept in sync with Supabase.
// They are the only source of truth for logged data — never mirror them into
// localStorage, since a mirror that one code path forgets to update goes stale.
// ─────────────────────────────────────────────────────────────────────────────
let weightData  = [];   // rows from weight_logs
let sleepData   = [];   // rows from sleep_logs
let psychData   = [];   // rows from psych_logs
let workoutLogs = [];   // rows from workout_logs (includes duration_minutes)
let socialData  = [];   // rows from social_logs
let prepData    = [];   // rows from prep_logs (interview prep hours per day)
let dietData    = [];   // rows from diet_logs (losing / maintaining / gaining per day)

// Read-only: written by the separate HealthyPi Move Python sync tool, never by this app
let deviceActivityData = []; // rows from device_activity_logs (steps)
let deviceVitalsData   = []; // rows from device_vitals_logs (HR, skin temp, + other unused fields)

// 'week' plots deviceVitalsData's daily rollup (already loaded above); the
// finer ranges query device_hr_samples (~1/min HR epochs) on demand instead of
// loading it eagerly, since a week of 1-minute samples is ~10k rows and the
// other three ranges only ever need a slice of the last day.
let deviceHrRange = 'week';

// Same pattern as deviceHrRange, backed by device_skin_temp_samples instead.
let deviceSkinTempRange = 'week';

const SOCIAL_CATEGORIES = ['no_stakes', 'low_stakes', 'med_stakes', 'high_stakes', 'extreme_stakes', 'real_stakes'];
// Data page "Asked Out" chart only plots the goal tier; set to SOCIAL_CATEGORIES to show every tier again
const SOCIAL_CHART_CATEGORIES = ['real_stakes'];

let weightPeriodDays = 30; // how many days the weight chart shows; 0 = all time
let sleepPeriodDays  = window.innerWidth <= 768 ? 7 : 14;
// Hours / in-bed / efficiency lines off: Sleep now only tracks restedness
// (their toggle buttons are commented out in index.html, kept for possible re-add)
const sleepLineToggles = {
  hours: false, hoursAvg: false,
  timeInBed: false, timeInBedAvg: false,
  rested: true, restedAvg: true,
  efficiency: false, efficiencyAvg: false
};
let signalsPeriodDays = window.innerWidth <= 768 ? 7 : 14;
const signalLineToggles = { confidence: true, stress: true, low: true };
let socialDays = 7;
let dietPeriodDays = 30; // how many days the diet chart shows; 0 = since the first diet log
let prepPeriodDays = 30; // how many days the interview prep chart shows; 0 = since KPI_START_DATE
let exercisePeriodDays = 30; // how many logged entries the exercise chart shows; 0 = all time
// value1/value2 are generic since their meaning depends on exercise type (see
// updateExerciseChart): reps/weight for lifts, distance/time for runs
const exerciseLineToggles = { value1: true, value2: true };

let weightChart         = null; // Chart.js instances — destroyed & rebuilt on each render
let exerciseChart       = null;
let sleepChart          = null;
let signalsChart        = null;
let socialChart         = null;
let prepChart           = null;
let dietChart           = null;
let deviceActivityChart = null;
let deviceHrChart       = null;
let deviceSkinTempChart = null;

let currentUser       = null; // Supabase user object, set after sign-in
let workoutTimerStart = null; // ms timestamp of first input during a workout session
let activePlanKey     = null; // plan (mon/wed/fri) the open workout form was started from

// ─────────────────────────────────────────────────────────────────────────────
// WORKOUT PLANS
// Three fixed weekly plans. Custom exercises added by the user are stored in
// Supabase (custom_exercises table) and cached in localStorage under "customExercises".
// Exercise types:
//   isLift: true  → inputs are [reps, lbs] per set
//   isRun:  true  → inputs are [miles, minutes, seconds] per set
//   both false    → bodyweight, input is [reps] per set
// ─────────────────────────────────────────────────────────────────────────────
const monWorkout = [
  { name: "Pushups", sets: 4, isLift: false, isRun: false },
  { name: "Pullup & Chinup", sets: 4, isLift: false, isRun: false },
  { name: "Situps", sets: 4, isLift: false, isRun: false },
  { name: "Handstand Pushups", sets: 4, isLift: false, isRun: false },
  { name: "Wall Angels", sets: 4, isLift: false, isRun: false },
];

const wedWorkout = [
  { name: "Run", sets: 1, isLift: false, isRun: true },
  { name: "Hip Abductors", sets: 4, isLift: true, isRun: false },
  { name: "Goblet Squats", sets: 4, isLift: true, isRun: false },
  { name: "Back Extensions", sets: 4, isLift: true, isRun: false }
];

const friWorkout = [
  { name: "Shoulder Press", sets: 4, isLift: true, isRun: false },
  { name: "Shoulder Raise", sets: 4, isLift: true, isRun: false },
  { name: "Chest Press", sets: 4, isLift: true, isRun: false },
  { name: "Dumbbell Row", sets: 4, isLift: true, isRun: false },
  { name: "Dead Bug & Starfish", sets: 4, isLift: false, isRun: false },
  { name: "Rowing Machine", sets: 1, isLift: false, isRun: true },
];

const WORKOUT_PLANS = { mon: monWorkout, wed: wedWorkout, fri: friWorkout };
const WORKOUT_PLAN_META = [
  { key: 'mon', label: 'Monday',    icon: 'accessibility_new' },
  { key: 'wed', label: 'Wednesday', icon: 'directions_run' },
  { key: 'fri', label: 'Friday',    icon: 'fitness_center' },
];

// localStorage keys from older versions that cached workout data. Nothing reads
// them anymore, but a leftover `planWorkoutDates` once pinned the workout form to
// a months-old session, so they're purged on every load.
const OBSOLETE_STORAGE_KEYS = ['workouts', 'planWorkoutDates', 'workoutLoggedDate', 'activePlanKey'];

// ─────────────────────────────────────────────────────────────────────────────
// APP INIT
// ─────────────────────────────────────────────────────────────────────────────

// Writes today's date (e.g. "May 21st") into the header
function formatDate() {
  const date = new Date();
  const day = date.toLocaleDateString("en-US", { day: "numeric" });
  const month = date.toLocaleDateString("en-US", { month: "long" });
  const suffix = ["th", "st", "nd", "rd"][day % 10 > 3 ? 0 : (day % 100 - day % 10 != 10) * day % 10];
  document.getElementById('dateToday').textContent = `${month} ${day}${suffix}`;
}

// Called by the auth handler once a valid session exists; bootstraps the whole UI.
// The user comes straight from the session (already in memory) instead of a
// getUser() round trip — row-level security still checks the token server-side.
async function initApp(user) {
  currentUser = user;

  formatDate();
  renderWorkoutSelector(); // show the plan picker immediately (before data loads)

  activatePage('home');

  // Mark the correct sleep filter button active based on screen size
  document.querySelectorAll('.sleep-filter-btn').forEach(b => {
    b.classList.toggle('active', parseInt(b.dataset.days) === sleepPeriodDays);
  });
  document.querySelectorAll('.signals-filter-btn').forEach(b => {
    b.classList.toggle('active', parseInt(b.dataset.days) === signalsPeriodDays);
  });

  await loadData();

  // Allow pressing Enter to submit the weight field
  document.getElementById('weightInput').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') logWeight();
  });
}

// Switches the visible page AND refreshes the chart that just became visible,
// then persists the selection to localStorage
function showPage(name) {
  activatePage(name);
  localStorage.setItem('activePage', name);

  renderPageCharts(name); // refresh the chart(s) that just became visible
  // #workoutHistory is 0-height while the page is hidden, so the fit-to-height
  // pass renderWorkoutHistory() ran while loading data (before any page was
  // switched to) measured nothing — ResizeObserver doesn't reliably catch an
  // ancestor's display:none→flex transition, so re-run it explicitly now that
  // activatePage() above has made the page's real height measurable.
  if (name === 'workout') fitWorkoutHistoryRows();
}

// Pure DOM page-switch: shows the right .page div and highlights the nav item.
// Called by showPage (which also handles charts/storage) and by initApp (no chart refresh needed yet).
function activatePage(name) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item, .bottom-nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('page-' + name).classList.add('active');
  document.querySelectorAll(`.nav-item[data-page="${name}"], .bottom-nav-item[data-page="${name}"]`)
    .forEach(n => n.classList.add('active'));
}

// ─────────────────────────────────────────────────────────────────────────────
// DATA LOADING
// All five tables are fetched in parallel on init and cached locally.
// ─────────────────────────────────────────────────────────────────────────────

// Fetches all data from Supabase, marks today's chips complete, and triggers
// the initial UI render
async function loadData() {
  OBSOLETE_STORAGE_KEYS.forEach(k => localStorage.removeItem(k));

  // Fetches one table's rows for this user, logging how long it took
  const fetchTable = (table, orderBy) => {
    const query = db.from(table).select('*').eq('user_id', currentUser.id);
    return timed(table, orderBy ? query.order(orderBy) : query);
  };
  const [weightsRes, sleepsRes, workoutsRes, customExRes, psychRes, socialRes, prepRes, dietRes] = await Promise.all([
    fetchTable('weight_logs', 'timestamp'),
    fetchTable('sleep_logs', 'timestamp'),
    fetchTable('workout_logs'),
    fetchTable('custom_exercises'),
    fetchTable('psych_logs', 'timestamp'),
    fetchTable('social_logs'),
    fetchTable('prep_logs', 'timestamp'),
    fetchTable('diet_logs', 'timestamp'),
  ]);
  logLoadTime('data fetched');

  weightData = weightsRes.data || [];
  sleepData  = sleepsRes.data  || [];
  psychData  = psychRes.data   || [];
  socialData = socialRes.data  || [];
  prepData   = prepRes.data    || [];
  dietData   = dietRes.data    || [];

  workoutLogs = workoutsRes.data || [];

  // Cache custom exercise definitions locally (used by the add-exercise form)
  const customList = (customExRes.data || []).map(e => ({
    name: e.name, isLift: e.is_lift, isRun: e.is_run
  }));
  localStorage.setItem('customExercises', JSON.stringify(customList));

  // Mark nav chips as complete for activities already logged today
  const today = getToday();

  if (weightData.some(e => e.date === today)) {
    const chip = document.getElementById('weightChip');
    if (!chip.classList.contains('completed')) toggleTask(chip);
  }
  // Sleep tracking removed from Home tab (kept for possible re-add)
  // if (sleepData.some(e => e.date === today)) {
  //   const chip = document.getElementById('sleepChip');
  //   if (!chip.classList.contains('completed')) toggleTask(chip);
  // }
  if (sleepData.some(e => e.date === today && e.rested != null)) {
    const chip = document.getElementById('restedChip');
    if (!chip.classList.contains('completed')) toggleTask(chip);
  }
  updatePrepCard();
  updateReleaseCard();
  updateDietCard();

  // Codes, Meditation and Signals hidden from Home (kept for possible re-add)
  // // Codes is stored only in localStorage (no Supabase table)
  // checkChipState('codesChip', 'codesLoggedDate');
  //
  // updateMeditationCard();
  // updateSignalsChipState();

  const todaySocial = socialData.find(e => e.date === today);
  if (todaySocial && SOCIAL_CATEGORIES.some(cat => todaySocial[cat] > 0)) {
    const chip = document.getElementById('socialChip');
    if (chip && !chip.classList.contains('completed')) toggleTask(chip);
  }

  // Workout is only scheduled on Mon/Wed/Fri, so its task-dot only shows those days
  if (!['Mon', 'Wed', 'Fri'].includes(getDay())) {
    document.getElementById('workoutChip').classList.add('no-task-today');
    document.querySelector('.bottom-nav-item[data-page="workout"]').classList.add('no-task-today');
  }
  if (workoutLogs.some(e => e.date === today && !isUnfinishedWorkout(e))) {
    const chip = document.getElementById('workoutChip');
    if (!chip.classList.contains('completed')) toggleTask(chip);
  }

  populateExerciseSelect();
  renderWorkoutHistory();
  // The picker rendered before data loaded; redo it so its exercise counts
  // reflect each plan's last session
  if (document.getElementById('page-workout').classList.contains('workout-selecting')) renderWorkoutSelector();
  // getQuote(); // Quote card hidden from Home (kept for possible re-add)
  updateSocialUI();
  updateUI();

  document.getElementById('loadingOverlay').classList.add('hidden');
  document.getElementById('mainContent').classList.add('loaded');
  logLoadTime('rendered');
}

// Device tables are only shown on the (currently hidden) Device tab, so they're
// fetched on its first visit instead of delaying every app load. Read-only:
// populated by the separate HealthyPi Move sync tool, not by this app.
let deviceDataLoaded = null;
function loadDeviceData() {
  deviceDataLoaded ??= Promise.all([
    db.from('device_activity_logs').select('*').eq('user_id', currentUser.id).order('date_ts'),
    db.from('device_vitals_logs').select('*').eq('user_id', currentUser.id).order('date_ts'),
  ]).then(([activityRes, vitalsRes]) => {
    deviceActivityData = activityRes.data || [];
    deviceVitalsData   = vitalsRes.data   || [];
  });
  return deviceDataLoaded;
}

// Startup timing, visible in the browser console as "[load] …" lines.
// Times are ms since the page started loading.
function logLoadTime(step) {
  console.info(`[load] ${step}: ${Math.round(performance.now())}ms`);
}
function timed(label, promise) {
  const start = performance.now();
  return Promise.resolve(promise).then(res => {
    console.info(`[load]   ${label}: ${Math.round(performance.now() - start)}ms, ${res?.data?.length ?? 0} rows`);
    return res;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// LOGGING  (weight, sleep, psych/signals)
// Each logger upserts to Supabase, updates the in-memory array, clears the
// input, marks the chip complete, and refreshes the UI.
// ─────────────────────────────────────────────────────────────────────────────

async function logWeight() {
  const input  = document.getElementById('weightInput');
  const weight = parseFloat(input.value);
  if (!weight || weight <= 100 || weight >= 250) return;

  const today = getToday();
  const entry = { date: today, weight, timestamp: Date.now() };

  await db.from('weight_logs').upsert(
    { user_id: currentUser.id, ...entry },
    { onConflict: 'user_id,date' } // one entry per day per user
  );

  // Update the in-memory array (replace today's entry if it exists)
  weightData = weightData.filter(e => e.date !== today);
  weightData.push(entry);
  weightData.sort((a, b) => a.timestamp - b.timestamp);

  input.value = '';
  const chip = document.getElementById('weightChip');
  if (!chip.classList.contains('completed')) toggleTask(chip);
  updateUI();
}

// Sleep tracking removed from Home tab (kept for possible re-add)
// async function logSleep() {
//   const hoursInput      = document.getElementById('sleepHoursInput');
//   const timeInBedInput  = document.getElementById('sleepTimeInBedInput');
//   const restedInput     = document.getElementById('sleepRestedInput');
//   const hours      = parseFloat(hoursInput.value);
//   const timeInBed  = parseFloat(timeInBedInput.value);
//   const rested     = parseFloat(restedInput.value);
//   if (!hours || hours < 0 || hours > 24) return;
//
//   const today = getToday();
//   const entry = { date: today, hours, time_in_bed: timeInBed || null, rested, timestamp: Date.now() };
//
//   await db.from('sleep_logs').upsert(
//     { user_id: currentUser.id, ...entry },
//     { onConflict: 'user_id,date' }
//   );
//
//   sleepData = sleepData.filter(e => e.date !== today);
//   sleepData.push(entry);
//   sleepData.sort((a, b) => a.timestamp - b.timestamp);
//
//   hoursInput.value     = '';
//   timeInBedInput.value = '';
//   restedInput.value    = '';
//   const chip = document.getElementById('sleepChip');
//   if (!chip.classList.contains('completed')) toggleTask(chip);
//   updateUI();
// }

// Sleep: logs only restedness on waking (0-10). Upserts today's sleep_logs row,
// keeping any hours/time-in-bed already stored for today.
async function logRested() {
  const input  = document.getElementById('restedInput');
  const rested = parseFloat(input.value);
  if (isNaN(rested) || rested < 0 || rested > 10) return;

  const today    = getToday();
  const existing = sleepData.find(e => e.date === today) || {};
  const entry = {
    date: today,
    hours: existing.hours ?? null,
    time_in_bed: existing.time_in_bed ?? null,
    rested,
    timestamp: existing.timestamp || Date.now()
  };

  await db.from('sleep_logs').upsert(
    { user_id: currentUser.id, ...entry },
    { onConflict: 'user_id,date' }
  );

  sleepData = sleepData.filter(e => e.date !== today);
  sleepData.push(entry);
  sleepData.sort((a, b) => a.timestamp - b.timestamp);

  input.value = '';
  const chip = document.getElementById('restedChip');
  if (!chip.classList.contains('completed')) toggleTask(chip);
  updateUI();
}

// Interview prep: the input holds today's TOTAL hours (prefilled with what's
// already logged), so re-logging later in the day overwrites rather than adds.
async function logPrep() {
  const input = document.getElementById('prepInput');
  const hours = parseFloat(input.value);
  if (isNaN(hours) || hours < 0 || hours > 24) return;

  const today = getToday();
  const entry = { date: today, hours, timestamp: Date.now() };

  await db.from('prep_logs').upsert(
    { user_id: currentUser.id, ...entry },
    { onConflict: 'user_id,date' }
  );

  prepData = prepData.filter(e => e.date !== today);
  prepData.push(entry);
  prepData.sort((a, b) => a.timestamp - b.timestamp);

  updatePrepCard();
  updateUI();
}

// Release: a standalone Home card (split out of the hidden Signals card) that
// logs only psych_logs.released for today. The upsert sends just that column,
// so any confidence/stress/low already logged today is left untouched. The
// card collapses once logged; tap it to reopen and change today's answer.
function toggleReleaseSwitch() {
  const btn = document.getElementById('releaseSwitch');
  const nowActive = !btn.classList.contains('active');
  btn.classList.toggle('active', nowActive);
  btn.classList.toggle('inactive', !nowActive);
}

async function logRelease() {
  const released = document.getElementById('releaseSwitch').classList.contains('active');
  const today = getToday();
  const timestamp = Date.now();

  const { error } = await db.from('psych_logs').upsert(
    { user_id: currentUser.id, date: today, released, timestamp },
    { onConflict: 'user_id,date' }
  );
  if (error) { console.error('logRelease failed', error); alert('Could not log release: ' + error.message); return; }

  const existing = psychData.find(e => e.date === today) || {};
  psychData = psychData.filter(e => e.date !== today);
  psychData.push({ ...existing, date: today, released, timestamp });
  psychData.sort((a, b) => a.timestamp - b.timestamp);

  updateReleaseCard();
  updateUI();
}

// Diet: which calorie category YESTERDAY fell into — under budget (losing),
// between budget and maintenance (maintaining), or over maintenance (gaining).
// Logged for yesterday because a day's eating isn't known until it's over, so
// the dot lands on the day it describes. Tapping a category logs it
// immediately; the card then collapses — tap it to reopen and change the
// answer, with the logged choice highlighted.
const DIET_CATEGORIES = ['losing', 'maintaining', 'gaining'];
const DIET_LABELS = { losing: 'Losing', maintaining: 'Maintaining', gaining: 'Gaining' };

async function logDiet(category) {
  if (!DIET_CATEGORIES.includes(category)) return;
  const day = getYesterday();
  // timestamp orders dietData; keep it inside the logged day so a late log
  // doesn't sort yesterday's entry after a later day's
  const ts = new Date(day); ts.setHours(12, 0, 0, 0);
  const entry = { date: day, category, timestamp: ts.getTime() };

  const { error } = await db.from('diet_logs').upsert(
    { user_id: currentUser.id, ...entry },
    { onConflict: 'user_id,date' }
  );
  if (error) { console.error('logDiet failed', error); alert('Could not log diet: ' + error.message); return; }

  dietData = dietData.filter(e => e.date !== day);
  dietData.push(entry);
  dietData.sort((a, b) => a.timestamp - b.timestamp);

  updateDietCard();
  updateUI();
}

function updateDietCard() {
  const chip  = document.getElementById('dietChip');
  if (!chip) return;
  const entry = dietData.find(e => e.date === getYesterday());
  chip.querySelectorAll('.diet-opt').forEach(btn =>
    btn.classList.toggle('selected', !!entry && btn.dataset.cat === entry.category));
  if (chip.classList.contains('completed') !== !!entry) toggleTask(chip);
}

// Data page Diet card: a candlestick-style bar per calendar day, oriented like
// the scale — gaining is a bar UP from zero, losing a bar DOWN, maintaining a
// flat bar on zero. Readable in grayscale (the phone is set to it): gaining is
// a solid bar with an up arrow above it, losing a hollow outlined bar with a
// down arrow below it, maintaining a flat bar with a dash icon. Colors are only
// a secondary cue. Unlogged days are left blank. Header stats count each
// category over the selected period.
const DIET_BARS = {
  // glyph = Material Icons codepoint: arrow_upward / remove / arrow_downward
  gaining:     { range: [0, 1],        fill: '#FF6B6B',     border: '#FF6B6B', glyph: '\ue5d8' },
  maintaining: { range: [-0.08, 0.08], fill: '#BBBBBB',     border: '#BBBBBB', glyph: '\ue15b' },
  losing:      { range: [-1, 0],       fill: 'transparent', border: '#34C759', glyph: '\ue5db' }
};

// Draws each day's arrow/dash icon just past the end of its bar (above a
// gaining bar, below a losing bar, above the flat maintaining bar).
const dietIconPlugin = {
  id: 'dietIcons',
  afterDatasetsDraw(chart) {
    const cats = chart.options.plugins.dietIcons?.cats || [];
    const meta = chart.getDatasetMeta(0);
    const ctx = chart.ctx;
    meta.data.forEach((bar, i) => {
      const cfg = DIET_BARS[cats[i]];
      if (!cfg) return;
      const { x, y, base, width } = bar.getProps(['x', 'y', 'base', 'width'], true);
      const size = Math.max(9, Math.min(16, width + 4));
      const top = Math.min(y, base), bottom = Math.max(y, base);
      const iy = cats[i] === 'losing' ? bottom + size / 2 + 2 : top - size / 2 - 2;
      ctx.save();
      ctx.font = `${size}px "Material Icons"`;
      ctx.fillStyle = cfg.border;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cfg.glyph, x, iy);
      ctx.restore();
    });
  }
};

function setDietPeriod(days, btn) {
  dietPeriodDays = days;
  document.querySelectorAll('.diet-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateDietChart();
}

function updateDietChart() {
  if (dietChart) { dietChart.destroy(); dietChart = null; }
  const canvas = document.getElementById('dietChart');
  if (!canvas) return;

  // Same locale-independent day keying as updatePrepChart
  const dayKey = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const byDay = new Map();
  let first = null;
  dietData.forEach(row => {
    const d = new Date(row.date);
    if (isNaN(d) || !DIET_BARS[row.category]) return;
    byDay.set(dayKey(d), row.category);
    if (!first || d < first) first = d;
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const sinceFirst = first ? Math.round((today - first) / 86400000) + 1 : 7;
  const days = Math.max(1, dietPeriodDays || sinceFirst);

  const labels = [], bars = [], fills = [], borders = [], cats = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const cat = byDay.get(dayKey(d)) || null;
    labels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
    cats.push(cat);
    bars.push(cat ? DIET_BARS[cat].range : null);
    fills.push(cat ? DIET_BARS[cat].fill : 'transparent');
    borders.push(cat ? DIET_BARS[cat].border : 'transparent');
  }

  DIET_CATEGORIES.forEach(cat => {
    const el = document.getElementById('diet' + DIET_LABELS[cat] + 'Stat');
    if (el) el.textContent = byDay.size ? cats.filter(c => c === cat).length : '--';
  });

  const tick = { color: 'rgba(255,255,255,0.45)', font: { size: 10 } };
  const grid = { color: 'rgba(255,255,255,0.06)' };

  dietChart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Diet', data: bars,
        backgroundColor: fills, borderColor: borders, borderWidth: 2,
        borderRadius: 3, borderSkipped: false, barPercentage: 0.7, categoryPercentage: 0.9
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        dietIcons: { cats },
        tooltip: { callbacks: { label: ctx => DIET_LABELS[cats[ctx.dataIndex]] || 'Not logged' } }
      },
      scales: {
        x: { ticks: { ...tick, maxRotation: 45 }, grid: { display: false } },
        y: {
          min: -1.5, max: 1.5,
          // pin ticks to the three category levels (min/max leave icon room)
          afterBuildTicks: axis => { axis.ticks = [-1, 0, 1].map(value => ({ value })); },
          grid: { color: ctx => ctx.tick.value === 0 ? 'rgba(255,255,255,0.35)' : grid.color },
          ticks: {
            ...tick,
            stepSize: 1,
            callback: v => v === 1 ? 'Gain' : v === 0 ? 'Maint' : v === -1 ? 'Loss' : ''
          }
        }
      }
    },
    plugins: [dietIconPlugin]
  });
}

function updateReleaseCard() {
  const chip  = document.getElementById('releaseChip');
  const entry = psychData.find(e => e.date === getToday());
  const on    = !!entry && !!entry.released;
  const sw    = document.getElementById('releaseSwitch');
  sw.classList.toggle('active', on);
  sw.classList.toggle('inactive', !on);
  const done = !!entry && entry.released != null;
  if (chip.classList.contains('completed') !== done) toggleTask(chip);
}

// Prep card collapses once logged like the others; tapping it reopens the
// input (see expandHomeLogCard), prefilled with today's total.
function updatePrepCard() {
  const chip  = document.getElementById('prepChip');
  const entry = prepData.find(e => e.date === getToday());
  document.getElementById('prepInput').value = entry ? entry.hours : '';
  const done = !!entry && entry.hours > 0;
  if (chip.classList.contains('completed') !== done) toggleTask(chip);
}

// ─────────────────────────────────────────────────────────────────────────────
// CHIP / TASK STATE
// Nav items (Workout, Social) and home log cards (Weight, Sleep, Codes, Signals,
// Meditation) both double as completion chips. toggleTask() flips the completed
// class, which syncs the matching bottom-nav dot (nav items) and, for home log
// cards, sinks the card to the bottom of #page-home .home-log-list via CSS order.
// ─────────────────────────────────────────────────────────────────────────────

// If localStorage records that this chip was already logged today, mark it complete
function checkChipState(chipId, storageKey) {
  if (localStorage.getItem(storageKey) === getToday()) {
    toggleTask(document.getElementById(chipId));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DATE UTILITIES
// Dates are stored as locale strings (e.g. "5/21/2026") to match Supabase date columns.
// ─────────────────────────────────────────────────────────────────────────────

function getToday() {
  return new Date().toLocaleDateString();
}

function getYesterday() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toLocaleDateString();
}

function getDay() {
  return new Date().toLocaleDateString('en-US', { weekday: 'short' });
}

// Returns an array of the last 30 days as locale strings, oldest first
function getLast30Days() {
  return Array.from({ length: 30 }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - (29 - i));
    return date.toLocaleDateString();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// UI REFRESH
// updateUI is called after any data change. It only redraws the chart for the
// currently visible page to avoid wasted work.
// ─────────────────────────────────────────────────────────────────────────────

function updateUI() {
  // Any log collapses a reopened (.editing) home card back down
  document.querySelectorAll('#page-home .home-log-card.editing')
    .forEach(c => c.classList.remove('editing'));
  updateStats();
  // updateStreaks(); // streaks replaced by KPIs on Home (kept for possible re-add)
  updateKpis();
  renderPageCharts(document.querySelector('.page.active')?.id?.replace('page-', ''));
}

// Chart.js + zoom plugins load with `defer` so they don't hold up sign-in and
// data loading (Home has no charts). Deferred scripts have always run by
// DOMContentLoaded, so chart rendering waits for that if it hasn't fired yet.
const chartLibsReady = document.readyState === 'loading'
  ? new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
  : Promise.resolve();

async function renderPageCharts(page) {
  if (!['data', 'social', 'device'].includes(page)) return;
  await chartLibsReady;
  if (page === 'data') { updateWeightChart(); updateSleepChart(); updatePrepChart(); updateSocialChart(); renderReleaseDots(); updateDietChart(); /* updateSignalsChart(); updateExerciseChart(); */ }
  else if (page === 'social') updateSocialChart();
  else if (page === 'device') updateDeviceCharts();
}

// Updates the two weight stat boxes. Uses the same period slice as the chart so
// "Change Since Beginning" reflects the start of the currently selected time frame.
function updateStats() {
  const sliced = weightPeriodDays === 0 ? weightData : weightData.slice(-weightPeriodDays);

  const recentWeights = weightData.slice(-7);
  const avgWeight = recentWeights.length > 0
    ? (recentWeights.reduce((sum, e) => sum + e.weight, 0) / recentWeights.length).toFixed(1)
    : null;

  const weightChange = sliced.length > 0 && avgWeight
    ? (avgWeight - sliced[0].weight).toFixed(1)
    : null;

  document.getElementById('weightChange').textContent =
    weightChange ? `${weightChange > 0 ? '+' : ''}${weightChange} lbs` : '--';
  document.getElementById('avgWeight').textContent =
    avgWeight ? `${avgWeight} lbs` : '--';
}

function setWeightPeriod(days, btn) {
  weightPeriodDays = days;
  document.querySelectorAll('.weight-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateWeightChart();
  updateStats();
}

function setDeviceHrRange(range, btn) {
  deviceHrRange = range;
  document.querySelectorAll('.hr-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateDeviceHrChart();
}

function setDeviceSkinTempRange(range, btn) {
  deviceSkinTempRange = range;
  document.querySelectorAll('.skin-temp-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateDeviceSkinTempChart();
}

function setSleepPeriod(days, btn) {
  sleepPeriodDays = days;
  document.querySelectorAll('.sleep-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateSleepChart();
}

function setExercisePeriod(days, btn) {
  exercisePeriodDays = days;
  document.querySelectorAll('.exercise-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateExerciseChart();
}

function toggleExerciseLine(key, btn) {
  exerciseLineToggles[key] = !exerciseLineToggles[key];
  btn.classList.toggle('active', exerciseLineToggles[key]);
  updateExerciseChart();
}

// The two toggleable lines mean different things depending on exercise type
// (reps/weight for lifts, distance/time for runs), so the row is rebuilt with
// the right labels on every render instead of being static HTML like Sleep's.
// Bodyweight exercises have only one line (nothing to toggle), so the filter
// button hides entirely rather than offering a toggle that could zero out the
// only line on the chart.
function renderExerciseToggleRow(exerciseInfo) {
  const row = document.getElementById('exerciseToggleRow');
  const btn = document.getElementById('exerciseFilterBtn');
  if (!row || !btn) return;

  if (!exerciseInfo?.isRun && !exerciseInfo?.isLift) {
    row.innerHTML = '';
    row.classList.remove('open');
    btn.style.display = 'none';
    return;
  }

  btn.style.display = '';
  const label1 = exerciseInfo.isRun ? 'Distance' : 'Total Reps';
  const label2 = exerciseInfo.isRun ? 'Time' : 'Avg Weight';
  row.innerHTML = `
    <button class="sleep-toggle-btn${exerciseLineToggles.value1 ? ' active' : ''}" onclick="toggleExerciseLine('value1', this)">
      <span class="sleep-toggle-dot" style="background:#0088FF"></span>${label1}
    </button>
    <button class="sleep-toggle-btn${exerciseLineToggles.value2 ? ' active' : ''}" onclick="toggleExerciseLine('value2', this)">
      <span class="sleep-toggle-dot" style="background:#34C759"></span>${label2}
    </button>
  `;
}

function toggleSleepLine(key, btn) {
  sleepLineToggles[key] = !sleepLineToggles[key];
  btn.classList.toggle('active', sleepLineToggles[key]);
  updateSleepChart();
}

function setSignalsPeriod(days, btn) {
  signalsPeriodDays = days;
  document.querySelectorAll('.signals-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateSignalsChart();
}

function toggleSignalLine(key, btn) {
  signalLineToggles[key] = !signalLineToggles[key];
  btn.classList.toggle('active', signalLineToggles[key]);
  updateSignalsChart();
}

// Mobile only: the line-toggle row (which lines a chart plots) is always
// visible on desktop, but doesn't fit on a phone screen — the "tune" button
// in the card header expands/collapses it in place instead of a modal.
function toggleChartFilterPanel(rowId) {
  document.getElementById(rowId).classList.toggle('open');
}

// ─────────────────────────────────────────────────────────────────────────────
// CHARTS
// Each chart function destroys any existing Chart.js instance before building
// a new one, so calling them repeatedly is safe.
// ─────────────────────────────────────────────────────────────────────────────

// Weight: line chart with actual weight + 7-day moving average overlay
// weightPeriodDays controls how many past days are shown (0 = all time)
function updateWeightChart() {
  if (weightChart) weightChart.destroy();

  const sliced = weightPeriodDays === 0 ? weightData : weightData.slice(-weightPeriodDays);
  const chartData = sliced.map(e => {
    const dateObj = new Date(e.date);

    return {
      x: e.date.split('/').slice(0, 2).join('/'),
      day: dateObj.toLocaleDateString('en-US', { weekday: 'short' }),
      y: e.weight
    };
  });

  if (chartData.length === 0) return;

  // 7-day moving average
  const windowSize = 7;
  const maData = chartData.map((d, i) => {
    const slice = chartData.slice(Math.max(0, i - windowSize + 1), i + 1);
    const avg = slice.reduce((sum, p) => sum + p.y, 0) / slice.length;
    return { x: d.x, day: d.day, y: parseFloat(avg.toFixed(1)) };
  });

  const ctx = document.getElementById('weightChart').getContext('2d');
  weightChart = new Chart(ctx, {
    type: 'line',
    data: {
      //labels: chartData.map(d => d.date),
      datasets: [
        {
          label: 'Weight (lbs)',
          data: chartData,
          borderColor: '#0088FF',
          backgroundColor: 'rgba(59, 130, 246, 0.25)',
          tension: 0.3,
          fill: true,
          pointRadius: 3
        },
        {
          label: '7-day avg',
          data: maData,
          borderColor: '#FF9500',
          backgroundColor: 'transparent',
          tension: 0.4,
          fill: false,
          pointRadius: 0,
          borderWidth: 2,
          borderDash: [5, 3]
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          labels: { color: '#FFFFFF', boxWidth: 20 }
        },
        tooltip: {
          callbacks: {
            title: (e) => {
              const d = e[0].raw;
              return ` ${d.day} ${d.x}`;
            },
            label: (context) => {
              const label = context.dataset.label === '7-day avg' ? ' 7-day avg' : ' Weight';
              return `${label}: ${context.raw.y} lbs`;
            }
          }
        }
      },
      scales: {
        y: {
          beginAtZero: false,
          ticks: { color: '#FFFFFF' },
          grid: { color: 'rgba(250,250,250,0.4)' }
        },
        x: {
          ticks: { color: '#FFFFFF' },
          grid: { color: 'rgba(250,250,250,0.4)' }
        }
      }
    }
  });
}

// Exercise progress chart — adapts its axes to the exercise type:
//   run      → dual-axis: distance (left) + time (right)
//   lift     → dual-axis: total reps (left) + avg weight (right)
//   bodyweight → single axis: total reps
function updateExerciseChart() {
  if (!document.getElementById('exerciseChart')) return; // Exercise chart hidden (kept for possible re-add)
  if (exerciseChart) exerciseChart.destroy();

  const selectedExercise = document.getElementById('exerciseSelect')?.value || 'pushups';

  // Find the exercise type
  const allExercises = getAllExercises();
  const exerciseInfo = allExercises.find(ex => ex.name.toLowerCase() === selectedExercise.toLowerCase());

  const chartData = workoutLogs
    .map(({ date, exercises: workout }) => {
      const exercise = workout.find(
        ex => ex.name.toLowerCase() === selectedExercise.toLowerCase()
      );

      if (!exercise) return null;

      const [month, day] = date.split('/');
      // workout_logs has no timestamp column (only the M/D/YYYY date string), so
      // fullDate is kept around purely to sort chronologically below
      const entry = { date: `${month}/${day}`, fullDate: new Date(date) };

      if (exerciseInfo?.isRun) {
        // For runs: distance and time
        entry.value1 = exercise.sets.reduce((sum, set) => sum + (set[0] || 0), 0);
        entry.value2 = exercise.sets.reduce((sum, set) => sum + (set[1] + (set[2] / 100) || 0), 0);
      } else if (exerciseInfo?.isLift) {
        // For lifts: reps and weight
        entry.value1 = exercise.sets.reduce((sum, set) => sum + (set[0] || 0), 0);
        const weightSets = exercise.sets.filter(set => set[1] != null);
        entry.value2 = weightSets.length > 0
          ? weightSets.reduce((sum, set) => sum + (set[1] || 0), 0) / weightSets.length
          : 0;
      } else {
        // For bodyweight: just reps
        entry.value1 = exercise.sets.reduce((sum, set) => sum + (set[0] || 0), 0);
        entry.value2 = null;
      }
      return entry;
    })
    .filter(Boolean)
    .sort((a, b) => a.fullDate - b.fullDate);

  const slicedData = exercisePeriodDays === 0 ? chartData : chartData.slice(-exercisePeriodDays);

  if (slicedData.length === 0) return;

  const ctx = document.getElementById('exerciseChart').getContext('2d');
  renderExerciseToggleRow(exerciseInfo);

  const datasets = [];
  const scales = {
    x: {
      ticks: { color: '#FFFFFF' },
      grid: { color: 'rgba(250,250,250,0.4)' }
    }
  };

  if (exerciseInfo?.isRun) {
    // Distance and Time
    if (exerciseLineToggles.value1) {
      datasets.push({
        label: 'Distance (miles)',
        data: slicedData.map(d => d.value1),
        borderColor: '#0088FF',
        backgroundColor: 'rgba(0, 136, 255, 0.2)',
        tension: 0.3,
        fill: true,
        yAxisID: 'y1'
      });
      scales.y1 = {
        type: 'linear',
        position: 'left',
        beginAtZero: true,
        ticks: { color: '#0088FF' },
        grid: { color: 'rgba(250,250,250,0.4)' },
        title: { display: true, text: 'Distance (miles)', color: '#0088FF' }
      };
    }
    if (exerciseLineToggles.value2) {
      datasets.push({
        label: 'Time (min.sec)',
        data: slicedData.map(d => d.value2),
        borderColor: '#34C759',
        backgroundColor: 'rgba(52, 199, 89, 0.2)',
        tension: 0.3,
        fill: true,
        yAxisID: 'y2'
      });
      scales.y2 = {
        type: 'linear',
        position: 'right',
        min: 0,
        max: Math.max(...slicedData.map(d => d.value2)) * 1.2,
        ticks: { color: '#34C759' },
        grid: { display: false },
        title: { display: true, text: 'Time (min.sec)', color: '#34C759' }
      };
    }
  } else if (exerciseInfo?.isLift) {
    // Reps and Weight
    if (exerciseLineToggles.value1) {
      datasets.push({
        label: 'Total Reps',
        data: slicedData.map(d => d.value1),
        borderColor: '#0088FF',
        backgroundColor: 'rgba(0, 136, 255, 0.2)',
        tension: 0.3,
        fill: true,
        yAxisID: 'y1'
      });
      scales.y1 = {
        type: 'linear',
        position: 'left',
        beginAtZero: true,
        ticks: { color: '#0088FF' },
        grid: { color: 'rgba(250,250,250,0.4)' },
        title: { display: true, text: 'Total Reps', color: '#0088FF' }
      };
    }
    if (exerciseLineToggles.value2) {
      datasets.push({
        label: 'Avg Weight (lbs)',
        data: slicedData.map(d => d.value2),
        borderColor: '#34C759',
        backgroundColor: 'rgba(52, 199, 89, 0.2)',
        tension: 0.3,
        fill: true,
        yAxisID: 'y2'
      });
      scales.y2 = {
        type: 'linear',
        position: 'right',
        min: 0,
        max: Math.max(...slicedData.map(d => d.value2)) * 1.2,
        ticks: { color: '#34C759' },
        grid: { display: false },
        title: { display: true, text: 'Avg Weight (lbs)', color: '#34C759' }
      };
    }
  } else {
    // Bodyweight only - single axis, no toggle (renderExerciseToggleRow hides the button)
    datasets.push({
      label: 'Total Reps',
      data: slicedData.map(d => d.value1),
      borderColor: '#0088FF',
      backgroundColor: 'rgba(0, 136, 255, 0.2)',
      tension: 0.3,
      fill: true
    });
    scales.y = {
      beginAtZero: true,
      ticks: { color: '#c4cad4' },
      grid: { color: 'rgba(250,250,250,0.4)' }
    };
  }

  exerciseChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: slicedData.map(d => d.date),
      datasets: datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: exerciseInfo?.isRun || exerciseInfo?.isLift,
          labels: { color: '#c4cad4' }
        }
      },
      scales: scales
    }
  });
}

// Sleep: multi-axis chart — hours slept + time in bed (left, hours), restedness
// score (right, 1-10), and sleep efficiency % (right, 0-100 — the CBT-I ratio of
// hours slept to time in bed), each with a 7-day moving average overlay
function updateSleepChart() {
  if (sleepChart) sleepChart.destroy();

  const chartData = sleepData.slice(-sleepPeriodDays).map(e => {
    const dateObj = new Date(e.date);
    const timeInBed = e.time_in_bed;
    const efficiency = (e.hours != null && timeInBed)
      ? parseFloat(((e.hours / timeInBed) * 100).toFixed(1))
      : null;

    return {
      x: e.date.split('/').slice(0, 2).join('/'),
      day: dateObj.toLocaleDateString('en-US', { weekday: 'short' }),
      y: e.hours,
      z: e.rested,
      w: timeInBed,
      v: efficiency
    };
  });

  if (chartData.length === 0) return;

  // 7-day moving averages (filter nulls so absent values don't drag the average toward 0)
  const windowSize = 7;
  const movingAverage = key => chartData.map((_, i) => {
    const slice = chartData.slice(Math.max(0, i - windowSize + 1), i + 1).filter(p => p[key] != null);
    if (!slice.length) return null;
    return parseFloat((slice.reduce((s, p) => s + p[key], 0) / slice.length).toFixed(2));
  });
  const maHours      = movingAverage('y');
  const maRested     = movingAverage('z');
  const maTimeInBed  = movingAverage('w');
  const maEfficiency = movingAverage('v');

  const hasRestedData     = chartData.some(d => d.z != null);
  const hasTimeInBedData  = chartData.some(d => d.w != null);
  const hasEfficiencyData = chartData.some(d => d.v != null);

  const ctx = document.getElementById('sleepChart').getContext('2d');
  const datasets = [];
  const scales = {
    x: {
      ticks: { color: '#FFFFFF' },
      grid: { color: 'rgba(250,250,250,0.4)' }
    }
  };

  // Fills rendered first (underneath), trend lines last (on top)
  if (sleepLineToggles.hours) {
    datasets.push({
      label: 'Hours Slept',
      data: chartData.map(d => d.y),
      borderColor: '#0088FF',
      backgroundColor: 'rgba(0, 136, 255, 0.2)',
      tension: 0.3,
      fill: true,
      yAxisID: 'y1'
    });
  }
  if (hasTimeInBedData && sleepLineToggles.timeInBed) {
    datasets.push({
      label: 'Time in Bed',
      data: chartData.map(d => d.w),
      borderColor: '#5E5CE6',
      backgroundColor: 'rgba(94, 92, 230, 0.15)',
      tension: 0.3,
      fill: true,
      yAxisID: 'y1'
    });
  }
  if (hasRestedData && sleepLineToggles.rested) {
    datasets.push({
      label: 'Restedness Score',
      data: chartData.map(d => d.z),
      borderColor: '#34C759',
      backgroundColor: 'rgba(52, 199, 89, 0.2)',
      tension: 0.3,
      fill: true,
      yAxisID: 'y2'
    });
  }
  if (hasEfficiencyData && sleepLineToggles.efficiency) {
    datasets.push({
      label: 'Sleep Efficiency %',
      data: chartData.map(d => d.v),
      borderColor: '#64D2FF',
      backgroundColor: 'rgba(100, 210, 255, 0.15)',
      tension: 0.3,
      fill: true,
      yAxisID: 'y3'
    });
  }
  if (sleepLineToggles.hoursAvg) {
    datasets.push({
      label: 'Hours (7-day avg)',
      data: maHours,
      borderColor: '#FF9500',
      backgroundColor: 'transparent',
      tension: 0.4,
      fill: false,
      pointRadius: 0,
      borderWidth: 3,
      borderDash: [6, 4],
      segment: { borderDash: () => [6, 4] },
      clip: false,
      yAxisID: 'y1'
    });
  }
  if (hasRestedData && sleepLineToggles.restedAvg) {
    datasets.push({
      label: 'Restedness (7-day avg)',
      data: maRested,
      borderColor: '#FFD60A',
      backgroundColor: 'transparent',
      tension: 0.4,
      fill: false,
      pointRadius: 0,
      borderWidth: 3,
      borderDash: [6, 4],
      segment: { borderDash: () => [6, 4] },
      clip: false,
      yAxisID: 'y2'
    });
  }
  if (hasTimeInBedData && sleepLineToggles.timeInBedAvg) {
    datasets.push({
      label: 'Time in Bed (7-day avg)',
      data: maTimeInBed,
      borderColor: '#BF5AF2',
      backgroundColor: 'transparent',
      tension: 0.4,
      fill: false,
      pointRadius: 0,
      borderWidth: 3,
      borderDash: [6, 4],
      segment: { borderDash: () => [6, 4] },
      clip: false,
      yAxisID: 'y1'
    });
  }
  if (hasEfficiencyData && sleepLineToggles.efficiencyAvg) {
    datasets.push({
      label: 'Efficiency (7-day avg)',
      data: maEfficiency,
      borderColor: '#30B0C7',
      backgroundColor: 'transparent',
      tension: 0.4,
      fill: false,
      pointRadius: 0,
      borderWidth: 3,
      borderDash: [6, 4],
      segment: { borderDash: () => [6, 4] },
      clip: false,
      yAxisID: 'y3'
    });
  }
  const isMobile = window.innerWidth <= 768;

  scales.y1 = {
    type: 'linear',
    position: 'left',
    beginAtZero: true,
    ticks: { color: '#0088FF', display: !isMobile },
    grid: { color: 'rgba(250,250,250,0.4)' },
    title: { display: false }
  };
  if (hasRestedData && (sleepLineToggles.rested || sleepLineToggles.restedAvg)) {
    scales.y2 = {
      type: 'linear',
      position: 'right',
      ticks: { color: '#34C759', display: !isMobile },
      grid: { display: false },
      title: { display: false }
    };
  }
  if (hasEfficiencyData && (sleepLineToggles.efficiency || sleepLineToggles.efficiencyAvg)) {
    scales.y3 = {
      type: 'linear',
      position: 'right',
      min: 0,
      max: 100,
      ticks: { color: '#64D2FF', display: !isMobile },
      grid: { display: false },
      title: { display: false }
    };
  }
  if (isMobile) {
    scales.x.ticks = { ...scales.x.ticks, display: false };
  }

  sleepChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: chartData.map(d => d.x),
      datasets: datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: !isMobile, labels: { color: '#c4cad4' } }
      },
      scales: scales
    }
  });
}

// Logs the psychological signals (confidence, stress, low mood, release/sick toggles)
async function logPsych() {
  const confidence = parseInt(document.getElementById('psychConfidence').value);
  const stress     = parseInt(document.getElementById('psychStress').value);
  const low        = parseInt(document.getElementById('psychLow').value);
  const released   = document.getElementById('psychRelease').classList.contains('active');
  const sick       = document.getElementById('psychSick').classList.contains('active');

  const today = getToday();
  const entry = { date: today, confidence, stress, low, released, sick, timestamp: Date.now() };

  await db.from('psych_logs').upsert(
    { user_id: currentUser.id, ...entry },
    { onConflict: 'user_id,date' }
  );

  psychData = psychData.filter(e => e.date !== today);
  psychData.push(entry);
  psychData.sort((a, b) => a.timestamp - b.timestamp);

  updateSignalsChipState();
  updateUI();
}

// Meditation: an icon in the Home icons row (shared with Codes), separate from
// the psych-log form. Marking it done today toggles it to "completed" (same
// chip pattern as the other home log cards/icons).
function logMeditation() {
  const today = getToday();
  localStorage.setItem('meditationLoggedDate', today);
  const dates = getMeditationDates();
  if (!dates.includes(today)) {
    dates.push(today);
    localStorage.setItem('meditationDates', JSON.stringify(dates));
  }
  updateMeditationCard();
  updateStreaks();
}

function updateMeditationCard() {
  const card = document.getElementById('meditationCard');
  if (!card) return;
  const done = localStorage.getItem('meditationLoggedDate') === getToday();
  if (card.classList.contains('completed') !== done) toggleTask(card);
  syncHomeIconsRow();
}

// All dates the user has ever meditated on, used to compute the home page streak
function getMeditationDates() {
  return JSON.parse(localStorage.getItem('meditationDates') || '[]');
}

// Signals chip completes once today's psych log (confidence/stress/low) is
// logged; it un-completes if it isn't (e.g. on a fresh day).
function updateSignalsChipState() {
  const chip = document.getElementById('signalsChip');
  const today = getToday();
  const psychDone = psychData.some(e => e.date === today);
  if (chip.classList.contains('completed') !== psychDone) toggleTask(chip);
}

// Toggles the "Released yesterday?" switch between Yes/No
function togglePsychRelease() {
  const btn = document.getElementById('psychRelease');
  const nowActive = !btn.classList.contains('active');
  btn.classList.toggle('active', nowActive);
  btn.classList.toggle('inactive', !nowActive);
}

// Toggles the "Sick yesterday?" switch between Yes/No
function togglePsychSick() {
  const btn = document.getElementById('psychSick');
  const nowActive = !btn.classList.contains('active');
  btn.classList.toggle('active', nowActive);
  btn.classList.toggle('inactive', !nowActive);
}

// Signals: a line chart for confidence/stress/low with 7-day MAs, plus a
// left-to-right row of release-day dots (see renderReleaseDots)
function updateSignalsChart() {
  if (!document.getElementById('signalsChart')) return; // Signals chart hidden (kept for possible re-add)
  if (signalsChart) signalsChart.destroy();

  const chartData = psychData.slice(-signalsPeriodDays).map(e => ({
    x: e.date.split('/').slice(0, 2).join('/'),
    confidence: e.confidence,
    stress: e.stress,
    low: e.low,
    released: e.released ? 1 : 0
  }));

  if (chartData.length === 0) return;

  const labels = chartData.map(d => d.x);
  const scales = {
    x: { ticks: { color: '#FFFFFF' }, grid: { color: 'rgba(250,250,250,0.4)' } },
    y: {
      min: 1, max: 10,
      ticks: { color: '#c4cad4', stepSize: 1 },
      grid: { color: 'rgba(250,250,250,0.4)' }
    }
  };

  // 7-day moving averages
  const maWindow = 7;
  function movingAvg(key) {
    return chartData.map((d, i) => {
      const slice = chartData.slice(Math.max(0, i - maWindow + 1), i + 1);
      return parseFloat((slice.reduce((s, p) => s + p[key], 0) / slice.length).toFixed(1));
    });
  }
  const maConfi = movingAvg('confidence');
  const maStress = movingAvg('stress');
  const maLow = movingAvg('low');

  const datasets = [];
  if (signalLineToggles.confidence) {
    datasets.push({
      label: 'Confidence',
      data: chartData.map(d => d.confidence),
      borderColor: '#0088FF',
      backgroundColor: 'rgba(0,136,255,0.15)',
      tension: 0.3,
      fill: true
    });
    datasets.push({
      label: 'Confi MA',
      data: maConfi,
      borderColor: '#0088FF',
      borderDash: [5, 4],
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.3,
      fill: false
    });
  }
  if (signalLineToggles.stress) {
    datasets.push({
      label: 'Stress',
      data: chartData.map(d => d.stress),
      borderColor: '#FF6B6B',
      backgroundColor: 'rgba(255,107,107,0.15)',
      tension: 0.3,
      fill: true
    });
    datasets.push({
      label: 'Stress MA',
      data: maStress,
      borderColor: '#FF6B6B',
      borderDash: [5, 4],
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.3,
      fill: false
    });
  }
  if (signalLineToggles.low) {
    datasets.push({
      label: 'Low',
      data: chartData.map(d => d.low),
      borderColor: '#A78BFA',
      backgroundColor: 'rgba(167,139,250,0.15)',
      tension: 0.3,
      fill: true
    });
    datasets.push({
      label: 'Low MA',
      data: maLow,
      borderColor: '#A78BFA',
      borderDash: [5, 4],
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.3,
      fill: false
    });
  }

  const ctx1 = document.getElementById('signalsChart').getContext('2d');
  signalsChart = new Chart(ctx1, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#c4cad4' } } },
      scales
    }
  });

  renderReleaseDots();
}

// Release days as a compact left-to-right row of dots instead of a chart —
// filled green = no release that day, hollow red outline = released. Runs in
// the same chronological (oldest→newest) order as every other chart's x-axis.
// Deliberately independent of the Scores chart's period filter (signalsPeriodDays)
// — dots are cheap, so instead it fills however many fit across the card's
// actual width, recomputing whenever that width changes (ResizeObserver).
const RELEASE_DOT_SPACING = 18; // .release-dot width (12px) + .release-dot-row gap (6px)
const RELEASE_STREAK_WIDTH = 40; // room kept for the .release-streak number
let releaseDotsResizeObserver = null;

// Renders into every dot row present: the Data page Release card
// (#releaseDotRowData) and the hidden Signals card's row (#releaseDotRow).
// Days with a psych log but no release answer (released == null) are skipped.
function renderReleaseDots() {
  const rows = ['releaseDotRowData', 'releaseDotRow']
    .map(id => document.getElementById(id)).filter(Boolean);
  if (!rows.length) return;

  if (!releaseDotsResizeObserver) {
    releaseDotsResizeObserver = new ResizeObserver(() => renderReleaseDots());
    rows.forEach(row => releaseDotsResizeObserver.observe(row));
  }

  const logged = psychData.filter(e => e.released != null);
  const streak = calcReleaseDotStreak(logged);
  rows.forEach(row => {
    // Reserve room for the streak number after the dots
    const maxDots = Math.max(1, Math.floor((row.clientWidth - RELEASE_STREAK_WIDTH) / RELEASE_DOT_SPACING));
    const entries = logged.slice(-maxDots);
    row.innerHTML = entries.length ? entries.map(e => {
      const x = e.date.split('/').slice(0, 2).join('/');
      const status = e.released ? 'Released' : 'No release';
      return `<span class="release-dot${e.released ? ' released' : ''}" title="${x}: ${status}"></span>`;
    }).join('') + `<span class="release-streak${streak ? '' : ' zero'}" title="${streak} day no-release streak">${streak}</span>`
      : '<span class="signal-label">No releases logged yet</span>';
  });
}

// Tapping a collapsed (completed) home log card reopens its inputs so today's
// value can be changed; tapping its header again collapses it.
function expandHomeLogCard(event) {
  const card = event.target.closest('#page-home .home-log-card.completed');
  if (!card) return;
  if (!card.classList.contains('editing')) card.classList.add('editing');
  else if (event.target.closest('h2')) card.classList.remove('editing');
}
document.addEventListener('click', expandHomeLogCard);

// Consecutive most-recent logged days with no release (the trailing run of
// green dots). Unlogged days are skipped, same as the dot row.
function calcReleaseDotStreak(logged) {
  let n = 0;
  for (let i = logged.length - 1; i >= 0 && !logged[i].released; i--) n++;
  return n;
}

// Marks a chip element (nav-item or home log card) as completed (or toggles it back)
function toggleTask(chip) {
  const check = chip.querySelector('.chip-check');
  chip.classList.toggle('completed');
  const isCompleted = chip.classList.contains('completed');
  if (check) check.style.display = isCompleted ? 'inline' : 'none';

  // Sync the green dot to the matching bottom-nav item (mobile nav)
  const page   = chip.dataset.page;
  const id     = chip.id;
  const bnItem = page
    ? document.querySelector(`.bottom-nav-item[data-page="${page}"]`)
    : id ? document.querySelector(`.bottom-nav-item[data-chip="${id}"]`) : null;
  if (bnItem) bnItem.classList.toggle('completed', isCompleted);
}

// Called by chip buttons — delegates to the parent chip element
function toggleOnClick(element) {
  toggleTask(element.parentElement);
}

// Codes and Meditation share one icon-only row on Home (#homeIconsRow) to save
// vertical space. Each icon shows its own completed state, but the row only
// sinks to the bottom of the home log list once BOTH are done today.
function syncHomeIconsRow() {
  const row = document.getElementById('homeIconsRow');
  const codes = document.getElementById('codesChip');
  const meditation = document.getElementById('meditationCard');
  if (!row || !codes || !meditation) return;
  const bothDone = codes.classList.contains('completed') && meditation.classList.contains('completed');
  row.classList.toggle('completed', bothDone);
}

// Codes chip is one-way: once marked done today it can't be undone until tomorrow
function toggleCodes(chip) {
  const today = getToday();
  const loggedToday = localStorage.getItem('codesLoggedDate') === today;

  if (loggedToday) return; // already logged today, ignore clicks

  const codesLog = JSON.parse(localStorage.getItem('codesLog') || '[]');
  localStorage.setItem('codesLoggedDate', today);
  if (!codesLog.includes(today)) {
    codesLog.push(today);
    localStorage.setItem('codesLog', JSON.stringify(codesLog));
  }
  toggleTask(chip);
  syncHomeIconsRow();
  updateStreaks();
}

// Opens the Codes Google Doc in a new window and marks the chip done
function openTaskLink(element) {
  window.open(
    'https://docs.google.com/document/d/16lPD_vvbuhUpa0yR5gFKQDGuDJHWc8wQhCI39g5GDTM/edit',
    '_blank',
    `width=${screen.availWidth},height=${screen.availHeight},left=0,top=0`
  );
  toggleCodes(element);
}

// ─────────────────────────────────────────────────────────────────────────────
// HEADER MENU (Migrate Data / Sign Out) — hamburger dropdown, top-right of header
// ─────────────────────────────────────────────────────────────────────────────

function toggleHeaderMenu() {
  document.getElementById('headerMenuDropdown').classList.toggle('open');
}

function closeHeaderMenu() {
  document.getElementById('headerMenuDropdown').classList.remove('open');
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOTSTRAP
// This script sits at the end of <body>, so the DOM is already parsed: start
// auth right away rather than on DOMContentLoaded, which would also wait for
// the deferred chart libraries to download and run.
// ─────────────────────────────────────────────────────────────────────────────

let appInitialized = false; // guard against double-init from onAuthStateChange + getSession

function startApp(session) {
  if (appInitialized) return;
  appInitialized = true;
  document.getElementById('authScreen').style.display = 'none';
  logLoadTime('session ready');
  initApp(session.user);
}

// Sign-in / sign-out events that happen after the initial page load
db.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_IN' && session) startApp(session);
  else if (event === 'SIGNED_OUT') window.location.reload(); // simplest way to reset all state
});

// Returning user: skip the auth screen as soon as the stored session is read
logLoadTime('scripts ready');
db.auth.getSession().then(({ data: { session } }) => {
  if (session) return startApp(session);
  document.getElementById('loadingOverlay').classList.add('hidden');
  document.getElementById('authScreen').style.display = 'flex';
});

// Close the header menu on any click outside of it
document.addEventListener('click', (e) => {
  const menu = document.getElementById('headerMenuDropdown');
  if (menu.classList.contains('open') && !e.target.closest('.header-menu')) {
    menu.classList.remove('open');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// WORKOUT FORM
// Flow: renderWorkoutSelector → startWorkout → renderWorkoutForm → logWorkout
// Drafts are auto-saved to localStorage on every input so the user doesn't
// lose progress if they accidentally navigate away.
// ─────────────────────────────────────────────────────────────────────────────

// The exercise's name as shown in its header (the <p> also holds the target badge)
function exerciseName(exEl) {
  return exEl.querySelector('.ex-name').textContent;
}

// Exercise type key used for data-type, column headers and the set grid
function exerciseType(exercise) {
  return exercise.isRun ? 'run' : exercise.isLift ? 'lift' : 'bw';
}

// Form-quality ratings, saved per exercise as `quality` in workout_logs.exercises.
// Labels are text (not just colors) so they read on a grayscale phone screen.
const QUALITY_LEVELS = ['low', 'med', 'hi'];
const QUALITY_LABELS = { low: 'Low', med: 'Med', hi: 'Hi' };

// Default target reps the first time an exercise is done with this feature:
// the best set from its last session, else 10.
const DEFAULT_TARGET_REPS = 10;
function defaultTargetReps(prevSets) {
  const reps = (prevSets || []).map(s => s[0]).filter(v => v > 0);
  return reps.length ? Math.round(Math.max(...reps)) : DEFAULT_TARGET_REPS;
}

// Builds the HTML for one set row: set number, the type's inputs, and a
// one-tap "fill" button. Placeholders show what to aim for (target reps,
// last session's weight / run) so the column headers carry the units.
function createSet(exercise, setIndex, target, prevSet) {
  const num  = `<span class="set-label">${setIndex + 1}</span>`;
  const fill = `<button type="button" class="set-fill" data-act="fill-set" title="Fill with target" aria-label="Fill set ${setIndex + 1}">
      <span class="material-icons">done</span></button>`;

  if (exercise.isRun) {
    return `
      <div class="set">
        ${num}
        <input type="number" inputmode="decimal" placeholder="${prevSet?.[0] || 'mi'}">
        <input type="number" inputmode="numeric" placeholder="${prevSet?.[1] ?? 'min'}" min="0">
        <input type="number" inputmode="numeric" placeholder="${prevSet ? String(prevSet[2] || 0).padStart(2, '0') : 'sec'}" min="0" max="59">
        ${fill}
      </div>`;
  }

  if (exercise.isLift) {
    return `
      <div class="set">
        ${num}
        <input type="number" inputmode="numeric" class="set-reps" placeholder="${target}">
        <input type="number" inputmode="decimal" placeholder="${prevSet?.[1] || 'lbs'}">
        ${fill}
      </div>`;
  }

  return `
    <div class="set">
      ${num}
      <input type="number" inputmode="numeric" step="0.1" class="set-reps" placeholder="${target}">
      ${fill}
    </div>`;
}

// Column headers above the set rows (units live here, not in placeholders)
function createSetsHead(exercise) {
  const cols = exercise.isRun ? ['Miles', 'Min', 'Sec'] : exercise.isLift ? ['Reps', 'Lbs'] : ['Reps'];
  return `<div class="ex-sets-head"><span>Set</span>${cols.map(c => `<span>${c}</span>`).join('')}<span></span></div>`;
}

// Formats a set array for display (e.g. "10×25, 8×25" for lifts, "1.5mi 28:30" for runs)
function formatPrevSets(sets, isLift, isRun) {
  if (!sets || sets.length === 0) return '';
  if (isRun) {
    return sets.map(s => {
      const miles = s[0] || 0;
      const min = s[1] || 0;
      const sec = String(s[2] || 0).padStart(2, '0');
      return `${miles}mi ${min}:${sec}`;
    }).join(', ');
  }
  if (isLift) return sets.map(s => `${s[0] || 0}×${s[1] || 0}`).join(', ');
  return sets.map(s => s[0] || 0).join(', ');
}

// " · Hi form" suffix for summaries, or '' when unrated
function formatQuality(quality) {
  return QUALITY_LABELS[quality] ? ` · ${QUALITY_LABELS[quality]} form` : '';
}

// Builds the HTML for one exercise block (header + collapsible body).
// prev:   the exercise as saved in its last performed session ({sets, quality}) or undefined
// target: target reps carried over from last time (ignored for runs)
function createExercise(exercise, prev, target) {
  const type = exerciseType(exercise);
  target = target || defaultTargetReps(prev?.sets);
  const prevText = prev ? formatPrevSets(prev.sets, exercise.isLift, exercise.isRun) + formatQuality(prev.quality) : '';
  const prevHtml = prevText ? `<span class="ex-prev">Last: ${prevText}</span>` : '';
  const goalHtml = type === 'run' ? '' : `<span class="ex-goal">Target ${target}</span>`;

  let html = `<div class="exercise ex-${type}" draggable="true" data-type="${type}" data-target="${type === 'run' ? '' : target}" data-quality="">`;
  html += `<div class="exNameForm" onclick="toggleExerciseCollapse(this.closest('.exercise'))">
    <div class="ex-left-col">
      <span class="btn-drag-ex material-icons" title="Drag to reorder" onclick="event.stopPropagation()">drag_indicator</span>
      <div class="ex-name-col">
        <p><span class="ex-name">${exercise.name}</span>${goalHtml}</p>
        ${prevHtml}
      </div>
    </div>
    <div class="ex-right-col">
      <span class="material-icons ex-check-icon" title="Done">check_circle</span>
      <span class="material-icons ex-chevron">expand_more</span>
    </div>
  </div>`;

  html += `<div class="ex-sets-body">`;
  if (type !== 'run') {
    html += `
      <div class="ex-target-row">
        <span class="ex-field-label">Target reps</span>
        <div class="stepper">
          <button type="button" data-act="target-step" data-step="-1" aria-label="Fewer reps">
            <span class="material-icons">remove</span></button>
          <input type="number" inputmode="numeric" class="ex-target-input" value="${target}" min="1" max="999" aria-label="Target reps">
          <button type="button" data-act="target-step" data-step="1" aria-label="More reps">
            <span class="material-icons">add</span></button>
        </div>
      </div>`;
  }
  html += createSetsHead(exercise) + `<div class="ex-sets">`;
  for (let i = 0; i < exercise.sets; i++) {
    html += createSet(exercise, i, target, prev?.sets?.[i] || prev?.sets?.[prev.sets.length - 1]);
  }
  html += `</div>
    <div class="ex-quality-row">
      <span class="ex-field-label">Form quality</span>
      <div class="quality-seg" role="radiogroup" aria-label="Form quality">
        ${QUALITY_LEVELS.map(q => `<button type="button" class="quality-opt q-${q}" data-act="quality" data-q="${q}" role="radio" aria-checked="false">${QUALITY_LABELS[q]}</button>`).join('')}
      </div>
    </div>
    <div class="ex-actions-row">
      <button type="button" class="ex-link-btn" data-act="add-set"><span class="material-icons">add</span>Set</button>
      <button type="button" class="ex-link-btn" data-act="remove-set"><span class="material-icons">remove</span>Set</button>
      <button type="button" class="ex-link-btn ex-remove" data-act="remove-ex"><span class="material-icons">delete_outline</span>Remove</button>
    </div>
  </div>`;

  html += `</div>`;
  return html;
}

// Expands or collapses an exercise block.
// Enforces a max of 2 open at a time to reduce scroll length on mobile.
function toggleExerciseCollapse(exEl) {
  const container = exEl.closest('#workout');
  if (exEl.classList.contains('ex-collapsed')) {
    const openEls = [...container.querySelectorAll('.exercise:not(.ex-collapsed)')];
    if (openEls.length >= 2) openEls[0].classList.add('ex-collapsed');
    exEl.classList.remove('ex-collapsed');
  } else {
    exEl.classList.add('ex-collapsed');
  }
  // Expanding/collapsing an exercise resizes #workoutCard, which resizes
  // #workoutHistory's flex-allocated space — see the note in renderWorkoutSelector().
  fitWorkoutHistoryRows();
}

// Reads the current input values for one exercise, grouped by set.
// Set width (1/2/3 inputs) tells us the exercise type, per the same
// convention used when saving/loading workouts (bodyweight/lift/run).
function getExerciseSetValues(exEl) {
  return [...exEl.querySelectorAll('.ex-sets .set')].map(setEl =>
    [...setEl.querySelectorAll('input')].map(i => i.value)
  );
}

function areSetsFilled(exEl) {
  const sets = getExerciseSetValues(exEl);
  return sets.length > 0 && sets.every(set => set.every(v => v.trim() !== ''));
}

// Done = every set filled in AND a form-quality rating picked
function isExerciseComplete(exEl) {
  return areSetsFilled(exEl) && !!exEl.dataset.quality;
}

// Shows/hides the green "Logged: …" line under the exercise name once it's
// done, so a collapsed, finished exercise still shows what was entered.
function updateExerciseSummary(exEl, complete) {
  const nameCol = exEl.querySelector('.ex-name-col');
  let summaryEl = nameCol.querySelector('.ex-logged-summary');
  if (!complete) {
    if (summaryEl) summaryEl.remove();
    return;
  }
  const sets = getExerciseSetValues(exEl);
  const type = exEl.dataset.type;
  const text = formatPrevSets(sets, type === 'lift', type === 'run') + formatQuality(exEl.dataset.quality);
  if (!summaryEl) {
    summaryEl = document.createElement('span');
    summaryEl.className = 'ex-logged-summary';
    nameCol.appendChild(summaryEl);
  }
  summaryEl.textContent = `Logged: ${text}`;
}

// Re-derives an exercise's done / needs-rating state. With `advance`, a newly
// finished exercise collapses and the next unfinished one opens.
function refreshExerciseState(exEl, advance) {
  const setsDone   = areSetsFilled(exEl);
  const complete   = setsDone && !!exEl.dataset.quality;
  const wasComplete = exEl.classList.contains('ex-complete');
  exEl.classList.toggle('ex-needs-quality', setsDone && !complete);
  exEl.classList.toggle('ex-complete', complete);
  updateExerciseSummary(exEl, complete);

  if (advance && complete && !wasComplete && !exEl.classList.contains('ex-collapsed')) {
    exEl.classList.add('ex-collapsed');
    advanceToNextExercise(exEl);
    fitWorkoutHistoryRows();
  }
  updateWorkoutProgress();
}

// Fires on every keystroke. Only handles the "un-completing" direction (user
// clears a field they'd already filled) so a stale "complete" state doesn't
// linger. The auto-collapse itself waits for focusout / the quality tap so we
// never yank an exercise closed while the user is still mid-keystroke.
function handleExerciseInput(e) {
  const exEl = e.target.closest('.exercise');
  if (!exEl) return;
  if (e.target.classList.contains('ex-target-input')) { applyTarget(exEl, e.target.value); return; }
  if (!areSetsFilled(exEl) && (exEl.classList.contains('ex-complete') || exEl.classList.contains('ex-needs-quality'))) {
    refreshExerciseState(exEl, false);
  }
}

// Fires when a set field loses focus (tab, tap elsewhere, keyboard dismissed).
// Once every set is filled the quality row is highlighted; once it's also
// rated the exercise completes and auto-collapses (see refreshExerciseState).
function handleExerciseFieldBlur(e) {
  if (!e.target.matches('.set input')) return;
  const exEl = e.target.closest('.exercise');
  if (exEl) refreshExerciseState(exEl, true);
}

// Enter in a set field jumps to the next field in the same exercise, so a
// whole exercise can be logged from the keyboard without tapping each box.
function handleExerciseKeydown(e) {
  if (e.key !== 'Enter' || !e.target.matches('.set input, .ex-target-input')) return;
  e.preventDefault();
  if (e.target.classList.contains('ex-target-input')) { e.target.blur(); return; }
  const inputs = [...e.target.closest('.ex-sets').querySelectorAll('input')];
  const next = inputs[inputs.indexOf(e.target) + 1];
  if (next) next.focus(); else e.target.blur();
}

// Sets an exercise's target reps (clamped 1–999) and updates the rep
// placeholders + header badge to match. Saved with the workout by logWorkout().
function applyTarget(exEl, value) {
  const target = Math.min(999, Math.max(1, Math.round(parseFloat(value) || 0)));
  if (!parseFloat(value)) return; // mid-edit (empty field) — keep the old target
  exEl.dataset.target = target;
  exEl.querySelectorAll('.set-reps').forEach(i => { i.placeholder = target; });
  const goal = exEl.querySelector('.ex-goal');
  if (goal) goal.textContent = `Target ${target}`;
}

// One-tap fill for a set: reps = target, weight = the set above's weight
// (or last session's, shown as the placeholder). Runs copy last session's
// values. Only empty fields are filled, so a typed value is never overwritten.
function fillSet(setEl) {
  const exEl   = setEl.closest('.exercise');
  const inputs = [...setEl.querySelectorAll('input')];
  const prevRow = setEl.previousElementSibling;
  const above  = prevRow ? [...prevRow.querySelectorAll('input')].map(i => i.value) : [];
  inputs.forEach((input, i) => {
    if (input.value.trim() !== '') return;
    let v = '';
    if (input.classList.contains('set-reps')) v = exEl.dataset.target;
    else v = above[i] || (isNaN(parseFloat(input.placeholder)) ? '' : input.placeholder);
    input.value = v;
  });
  if (workoutTimerStart === null) workoutTimerStart = Date.now();
  refreshExerciseState(exEl, false);
  saveWorkoutDraft();
}

// Delegated handler for every button inside an exercise body (data-act)
function handleExerciseAction(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn || !btn.closest('#workout')) return;
  const exEl = btn.closest('.exercise');
  if (!exEl) return;
  const act = btn.dataset.act;

  if (act === 'target-step') {
    const input = exEl.querySelector('.ex-target-input');
    input.value = Math.max(1, (parseInt(input.value) || 0) + parseInt(btn.dataset.step));
    applyTarget(exEl, input.value);
  } else if (act === 'quality') {
    const q = exEl.dataset.quality === btn.dataset.q ? '' : btn.dataset.q; // tap again to clear
    exEl.dataset.quality = q;
    exEl.querySelectorAll('.quality-opt').forEach(o => {
      o.classList.toggle('selected', o.dataset.q === q);
      o.setAttribute('aria-checked', o.dataset.q === q);
    });
    refreshExerciseState(exEl, true);
  } else if (act === 'fill-set') {
    fillSet(btn.closest('.set'));
  } else if (act === 'add-set') {
    const sets = exEl.querySelector('.ex-sets');
    const last = sets.lastElementChild;
    const clone = last.cloneNode(true);
    clone.querySelectorAll('input').forEach(i => { i.value = ''; });
    clone.querySelector('.set-label').textContent = sets.children.length + 1;
    sets.appendChild(clone);
    refreshExerciseState(exEl, false);
  } else if (act === 'remove-set') {
    const sets = exEl.querySelector('.ex-sets');
    if (sets.children.length > 1) sets.lastElementChild.remove();
    refreshExerciseState(exEl, false);
  } else if (act === 'remove-ex') {
    if (!confirm(`Remove ${exerciseName(exEl)} from this workout?`)) return;
    exEl.remove();
    updateWorkoutProgress();
  }
  saveWorkoutDraft();
}

// Opens the next exercise below the one just finished that isn't already
// complete, so exactly one exercise stays expanded and ready to log.
function advanceToNextExercise(currentEl) {
  const container = currentEl.closest('#workout');
  const exercises = [...container.querySelectorAll('.exercise')];
  const next = exercises.slice(exercises.indexOf(currentEl) + 1)
    .find(el => !el.classList.contains('ex-complete'));
  if (next) next.classList.remove('ex-collapsed');
}

// "3/5 done" in the form header and on the Log button
function updateWorkoutProgress() {
  const all  = document.querySelectorAll('#workout .exercise');
  const done = document.querySelectorAll('#workout .exercise.ex-complete').length;
  const text = `${done}/${all.length} done`;
  const head = document.getElementById('workoutProgress');
  if (head) head.textContent = text;
  const btn = document.getElementById('logWorkoutBtn');
  if (btn) btn.classList.toggle('all-done', all.length > 0 && done === all.length);
}

// Runs after the form is built (and any saved/prefilled values are applied):
// collapses every already-complete exercise with its logged summary, and
// expands only the first unfinished one so the user always sees what's next.
function initExerciseCollapseState(container) {
  let opened = false;
  container.querySelectorAll('.exercise').forEach(exEl => {
    const complete = isExerciseComplete(exEl);
    exEl.classList.toggle('ex-complete', complete);
    updateExerciseSummary(exEl, complete);
    if (!complete && !opened) {
      exEl.classList.remove('ex-collapsed');
      opened = true;
    } else {
      exEl.classList.add('ex-collapsed');
    }
  });
  updateWorkoutProgress();
}



// Saves the current in-progress form to localStorage so it survives navigation
function saveWorkoutDraft() {
  const exercises = document.querySelectorAll('.exercise');
  if (!exercises.length) return;

  const allEx = getAllExercises();
  const exerciseDefs = [];
  const values = [];

  exercises.forEach(ex => {
    const name = exerciseName(ex);
    const info = allEx.find(e => e.name.toLowerCase() === name.toLowerCase());
    const setEls = ex.querySelectorAll('.ex-sets .set');

    exerciseDefs.push({ name, isLift: info?.isLift || false, isRun: info?.isRun || false, sets: setEls.length });

    const setValues = [];
    setEls.forEach(setDiv => {
      setValues.push(Array.from(setDiv.querySelectorAll('input')).map(i => i.value));
    });
    values.push({ name, sets: setValues, target: ex.dataset.target, quality: ex.dataset.quality });
  });

  localStorage.setItem('workoutDraft', JSON.stringify({ date: getToday(), exerciseDefs, values, timerStart: workoutTimerStart }));
  scheduleUnfinishedSave();
}

// Returns today's draft if one is stored, otherwise null
function getWorkoutDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem('workoutDraft') || 'null');
    if (draft && draft.date === getToday()) return draft;
  } catch {}
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// UNFINISHED WORKOUTS
// The open form auto-saves to workout_logs as status 'unfinished' (debounced,
// ~1s after the last change, and immediately when the app is hidden), so
// forgetting to tap Log Workout never loses a session. The Workout tab lists
// unfinished rows with Resume / Log it / Discard. Only 'finished' rows count
// as today's workout being done (chip). An autosave never overwrites a
// finished row for the same date.
// ─────────────────────────────────────────────────────────────────────────────
let activeWorkoutDate = null;        // date (M/D/YYYY) the open form saves to
let unfinishedSaveTimer = null;
let unfinishedSaveChain = Promise.resolve();

function isUnfinishedWorkout(row) {
  return row && row.status === 'unfinished';
}

// Reads the open form into the saved exercises shape. `forFinal` stores blank
// fields as 0 (the long-standing logged format); unfinished saves keep them
// null so a resumed form can tell "blank" from a real 0 (e.g. 0 lbs).
function readWorkoutExercises(forFinal) {
  // target (reps to aim for) and quality (form rating) ride along in the
  // exercises JSONB: target carries forward to next session via
  // WorkoutHistory.lastTargetsByExercise(); runs have no target.
  return [...document.querySelectorAll('#workout .exercise')].map(ex => {
    const saved = {
      name: exerciseName(ex),
      sets: getExerciseSetValues(ex).map(set => set.map(v => {
        if (v.trim() === '') return forFinal ? 0 : null;
        return parseFloat(v) || 0;
      }))
    };
    const target = parseInt(ex.dataset.target);
    if (target > 0) saved.target = target;
    if (QUALITY_LEVELS.includes(ex.dataset.quality)) saved.quality = ex.dataset.quality;
    return saved;
  });
}

// Anything worth saving yet? (Opening a plan alone shouldn't create a row.)
function workoutFormHasEntries() {
  return [...document.querySelectorAll('#workout .set input')].some(i => i.value.trim() !== '')
    || [...document.querySelectorAll('#workout .exercise')].some(ex => ex.dataset.quality);
}

// Session length: timer elapsed + 15 min warm-up. A timer older than 3 hours
// (e.g. a workout resumed the next day) isn't a real duration, so it's left blank.
function workoutDurationMinutes(startedAt) {
  if (!startedAt) return 15;
  const elapsed = Math.round((Date.now() - startedAt) / 60000);
  return elapsed > 180 ? null : elapsed + 15;
}

function setWorkoutSaveStatus(text) {
  const el = document.getElementById('workoutSaveStatus');
  if (el) el.textContent = text;
}

function scheduleUnfinishedSave() {
  clearTimeout(unfinishedSaveTimer);
  unfinishedSaveTimer = setTimeout(saveUnfinishedWorkout, 1000);
}

// Upserts the open form as an unfinished row. Saves are chained so they land
// in order, and logWorkout() waits on the chain before its final save.
function saveUnfinishedWorkout() {
  clearTimeout(unfinishedSaveTimer);
  unfinishedSaveTimer = null;
  const date = activeWorkoutDate;
  if (!date || !currentUser || !document.querySelector('#workout .exercise') || !workoutFormHasEntries()) {
    return unfinishedSaveChain;
  }
  const existing = workoutLogs.find(r => r.date === date);
  if (existing && !isUnfinishedWorkout(existing)) return unfinishedSaveChain; // never clobber a logged workout

  const row = {
    user_id: currentUser.id, date, exercises: readWorkoutExercises(false),
    duration_minutes: null, plan_key: activePlanKey, status: 'unfinished', started_at: workoutTimerStart
  };
  workoutLogs = [...workoutLogs.filter(r => r.date !== date), row];
  setWorkoutSaveStatus('Saving…');
  unfinishedSaveChain = unfinishedSaveChain
    .then(() => db.from('workout_logs').upsert(row, { onConflict: 'user_id,date' }))
    .then(({ error }) => {
      if (error) console.error('Unfinished workout autosave failed', error);
      setWorkoutSaveStatus(error ? 'Not saved — check connection' : 'Saved as unfinished');
    })
    .catch(err => { console.error('Unfinished workout autosave failed', err); setWorkoutSaveStatus('Not saved — check connection'); });
  return unfinishedSaveChain;
}

// Save right away if the app is backgrounded / closed mid-workout
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && unfinishedSaveTimer) saveUnfinishedWorkout();
});
window.addEventListener('pagehide', () => { if (unfinishedSaveTimer) saveUnfinishedWorkout(); });

// Re-opens an unfinished workout in the form with everything entered so far
function resumeWorkout(date) {
  const row = workoutLogs.find(r => r.date === date && isUnfinishedWorkout(r));
  if (!row) return;
  showPage('workout');
  activePlanKey = row.plan_key || null;
  renderWorkoutForm(exerciseDefsFromHistory(row.exercises), date);
  workoutTimerStart = row.started_at || null;

  const els = [...document.querySelectorAll('#exerciseList .exercise')];
  row.exercises.forEach((ex, i) => {
    const el = els[i];
    if (!el) return;
    const setEls = [...el.querySelectorAll('.ex-sets .set')];
    (ex.sets || []).forEach((vals, si) => {
      const inputs = setEls[si] ? [...setEls[si].querySelectorAll('input')] : [];
      inputs.forEach((input, vi) => {
        const v = vals[vi];
        input.value = (v === null || v === undefined) ? '' : String(v);
      });
    });
    if (ex.target > 0) {
      const t = el.querySelector('.ex-target-input');
      if (t) { t.value = ex.target; applyTarget(el, ex.target); }
    }
    if (QUALITY_LEVELS.includes(ex.quality)) {
      el.dataset.quality = ex.quality;
      el.querySelectorAll('.quality-opt').forEach(o => {
        o.classList.toggle('selected', o.dataset.q === ex.quality);
        o.setAttribute('aria-checked', o.dataset.q === ex.quality);
      });
    }
  });
  initExerciseCollapseState(document.getElementById('workout'));
  setWorkoutSaveStatus('Saved as unfinished');
}

// "Log it" from the unfinished banner: mark it finished without reopening it
async function finishUnfinishedWorkout(date) {
  const row = workoutLogs.find(r => r.date === date && isUnfinishedWorkout(r));
  if (!row) return;
  const finished = {
    ...row,
    user_id: currentUser.id,
    exercises: row.exercises.map(ex => ({ ...ex, sets: (ex.sets || []).map(set => set.map(v => (v === null || v === undefined) ? 0 : v)) })),
    duration_minutes: workoutDurationMinutes(row.started_at),
    status: 'finished'
  };
  const { error } = await db.from('workout_logs').upsert(finished, { onConflict: 'user_id,date' });
  if (error) { alert(`Workout not logged: ${error.message}`); return; }
  afterWorkoutFinished(finished);
}

// Logs the open workout (status 'finished') to the date it was started on
async function logWorkout() {
  const date = activeWorkoutDate || getToday();
  const exercises = readWorkoutExercises(true);

  // Make sure a pending/in-flight autosave can't land after the final save
  clearTimeout(unfinishedSaveTimer);
  unfinishedSaveTimer = null;
  await unfinishedSaveChain;

  const row = {
    user_id: currentUser.id, date, exercises,
    duration_minutes: workoutDurationMinutes(workoutTimerStart),
    plan_key: activePlanKey, status: 'finished', started_at: workoutTimerStart
  };
  const { error } = await db.from('workout_logs').upsert(row, { onConflict: 'user_id,date' });
  // Never fail silently: the form stays intact (and keeps auto-saving) so nothing is lost
  if (error) { alert(`Workout not saved: ${error.message}`); return; }
  afterWorkoutFinished(row);
}

function afterWorkoutFinished(row) {
  workoutLogs = [...workoutLogs.filter(r => r.date !== row.date), row];
  workoutTimerStart = null;
  activePlanKey = null;
  activeWorkoutDate = null;
  localStorage.removeItem('workoutDraft');

  if (row.date === getToday()) {
    const chip = document.getElementById('workoutChip');
    if (!chip.classList.contains('completed')) toggleTask(chip);
  }

  renderWorkoutHistory();
  renderWorkoutSelector();
  populateExerciseSelect();
  updateUI();
}

// Wires up drag-to-reorder on .exercise elements (desktop drag events + touch fallback)
function setupExerciseDragDrop(container) {
  let dragEl = null;

  container.addEventListener('dragstart', e => {
    const ex = e.target.closest('.exercise');
    if (!ex) return;
    dragEl = ex;
    requestAnimationFrame(() => ex.classList.add('dragging'));
    e.dataTransfer.effectAllowed = 'move';
  });

  container.addEventListener('dragend', () => {
    if (dragEl) {
      dragEl.classList.remove('dragging');
      dragEl = null;
    }
    container.querySelectorAll('.exercise').forEach(el => el.classList.remove('drag-over'));
    saveWorkoutDraft();
  });

  container.addEventListener('dragover', e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!dragEl) return;
    const ex = e.target.closest('.exercise');
    if (!ex || ex === dragEl) return;
    const rect = ex.getBoundingClientRect();
    if (e.clientY < rect.top + rect.height / 2) {
      ex.parentNode.insertBefore(dragEl, ex);
    } else {
      ex.parentNode.insertBefore(dragEl, ex.nextElementSibling);
    }
  });

  container.addEventListener('drop', e => e.preventDefault());

  // ── Touch / mobile drag ──
  // Touch drag — starts only when the user grabs the drag handle icon
  container.addEventListener('touchstart', e => {
    const handle = e.target.closest('.btn-drag-ex');
    if (!handle) return;
    dragEl = handle.closest('.exercise');
    if (!dragEl) return;
    dragEl.classList.add('dragging');
    e.preventDefault(); // prevent scrolling while dragging
  }, { passive: false });

  container.addEventListener('touchmove', e => {
    if (!dragEl) return;
    e.preventDefault();
    const touch = e.touches[0];
    // Temporarily hide the dragged element so elementFromPoint can find what's beneath it
    dragEl.style.visibility = 'hidden';
    const below = document.elementFromPoint(touch.clientX, touch.clientY);
    dragEl.style.visibility = '';
    if (!below) return;
    const target = below.closest('.exercise');
    if (!target || target === dragEl) return;
    const rect = target.getBoundingClientRect();
    if (touch.clientY < rect.top + rect.height / 2) {
      target.parentNode.insertBefore(dragEl, target);
    } else {
      target.parentNode.insertBefore(dragEl, target.nextElementSibling);
    }
  }, { passive: false });

  container.addEventListener('touchend', () => {
    if (!dragEl) return;
    dragEl.classList.remove('dragging');
    dragEl = null;
    saveWorkoutDraft();
  });
}

// Attaches the form's delegated listeners once; #workout's children are
// replaced on every render but the container (and its listeners) persists.
function bindWorkoutFormListeners(container) {
  if (container.dataset.listenersBound) return;
  container.dataset.listenersBound = 'true';
  container.addEventListener('input', e => {
    if (!e.target.closest('.exercise')) return;
    if (workoutTimerStart === null && e.target.closest('.set')) workoutTimerStart = Date.now();
    handleExerciseInput(e);
    saveWorkoutDraft();
  });
  container.addEventListener('focusout', handleExerciseFieldBlur);
  container.addEventListener('keydown', handleExerciseKeydown);
  container.addEventListener('click', handleExerciseAction);
  setupExerciseDragDrop(container);
}

// Builds and injects the exercise input form into #workout
// exercises: array of { name, sets (count), isLift, isRun }
function renderWorkoutForm(exercises, date) {
  activeWorkoutDate = date || getToday(); // autosave + Log write to this date
  const page = document.getElementById('page-workout');
  page.classList.remove('workout-logged', 'workout-selecting');
  const container = document.getElementById('workout');
  bindWorkoutFormListeners(container);
  workoutTimerStart = null; // starts on the session's first input (see bindWorkoutFormListeners)

  // "Last: …" per exercise comes from the latest session that included it;
  // target reps from the latest session that saved one
  const exListOptions = getAllExercises().map(e => `<option value="${e.name}">`).join('');
  const planLabel = WORKOUT_PLAN_META.find(p => p.key === activePlanKey)?.label || 'Workout';
  const dateLabel = activeWorkoutDate === getToday() ? ''
    : ` · ${new Date(activeWorkoutDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  container.innerHTML = `
    <div class="workout-form-head">
      <button type="button" class="ex-link-btn" onclick="cancelWorkout()" title="Back to plans">
        <span class="material-icons">arrow_back</span>
      </button>
      <span class="wf-title">${planLabel}${dateLabel}</span>
      <span class="wf-progress" id="workoutProgress"></span>
    </div>
    <div class="wf-save-status" id="workoutSaveStatus">Auto-saves as you go</div>
    <div id="exerciseList">${exercises.map(createExerciseFromHistory).join('')}</div>
    <datalist id="exerciseOptions">${exListOptions}</datalist>
    <button type="button" class="ex-add-toggle" id="addExerciseToggle" onclick="toggleAddExerciseForm(true)">
      <span class="material-icons">add</span>Add exercise
    </button>
    <div class="input-group hidden" id="addExerciseForm">
      <input type="text" id="newExName" placeholder="Choose or type exercise" list="exerciseOptions" autocomplete="off" oninput="onExerciseNameInput()"
             onkeydown="if(event.key==='Enter')addExercise()">
      <select id="newExType" class="exercise-select">
        <option value="bodyweight">Bodyweight</option>
        <option value="lift">Lift</option>
        <option value="run">Run</option>
      </select>
      <input type="number" id="newExSets" placeholder="Sets" min="1" max="20" value="4" aria-label="Sets">
      <button class="btn-primary" onclick="addExercise()">Add</button>
      <button type="button" class="ex-link-btn" onclick="toggleAddExerciseForm(false)" title="Cancel">
        <span class="material-icons">close</span>
      </button>
    </div>
    <button class="btn-primary" id="logWorkoutBtn" onclick="logWorkout()">Log Workout</button>
  `;

  // Expand only the first exercise still needing input.
  initExerciseCollapseState(container);

  // #workoutCard just grew from the compact picker to a (often much taller)
  // form, resizing #workoutHistory's flex-allocated space — see the same
  // note in renderWorkoutSelector().
  fitWorkoutHistoryRows();
}

// Builds one exercise block with its last session ("Last: …" + quality) and
// carried-over target reps looked up from workoutLogs
function createExerciseFromHistory(exercise) {
  const k = WorkoutHistory.exerciseKey(exercise.name);
  const prev   = WorkoutHistory.lastPerformedByExercise(workoutLogs, getToday()).get(k);
  // Targets include today's logged session: re-opening a plan later today
  // should keep the target just saved, not revert to last week's
  const target = WorkoutHistory.lastTargetsByExercise(workoutLogs).get(k);
  return createExercise(exercise, prev, target);
}

// Shows the add-exercise fields only when asked, instead of a permanent
// row of inputs at the bottom of every workout
function toggleAddExerciseForm(open) {
  document.getElementById('addExerciseForm').classList.toggle('hidden', !open);
  document.getElementById('addExerciseToggle').classList.toggle('hidden', open);
  if (open) document.getElementById('newExName').focus();
}

// Back to the plan picker. Anything entered is already auto-saved as an
// unfinished workout (flushed here first), so nothing is discarded — the
// picker lists it with Resume / Log it / Discard.
async function cancelWorkout() {
  await saveUnfinishedWorkout();
  activePlanKey = null;
  activeWorkoutDate = null;
  workoutTimerStart = null;
  localStorage.removeItem('workoutDraft');
  renderWorkoutHistory();
  renderWorkoutSelector();
}

// When the user picks an existing exercise from the datalist, auto-fill its type and set count
function onExerciseNameInput() {
  const name = document.getElementById('newExName').value.trim();
  const match = getAllExercises().find(e => e.name.toLowerCase() === name.toLowerCase());
  if (!match) return;
  document.getElementById('newExType').value = match.isRun ? 'run' : match.isLift ? 'lift' : 'bodyweight';
  if (match.sets) document.getElementById('newExSets').value = match.sets;
}

// Adds a custom exercise to the current form and persists its type to Supabase
async function addExercise() {
  const nameInput = document.getElementById('newExName');
  const name = nameInput.value.trim();
  const type = document.getElementById('newExType').value;
  const sets = parseInt(document.getElementById('newExSets').value) || 4;

  if (!name) return;

  const exercise = { name, sets, isLift: type === 'lift', isRun: type === 'run' };

  // Save the exercise type definition if it hasn't been seen before
  const allEx = getAllExercises();
  if (!allEx.find(e => e.name.toLowerCase() === name.toLowerCase())) {
    await db.from('custom_exercises').upsert(
      { user_id: currentUser.id, name, is_lift: exercise.isLift, is_run: exercise.isRun },
      { onConflict: 'user_id,name' }
    );
    const custom = JSON.parse(localStorage.getItem('customExercises') || '[]');
    custom.push({ name, isLift: exercise.isLift, isRun: exercise.isRun });
    localStorage.setItem('customExercises', JSON.stringify(custom));
  }

  const list = document.getElementById('exerciseList');
  list.insertAdjacentHTML('beforeend', createExerciseFromHistory(exercise));
  const added = list.lastElementChild;
  // Open the new exercise (respecting the 2-open limit) so it's ready to log
  added.classList.add('ex-collapsed');
  toggleExerciseCollapse(added);
  nameInput.value = '';
  toggleAddExerciseForm(false);
  updateWorkoutProgress();
  saveWorkoutDraft();
}

// Converts history-format exercise data [{name, sets:[[…],…]}]
// to definition format [{name, sets:N, isLift, isRun}].
// Type is inferred from set array length when the exercise is not in the known list:
//   3 values → run (miles, min, sec), 2 → lift (reps, lbs), 1 → bodyweight (reps)
function exerciseDefsFromHistory(historyExercises) {
  const allKnown = getAllExercises();
  return historyExercises.map(histEx => {
    const known = allKnown.find(e => e.name.toLowerCase() === histEx.name.toLowerCase());
    if (known) {
      return { name: histEx.name, sets: histEx.sets.length, isLift: known.isLift, isRun: known.isRun };
    }
    // Infer type from set data: run=[miles,min,sec] (3), lift=[reps,lbs] (2), bodyweight=[reps] (1)
    const setLen = histEx.sets?.[0]?.length ?? 1;
    const isRun = setLen === 3;
    const isLift = !isRun && setLen === 2;
    return { name: histEx.name, sets: histEx.sets.length, isLift, isRun };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// WORKOUT HISTORY
// ─────────────────────────────────────────────────────────────────────────────

let workoutHistoryResizeObserver = null;

// Renders the collapsible workout history list below the form
function renderWorkoutHistory() {
  const container = document.getElementById('workoutHistory');
  if (!container) return;

  const sorted = WorkoutHistory.newestFirst(workoutLogs);

  if (!sorted.length) {
    container.innerHTML = '<p class="empty-state">No workouts logged yet.</p>';
    return;
  }

  const allEx = getAllExercises();

  function renderRow(row) {
    const dur  = row.duration_minutes ? `${row.duration_minutes} min` : '—';
    const d    = new Date(row.date);
    const date = isNaN(d) ? row.date : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const name = isNaN(d) ? 'Workout' : d.toLocaleDateString('en-US', { weekday: 'long' });
    const exerciseLines = (row.exercises || []).map(ex => {
      const info    = allEx.find(e => e.name.toLowerCase() === ex.name.toLowerCase());
      const summary = formatPrevSets(ex.sets, info?.isLift || false, info?.isRun || false);
      const target  = ex.target ? `<span class="wh-target">goal ${ex.target}</span>` : '';
      const quality = QUALITY_LABELS[ex.quality] ? `<span class="wh-quality q-${ex.quality}">${QUALITY_LABELS[ex.quality]}</span>` : '';
      return `<div class="wh-ex"><span class="wh-exname">${ex.name}${target}</span><span class="wh-exsets">${summary}${quality}</span></div>`;
    }).join('');
    return `
      <div class="wh-row${isUnfinishedWorkout(row) ? ' wh-unfinished-row' : ''}" onclick="this.classList.toggle('wh-open')">
        <div class="wh-header">
          <span class="wh-date">${name}, ${date}${isUnfinishedWorkout(row) ? '<span class="wh-unfinished">Unfinished</span>' : ''}</span>
          ${isUnfinishedWorkout(row) ? `<span class="material-icons wh-resume" title="Resume" onclick="event.stopPropagation(); resumeWorkout('${row.date}')">play_arrow</span>` : ''}
          <span class="wh-dur">${dur}</span>
          <span class="material-icons wh-delete" onclick="event.stopPropagation(); deleteWorkoutRow('${row.date}')">delete</span>
          <span class="material-icons wh-arrow">expand_more</span>
        </div>
        <div class="wh-detail">${exerciseLines}</div>
      </div>`;
  }

  // Both desktop and mobile now give #workoutHistoryCard a real flex-bound
  // height (see #page-workout.active in styles.css), so render every row and
  // measure how many actually fit — rather than either scrolling immediately
  // (all rows) or leaving blank space below a short list. Whatever doesn't
  // fit hides behind "Show More" instead.
  container.innerHTML = sorted.map(renderRow).join('');
  if (!workoutHistoryResizeObserver) {
    workoutHistoryResizeObserver = new ResizeObserver(() => fitWorkoutHistoryRows());
    workoutHistoryResizeObserver.observe(container);
  }
  fitWorkoutHistoryRows();
}

// Hides whichever trailing .wh-row elements don't fit #workoutHistory's
// actual (flex-bound) height and appends a "Show More" button reserving
// space for itself — so the card fills with rows instead of scrolling or
// sitting with blank space below a short list. Re-run by a ResizeObserver
// whenever the container's size changes (window resize, layout reflow, the
// active-workout-form collapsing back to the day picker on mobile, etc).
function fitWorkoutHistoryRows() {
  const container = document.getElementById('workoutHistory');
  if (!container) return;

  const oldBtn = container.querySelector('.wh-see-all-btn');
  if (oldBtn) oldBtn.remove();

  const rows = [...container.querySelectorAll(':scope > .wh-row')];
  if (!rows.length) return;
  rows.forEach(r => { r.style.display = ''; });

  const available   = container.clientHeight;
  const totalHeight = rows.reduce((sum, r) => sum + r.offsetHeight, 0);
  if (totalHeight <= available) return; // everything already fits

  // Add the button before measuring so its real rendered height (not a
  // guess) is what gets reserved against the available space.
  const btn = document.createElement('button');
  btn.className = 'btn-primary wh-see-all-btn';
  btn.textContent = 'Show More';
  container.appendChild(btn);
  const btnStyle  = getComputedStyle(btn);
  const btnHeight = btn.offsetHeight + parseFloat(btnStyle.marginTop || 0);

  let used = 0;
  let fitCount = 0;
  for (const row of rows) {
    if (used + row.offsetHeight + btnHeight > available) break;
    used += row.offsetHeight;
    fitCount++;
  }
  fitCount = Math.max(fitCount, 1); // always show at least one row

  rows.slice(fitCount).forEach(r => { r.style.display = 'none'; });

  btn.onclick = () => {
    rows.slice(fitCount).forEach(r => { r.style.display = ''; });
    btn.remove();
  };
}

// Deletes a logged workout from history after confirmation, then syncs
// in-memory state, the chip, and every view that reads workout data
async function deleteWorkoutRow(date) {
  const unfinished = isUnfinishedWorkout(workoutLogs.find(r => r.date === date));
  if (!confirm(unfinished ? `Discard the unfinished workout from ${date}?` : `Delete the workout logged on ${date}?`)) return;

  const { error } = await db.from('workout_logs').delete().eq('user_id', currentUser.id).eq('date', date);
  if (error) { alert(`Workout not deleted: ${error.message}`); return; }
  workoutLogs = workoutLogs.filter(r => r.date !== date);

  if (date === getToday()) {
    const chip = document.getElementById('workoutChip');
    if (chip.classList.contains('completed')) toggleTask(chip);
  }

  renderWorkoutHistory();
  populateExerciseSelect();
  updateUI();
}

// Show the Mon/Wed/Fri plan picker (initial state of the workout page)
function renderWorkoutSelector() {
  document.getElementById('page-workout').classList.remove('workout-logged');
  document.getElementById('page-workout').classList.add('workout-selecting');
  const container = document.getElementById('workout');

  // One tap on a day starts it (no separate select-then-Start step); today's
  // plan is marked so it's the obvious choice.
  const todayKey = getDay().toLowerCase();
  const unfinished = WorkoutHistory.newestFirst(workoutLogs).filter(isUnfinishedWorkout);
  const unfinishedHtml = unfinished.map(row => {
    const d = new Date(row.date);
    const when = row.date === getToday() ? 'Today'
      : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    const withEntries = row.exercises.filter(ex => (ex.sets || []).some(set => set.some(v => v !== null && v !== undefined)) || ex.quality).length;
    return `
    <div class="wf-unfinished">
      <span class="material-icons wf-unfinished-icon">pending_actions</span>
      <div class="wf-unfinished-text">
        <span class="wf-unfinished-title">Unfinished workout · ${when}</span>
        <span class="wf-unfinished-sub">${withEntries} of ${row.exercises.length} exercises started — not logged yet</span>
      </div>
      <div class="wf-unfinished-actions">
        <button type="button" class="btn-primary" onclick="resumeWorkout('${row.date}')">Resume</button>
        <button type="button" class="btn-primary wf-log-it" onclick="finishUnfinishedWorkout('${row.date}')">Log it</button>
        <button type="button" class="ex-link-btn" title="Discard" aria-label="Discard unfinished workout" onclick="deleteWorkoutRow('${row.date}')">
          <span class="material-icons">delete_outline</span></button>
      </div>
    </div>`;
  }).join('');
  container.innerHTML = unfinishedHtml + `
    <div class="workout-selector-row">
      ${WORKOUT_PLAN_META.map(p => {
        const last = WorkoutHistory.lastWorkoutForPlan(workoutLogs, p.key, WORKOUT_PLANS[p.key], getToday());
        const count = (last ? last.exercises : WORKOUT_PLANS[p.key]).length;
        return `
        <button type="button" class="workout-plan-option${p.key === todayKey ? ' today' : ''}" onclick="startWorkout('${p.key}')">
          ${p.key === todayKey ? '<span class="plan-today">Today</span>' : ''}
          <span class="material-icons plan-icon">${p.icon}</span>
          <div class="plan-name">${p.label}</div>
          <div class="plan-exercises">${count} exercises</div>
        </button>`;
      }).join('')}
    </div>
  `;

  // #workoutCard's height just changed (form → compact picker, or vice versa
  // on the way in), which resizes #workoutHistory's flex-allocated space —
  // ResizeObserver doesn't reliably catch every one of these transitions, so
  // re-fit explicitly rather than risk history staying stuck on a stale count.
  fitWorkoutHistoryRows();
}

// Loads the form for the tapped plan, using the exercises from the last time
// that plan was done (falls back to the hardcoded plan the first time)
function startWorkout(planKey) {
  if (!WORKOUT_PLANS[planKey]) return;
  const todays = workoutLogs.find(r => r.date === getToday() && isUnfinishedWorkout(r));
  if (todays) {
    if (confirm("You have an unfinished workout from today. Resume it?\n\nOK = resume it · Cancel = start a new one (replaces it once you enter something)")) {
      resumeWorkout(todays.date);
      return;
    }
  }
  activePlanKey = planKey; // logWorkout() tags the saved row with it

  const plan = WORKOUT_PLANS[planKey];
  const last = WorkoutHistory.lastWorkoutForPlan(workoutLogs, planKey, plan, getToday());
  renderWorkoutForm(last ? exerciseDefsFromHistory(last.exercises) : plan);
}

// ─────────────────────────────────────────────────────────────────────────────
// EXERCISE HELPERS
// ─────────────────────────────────────────────────────────────────────────────

// Returns all known exercises (three fixed plans + user-added custom ones)
function getAllExercises() {
  const custom = JSON.parse(localStorage.getItem('customExercises') || '[]');
  return [...Object.values(WORKOUT_PLANS).flat(), ...custom];
}

// Populates the exercise chart dropdown with every exercise ever logged
function populateExerciseSelect() {
  const select = document.getElementById('exerciseSelect');
  if (!select) return;

  const currentValue = select.value;
  const names = [...new Set(workoutLogs.flatMap(row => (row.exercises || []).map(ex => ex.name)))]
    .sort((a, b) => a.localeCompare(b));
  select.innerHTML = names.map(name =>
    `<option value="${name.toLowerCase()}">${name}</option>`
  ).join('');

  if (currentValue && names.some(n => n.toLowerCase() === currentValue)) {
    select.value = currentValue;
  }
}


// ─────────────────────────────────────────────────────────────────────────────
// STREAKS
// ─────────────────────────────────────────────────────────────────────────────

// Averages sleep efficiency (% of time in bed actually asleep) over the most
// recent 7 logged nights. Entries without both hours and time_in_bed are skipped.
function calcSleepEfficiencyAvg(entries) {
  const recent = entries.slice(-7);
  const values = recent
    .filter(e => e.hours != null && e.time_in_bed)
    .map(e => (e.hours / e.time_in_bed) * 100);
  if (!values.length) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

// Counts consecutive calendar days with a log entry. No days are skipped.
// Today is not penalized if unlogged (the day may not be over yet).
function calcDailyStreak(loggedDateStrings) {
  const dateSet = new Set(loggedDateStrings);
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const todayStr = now.toLocaleDateString();
  let streak = 0;
  let d = new Date(now);
  for (let i = 0; i < 500; i++) {
    const dateStr = d.toLocaleDateString();
    const isLogged = dateSet.has(dateStr);
    if (dateStr === todayStr && !isLogged) {
      d.setDate(d.getDate() - 1);
      continue;
    }
    if (isLogged) {
      streak++;
      d.setDate(d.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
}

// Counts consecutive expected days where the user logged an entry.
// Rules:
//   - Saturdays are always skipped (not expected)
//   - workoutMode = true: only Mon/Wed/Fri are expected
//   - Today is never penalized for having no entry yet (the day may not be
//     over yet) — but this is distinct from today having an entry that
//     simply doesn't qualify (e.g. released=true), which DOES break the
//     streak same as any other day. loggedDateStrings is the qualifying set
//     (e.g. "no release" days); allLoggedDateStrings (defaults to the same
//     set when the two coincide, as for callers with no such distinction) is
//     every date that has ANY entry at all, used only to tell those two
//     "today" cases apart.
function calcStreak(loggedDateStrings, workoutMode = false, allLoggedDateStrings = loggedDateStrings) {
  const dateSet = new Set(loggedDateStrings);
  const allSet = new Set(allLoggedDateStrings);

  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const todayStr = now.toLocaleDateString();

  let streak = 0;
  let d = new Date(now);

  for (let i = 0; i < 500; i++) {
    const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
    const dateStr = d.toLocaleDateString();

    const isExpected = dayName !== 'Sat' &&
      (!workoutMode || dayName === 'Mon' || dayName === 'Wed' || dayName === 'Fri');

    if (!isExpected) {
      d.setDate(d.getDate() - 1);
      continue;
    }

    const isLogged = dateSet.has(dateStr);

    // Don't penalize today for having no entry at all yet. If today DOES
    // have an entry but it's not in the qualifying set (e.g. released=true),
    // fall through to the normal break below instead of skipping it.
    if (dateStr === todayStr && !isLogged && !allSet.has(dateStr)) {
      d.setDate(d.getDate() - 1);
      continue;
    }

    if (isLogged) {
      streak++;
      d.setDate(d.getDate() - 1);
    } else {
      break;
    }
  }

  return streak;
}

// ─────────────────────────────────────────────────────────────────────────────
// KPIs & GOALS (Home top row)
// The three main KPIs, each measured against the next milestone check-in.
// Prep hours and girls asked out are cumulative since KPI_START_DATE; rested
// days/week is a trailing 4-week average (days with restedness >= 8, divided by 4).
// ─────────────────────────────────────────────────────────────────────────────

const KPI_START_DATE = new Date(2026, 10, 1); // Nov 1, 2026 — when KPI tracking began

const MILESTONES = [
  { date: new Date(2026, 11, 31), label: 'Dec 31', prep: 50,  askedOut: 10,  restedDays: 1 },
  { date: new Date(2027, 1, 28),  label: 'Feb 28', prep: 100, askedOut: 30,  restedDays: 2 },
  { date: new Date(2027, 3, 30),  label: 'Apr 30', prep: 150, askedOut: 60,  restedDays: 3 },
  { date: new Date(2027, 5, 30),  label: 'Jun 30', prep: 200, askedOut: 100, restedDays: 4 },
];

const MAIN_GOALS = [
  { icon: 'work',     text: 'PM Internship' },
  { icon: 'favorite', text: "Dating someone I'm really excited about" },
  { icon: 'bedtime',  text: 'Well rested 4 days a week' },
];
const MAIN_GOALS_DEADLINE = new Date(2027, 5, 1); // June 1, 2027

const RESTED_THRESHOLD = 8;

// First milestone whose date hasn't passed yet (falls back to the last one)
function getNextMilestone() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return MILESTONES.find(m => m.date >= today) || MILESTONES[MILESTONES.length - 1];
}

function onOrAfterKpiStart(dateStr) {
  return new Date(dateStr) >= KPI_START_DATE;
}

function calcPrepHoursTotal() {
  const total = prepData.filter(e => onOrAfterKpiStart(e.date)).reduce((s, e) => s + (parseFloat(e.hours) || 0), 0);
  return Math.round(total * 10) / 10;
}

function calcAskedOutTotal() {
  return socialData.filter(e => onOrAfterKpiStart(e.date)).reduce((s, e) => s + (e.real_stakes || 0), 0);
}

function calcRestedDaysPerWeek() {
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 27); // last 28 days including today
  const count = sleepData.filter(e => e.rested != null && e.rested >= RESTED_THRESHOLD && new Date(e.date) >= cutoff).length;
  return Math.round((count / 4) * 10) / 10;
}

function daysUntil(date) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((date - today) / 86400000));
}

function updateKpis() {
  const container = document.getElementById('kpiGrid');
  if (!container) return;

  const m = getNextMilestone();
  const kpis = [
    { label: 'interview prep',  icon: 'work',     value: calcPrepHoursTotal(),    target: m.prep,       unit: 'hr' },
    { label: 'asked out',       icon: 'favorite', value: calcAskedOutTotal(),     target: m.askedOut,   unit: 'girls' },
    { label: 'rested 8+',       icon: 'bedtime',  value: calcRestedDaysPerWeek(), target: m.restedDays, unit: 'days/wk' },
  ];

  container.innerHTML = `
    <div class="kpi-header">Next check-in: <strong>${m.label}</strong> · ${daysUntil(m.date)} days</div>
    ${kpis.map(k => {
      const pct = Math.min(100, k.target ? (k.value / k.target) * 100 : 0);
      return `
      <div class="kpi-item${k.value >= k.target ? ' met' : ''}">
        <span class="material-icons kpi-icon">${k.icon}</span>
        <div class="kpi-count">${k.value}<span class="kpi-target"> / ${k.target}</span></div>
        <div class="kpi-unit">${k.unit}</div>
        <div class="kpi-bar"><span style="width:${pct}%"></span></div>
        <div class="kpi-label">${k.label}</div>
      </div>`;
    }).join('')}`;

  updateGoals();
}

function updateGoals() {
  const container = document.getElementById('goalsList');
  if (!container) return;
  const next = getNextMilestone();
  container.innerHTML = `
    <div class="kpi-header">By <strong>June 1</strong> · ${daysUntil(MAIN_GOALS_DEADLINE)} days</div>
    <ul class="goals-list">
      ${MAIN_GOALS.map(g => `<li><span class="material-icons">${g.icon}</span>${g.text}</li>`).join('')}
    </ul>
    <table class="milestone-table">
      <tr><th></th><th>Prep</th><th>Asked</th><th>Rested</th></tr>
      ${MILESTONES.map(m => `
        <tr class="${m === next ? 'next' : ''}${m.date < new Date() && m !== next ? ' past' : ''}">
          <td>${m.label}</td><td>${m.prep}hr</td><td>${m.askedOut}</td><td>${m.restedDays}/wk</td>
        </tr>`).join('')}
    </table>`;
}

// Rebuilds the streak grid on the home page
function updateStreaks() {
  const container = document.getElementById('streaksGrid');
  if (!container) return;

  const meditationDates    = getMeditationDates();
  // Sleep efficiency tracker removed from Home tab top bar (kept for possible re-add)
  // const sleepEfficiencyAvg = calcSleepEfficiencyAvg(sleepData);
  const releaseDates       = psychData.filter(e => !e.released).map(e => e.date);
  const allPsychDates      = psychData.map(e => e.date);
  const socialDates        = socialData.map(e => e.date);

  const streaks = [
    { label: 'meditation',       count: calcDailyStreak(meditationDates), icon: 'self_improvement',      unit: ['day', 'days'] },
    // { label: 'sleep efficiency', count: sleepEfficiencyAvg,               icon: 'bedtime',                unit: ['%', '%'], inlineUnit: true },
    { label: 'no release',       count: calcStreak(releaseDates, false, allPsychDates), icon: 'local_fire_department',  unit: ['day', 'days'] },
    { label: 'any interaction',  count: calcDailyStreak(socialDates),     icon: 'people',                 unit: ['day', 'days'] },
  ];

  container.innerHTML = streaks.map(s => {
    const hasValue = s.count != null;
    const unit = s.count === 1 ? s.unit[0] : s.unit[1];
    const countText = hasValue ? (s.inlineUnit ? `${s.count}${unit}` : s.count) : '–';
    return `
    <div class="streak-item">
      <span class="material-icons streak-icon">${s.icon}</span>
      <div class="streak-count${hasValue && s.count > 0 ? ' active' : ''}">${countText}</div>
      <div class="streak-unit">${s.inlineUnit ? '' : unit}</div>
      <div class="streak-label">${s.label}</div>
    </div>`;
  }).join('');
}

// ─────────────────────────────────────────────────────────────────────────────
// WEATHER
// Currently hardcoded to NYC coordinates. Uncomment the getLocation() call in
// loadWeather() to use the device's actual location instead.
// ─────────────────────────────────────────────────────────────────────────────

function getLocation() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      pos => resolve({
        lat: pos.coords.latitude,
        lon: pos.coords.longitude
      }),
      err => reject(err)
    );
  });
}

const WEATHER_API_KEY = "1856f6602a8285d123677bb2359f0e65";
const LAT = 40.8075; // NYC
const LON = -73.9626;

async function fetchWeather(lat, lon) {
  const res = await fetch(
    `https://api.openweathermap.org/data/3.0/onecall` +
    `?lat=${lat}&lon=${lon}&exclude=minutely,hourly,daily,alerts&units=imperial&appid=${WEATHER_API_KEY}`
  );
  if (!res.ok) throw new Error("Weather fetch failed");
  return res.json();
}

async function loadWeather() {
  // const { lat, lon } = await getLocation(); // uncomment to use device location
  const data = await fetchWeather(LAT, LON);
  document.getElementById("location").textContent = data.timezone;
  document.getElementById("temp").textContent     = `${Math.round(data.current.temp)}°F`;
  document.getElementById("desc").textContent     = data.current.weather[0].description;
}

loadWeather(); // runs immediately on page load

// ─────────────────────────────────────────────────────────────────────────────
// QUOTES
// ─────────────────────────────────────────────────────────────────────────────

function getQuote() {
  if (!document.getElementById('quote')) return; // Quote card hidden (kept for possible re-add)
  const q = quotes[Math.floor(Math.random() * quotes.length)];
  document.getElementById("quote").textContent  = q.quote;
  document.getElementById("author").textContent = "- " + q.author;
}

const quotes = [
  { quote:"After all, the future is built by ruthless pragmatists; not the armchair theorizers who meander the forest of their own words.", author: "Anonymous" },
  { quote: "One man with courage is the majority.", author: "Thomas Jefferson" },
  { quote: "Better to do something imperfectly than to do nothing flawlessly.", author: "Harriet Braiker" },
  { quote: "Striving for excellence motivates you; striving for perfection is demoralizing.", author: "Robert Shuller" },
  { quote: "The soul becomes dyed with the colour of its thoughts.", author: "Marcus Aurelius" },
  { quote: "What doesn't transmit light creates its own darkness.", author: "Unknown" },
  { quote: "Do every act of your life as though it were the very last act of your life.", author: "Marcus Aurelius" },
  { quote: "Perfection of character is this: to live each day as if it were your last, without frenzy, without apathy, without pretence.", author: "Marcus Aurelius" },
  { quote: "No longer wander at hazard; for neither wilt thou read thy own memoirs, nor the acts of the ancient Romans and Hellenes, and the selections from books which thou wast reserving for thy old age. Hasten then to the end which thou hast before thee, and throwing away idle hopes, come to thy own aid, if thou carest at all for thyself, while it is in thy power.", author: "Marcus Aurelius" },
  { quote: "Every moment think steadily as a Roman and a man to do what thou hast in hand with perfect and simple dignity, and feeling of affection, and freedom, and justice; and to give thyself relief from all other thoughts. And thou wilt give thyself relief, if thou doest every act of thy life as if it were the last, laying aside all carelessness and passionate aversion from the commands of reason, and all hypocrisy, and self-love, and discontent with the portion which has been given to thee. Thou seest how few the things are, the which if a man lays hold of, he is able to live a life which flows in quiet, and is like the existence of the gods; for the gods on their part will require nothing more from him who observes these things.", author: "Marcus Aurelius" },
  { quote: "Pass then through this little space of time conformably to nature, and end thy journey in content, just as an olive falls off when it is ripe, blessing nature who produced it, and thanking the tree on which it grew.", author: "Marcus Aurelius" },
  { quote: "Not that this is a misfortune, but that to bear it nobly is good fortune.", author: "Marcus Aurelius" },
  { quote: "We lose ourselves when we compromise the very ideals that we fight to defend. And we honor those ideals by upholding them not when it's easy, but when it is hard.", author: "Barack Obama" },
  { quote: "It's not the load that breaks you down – it's the way you carry it.", author: "Lou Holtz" },
  { quote: "You'll never get ahead of anyone as long as you try to get even with him.", author: "Lou Holtz" },
  { quote: "Thou art an old man; no longer let this be a slave, no longer be pulled by the strings like a puppet to unsocial movements, no longer either be dissatisfied with thy present lot, or shrink from the future.", author: "Marcus Aurelius" },
  { quote: "Art is never finished, only abandoned.", author: "Leonardo da Vinci" },
  { quote: "Wisdom is the daughter of experience.", author: "Leonardo da Vinci" },
  { quote: "Men of lofty genius sometimes accomplish the most when they work least, for their minds are occupied with their ideas and the perfection of their conceptions, to which they afterwards give form.", author: "Leonardo da Vinci" },
  { quote: "Do not wish for an easy life. Wish for the strength to endure a difficult one.", author: "Bruce Lee" },
  { quote: "If you think you’re boring your audience, go slower not faster.", author: "Gustav Mahler" },
  { quote: "Saying no frees you up to saying yes when it matters most.", author: "Adam Grant" },
  { quote: "You are what you do, not what you say you'll do.", author: "Carl Jung" },
  { quote: "My powers are ordinary. Only my application brings me success.", author: "Isaac Newton" },
  { quote: "My life has always been my music, it’s always come first, but the music ain’t worth nothing if you can’t lay it on the public. The main thing is to live for that audience, ’cause what you’re there for is to please the people.", author: "Louis Armstrong" },
  { quote: "Learn from the mistakes of others. You can never live long enough to make them all yourself.", author: "Groucho Marx" },
  { quote: "In times of change, learners inherit the earth, while the learned find themselves beautifully equipped to deal with a world that no longer exists.", author: "Eric Hoffer" },
  { quote: "Beware the barrenness of a busy life.", author: "Socrates" },
  { quote: "As you think, so shall you become.", author: "Bruce Lee" },
  { quote: "We won't be distracted by comparison if we are captivated with purpose.", author: "Bob Goff" },
  { quote: "Believe you can and you're halfway there.", author: "Theodore Roosevelt" },
  { quote: "You often feel tired, not because you've done too much, but because you've done too little of what sparks a light in you.", author: "Unknown" },
  { quote: "But we are entitled only to the moment, and owe nothing to the future except that we follow our convictions.", author: "Lysander au Lune" },
  { quote: "If you can imagine it, you can achieve it. If you can dream it, you can become it.", author: "William Arthur Ward" },
  { quote: "The fear of death follows from the fear of life. One who lives life fully is prepared to die at any time.", author: "Edward Abbey" },
  { quote: "It is not because things are difficult that we do not dare; it is because we do not dare that they are difficult.", author: "Seneca" },
  { quote: "The universe is full of magical things patiently waiting for our wits to grow sharper.", author: "Eden Phillpotts" },
  { quote: "Our dreams can come true if we have the courage to pursue them.", author: "Walt Disney" },
  { quote: "Those who have a 'why' to live, can bear with almost any 'how'.", author: "Viktor E. Frankl" },
  { quote: "Sometimes it is not enough to do our best; we must do what is required.", author: "Winston Churchill" },
  { quote: "The cave you fear to enter holds the treasure that you seek.", author: "Joseph Campbell" },
  { quote: "As is a tale, so is life: not how long it is, but how good it is, is what matters.", author: "Seneca" },
  { quote: "If a man knows not to which port he sails, no wind is favorable.", author: "Seneca" },
  { quote: "It is not that we have so little time but that we lose so much. The life we receive is not short but we make it so; we are not ill provided but use what we have wastefully.", author: "Seneca" },
  { quote: "He who is brave is free.", author: "Seneca" },
  { quote: "Often a very old man has no other proof of his long life than his age.", author: "Seneca" },
  { quote: "Tomorrow becomes never. No matter how small the task, take the first step now.", author: "Tim Ferriss" },
  { quote: "If you cannot do great things, do small things in a great way.", author: "Napoleon Hill" },
  { quote: "The time is always right to do what is right.", author: "Martin Luther King Jr." },
  { quote: "Besides the noble art of getting things done, there is the noble art of leaving things undone. The wisdom of life consists in the elimination of non-essentials.", author: "Lin Yutang" },
  { quote: "You can, you should, and if you’re brave enough to start, you will.", author: "Stephen King" },
  { quote: "We awaken in others the same attitude of mind we hold toward them.", author: "Elbert Hubbard" },
  { quote: "Our greatest weakness lies in giving up. The most certain way to succeed is always to try just one more time.", author: "Thomas Edison" },
  { quote: "You can feel sore tomorrow or you can feel sorry tomorrow. You choose.", author: "Unknown" },
  { quote: "Nothing diminishes anxiety faster than action.", author: "Walter Anderson" },
  { quote: "Pain is temporary, quitting lasts forever.", author: "Lance Armstrong" },
  { quote: "What gets measured gets managed.", author: "Peter Drucker" },
  { quote: "Too many of us are not living our dreams because we are living our fears.", author: "Les Brown" },
  { quote: "In a world where information is abundant and easy to access, the real advantage is knowing where to focus.", author: "James Clear" },
  { quote: "The greatest discovery of all time is that a person can change their future by merely changing their attitude.", author: "Oprah Winfrey" },
  { quote: "Adventure is worthwhile in itself.", author: "Amelia Earhart" },
  { quote: "The inspiration you seek is already within you. Be silent and listen.", author: "Rumi" }
];

// ─────────────────────────────────────────────────────────────────────────────
// SOCIAL TRACKER
// ─────────────────────────────────────────────────────────────────────────────

function updateSocialUI() {
  const today = getToday();
  const row   = socialData.find(r => r.date === today) || {};
  SOCIAL_CATEGORIES.forEach(cat => {
    const el = document.getElementById(`socialCount_${cat}`);
    if (el) el.textContent = row[cat] || 0;
  });
}

function socialCounts(row) {
  const counts = {};
  SOCIAL_CATEGORIES.forEach(cat => counts[cat] = (row && row[cat]) || 0);
  return counts;
}

async function logSocial(category) {
  const today    = getToday();
  const existing = socialData.find(e => e.date === today);
  const updated  = socialCounts(existing);
  updated[category]++;

  await db.from('social_logs').upsert(
    { user_id: currentUser.id, date: today, ...updated },
    { onConflict: 'user_id,date' }
  );

  const wasFirst = !existing || SOCIAL_CATEGORIES.every(cat => !existing[cat]);
  socialData = socialData.filter(e => e.date !== today);
  socialData.push({ user_id: currentUser.id, date: today, ...updated });

  if (wasFirst) {
    const chip = document.getElementById('socialChip');
    if (chip && !chip.classList.contains('completed')) toggleTask(chip);
  }
  updateSocialUI();
  updateSocialChart();
  updateKpis();
}

async function unlogSocial(category) {
  const today    = getToday();
  const existing = socialData.find(e => e.date === today);
  if (!existing || !existing[category]) return;
  const updated = socialCounts(existing);
  updated[category] = Math.max(0, updated[category] - 1);

  await db.from('social_logs').upsert(
    { user_id: currentUser.id, date: today, ...updated },
    { onConflict: 'user_id,date' }
  );

  socialData = socialData.filter(e => e.date !== today);
  socialData.push({ user_id: currentUser.id, date: today, ...updated });
  updateSocialUI();
  updateSocialChart();
  updateKpis();
}

function setSocialPeriod(days, btn) {
  socialDays = days;
  document.querySelectorAll('.social-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updateSocialChart();
}

const socialIconPlugin = {
  id: 'socialIcons',
  afterDraw(chart) {
    const ctx = chart.ctx;
    // Material Icons Unicode codepoints: chat, mood, bolt, whatshot, favorite, send
    const glyphs = ['', '', '', '', '', ''];
    chart.data.datasets.forEach((dataset, i) => {
      const meta = chart.getDatasetMeta(i);
      if (meta.hidden) return;
      meta.data.forEach((bar, j) => {
        if (!dataset.data[j]) return;
        const props = bar.getProps(['x', 'y', 'base', 'width'], true);
        const segH = props.base - props.y;
        if (segH < 14) return;
        const size = Math.min(segH - 4, 14);
        ctx.save();
        ctx.font = `${size}px "Material Icons"`;
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(glyphs[dataset.glyphIndex ?? i], props.x, props.y + segH / 2);
        ctx.restore();
      });
    });
  }
};

function updateSocialChart() {
  if (socialChart) socialChart.destroy();
  const canvas = document.getElementById('socialChart');
  if (!canvas) return;

  const labels = [];
  const series = SOCIAL_CATEGORIES.map(() => []);

  // Index by calendar-day components (not the raw `date` string) so the lookup
  // doesn't depend on this device's Intl locale matching the locale that wrote
  // the row — a bare `toLocaleDateString()` string compare went blank on any
  // phone whose default locale formats dates differently than the desktop that
  // logged them (e.g. "26/8/2026" vs "8/26/2026" never matching).
  const byDay = new Map();
  socialData.forEach(row => {
    const d = new Date(row.date);
    if (isNaN(d)) return;
    byDay.set(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, row);
  });

  for (let i = socialDays - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    labels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
    const row = byDay.get(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`) || {};
    SOCIAL_CATEGORIES.forEach((cat, catIdx) => series[catIdx].push(row[cat] || 0));
  }

  const SOCIAL_DATASET_META = [
    { label: 'No Stakes',    color: 'rgba(99,  102, 241, 0.60)' },
    { label: 'Low Stakes',   color: 'rgba(56,  189, 248, 0.75)' },
    { label: 'Mod Stakes',   color: 'rgba(251, 146, 60,  0.85)' },
    { label: 'High Stakes',  color: 'rgba(250, 204, 21,  1.00)' },
    { label: 'Extreme Stakes', color: 'rgba(244, 63,  94,  0.90)' },
    { label: 'Real Stakes',  color: 'rgba(225, 29,  72,  1.00)' },
  ];

  socialChart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      // glyphIndex keeps socialIconPlugin's icon lookup aligned after filtering
      datasets: SOCIAL_DATASET_META.map((meta, i) => ({
        label: meta.label, data: series[i], backgroundColor: meta.color, stack: 'a', glyphIndex: i
      })).filter((_, i) => SOCIAL_CHART_CATEGORIES.includes(SOCIAL_CATEGORIES[i]))
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: { stacked: true, ticks: { color: 'rgba(255,255,255,0.45)', maxRotation: 45, font: { size: 10 } }, grid: { color: 'rgba(255,255,255,0.06)' } },
        y: { stacked: true, beginAtZero: true, ticks: { color: 'rgba(255,255,255,0.45)', stepSize: 1, precision: 0 }, grid: { color: 'rgba(255,255,255,0.06)' } }
      }
    },
    plugins: [socialIconPlugin]
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// INTERVIEW PREP CHART (Data page)
// Daily hours as bars (left axis) + running total since KPI_START_DATE as a
// line (right axis), with the next milestone's hours target as a dashed line.
// ─────────────────────────────────────────────────────────────────────────────

function setPrepPeriod(days, btn) {
  prepPeriodDays = days;
  document.querySelectorAll('.prep-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  updatePrepChart();
}

function updatePrepChart() {
  if (prepChart) prepChart.destroy();
  const canvas = document.getElementById('prepChart');
  if (!canvas) return;

  document.getElementById('prepTotalStat').textContent = `${calcPrepHoursTotal()} hr`;

  // Same locale-independent day keying as updateSocialChart
  const byDay = new Map();
  prepData.forEach(row => {
    const d = new Date(row.date);
    if (isNaN(d)) return;
    byDay.set(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, parseFloat(row.hours) || 0);
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const sinceStart = Math.round((today - KPI_START_DATE) / 86400000) + 1;
  const days = prepPeriodDays || sinceStart;

  // Running total starts from everything logged since KPI_START_DATE before the window
  const windowStart = new Date(today);
  windowStart.setDate(windowStart.getDate() - (days - 1));
  let running = prepData
    .filter(e => onOrAfterKpiStart(e.date) && new Date(e.date) < windowStart)
    .reduce((s, e) => s + (parseFloat(e.hours) || 0), 0);

  const labels = [], daily = [], cumulative = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const hrs = byDay.get(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`) || 0;
    if (d >= KPI_START_DATE) running += hrs;
    labels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
    daily.push(hrs);
    cumulative.push(Math.round(running * 10) / 10);
  }

  const target = getNextMilestone().prep;
  const tick = { color: 'rgba(255,255,255,0.45)', font: { size: 10 } };
  const grid = { color: 'rgba(255,255,255,0.06)' };

  prepChart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { type: 'line', label: 'Total', data: cumulative, yAxisID: 'y1', borderColor: '#34C759', backgroundColor: '#34C759', tension: 0.3, pointRadius: 0, borderWidth: 2 },
        { type: 'line', label: `${getNextMilestone().label} target`, data: labels.map(() => target), yAxisID: 'y1', borderColor: 'rgba(255,255,255,0.35)', borderDash: [6, 4], pointRadius: 0, borderWidth: 1 },
        { label: 'Hours', data: daily, yAxisID: 'y', backgroundColor: 'rgba(0, 136, 255, 0.7)' }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x:  { ticks: { ...tick, maxRotation: 45 }, grid },
        y:  { beginAtZero: true, position: 'left',  ticks: tick, grid, title: { display: true, text: 'hr / day', color: 'rgba(255,255,255,0.45)' } },
        y1: { beginAtZero: true, position: 'right', ticks: tick, grid: { drawOnChartArea: false }, suggestedMax: target, title: { display: true, text: 'total hr', color: 'rgba(255,255,255,0.45)' } }
      }
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// DEVICE (HealthyPi Move)
// Read-only dashboard for device_activity_logs / device_vitals_logs (HR, skin
// temp), which are written by a separate Python sync tool over Bluetooth —
// never by this app. Each chart shows a small "no device data synced yet"
// message instead of an empty canvas when its table has no rows for this user.
// ─────────────────────────────────────────────────────────────────────────────

// True while a chart's card is both in our manual "fullscreen" and visually
// rotated 90 degrees by the portrait media query in styles.css. Two things
// need to know this: the zoom plugin (a CSS rotate() only repaints pixels,
// it doesn't rotate the coordinate system touch/mouse events report in, so
// a physically-horizontal drag is still a *vertical* movement as far as the
// canvas's own unrotated hit-testing is concerned) and the fullscreen sizing
// below (flex-grow driving the container's height turned out not to be
// reliably detected by Chart.js's ResizeObserver once that container sits
// inside a position:fixed + transform:rotate() ancestor -- confirmed by the
// exact symptom reported: fills one axis, not the other).
function isChartVisuallyRotated(chart) {
  const card = chart && chart.canvas && chart.canvas.closest('.chart-fullscreen-active');
  return !!card && window.matchMedia('(orientation: portrait)').matches;
}

// Explicit pixel width/height on the chart-container, rather than trusting
// flex:1 to size it -- see isChartVisuallyRotated's comment for why. When
// rotated, the container's own LOCAL width/height are swapped relative to
// what's visually horizontal/vertical on screen (local width -> visual
// vertical extent, local height -> visual horizontal extent), matching the
// same swap the CSS rotation itself applies to the card.
//
// window.visualViewport (falling back to innerWidth/innerHeight where it's
// missing) rather than window.innerWidth/innerHeight directly: mobile
// Safari's address bar/toolbar can auto-hide a moment after the page goes
// fixed-position + overflow:hidden, which changes the *actual* visible
// viewport after our first layout pass already ran -- matching the exact
// symptom reported (correct for an instant, then wrong). visualViewport
// fires its own resize event when that happens (wired up below), so
// recomputing from it converges on the real, final size instead of a
// guessed "probably settled by now" timeout.
function currentViewportSize() {
  const vv = window.visualViewport;
  return vv ? { w: vv.width, h: vv.height } : { w: window.innerWidth, h: window.innerHeight };
}

// Returns true if it actually changed the container's size, false if the
// newly computed size matched what's already applied (within a couple
// pixels) and nothing was written. That return value matters: Chart.js's
// own responsive:true ResizeObserver reacts to *any* style write on the
// container, even a "redundant" one setting the same value, and its
// resulting redraw can nudge layout by a hair -- which feeds back into
// this function's own measurements on the next interval tick. Writing
// unconditionally on every tick (the first version of this fix) turned
// that into a self-sustaining oscillation ("glitching") on a real device,
// confirmed by testing -- not just the original one-time external resize
// this was meant to correct for.
function layoutFullscreenChart(card) {
  const container = card.querySelector('.chart-container');
  if (!container) return false;
  const rotated = window.matchMedia('(orientation: portrait)').matches;
  const cardPadding = 40; // matches .chart-fullscreen-active's 20px each side
  const chrome = Array.from(card.children)
    .filter(el => el !== container)
    .reduce((sum, el) => sum + el.offsetHeight, 0);

  const { w, h } = currentViewportSize();
  const visualW = rotated ? h : w;
  const visualH = rotated ? w : h;
  const newWidth = Math.max(0, Math.round(visualW - cardPadding));
  const newHeight = Math.max(0, Math.round(visualH - cardPadding - chrome));

  const prevWidth = parseInt(container.dataset.fsWidth || '-1', 10);
  const prevHeight = parseInt(container.dataset.fsHeight || '-1', 10);
  if (Math.abs(newWidth - prevWidth) < 2 && Math.abs(newHeight - prevHeight) < 2) {
    return false;
  }
  container.dataset.fsWidth = String(newWidth);
  container.dataset.fsHeight = String(newHeight);
  container.style.width = newWidth + 'px';
  container.style.height = newHeight + 'px';
  return true;
}

function resizeFullscreenCharts() {
  let changed = false;
  document.querySelectorAll('.card.chart-fullscreen-active').forEach(card => {
    if (layoutFullscreenChart(card)) changed = true;
  });
  if (!changed) return;
  [deviceHrChart, deviceActivityChart, deviceSkinTempChart].forEach(c => c && c.resize());
}

// Not just a burst of a few retries after opening: on a real device
// (confirmed by testing), *something* -- almost certainly the mobile
// browser's own address bar/toolbar hiding or reappearing, possibly more
// than once, and not necessarily within the first second -- keeps changing
// the actual viewport well after any fixed set of "probably settled by
// now" checks would have given up, undoing the sizing fix each time. So
// this re-asserts it continuously for as long as fullscreen stays open,
// rather than trying to predict when the last external change happens.
let fullscreenChartInterval = null;

// Toggles a chart card between its normal in-page layout and a fixed,
// viewport-filling "fullscreen" (see .chart-fullscreen-active in styles.css
// for the rotate-to-landscape trick this relies on). Deliberately not the
// native Fullscreen API -- see that CSS rule's comment for why a manual
// overlay is the more reliable choice here.
function toggleChartFullscreen(btn) {
  const card = btn.closest('.card');
  if (!card) return;
  const icon = btn.querySelector('.material-icons');
  const enteringFullscreen = !card.classList.contains('chart-fullscreen-active');

  card.classList.toggle('chart-fullscreen-active', enteringFullscreen);
  document.body.classList.toggle('chart-fullscreen-open', enteringFullscreen);
  if (icon) icon.textContent = enteringFullscreen ? 'fullscreen_exit' : 'fullscreen';

  if (enteringFullscreen) {
    window.addEventListener('resize', resizeFullscreenCharts);
    window.addEventListener('orientationchange', resizeFullscreenCharts);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', resizeFullscreenCharts);
    if (fullscreenChartInterval) clearInterval(fullscreenChartInterval);
    fullscreenChartInterval = setInterval(resizeFullscreenCharts, 400);
  } else {
    window.removeEventListener('resize', resizeFullscreenCharts);
    window.removeEventListener('orientationchange', resizeFullscreenCharts);
    if (window.visualViewport) window.visualViewport.removeEventListener('resize', resizeFullscreenCharts);
    if (fullscreenChartInterval) {
      clearInterval(fullscreenChartInterval);
      fullscreenChartInterval = null;
    }
    const container = card.querySelector('.chart-container');
    if (container) {
      container.style.width = '';
      container.style.height = '';
      delete container.dataset.fsWidth;
      delete container.dataset.fsHeight;
    }
  }

  requestAnimationFrame(resizeFullscreenCharts);
}

// chartjs-plugin-zoom adds resetZoom() to every chart instance it's attached
// to; guarded since a chart can be null (e.g. no data synced yet, or mid-reload).
function resetDeviceChartZoom(chart) {
  if (chart && chart.resetZoom) chart.resetZoom();
}

// Manual pan handling for the rotated case: chartjs-plugin-zoom's Hammer.js-
// driven pan always reacts to the RAW (unrotated) screen deltaX for a
// horizontal (date) scale -- CSS rotate() never touches touch/mouse
// coordinates, it only repaints pixels. Empirically verified (dropped
// markers at known pre-rotation corners and read back their post-rotation
// getBoundingClientRect): the date axis's own drawing direction (local +x)
// maps to real screen +y once rotated 90 degrees, so a physically-vertical
// drag is what should pan it, not deltaX. Rather than fighting Hammer.js by
// feeding it corrected synthetic touch events (fragile, especially for
// multi-touch/pinch), track the drag with plain listeners and call the
// plugin's own public chart.pan() -- the same, already-correct panning math
// the normal (unrotated) case uses -- with a delta computed from the right
// raw axis.
function installRotatedPanHandler(canvas, getChart) {
  if (!canvas) return;
  let dragging = false;
  let lastCoord = null;

  function coordFor(e) {
    const t = e.touches && e.touches.length ? e.touches[0] : e;
    return t.clientY; // local +x <- screen +y while rotated, see comment above
  }

  function onStart(e) {
    const chart = getChart();
    if (!chart || !isChartVisuallyRotated(chart)) return;
    dragging = true;
    lastCoord = coordFor(e);
  }
  function onMove(e) {
    if (!dragging) return;
    const chart = getChart();
    if (!chart || !isChartVisuallyRotated(chart)) {
      dragging = false;
      return;
    }
    const coord = coordFor(e);
    const delta = coord - lastCoord;
    lastCoord = coord;
    if (delta !== 0) {
      // Negated: chart.pan()'s sign convention (a drag revealing what's
      // ahead of it, matching how the unrotated/normal pan already feels)
      // came out backwards once fed a screen-Y-derived delta instead of
      // the screen-X one chart.pan() normally expects -- confirmed
      // reversed against a real device.
      chart.pan({ x: -delta, y: 0 }, undefined, 'none');
      e.preventDefault();
    }
  }
  function onEnd() {
    dragging = false;
    lastCoord = null;
  }

  canvas.addEventListener('mousedown', onStart);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onEnd);
  canvas.addEventListener('touchstart', onStart, { passive: true });
  canvas.addEventListener('touchmove', onMove, { passive: false });
  canvas.addEventListener('touchend', onEnd);
  canvas.addEventListener('touchcancel', onEnd);
}

// Zoom/pan config for the three Device charts: drag (or one-finger
// touch-drag) to pan along the x-axis, wheel/pinch to zoom. `limits` needs
// the *actual* first/last category label, not the string 'original' --
// chartjs-plugin-zoom would otherwise treat whatever recentWindowScale()
// set as the chart's initial x.min/x.max as the full pannable range,
// which locks panning to that already-narrowed window and defeats the
// point of panning (confirmed by testing: with 'original', dragging did
// nothing once already at the initial view).
//
// mode stays 'x' even while visually rotated 90 degrees: chartjs-plugin-zoom
// hard-codes horizontal-scale panning to raw (unrotated) pointer deltaX and
// vertical-scale panning to raw deltaY, with no option to cross-wire that --
// switching mode to 'y' doesn't make a horizontal drag pan the date axis, it
// makes a *vertical* drag start zooming the value (BPM/steps/etc) axis
// instead, which is worse. Properly fixing drag direction for a CSS-rotated
// canvas means intercepting and correcting raw touch/pointer coordinates
// before Hammer.js sees them (touch events carry their own per-Touch
// clientX/clientY too, so it's not a one-line change) -- not attempted here
// since it can't be verified without a real touchscreen.
function deviceChartZoomPlugin(chartData) {
  return {
    pan: { enabled: true, mode: 'x' },
    zoom: {
      wheel: { enabled: true },
      pinch: { enabled: true },
      mode: 'x'
    },
    limits: { x: { min: chartData[0]?.x, max: chartData[chartData.length - 1]?.x } }
  };
}

// Sets an initial x-axis min/max on the most recent `count` category labels
// so a chart with months of daily rollups opens on a legible, unsquished
// window instead of cramming everything in at once -- pan (drag) or zoom
// (wheel/pinch) reach the rest. Returns {} (no-op) when there's nothing to
// window down to.
function recentWindowScale(chartData, count = 14) {
  if (!chartData || chartData.length <= count) return {};
  return {
    min: chartData[chartData.length - count].x,
    max: chartData[chartData.length - 1].x
  };
}

// Shared helper: toggles the canvas/empty-state pair for a Device chart, then
// (if there's data) hands off to buildFn to actually construct the Chart.js instance.
function renderDeviceChart(dataArr, canvasId, emptyId, buildFn) {
  const canvas  = document.getElementById(canvasId);
  const emptyEl = document.getElementById(emptyId);
  if (!canvas) return null;

  if (!dataArr || dataArr.length === 0) {
    canvas.style.display = 'none';
    if (emptyEl) emptyEl.style.display = 'block';
    return null;
  }

  canvas.style.display = 'block';
  if (emptyEl) emptyEl.style.display = 'none';
  return buildFn();
}

async function updateDeviceCharts() {
  await loadDeviceData();
  updateDeviceActivityChart();
  updateDeviceHrChart();
  updateDeviceSkinTempChart();
}

// The canvases themselves are static markup (only the Chart.js instance
// bound to each gets destroyed/recreated on every update), so these are
// installed once -- each reads the *current* chart instance via its getter
// rather than closing over one that might since have been replaced.
installRotatedPanHandler(document.getElementById('deviceHrChart'), () => deviceHrChart);
installRotatedPanHandler(document.getElementById('deviceActivityChart'), () => deviceActivityChart);
installRotatedPanHandler(document.getElementById('deviceSkinTempChart'), () => deviceSkinTempChart);

// Bar chart of daily steps with a 7-day moving average overlay (same convention
// used for weight/sleep/signals elsewhere in the app).
function updateDeviceActivityChart() {
  if (deviceActivityChart) { deviceActivityChart.destroy(); deviceActivityChart = null; }

  deviceActivityChart = renderDeviceChart(deviceActivityData, 'deviceActivityChart', 'deviceActivityEmpty', () => {
    const isMobile = window.innerWidth <= 768;
    const chartData = [...deviceActivityData]
      .sort((a, b) => a.date_ts - b.date_ts)
      .map(e => ({ x: e.date.split('/').slice(0, 2).join('/'), steps: e.steps }));

    const windowSize = 7;
    const maSteps = chartData.map((_, i) => {
      const slice = chartData.slice(Math.max(0, i - windowSize + 1), i + 1).filter(p => p.steps != null);
      if (!slice.length) return null;
      return Math.round(slice.reduce((s, p) => s + p.steps, 0) / slice.length);
    });

    const ctx = document.getElementById('deviceActivityChart').getContext('2d');
    return new Chart(ctx, {
      type: 'bar',
      data: {
        labels: chartData.map(d => d.x),
        datasets: [
          {
            label: 'Steps',
            data: chartData.map(d => d.steps),
            backgroundColor: 'rgba(0, 136, 255, 0.6)'
          },
          {
            type: 'line',
            label: 'Steps (7-day avg)',
            data: maSteps,
            borderColor: '#FF9500',
            backgroundColor: 'transparent',
            tension: 0.4,
            fill: false,
            pointRadius: 0,
            borderWidth: 3,
            borderDash: [6, 4],
            clip: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: !isMobile, labels: { color: '#c4cad4' } },
          zoom: deviceChartZoomPlugin(chartData)
        },
        scales: {
          x: {
            ...recentWindowScale(chartData),
            ticks: { color: '#FFFFFF', maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
            grid: { color: 'rgba(250,250,250,0.4)' }
          },
          y: {
            beginAtZero: true,
            ticks: { color: '#c4cad4' },
            grid: { color: 'rgba(250,250,250,0.4)' }
          }
        }
      }
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// DEVICE VITALS (device_vitals_logs)
// This app only charts heart rate & skin temp from this table (the rest of
// its columns -- SpO2, blood pressure, HRV, EDA -- are pushed by the sync
// tool but not displayed here). Null values are left as null (not coerced to
// 0) so Chart.js draws a gap for that day instead of a misleading zero.
// ─────────────────────────────────────────────────────────────────────────────

// Shared x-axis mapper used by the HR and skin temp charts below.
function deviceVitalsChartData() {
  return [...deviceVitalsData]
    .sort((a, b) => a.date_ts - b.date_ts)
    .map(e => ({ x: e.date.split('/').slice(0, 2).join('/'), ...e }));
}

// Epoch-seconds cutoff for the Device page's intraday range filters (HR, skin
// temp); 'week' doesn't call this -- it stays on deviceVitalsData's daily
// rollup, already loaded.
function deviceIntradayRangeCutoff(range) {
  const now = new Date();
  if (range === 'hour') return Math.floor(now.getTime() / 1000) - 3600;
  if (range === '5h')   return Math.floor(now.getTime() / 1000) - 5 * 3600;
  if (range === '24h')  return Math.floor(now.getTime() / 1000) - 24 * 3600;
  if (range === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return Math.floor(midnight.getTime() / 1000);
  }
  return null;
}

// The intraday sample tables (device_hr_samples, device_skin_temp_samples)
// aren't in the eager loadData() fetch (a week of samples is thousands of
// rows, and only these two charts need them) -- fetched on demand each time a
// sub-day range is selected.
async function fetchDeviceIntradaySamples(table, cutoffTs) {
  const { data, error } = await db.from(table)
    .select('*')
    .eq('user_id', currentUser.id)
    .gte('ts', cutoffTs)
    .order('ts');
  if (error) {
    console.error(`${table} fetch failed:`, error);
    return [];
  }
  return data || [];
}

// Line chart of avg heart rate with a shaded min–max band (same "band + solid
// avg line on top" treatment used for skin temp below). 'week' plots
// deviceVitalsData's daily rollup (one point/day, matching every other Device
// chart); the finer ranges plot intraday device_hr_samples instead, since a
// day only has one rollup point to show.
async function updateDeviceHrChart() {
  if (deviceHrChart) { deviceHrChart.destroy(); deviceHrChart = null; }

  const isIntraday = deviceHrRange !== 'week';
  const emptyEl = document.getElementById('deviceHrEmpty');

  let chartData;
  if (isIntraday) {
    const rows = await fetchDeviceIntradaySamples('device_hr_samples', deviceIntradayRangeCutoff(deviceHrRange));
    chartData = [...rows]
      .sort((a, b) => a.ts - b.ts)
      .map(e => ({
        x: new Date(e.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }),
        hr_avg: e.hr, hr_min: e.hr_min, hr_max: e.hr_max
      }));
    if (emptyEl) {
      emptyEl.textContent = deviceVitalsData.length > 0
        ? 'No heart rate samples in this window yet.'
        : 'No device data synced yet.';
    }
  } else {
    chartData = deviceVitalsChartData();
    if (emptyEl) emptyEl.textContent = 'No device data synced yet.';
  }

  deviceHrChart = renderDeviceChart(chartData, 'deviceHrChart', 'deviceHrEmpty', () => {
    const isMobile = window.innerWidth <= 768;

    const hasRange = chartData.some(d => d.hr_min != null || d.hr_max != null);
    const datasets = [];
    if (hasRange) {
      datasets.push({
        label: 'Max HR', data: chartData.map(d => d.hr_max),
        borderColor: 'transparent', backgroundColor: 'transparent',
        pointRadius: 0, fill: false, tension: 0.3
      });
      datasets.push({
        label: 'Min–Max Range', data: chartData.map(d => d.hr_min),
        borderColor: 'transparent', backgroundColor: 'rgba(255, 107, 107, 0.15)',
        pointRadius: 0, fill: '-1', tension: 0.3
      });
    }
    datasets.push({
      label: 'Avg HR', data: chartData.map(d => d.hr_avg),
      borderColor: '#FF6B6B', backgroundColor: 'transparent',
      tension: 0.3, fill: false,
      pointRadius: isIntraday ? 0 : 3,
      borderWidth: 2
    });

    const ctx = document.getElementById('deviceHrChart').getContext('2d');
    return new Chart(ctx, {
      type: 'line',
      data: { labels: chartData.map(d => d.x), datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: !isMobile, labels: { color: '#c4cad4' } },
          zoom: deviceChartZoomPlugin(chartData)
        },
        scales: {
          x: {
            // Daily rollup ('week') gets an initial recent-days window like
            // Steps/Skin Temp; intraday ranges are already a bounded window
            // the user picked, so leave those showing in full by default.
            ...(isIntraday ? {} : recentWindowScale(chartData)),
            ticks: { color: '#FFFFFF', maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
            grid: { color: 'rgba(250,250,250,0.4)' }
          },
          y: {
            ticks: { color: '#c4cad4' },
            grid: { color: 'rgba(250,250,250,0.4)' },
            title: { display: !isMobile, text: 'BPM', color: '#c4cad4' }
          }
        }
      }
    });
  });
}

// Line chart of avg skin temp with a shaded min–max band, same treatment as
// the Heart Rate chart above. 'week' plots deviceVitalsData's daily rollup
// (min/max band included); the finer ranges plot intraday
// device_skin_temp_samples instead, which only has one value per epoch (no
// min/max pair), so the band is naturally absent there -- hasRange below
// only turns on when min/max fields actually exist in chartData.
async function updateDeviceSkinTempChart() {
  if (deviceSkinTempChart) { deviceSkinTempChart.destroy(); deviceSkinTempChart = null; }

  const isIntraday = deviceSkinTempRange !== 'week';
  const emptyEl = document.getElementById('deviceSkinTempEmpty');

  let chartData;
  if (isIntraday) {
    const rows = await fetchDeviceIntradaySamples('device_skin_temp_samples', deviceIntradayRangeCutoff(deviceSkinTempRange));
    chartData = [...rows]
      .sort((a, b) => a.ts - b.ts)
      .map(e => ({
        x: new Date(e.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }),
        skin_temp_avg: e.skin_temp
      }));
    if (emptyEl) {
      emptyEl.textContent = deviceVitalsData.length > 0
        ? 'No skin temperature samples in this window yet.'
        : 'No device data synced yet.';
    }
  } else {
    chartData = deviceVitalsChartData();
    if (emptyEl) emptyEl.textContent = 'No device data synced yet.';
  }

  deviceSkinTempChart = renderDeviceChart(chartData, 'deviceSkinTempChart', 'deviceSkinTempEmpty', () => {
    const isMobile = window.innerWidth <= 768;

    const hasRange = chartData.some(d => d.skin_temp_min != null || d.skin_temp_max != null);
    const datasets = [];
    if (hasRange) {
      datasets.push({
        label: 'Max Temp', data: chartData.map(d => d.skin_temp_max),
        borderColor: 'transparent', backgroundColor: 'transparent',
        pointRadius: 0, fill: false, tension: 0.3
      });
      datasets.push({
        label: 'Min–Max Range', data: chartData.map(d => d.skin_temp_min),
        borderColor: 'transparent', backgroundColor: 'rgba(255, 149, 0, 0.15)',
        pointRadius: 0, fill: '-1', tension: 0.3
      });
    }
    datasets.push({
      label: 'Avg Temp', data: chartData.map(d => d.skin_temp_avg),
      borderColor: '#FF9500', backgroundColor: 'transparent',
      tension: 0.3, fill: false,
      pointRadius: isIntraday ? 0 : 3,
      borderWidth: 2
    });

    const ctx = document.getElementById('deviceSkinTempChart').getContext('2d');
    return new Chart(ctx, {
      type: 'line',
      data: { labels: chartData.map(d => d.x), datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: !isMobile, labels: { color: '#c4cad4' } },
          zoom: deviceChartZoomPlugin(chartData)
        },
        scales: {
          x: {
            ...(isIntraday ? {} : recentWindowScale(chartData)),
            ticks: { color: '#FFFFFF', maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
            grid: { color: 'rgba(250,250,250,0.4)' }
          },
          y: {
            ticks: { color: '#c4cad4' },
            grid: { color: 'rgba(250,250,250,0.4)' },
            title: { display: !isMobile, text: '°', color: '#c4cad4' }
          }
        }
      }
    });
  });
}
