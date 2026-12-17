// ==========================================================
// script.js: the Bowling Speed Meter (Lab 3)
// Nafis Abdullah Chowdhury, STEM205
// ==========================================================


// ---------- 1. Cricket and physics numbers ----------

const FULL_PITCH = 20.12;      // metres from stumps to stumps (22 yards)
const CREASE_GAP = 1.22;       // the popping crease is 1.22 m in front of the stumps
const RELEASE_UNCERTAINTY = 0.5; // bowlers let go up to about half a metre either side of the crease

// Air drag slows the ball a little more every metre.
// A cricket ball's terminal velocity is about 123 km/h (34.2 m/s),
// which gives a drag constant of g / v^2 = 9.81 / 34.2^2 = about 0.0084 per metre.
const DRAG_PER_METRE = 0.0084;

// Where the ball bounces, measured back from the batter's stumps (metres)
const BOUNCE_DISTANCE = { full: 3, good: 6, short: 9 };

// How much speed the ball keeps after bouncing, depending on the pitch
// (research on county pitches found 93% on fast pitches down to 85% on slow ones)
const SPEED_KEPT_AFTER_BOUNCE = { fast: 0.93, average: 0.89, slow: 0.85 };

const KMH_PER_MS = 3.6;
const KMH_PER_MPH = 1.609344;
const FASTEST_EVER_KMH = 161.3; // Shoaib Akhtar, 2003

const COMMON_FRAME_RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 180, 240, 480, 960];


// ---------- 2. Finding things on the page ----------

const $ = function (id) { return document.getElementById(id); };

const video = $("video");
const videoInput = $("video-input");
const scrubber = $("scrubber");
const fpsSelect = $("fps-select");
const slowmoSelect = $("slowmo-select");
const playButton = $("play-button");
const rateSelect = $("rate-select");
const zoomSelect = $("zoom-select");

const supportsFrameCallback = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;


// ---------- 3. What the app remembers while you use it ----------

const state = {
  mode: "video",          // "video" or "manual"
  detectedFps: null,      // frame rate found automatically
  lastFrameTime: null,    // exact time stamp of the frame on screen
  release: null,          // { time, frame }
  arrival: null,          // { time, frame }
  videoUrl: null,
  lastResult: null,       // the most recent calculation
  units: "kmh"
};


// ---------- 4. Small helpers ----------

function currentFps() {
  if (fpsSelect.value === "auto" && state.detectedFps) return state.detectedFps;
  const chosen = Number(fpsSelect.value);
  return chosen > 0 ? chosen : 30;
}

// If a slow-motion video was saved as a normal-speed file, every frame covers less real time.
// Example: 240 fps slow motion played back at 30 fps is 8 times slower than real life.
function slowMotionFactor(recordedFps, playbackFps) {
  if (!recordedFps || recordedFps <= 1) return 1;
  return Math.max(1, recordedFps / playbackFps);
}

function snapToCommonRate(fps) {
  let best = fps;
  let bestDifference = Infinity;
  COMMON_FRAME_RATES.forEach(function (rate) {
    const difference = Math.abs(rate - fps) / rate;
    if (difference < bestDifference) { bestDifference = difference; best = rate; }
  });
  return bestDifference < 0.03 ? best : Math.round(fps * 100) / 100;
}

function formatSpeed(kmh, decimals) {
  const places = decimals === undefined ? 1 : decimals;
  const value = state.units === "mph" ? kmh / KMH_PER_MPH : kmh;
  return value.toFixed(places);
}

function unitLabel() {
  return state.units === "mph" ? "mph" : "km/h";
}

function speedCategory(kmh) {
  if (kmh >= 150) return "Express pace";
  if (kmh >= 142) return "Fast";
  if (kmh >= 130) return "Fast-medium";
  if (kmh >= 120) return "Medium-fast";
  if (kmh >= 100) return "Medium pace";
  if (kmh >= 80) return "Slow-medium";
  return "Spin pace";
}

