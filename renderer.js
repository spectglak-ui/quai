const $ = id => document.getElementById(id);
const el = (tag, text, props) => Object.assign(document.createElement(tag), { textContent: text }, props);
const off = new Set();
let S, dir, st, watch = 0;
const hints = [
  [/rejected|non-fast-forward|fetch first/, 'GitHub a des changements que tu n’as pas : clique sur « Pull », puis recommence.'],
  [/Authentication failed|Bad credentials/, 'Connexion refusée : déconnecte-toi puis reconnecte-toi.'],
  [/already exists/, 'Ce nom existe déjà (tag ou branche).'],
  [/conflict/i, 'Conflit : corrige les fichiers signalés, puis commit.'],
  [/would be overwritten/, 'Commite tes changements avant de continuer.']
];
const current = () => S.projects.find(p => p.dir === dir);

function log(text, error) { $('log').textContent = text; $('log').className = error ? 'err' : ''; }
async function run(label, fn) {
  document.body.classList.add('busy');
  log(label + '…');
  try { await fn(); log(label + ' : terminé.'); }
  catch (e) {
    const raw = e.message.replace(/^Error invoking.*?Error: /, ''), hint = hints.find(h => h[0].test(raw));
    log((hint ? hint[1] + '\n\n' : '') + raw, true);
  }
  finally { document.body.classList.remove('busy'); await load().catch(e => log(e.message, true)); }
}

async function load() {
  S = await api('init');
  $('account').textContent = S.user ? `${S.user.login} (se déconnecter)` : 'Se connecter à GitHub';
  $('clientId').value ||= S.clientId || '';
  if (!current()) dir = S.projects[0]?.dir;
  $('projects').replaceChildren(...S.projects.map(p => el('button', p.name, {
    className: p.dir === dir ? 'active' : '', title: p.dir,
    onclick: () => { dir = p.dir; st = null; off.clear(); $('message').value = ''; load().catch(e => log(e.message, true)); }
  })));
  $('work').hidden = !dir;
  $('empty').hidden = !!dir;
  if (!dir) return;
  const p = current();
  st = await api('status', dir);
  $('path').textContent = dir;
  $('branches').replaceChildren(...st.branches.map(b => el('option', b, { selected: b === st.branch })));
  $('history').replaceChildren(...st.history.map(l => el('li', l)));
  $('title').textContent = p.name;
  $('branch').textContent = 'Branche' + (st.behind ? `, ${st.behind} commit(s) à récupérer` : '');
  $('slug').textContent = st.slug || '';
  $('slug').hidden = !st.slug;
  $('publish').hidden = $('vis').hidden = !!st.remote;
  $('visibility').hidden = st.priv == null;
  $('visibility').textContent = st.priv ? 'Dépôt privé' : 'Dépôt public';
  $('release').hidden = $('bump').hidden = p.type === 'web';
  $('osRow').hidden = p.type === 'web' || p.type === 'android';
  $('rFiles').textContent = st.files.length;
  $('rAhead').textContent = st.ahead;
  $('rTag').textContent = st.lastTag || 'aucun';
  $('prefix').value = p.prefix;
  $('type').value = p.type;
  document.querySelectorAll('[name=os]').forEach(c => c.checked = p.os.includes(c.value));
  const names = { '?': 'Nouveau', M: 'Modifié', D: 'Supprimé', R: 'Renommé', A: 'Ajouté', U: 'Conflit' };
  $('files').replaceChildren(...st.files.map(f => {
    const label = el('label', '');
    const box = el('input', '', { type: 'checkbox', checked: !off.has(f.path), onchange: () => box.checked ? off.delete(f.path) : off.add(f.path) });
    label.append(box, el('small', names[f.code.trim()[0]] || f.code), el('span', f.path, { title: 'Voir les changements', onclick: e => { e.preventDefault(); showDiff(f); } }));
    return label;
  }));
  if (!st.files.length) $('files').textContent = 'Rien à commiter.';
  showRuns();
  showTag();
}

const state = r => r.status !== 'completed' ? 'En cours' : r.conclusion === 'success' ? 'Réussi' : 'Échec';
function showRuns() {
  $('rBuild').textContent = st.runs[0] ? state(st.runs[0]) : 'aucun';
  $('runs').replaceChildren(...st.runs.map(r => el('button', `${state(r)} : ${r.head_branch}`, { type: 'button', onclick: () => api('open', r.html_url) })));
}
function nextTag() {
  const p = current();
  const num = v => v.split('.').map(Number);
  const last = st.lastTag ? num(st.lastTag.slice(p.prefix.length)) : null;
  const pkg = /^\d+\.\d+\.\d+$/.test(st.pkg) ? num(st.pkg) : null;
  // Une version de package.json plus récente que le dernier tag n'est pas encore publiée.
  const fresh = pkg && (!last || (pkg[0] - last[0] || pkg[1] - last[1] || pkg[2] - (last[2] || 0)) > 0);
  const i = ['major', 'minor', 'patch'].indexOf($('bump').value);
  if (fresh && i === 2) return p.prefix + st.pkg;
  const base = fresh ? pkg : last || [0, 0, 0];
  const v = [base[0], base[1], base[2] || 0];
  v[i]++;
  v.fill(0, i + 1);
  return p.prefix + v.join('.');
}
function nextSteps() {
  const s = [], web = current().type === 'web';
  if (!st.remote) s.push('Choisis Privé ou Public, puis « Créer le dépôt GitHub ».');
  if (st.files.length) s.push('Décris tes changements, puis « Commit et push ».');
  else if (st.ahead) s.push('Clique sur « Push ».');
  if (web ? !st.workflows.includes('site.yml') : !st.workflows.length) s.push('« Créer le workflow », puis « Commit et push ».');
  if (web) s.push('Ensuite, chaque push met le site à jour.');
  else s.push(`Pour sortir une version : « Publier ${nextTag()} ».`);
  return s;
}
function showTag() { if (st) $('release').textContent = 'Publier ' + nextTag(); }

