const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

let cfg = { projects: [], clientId: '' }, token = '', win;
const store = () => path.join(app.getPath('userData'), 'config.json');
const save = () => fs.writeFileSync(store(), JSON.stringify(cfg, null, 2));

const cleanPrefix = s => s.replace(/[^A-Za-z_-]/g, '').replace(/^-+/, '');

function git(cwd, ...args) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  // Le jeton passe par l'environnement : il n'est jamais écrit dans le dépôt.
  if (token) Object.assign(env, {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64')
  });
  return new Promise((ok, ko) => execFile('git', ['--literal-pathspecs', ...args], { cwd, env, maxBuffer: 2e7 },
    (e, out, err) => e ? ko(new Error((err || out || e.message).trim())) : ok(out)));
}

async function gh(route, body) {
  if (!token) throw new Error('Connecte d’abord ton compte GitHub.');
  const r = await fetch('https://api.github.com' + route, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('GitHub : ' + (data.errors?.[0]?.message || data.message || r.status));
  return data;
}

const post = (url, body) => fetch(url, {
  method: 'POST', body: JSON.stringify(body),
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' }
}).then(r => r.json());

async function connect(value) {
  token = value.trim();
  try { const u = await gh('/user'); cfg.user = { login: u.login, id: u.id }; }
  catch (e) { token = ''; throw e; }
  cfg.secret = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token).toString('base64') : '';
  save();
}

const project = dir => {
  const p = cfg.projects.find(x => x.dir === dir);
  if (!p) throw new Error('Projet inconnu.');
  return p;
};
const has = (dir, f) => fs.existsSync(path.join(dir, f));
function register(dir) {
  if (!cfg.projects.some(p => p.dir === dir)) cfg.projects.push({
    dir, name: path.basename(dir), prefix: 'v', os: ['windows'],
    type: has(dir, 'src-tauri') ? 'tauri' : has(dir, 'package.json') ? 'electron' : 'python'
  });
  save();
  return dir;
}
const choose = async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0];

function workflow({ type, os, prefix }) {
  const version = `\${GITHUB_REF_NAME#${prefix}}`;
  const node = `      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npm install
`;
  const steps = {
    electron: `${node}      - shell: bash
        run: |
          npm version "${version}" --no-git-tag-version --allow-same-version
          npx electron-builder --publish never`,
    tauri: `      - if: runner.os == 'Linux'
        run: sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
${node}      - shell: bash
        run: npx tauri build --config "{\\"version\\":\\"${version}\\"}"`,
    python: `      - uses: actions/setup-python@v7
        with: { python-version: '3.13' }
      - shell: bash
        run: |
          pip install pyinstaller
          if [ -f requirements.txt ]; then pip install -r requirements.txt; fi
          pyinstaller --onefile --windowed --name "app-$RUNNER_OS" main.py`
  };
  const found = {
    electron: 'dist -maxdepth 1 -type f \\( -name "*.exe" -o -name "*.dmg" -o -name "*.AppImage" \\)',
    tauri: 'src-tauri/target/release/bundle -type f \\( -name "*.exe" -o -name "*.msi" -o -name "*.dmg" -o -name "*.deb" -o -name "*.AppImage" \\)',
    python: 'dist -maxdepth 1 -type f'
  };
  return `name: Installateurs
on:
  push:
    tags: ['${prefix}*']
permissions:
  contents: write
jobs:
  build:
    strategy:
      fail-fast: false
      matrix:
        os: [${os.map(o => o + '-latest').join(', ')}]
    runs-on: \${{ matrix.os }}
    steps:
      - uses: actions/checkout@v7
${steps[type]}
      - shell: bash
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          gh release create "$GITHUB_REF_NAME" --verify-tag --generate-notes || true
          find ${found[type]} -exec gh release upload "$GITHUB_REF_NAME" --clobber {} +
`;
}