function loadSaved(key, fallback) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : fallback;
  } catch (error) {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    return false;
  }
}


// ---------- 5. The physics: from time and distance to speed ----------

// Works out the distance from release to the arrival mark.
function deliveryDistance(pitchLength, endAt) {
  const toStumps = pitchLength - CREASE_GAP;               // release is at the bowler's crease
  return endAt === "crease" ? toStumps - CREASE_GAP : toStumps;
}

// timeSeconds: real time from release to arrival
// frameSeconds: real time covered by one video frame (how far off a mark can be)
function calculateSpeeds(timeSeconds, frameSeconds, distance, bounce, surface, endAt) {
  const k = DRAG_PER_METRE;
  const averageMs = distance / timeSeconds;

  // With drag, speed drops like v = v0 * e^(-k * x).
  // Adding up the time for every bit of the journey and solving for the release speed v0
  // gives v0 = (sum of the pieces below) / (k * time).
  let pieces;
  if (bounce === "none") {
    pieces = Math.exp(k * distance) - 1;
  } else {
    let afterBounce = BOUNCE_DISTANCE[bounce];
    if (endAt === "crease") afterBounce -= CREASE_GAP;
    afterBounce = Math.min(Math.max(afterBounce, 0.3), distance - 1);
    const beforeBounce = distance - afterBounce;
    const kept = SPEED_KEPT_AFTER_BOUNCE[surface];
    pieces = (Math.exp(k * beforeBounce) - 1)
      + (Math.exp(k * afterBounce) - 1) * Math.exp(k * beforeBounce) / kept;
  }
  const releaseMs = pieces / (k * timeSeconds);

  // How sure we are: timing (one frame), release position and the physics model
  const timingError = frameSeconds / timeSeconds;
  const distanceError = RELEASE_UNCERTAINTY / distance;
  const modelError = bounce === "none" ? 0.02 : 0.03;
  const averageError = Math.sqrt(timingError * timingError + distanceError * distanceError);
  const releaseError = Math.sqrt(averageError * averageError + modelError * modelError);

  return {
    releaseKmh: releaseMs * KMH_PER_MS,
    averageKmh: averageMs * KMH_PER_MS,
    releasePlusMinusKmh: releaseMs * releaseError * KMH_PER_MS,
    averagePlusMinusKmh: averageMs * averageError * KMH_PER_MS,
    timingError: timingError
  };
}

function accuracyLabel(timingError) {
  if (timingError < 0.02) return "Excellent";
  if (timingError < 0.04) return "Good";
  if (timingError < 0.08) return "Fair";
  return "Rough";
}


// ---------- 6. Switching between video and manual mode ----------

function setMode(mode) {
  state.mode = mode;
  $("mode-video").setAttribute("aria-pressed", String(mode === "video"));
  $("mode-manual").setAttribute("aria-pressed", String(mode === "manual"));
  $("video-mode").hidden = mode !== "video";
  $("manual-mode").hidden = mode !== "manual";
  $("calc-error").textContent = "";
}

$("mode-video").addEventListener("click", function () { setMode("video"); });
$("mode-manual").addEventListener("click", function () { setMode("manual"); });


// ---------- 7. Loading a video ----------

videoInput.addEventListener("change", function () {
  if (videoInput.files[0]) loadVideoFile(videoInput.files[0]);
});

// You can also drag a video file onto the upload area
const dropzone = $("dropzone");
["dragenter", "dragover"].forEach(function (type) {
  dropzone.addEventListener(type, function (event) {
    event.preventDefault();
    dropzone.classList.add("is-dragging");
  });
});
["dragleave", "drop"].forEach(function (type) {
  dropzone.addEventListener(type, function () { dropzone.classList.remove("is-dragging"); });
});
dropzone.addEventListener("drop", function (event) {
  event.preventDefault();
  const file = event.dataTransfer.files[0];
  if (!file) return;
  if (file.type && !file.type.startsWith("video/")) {
    $("video-error").textContent = "That file isn't a video. Choose an MP4 or MOV video.";
    return;
  }
  loadVideoFile(file);
});

