# Hébergement de HWS Studio

## Livraison par Git

Dans le compte Centra Global indiqué par l’opérateur, Workers & Pages → Create application → Connect GitHub. Autoriser l’application GitHub Cloudflare à lire **uniquement le nouveau dépôt en complément de ses autorisations existantes**. Ne pas remplacer la connexion d’un autre Worker.

| Réglage Workers Builds | Valeur |
|---|---|
| Dépôt et branche | `CentraGlobal/Hws-WebsiteBuilder` · `main` |
| Nom du Worker | `hws-site-builder` |
| Répertoire | racine du dépôt |
| Installation | `npm ci`, Node 24 |
| Build | `npm run build:cloudflare` |
| Déploiement | `npx wrangler deploy --config .cloudflare/worker.json` |

Le script génère une configuration hors Git. Il refuse les paramètres absents, le mode démo, le mauvais compte et les collisions de domaines ou de ressources. Ne pas déployer `wrangler.jsonc` ou un répertoire `dist/` seul : ce sont respectivement une configuration d’émulation et le client web sans serveur. Ne pas ajouter de secrets à la configuration générée. Un dry-run valide le paquet mais ne vérifie ni les autorisations distantes ni l’existence des ressources.

## Entrées opérateur nécessaires avant déploiement

- Variables de build non secrètes : `HWS_CF_ACCOUNT` (compte cible), `HWS_STUDIO_HOST` et `HWS_PUBLIC_HOST` (noms complets des deux domaines distincts), `HWS_PREVIEW_HOST` (origine HTTPS dédiée aux aperçus privés et isolés), `HWS_AGENT_DELIVERY_ZONE` (zone distincte pour les sites, route wildcard). Configurer le DNS proxifié et les certificats de cette zone. Ne pas réutiliser une zone qui héberge les services existants de l’organisation.
- `HWS_AUTH_SERVICE` : Worker privé existant répondant au contrat `GET /session` décrit dans `src/edge/runtime.ts`. Le cookie doit être valide pour le domaine du Studio. L’authentification et les rôles sont vérifiés côté Worker. Ne pas exposer de compte de démonstration.
- `HWS_AGENT_SERVICE` : Worker privé offrant le protocole décrit dans `AUTOMATION.md`, avec un environnement d’exécution isolé par projet. Un Worker seul ne peut pas lancer le daemon Docker du poste local. Prévoir l’hébergement des sandboxes, les clés du fournisseur côté service, la mesure et les limites de consommation, l’isolation réseau et la révocation des liens de prévisualisation. Ne pas publier le port local du développeur.
- Deux buckets R2 privés : `HWS_DRAFT_BUCKET`, `HWS_RELEASE_BUCKET`. Une queue et sa file d’échec : `HWS_QUEUE`, `HWS_DLQ`. Les objets durables sont initialisés par les migrations du Worker. Configurer séparément les secrets de facturation, les tarifs et le webhook décrits dans `DEPLOYMENT.md` avant ouverture commerciale.

## Décision de mise en service

Vérifier le SHA déployé par Workers Builds, HTTPS, accès refusé hors session et isolation de deux espaces. Tester un projet non sensible, l’autorisation de compilation, la lecture de l’aperçu dans Chromium et WebKit et les limites de l’offre. Valider sur une zone de recette la confirmation, le retour arrière, le retrait et l’expiration d’un abonnement. Une CI GitHub verte seule ne prouve pas une mise en ligne Cloudflare. La diffusion publique du module `src/edge/hosting.ts` accepte les exports statiques ; les serveurs Next.js dynamiques sont actuellement des aperçus privés temporaires.
