const WIKI = [
  ['Démarrer', [['git clone <url>', 'Copier un dépôt sur ton PC'], ['git init', 'Transformer un dossier en dépôt'], ['git remote -v', 'Voir à quel dépôt GitHub le dossier est relié']]],
  ['Au quotidien', [['git status', 'Voir les fichiers modifiés'], ['git add .', 'Préparer tous les changements'], ['git commit -m "message"', 'Enregistrer une étape'], ['git push', 'Envoyer sur GitHub'], ['git pull --rebase', 'Récupérer les changements de GitHub'], ['git diff', 'Voir les lignes modifiées'], ['git log --oneline -10', 'Voir les 10 derniers commits']]],
  ['Branches', [['git switch -c essai', 'Créer une branche et y aller'], ['git switch main', 'Revenir sur main'], ['git merge essai', 'Fusionner « essai » dans la branche actuelle'], ['git branch -d essai', 'Supprimer une branche déjà fusionnée']]],
  ['Annuler et réparer', [['git restore <fichier>', 'Annuler les changements non commités (définitif)'], ['git restore --staged <fichier>', 'Retirer un fichier de la préparation'], ['git commit --amend -m "message"', 'Corriger le dernier message (avant push)'], ['git reset --soft HEAD~1', 'Défaire le dernier commit en gardant les fichiers (avant push)'], ['git revert <hash>', 'Annuler un commit déjà envoyé'], ['git stash', 'Mettre les changements de côté'], ['git stash pop', 'Les récupérer'], ['git rm -r --cached node_modules', 'Ne plus suivre un dossier sans le supprimer du PC']]],
  ['Versions et tags', [['git tag -a v1.0.0 -m "v1.0.0"', 'Créer un tag'], ['git push origin v1.0.0', 'Envoyer le tag (lance le build)'], ['git tag -d v1.0.0', 'Supprimer un tag sur ton PC'], ['git push origin --delete v1.0.0', 'Supprimer un tag sur GitHub']]],
  ['GitHub CLI (gh, à installer)', [['gh auth login', 'Se connecter'], ['gh run watch', 'Suivre un build'], ['gh release list', 'Voir les versions publiées']]]
];

function drawWiki() {
  const q = $('search').value.toLowerCase();
  $('cmds').replaceChildren(...WIKI.flatMap(([category, list]) => {
    const found = list.filter(c => `${category} ${c.join(' ')}`.toLowerCase().includes(q));
    return found.length ? [el('h3', category), ...found.map(([command, text]) => {
      const row = el('div', '', { className: 'cmd' });
      row.append(el('code', command), el('span', text), el('button', 'Copier', { type: 'button', onclick: e => { api('copy', command); e.target.textContent = 'Copié'; } }));
      return row;
    })] : [];
  }));
}
$('search').oninput = drawWiki;
$('wikiBtn').onclick = () => { drawWiki(); $('wiki').showModal(); };