function loadVideoFile(file) {
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  state.videoUrl = URL.createObjectURL(file);   // the video stays on this device
  state.release = null;
  state.arrival = null;
  state.detectedFps = null;
  state.lastFrameTime = null;
  updateMarks();

  $("upload-step").classList.add("has-file");
  $("file-name").textContent = file.name;
  $("video-error").textContent = "";
  $("result").hidden = true;
  $("result-empty").hidden = false;
  fpsSelect.options[0].textContent = "Detecting...";
  fpsSelect.value = "auto";
  $("fps-status").textContent = "Working out the frame rate...";

  video.src = state.videoUrl;
  video.load();
}

video.addEventListener("loadedmetadata", function () {
  $("settings-step").hidden = false;
  $("mark-step").hidden = false;
  scrubber.max = video.duration;
  detectFrameRate().then(function (fps) {
    if (fps) {
      state.detectedFps = fps;
      fpsSelect.options[0].textContent = "Detected: " + fps + " fps";
      $("fps-status").textContent = "Found automatically. Change it only if you know it's wrong.";
    } else {
      fpsSelect.options[0].textContent = "Couldn't detect (using 30 fps)";
      $("fps-status").textContent = "Choose your video's frame rate from the list.";
    }
    goToFrame(0);
    updateFrameInfo();
  });
});

video.addEventListener("error", function () {
  $("video-error").textContent = "This video couldn't be opened in your browser. Try a different video, or on iPhone set Settings, Camera, Formats to \"Most Compatible\" and film again.";
  $("settings-step").hidden = true;
  $("mark-step").hidden = true;
});


// ---------- 8. Detecting the frame rate ----------

// Plays the video slowly and reads the time stamp of each frame.
// The gap between frames tells us the frame rate (for example 1/30 of a second means 30 fps).
function detectFrameRate() {
  return new Promise(function (resolve) {
    if (!supportsFrameCallback) { resolve(null); return; }

    const stamps = [];
    let finished = false;

    function finish() {
      if (finished) return;
      finished = true;
      video.pause();
      video.playbackRate = 1;
      video.removeEventListener("ended", finish);

      const gaps = [];
      for (let i = 1; i < stamps.length; i++) {
        const gap = stamps[i] - stamps[i - 1];
        if (gap > 0.0005) gaps.push(gap);
      }
      if (gaps.length < 5) { resolve(null); return; }
      gaps.sort(function (a, b) { return a - b; });
      const typicalGap = gaps[Math.floor(gaps.length * 0.25)];  // ignore skipped frames
      resolve(snapToCommonRate(1 / typicalGap));
    }

    function onFrame(now, metadata) {
      if (finished) return;
      stamps.push(metadata.mediaTime);
      if (stamps.length >= 40) finish();
      else video.requestVideoFrameCallback(onFrame);
    }

    video.muted = true;
    video.playbackRate = 0.25;     // slow enough that even 240 fps videos show every frame
    video.addEventListener("ended", finish);
    video.requestVideoFrameCallback(onFrame);
    video.play().catch(finish);
    setTimeout(finish, 5000);
  });
}

// Keep track of the exact time stamp of the frame on screen
function watchFrames() {
  if (!supportsFrameCallback) return;
  video.requestVideoFrameCallback(function onFrame(now, metadata) {
    state.lastFrameTime = metadata.mediaTime;
    updateReadout();
    video.requestVideoFrameCallback(onFrame);
  });
}
watchFrames();


// ---------- 9. Moving through the video frame by frame ----------

function totalFrames() {
  return Math.max(1, Math.floor(video.duration * currentFps()));
}

function frameNumberNow() {
  return Math.floor(video.currentTime * currentFps() + 0.0001);
}

