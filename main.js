const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, clipboard } = require('electron');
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
  return new Promise((ok, ko) => execFile('git', args, { cwd, env, maxBuffer: 2e7 },
    (e, out, err) => e ? ko(new Error((err || out || e.message).trim())) : ok(out)));
}

async function gh(route, body, method = body ? 'POST' : 'GET') {
  if (!token) throw new Error('Connecte d’abord ton compte GitHub.');
  const r = await fetch('https://api.github.com' + route, {
    method, body: body && JSON.stringify(body),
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
const read = (dir, f) => has(dir, f) ? fs.readFileSync(path.join(dir, f), 'utf8') : '';
const detect = dir => has(dir, 'src-tauri') ? 'tauri'
  : has(dir, 'gradlew') || has(dir, 'android/gradlew') ? 'android'
  : read(dir, 'package.json').includes('"electron"') ? 'electron'
  : has(dir, 'package.json') || has(dir, 'index.html') ? 'web' : 'python';
const workflows = dir => has(dir, '.github/workflows') ? fs.readdirSync(path.join(dir, '.github/workflows')).filter(f => /\.ya?ml$/.test(f)) : [];
const slugOf = async dir => (await git(dir, 'remote', 'get-url', 'origin').catch(() => '')).trim().match(/github\.com[:/](.+?\/.+?)(?:\.git)?\/?$/)?.[1];
const semver = (tag, prefix) => tag.startsWith(prefix) && /^\d+\.\d+(\.\d+)?$/.test(tag.slice(prefix.length)) ? tag.slice(prefix.length).split('.').map(Number) : null;
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] || 0) - (b[2] || 0);
// Fichiers qui portent un numéro de version, y compris dans un monorepo.
const versionFiles = async dir => (await git(dir, 'ls-files')).split('\n')
  .filter(f => /(^|\/)(package\.json|tauri\.conf\.json|Cargo\.toml)$/.test(f) && !f.includes('node_modules/'));
const VERSION = f => f.endsWith('.toml') ? /^(version\s*=\s*")([^"]*)(")/m : /("version"\s*:\s*")([^"]*)(")/;
const versionOf = (dir, f) => read(dir, f).match(VERSION(f))?.[2] || '';
async function appVersion(dir) {
  return (await versionFiles(dir)).filter(f => f === 'package.json' || f.endsWith('tauri.conf.json'))
    .map(f => versionOf(dir, f)).filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => compare(b.split('.').map(Number), a.split('.').map(Number)))[0] || '';
}
async function setVersion(dir, v, previous) {
  const files = await versionFiles(dir);
  let targets = previous ? files.filter(f => versionOf(dir, f) === previous) : files.filter(f => f === 'package.json' && versionOf(dir, f));
  targets = targets.filter(f => versionOf(dir, f) !== v);
  for (const f of targets) fs.writeFileSync(path.join(dir, f), read(dir, f).replace(VERSION(f), (m, a, old, b) => a + v + b));
  if (targets.includes('package.json') && has(dir, 'package-lock.json')) {
    const lock = JSON.parse(read(dir, 'package-lock.json'));
    lock.version = v;
    if (lock.packages?.['']) lock.packages[''].version = v;
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
  }
  return targets.length;
}

function register(dir) {
  if (!cfg.projects.some(p => p.dir === dir)) cfg.projects.push({
    dir, name: path.basename(dir), prefix: 'v', os: ['windows'],
    type: detect(dir)
  });
  save();
  return dir;
}
const choose = async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0];

