(function () {
  var $ = function (id) {
    return document.getElementById(id);
  };

  var LOG_KEY = 'seizure-log-v2';
  var OLD_LOG_KEY = 'seizure-log-v1';
  var PLAN_KEY = 'seizure-plan-v2';
  var OB_KEY = 'seizure-onboarded-v2';

  var V1_SNAPSHOT = {
    planName: '',
    medEnabled: true,
    medName: 'Midazolam',
    dose1Sec: 60,
    dose2Sec: 300,
    prepLeadSec: 15,
    emergencyEnabled: true,
    emergencyAtSec: 300,
    emergencyNumber: '000',
    announceEveryMinute: true
  };

  var plan = loadPlan();
  var eps = loadLogs();
  var cur = null;
  var timer = null;
  var audio = null;
  var wl = null;
  var stopArm = null;
  var clearArm = null;
  var endedTimer = null;
  var endedFadeTimer = null;
  var endedSwapTimer = null;
  var testing = false;
  var chain = Promise.resolve();
  var pendingImportPlan = null;
  var obStep = 0;

  /* ---------- plan model & storage ---------- */
  function defaultPlan() {
    return {
      version: 2,
      planName: '',
      medEnabled: false,
      medName: '',
      dose1Sec: null,
      dose2Sec: null,
      prepLeadSec: 15,
      emergencyEnabled: false,
      emergencyAtSec: null,
      emergencyNumber: '000',
      announceEveryMinute: true
    };
  }

  function clampSec(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Math.floor(Number(v));
    if (!isFinite(n) || n <= 0) return null;
    return Math.min(3600, n);
  }

  function sanitizePlan(raw) {
    var d = defaultPlan();
    if (!raw || typeof raw !== 'object') return d;
    d.planName = typeof raw.planName === 'string' ? raw.planName.trim().slice(0, 40) : '';
    d.medEnabled = Boolean(raw.medEnabled);
    d.medName = typeof raw.medName === 'string' ? raw.medName.trim().slice(0, 40) : '';
    d.dose1Sec = clampSec(raw.dose1Sec);
    d.dose2Sec = clampSec(raw.dose2Sec);
    if (d.medEnabled && !d.dose1Sec && d.dose2Sec) {
      d.dose1Sec = d.dose2Sec;
      d.dose2Sec = null;
    }
    if (d.dose1Sec && d.dose2Sec && d.dose2Sec <= d.dose1Sec) {
      d.dose2Sec = null;
    }
    if (!d.dose1Sec) d.medEnabled = false;

    var lead = Number(raw.prepLeadSec);
    d.prepLeadSec = lead === 0 || lead === 15 || lead === 30 ? lead : 15;

    d.emergencyEnabled = Boolean(raw.emergencyEnabled);
    d.emergencyAtSec = clampSec(raw.emergencyAtSec);
    if (!d.emergencyAtSec) d.emergencyEnabled = false;

    var num = typeof raw.emergencyNumber === 'string' ? raw.emergencyNumber.trim().slice(0, 12) : '000';
    d.emergencyNumber = num || '000';
    d.announceEveryMinute = raw.announceEveryMinute === undefined ? true : Boolean(raw.announceEveryMinute);
    return d;
  }

  function loadPlan() {
    try {
      var raw = localStorage.getItem(PLAN_KEY);
      if (!raw) return defaultPlan();
      return sanitizePlan(JSON.parse(raw));
    } catch (e) {
      return defaultPlan();
    }
  }

  function savePlan(next) {
    plan = sanitizePlan(next);
    try {
      localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
    } catch (e) {}
  }

  function isOnboarded() {
    try {
      return localStorage.getItem(OB_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function markOnboarded() {
    try {
      localStorage.setItem(OB_KEY, '1');
    } catch (e) {}
  }

  function loadLogs() {
    try {
      var v2 = localStorage.getItem(LOG_KEY);
      if (v2 !== null) {
        var parsed = JSON.parse(v2);
        return Array.isArray(parsed) ? parsed : [];
      }
      var v1 = localStorage.getItem(OLD_LOG_KEY);
      if (v1 !== null) {
        var oldArr = JSON.parse(v1);
        if (Array.isArray(oldArr)) {
          var migrated = oldArr.map(function (ep) {
            if (!ep.plan) ep.plan = Object.assign({}, V1_SNAPSHOT);
            return ep;
          });
          localStorage.setItem(LOG_KEY, JSON.stringify(migrated));
          return migrated;
        }
      }
    } catch (e) {}
    return [];
  }

  function saveLogs() {
    try {
      localStorage.setItem(LOG_KEY, JSON.stringify(eps));
    } catch (e) {}
  }

  /* ---------- formatting helpers ---------- */
  function pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    return Math.floor(sec / 60) + ':' + pad(sec % 60);
  }

  function fmtTick(sec) {
    if (sec < 60) return sec + 's';
    if (sec % 60 === 0) return sec / 60 + 'm';
    return fmt(sec);
  }

  function spokenTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60);
    var r = sec % 60;
    if (m === 0) return r + (r === 1 ? ' second' : ' seconds');
    var mPart = m + (m === 1 ? ' minute' : ' minutes');
    if (r === 0) return mPart;
    return mPart + ' ' + r + (r === 1 ? ' second' : ' seconds');
  }

  function emergencySpeech(num) {
    var clean = (num || '000').replace(/\s+/g, '');
    if (clean === '000') return 'triple-zero';
    if (clean === '999') return 'nine-nine-nine';
    if (clean === '911') return 'nine-one-one';
    if (clean === '111') return 'one-one-one';
    if (clean === '112') return 'one-one-two';
    if (/^\d{3,4}$/.test(clean)) return clean.split('').join(' ');
    return clean;
  }

  function tm(ms) {
    return new Date(ms).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function dt(ms) {
    return new Date(ms).toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  }

  function mapUrl(l) {
    return 'https://www.google.com/maps?q=' + l.lat + ',' + l.lon;
  }

  /* ---------- plan -> schedule & track ---------- */
  function planDoses(p) {
    if (!p || !p.medEnabled) return [];
    var out = [];
    if (p.dose1Sec > 0) out.push(p.dose1Sec);
    if (p.dose2Sec > 0 && p.dose2Sec !== p.dose1Sec) out.push(p.dose2Sec);
    out.sort(function (a, b) {
      return a - b;
    });
    return out;
  }

  function hasConfiguredAlerts(p) {
    return planDoses(p).length > 0 || Boolean(p && p.emergencyEnabled && p.emergencyAtSec > 0);
  }

  function trackScale(p) {
    var max = 0;
    planDoses(p).forEach(function (s) {
      if (s > max) max = s;
    });
    if (p && p.emergencyEnabled && p.emergencyAtSec > max) {
      max = p.emergencyAtSec;
    }
    return max;
  }

  function buildFixedMilestones(p) {
    var doses = planDoses(p);
    var medLabel = p && p.medName ? p.medName : 'rescue medication';
    var emSec = p && p.emergencyEnabled && p.emergencyAtSec > 0 ? p.emergencyAtSec : null;
    var emNum = p && p.emergencyNumber ? p.emergencyNumber : '000';
    var emSpoken = emergencySpeech(emNum);
    var bySec = {};

    doses.forEach(function (sec, idx) {
      var dosePhrase =
        doses.length > 1
          ? (idx === 0 ? 'first dose of ' : 'second dose of ') + medLabel
          : medLabel;
      bySec[sec] = {
        s: sec,
        doseIdx: idx + 1,
        dosePhrase: dosePhrase,
        hasDose: true,
        hasEmergency: false
      };
    });

    if (emSec) {
      if (!bySec[emSec]) {
        bySec[emSec] = { s: emSec, hasDose: false, hasEmergency: true };
      } else {
        bySec[emSec].hasEmergency = true;
      }
    }

    var milestones = [];

    Object.keys(bySec).forEach(function (k) {
      var item = bySec[k];
      var s = item.s;
      var tLabel = spokenTime(s);
      if (item.hasDose && item.hasEmergency) {
        milestones.push({
          s: s,
          kind: 'dose+emergency',
          shortText: 'Give ' + item.dosePhrase + ' & call ' + emNum,
          text: tLabel + ', administer ' + item.dosePhrase + ' and call ' + emNum + ' immediately',
          speech: tLabel + ', administer ' + item.dosePhrase + ' and call ' + emSpoken + ' immediately',
          b: 3,
          lv: 'red'
        });
      } else if (item.hasDose) {
        milestones.push({
          s: s,
          kind: 'dose',
          shortText: 'Give ' + item.dosePhrase,
          text: tLabel + ', administer ' + item.dosePhrase,
          b: item.doseIdx === 2 ? 2 : 1,
          lv: 'amber'
        });
      } else if (item.hasEmergency) {
        milestones.push({
          s: s,
          kind: 'emergency',
          shortText: 'Call ' + emNum + ' immediately',
          text: tLabel + ', call ' + emNum + ' immediately',
          speech: tLabel + ', call ' + emSpoken + ' immediately',
          b: 3,
          lv: 'red'
        });
      }
    });

    var lead = p && p.prepLeadSec ? p.prepLeadSec : 0;
    if (lead > 0) {
      doses.forEach(function (sec, idx) {
        var prepSec = sec - lead;
        if (prepSec > 0 && !bySec[prepSec]) {
          milestones.push({
            s: prepSec,
            kind: 'prep',
            shortText: 'Prepare ' + medLabel,
            text: spokenTime(prepSec) + ', start to prepare ' + medLabel,
            b: 0,
            lv: idx === 1 ? 'amber' : 'info'
          });
        }
      });
    }

    milestones.sort(function (a, b) {
      return a.s - b.s;
    });
    return milestones;
  }

  function milestoneAt(p, s) {
    var fixed = buildFixedMilestones(p);
    for (var i = 0; i < fixed.length; i++) {
      if (fixed[i].s === s) return fixed[i];
    }
    var m = s / 60;
    var pastEm = p && p.emergencyEnabled && p.emergencyAtSec > 0 && s > p.emergencyAtSec;
    return {
      s: s,
      kind: 'minute',
      text: m === 1 ? '1 minute' : m + ' minutes',
      b: 0,
      lv: pastEm ? 'red' : 'info'
    };
  }

  function thresholdsFor(p, el) {
    var fixed = buildFixedMilestones(p);
    var map = {};
    var list = [];
    fixed.forEach(function (item) {
      if (item.s <= el && !map[item.s]) {
        map[item.s] = true;
        list.push(item.s);
      }
    });
    if (!p || p.announceEveryMinute) {
      for (var m = 1; m * 60 <= el; m++) {
        var sec = m * 60;
        if (!map[sec]) {
          map[sec] = true;
          list.push(sec);
        }
      }
    }
    list.sort(function (a, b) {
      return a - b;
    });
    return list;
  }

  function renderTrack(p) {
    var track = $('track');
    var ticksEl = $('trackTicks');
    var scale = trackScale(p);
    ticksEl.innerHTML = '';
    if (!scale) {
      track.hidden = true;
      return;
    }
    track.hidden = false;
    var fixed = buildFixedMilestones(p);
    var seen = {};
    var ticks = [];

    fixed.forEach(function (item) {
      if (item.s > 0 && item.s <= scale && !seen[item.s]) {
        seen[item.s] = true;
        ticks.push({ s: item.s, up: item.kind === 'prep' });
      }
    });

    var stepMin = scale <= 360 ? 1 : scale <= 900 ? 2 : 5;
    for (var m = stepMin; m * 60 <= scale; m += stepMin) {
      var sec = m * 60;
      if (!seen[sec]) {
        seen[sec] = true;
        ticks.push({ s: sec, up: false });
      }
    }

    ticks.sort(function (a, b) {
      return a.s - b.s;
    });

    ticks.forEach(function (t) {
      var div = document.createElement('div');
      div.className = 'tick';
      div.style.left = ((t.s / scale) * 100).toFixed(3) + '%';
      var sp = document.createElement('span');
      if (t.up) sp.className = 'up';
      sp.textContent = fmtTick(t.s);
      div.appendChild(sp);
      ticksEl.appendChild(div);
    });
  }

  function renderPreview(listEl, p, badgeEl) {
    listEl.innerHTML = '';
    var fixed = buildFixedMilestones(p);
    if (badgeEl) {
      badgeEl.textContent = fixed.length
        ? fixed.length + (fixed.length === 1 ? ' alert' : ' alerts')
        : 'Timer only';
    }
    if (!fixed.length) {
      var empty = document.createElement('li');
      empty.className = 'pv-empty';
      var strong = document.createElement('strong');
      strong.textContent = 'Timer only';
      var desc = document.createTextNode(
        p.announceEveryMinute
          ? 'Counts up and announces every minute. No medication or emergency alerts set.'
          : 'Silent timer. No medication or emergency alerts set.'
      );
      empty.appendChild(strong);
      empty.appendChild(desc);
      listEl.appendChild(empty);
      return;
    }
    fixed.forEach(function (item) {
      var li = document.createElement('li');
      var classes = [];
      if (item.lv === 'amber') classes.push('pv-amber');
      if (item.lv === 'red') classes.push('pv-red');
      if (item.kind === 'prep') classes.push('pv-prep');
      if (classes.length) li.className = classes.join(' ');

      var timeEl = document.createElement('span');
      timeEl.className = 'preview-time';
      timeEl.textContent = fmt(item.s);

      var textEl = document.createElement('span');
      textEl.className = 'preview-text';
      textEl.textContent = item.shortText || item.text;

      li.appendChild(timeEl);
      li.appendChild(textEl);
      listEl.appendChild(li);
    });
    if (p.announceEveryMinute) {
      var note = document.createElement('li');
      note.className = 'pv-note';
      note.textContent = 'Also announces each other minute out loud.';
      listEl.appendChild(note);
    }
  }

  /* ---------- share / import encoding ---------- */
  function encodePlan(p) {
    var compact = {
      v: 2,
      n: p.planName || '',
      me: p.medEnabled ? 1 : 0,
      mn: p.medName || '',
      d1: p.dose1Sec || 0,
      d2: p.dose2Sec || 0,
      pl: p.prepLeadSec || 0,
      ee: p.emergencyEnabled ? 1 : 0,
      es: p.emergencyAtSec || 0,
      en: p.emergencyNumber || '000',
      am: p.announceEveryMinute ? 1 : 0
    };
    var json = JSON.stringify(compact);
    var bytes = unescape(encodeURIComponent(json));
    return btoa(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePlan(str) {
    if (!str || typeof str !== 'string') return null;
    var token = str.trim();
    var hashIdx = token.indexOf('#plan=');
    if (hashIdx !== -1) token = token.slice(hashIdx + 6);
    var ampIdx = token.indexOf('&');
    if (ampIdx !== -1) token = token.slice(0, ampIdx);
    token = token.replace(/-/g, '+').replace(/_/g, '/');
    while (token.length % 4) token += '=';
    try {
      var json = decodeURIComponent(escape(atob(token)));
      var obj = JSON.parse(json);
      if (!obj || typeof obj !== 'object') return null;
      return sanitizePlan({
        planName: obj.n,
        medEnabled: Boolean(obj.me),
        medName: obj.mn,
        dose1Sec: obj.d1 || null,
        dose2Sec: obj.d2 || null,
        prepLeadSec: obj.pl,
        emergencyEnabled: Boolean(obj.ee),
        emergencyAtSec: obj.es || null,
        emergencyNumber: obj.en,
        announceEveryMinute: obj.am !== 0
      });
    } catch (e) {
      return null;
    }
  }

  function buildShareUrl(p) {
    var base = location.href.split('#')[0];
    return base + '#plan=' + encodePlan(p);
  }

  /* ---------- sound ---------- */
  function unlock() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) {}
  }

  function beep(n) {
    return new Promise(function (res) {
      if (!audio || n < 1) {
        res();
        return;
      }
      try {
        if (audio.state === 'suspended') audio.resume();
        var t = audio.currentTime + 0.05;
        for (var i = 0; i < n; i++) {
          var o = audio.createOscillator();
          var g = audio.createGain();
          o.type = 'square';
          o.frequency.value = 880;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
          o.connect(g);
          g.connect(audio.destination);
          o.start(t);
          o.stop(t + 0.32);
          t += 0.45;
        }
      } catch (e) {}
      setTimeout(res, n * 450 + 100);
    });
  }

  var bestVoice = null;

  function pickVoice() {
    if (!('speechSynthesis' in window)) return null;
    var voices = speechSynthesis.getVoices();
    if (!voices || !voices.length) return null;
    var best = null;
    var bestScore = -999;
    voices.forEach(function (v) {
      var lang = (v.lang || '').toLowerCase();
      var name = (v.name || '').toLowerCase();
      if (lang.indexOf('en') !== 0) return;
      var score = 0;
      if (lang === 'en-au' || lang.indexOf('en-au') === 0) score += 40;
      else if (lang === 'en-gb') score += 15;
      else score += 10;
      if (name.indexOf('premium') !== -1) score += 35;
      if (name.indexOf('enhanced') !== -1) score += 30;
      if (name.indexOf('natural') !== -1) score += 30;
      if (name.indexOf('neural') !== -1) score += 30;
      if (name.indexOf('siri') !== -1) score += 28;
      if (name.indexOf('google') !== -1) score += 20;
      if (/matilda|catherine|karen|lee|gordon/.test(name)) score += 10;
      if (name.indexOf('compact') !== -1 || name.indexOf('espeak') !== -1) score -= 25;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    });
    bestVoice = best;
    return best;
  }

  if ('speechSynthesis' in window) {
    pickVoice();
    if ('onvoiceschanged' in speechSynthesis) {
      speechSynthesis.onvoiceschanged = pickVoice;
    }
  }

  function say(text) {
    return new Promise(function (res) {
      if (!('speechSynthesis' in window)) {
        res();
        return;
      }
      var done = false;
      var f = function () {
        if (!done) {
          done = true;
          res();
        }
      };
      try {
        var u = new SpeechSynthesisUtterance(text);
        var v = bestVoice || pickVoice();
        if (v) u.voice = v;
        u.lang = v ? v.lang : (navigator.language || 'en-AU');
        u.rate = 0.96;
        u.pitch = 1;
        u.volume = 1;
        u.onend = f;
        u.onerror = f;
        setTimeout(f, 10000);
        speechSynthesis.speak(u);
      } catch (e) {
        f();
      }
    });
  }

  function announce(p) {
    return beep(p.b).then(function () {
      return say(p.speech || p.text);
    });
  }

  function runSoundTest(btnEl) {
    if (testing) return;
    testing = true;
    if (btnEl) {
      btnEl.classList.add('testing');
      btnEl.setAttribute('aria-busy', 'true');
    }
    unlock();
    beep(1)
      .then(function () {
        return say('Sound test. Beep and voice are working.');
      })
      .then(function () {
        testing = false;
        if (btnEl) {
          btnEl.classList.remove('testing');
          btnEl.removeAttribute('aria-busy');
        }
      });
  }

  /* ---------- timer loop ---------- */
  function activePlanFor(ep) {
    return ep && ep.plan ? ep.plan : plan;
  }

  function fire(s) {
    var p = milestoneAt(activePlanFor(cur), s);
    cur.events.push({ s: s, t: cur.start + s * 1000, text: p.text, lv: p.lv });
    saveLogs();
    chain = chain.then(function () {
      return announce(p);
    });
    renderEvents();
  }

  function tick() {
    if (!cur) return;
    var p = activePlanFor(cur);
    var el = (Date.now() - cur.start) / 1000;
    var sec = Math.max(0, Math.floor(el));
    $('clockMin').textContent = Math.floor(sec / 60);
    $('clockSec').textContent = pad(sec % 60);

    var scale = trackScale(p);
    if (scale > 0) {
      $('fill').style.width = Math.min(100, (el / scale) * 100) + '%';
    }

    thresholdsFor(p, el).forEach(function (s) {
      if (el >= s && !cur.events.some(function (e) { return e.s === s; })) {
        fire(s);
      }
    });
  }

  /* ---------- screen, location ---------- */
  function wake() {
    try {
      if ('wakeLock' in navigator) {
        navigator.wakeLock.request('screen').then(function (l) {
          wl = l;
          sys();
        }).catch(function () {
          sys();
        });
      }
    } catch (e) {}
  }

  function sys() {
    var t = [];
    t.push(wl ? 'Screen will stay on.' : 'Keep your screen on.');
    t.push(audio ? 'Sound is on.' : 'Tap anywhere to turn sound on.');
    $('sysLine').textContent = t.join(' ');
  }

  function locate(ep) {
    if (!navigator.geolocation) {
      ep.locState = 'unavailable';
      saveLogs();
      renderLoc();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        ep.loc = {
          lat: +pos.coords.latitude.toFixed(6),
          lon: +pos.coords.longitude.toFixed(6),
          acc: pos.coords.accuracy,
          t: Date.now()
        };
        ep.locState = 'ok';
        saveLogs();
        renderLoc();
        renderList();
      },
      function (err) {
        ep.locState = err && err.code === 1 ? 'denied' : 'unavailable';
        saveLogs();
        renderLoc();
        renderList();
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  }

  function locText(ep) {
    if (ep.loc) {
      return ep.loc.lat.toFixed(5) + ', ' + ep.loc.lon.toFixed(5) + ' (within ' + Math.round(ep.loc.acc) + ' m)';
    }
    if (ep.locState === 'denied') return 'Location blocked. Allow location for this page in your browser settings.';
    if (ep.locState === 'unavailable') return 'Location not available.';
    return 'Finding location…';
  }

  function renderLoc() {
    if (!cur) return;
    var el = $('locLine');
    el.textContent = '';
    if (cur.loc) {
      var a = document.createElement('a');
      a.href = mapUrl(cur.loc);
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Open map';
      el.appendChild(a);
    } else {
      el.textContent = locText(cur);
    }
  }

  /* ---------- start / stop ---------- */
  function start() {
    closeAllModals();
    unlock();
    if ('speechSynthesis' in window) {
      try {
        speechSynthesis.cancel();
        speechSynthesis.speak(new SpeechSynthesisUtterance(''));
      } catch (e) {}
    }
    var now = Date.now();
    cur = {
      id: now,
      start: now,
      end: null,
      loc: null,
      locState: 'pending',
      plan: Object.assign({}, plan),
      events: [{ s: 0, t: now, text: 'Started', lv: 'info' }]
    };
    eps.unshift(cur);
    saveLogs();
    chain = Promise.resolve();
    wake();
    locate(cur);
    timer = setInterval(tick, 250);
    showRunning();
  }

  function stop() {
    if (!cur) return;
    var now = Date.now();
    var len = fmt((now - cur.start) / 1000);
    cur.end = now;
    cur.events.push({ s: (now - cur.start) / 1000, t: now, text: 'Ended', lv: 'info' });
    saveLogs();
    clearInterval(timer);
    timer = null;
    try {
      speechSynthesis.cancel();
    } catch (e) {}
    chain = Promise.resolve();
    try {
      if (wl) wl.release();
    } catch (e) {}
    wl = null;
    cur = null;
    $('stopBtn').textContent = 'Seizure ended';
    $('stopBtn').classList.remove('armed');
    showEndedScreen(len);
  }

  function showEndedScreen(len) {
    var ov = $('endedOverlay');
    var bar = $('endedBarFill');
    clearTimeout(endedTimer);
    clearTimeout(endedFadeTimer);
    clearTimeout(endedSwapTimer);
    $('endedMeta').textContent = 'Logged to past events · Length ' + len;
    bar.classList.remove('running');
    ov.hidden = false;
    ov.classList.remove('visible');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        ov.classList.add('visible');
        bar.classList.add('running');
      });
    });
    endedSwapTimer = setTimeout(function () {
      showIdle();
      window.scrollTo(0, 0);
    }, 550);
    endedTimer = setTimeout(hideEndedScreen, 5400);
  }

  function hideEndedScreen() {
    var ov = $('endedOverlay');
    clearTimeout(endedTimer);
    clearTimeout(endedFadeTimer);
    clearTimeout(endedSwapTimer);
    endedTimer = null;
    if ($('idle').hidden) {
      showIdle();
      window.scrollTo(0, 0);
    }
    ov.classList.remove('visible');
    endedFadeTimer = setTimeout(function () {
      ov.hidden = true;
      $('endedBarFill').classList.remove('running');
    }, 900);
  }

  function showRunning() {
    $('idle').hidden = true;
    $('running').hidden = false;
    $('appFooter').hidden = true;
    $('startedAt').textContent = tm(cur.start) + ', ' + dt(cur.start);
    renderTrack(activePlanFor(cur));
    renderLoc();
    renderEvents();
    sys();
    tick();
    window.scrollTo(0, 0);
  }

  function showIdle() {
    $('idle').hidden = false;
    $('running').hidden = true;
    $('appFooter').hidden = false;
    renderList();
  }

  /* ---------- rendering events & history ---------- */
  function renderEvents() {
    if (!cur) return;
    var ul = $('events');
    ul.innerHTML = '';
    var last = null;
    cur.events.forEach(function (e) {
      if (e.s > 0 && e.text !== 'Ended') last = e;
      var li = document.createElement('li');
      var b = document.createElement('b');
      b.textContent = fmt(e.s);
      var s = document.createElement('span');
      s.textContent = e.text;
      var c = document.createElement('time');
      c.textContent = tm(e.t);
      li.appendChild(b);
      li.appendChild(s);
      li.appendChild(c);
      ul.appendChild(li);
    });
    var bn = $('banner');
    if (last) {
      bn.hidden = false;
      bn.className = 'banner ' + last.lv;
      bn.textContent = last.text.charAt(0).toUpperCase() + last.text.slice(1);
    } else {
      bn.hidden = true;
    }
  }

  function dur(ep) {
    return ep.end ? fmt((ep.end - ep.start) / 1000) : 'not stopped';
  }

  function endedText(ep) {
    return ep.end ? tm(ep.end) : ep === cur ? 'In progress' : 'Not stopped';
  }

  function elapsedSec(ep) {
    var el = ep.end ? (ep.end - ep.start) / 1000 : ep === cur ? (Date.now() - ep.start) / 1000 : 0;
    var maxEv = ep.events
      ? ep.events.reduce(function (m, e) {
          return e.s > m ? e.s : m;
        }, 0)
      : 0;
    return Math.max(el, maxEv);
  }

  function epDoseInfo(ep) {
    var p = ep.plan;
    var doses = planDoses(p);
    if (!doses.length) return null;
    var el = elapsedSec(ep);
    var count = 0;
    doses.forEach(function (s) {
      if (el >= s) count++;
    });
    return {
      label: p.medName || 'Rescue med',
      count: count,
      max: doses.length
    };
  }

  function epEmergencyInfo(ep) {
    var p = ep.plan;
    if (!p || !p.emergencyEnabled || !p.emergencyAtSec) return null;
    var reached = elapsedSec(ep) >= p.emergencyAtSec;
    return {
      label: 'Emergency (' + (p.emergencyNumber || '000') + ')',
      reached: reached
    };
  }

  function renderList() {
    var box = $('list');
    var actions = $('historyActions');
    var count = $('eventCount');
    box.innerHTML = '';
    actions.hidden = !eps.length;
    count.hidden = !eps.length;
    if (eps.length) count.textContent = eps.length;

    if (!eps.length) {
      var p = document.createElement('p');
      p.className = 'note';
      p.textContent = 'Nothing logged yet. Each seizure you time will appear here.';
      box.appendChild(p);
      return;
    }

    function addRow(dl, label, content) {
      var dtEl = document.createElement('dt');
      dtEl.textContent = label;
      var ddEl = document.createElement('dd');
      if (typeof content === 'string' || typeof content === 'number') {
        ddEl.textContent = content;
      } else {
        ddEl.appendChild(content);
      }
      dl.appendChild(dtEl);
      dl.appendChild(ddEl);
      return ddEl;
    }

    function badge(text, cls) {
      var span = document.createElement('span');
      span.className = 'badge ' + cls;
      span.textContent = text;
      return span;
    }

    eps.forEach(function (ep, idx) {
      var d = document.createElement('div');
      d.className = 'ep';

      var head = document.createElement('div');
      head.className = 'ep-head';
      var h = document.createElement('h3');
      h.textContent = dt(ep.start);
      head.appendChild(h);

      if (ep !== cur) {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'ep-del';
        del.textContent = 'Remove';
        var armTimer = null;
        del.addEventListener('click', function () {
          if (armTimer) {
            clearTimeout(armTimer);
            armTimer = null;
            eps.splice(idx, 1);
            saveLogs();
            renderList();
            toast('Entry removed.');
            return;
          }
          del.textContent = 'Confirm?';
          del.classList.add('armed');
          armTimer = setTimeout(function () {
            armTimer = null;
            del.textContent = 'Remove';
            del.classList.remove('armed');
          }, 4000);
        });
        head.appendChild(del);
      }
      d.appendChild(head);

      var dl = document.createElement('dl');
      dl.className = 'ep-grid';
      if (ep.plan && ep.plan.planName) {
        addRow(dl, 'Plan', ep.plan.planName);
      }
      addRow(dl, 'Started', tm(ep.start));
      addRow(dl, 'Ended', endedText(ep));
      addRow(dl, 'Length', dur(ep));

      if (ep.loc) {
        var a = document.createElement('a');
        a.href = mapUrl(ep.loc);
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'Open map';
        addRow(dl, 'Location', a);
      } else {
        addRow(dl, 'Location', locText(ep));
      }

      var doseInfo = epDoseInfo(ep);
      if (doseInfo) {
        var doseContent =
          doseInfo.count >= 2
            ? badge(String(doseInfo.count), 'red')
            : doseInfo.count === 1
              ? badge('1', 'amber')
              : '0';
        addRow(dl, doseInfo.label, doseContent);
      }

      var emInfo = epEmergencyInfo(ep);
      if (emInfo) {
        addRow(dl, emInfo.label, emInfo.reached ? badge('Yes', 'red') : 'No');
      }

      d.appendChild(dl);
      box.appendChild(d);
    });
  }

  function summary() {
    return eps
      .map(function (ep) {
        var lines = [dt(ep.start)];
        if (ep.plan && ep.plan.planName) lines.push('Plan: ' + ep.plan.planName);
        lines.push('Started: ' + tm(ep.start));
        lines.push('Ended: ' + endedText(ep));
        lines.push('Length: ' + dur(ep));
        lines.push('Location: ' + (ep.loc ? locText(ep) + ' ' + mapUrl(ep.loc) : locText(ep)));
        var doseInfo = epDoseInfo(ep);
        if (doseInfo) lines.push(doseInfo.label + ': ' + doseInfo.count);
        var emInfo = epEmergencyInfo(ep);
        if (emInfo) lines.push(emInfo.label + ': ' + (emInfo.reached ? 'Yes' : 'No'));
        return lines.join('\n');
      })
      .join('\n\n');
  }

  function toast(t, targetId) {
    var el = $(targetId || 'toast');
    if (!el) return;
    el.textContent = t;
    setTimeout(function () {
      if (el.textContent === t) el.textContent = '';
    }, 4000);
  }

  function copyText(txt, onOk, onFail) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = txt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        onOk();
      } catch (e) {
        onFail();
      }
    }
    try {
      navigator.clipboard.writeText(txt).then(onOk, fallback);
    } catch (e) {
      fallback();
    }
  }

  /* ---------- form helpers (shared by onboarding & settings) ---------- */
  function readTimePair(minId, secId) {
    var mRaw = $(minId).value.trim();
    var sRaw = $(secId).value.trim();
    if (mRaw === '' && sRaw === '') return { empty: true, sec: null };
    var m = mRaw === '' ? 0 : Number(mRaw);
    var s = sRaw === '' ? 0 : Number(sRaw);
    if (!isFinite(m) || !isFinite(s) || m < 0 || s < 0 || s > 59 || m > 60) {
      return { empty: false, invalid: true, sec: null };
    }
    var total = Math.floor(m) * 60 + Math.floor(s);
    if (total <= 0) return { empty: false, invalid: true, sec: null };
    return { empty: false, invalid: false, sec: total };
  }

  function writeTimePair(minId, secId, sec) {
    if (!sec || sec <= 0) {
      $(minId).value = '';
      $(secId).value = '';
      return;
    }
    $(minId).value = String(Math.floor(sec / 60));
    $(secId).value = pad(sec % 60);
  }

  var DOSE_PRESETS = {
    '1': [60, 180, 300],
    '2': [300, 600, 900]
  };
  var EM_PRESETS = [300, 420, 600];

  function syncEmTimeChips(prefix, mode) {
    var row = $(prefix + 'EmTimeChips');
    var customBox = $(prefix + 'EmCustom');
    if (!row || !customBox) return;

    var activeKey = null;
    if (mode === 'other') {
      activeKey = 'other';
      customBox.hidden = false;
    } else {
      var parsed = readTimePair(prefix + 'EmMin', prefix + 'EmSec');
      if (parsed.empty) {
        activeKey = null;
        customBox.hidden = true;
      } else if (!parsed.invalid && EM_PRESETS.indexOf(parsed.sec) !== -1) {
        activeKey = String(parsed.sec);
        customBox.hidden = true;
      } else {
        activeKey = 'other';
        customBox.hidden = false;
      }
    }

    row.querySelectorAll('.chip').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-sec') === activeKey);
    });
  }

  function syncDoseChips(prefix, doseNum, mode) {
    var key = String(doseNum);
    var row = $(prefix + 'Dose' + key + 'Chips');
    var customBox = $(prefix + 'Dose' + key + 'Custom');
    if (!row || !customBox) return;

    var presets = DOSE_PRESETS[key] || [];
    var activeKey = null;
    if (mode === 'other') {
      activeKey = 'other';
      customBox.hidden = false;
    } else {
      var parsed = readTimePair(prefix + 'Dose' + key + 'Min', prefix + 'Dose' + key + 'Sec');
      if (parsed.empty) {
        activeKey = null;
        customBox.hidden = true;
      } else if (!parsed.invalid && presets.indexOf(parsed.sec) !== -1) {
        activeKey = String(parsed.sec);
        customBox.hidden = true;
      } else {
        activeKey = 'other';
        customBox.hidden = false;
      }
    }

    row.querySelectorAll('.chip').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-sec') === activeKey);
    });
  }

  function syncChips(inputId) {
    var val = $(inputId).value.trim();
    var row = document.querySelector('.chip-row[data-num-target="' + inputId + '"]');
    if (!row) return;
    row.querySelectorAll('.chip').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-num') === val);
    });
  }

  function readForm(prefix) {
    var medEnabled = $(prefix + 'MedEnabled').checked;
    var medName = $(prefix + 'MedName').value.trim();
    var d1 = readTimePair(prefix + 'Dose1Min', prefix + 'Dose1Sec');
    var d2 = readTimePair(prefix + 'Dose2Min', prefix + 'Dose2Sec');
    var prepLead = Number($(prefix + 'PrepLead').value) || 0;

    var emEnabled = $(prefix + 'EmEnabled').checked;
    var emTime = readTimePair(prefix + 'EmMin', prefix + 'EmSec');
    var emNum = $(prefix + 'EmNum').value.trim();

    var planName = $(prefix + 'PlanName').value.trim();
    var everyMinEl = $(prefix + 'EveryMin');
    var announceEveryMinute = everyMinEl ? everyMinEl.checked : plan.announceEveryMinute;

    var medError = '';
    if (medEnabled) {
      if (d1.empty || d1.invalid) {
        medError = 'Enter a valid Dose 1 time (for example, 1 min 00 sec).';
      } else if (!d2.empty && d2.invalid) {
        medError = 'Enter a valid Dose 2 time, or leave Dose 2 blank.';
      } else if (!d2.empty && d2.sec <= d1.sec) {
        medError = 'Dose 2 must be later than Dose 1.';
      }
    }

    var emError = '';
    if (emEnabled) {
      if (emTime.empty || emTime.invalid) {
        emError = 'Enter a valid time for the emergency call alert.';
      } else if (!emNum) {
        emError = 'Enter an emergency number (for example, 000 or 911).';
      }
    }

    var draft = sanitizePlan({
      planName: planName,
      medEnabled: medEnabled && !d1.empty && !d1.invalid,
      medName: medName,
      dose1Sec: d1.sec,
      dose2Sec: !d2.empty && !d2.invalid && d1.sec && d2.sec > d1.sec ? d2.sec : null,
      prepLeadSec: prepLead,
      emergencyEnabled: emEnabled && !emTime.empty && !emTime.invalid,
      emergencyAtSec: emTime.sec,
      emergencyNumber: emNum || '000',
      announceEveryMinute: announceEveryMinute
    });

    return {
      plan: draft,
      medError: medError,
      emError: emError,
      error: medError || emError
    };
  }

  function populateForm(prefix, p) {
    $(prefix + 'PlanName').value = p.planName || '';
    $(prefix + 'MedEnabled').checked = Boolean(p.medEnabled);
    $(prefix + 'MedFields').hidden = !p.medEnabled;
    $(prefix + 'MedName').value = p.medName || '';
    writeTimePair(prefix + 'Dose1Min', prefix + 'Dose1Sec', p.dose1Sec);
    syncDoseChips(prefix, 1);
    writeTimePair(prefix + 'Dose2Min', prefix + 'Dose2Sec', p.dose2Sec);
    syncDoseChips(prefix, 2);
    $(prefix + 'PrepLead').value = String(p.prepLeadSec === 0 ? 0 : p.prepLeadSec || 15);

    $(prefix + 'EmEnabled').checked = Boolean(p.emergencyEnabled);
    $(prefix + 'EmFields').hidden = !p.emergencyEnabled;
    writeTimePair(prefix + 'EmMin', prefix + 'EmSec', p.emergencyAtSec);
    syncEmTimeChips(prefix);
    $(prefix + 'EmNum').value = p.emergencyNumber || '000';
    syncChips(prefix + 'EmNum');

    var everyMinEl = $(prefix + 'EveryMin');
    if (everyMinEl) everyMinEl.checked = p.announceEveryMinute !== false;
  }

  /* ---------- modal management ---------- */
  function syncModalBodyClass() {
    var anyOpen =
      !$('onboardingOverlay').hidden ||
      !$('settingsOverlay').hidden ||
      !$('importOverlay').hidden ||
      !$('aboutOverlay').hidden;
    document.body.classList.toggle('modal-open', anyOpen);
  }

  function closeAllModals() {
    $('onboardingOverlay').hidden = true;
    $('settingsOverlay').hidden = true;
    $('importOverlay').hidden = true;
    $('aboutOverlay').hidden = true;
    pendingImportPlan = null;
    syncModalBodyClass();
  }

  function openAbout() {
    if (cur) return;
    closeAllModals();
    $('aboutOverlay').hidden = false;
    $('aboutOverlay').scrollTop = 0;
    syncModalBodyClass();
  }

  function closeAbout() {
    $('aboutOverlay').hidden = true;
    syncModalBodyClass();
  }

  /* ---------- onboarding ---------- */
  function showOnboardingStep(step) {
    obStep = step;
    var overlay = $('onboardingOverlay');
    overlay.querySelectorAll('.ob-step').forEach(function (el) {
      el.hidden = Number(el.getAttribute('data-ob-step')) !== step;
    });
    overlay.querySelectorAll('.ob-dot').forEach(function (dot) {
      var idx = Number(dot.getAttribute('data-step'));
      dot.classList.toggle('active', idx === step);
      dot.classList.toggle('done', idx < step);
    });
    var stepLabel = $('obStepLabel');
    if (stepLabel) stepLabel.textContent = 'Step ' + (step + 1) + ' of 4';
    if (step === 3) {
      var res = readForm('ob');
      renderPreview($('obPreviewList'), res.plan, $('obPreviewBadge'));
    }
    overlay.scrollTop = 0;
  }

  function openOnboarding(fromExisting) {
    if (cur) return;
    closeAllModals();
    populateForm('ob', fromExisting ? plan : defaultPlan());
    $('obMedError').hidden = true;
    $('obEmError').hidden = true;
    $('onboardingOverlay').hidden = false;
    showOnboardingStep(0);
    syncModalBodyClass();
  }

  /* ---------- settings ---------- */
  function updateSettingsPreview() {
    var res = readForm('st');
    renderPreview($('stPreviewList'), res.plan, $('stPreviewBadge'));
  }

  function openSettings() {
    if (cur) return;
    closeAllModals();
    populateForm('st', plan);
    $('stError').hidden = true;
    $('manualImportError').hidden = true;
    $('manualImportInput').value = '';
    $('shareToast').textContent = '';
    updateSettingsPreview();
    $('settingsOverlay').hidden = false;
    $('settingsOverlay').scrollTop = 0;
    syncModalBodyClass();
  }

  function closeSettings() {
    $('settingsOverlay').hidden = true;
    syncModalBodyClass();
  }

  /* ---------- shared plan import ---------- */
  function openImportConfirm(p) {
    if (cur || !p) return;
    closeAllModals();
    pendingImportPlan = p;
    $('importTitle').textContent = p.planName ? 'Load "' + p.planName + '"?' : 'Load shared plan?';
    $('importLead').textContent =
      'Review these timings against your Seizure Management Plan before saving to this device.';
    $('importPreviewHead').textContent = p.planName ? p.planName : 'Alert timeline';
    renderPreview($('importPreviewList'), p, $('importPreviewBadge'));
    $('importOverlay').hidden = false;
    $('importOverlay').scrollTop = 0;
    syncModalBodyClass();
  }

  function checkIncomingHash() {
    if (cur) return false;
    var h = location.hash || '';
    if (h.indexOf('#plan=') !== 0) return false;
    var parsed = decodePlan(h);
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) {}
    if (parsed) {
      openImportConfirm(parsed);
      return true;
    }
    toast('That shared plan link could not be read.');
    return false;
  }

  /* ---------- wiring ---------- */
  $('endedCloseBtn').addEventListener('click', hideEndedScreen);
  $('startBtn').addEventListener('click', start);
  $('settingsBtn').addEventListener('click', openSettings);
  $('aboutBtn').addEventListener('click', openAbout);
  $('aboutCloseBtn').addEventListener('click', closeAbout);
  $('aboutDoneBtn').addEventListener('click', closeAbout);
  $('aboutOverlay').addEventListener('click', function (ev) {
    if (ev.target === $('aboutOverlay')) closeAbout();
  });

  $('testBtn').addEventListener('click', function () {
    runSoundTest($('testBtn'));
  });

  $('stopBtn').addEventListener('click', function () {
    var b = $('stopBtn');
    if (stopArm) {
      clearTimeout(stopArm);
      stopArm = null;
      stop();
      return;
    }
    b.textContent = 'Tap again to confirm';
    b.classList.add('armed');
    stopArm = setTimeout(function () {
      stopArm = null;
      b.textContent = 'Seizure ended';
      b.classList.remove('armed');
    }, 4000);
  });

  $('copyBtn').addEventListener('click', function () {
    if (!eps.length) {
      toast('Nothing to copy yet.');
      return;
    }
    copyText(
      summary(),
      function () {
        toast('Copied.');
      },
      function () {
        toast('Could not copy.');
      }
    );
  });

  $('clearBtn').addEventListener('click', function () {
    if (cur) {
      toast('Stop the current timer first.');
      return;
    }
    if (!eps.length) return;
    var b = $('clearBtn');
    if (clearArm) {
      clearTimeout(clearArm);
      clearArm = null;
      b.textContent = 'Clear history';
      eps = [];
      saveLogs();
      renderList();
      toast('History cleared.');
      return;
    }
    b.textContent = 'Tap again to clear';
    clearArm = setTimeout(function () {
      clearArm = null;
      b.textContent = 'Clear history';
    }, 4000);
  });

  /* chip quick-picks for Dose 1 & Dose 2 times */
  document.querySelectorAll('.time-chips[data-dose-prefix]').forEach(function (row) {
    var prefix = row.getAttribute('data-dose-prefix');
    var doseNum = row.getAttribute('data-dose-num');
    row.addEventListener('click', function (ev) {
      var btn = ev.target.closest('.chip');
      if (!btn) return;
      var val = btn.getAttribute('data-sec');
      var minId = prefix + 'Dose' + doseNum + 'Min';
      var secId = prefix + 'Dose' + doseNum + 'Sec';
      if (val === 'other') {
        if (doseNum === '2' && btn.classList.contains('active')) {
          writeTimePair(minId, secId, null);
          syncDoseChips(prefix, doseNum);
        } else {
          syncDoseChips(prefix, doseNum, 'other');
          $(minId).focus();
        }
      } else if (doseNum === '2' && btn.classList.contains('active')) {
        writeTimePair(minId, secId, null);
        syncDoseChips(prefix, doseNum);
      } else {
        writeTimePair(minId, secId, Number(val));
        syncDoseChips(prefix, doseNum);
      }
      if (prefix === 'ob') $('obMedError').hidden = true;
      if (prefix === 'st') {
        $('stError').hidden = true;
        updateSettingsPreview();
      }
    });
  });

  /* chip quick-picks for Emergency call time */
  document.querySelectorAll('.time-chips[data-em-prefix]').forEach(function (row) {
    var prefix = row.getAttribute('data-em-prefix');
    row.addEventListener('click', function (ev) {
      var btn = ev.target.closest('.chip');
      if (!btn) return;
      var val = btn.getAttribute('data-sec');
      if (val === 'other') {
        syncEmTimeChips(prefix, 'other');
        $(prefix + 'EmMin').focus();
      } else {
        writeTimePair(prefix + 'EmMin', prefix + 'EmSec', Number(val));
        syncEmTimeChips(prefix);
      }
      if (prefix === 'ob') $('obEmError').hidden = true;
      if (prefix === 'st') {
        $('stError').hidden = true;
        updateSettingsPreview();
      }
    });
  });

  /* chip quick-picks for emergency numbers */
  document.querySelectorAll('.chip-row[data-num-target]').forEach(function (row) {
    var targetId = row.getAttribute('data-num-target');
    row.addEventListener('click', function (ev) {
      var btn = ev.target.closest('.chip');
      if (!btn) return;
      $(targetId).value = btn.getAttribute('data-num');
      syncChips(targetId);
      if (targetId === 'stEmNum') updateSettingsPreview();
    });
  });

  /* onboarding wiring */
  $('obStartSetupBtn').addEventListener('click', function () {
    showOnboardingStep(1);
  });

  $('obSkipBtn').addEventListener('click', function () {
    markOnboarded();
    closeAllModals();
  });

  $('obMedEnabled').addEventListener('change', function () {
    $('obMedFields').hidden = !$('obMedEnabled').checked;
    $('obMedError').hidden = true;
  });

  $('obEmEnabled').addEventListener('change', function () {
    $('obEmFields').hidden = !$('obEmEnabled').checked;
    $('obEmError').hidden = true;
  });

  $('obEmNum').addEventListener('input', function () {
    syncChips('obEmNum');
  });

  $('obBack1Btn').addEventListener('click', function () {
    showOnboardingStep(0);
  });

  $('obNext1Btn').addEventListener('click', function () {
    var res = readForm('ob');
    if (res.medError) {
      $('obMedError').textContent = res.medError;
      $('obMedError').hidden = false;
      return;
    }
    $('obMedError').hidden = true;
    showOnboardingStep(2);
  });

  $('obBack2Btn').addEventListener('click', function () {
    showOnboardingStep(1);
  });

  $('obNext2Btn').addEventListener('click', function () {
    var res = readForm('ob');
    if (res.emError) {
      $('obEmError').textContent = res.emError;
      $('obEmError').hidden = false;
      return;
    }
    $('obEmError').hidden = true;
    showOnboardingStep(3);
  });

  $('obBack3Btn').addEventListener('click', function () {
    showOnboardingStep(2);
  });

  $('obTestSoundBtn').addEventListener('click', function () {
    runSoundTest($('obTestSoundBtn'));
  });

  $('obFinishBtn').addEventListener('click', function () {
    var res = readForm('ob');
    savePlan(res.plan);
    markOnboarded();
    closeAllModals();
    toast(hasConfiguredAlerts(plan) ? 'Plan saved.' : 'Timer ready.');
  });

  /* settings wiring */
  $('settingsCloseBtn').addEventListener('click', closeSettings);
  $('stCancelBtn').addEventListener('click', closeSettings);

  $('stMedEnabled').addEventListener('change', function () {
    $('stMedFields').hidden = !$('stMedEnabled').checked;
    $('stError').hidden = true;
    updateSettingsPreview();
  });

  $('stEmEnabled').addEventListener('change', function () {
    $('stEmFields').hidden = !$('stEmEnabled').checked;
    $('stError').hidden = true;
    updateSettingsPreview();
  });

  [
    'stPlanName',
    'stMedName',
    'stDose1Min',
    'stDose1Sec',
    'stDose2Min',
    'stDose2Sec',
    'stPrepLead',
    'stEmMin',
    'stEmSec',
    'stEmNum',
    'stEveryMin'
  ].forEach(function (id) {
    var el = $(id);
    el.addEventListener('input', function () {
      if (id === 'stEmNum') syncChips('stEmNum');
      $('stError').hidden = true;
      updateSettingsPreview();
    });
    el.addEventListener('change', updateSettingsPreview);
  });

  $('stSaveBtn').addEventListener('click', function () {
    var res = readForm('st');
    if (res.error) {
      $('stError').textContent = res.error;
      $('stError').hidden = false;
      return;
    }
    savePlan(res.plan);
    markOnboarded();
    closeSettings();
    toast('Plan saved.');
  });

  $('sharePlanBtn').addEventListener('click', function () {
    var res = readForm('st');
    if (res.error) {
      $('stError').textContent = res.error;
      $('stError').hidden = false;
      return;
    }
    var url = buildShareUrl(res.plan);
    var title = res.plan.planName ? res.plan.planName + ' - Seizure timer' : 'Seizure timer plan';
    if (navigator.share) {
      navigator
        .share({ title: title, text: 'Open this link to load my Seizure timer plan.', url: url })
        .catch(function () {});
    } else {
      copyText(
        url,
        function () {
          toast('Share link copied.', 'shareToast');
        },
        function () {
          toast('Could not copy link.', 'shareToast');
        }
      );
    }
  });

  $('copyPlanLinkBtn').addEventListener('click', function () {
    var res = readForm('st');
    if (res.error) {
      $('stError').textContent = res.error;
      $('stError').hidden = false;
      return;
    }
    copyText(
      buildShareUrl(res.plan),
      function () {
        toast('Share link copied.', 'shareToast');
      },
      function () {
        toast('Could not copy link.', 'shareToast');
      }
    );
  });

  $('manualImportBtn').addEventListener('click', function () {
    var val = $('manualImportInput').value.trim();
    var parsed = decodePlan(val);
    if (!parsed) {
      $('manualImportError').textContent = 'Could not read that link. Paste the full shared plan link.';
      $('manualImportError').hidden = false;
      return;
    }
    $('manualImportError').hidden = true;
    openImportConfirm(parsed);
  });

  $('resetTimerOnlyBtn').addEventListener('click', function () {
    populateForm('st', defaultPlan());
    $('stError').hidden = true;
    updateSettingsPreview();
    toast('Cleared to timer only. Tap Save plan to apply.', 'shareToast');
  });

  $('replayOnboardingBtn').addEventListener('click', function () {
    openOnboarding(true);
  });

  /* import confirmation wiring */
  $('importTestSoundBtn').addEventListener('click', function () {
    runSoundTest($('importTestSoundBtn'));
  });

  $('importCancelBtn').addEventListener('click', function () {
    closeAllModals();
  });

  $('importApplyBtn').addEventListener('click', function () {
    if (!pendingImportPlan) return;
    savePlan(pendingImportPlan);
    markOnboarded();
    closeAllModals();
    toast('Shared plan saved to this device.');
  });

  /* global listeners */
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (!$('settingsOverlay').hidden) closeSettings();
      else if (!$('aboutOverlay').hidden) closeAbout();
      else if (!$('importOverlay').hidden) closeAllModals();
    }
  });

  window.addEventListener('hashchange', checkIncomingHash);

  document.addEventListener('pointerdown', function () {
    if (!audio || audio.state === 'suspended') {
      unlock();
      if (cur) sys();
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && cur) {
      wake();
      tick();
    }
  });

  /* ---------- init ---------- */
  if (eps[0] && !eps[0].end && Date.now() - eps[0].start < 3 * 3600 * 1000) {
    cur = eps[0];
    timer = setInterval(tick, 250);
    showRunning();
  } else {
    var handledHash = checkIncomingHash();
    if (!handledHash && !isOnboarded()) {
      openOnboarding(false);
    }
  }
  renderList();

  /* register offline service worker when served over http(s) */
  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  }
})();