function goToFrame(frame) {
  if (!video.duration) return;
  const clamped = Math.min(Math.max(frame, 0), totalFrames() - 1);
  video.pause();
  // Aim for the middle of the frame so the browser shows exactly that frame
  video.currentTime = (clamped + 0.5) / currentFps();
}

function stepFrames(amount) {
  goToFrame(frameNumberNow() + amount);
}

document.querySelectorAll(".control[data-step]").forEach(function (button) {
  button.addEventListener("click", function () {
    stepFrames(Number(button.dataset.step));
  });
});

playButton.addEventListener("click", function () {
  if (video.paused) {
    video.playbackRate = Number(rateSelect.value);
    video.play();
  } else {
    video.pause();
  }
});

video.addEventListener("play", function () { playButton.textContent = "Pause"; });
video.addEventListener("pause", function () { playButton.textContent = "Play"; });
video.addEventListener("seeked", updateReadout);
video.addEventListener("timeupdate", updateReadout);

let dragging = false;
scrubber.addEventListener("input", function () {
  dragging = true;
  const frame = Math.floor(Number(scrubber.value) * currentFps());
  goToFrame(frame);
});
scrubber.addEventListener("change", function () { dragging = false; });

function updateReadout() {
  if (!video.duration) return;
  $("frame-readout").textContent = "Frame " + (frameNumberNow() + 1) + " of " + totalFrames();
  if (!dragging) scrubber.value = video.currentTime;
}

// Zoom in on the video, and tap to choose where to zoom
zoomSelect.addEventListener("change", function () {
  video.style.transform = "scale(" + zoomSelect.value + ")";
});

$("viewer").addEventListener("click", function (event) {
  if (zoomSelect.value === "1") return;
  const box = video.getBoundingClientRect();
  const scale = Number(zoomSelect.value);
  // Work out where the tap is on the unzoomed video
  const originX = parseFloat(video.style.transformOrigin) || 50;
  const originY = parseFloat((video.style.transformOrigin || "50% 50%").split(" ")[1]) || 50;
  const tapX = (event.clientX - box.left) / box.width * 100;
  const tapY = (event.clientY - box.top) / box.height * 100;
  const realX = originX + (tapX - originX) / scale;
  const realY = originY + (tapY - originY) / scale;
  video.style.transformOrigin = realX.toFixed(1) + "% " + realY.toFixed(1) + "%";
});


// ---------- 10. Marking release and arrival ----------

function markTimeNow() {
  const fps = currentFps();
  // Use the frame's exact time stamp when the browser gives it to us
  if (state.lastFrameTime !== null && Math.abs(state.lastFrameTime - video.currentTime) < 2 / fps) {
    return state.lastFrameTime;
  }
  return frameNumberNow() / fps;
}

function setMark(which) {
  if (!video.duration) return;
  state[which] = { time: markTimeNow(), frame: frameNumberNow() + 1 };
  updateMarks();
}

function updateMarks() {
  ["release", "arrival"].forEach(function (which) {
    const mark = state[which];
    const value = $(which + "-value");
    const tick = $("tick-" + which);
    value.textContent = mark ? "Frame " + mark.frame : "Not set";
    value.classList.toggle("is-set", Boolean(mark));
    $("goto-" + which).disabled = !mark;
    tick.hidden = !mark || !video.duration;
    if (mark && video.duration) tick.style.left = (mark.time / video.duration * 100) + "%";
  });
}

$("mark-release").addEventListener("click", function () { setMark("release"); });
$("mark-arrival").addEventListener("click", function () { setMark("arrival"); });
$("goto-release").addEventListener("click", function () { goToFrame(state.release.frame - 1); });
$("goto-arrival").addEventListener("click", function () { goToFrame(state.arrival.frame - 1); });

