// A wizard over plain sections. Which steps someone gets depends on their computer and VPN, so Back, Next and the
// count come from that. Each step is also an address, and the last one is remembered for after a restart.
const sections = [...document.querySelectorAll('main section')];
const byId = id => sections.find(section => section.id === id);
const start = byId('start');
const help = byId('help');
const onDevice = document.documentElement.classList.contains('device');
// (not by the layout: Safari may run this before the styles are in)
const shown = element => !element.closest('[hidden], ' + (onDevice ? '.on-computer' : '.on-device'));

// Storage can be blocked. The choices then last until the page closes.
const kept = new Map();
const store = {
  get(key) {
    try { return localStorage.getItem('vera.setup.' + key) ?? undefined; } catch { return kept.get(key); }
  },
  set(key, value) {
    kept.set(key, value);
    try { localStorage.setItem('vera.setup.' + key, value); } catch { document.getElementById('unsaved').hidden = false; }
  },
  clear() {
    for (const key of ['step', 'computer', 'vpn']) {
      kept.delete(key);
      try { localStorage.removeItem('vera.setup.' + key); } catch { /* Nothing was saved. */ }
    }
  }
};

const agent = navigator.userAgent;
const thisComputer = onDevice ? undefined : /Windows/.test(agent) ? 'windows' : /Macintosh/.test(agent) ? 'mac' : undefined;

function pathTo(current) {
  // (Linux, or a phone where nobody said: neither computer's own steps)
  const chosen = [store.get('computer') ?? thisComputer, store.get('vpn') ?? 'wireguard'];
  // On the device itself, the computer's steps were done elsewhere.
  const both = !onDevice || current.dataset.part === 'computer';
  return sections.filter(({id, dataset: {part, only}}) =>
    part && (both || part === 'device') && (!onDevice || id !== 'handoff') && (!only || chosen.includes(only)));
}

function label(section, path) {
  const part = path.filter(step => step.dataset.part === section.dataset.part);
  const place = part.indexOf(section) + 1;
  let line = section.querySelector('.step');
  if (!line) {
    line = document.createElement('p');
    line.className = 'step';
    line.id = section.id + '-label';
    section.prepend(line);
    // Focus lands on the heading, so a screen reader also needs the step and which device it's for.
    section.querySelector('h1').setAttribute('aria-describedby', line.id);
  }
  const computer = section.dataset.part === 'computer';
  const where = document.createElement('span');
  where.innerHTML = `<svg aria-hidden="true"><use href="#i-${computer ? 'computer' : 'device'}"/></svg>`;
  where.append(computer ? 'On your computer' : 'On your ' + device);
  line.replaceChildren(`Step ${place} of ${part.length} `, where);
  line.style.setProperty('--progress', 100 * place / part.length + '%');
}

const device = !onDevice ? 'iPhone or iPad' : /iPhone|iPod/.test(agent) ? 'iPhone' : 'iPad';
for (const name of document.querySelectorAll('.it')) name.textContent = device;

function show() {
  let asked = byId(location.hash.slice(1));
  // Whoever holds the device already doesn't need the code that leads to it.
  if (onDevice && asked?.id === 'handoff') asked = byId('trust');
  const current = asked ?? start;
  const {part, only} = current.dataset;
  if (only) store.set(part === 'computer' ? 'computer' : 'vpn', only);
  for (const section of sections) section.hidden = section !== current;

  const saved = byId(store.get('step'));
  if (part) {
    store.set('step', current.id);
    const path = pathTo(current);
    const at = path.indexOf(current);
    label(current, path);
    const back = current.querySelector('nav a:not(.action)');
    back.hash = path[at - 1]?.id ?? 'start';
    const next = current.querySelector('nav .action');
    // (the VPN step's own links each make a choice, so those stay as written)
    if (next && !next.dataset.vpn && path[at + 1]) next.hash = path[at + 1].id;
  }
  // Opening the plain address again, as after a restart, offers to go on. Going Back to the start doesn't.
  const returning = !asked && Boolean(saved);
  document.getElementById('welcome-back').hidden = !returning;
  document.getElementById('begin').hidden = returning;
  if (returning) {
    const resume = document.getElementById('resume');
    resume.hash = saved.id;
    resume.textContent = 'Continue: ' + saved.querySelector('h1').textContent;
  }
  document.getElementById('help-back').hash = saved?.id ?? 'start';

  // SideStore's buttons aren't there on a computer. The way on is the only one then.
  if (![...current.querySelectorAll('.big')].some(shown)) current.classList.add('did');
  for (const details of current.querySelectorAll('details')) details.open = false;
  const title = [...current.querySelectorAll('h1')].find(shown);
  document.title = title.textContent + ' · Vera setup';
  title.tabIndex = -1;
  title.focus({preventScroll: true});
  window.scrollTo(0, 0);
}

// Safari says its own version, which is iOS's. (iOS 26 still calls itself 18 elsewhere.)
const version = onDevice && Math.max(...[/Version\/(\d+)/, /OS (\d+)_/].map(found => Number(agent.match(found)?.[1] ?? 0)));
if (version && version < 18) {
  document.getElementById('has').textContent = version;
  document.getElementById('too-old').hidden = false;
}

document.getElementById('other-computer').hidden = Boolean(thisComputer);
// On a computer we know, its own button stands out and comes first.
const starts = [...document.querySelectorAll('[data-computer]')];
if (thisComputer) {
  for (const link of starts) if (link.dataset.computer !== thisComputer) {
    link.classList.remove('action');
    link.textContent = thisComputer === 'windows' ? 'I’m using a Mac' : 'I’m using Windows';
    link.parentElement.append(link);
  }
  starts.find(link => link.dataset.computer === thisComputer).textContent = 'Start';
}

const send = document.getElementById('send');
if (navigator.share) {
  send.hidden = false;
  send.addEventListener('click', () => {
    navigator.share({title: 'Set up Vera', url: new URL(location.pathname, location.href).href})
      .catch(error => { if (error.name !== 'AbortError') send.hidden = true; });
  });
}

document.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  if (link.classList.contains('start-over')) store.clear();
  if (link.dataset.vpn) store.set('vpn', link.dataset.vpn);
  // Once the step's own button is used, the way on stands out.
  if (link.classList.contains('big')) link.closest('section').classList.add('did');
  // A link can point at the step that is already open.
  if (link.getAttribute('href').startsWith('#') && link.hash === location.hash) {
    event.preventDefault();
    show();
  }
});
window.addEventListener('hashchange', show);
window.addEventListener('pageshow', event => { if (event.persisted) show(); });
show();