function workflow({ type, os, prefix }, branch) {
  if (type === 'web') return `name: Site web
on:
  push:
    branches: ['${branch}']
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  site:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: \${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - shell: bash
        run: |
          mkdir "$RUNNER_TEMP/site"
          if [ -f package.json ]; then
            npm install
            npm run build
            for d in dist build out; do
              if [ -d $d ]; then cp -r $d/. "$RUNNER_TEMP/site"; break; fi
            done
          else
            rsync -a --exclude .git --exclude .github ./ "$RUNNER_TEMP/site"
          fi
          test -f "$RUNNER_TEMP/site/index.html"
      - uses: actions/upload-pages-artifact@v5
        with:
          path: \${{ runner.temp }}/site
      - id: deploy
        uses: actions/deploy-pages@v5
`;
  const version = `\${GITHUB_REF_NAME#${prefix}}`;
  const node = `      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npm install
`;
  const steps = {
    android: `      - uses: actions/setup-java@v6
        with: { distribution: temurin, java-version: 21 }
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - shell: bash
        run: |
          TASK=assembleDebug
          if [ -f package.json ]; then
            npm install
            grep -q '"react-native"' package.json && TASK=assembleRelease
          fi
          if ls capacitor.config.* >/dev/null 2>&1; then npx cap sync android; fi
          if [ -d android ]; then cd android; fi
          chmod +x gradlew
          ./gradlew $TASK`,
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
    android: '. -path "*/outputs/apk/*" -name "*.apk"',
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
        os: [${(type === 'android' ? ['ubuntu'] : os).map(o => o + '-latest').join(', ')}]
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
    const remote = await git(dir, 'remote', 'get-url', 'origin').then(s => s.trim(), () => '');
    // Tags locaux et distants ; seuls ceux au format préfixe + X.Y.Z comptent.
    const online = remote ? await git(dir, 'ls-remote', '--tags', '--refs', 'origin').catch(() => '') : '';
    const tags = [...(await git(dir, 'tag')).split(/\r?\n/), ...online.split('\n').map(l => l.split('refs/tags/')[1]?.trim())]
      .filter(t => t && semver(t, p.prefix))
      .sort((a, b) => compare(semver(b, p.prefix), semver(a, p.prefix)));
    const slug = await slugOf(dir);
    const api = slug && token;
    const runs = api ? await gh(`/repos/${slug}/actions/runs?per_page=5`).then(d => d.workflow_runs, () => []) : [];
    const priv = api ? await gh(`/repos/${slug}`).then(d => d.private, () => null) : null;
    return { files, ahead, behind, branch, lastTag: tags[0] || '', remote, slug, runs, priv, pkg: await appVersion(dir), workflows: workflows(dir),
      history: (await git(dir, 'log', '-15', '--date=short', '--pretty=format:%ad  %h  %s%d').catch(() => '')).split('\n').filter(Boolean),
      branches: (await git(dir, 'branch', '--format=%(refname:short)')).split('\n').filter(Boolean) };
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
    if (add.length) await git(dir, '--literal-pathspecs', 'add', '-A', '--', ...add);
    await git(dir, '--literal-pathspecs', 'commit', '-m', message, '--', ...files.flatMap(f => f.code[0] === 'R' ? [f.from, f.path] : [f.path]));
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
  async publish(dir, priv) {
    const r = await gh('/user/repos', { name: project(dir).name.replace(/[^\w.-]+/g, '-'), private: priv });
    await git(dir, 'remote', 'add', 'origin', r.clone_url);
  },
  visibility: (slug, priv) => gh('/repos/' + slug, { private: priv }, 'PATCH'),
  config(dir, c) {
    Object.assign(project(dir), { type: c.type, os: c.os.length ? c.os : ['windows'], prefix: cleanPrefix(c.prefix) });
    save();
  },
  async workflow(dir) {
    const p = project(dir), name = p.type === 'web' ? 'site.yml' : 'build.yml';
    const existing = workflows(dir);
    if (existing.length) {
      const { response } = await dialog.showMessageBox(win, {
        message: `Ce projet a déjà : ${existing.join(', ')}`,
        detail: `S’il construit déjà tes versions, garde-le. Continuer écrit ${name} (et le remplace s’il existe).`,
        buttons: ['Annuler', 'Écrire ' + name]
      });
      if (response !== 1) return;
    }
    const branch = (await git(dir, 'branch', '--show-current')).trim() || 'main';
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github', 'workflows', name), workflow(p, branch));
    const slug = await slugOf(dir);
    if (p.type === 'web' && slug) await gh(`/repos/${slug}/pages`, { build_type: 'workflow' }).catch(() => {});
  },
  async release(dir, tag, previous) {
    const p = project(dir);
    if (!(await git(dir, 'ls-files', '.github/workflows'))) throw new Error('Crée le workflow et commite-le avant de publier.');
    const dirty = await git(dir, 'status', '--porcelain');
    if (dirty) throw new Error('Commite ces fichiers avant de publier :\n' + dirty.split('\n').slice(0, 8).join('\n'));
    const v = tag.slice(p.prefix.length);
    if (await setVersion(dir, v, previous.slice(p.prefix.length))) await git(dir, 'commit', '-am', 'Version ' + v);
    await git(dir, 'push', '-u', 'origin', 'HEAD');
    await git(dir, 'tag', '-a', tag, '-m', tag);
    await git(dir, 'push', 'origin', tag).catch(async e => { await git(dir, 'tag', '-d', tag); throw e; });
  },
  async diff(dir, file, untracked) {
    project(dir);
    const text = untracked ? read(dir, file) : await git(dir, '--literal-pathspecs', 'diff', 'HEAD', '--', file);
    return text.includes('\0') ? 'Fichier binaire.' : text.slice(0, 40000);
  },
  switchBranch: (dir, name, create) => git(project(dir).dir, 'switch', ...(create ? ['-c'] : []), name),
  folder: dir => shell.openPath(project(dir).dir),
  copy: text => clipboard.writeText(text),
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