// Keyboard shortcuts on a computer
document.addEventListener("keydown", function (event) {
  if (state.mode !== "video" || !video.duration) return;
  const tag = event.target.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault();
    const size = event.shiftKey ? 10 : 1;
    stepFrames(event.key === "ArrowRight" ? size : -size);
  } else if (event.key === " " && tag !== "BUTTON") {
    event.preventDefault();
    playButton.click();
  } else if (event.key === "r" || event.key === "R") {
    setMark("release");
  } else if (event.key === "a" || event.key === "A") {
    setMark("arrival");
  }
});


// ---------- 11. Settings that change the frame timing ----------

function updateFrameInfo() {
  const fps = currentFps();
  const factor = slowMotionFactor(Number(slowmoSelect.value), fps);
  const realMs = 1000 / (fps * factor);
  let text = "Each frame in this video is " + realMs.toFixed(1) + " milliseconds of real time";
  if (factor > 1) text += " (the video plays " + Number(factor.toFixed(1)) + " times slower than real life)";
  $("frame-info").textContent = text + ".";
}

fpsSelect.addEventListener("change", function () { updateFrameInfo(); updateReadout(); });
slowmoSelect.addEventListener("change", updateFrameInfo);

$("pitch-select").addEventListener("change", function () {
  $("custom-pitch").hidden = $("pitch-select").value !== "custom";
});

document.querySelectorAll('input[name="units"]').forEach(function (radio) {
  radio.addEventListener("change", function () {
    state.units = radio.value;
    save("bsm-units", state.units);
    if (state.lastResult) showResult(state.lastResult);
    renderHistory();
  });
});

$("load-example").addEventListener("click", function () {
  $("manual-frames").value = 132;
  $("manual-fps").value = 30;
  $("manual-slowmo").value = "240";
  $("bounce-select").value = "good";
  $("surface-select").value = "average";
  $("end-select").value = "stumps";
  $("pitch-select").value = "20.12";
  $("custom-pitch").hidden = true;
});


// ---------- 12. Calculating ----------

$("calculate").addEventListener("click", function () {
  const errorBox = $("calc-error");
  errorBox.textContent = "";

  // Step A: time from release to arrival, in real seconds
  let frames, timeSeconds, frameSeconds, fpsUsed, factor;

  if (state.mode === "video") {
    if (!video.duration) { errorBox.textContent = "Upload a video first."; return; }
    if (!state.release || !state.arrival) { errorBox.textContent = "Set both the release frame and the arrival frame."; return; }
    const videoSeconds = state.arrival.time - state.release.time;
    if (videoSeconds <= 0) { errorBox.textContent = "The arrival frame has to come after the release frame."; return; }
    fpsUsed = currentFps();
    factor = slowMotionFactor(Number(slowmoSelect.value), fpsUsed);
    frames = Math.round(videoSeconds * fpsUsed);
    timeSeconds = videoSeconds / factor;
  } else {
    frames = Number($("manual-frames").value);
    fpsUsed = Number($("manual-fps").value);
    if (!(frames > 0)) { errorBox.textContent = "Enter how many frames there are from release to arrival."; return; }
    if (!(fpsUsed > 0)) { errorBox.textContent = "Enter the video's frame rate."; return; }
    factor = slowMotionFactor(Number($("manual-slowmo").value), fpsUsed);
    timeSeconds = frames / (fpsUsed * factor);
  }
  frameSeconds = 1 / (fpsUsed * factor);

  // Step B: distance from release to the arrival mark
  let pitchLength = FULL_PITCH;
  if ($("pitch-select").value === "custom") {
    pitchLength = Number($("pitch-custom").value);
    if (!(pitchLength >= 8 && pitchLength <= 25)) { errorBox.textContent = "Enter a pitch length between 8 and 25 metres."; return; }
  }
  const endAt = $("end-select").value;
  const distance = deliveryDistance(pitchLength, endAt);
  const bounce = $("bounce-select").value;
  const surface = $("surface-select").value;

  // Step C: the physics
  const speeds = calculateSpeeds(timeSeconds, frameSeconds, distance, bounce, surface, endAt);

  state.lastResult = {
    releaseKmh: speeds.releaseKmh,
    averageKmh: speeds.averageKmh,
    plusMinusKmh: speeds.releasePlusMinusKmh,
    averagePlusMinusKmh: speeds.averagePlusMinusKmh,
    timingError: speeds.timingError,
    timeSeconds: timeSeconds,
    frames: frames,
    fps: fpsUsed,
    slowFactor: factor,
    distance: distance,
    endAt: endAt,
    bounce: bounce
  };
  showResult(state.lastResult, true);
});


