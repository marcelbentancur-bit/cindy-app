(() => {
  'use strict';

  const STORAGE_SESSIONS = 'cindy_sessions_v1';
  const STORAGE_PREFS = 'cindy_prefs_v1';
  const TAP_DEBOUNCE_MS = 450;

  const EXERCISES = [
    { id: 'pullups', name: 'DOMINADAS', short: 'dom', label: 'Dominadas', reps: 5, color: '#ff4d5a' },
    { id: 'pushups', name: 'FLEXIONES', short: 'flex', label: 'Flexiones', reps: 10, color: '#4da3ff' },
    { id: 'squats', name: 'SENTADILLAS', short: 'sent', label: 'Sentadillas', reps: 15, color: '#34d399' }
  ];

  // --- DOM Helpers ---
  const $ = (id) => document.getElementById(id);
  const views = {
    home: $('view-home'),
    workout: $('view-workout'),
    partial: $('view-finish-partial'),
    summary: $('view-summary'),
    history: $('view-history')
  };

  // --- Persistent State ---
  let prefs = loadPrefs();
  let sessions = loadSessions();

  // --- Runtime State ---
  let activeView = 'home';
  let summaryReturnView = 'home';
  let historyFilter = '1200';
  let toastTimer = null;

  let audioCtx = null;
  let wakeLock = null;

  let workout = null;
  let countdownInterval = null;
  let tickInterval = null;
  let pendingFinish = null;
  let partialRepsValue = 0;

  // --- Initialization ---
  init();

  function init() {
    registerServiceWorker();
    bindEvents();
    applyPrefsUI();
    renderHome();
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function loadPrefs() {
    const defaults = { durationSec: 1200, sound: true, vibrate: true };
    try {
      const raw = localStorage.getItem(STORAGE_PREFS);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        durationSec: [600, 900, 1200, 1500].includes(parsed.durationSec) ? parsed.durationSec : 1200,
        sound: typeof parsed.sound === 'boolean' ? parsed.sound : true,
        vibrate: typeof parsed.vibrate === 'boolean' ? parsed.vibrate : true
      };
    } catch {
      return defaults;
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_PREFS, JSON.stringify(prefs));
    } catch {}
  }

  function loadSessions() {
    try {
      const raw = localStorage.getItem(STORAGE_SESSIONS);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveSessions() {
    try {
      localStorage.setItem(STORAGE_SESSIONS, JSON.stringify(sessions));
    } catch {
      showToast('No se pudo guardar en el dispositivo');
    }
  }

  // --- Navigation ---
  function showView(name) {
    activeView = name;
    Object.entries(views).forEach(([key, el]) => {
      el.classList.toggle('active', key === name);
    });
    window.scrollTo(0, 0);
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  // --- Formatting Helpers ---
  function formatMMSS(totalSec) {
    const clamped = Math.max(0, Math.ceil(totalSec));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function formatBlockTimer(ms) {
    const clamped = Math.max(0, ms);
    const totalSec = Math.floor(clamped / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
  }

  function formatShortSec(ms) {
    if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
    return `${(ms / 1000).toFixed(1)}s`;
  }

  function formatDurationLabel(sec) {
    return `${Math.round(sec / 60)} min`;
  }

  function formatDateLong(iso) {
    try {
      return new Intl.DateTimeFormat('es-AR', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(iso));
    } catch {
      return iso;
    }
  }

  function formatDateShort(iso) {
    try {
      return new Intl.DateTimeFormat('es-AR', {
        day: 'numeric',
        month: 'numeric'
      }).format(new Date(iso));
    } catch {
      return '';
    }
  }

  function formatScore(session) {
    const s = session.summary;
    const parts = [];
    parts.push(`${s.fullRounds} ${s.fullRounds === 1 ? 'ronda' : 'rondas'}`);

    const startExtra = s.fullRounds * 3;
    const extraBlocks = session.blocks.slice(startExtra);
    extraBlocks.forEach((b) => {
      const ex = EXERCISES[b.exerciseIndex];
      if (ex) parts.push(`${b.reps} ${ex.short}`);
    });
    if (session.partial && session.partial.reps > 0) {
      const ex = EXERCISES[session.partial.exerciseIndex];
      if (ex) parts.push(`${session.partial.reps} ${ex.short}`);
    }
    return parts.join(' + ');
  }

  function computeSummary(blocks, partial) {
    const repsByExercise = { pullups: 0, pushups: 0, squats: 0 };
    const msSum = { pullups: 0, pushups: 0, squats: 0 };
    const counts = { pullups: 0, pushups: 0, squats: 0 };

    blocks.forEach((b) => {
      repsByExercise[b.exerciseId] += b.reps;
      msSum[b.exerciseId] += b.durationMs;
      counts[b.exerciseId] += 1;
    });

    if (partial && partial.reps > 0) {
      repsByExercise[partial.exerciseId] += partial.reps;
    }

    const fullRounds = Math.floor(blocks.length / 3);
    const extraBlocks = blocks.length % 3;
    const totalReps = repsByExercise.pullups + repsByExercise.pushups + repsByExercise.squats;

    const avgMsByExercise = {
      pullups: counts.pullups > 0 ? msSum.pullups / counts.pullups : null,
      pushups: counts.pushups > 0 ? msSum.pushups / counts.pushups : null,
      squats: counts.squats > 0 ? msSum.squats / counts.squats : null
    };

    let avgRoundMs = null;
    if (fullRounds > 0) {
      let roundSum = 0;
      for (let i = 0; i < fullRounds * 3; i++) {
        roundSum += blocks[i].durationMs;
      }
      avgRoundMs = roundSum / fullRounds;
    }

    return {
      fullRounds,
      extraBlocks,
      totalReps,
      repsByExercise,
      avgMsByExercise,
      avgRoundMs
    };
  }

  // --- Audio & Vibration ---
  function ensureAudio() {
    if (!prefs.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    } catch {}
  }

  function playTone(freq, duration = 0.09, type = 'sine', volume = 0.16, delay = 0) {
    if (!prefs.sound || !audioCtx) return;
    try {
      const start = audioCtx.currentTime + delay;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    } catch {}
  }

  function buzz(pattern) {
    if (!prefs.vibrate || !navigator.vibrate) return;
    try {
      navigator.vibrate(pattern);
    } catch {}
  }

  function soundCountdownTick(isGo) {
    if (isGo) {
      playTone(880, 0.24, 'triangle', 0.22);
      buzz(90);
    } else {
      playTone(440, 0.1, 'sine', 0.15);
      buzz(30);
    }
  }

  function soundTap(roundCompleted) {
    if (roundCompleted) {
      playTone(660, 0.09, 'triangle', 0.18, 0);
      playTone(880, 0.14, 'triangle', 0.2, 0.09);
      buzz([40, 40, 75]);
    } else {
      playTone(520, 0.075, 'triangle', 0.16);
      buzz(45);
    }
  }

  function soundFinish() {
    playTone(587.33, 0.18, 'triangle', 0.22, 0);
    playTone(739.99, 0.18, 'triangle', 0.22, 0.16);
    playTone(880, 0.42, 'triangle', 0.24, 0.32);
    buzz([180, 80, 180, 80, 320]);
  }

  // --- Wake Lock ---
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      if (wakeLock) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch {}
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      if (workout && workout.state === 'running') {
        requestWakeLock();
        updateWorkoutTimers();
      }
    }
  }

  // --- Event Binding ---
  function bindEvents() {
    // Duration pills on Home
    document.querySelectorAll('#view-home .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.durationSec = Number(btn.dataset.duration);
        savePrefs();
        applyPrefsUI();
        renderHome();
      });
    });

    $('toggle-sound').addEventListener('click', () => {
      prefs.sound = !prefs.sound;
      savePrefs();
      applyPrefsUI();
      if (prefs.sound) {
        ensureAudio();
        playTone(520, 0.07, 'triangle', 0.12);
      }
    });

    $('toggle-vibrate').addEventListener('click', () => {
      prefs.vibrate = !prefs.vibrate;
      savePrefs();
      applyPrefsUI();
      if (prefs.vibrate) buzz(35);
    });

    $('btn-start').addEventListener('click', startWorkoutFlow);

    $('btn-open-history').addEventListener('click', () => {
      historyFilter = String(prefs.durationSec);
      renderHistory();
      showView('history');
    });

    // Workout controls (stopPropagation so taps never count as reps)
    const tapZone = $('tap-zone');
    tapZone.addEventListener('click', handleTapZone);
    tapZone.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        handleTapZone();
      }
    });

    $('btn-undo').addEventListener('click', (e) => {
      e.stopPropagation();
      undoLastBlock();
    });

    $('btn-pause').addEventListener('click', (e) => {
      e.stopPropagation();
      pauseWorkout();
    });

    $('btn-finish-early').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!workout || workout.state !== 'running') return;
      if (workout.blocks.length === 0) {
        const ok = confirm('Aún no completaste ninguna serie. ¿Querés descartar el entrenamiento?');
        if (ok) cancelAndGoHome();
        return;
      }
      const ok = confirm('¿Terminar ahora y guardar el entrenamiento?');
      if (ok) finishWorkout('early');
    });

    $('btn-cancel-countdown').addEventListener('click', (e) => {
      e.stopPropagation();
      cancelAndGoHome();
    });

    $('btn-resume').addEventListener('click', resumeWorkout);
    $('btn-pause-finish').addEventListener('click', () => finishWorkout('early'));
    $('btn-pause-discard').addEventListener('click', () => {
      const ok = confirm('¿Descartar este entrenamiento sin guardar?');
      if (ok) cancelAndGoHome();
    });

    // Partial finish view
    $('partial-dec').addEventListener('click', () => setPartialReps(partialRepsValue - 1));
    $('partial-inc').addEventListener('click', () => setPartialReps(partialRepsValue + 1));
    $('btn-save-session').addEventListener('click', commitPendingSession);
    $('btn-discard-session').addEventListener('click', () => {
      const ok = confirm('¿Descartar este entrenamiento sin guardar?');
      if (ok) {
        pendingFinish = null;
        renderHome();
        showView('home');
      }
    });

    // Summary view
    $('btn-summary-back').addEventListener('click', () => {
      if (summaryReturnView === 'history') {
        renderHistory();
        showView('history');
      } else {
        renderHome();
        showView('home');
      }
    });
    $('btn-summary-history').addEventListener('click', () => {
      renderHistory();
      showView('history');
    });
    $('btn-summary-home').addEventListener('click', () => {
      renderHome();
      showView('home');
    });

    // History view
    $('btn-history-home').addEventListener('click', () => {
      renderHome();
      showView('home');
    });

    document.querySelectorAll('.filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        historyFilter = btn.dataset.filter;
        renderHistory();
      });
    });

    $('btn-export').addEventListener('click', exportJSON);
    $('input-import').addEventListener('change', importJSON);
  }

  // --- Home View ---
  function applyPrefsUI() {
    document.querySelectorAll('#view-home .pill').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.duration) === prefs.durationSec);
    });

    const soundBtn = $('toggle-sound');
    soundBtn.classList.toggle('active', prefs.sound);
    soundBtn.setAttribute('aria-pressed', String(prefs.sound));
    $('sound-icon').textContent = prefs.sound ? '🔊' : '🔇';

    const vibBtn = $('toggle-vibrate');
    vibBtn.classList.toggle('active', prefs.vibrate);
    vibBtn.setAttribute('aria-pressed', String(prefs.vibrate));
    $('vibrate-icon').textContent = prefs.vibrate ? '📳' : '📴';
  }

  function getBestSession(durationSec) {
    const filtered = sessions.filter((s) => s.durationSec === durationSec);
    if (filtered.length === 0) return null;
    return filtered.reduce((best, cur) =>
      cur.summary.totalReps > best.summary.totalReps ? cur : best
    );
  }

  function renderHome() {
    $('pb-duration-label').textContent = formatDurationLabel(prefs.durationSec);
    $('history-count-badge').textContent = String(sessions.length);

    const best = getBestSession(prefs.durationSec);
    if (best) {
      $('pb-value').textContent = formatScore(best);
      $('pb-sub').textContent = `${best.summary.totalReps} reps totales · ${formatDateShort(best.date)}`;
    } else {
      $('pb-value').textContent = '—';
      $('pb-sub').textContent = 'Aún no hay entrenamientos en esta duración';
    }
  }

  // --- Workout Flow ---
  function startWorkoutFlow() {
    ensureAudio(); // Must run inside click gesture for mobile Chrome
    clearTimers();

    workout = {
      state: 'countdown',
      durationSec: prefs.durationSec,
      endTimeMs: 0,
      blockStartTimeMs: 0,
      pausedRemainingMs: prefs.durationSec * 1000,
      pausedBlockElapsedMs: 0,
      currentRound: 1,
      exerciseIndex: 0,
      blocks: [],
      lastTapMs: 0
    };

    renderWorkoutScreen();
    $('overlay-pause').classList.add('hidden');
    $('overlay-countdown').classList.remove('hidden');
    $('workout-timer').classList.remove('urgent');
    $('workout-timer').textContent = formatMMSS(workout.durationSec);
    $('workout-progress-bar').style.width = '0%';
    $('wk-block-timer').textContent = '00:00.0';
    $('wk-last-split').textContent = '';
    showView('workout');
    requestWakeLock();

    let count = 3;
    $('countdown-label').textContent = 'Preparate para';
    $('countdown-exercise').textContent = '5 Dominadas';
    $('countdown-number').textContent = String(count);
    soundCountdownTick(false);

    countdownInterval = setInterval(() => {
      count -= 1;
      if (count > 0) {
        $('countdown-number').textContent = String(count);
        soundCountdownTick(false);
      } else if (count === 0) {
        $('countdown-label').textContent = '¡Dale!';
        $('countdown-number').textContent = '¡YA!';
        soundCountdownTick(true);
      } else {
        clearInterval(countdownInterval);
        countdownInterval = null;
        beginActiveWorkout();
      }
    }, 850);
  }

  function beginActiveWorkout() {
    if (!workout) return;
    const now = Date.now();
    workout.state = 'running';
    workout.endTimeMs = now + workout.durationSec * 1000;
    workout.blockStartTimeMs = now;
    $('overlay-countdown').classList.add('hidden');
    renderWorkoutScreen();
    updateWorkoutTimers();
    tickInterval = setInterval(updateWorkoutTimers, 80);
  }

  function clearTimers() {
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    if (tickInterval) {
      clearInterval(tickInterval);
      tickInterval = null;
    }
  }

  function cancelAndGoHome() {
    clearTimers();
    releaseWakeLock();
    workout = null;
    $('overlay-countdown').classList.add('hidden');
    $('overlay-pause').classList.add('hidden');
    renderHome();
    showView('home');
  }

  function getCompletedReps(blocks) {
    return blocks.reduce((acc, b) => acc + b.reps, 0);
  }

  function renderWorkoutScreen() {
    if (!workout) return;
    const ex = EXERCISES[workout.exerciseIndex];
    const nextIdx = (workout.exerciseIndex + 1) % 3;
    const nextEx = EXERCISES[nextIdx];

    views.workout.setAttribute('data-exercise', ex.id);
    $('wk-round').textContent = `RONDA ${workout.currentRound}`;
    $('wk-total-reps').textContent = `${getCompletedReps(workout.blocks)} reps`;
    $('wk-target-reps').textContent = String(ex.reps);
    $('wk-exercise-name').textContent = ex.name;
    $('wk-next-name').textContent = `${nextEx.reps} ${nextEx.label}`;
    $('btn-undo').disabled = workout.blocks.length === 0;

    if (workout.blocks.length > 0) {
      const last = workout.blocks[workout.blocks.length - 1];
      const lastEx = EXERCISES[last.exerciseIndex];
      $('wk-last-split').textContent = `Último: ${lastEx.label} en ${formatShortSec(last.durationMs)}`;
    } else {
      $('wk-last-split').textContent = '';
    }
  }

  function updateWorkoutTimers() {
    if (!workout || workout.state !== 'running') return;
    const now = Date.now();
    const remainingMs = workout.endTimeMs - now;

    if (remainingMs <= 0) {
      $('workout-timer').textContent = '00:00';
      $('workout-progress-bar').style.width = '100%';
      finishWorkout('timeout');
      return;
    }

    const totalMs = workout.durationSec * 1000;
    const progressPct = Math.min(100, Math.max(0, ((totalMs - remainingMs) / totalMs) * 100));

    const timerEl = $('workout-timer');
    timerEl.textContent = formatMMSS(remainingMs / 1000);
    timerEl.classList.toggle('urgent', remainingMs <= 60000);
    $('workout-progress-bar').style.width = `${progressPct}%`;
    $('wk-block-timer').textContent = formatBlockTimer(now - workout.blockStartTimeMs);
  }

  function handleTapZone() {
    if (!workout || workout.state !== 'running') return;
    const now = Date.now();
    if (now - workout.lastTapMs < TAP_DEBOUNCE_MS) return;
    workout.lastTapMs = now;

    const ex = EXERCISES[workout.exerciseIndex];
    const blockDurationMs = Math.max(0, now - workout.blockStartTimeMs);

    workout.blocks.push({
      round: workout.currentRound,
      exerciseIndex: workout.exerciseIndex,
      exerciseId: ex.id,
      reps: ex.reps,
      durationMs: blockDurationMs
    });

    const roundCompleted = workout.exerciseIndex === 2;
    if (roundCompleted) {
      workout.exerciseIndex = 0;
      workout.currentRound += 1;
    } else {
      workout.exerciseIndex += 1;
    }

    workout.blockStartTimeMs = now;
    soundTap(roundCompleted);

    // Visual pulse feedback
    const tapZone = $('tap-zone');
    tapZone.classList.remove('tapped');
    void tapZone.offsetWidth;
    tapZone.classList.add('tapped');

    renderWorkoutScreen();
    updateWorkoutTimers();
  }

  function undoLastBlock() {
    if (!workout || workout.state !== 'running' || workout.blocks.length === 0) return;
    const popped = workout.blocks.pop();
    workout.currentRound = popped.round;
    workout.exerciseIndex = popped.exerciseIndex;
    workout.blockStartTimeMs -= popped.durationMs;
    workout.lastTapMs = 0;
    playTone(340, 0.08, 'sine', 0.14);
    buzz(30);
    renderWorkoutScreen();
    updateWorkoutTimers();
    showToast(`Deshecho: ${EXERCISES[popped.exerciseIndex].label}`);
  }

  function pauseWorkout() {
    if (!workout || workout.state !== 'running') return;
    const now = Date.now();
    workout.state = 'paused';
    workout.pausedRemainingMs = Math.max(0, workout.endTimeMs - now);
    workout.pausedBlockElapsedMs = Math.max(0, now - workout.blockStartTimeMs);
    clearInterval(tickInterval);
    tickInterval = null;
    releaseWakeLock();

    $('pause-info').textContent = `Ronda ${workout.currentRound} · ${getCompletedReps(workout.blocks)} reps · ${formatMMSS(workout.pausedRemainingMs / 1000)} restante`;
    $('overlay-pause').classList.remove('hidden');
  }

  function resumeWorkout() {
    if (!workout || workout.state !== 'paused') return;
    const now = Date.now();
    workout.state = 'running';
    workout.endTimeMs = now + workout.pausedRemainingMs;
    workout.blockStartTimeMs = now - workout.pausedBlockElapsedMs;
    $('overlay-pause').classList.add('hidden');
    requestWakeLock();
    updateWorkoutTimers();
    tickInterval = setInterval(updateWorkoutTimers, 80);
  }

  function finishWorkout(reason) {
    if (!workout) return;
    const now = Date.now();
    const isPaused = workout.state === 'paused';
    const remainingMs = isPaused
      ? workout.pausedRemainingMs
      : Math.max(0, workout.endTimeMs - now);
    const blockElapsedMs = isPaused
      ? workout.pausedBlockElapsedMs
      : Math.max(0, now - workout.blockStartTimeMs);

    clearTimers();
    releaseWakeLock();
    $('overlay-pause').classList.add('hidden');
    $('overlay-countdown').classList.add('hidden');

    if (reason === 'timeout') {
      soundFinish();
    } else {
      playTone(587.33, 0.14, 'triangle', 0.18, 0);
      playTone(783.99, 0.22, 'triangle', 0.2, 0.12);
      buzz([100, 60, 140]);
    }

    const elapsedSec = reason === 'timeout'
      ? workout.durationSec
      : Math.max(1, Math.round((workout.durationSec * 1000 - remainingMs) / 1000));

    pendingFinish = {
      reason,
      date: new Date().toISOString(),
      durationSec: workout.durationSec,
      elapsedSec,
      blocks: workout.blocks.slice(),
      currentRound: workout.currentRound,
      exerciseIndex: workout.exerciseIndex,
      partialDurationMs: blockElapsedMs
    };
    workout = null;

    openPartialView();
  }

  // --- Partial Reps View ---
  function openPartialView() {
    if (!pendingFinish) return;
    const ex = EXERCISES[pendingFinish.exerciseIndex];
    const maxPartial = ex.reps - 1;

    $('finish-kicker').textContent = pendingFinish.reason === 'timeout'
      ? '⏱ ¡Tiempo cumplido!'
      : '🏁 Entrenamiento finalizado';
    $('partial-exercise-label').textContent = `${ex.reps} ${ex.label}`;
    $('partial-round-label').textContent = ` (Ronda ${pendingFinish.currentRound})`;
    $('partial-max-label').textContent = `/ ${maxPartial}`;

    const grid = $('partial-quick-grid');
    grid.innerHTML = '';
    for (let i = 0; i <= maxPartial; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-num';
      btn.dataset.val = String(i);
      btn.textContent = String(i);
      btn.addEventListener('click', () => setPartialReps(i));
      grid.appendChild(btn);
    }

    setPartialReps(0);
    showView('partial');
  }

  function setPartialReps(val) {
    if (!pendingFinish) return;
    const ex = EXERCISES[pendingFinish.exerciseIndex];
    const maxPartial = ex.reps - 1;
    partialRepsValue = Math.max(0, Math.min(maxPartial, val));

    $('partial-value').textContent = String(partialRepsValue);
    $('partial-dec').disabled = partialRepsValue <= 0;
    $('partial-inc').disabled = partialRepsValue >= maxPartial;

    document.querySelectorAll('#partial-quick-grid .quick-num').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.val) === partialRepsValue);
    });

    const baseReps = getCompletedReps(pendingFinish.blocks);
    $('partial-total-preview').textContent = `${baseReps + partialRepsValue} reps`;
  }

  function commitPendingSession() {
    if (!pendingFinish) return;
    const ex = EXERCISES[pendingFinish.exerciseIndex];
    const partial = partialRepsValue > 0
      ? {
          round: pendingFinish.currentRound,
          exerciseIndex: pendingFinish.exerciseIndex,
          exerciseId: ex.id,
          reps: partialRepsValue,
          durationMs: pendingFinish.partialDurationMs
        }
      : null;

    const summary = computeSummary(pendingFinish.blocks, partial);

    if (summary.totalReps === 0) {
      showToast('No hay repeticiones para guardar');
      pendingFinish = null;
      renderHome();
      showView('home');
      return;
    }

    const prevBest = getBestSession(pendingFinish.durationSec);
    const isPR = !prevBest || summary.totalReps > prevBest.summary.totalReps;

    const session = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      date: pendingFinish.date,
      durationSec: pendingFinish.durationSec,
      elapsedSec: pendingFinish.elapsedSec,
      blocks: pendingFinish.blocks,
      partial,
      summary
    };

    sessions.push(session);
    saveSessions();
    pendingFinish = null;

    historyFilter = String(session.durationSec);
    summaryReturnView = 'home';
    renderSummary(session, isPR);
    showView('summary');
  }

  // --- Summary View ---
  function renderSummary(session, isPR) {
    const s = session.summary;
    $('sum-pr-badge').classList.toggle('hidden', !isPR);
    $('sum-date').textContent = formatDateLong(session.date);
    $('sum-score').textContent = formatScore(session);

    const plannedLabel = formatDurationLabel(session.durationSec);
    $('sum-duration').textContent = session.elapsedSec < session.durationSec - 2
      ? `Meta ${plannedLabel} · Detenido en ${formatMMSS(session.elapsedSec)}`
      : `${plannedLabel} completados`;

    $('sum-total-reps').textContent = String(s.totalReps);
    $('sum-reps-pullups').textContent = String(s.repsByExercise.pullups);
    $('sum-reps-pushups').textContent = String(s.repsByExercise.pushups);
    $('sum-reps-squats').textContent = String(s.repsByExercise.squats);

    $('sum-avg-pullups').textContent = s.avgMsByExercise.pullups !== null ? `prom ${formatShortSec(s.avgMsByExercise.pullups)}` : '—';
    $('sum-avg-pushups').textContent = s.avgMsByExercise.pushups !== null ? `prom ${formatShortSec(s.avgMsByExercise.pushups)}` : '—';
    $('sum-avg-squats').textContent = s.avgMsByExercise.squats !== null ? `prom ${formatShortSec(s.avgMsByExercise.squats)}` : '—';

    $('sum-avg-round').textContent = s.avgRoundMs !== null ? formatShortSec(s.avgRoundMs) : '—';

    // Round-by-round breakdown
    const tbody = $('sum-rounds-body');
    tbody.innerHTML = '';

    const roundsMap = new Map();
    const getRow = (r) => {
      if (!roundsMap.has(r)) roundsMap.set(r, { pullups: null, pushups: null, squats: null });
      return roundsMap.get(r);
    };

    session.blocks.forEach((b) => {
      const row = getRow(b.round);
      row[b.exerciseId] = { text: formatShortSec(b.durationMs), ms: b.durationMs, partial: false };
    });

    if (session.partial && session.partial.reps > 0) {
      const row = getRow(session.partial.round);
      row[session.partial.exerciseId] = { text: `${session.partial.reps} reps`, ms: null, partial: true };
    }

    const roundNums = Array.from(roundsMap.keys()).sort((a, b) => a - b);
    if (roundNums.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="5" class="empty-inline">Sin rondas registradas</td>`;
      tbody.appendChild(tr);
      return;
    }

    roundNums.forEach((r) => {
      const data = roundsMap.get(r);
      const tr = document.createElement('tr');

      const tdRound = document.createElement('td');
      tdRound.textContent = String(r);
      tr.appendChild(tdRound);

      let totalMs = 0;
      let completeCount = 0;

      ['pullups', 'pushups', 'squats'].forEach((key) => {
        const td = document.createElement('td');
        const cell = data[key];
        if (!cell) {
          td.textContent = '—';
          td.className = 'muted';
        } else {
          td.textContent = cell.text;
          if (cell.partial) {
            td.className = 'partial-cell';
          } else {
            totalMs += cell.ms;
            completeCount += 1;
          }
        }
        tr.appendChild(td);
      });

      const tdTotal = document.createElement('td');
      tdTotal.textContent = completeCount === 3 ? formatShortSec(totalMs) : (totalMs > 0 ? `${formatShortSec(totalMs)}*` : '—');
      if (completeCount < 3) tdTotal.className = 'muted';
      tr.appendChild(tdTotal);

      tbody.appendChild(tr);
    });
  }

  // --- History & Evolution Charts ---
  function renderHistory() {
    document.querySelectorAll('.filter-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === historyFilter);
    });

    const filtered = (historyFilter === 'all'
      ? sessions.slice()
      : sessions.filter((s) => String(s.durationSec) === historyFilter)
    ).sort((a, b) => new Date(a.date) - new Date(b.date)); // oldest -> newest for charts

    renderRepsChart(filtered);
    renderTimesChart(filtered);
    renderHistoryList(filtered.slice().reverse()); // newest -> oldest for list
  }

  function renderRepsChart(list) {
    const container = $('chart-reps');
    const deltaEl = $('chart-reps-delta');

    if (list.length === 0) {
      container.innerHTML = `<div class="chart-empty">Todavía no hay entrenamientos para mostrar.<br>Completá tu primer reto Cindy para ver tu evolución.</div>`;
      deltaEl.textContent = '—';
      deltaEl.className = 'delta-pill neutral';
      return;
    }

    const values = list.map((s) => s.summary.totalReps);
    const first = values[0];
    const last = values[values.length - 1];
    const diff = last - first;

    if (list.length === 1) {
      deltaEl.textContent = `${last} reps`;
      deltaEl.className = 'delta-pill neutral';
    } else if (diff > 0) {
      deltaEl.textContent = `+${diff} reps`;
      deltaEl.className = 'delta-pill up';
    } else if (diff < 0) {
      deltaEl.textContent = `${diff} reps`;
      deltaEl.className = 'delta-pill down';
    } else {
      deltaEl.textContent = `0 reps`;
      deltaEl.className = 'delta-pill neutral';
    }

    const W = 340;
    const H = 175;
    const padL = 38;
    const padR = 16;
    const padT = 18;
    const padB = 30;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const minRaw = Math.min(...values);
    const maxRaw = Math.max(...values);
    const spread = maxRaw - minRaw;
    const yMin = spread === 0 ? Math.max(0, minRaw - Math.max(10, Math.round(minRaw * 0.2))) : Math.max(0, Math.floor(minRaw - spread * 0.18));
    const yMax = spread === 0 ? maxRaw + Math.max(10, Math.round(maxRaw * 0.2)) : Math.ceil(maxRaw + spread * 0.18);
    const yRange = yMax - yMin || 1;

    const getX = (i) => list.length === 1 ? padL + innerW / 2 : padL + (i / (list.length - 1)) * innerW;
    const getY = (v) => padT + innerH - ((v - yMin) / yRange) * innerH;

    let svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de repeticiones totales">`;
    svg += `<defs><linearGradient id="repsAreaGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#34d399" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#34d399" stop-opacity="0.0"/>
    </linearGradient></defs>`;

    // Gridlines (3)
    const ticks = [yMin, Math.round((yMin + yMax) / 2), yMax];
    ticks.forEach((t) => {
      const y = getY(t);
      svg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.08)" stroke-dasharray="3 3"/>`;
      svg += `<text x="${padL - 7}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#94a3b8">${t}</text>`;
    });

    const pts = list.map((s, i) => ({
      x: getX(i),
      y: getY(s.summary.totalReps),
      val: s.summary.totalReps,
      date: formatDateShort(s.date)
    }));

    if (pts.length >= 2) {
      const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
      const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;
      svg += `<path d="${areaPath}" fill="url(#repsAreaGrad)"/>`;
      svg += `<path d="${linePath}" fill="none" stroke="#34d399" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    }

    const labelStep = Math.max(1, Math.ceil(pts.length / 5));
    pts.forEach((p, i) => {
      const showValueLabel = pts.length <= 7 || i === 0 || i === pts.length - 1;
      svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="#0b0d12" stroke="#34d399" stroke-width="2.2"/>`;
      if (showValueLabel) {
        svg += `<text x="${p.x.toFixed(1)}" y="${(p.y - 9).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#f3f5f9">${p.val}</text>`;
      }
      if (i % labelStep === 0 || i === pts.length - 1) {
        svg += `<text x="${p.x.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#94a3b8">${p.date}</text>`;
      }
    });

    svg += `</svg>`;
    container.innerHTML = svg;
  }

  function renderTimesChart(list) {
    const container = $('chart-times');
    const legend = $('chart-times-legend');

    const allVals = [];
    list.forEach((s) => {
      EXERCISES.forEach((ex) => {
        const ms = s.summary.avgMsByExercise[ex.id];
        if (ms !== null && ms !== undefined) allVals.push(ms / 1000);
      });
    });

    if (list.length === 0 || allVals.length === 0) {
      container.innerHTML = `<div class="chart-empty">Completá al menos una serie para comparar tus tiempos promedio.</div>`;
      legend.innerHTML = '';
      return;
    }

    const W = 340;
    const H = 175;
    const padL = 38;
    const padR = 16;
    const padT = 16;
    const padB = 30;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const minRaw = Math.min(...allVals);
    const maxRaw = Math.max(...allVals);
    const spread = maxRaw - minRaw;
    const yMin = spread === 0 ? Math.max(0, minRaw - 2) : Math.max(0, Math.floor(minRaw - spread * 0.16));
    const yMax = spread === 0 ? maxRaw + 2 : Math.ceil(maxRaw + spread * 0.16);
    const yRange = yMax - yMin || 1;

    const getX = (i) => list.length === 1 ? padL + innerW / 2 : padL + (i / (list.length - 1)) * innerW;
    const getY = (v) => padT + innerH - ((v - yMin) / yRange) * innerH;

    let svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de tiempo promedio por serie">`;

    const ticks = [yMin, Number(((yMin + yMax) / 2).toFixed(1)), yMax];
    ticks.forEach((t) => {
      const y = getY(t);
      svg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.08)" stroke-dasharray="3 3"/>`;
      svg += `<text x="${padL - 7}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#94a3b8">${t}s</text>`;
    });

    const legendHTML = [];

    EXERCISES.forEach((ex) => {
      const pts = [];
      list.forEach((s, i) => {
        const ms = s.summary.avgMsByExercise[ex.id];
        if (ms !== null && ms !== undefined) {
          pts.push({ x: getX(i), y: getY(ms / 1000), sec: ms / 1000 });
        }
      });

      if (pts.length >= 2) {
        const path = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
        svg += `<path d="${path}" fill="none" stroke="${ex.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`;
      }
      pts.forEach((p) => {
        svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="#0b0d12" stroke="${ex.color}" stroke-width="2"/>`;
      });

      let valText = '—';
      let deltaText = 'sin datos';
      let deltaCls = '';
      if (pts.length >= 1) {
        const last = pts[pts.length - 1].sec;
        valText = `${last.toFixed(1)}s`;
        if (pts.length >= 2) {
          const diff = last - pts[0].sec;
          if (Math.abs(diff) < 0.05) {
            deltaText = 'igual';
          } else if (diff < 0) {
            deltaText = `${diff.toFixed(1)}s más rápido`;
            deltaCls = 'good';
          } else {
            deltaText = `+${diff.toFixed(1)}s`;
            deltaCls = 'bad';
          }
        } else {
          deltaText = '1ª marca';
        }
      }

      legendHTML.push(`
        <div class="legend-item">
          <div class="legend-name"><span class="legend-dot" style="background:${ex.color}"></span>${ex.label.slice(0, 4)}</div>
          <div class="legend-val">${valText}</div>
          <div class="legend-delta ${deltaCls}">${deltaText}</div>
        </div>
      `);
    });

    const labelStep = Math.max(1, Math.ceil(list.length / 5));
    list.forEach((s, i) => {
      if (i % labelStep === 0 || i === list.length - 1) {
        svg += `<text x="${getX(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#94a3b8">${formatDateShort(s.date)}</text>`;
      }
    });

    svg += `</svg>`;
    container.innerHTML = svg;
    legend.innerHTML = legendHTML.join('');
  }

  function renderHistoryList(list) {
    const container = $('history-list');
    container.innerHTML = '';

    if (list.length === 0) {
      container.innerHTML = `<div class="card chart-empty">No hay sesiones guardadas en este filtro.</div>`;
      return;
    }

    list.forEach((session) => {
      const card = document.createElement('div');
      card.className = 'history-card';

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'history-main';
      mainBtn.addEventListener('click', () => {
        summaryReturnView = 'history';
        renderSummary(session, false);
        showView('summary');
      });

      const s = session.summary;
      mainBtn.innerHTML = `
        <div class="history-top">
          <span class="history-date">${formatDateLong(session.date)}</span>
          <span class="history-dur">${formatDurationLabel(session.durationSec)}</span>
        </div>
        <div class="history-score">${formatScore(session)}</div>
        <div class="history-meta">
          <span><strong>${s.totalReps}</strong> reps</span>
          <span class="c-red">D ${formatShortSec(s.avgMsByExercise.pullups)}</span>
          <span class="c-blue">F ${formatShortSec(s.avgMsByExercise.pushups)}</span>
          <span class="c-green">S ${formatShortSec(s.avgMsByExercise.squats)}</span>
        </div>
      `;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'history-del';
      delBtn.title = 'Eliminar sesión';
      delBtn.setAttribute('aria-label', 'Eliminar sesión');
      delBtn.textContent = '🗑';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!confirm('¿Eliminar esta sesión del historial?')) return;
        sessions = sessions.filter((x) => x.id !== session.id);
        saveSessions();
        renderHistory();
        renderHome();
        showToast('Sesión eliminada');
      });

      card.appendChild(mainBtn);
      card.appendChild(delBtn);
      container.appendChild(card);
    });
  }

  // --- Backup JSON ---
  function exportJSON() {
    if (sessions.length === 0) {
      showToast('No hay sesiones para exportar');
      return;
    }
    const payload = {
      app: 'cindy-pwa',
      version: 1,
      exportedAt: new Date().toISOString(),
      sessions
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cindy-historial-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Historial exportado');
  }

  function importJSON(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const incoming = Array.isArray(parsed) ? parsed : parsed.sessions;
        if (!Array.isArray(incoming)) throw new Error('invalid');

        const byId = new Map(sessions.map((s) => [s.id, s]));
        let added = 0;
        incoming.forEach((item) => {
          if (item && typeof item.id === 'string' && item.summary && Array.isArray(item.blocks)) {
            if (!byId.has(item.id)) {
              byId.set(item.id, item);
              added += 1;
            }
          }
        });

        sessions = Array.from(byId.values()).sort((a, b) => new Date(a.date) - new Date(b.date));
        saveSessions();
        renderHistory();
        renderHome();
        showToast(added > 0 ? `Importadas ${added} sesiones` : 'No había sesiones nuevas');
      } catch {
        showToast('Archivo JSON inválido');
      }
    };
    reader.readAsText(file);
  }
})();
