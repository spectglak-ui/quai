# Quai

<img width="1024" height="1024" alt="icon" src="https://github.com/user-attachments/assets/0c639713-b1a4-452c-b1bf-07803d338b97" />

## Lancer
Il faut Git et Node.js 24.

    npm install
    npm start

Construire l'installateur sur ta machine : `npm run dist`.

## Connexion GitHub (au choix)
1. **Code à usage unique** : GitHub > Settings > Developer settings > OAuth Apps > New OAuth App.
   URL d'accueil et de retour : n'importe quelle adresse (ex. http://localhost).
   Coche **Enable Device Flow**, puis copie le Client ID dans Quai.
2. **Jeton** : Developer settings > Personal access tokens (classic), droits `repo` et `workflow`.

## Publier une version
1. Choisis le type de projet et les systèmes, puis « Créer le workflow ».
2. « Commit et push ».
3. « Publier vX.Y.Z » : GitHub construit les fichiers et les ajoute à la page Releases.

## Ce que le projet doit contenir
- Electron : `electron` et `electron-builder` dans package.json.
- Tauri : `@tauri-apps/cli` dans package.json et le dossier `src-tauri`.
- Python : un fichier `main.py` (et `requirements.txt`). On obtient un exécutable, pas un assistant d'installation.

Les installateurs ne sont pas signés : Windows et macOS afficheront un avertissement.
