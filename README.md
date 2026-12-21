# HWS Studio — Website Builder

Plateforme de gestion de sites avec AI Builder multi-modèles. Le Studio assure la navigation, le suivi, les autorisations et la diffusion. Le service d’agents choisit ses outils et écrit les projets ; aucun gabarit, framework ou document de rendu HWS n’est imposé. Le produit n’embarque ni Hostinger ni OpenCode.

## Démarrage local — Node 24, Docker et Cloudflare AI Gateway

```bash
npm ci
npx playwright install chromium webkit
npm run sandbox:prepare
npm run check:builder
npm run dev:trial
```

Ouvrir `http://127.0.0.1:8790`. Les appels IA nécessitent une configuration serveur ; voir [AUTOMATION.md](AUTOMATION.md). Le test du catalogue ne lance pas d’inférence. L’AI Builder ne plafonne pas les appels et ne débite pas de crédits HWS. Les dépenses dépendent du compte API : configurer une limite ferme chez le fournisseur si nécessaire. L’essai reste privé ; le moteur Docker local n’est pas exposé sur Internet. Ne jamais envoyer `.dev.vars`, les bases SQLite ou les liens d’aperçu au dépôt.

## Cloudflare

Lire [CLOUDFLARE.md](CLOUDFLARE.md) pour le déploiement par Workers Builds, les services nécessaires et les contrôles de production. `wrangler.jsonc` est destiné à l’émulation, **pas au déploiement**. Les services HWS et la zone de diffusion doivent être provisionnés séparément.

## Compatibilité historique et recette (pas le parcours de création actuel)

```bash
npm ci
npm run dev
```

Ouvrir <http://127.0.0.1:8787/> avec Node 22+ (vérifié avec Node 24). Environnement **local uniquement**, sans accès ni coût Cloudflare par défaut. Le tableau de bord démarre vide. Chaque profil navigateur dispose de son espace avec jusqu’à 24 projets (archives incluses) ; les données d’émulation restent dans `.wrangler/`. Deux onglets du même projet partagent le brouillon ; les projets ont des brouillons, conversations, médias et publications distincts. Ne pas exposer le serveur de développement sur le réseau.

1. Créer un site vierge ou partir d’une structure **Vitrine** ou **Portfolio**, sans médias imposés. Le tableau permet de retrouver, trier, archiver et restaurer ses projets ; archiver ne met pas un site publié hors ligne.
2. Dans le projet, configurer les pages et leurs adresses FR/EN, les styles, les sections et les boutons. Importer ou réutiliser une image depuis la médiathèque du projet. Le navigateur convertit les imports éditoriaux en WebP et prépare les variantes adaptées à la largeur d’origine.
3. Ouvrir **Assistant IA**. Créer, renommer, reprendre ou supprimer une conversation ; préparer une demande et choisir une cible. Pour quelques mots, surligner le passage dans le champ puis cliquer sur **Réécrire le passage sélectionné**. **Les modèles sont inactifs par défaut.** Le brouillon de demande reste dans ce navigateur, sans envoi. Après activation, on pourra changer de modèle dans la conversation, comparer avant/après et appliquer explicitement la proposition au texte ciblé.
4. Cliquer sur **Enregistrer**, puis **Publier le site** et confirmer. La tâche tourne en arrière-plan et peut reprendre son affichage après un rechargement. Si elle échoue, l’ancienne version reste visible. On peut ensuite mettre le site hors ligne ou republier à la même adresse. Le lien local ouvre le dernier instantané publié, séparé du brouillon ; il n’est pas une URL publique Internet.

Dans l’atelier, ouvrir **Structure** pour les pages et sections ; **Sélectionner et modifier** commande l’inspecteur. **Code** présente l’arborescence, le HTML enregistré de la page et le JSON du brouillon. **Historique** restaure une révision sans modifier le site public. Le terminal **Chat** concerne par défaut tout le projet ; la caméra permet de joindre une zone de toute la page, en-tête et pied de page inclus. Sur téléphone, utiliser les boutons Chat / Structure / Aperçu / Édition. Voir [le stockage du projet](ARCHITECTURE.md#où-sont-stockés-les-sites-et-les-conversations-).

**Apparence du Studio**, dans l’en-tête : Clair, Sombre ou Système. Le choix est conservé dans le navigateur, sans changer la palette des sites clients. **Options du projet** regroupe Styles, Historique, Aide et la mise hors ligne lorsqu’un site est publié.

**Créer un site** demande un modèle IA actif et le prompt complet, sans gabarit. Le Studio suit le build et rend les pages FR/EN seulement après validation. **Sélectionner et modifier** ouvre l’inspecteur visuel ; **Capturer une zone pour l’IA** joint une capture à une proposition ciblée. Voir [GENERATION.md](GENERATION.md). Dans l’atelier, `Ctrl/⌘ + K` donne accès aux pages et actions. **Publier** vérifie la révision et ses médias avant confirmation.

Le parcours inspiré de Horizons se trouve dans **Code → Fichiers** : création/édition, mention au chat, contrôle des changements, aperçu de la proposition, puis application et publication séparées. **Télécharger le projet** fournit les sources et le site statique. Voir [WORKFLOWS.md](WORKFLOWS.md).

**Offre et crédits** suit l’essai, l’hébergement et le portefeuille. Pour tester les règles d’essai sans paiement ni modèle, lancer `npm run dev:trial` et ouvrir <http://127.0.0.1:8790/>. L’instance de développement classique sert à tester la publication sans abonnement. Voir [règles commerciales](BUSINESS.md).

```bash
npm run check
npm run build
npx playwright install chromium
npm run test:e2e
```

Voir [architecture et capacité](ARCHITECTURE.md), [design](DESIGN.md), [vérifications](QA.md) et [activation Cloudflare](DEPLOYMENT.md).
