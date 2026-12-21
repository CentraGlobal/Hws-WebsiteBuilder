# Règle métier HWS Studio

Le périmètre est strictement ce dépôt. Une URL fournie dans un brief est une référence de projet client, **jamais** une autorisation de lire, modifier, importer ou déployer un autre dépôt du poste. Ne lier aucun dépôt client préexistant au SaaS. Seuls les nouveaux dépôts privés créés par l’intégration dédiée dans HWS-Development pour de nouveaux sites sont admissibles. Utiliser des données fictives autonomes pour la recette.

**Un parcours de création à la Hostinger dans un espace d’agents à la CCode.**

- Le Studio gère les projets, l’accès, le choix des capacités déclarées, la consigne, la navigation, le suivi, les autorisations et l’ouverture de l’aperçu. Il ne décide pas du framework, des routes, des fichiers, du design ou du SEO d’un site client.
- Le **runtime d’agents isolé** choisit et exécute les outils autorisés : écriture, lecture web, scraping, navigation, sessions Playwright, audit SEO et vérification. Ne pas remplacer ces opérations par un extracteur, un générateur ou une maquette HWS. Ne pas annoncer un outil absent du runtime ni un résultat qui n’a pas été observé.
- Envoyer la consigne complète au runtime. Pour les nouveaux projets, ne pas imposer `site.json`, `SiteView`, une liste de sections, un gabarit, des modes de modèle inventés ou une architecture HWS. Les contraintes porteuses de valeur (contenus et droits, mobile, SEO, consentement, réservation) sont des exigences du brief/skills de l’agent, pas un schéma forcé du projet client.
- Les anciens brouillons, fichiers, conversations et publications restent distincts et ne sont ni migrés ni reconstruits sans demande. Sur **leur écran aussi**, le seul terminal actif est celui du runtime. Les anciens modèles et actions ne sont visibles et exécutables que dans la recette historique explicitement isolée. Les fixtures ne sont jamais un fallback dans le parcours normal.
- Ne pas brancher un serveur OpenCode personnel ou un terminal de l’hôte à un espace multi-client. Pas de publication ni d’activation de nouveaux accès, outils payants ou comptes sans accord. Voir [AUTOMATION.md](AUTOMATION.md) pour la frontière d’exécution et les preuves locales.