async function showDiff(f) {
  const text = await api('diff', dir, f.path, f.code === '??').catch(e => e.message);
  $('diffTitle').textContent = f.path;
  $('diffText').replaceChildren(...text.split('\n').map(l => el('div', l || ' ', { className: l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : '' })));
  $('diff').showModal();
}
async function commit() {
  const files = st.files.filter(f => !off.has(f.path));
  await api('commit', dir, files, $('message').value, files.length === st.files.length);
  $('message').value = '';
}
$('refresh').onclick = () => run('Statut', async () => {});
$('pull').onclick = () => run('Pull', () => api('pull', dir));
$('commit').onclick = () => run('Commit', commit);
$('push').onclick = () => run('Push', () => api('push', dir));
$('both').onclick = () => run('Commit et push', async () => { if (st.files.length) await commit(); await api('push', dir); });
$('folder').onclick = () => api('folder', dir);
$('branches').onchange = () => run('Changement de branche', () => api('switchBranch', dir, $('branches').value));
$('newBranch').onclick = () => run('Nouvelle branche', async () => {
  const name = $('branchName').value.trim();
  if (!name) throw new Error('Écris le nom de la branche.');
  await api('switchBranch', dir, name, true);
  $('branchName').value = '';
});
$('log').onclick = () => log('');
// Actualise au retour sur la fenêtre, sauf pendant une action.
window.onfocus = () => {
  if (!document.body.classList.contains('busy') && !document.querySelector('dialog[open]')) load().catch(e => log(e.message, true));
};
$('publish').onclick = () => run('Création du dépôt', () => api('publish', dir, $('vis').value === 'private'));
$('visibility').onclick = () => {
  const priv = !st.priv;
  const text = priv ? 'Passer le dépôt en privé ?' : 'Rendre le dépôt public ? Tout le code et l’historique seront visibles par tous : vérifie qu’il ne contient ni mot de passe ni clé.';
  if (confirm(text)) run('Visibilité', () => api('visibility', st.slug, priv));
};
$('helpBtn').onclick = () => {
  const list = st ? nextSteps() : ['Ajoute un dossier ou clone un dépôt.'];
  $('next').replaceChildren(...list.map(t => el('li', t)));
  $('help').showModal();
};
$('add').onclick = () => run('Ajout', async () => { dir = await api('add') || dir; });
$('remove').onclick = () => run('Retrait', () => api('remove', dir));
$('slug').onclick = () => api('open', 'https://github.com/' + st.slug);
$('bump').onchange = showTag;
const saveConfig = () => run('Configuration', () => api('config', dir, {
  prefix: $('prefix').value, type: $('type').value,
  os: [...document.querySelectorAll('[name=os]:checked')].map(c => c.value)
}));
document.querySelectorAll('#prefix,#type,[name=os]').forEach(c => c.onchange = saveConfig);
$('wf').onclick = () => run('Workflow (pense à le commiter)', () => api('workflow', dir));
$('release').onclick = () => {
  const tag = nextTag();
  if (confirm(`Publier ${tag} ? La version de package.json sera mise à jour si besoin, puis GitHub lancera le build.`)) run('Publication ' + tag, async () => { await api('release', dir, tag, st.lastTag); watch = Date.now() + 180000; });
};

$('account').onclick = () => S.user ? run('Déconnexion', () => api('logout')) : $('login').showModal();
$('device').onclick = () => run('Connexion', async () => {
  const d = await api('deviceStart', $('clientId').value.trim());
  $('code').textContent = d.user_code;
  await api('deviceWait', d);
  $('code').textContent = '';
  $('login').close();
});
$('tokenOk').onclick = () => run('Connexion', async () => {
  await api('token', $('token').value);
  $('token').value = '';
  $('login').close();
});

$('cloneBtn').onclick = () => run('Liste des dépôts', async () => {
  const repos = await api('repos');
  const draw = () => $('repos').replaceChildren(...repos
    .filter(r => r.name.toLowerCase().includes($('filter').value.toLowerCase()))
    .map(r => el('button', r.name, { type: 'button', onclick: () => {
      $('clone').close();
      run('Clonage', async () => { dir = await api('clone', r.url, r.name.split('/')[1]) || dir; });
    } })));
  $('filter').oninput = draw;
  draw();
  $('clone').showModal();
});

// Suit les builds en cours sans toucher au message ni aux cases cochées.
setInterval(async () => {
  if (st && (Date.now() < watch || st.runs.some(r => r.status !== 'completed'))) {
    const id = dir, fresh = await api('status', id).catch(() => null);
    if (fresh && id === dir) { st.runs = fresh.runs; showRuns(); }
  }
}, 20000);
load().catch(e => log(e.message, true));