const actions = {
  init: () => ({ projects: cfg.projects, clientId: cfg.clientId, user: token ? cfg.user : null }),
  token: connect,
  logout: () => { token = ''; cfg.secret = ''; save(); },
  async deviceStart(id) {
    const d = await post('https://github.com/login/device/code', { client_id: id, scope: 'repo workflow' });
    if (!d.device_code) throw new Error(d.error_description || 'Client ID refusé.');
    cfg.clientId = id; save();
    shell.openExternal(d.verification_uri);
    return d;
  },
  async deviceWait(d) {
    let wait = d.interval;
    const end = Date.now() + d.expires_in * 1000;
    while (Date.now() < end) {
      await new Promise(r => setTimeout(r, wait * 1000));
      const t = await post('https://github.com/login/oauth/access_token', {
        client_id: cfg.clientId, device_code: d.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
      });
      if (t.access_token) return connect(t.access_token);
      if (t.error === 'slow_down') wait += 5;
      else if (t.error !== 'authorization_pending') throw new Error(t.error_description || t.error);
    }
    throw new Error('Code expiré, recommence.');
  },
  repos: async () => (await gh('/user/repos?per_page=100&sort=pushed')).map(r => ({ name: r.full_name, url: r.clone_url })),
  async add() {
    const dir = await choose();
    if (!dir) return;
    await git(dir, 'rev-parse', '--git-dir').catch(() => git(dir, 'init', '-b', 'main'));
    return register(dir);
  },
  async clone(url, name) {
    const parent = await choose();
    if (!parent) return;
    const dir = path.join(parent, path.basename(name));
    await git(parent, 'clone', url, dir);
    return register(dir);
  },
  remove: dir => { cfg.projects = cfg.projects.filter(p => p.dir !== dir); save(); },
  async status(dir) {
    const p = project(dir);
    const parts = (await git(dir, 'status', '--porcelain=v1', '-z', '-b', '--untracked-files=all')).split('\0').filter(Boolean);
    const head = parts.shift(), files = [];
    for (let i = 0; i < parts.length; i++) {
      const f = { code: parts[i].slice(0, 2), path: parts[i].slice(3) };
      if (/[RC]/.test(f.code)) f.from = parts[++i];
      files.push(f);
    }
    let ahead = +(head.match(/ahead (\d+)/)?.[1] || 0);
    if (!head.includes('...')) ahead = +(await git(dir, 'rev-list', '--count', 'HEAD').catch(() => 0));
    const behind = +(head.match(/behind (\d+)/)?.[1] || 0);
    const branch = (await git(dir, 'branch', '--show-current')).trim();
    const lastTag = (await git(dir, 'tag', '--list', p.prefix + '*', '--sort=-v:refname')).split('\n')[0];
    const remote = await git(dir, 'remote', 'get-url', 'origin').then(s => s.trim(), () => '');
    const slug = remote.match(/github\.com[:/](.+?\/.+?)(?:\.git)?\/?$/)?.[1];
    const runs = slug && token ? await gh(`/repos/${slug}/actions/runs?per_page=5`).then(d => d.workflow_runs, () => []) : [];
    return { files, ahead, behind, branch, lastTag, remote, slug, runs };
  },
  async commit(dir, files, message, all) {
    project(dir);
    if (!files.length || !message.trim()) throw new Error('Coche au moins un fichier et écris un message.');
    if (cfg.user && !(await git(dir, 'config', 'user.email').catch(() => ''))) {
      await git(dir, 'config', 'user.name', cfg.user.login);
      await git(dir, 'config', 'user.email', `${cfg.user.id}+${cfg.user.login}@users.noreply.github.com`);
    }
    if (all) {
      await git(dir, 'add', '-A');
      return git(dir, 'commit', '-m', message);
    }
    const add = files.filter(f => f.code[1] !== ' ').map(f => f.path);
    if (add.length) await git(dir, 'add', '-A', '--', ...add);
    await git(dir, 'commit', '-m', message, '--', ...files.flatMap(f => f.code[0] === 'R' ? [f.from, f.path] : [f.path]));
  },
  async pull(dir) {
    project(dir);
    const branch = (await git(dir, 'branch', '--show-current')).trim();
    if (!(await git(dir, 'ls-remote', '--heads', 'origin', 'refs/heads/' + branch)))
      throw new Error('Rien à récupérer : cette branche n’est pas encore sur GitHub. Utilise « Commit et push ».');
    await git(dir, 'pull', '--rebase', '--autostash', 'origin', branch);
    await git(dir, 'branch', '--set-upstream-to=origin/' + branch);
  },
  async push(dir) {
    project(dir);
    await git(dir, 'rev-parse', '--verify', 'HEAD').catch(() => { throw new Error('Rien à pousser : fais d’abord un commit.'); });
    await git(dir, 'push', '-u', 'origin', 'HEAD');
  },
  async publish(dir) {
    const r = await gh('/user/repos', { name: project(dir).name.replace(/[^\w.-]+/g, '-'), private: true });
    await git(dir, 'remote', 'add', 'origin', r.clone_url);
  },
  config(dir, c) {
    Object.assign(project(dir), { type: c.type, os: c.os.length ? c.os : ['windows'], prefix: cleanPrefix(c.prefix) });
    save();
  },
  async workflow(dir) {
    const p = project(dir), target = path.join(dir, '.github', 'workflows', 'build.yml');
    if (fs.existsSync(target)) {
      const { response } = await dialog.showMessageBox(win, { message: 'Remplacer le build.yml existant ?', buttons: ['Annuler', 'Remplacer'] });
      if (response !== 1) return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, workflow(p));
  },
  async release(dir, tag) {
    project(dir);
    if (!(await git(dir, 'ls-files', '.github/workflows/build.yml'))) throw new Error('Crée le workflow et commite-le avant de publier.');
    if (await git(dir, 'status', '--porcelain')) throw new Error('Commite tes changements avant de publier.');
    await git(dir, 'push', '-u', 'origin', 'HEAD');
    await git(dir, 'tag', '-a', tag, '-m', tag);
    await git(dir, 'push', 'origin', tag).catch(async e => { await git(dir, 'tag', '-d', tag); throw e; });
  },
  open: url => { if (url.startsWith('https://github.com/')) shell.openExternal(url); }
};

app.whenReady().then(() => {
  try { cfg = JSON.parse(fs.readFileSync(store(), 'utf8')); } catch {}
  try { if (cfg.secret) token = safeStorage.decryptString(Buffer.from(cfg.secret, 'base64')); } catch {}
  cfg.projects.forEach(p => p.prefix = cleanPrefix(p.prefix));
  ipcMain.handle('api', (e, name, ...args) => actions[name](...args));
  win = new BrowserWindow({ width: 1150, height: 760, minWidth: 860, autoHideMenuBar: true, icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.loadFile('index.html');
});
app.on('window-all-closed', () => app.quit());
