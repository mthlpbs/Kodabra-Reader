import { h, icon, toast } from './util.js';

// Count focused reading time across documents in this tab. A running rest
// uses wall time so the reader can look away or leave the screen.
let active = false;
let enabled = false;
let interval = 20 * 60;
let duration = 20;
let breathing = false;
let remaining = interval;
let timer;
let lastTick;
let panel;
let updateCountdown;

function dismiss(seconds = interval) {
  panel?.remove();
  panel = null;
  updateCountdown = null;
  remaining = seconds;
  lastTick = performance.now();
}

function action(label, run, primary = false) {
  return h('button', { type: 'button', class: primary ? 'btn primary' : 'btn ghost', onclick: run }, label);
}

function offerBreak() {
  if (!active || !enabled || panel) return;
  const title = h('strong', { role: 'status' }, 'Time to rest your eyes');
  const hint = h('p', {}, 'Look at something about 20 feet (6 m) away for ' + duration + ' seconds.');
  const clock = h('span', { class: 'rest-clock', role: 'timer' });
  const emblem = h('span', { class: 'rest-icon', html: icon('eye'), 'aria-hidden': 'true' });
  const controls = h('div', { class: 'rest-actions' },
    action('Start break', () => start(false), true),
    action('In 5 min', () => dismiss(300)),
    action('Skip', () => dismiss()));
  if (breathing) controls.append(action('Breathe · 5 min', () => start(true)));
  panel = h('section', { class: 'reading-rest', 'aria-label': 'Reading break' },
    h('div', { class: 'rest-message' }, emblem, h('div', {}, title, hint), clock), controls);
  document.body.append(panel);

  function start(guided) {
    const seconds = guided ? 300 : duration;
    const deadline = Date.now() + seconds * 1000;
    panel.classList.toggle('guided', guided);
    title.textContent = guided ? 'Breathe in gently' : 'Look into the distance';
    hint.textContent = guided
      ? 'Relax your shoulders. Follow a comfortable pace and stop if you feel uncomfortable.'
      : 'Rest your gaze about 20 feet (6 m) away. Blink naturally.';
    controls.replaceChildren(action('End break', () => dismiss()));
    controls.firstChild.focus({ preventScroll: true });
    updateCountdown = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (!left) {
        dismiss();
        toast('Break complete');
        return;
      }
      clock.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
      if (guided) {
        const phase = (seconds - left) % 10 < 5 ? 'Breathe in gently' : 'Breathe out gently';
        if (title.textContent !== phase) title.textContent = phase;
      }
    };
    updateCountdown();
  }
}

function tick() {
  const now = performance.now();
  const elapsed = (now - lastTick) / 1000;
  lastTick = now;
  if (updateCountdown) return updateCountdown();
  if (panel || document.hidden || !document.hasFocus() || elapsed > 5) return;
  if (document.querySelector('.modal-bg, #reader-settings, dialog[open]')) return;
  remaining -= elapsed;
  if (remaining <= 0) offerBreak();
}

export function configureBreaks(settings) {
  const minutes = Number(settings.breakMinutes);
  const seconds = Number(settings.restSeconds);
  const nextInterval = ([10, 15, 20, 30].includes(minutes) ? minutes : 20) * 60;
  const nextDuration = [20, 30, 60].includes(seconds) ? seconds : 20;
  const nextEnabled = settings.readingBreaks === true;
  const nextBreathing = settings.breathingGuide === true;
  if (enabled === nextEnabled && breathing === nextBreathing &&
      interval === nextInterval && duration === nextDuration) return;
  interval = nextInterval;
  duration = nextDuration;
  enabled = nextEnabled;
  breathing = nextBreathing;
  dismiss();
  setReadingActive(active);
}

export function setReadingActive(value) {
  active = value;
  clearInterval(timer);
  if (panel) dismiss();
  lastTick = performance.now();
  if (active && enabled) timer = setInterval(tick, 1000);
}

export function readingBreakItems() {
  if (!active || !enabled || panel) return [];
  return [{ icon: 'eye', label: 'Take a reading break', run: offerBreak }];
}
