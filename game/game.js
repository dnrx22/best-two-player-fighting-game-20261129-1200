// Ember Clash — an original two-player fighting game.
// Two fighters on one screen, health bars, a round timer, moves with
// different ranges, and a round that ends with a winner (KO or timeout).
// Static files only: no network requests, no external assets.
// All sound is synthesized with WebAudio. Deterministic screenshot
// staging via ?shot=start|play|end&seed=N (fixed poses, no animation).

(function () {
  'use strict';

  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var W = 1280, H = 720;
  var GROUND = 620;
  var ROUND_TIME = 60;

  // ---------- tiny deterministic RNG (seeded; only used for shot staging
  // and cosmetic particles so live play never depends on wall time) ----------
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- audio: synthesized, no files ----------
  var audioCtx = null;
  function ensureAudio() {
    if (!audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audioCtx = null; }
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }
  function tone(freq, dur, type, vol, slideTo) {
    if (!audioCtx) return;
    var t0 = audioCtx.currentTime;
    var osc = audioCtx.createOscillator();
    var gain = audioCtx.createGain();
    osc.type = type || 'square';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gain.gain.setValueAtTime(vol || 0.12, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }
  function noiseBurst(dur, vol, lowpass) {
    if (!audioCtx) return;
    var t0 = audioCtx.currentTime;
    var len = Math.max(1, Math.floor(audioCtx.sampleRate * dur));
    var buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var src = audioCtx.createBufferSource(); src.buffer = buf;
    var filt = audioCtx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = lowpass || 900;
    var gain = audioCtx.createGain(); gain.gain.setValueAtTime(vol || 0.2, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(filt); filt.connect(gain); gain.connect(audioCtx.destination);
    src.start(t0);
  }
  var sfx = {
    punch: function () { noiseBurst(0.09, 0.25, 700); tone(160, 0.08, 'sine', 0.2, 70); },
    kick: function () { noiseBurst(0.14, 0.3, 500); tone(110, 0.14, 'sine', 0.25, 45); },
    block: function () { tone(520, 0.05, 'square', 0.07); },
    special: function () { tone(220, 0.3, 'sawtooth', 0.14, 880); noiseBurst(0.25, 0.2, 2400); },
    jump: function () { tone(300, 0.12, 'sine', 0.08, 620); },
    bell: function () { tone(880, 0.5, 'sine', 0.16); tone(1320, 0.4, 'sine', 0.08); },
    ko: function () { noiseBurst(0.5, 0.35, 400); tone(90, 0.5, 'sine', 0.3, 30); },
    select: function () { tone(660, 0.08, 'square', 0.1); tone(990, 0.1, 'square', 0.1); }
  };

  // ---------- moves: range / damage / speed differ on purpose ----------
  var MOVES = {
    punch:   { range: 78,  dmg: 6,  startup: 70,  active: 110, recover: 170, cooldown: 0,    color: '#ffd166' },
    kick:    { range: 118, dmg: 11, startup: 140, active: 130, recover: 260, cooldown: 0,    color: '#ff9f43' },
    special: { range: 165, dmg: 18, startup: 220, active: 160, recover: 380, cooldown: 3000, color: '#ff5e78' }
  };

  function makeFighter(cfg) {
    return {
      name: cfg.name, title: cfg.title,
      color: cfg.color, dark: cfg.dark, accent: cfg.accent,
      x: cfg.x, y: GROUND, vx: 0, vy: 0, dir: cfg.dir,
      w: 64, h: 128, hp: 100, maxHp: 100,
      onGround: true, blocking: false, crouch: false,
      state: 'idle', stateT: 0, attack: null, attackHasHit: false,
      specialReadyAt: 0, hitFlash: 0, ko: false, wins: 0,
      walkPhase: 0, ear: cfg.ear, tail: cfg.tail
    };
  }

  var P1 = makeFighter({ name: 'KIRA', title: 'the Ember Fox', color: '#ff8c42', dark: '#c85a17', accent: '#ffd166', x: 380, dir: 1, ear: 'fox', tail: 'fox' });
  var P2 = makeFighter({ name: 'BRAM', title: 'the Stone Badger', color: '#4ecdc4', dark: '#1f7a72', accent: '#a8e6cf', x: 900, dir: -1, ear: 'badger', tail: 'badger' });

  var game = {
    phase: 'title', // title | fight | roundEnd | matchEnd
    timer: ROUND_TIME,
    timerAcc: 0,
    round: 1,
    winner: null,
    endReason: '',
    endT: 0,
    shake: 0,
    particles: [],
    floaters: [],
    startT: 0
  };

  // ---------- input ----------
  var keys = {};
  var KEYMAP = {
    p1: { left: 'KeyA', right: 'KeyD', jump: 'KeyW', block: 'KeyS', punch: 'KeyF', kick: 'KeyG', special: 'KeyH' },
    p2: { left: 'ArrowLeft', right: 'ArrowRight', jump: 'ArrowUp', block: 'ArrowDown', punch: 'Comma', kick: 'Period', special: 'Slash' }
  };
  window.addEventListener('keydown', function (e) {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].indexOf(e.code) >= 0) e.preventDefault();
    if (!e.repeat) keys[e.code] = true;
    if (e.code === 'Enter' || e.code === 'Space') {
      if (game.phase === 'title') startMatch();
      else if (game.phase === 'matchEnd') resetMatch();
    }
    if (e.code === 'KeyR' && (game.phase === 'roundEnd' || game.phase === 'matchEnd')) resetMatch();
    if (e.code === 'KeyP' && game.phase === 'fight') game.phase = 'paused';
    else if (e.code === 'KeyP' && game.phase === 'paused') game.phase = 'fight';
  });
  window.addEventListener('keyup', function (e) { keys[e.code] = false; });

  // Mouse: click buttons on title / end screens, and on-screen attack pads.
  canvas.addEventListener('mousedown', function (e) {
    ensureAudio();
    var r = canvas.getBoundingClientRect();
    var mx = (e.clientX - r.left) * (W / r.width);
    var my = (e.clientY - r.top) * (H / r.height);
    if (game.phase === 'title') { if (mx > 370 && mx < 910 && my > 560 && my < 630) startMatch(); return; }
    if (game.phase === 'matchEnd') { if (mx > 490 && mx < 790 && my > 560 && my < 620) resetMatch(); return; }
    if (game.phase !== 'fight') return;
    // On-screen pads: left half belongs to P1, right half to P2.
    // Bottom strip: punch / kick / special buttons per side.
    var pad = padAt(mx, my);
    if (pad) doAttack(pad.fighter, pad.move);
  });
  function padAt(mx, my) {
    if (my < 648 || my > 700) return null;
    var cols = ['punch', 'kick', 'special'];
    for (var i = 0; i < 3; i++) {
      var x0 = 24 + i * 86;
      if (mx >= x0 && mx <= x0 + 78) return { fighter: P1, move: cols[i] };
      var x1 = W - 24 - (i + 1) * 86 + 8;
      if (mx >= x1 && mx <= x1 + 78) return { fighter: P2, move: cols[2 - i] };
    }
    return null;
  }

  function startMatch() {
    ensureAudio(); sfx.bell();
    resetFighters();
    game.phase = 'fight'; game.timer = ROUND_TIME; game.timerAcc = 0;
    game.winner = null; game.endReason = ''; game.round = 1;
    P1.wins = 0; P2.wins = 0;
  }
  function resetMatch() { startMatch(); }
  function resetFighters() {
    [P1, P2].forEach(function (f, i) {
      f.x = i === 0 ? 380 : 900; f.y = GROUND; f.vx = 0; f.vy = 0;
      f.hp = 100; f.state = 'idle'; f.stateT = 0; f.attack = null;
      f.blocking = false; f.ko = false; f.hitFlash = 0; f.specialReadyAt = 0;
      f.dir = i === 0 ? 1 : -1;
    });
    game.particles = []; game.floaters = [];
  }

  // ---------- combat ----------
  function doAttack(f, moveName) {
    if (game.phase !== 'fight' || f.state === 'attack' || f.ko) return;
    if (f.state === 'hit') return;
    var move = MOVES[moveName];
    if (moveName === 'special') {
      var now = performance.now();
      if (now < f.specialReadyAt) return;
      f.specialReadyAt = now + move.cooldown;
    }
    f.attack = { name: moveName, move: move, t: 0 };
    f.state = 'attack'; f.stateT = 0; f.attackHasHit = false;
    if (moveName === 'special') sfx.special();
  }

  function facing(f, other) { return other.x >= f.x ? 1 : -1; }

  function updateFighter(f, other, map, dt) {
    if (f.ko) return;
    f.stateT += dt;
    if (f.hitFlash > 0) f.hitFlash -= dt;

    if (f.state === 'attack' && f.attack) {
      var a = f.attack; a.t += dt;
      var total = a.move.startup + a.move.active + a.move.recover;
      if (!f.attackHasHit && a.t >= a.move.startup && a.t <= a.move.startup + a.move.active) {
        var dist = Math.abs(other.x - f.x);
        var inFront = (other.x - f.x) * f.dir > 0;
        if (dist <= a.move.range + other.w / 2 && inFront && !other.ko) {
          f.attackHasHit = true;
          applyHit(f, other, a.move);
        }
      }
      if (a.t >= total) { f.attack = null; f.state = 'idle'; f.stateT = 0; }
      return;
    }
    if (f.state === 'hit') {
      if (f.stateT > 260) { f.state = 'idle'; f.stateT = 0; }
      // knockback slide
      f.x += f.vx * dt / 1000; f.vx *= 0.86;
      clampX(f); return;
    }

    // movement
    var speed = 340;
    var moving = false;
    f.blocking = !!keys[map.block] && f.onGround;
    if (!f.blocking) {
      if (keys[map.left]) { f.x -= speed * dt / 1000; f.dir = -1; moving = true; }
      if (keys[map.right]) { f.x += speed * dt / 1000; f.dir = 1; moving = true; }
    }
    f.dir = facing(f, other);
    if (keys[map.jump] && f.onGround) { f.vy = -820; f.onGround = false; sfx.jump(); }
    if (keys[map.punch]) doAttack(f, 'punch');
    else if (keys[map.kick]) doAttack(f, 'kick');
    else if (keys[map.special]) doAttack(f, 'special');

    f.state = f.blocking ? 'block' : (moving ? 'walk' : 'idle');
    if (moving) f.walkPhase += dt / 90;

    // gravity
    f.vy += 2400 * dt / 1000;
    f.y += f.vy * dt / 1000;
    if (f.y >= GROUND) { f.y = GROUND; f.vy = 0; f.onGround = true; }
    clampX(f);
    // body push-apart
    var overlap = (f.w / 2 + other.w / 2 + 8) - Math.abs(f.x - other.x);
    if (overlap > 0 && Math.abs(f.y - other.y) < 100) {
      var push = overlap / 2 * (f.x < other.x ? -1 : 1);
      f.x += push; other.x -= push;
      clampX(f); clampX(other);
    }
  }
  function clampX(f) { f.x = Math.max(70, Math.min(W - 70, f.x)); }

  function applyHit(att, def, move) {
    var blocked = def.blocking && def.state !== 'attack';
    var dmg = blocked ? 1 : move.dmg;
    def.hp = Math.max(0, def.hp - dmg);
    def.hitFlash = 180;
    game.shake = blocked ? 3 : 7;
    if (blocked) { sfx.block(); }
    else {
      if (move.dmg >= 18) sfx.kick(); else if (move.dmg >= 11) sfx.kick(); else sfx.punch();
      def.state = 'hit'; def.stateT = 0;
      def.vx = att.dir * (move.dmg >= 11 ? 260 : 140);
      def.y = Math.max(GROUND - 4, def.y - 2);
      spawnBurst(def.x + (att.dir * -20), def.y - 80, move.color, move.dmg >= 11 ? 14 : 8);
      addFloater(def.x, def.y - 150, '-' + dmg, move.dmg >= 18 ? '#ff5e78' : '#ffffff');
    }
    if (def.hp <= 0) endRound(att, def, 'K.O.');
  }

  function spawnBurst(x, y, color, n) {
    for (var i = 0; i < n; i++) {
      var ang = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 220;
      game.particles.push({ x: x, y: y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 60, life: 350 + Math.random() * 250, t: 0, color: color, r: 3 + Math.random() * 4 });
    }
  }
  function addFloater(x, y, text, color) {
    game.floaters.push({ x: x, y: y, text: text, color: color, t: 0, life: 800 });
  }

  function endRound(winner, loser, reason) {
    loser.ko = true; loser.state = 'ko'; loser.hp = 0;
    game.phase = 'roundEnd'; game.winner = winner; game.endReason = reason; game.endT = 0;
    winner.wins++;
    sfx.ko();
    spawnBurst(loser.x, loser.y - 70, '#ffffff', 26);
  }

  function update(dt) {
    if (game.phase === 'fight') {
      game.timerAcc += dt;
      if (game.timerAcc >= 1000) {
        game.timerAcc -= 1000;
        game.timer -= 1;
        if (game.timer <= 0) {
          game.timer = 0;
          var w = P1.hp === P2.hp ? null : (P1.hp > P2.hp ? P1 : P2);
          if (!w) { game.phase = 'matchEnd'; game.winner = null; game.endReason = 'DRAW — TIME UP'; game.endT = 0; }
          else endRound(w, w === P1 ? P2 : P1, 'TIME UP');
        }
      }
      updateFighter(P1, P2, KEYMAP.p1, dt);
      updateFighter(P2, P1, KEYMAP.p2, dt);
    } else if (game.phase === 'roundEnd' || game.phase === 'matchEnd') {
      game.endT += dt;
      if (game.phase === 'roundEnd' && game.endT > 2200) game.phase = 'matchEnd';
    }
    // particles & floaters always animate
    for (var i = game.particles.length - 1; i >= 0; i--) {
      var p = game.particles[i]; p.t += dt;
      if (p.t >= p.life) { game.particles.splice(i, 1); continue; }
      p.x += p.vx * dt / 1000; p.y += p.vy * dt / 1000; p.vy += 500 * dt / 1000;
    }
    for (var j = game.floaters.length - 1; j >= 0; j--) {
      var fl = game.floaters[j]; fl.t += dt; fl.y -= 40 * dt / 1000;
      if (fl.t >= fl.life) game.floaters.splice(j, 1);
    }
    if (game.shake > 0) game.shake = Math.max(0, game.shake - dt / 40);
  }

  // ---------- rendering ----------
  function drawBackground() {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#2b1d4e'); g.addColorStop(0.62, '#4a2b5e'); g.addColorStop(1, '#1c1530');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // sun / ember moon
    ctx.fillStyle = '#ffb347';
    ctx.beginPath(); ctx.arc(1060, 130, 62, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,179,71,0.25)';
    ctx.beginPath(); ctx.arc(1060, 130, 86, 0, Math.PI * 2); ctx.fill();
    // distant torii-like arches (original arena: Ember Shrine)
    ctx.fillStyle = '#3a2560';
    ctx.fillRect(90, 300, 26, 220); ctx.fillRect(210, 300, 26, 220); ctx.fillRect(70, 285, 186, 22);
    ctx.fillRect(1020, 330, 22, 190); ctx.fillRect(1120, 330, 22, 190); ctx.fillRect(1004, 318, 154, 18);
    // mountains
    ctx.fillStyle = '#241a3e';
    ctx.beginPath(); ctx.moveTo(0, 520); ctx.lineTo(300, 340); ctx.lineTo(560, 520); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(720, 520); ctx.lineTo(980, 360); ctx.lineTo(1280, 520); ctx.closePath(); ctx.fill();
    // floor
    var fg = ctx.createLinearGradient(0, GROUND, 0, H);
    fg.addColorStop(0, '#5b3a6e'); fg.addColorStop(1, '#2a1b40');
    ctx.fillStyle = fg; ctx.fillRect(0, GROUND, W, H - GROUND);
    ctx.fillStyle = '#6d4483'; ctx.fillRect(0, GROUND, W, 6);
    // floor lanterns
    for (var i = 0; i < 5; i++) {
      var lx = 150 + i * 240;
      ctx.fillStyle = '#ff5e78';
      ctx.beginPath(); ctx.arc(lx, GROUND + 34, 12, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,94,120,0.2)';
      ctx.beginPath(); ctx.arc(lx, GROUND + 34, 26, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawFighter(f) {
    ctx.save();
    ctx.translate(f.x, f.y);
    var bob = f.state === 'walk' ? Math.sin(f.walkPhase) * 3 : Math.sin((Date.now() % 2000) / 2000 * Math.PI * 2 + (f === P1 ? 0 : 1.5)) * 2;
    if (f.state === 'idle') ctx.translate(0, bob);
    if (f.ko) { ctx.rotate(f.dir * 1.45); ctx.translate(0, -6); }
    var flash = f.hitFlash > 0;
    var body = flash ? '#ffffff' : f.color;
    var dark = flash ? '#dddddd' : f.dark;
    var flip = f.dir === -1 ? -1 : 1;
    ctx.scale(flip, 1);

    // tail
    ctx.fillStyle = dark;
    ctx.beginPath();
    if (f.tail === 'fox') { ctx.moveTo(-26, -46); ctx.quadraticCurveTo(-70, -70, -58, -24); ctx.quadraticCurveTo(-40, -30, -26, -34); }
    else { ctx.moveTo(-24, -40); ctx.quadraticCurveTo(-52, -52, -48, -18); ctx.quadraticCurveTo(-34, -24, -24, -26); }
    ctx.closePath(); ctx.fill();
    // legs
    ctx.fillStyle = dark;
    var step = f.state === 'walk' ? Math.sin(f.walkPhase) * 10 : 0;
    ctx.fillRect(-16, -34 + Math.max(0, step), 12, 34 - Math.max(0, step));
    ctx.fillRect(6, -34 + Math.max(0, -step), 12, 34 - Math.max(0, -step));
    // body
    ctx.fillStyle = body;
    roundRect(-30, -96, 60, 68, 22); ctx.fill();
    ctx.fillStyle = f.accent;
    roundRect(-20, -84, 40, 40, 14); ctx.fill();
    // arms
    var armExt = 0, armY = -72;
    if (f.state === 'attack' && f.attack) {
      var a = f.attack;
      var prog = Math.min(1, a.t / a.move.startup);
      armExt = 14 + prog * (a.move.range * 0.55);
      armY = a.name === 'kick' ? -58 : -76;
    } else if (f.state === 'block') { armExt = -6; }
    ctx.fillStyle = body;
    if (f.state === 'attack' && f.attack && f.attack.name === 'kick') {
      // kicking leg extended
      ctx.fillRect(18, -52, 14 + armExt, 12);
      ctx.fillStyle = dark; ctx.fillRect(18 + armExt, -54, 14, 16);
    } else {
      roundRect(16, armY - 8, 16 + armExt, 16, 8); ctx.fill();
      ctx.fillStyle = f.accent;
      ctx.beginPath(); ctx.arc(32 + armExt, armY, 9, 0, Math.PI * 2); ctx.fill();
    }
    // back arm
    ctx.fillStyle = dark;
    roundRect(-34, -78, 14, 16, 7); ctx.fill();
    // head
    ctx.fillStyle = body;
    ctx.beginPath(); ctx.arc(6, -118, 30, 0, Math.PI * 2); ctx.fill();
    // ears
    ctx.fillStyle = body;
    if (f.ear === 'fox') {
      ctx.beginPath(); ctx.moveTo(-14, -138); ctx.lineTo(-22, -168); ctx.lineTo(2, -146); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(16, -142); ctx.lineTo(30, -166); ctx.lineTo(34, -138); ctx.closePath(); ctx.fill();
      ctx.fillStyle = f.accent;
      ctx.beginPath(); ctx.moveTo(-15, -142); ctx.lineTo(-20, -160); ctx.lineTo(-6, -146); ctx.closePath(); ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(-16, -142, 11, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(26, -140, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(-16, -142, 5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(26, -140, 5, 0, Math.PI * 2); ctx.fill();
      // badger stripe
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, -148, 12, 58);
    }
    // eyes (determined, facing forward)
    ctx.fillStyle = '#1a1025';
    ctx.beginPath(); ctx.arc(16, -122, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(28, -120, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(17.5, -123.5, 1.5, 0, Math.PI * 2); ctx.fill();
    // special aura while charging
    if (f.state === 'attack' && f.attack && f.attack.name === 'special') {
      ctx.strokeStyle = MOVES.special.color; ctx.lineWidth = 4;
      ctx.globalAlpha = 0.6 + 0.4 * Math.sin(Date.now() / 60);
      ctx.beginPath(); ctx.arc(6, -80, 62 + Math.sin(Date.now() / 90) * 6, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // shadow
    ctx.restore();
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(f.x, GROUND + 8, 46, 8, 0, 0, Math.PI * 2); ctx.fill();
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawHUD() {
    // health bars
    bar(40, 28, 480, 26, P1.hp / 100, P1.color, false);
    bar(W - 40 - 480, 28, 480, 26, P2.hp / 100, P2.color, true);
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'left'; ctx.fillStyle = '#fff';
    ctx.fillText('P1 · ' + P1.name, 40, 78);
    ctx.textAlign = 'right';
    ctx.fillText(P2.name + ' · P2', W - 40, 78);
    ctx.textAlign = 'center';
    // timer
    ctx.fillStyle = '#1a1025';
    ctx.beginPath(); ctx.arc(W / 2, 46, 34, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#ffd166'; ctx.font = 'bold 30px sans-serif';
    ctx.fillText(String(game.timer), W / 2, 56);
    // round + wins
    ctx.fillStyle = '#cfc4e8'; ctx.font = '16px sans-serif';
    ctx.fillText('ROUND ' + game.round + '   ·   first to 2 round wins takes the match — P1 ' + P1.wins + ' : ' + P2.wins + ' P2', W / 2, 96);
    // special cooldown pips
    var now = performance.now();
    pip(40, 92, 'SPECIAL READY', now >= P1.specialReadyAt, P1.accent);
    pip(W - 40, 92, 'SPECIAL READY', now >= P2.specialReadyAt, P2.accent, true);
  }
  function bar(x, y, w, h, frac, color, flip) {
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    roundRect(x - 3, y - 3, w + 6, h + 6, 8); ctx.fill();
    ctx.fillStyle = '#3a2b52'; roundRect(x, y, w, h, 6); ctx.fill();
    var fw = Math.max(0, w * frac);
    ctx.fillStyle = frac > 0.3 ? color : '#ff4757';
    if (flip) { roundRect(x + w - fw, y, fw, h, 6); } else { roundRect(x, y, fw, h, 6); }
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(x + 2, y + 2, w - 4, 5);
  }
  function pip(x, y, label, ready, color, right) {
    ctx.textAlign = right ? 'right' : 'left';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillStyle = ready ? color : '#7a6a9a';
    ctx.fillText((ready ? '● ' : '○ ') + label, x, y);
    ctx.textAlign = 'center';
  }

  function drawPads() {
    if (game.phase !== 'fight') return;
    var labels = [['F PUNCH', 'punch'], ['G KICK', 'kick'], ['H SPECIAL', 'special']];
    var labels2 = [['/ SPECIAL', 'special'], ['. KICK', 'kick'], [', PUNCH', 'punch']];
    ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
    for (var i = 0; i < 3; i++) {
      padBtn(24 + i * 86, 648, labels[i][0]);
      padBtn(W - 24 - (i + 1) * 86 + 8, 648, labels2[i][0]);
    }
    ctx.fillStyle = '#cfc4e8'; ctx.font = '13px sans-serif';
    ctx.fillText('P1: A/D move · W jump · S block · F/G/H attack', 200, 716);
    ctx.fillText('P2: ←/→ move · ↑ jump · ↓ block · , . / attack', W - 200, 716);
  }
  function padBtn(x, y, label) {
    ctx.fillStyle = 'rgba(20,12,40,0.7)';
    roundRect(x, y, 78, 44, 8); ctx.fill();
    ctx.strokeStyle = '#8a76b8'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.fillText(label, x + 39, y + 27);
  }

  function drawTitle() {
    drawBackground();
    ctx.fillStyle = 'rgba(10,6,24,0.55)'; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd166'; ctx.font = 'bold 92px sans-serif';
    ctx.fillText('EMBER CLASH', W / 2, 170);
    ctx.fillStyle = '#ff5e78'; ctx.font = 'bold 30px sans-serif';
    ctx.fillText('— A TWO-PLAYER FIGHTING GAME —', W / 2, 214);
    // fighter cards
    card(300, 270, P1, 'P1');
    card(760, 270, P2, 'P2');
    ctx.fillStyle = '#fff'; ctx.font = 'bold 26px sans-serif';
    ctx.fillText('VS', W / 2, 360);
    // start button
    ctx.fillStyle = '#ff5e78';
    roundRect(370, 560, 540, 70, 12); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 28px sans-serif';
    ctx.fillText('CLICK OR PRESS ENTER TO FIGHT', W / 2, 605);
    ctx.fillStyle = '#cfc4e8'; ctx.font = '17px sans-serif';
    ctx.fillText('P1: A/D move · W jump · S block · F punch · G kick · H special', W / 2, 668);
    ctx.fillText('P2: Arrow keys move/jump/block · , punch · . kick · / special  ·  mouse pads at the bottom work too', W / 2, 692);
  }
  function card(x, y, f, tag) {
    ctx.fillStyle = 'rgba(20,12,40,0.75)';
    roundRect(x, y, 220, 240, 14); ctx.fill();
    ctx.strokeStyle = f.color; ctx.lineWidth = 3; ctx.stroke();
    drawMiniFighter(x + 110, y + 172, f);
    ctx.textAlign = 'center';
    ctx.fillStyle = f.color; ctx.font = 'bold 26px sans-serif';
    ctx.fillText(tag + ' · ' + f.name, x + 110, y + 34);
    ctx.fillStyle = '#cfc4e8'; ctx.font = '16px sans-serif';
    ctx.fillText(f.title, x + 110, y + 58);
    ctx.fillText('Punch 6 · Kick 11 · Special 18', x + 110, y + 222);
  }
  function drawMiniFighter(cx, cy, f) {
    ctx.save(); ctx.translate(cx, cy); ctx.scale(0.68, 0.68);
    var body = f.color, dark = f.dark;
    ctx.fillStyle = dark;
    ctx.fillRect(-16, -34, 12, 34); ctx.fillRect(6, -34, 12, 34);
    ctx.fillStyle = body; roundRect(-30, -96, 60, 68, 22); ctx.fill();
    ctx.fillStyle = f.accent; roundRect(-20, -84, 40, 40, 14); ctx.fill();
    ctx.fillStyle = body; roundRect(16, -80, 30, 16, 8); ctx.fill();
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(6, -118, 30, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = body;
    if (f.ear === 'fox') {
      ctx.beginPath(); ctx.moveTo(-14, -138); ctx.lineTo(-22, -168); ctx.lineTo(2, -146); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(16, -142); ctx.lineTo(30, -166); ctx.lineTo(34, -138); ctx.closePath(); ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(-16, -142, 11, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(26, -140, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, -148, 12, 58);
    }
    ctx.fillStyle = '#1a1025';
    ctx.beginPath(); ctx.arc(16, -122, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawEnd() {
    drawBackground();
    drawFighter(P1); drawFighter(P2);
    drawHUD();
    ctx.fillStyle = 'rgba(10,6,24,0.55)'; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    if (game.winner) {
      ctx.fillStyle = '#ffd166'; ctx.font = 'bold 84px sans-serif';
      ctx.fillText(game.endReason, W / 2, 260);
      ctx.fillStyle = game.winner.color; ctx.font = 'bold 54px sans-serif';
      ctx.fillText(game.winner.name + ' WINS THE ROUND', W / 2, 340);
      ctx.fillStyle = '#fff'; ctx.font = '24px sans-serif';
      ctx.fillText(game.winner.title + ' takes it — ' + P1.wins + ' : ' + P2.wins + ' in rounds', W / 2, 390);
    } else {
      ctx.fillStyle = '#ffd166'; ctx.font = 'bold 72px sans-serif';
      ctx.fillText('DRAW', W / 2, 300);
    }
    ctx.fillStyle = '#ff5e78';
    roundRect(490, 560, 300, 60, 12); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 24px sans-serif';
    ctx.fillText('REMATCH  (R)', W / 2, 598);
    ctx.fillStyle = '#cfc4e8'; ctx.font = '16px sans-serif';
    ctx.fillText('Press R or click the button to fight again', W / 2, 650);
  }

  function drawParticles() {
    for (var i = 0; i < game.particles.length; i++) {
      var p = game.particles[i];
      ctx.globalAlpha = 1 - p.t / p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center'; ctx.font = 'bold 26px sans-serif';
    for (var j = 0; j < game.floaters.length; j++) {
      var fl = game.floaters[j];
      ctx.globalAlpha = 1 - fl.t / fl.life;
      ctx.fillStyle = fl.color;
      ctx.fillText(fl.text, fl.x, fl.y);
    }
    ctx.globalAlpha = 1;
  }

  function draw() {
    ctx.save();
    if (game.shake > 0) {
      ctx.translate((Math.random() - 0.5) * game.shake, (Math.random() - 0.5) * game.shake);
    }
    if (game.phase === 'title') { drawTitle(); }
    else if (game.phase === 'matchEnd' || (game.phase === 'roundEnd' && game.endT > 400)) { drawEnd(); }
    else {
      drawBackground();
      drawFighter(P1); drawFighter(P2);
      drawHUD(); drawPads(); drawParticles();
      if (game.phase === 'paused') {
        ctx.fillStyle = 'rgba(10,6,24,0.6)'; ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#fff'; ctx.font = 'bold 64px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('PAUSED', W / 2, H / 2);
        ctx.font = '20px sans-serif'; ctx.fillText('Press P to resume', W / 2, H / 2 + 50);
      }
    }
    ctx.restore();
  }

  // ---------- deterministic shot staging for screenshots ----------
  function stageShot(shot) {
    var rng = mulberry32(1);
    if (shot === 'start') { game.phase = 'title'; return; }
    if (shot === 'play') {
      game.phase = 'fight'; game.timer = 42;
      P1.x = 520; P2.x = 640; P1.hp = 72; P2.hp = 58;
      P1.state = 'attack'; P1.stateT = 0;
      P1.attack = { name: 'kick', move: MOVES.kick, t: 150 };
      P1.dir = 1; P2.dir = -1; P2.state = 'hit'; P2.stateT = 60; P2.hitFlash = 120;
      game.particles = [];
      for (var i = 0; i < 10; i++) {
        game.particles.push({ x: 660 + rng() * 40, y: 520 + rng() * 40, vx: 0, vy: 0, life: 1000, t: 200, color: '#ff9f43', r: 4 });
      }
      game.floaters = [{ x: 660, y: 470, text: '-11', color: '#ffffff', t: 200, life: 800 }];
      return;
    }
    if (shot === 'end') {
      game.phase = 'matchEnd'; game.timer = 0;
      P1.x = 480; P2.x = 980; P1.hp = 34; P2.hp = 0;
      P2.ko = true; P2.state = 'ko'; P1.wins = 1;
      game.winner = P1; game.endReason = 'K.O.'; game.endT = 3000;
      return;
    }
    game.phase = 'title';
  }

  // ---------- main loop ----------
  var params = new URLSearchParams(window.location.search);
  var shot = params.get('shot');
  var last = performance.now();
  if (shot) {
    stageShot(shot);
    draw();
  } else {
    (function loop(now) {
      var dt = Math.min(50, now - last); last = now;
      update(dt);
      draw();
      requestAnimationFrame(loop);
    })(last);
  }
})();