// ---------- 13. Showing the result ----------

function warningsFor(result) {
  const list = [];
  if (result.releaseKmh > FASTEST_EVER_KMH) {
    list.push("That's faster than the fastest ball ever recorded (161.3 km/h). Check the slow-motion setting and your two marks.");
  }
  if (result.timeSeconds < 0.3) {
    list.push("The ball was in the air for a very short time. Check that the marks are on the right frames.");
  }
  if (result.timeSeconds > 1.3) {
    list.push("The ball was in the air for a long time. If this was a slow-motion video, choose the slow-motion option in the video settings.");
  }
  if (result.releaseKmh < 50 && result.timeSeconds <= 1.3) {
    list.push("This is very slow for a bowled ball. Check the frame rate and your two marks.");
  }
  if (result.frames < 8) {
    list.push("Only " + result.frames + " frames between your marks, so one frame either way changes the speed a lot. Film in slow motion for a more accurate result.");
  }
  return list;
}

function showResult(result, animate) {
  const resultBox = $("result");
  resultBox.hidden = false;
  $("result-empty").hidden = true;
  $("result-unit").textContent = unitLabel();
  $("result-range").textContent = "Likely between " + formatSpeed(result.releaseKmh - result.plusMinusKmh) +
    " and " + formatSpeed(result.releaseKmh + result.plusMinusKmh) + " " + unitLabel();
  $("result-category").textContent = speedCategory(result.releaseKmh);
  $("detail-average").textContent = formatSpeed(result.averageKmh) + " " + unitLabel() + " (plus or minus " + formatSpeed(result.averagePlusMinusKmh) + ")";
  $("detail-time").textContent = result.timeSeconds.toFixed(3) + " seconds";
  $("detail-frames").textContent = result.frames + " at " + result.fps + " fps" +
    (result.slowFactor > 1 ? ", slowed " + Number(result.slowFactor.toFixed(1)) + " times" : "");
  $("detail-distance").textContent = result.distance.toFixed(2) + " m";
  $("detail-accuracy").textContent = accuracyLabel(result.timingError);
  $("result-status").textContent = "";

  const warningList = $("result-warnings");
  warningList.innerHTML = "";
  warningsFor(result).forEach(function (text) {
    const item = document.createElement("li");
    item.textContent = text;
    warningList.appendChild(item);
  });

  // Count the big number up, like a speed board
  const target = state.units === "mph" ? result.releaseKmh / KMH_PER_MPH : result.releaseKmh;
  const display = $("result-main");
  if (!animate || reduceMotion) {
    display.textContent = target.toFixed(1);
  } else {
    const start = performance.now();
    const duration = 700;
    requestAnimationFrame(function tick(now) {
      const progress = Math.min(Math.max((now - start) / duration, 0), 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      display.textContent = (target * eased).toFixed(1);
      if (progress < 1) requestAnimationFrame(tick);
    });
    // Bring the result into view only if it's off screen (on phones it sits below the form)
    const board = resultBox.closest(".readout");
    const top = board.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.4) board.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

$("copy-result").addEventListener("click", function () {
  const result = state.lastResult;
  if (!result) return;
  const text = "I bowled " + formatSpeed(result.releaseKmh) + " " + unitLabel() +
    " (plus or minus " + formatSpeed(result.plusMinusKmh) + "), measured with the Bowling Speed Meter: " +
    window.location.href.split("#")[0];
  navigator.clipboard.writeText(text)
    .then(function () { $("result-status").textContent = "Result copied."; })
    .catch(function () { $("result-status").textContent = "Couldn't copy. Your browser blocked it."; });
});


// ---------- 14. Saved deliveries ----------

let savedDeliveries = loadSaved("bsm-history", []);

$("save-result").addEventListener("click", function () {
  const result = state.lastResult;
  if (!result) return;
  savedDeliveries.unshift({
    id: Date.now(),
    date: new Date().toISOString(),
    releaseKmh: result.releaseKmh,
    plusMinusKmh: result.plusMinusKmh,
    accuracy: accuracyLabel(result.timingError)
  });
  savedDeliveries = savedDeliveries.slice(0, 100);
  const saved = save("bsm-history", savedDeliveries);
  $("result-status").textContent = saved ? "Saved to your deliveries." : "Couldn't save. Your browser may be blocking storage.";
  renderHistory();
});

function renderHistory() {
  const body = $("history-body");
  const summary = $("history-summary");
  body.innerHTML = "";
  summary.innerHTML = "";

  const hasHistory = savedDeliveries.length > 0;
  $("history-empty").hidden = hasHistory;
  $("history-table").hidden = !hasHistory;
  $("clear-history").hidden = !hasHistory;
  if (!hasHistory) return;

  // Summary boxes: fastest ball and the average of the last over (6 balls)
  const fastest = Math.max.apply(null, savedDeliveries.map(function (item) { return item.releaseKmh; }));
  const lastOver = savedDeliveries.slice(0, 6);
  const overAverage = lastOver.reduce(function (sum, item) { return sum + item.releaseKmh; }, 0) / lastOver.length;
  const boxes = [
    ["Fastest ball", formatSpeed(fastest) + " " + unitLabel()],
    [lastOver.length === 6 ? "Average of last over" : lastOver.length === 1 ? "Average so far" : "Average of last " + lastOver.length, formatSpeed(overAverage) + " " + unitLabel()],
    ["Deliveries saved", String(savedDeliveries.length)]
  ];
  boxes.forEach(function (box) {
    const div = document.createElement("div");
    div.className = "summary-box";
    const label = document.createElement("p");
    label.className = "summary-label";
    label.textContent = box[0];
    const value = document.createElement("p");
    value.className = "summary-value";
    value.textContent = box[1];
    div.appendChild(label);
    div.appendChild(value);
    summary.appendChild(div);
  });

  savedDeliveries.forEach(function (item) {
    const row = document.createElement("tr");
    const date = new Date(item.date);
    const cells = [
      date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ", " +
        date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
      formatSpeed(item.releaseKmh) + " " + unitLabel(),
      item.accuracy + " (plus or minus " + formatSpeed(item.plusMinusKmh, 0) + ")"
    ];
    cells.forEach(function (text) {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.appendChild(cell);
    });
    const deleteCell = document.createElement("td");
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "link-button delete-button";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", "Delete the delivery from " + cells[0]);
    deleteButton.addEventListener("click", function () {
      savedDeliveries = savedDeliveries.filter(function (other) { return other.id !== item.id; });
      save("bsm-history", savedDeliveries);
      renderHistory();
    });
    deleteCell.appendChild(deleteButton);
    row.appendChild(deleteCell);
    body.appendChild(row);
  });
}

$("clear-history").addEventListener("click", function () {
  if (window.confirm("Delete all saved deliveries? This can't be undone.")) {
    savedDeliveries = [];
    save("bsm-history", savedDeliveries);
    renderHistory();
  }
});


// ---------- 15. Start up ----------

state.units = loadSaved("bsm-units", "kmh");
document.querySelector('input[name="units"][value="' + state.units + '"]').checked = true;
renderHistory();
$("year").textContent = new Date().getFullYear();
