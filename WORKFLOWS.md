# HWS Studio — du fichier à la publication

La référence est l’espace de construction de Horizons, **pas la facturation**. L’inspection dans l’onglet fourni a confirmé l’explorateur, les créations/imports, le contexte fichier du chat, les lots de changements, l’historique et le téléchargement. L’aperçu Hostinger était protégé par le navigateur ; son pipeline interne n’a pas été observé. Aucune modification n’a été faite dans le projet Hostinger.

| Interaction | Comportement HWS vérifié localement |
|---|---|
| Code → Fichiers | Arborescence, recherche, éditeur texte, import, création par chemin et suppression auxiliaire. Les dossiers sont matérialisés par les chemins de fichiers. `site.json` et les fichiers de page alimentent le moteur de rendu ; les fichiers auxiliaires sont stockés et exportés comme texte. |
| Sélection et contexte | Depuis Code ou l’inspecteur d’une page, cibler le fichier dans **Agent fichiers**. Les chemins explicites définissent le périmètre ; l’option « Créer uniquement » refuse tout remplacement. Avec les modèles inactifs, on peut composer le contexte, mais pas envoyer de demande. |
| Revue et aperçu | Une proposition manuelle ou IA est stockée séparément. Comparaison avant/après et, pour un fichier de rendu, aperçu du document candidat sans changer le brouillon. JSON invalide, chemins non autorisés et révisions obsolètes sont refusés côté serveur. |
| Appliquer et restaurer | Application comme nouvelle révision en une transaction. Historique commun au contenu et aux fichiers ; la restauration crée un nouveau brouillon. L’aperçu privé externe lit la révision enregistrée via la session du Studio. La version publique ne change qu’après publication explicite. |
| Télécharger | ZIP de la révision enregistrée : `sources/` et `site/`, avec HTML FR/EN, médias utilisés, styles, fontes et consentement. Servir `site/` à la racine d’un serveur statique ; il ne s’agit pas d’un projet React généré par Horizons. |

Sur ordinateur : arborescence à gauche, éditeur au centre, historique et export près du titre. Le chat affiche le périmètre avant la consigne. Sur téléphone : arborescence puis éditeur, revue empilée et clavier natif. Les deux thèmes du Studio sont conservés.

**Limites** : les fichiers JSX/JS/CSS auxiliaires ne sont pas exécutés par le Studio. Aucun build npm, serveur arbitraire, base de données d’application ou génération applicative complète n’est simulé. L’agent réel utilisera Cloudflare AI Gateway après activation ; les tests utilisent un fournisseur de recette distinct. Le ZIP est limité à 24 Mo de médias et vise un hébergement statique ; il est livré non indexable tant que le domaine final n’est pas configuré. Cette version a été vérifiée localement, non déployée sur le compte Cloudflare HWS.
