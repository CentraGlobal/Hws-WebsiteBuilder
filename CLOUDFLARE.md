# Hébergement de HWS Studio

## Phase 3 — préproduction Cloudflare sans VPS

**État au 23 décembre 2026 : les quatre Workers sont déployés.** Une session réelle a chargé le tableau de bord et consulté le moteur privé. Les inférences sont désactivées ; sans modèle actif, le parcours de création ne peut pas démarrer. Les tests d’écriture et d’exécution à distance restent à effectuer. Voir `QA.md`.

`npm run build:temporary` prépare quatre configurations dans `.cloudflare/`, sans les déployer. `HWS_WORKERS_SUBDOMAIN` est le libellé existant du compte Centra Global (défaut `imad-0cc`), `HWS_CONVERSATIONS_DB_ID` l’UUID de la D1 dédiée. Ne pas renommer le sous-domaine, modifier le DNS, activer Stripe, publier des sites clients ou importer des brouillons dans cette recette.

| Configuration | Destination prévue | Fonction |
|---|---|---|
| `temporary-auth.json` | `hws-site-builder-auth-staging`, sans route ni `workers.dev` | Identité privée par assertion signée de l’application Access du Studio. |
| `temporary-studio.json` | `hws-site-builder-staging.imad-0cc.workers.dev` | Interface, session obligatoire via `hws-site-builder-auth-staging`, droits par projet et réplique `hws-site-builder-conversations-staging`. |
| `temporary-agent.json` | `hws-site-builder-agent-staging`, sans route ni `workers.dev` | Entrée nommée `StudioAgent` du binding `HWS_AGENT`. Appels privés `STUDIO_ACCESS` vers `AgentAccess` pour les droits du projet et la copie des messages. |
| `temporary-preview.json` | `hws-site-builder-preview.imad-0cc.workers.dev` | GET/HEAD uniquement. `RENDER` vise l’entrée de rendu, pas `StudioAgent`. Aucun cookie transféré. |

### Données et exécution

`CloudProject` possède une base SQLite par couple espace/site : état, consignes, reçus, fichiers texte, métadonnées des images et retour d’une révision. Une alarme déclenche au plus une inférence, puis enregistre les résultats des outils. D1 réplique les messages, pas les sources. `hws-site-builder-private-staging` reste privé : images, exports, manifestes et captures. L’interface conserve six versions ; cela ne purge pas les objets R2 devenus inutiles. Prévoir une politique de rétention avant une utilisation prolongée.

`hws-site-builder-build-staging` utilise la [planification durable_object](https://developers.cloudflare.com/containers/configuration/scheduling-policy/) (bêta). `BuildContainer` choisit l’image `kit` construite depuis `runner/sandbox`, la taille `standard-1` et `enableInternet:false`. Le moteur adresse deux emplacements nommés, refuse un emplacement occupé et ne relance pas une commande dont le résultat est incertain. `max_instances` n’est pas disponible avec cette politique. Les deux emplacements ne plafonnent pas les coûts cumulés.

Chaque opération démarre un conteneur, fournit du JSON à `/kit/job.mjs` par l’entrée standard puis demande sa destruction, même sur erreur. Aucune clé IA, session, instruction privée, liaison de stockage ou donnée d’un autre site ne doit entrer dans la VM. Le [contrat Cloudflare exec](https://developers.cloudflare.com/containers/api/durable-object-container/) ne garantit pas la restriction des privilèges Linux par UID avec cette politique. La frontière est la VM, jamais les permissions des fichiers. Confirmer sur le service réel l’absence de réseau et de données résiduelles entre deux opérations. Réserver cette recette aux données fictives.

Le rendu de préproduction vérifie d’abord l’identité Access de l’application d’aperçu, puis le lien temporaire (30 minutes, remplacé à la sélection d’un nouvel export). Le lien reste une capacité de lecture entre personnes autorisées par Access : ne jamais le journaliser ou le communiquer. Vérifier la politique Access, le fonctionnement en iframe, le cloisonnement CSP et l’absence de cache sur les deux origines avant ouverture.

### Références publiques et contrôle du rendu

Seul le Moteur reçoit `REFERENCE_BROWSER` ([Browser Run](https://developers.cloudflare.com/browser-run/playwright/)). Vérifier les droits et la consommation du compte avant déploiement : les sessions navigateur et le calcul Containers sont facturés séparément du budget AI Gateway. Sans navigateur lié, le catalogue retire les opérations de rendu public. L’agent décide des appels. `webfetch` extrait du texte HTML statique. `browse_web` accepte six actions CSS maximum dans la page ; `inspect_design` relève des styles calculés ; `capture_reference` capture le cadre visible à 390 ou 1 440 px. Seuls les modèles avec vision déclarée reçoivent les JPEG. Une référence partielle, bloquée ou dynamique ne permet pas d’affirmer une correspondance exacte.

Par demande : trois pages initiales, dix lectures de référence hors cache, quatre recherches Openverse et 24 tentatives d’import de médias du brief, observés ou issus de la recherche. Pages HTTPS sans paramètres, port ni identifiants ; paramètres de présentation et de version limités sur les ressources, sans liens signés. Vérifier les résolutions publiques à chaque nouvel hôte. Le DNS du `fetch` est géré par Workers, sans épinglage local ; ne pas attacher de réseau privé. GET uniquement, sans cookies, quatre redirections au plus entre un domaine et sa variante www, 64 requêtes, dix hôtes et 12 Mo par lecture. Les ressources statiques peuvent venir d’un CDN. Les contrôles ne contournent pas les refus du site.

Le navigateur attend la fin de l’ouverture dans une limite de 5,5 secondes et, sans actions explicites, défile sur dix étapes au plus avant de revenir en haut. Inventaire borné à 180 médias par vue et 540 par demande : HTML, CSS et pseudo-éléments, sources différées, affiches, vidéos et polices. Si une superposition persiste, la référence est signalée partielle. `import_image` accepte jusqu’à 8 Mo par source distante JPEG, PNG, WebP ou AVIF, 1 Mo pour un SVG statique rasterisé. Sharp produit du JPEG, PNG ou WebP, à 2 560 px maximum et réduit progressivement les gros WebP.

`import_media` vérifie le type et la signature des fichiers MP4, WebM, WOFF, WOFF2 et TTF. Les polices servies sous `application/octet-stream` exigent une extension et une signature concordantes, ainsi qu’une longueur cohérente pour WOFF/WOFF2. Pour les vidéos jusqu’à 12 Mo dépassant le budget de sortie, le kit FFmpeg hors ligne tente une compression (240 s maximum, durée et présence de piste audio contrôlées). Limites de sortie : 4 Mo par fichier, 12 Mo de médias par site et 12 Mo pour l’export complet, code compris. Une vidéo qui ne tient pas dans le budget est refusée, jamais coupée pour tenir.

La compilation contrôle les deux largeurs avant la sélection de la version. Une photo attendue mais absente, un fond cassé, une police ou vidéo en erreur ou un emplacement fictif détecté renvoie un diagnostic au modèle. Si le modèle veut conclure après un tel échec, un seul rappel de correction est permis pour cette demande. Les contrôles visuels sont heuristiques. Une compilation rejetée ne remplace pas le dernier aperçu valide. Les sessions navigateur, le calcul et les inférences supplémentaires peuvent être facturés.

`compare_render` inspecte une route de l’export courant et calcule dans le conteneur un écart RVB moyen (0–100 %, grille 96 × 96, neuf zones). Ce n’est pas une note de qualité. `review_project` enregistre une revue du modèle, séparée des observations du navigateur. Une validation exige deux largeurs, aucune vue en échec et une interaction pour les contrôles détectés. Les observations restent liées à la révision entre alarmes. `npm run test:remote` utilise des pages fictives avec Chromium local, des réponses IA simulées et Docker ; il ne valide pas le service Browser Run distant.

### Identité réservée à la préproduction

Dans Zero Trust, créer deux applications Access distinctes, une par hôte exact du tableau, sur tous les chemins. Limiter chaque politique aux adresses des testeurs approuvés ; aucune règle de contournement. Vérifier que l’émetteur du compte correspond à `https://centraglobal.cloudflareaccess.com`. Copier les identifiants d’audience des deux applications dans `HWS_STAGING_STUDIO_AUD` et `HWS_STAGING_PREVIEW_AUD` sur les builds concernés. Ce sont des identifiants de configuration, jamais les assertions des utilisateurs. Le générateur refuse d’ouvrir les origines sans deux audiences différentes. Un service déployé sans son audience refuse les requêtes.

`HWS_AUTH` valide la signature et les claims de l’assertion du Studio pour chaque requête, sans accepter une identité déclarée par le navigateur. Chaque sujet Access dispose de son propre espace de test, le contexte change avec la session. La déconnexion passe par Access. Ce mode n’offre ni inscriptions publiques, ni invitations, ni changement des mots de passe : il reste propre à la préproduction et ne remplace pas le service de comptes commercial. Le Worker de rendu vérifie son audience séparément et ne transmet aucun en-tête d’identité au moteur.

### Conditions à réunir avant activation

1. Confirmer les droits Workers Builds sur Centra Global, l’autorisation de déployer, le budget et les [tarifs Containers](https://developers.cloudflare.com/containers/platform/pricing/). Ne pas changer d’abonnement. Vérifier la disponibilité des noms dédiés sans remplacer d’infrastructure existante. Autoriser seulement le dépôt privé du SaaS en complément des accès Git existants.
2. Vérifier la D1 et le R2 privés dédiés, le service `HWS_AUTH` et les deux politiques Access. Valider les entrées nommées des deux côtés avant d’ouvrir les origines protégées.
3. Le moteur de préproduction utilise le [binding Workers AI](https://developers.cloudflare.com/ai-gateway/usage/worker-binding-methods/) `AI` et le secret de destination `AI_GATEWAY_ID` réservé au Worker privé. Aucune clé `AI_GATEWAY_TOKEN` à créer. La passerelle `hws-site-builder-staging` doit rester authentifiée, collecte des contenus désactivée. Pour l’Architecte, `HWS_PROFILE_VERSION` doit correspondre à l’empreinte du corpus dans R2 privé, sous `profiles/<empreinte>.json`, jamais dans Git.

`workers-ai-catalog` permet la consultation et la sélection sans inférence. Le Moteur associe `AI.models()` pour les modèles hébergés et le catalogue public `GET https://api.cloudflare.com/client/v4/ai/catalog/models` pour les autres fournisseurs. Aucune donnée de projet ni clé n’accompagne cette lecture. Cache de 15 minutes, réduit à 30 secondes si une source manque ; une liste partielle est signalée. Les références `@cf/` ne proviennent que du compte. Leur compatibilité exige l’appel de fonctions et un format Chat Completions déclaré ou identifié dans les types Cloudflare installés à la compilation. Les modèles spécialisés restent visibles avec un motif de refus.

Les formats externes Chat Completions, Responses et Anthropic Messages sont adaptés côté Moteur. « Outils à vérifier » indique un format pris en charge sans confirmation explicite des fonctions dans la fiche publique. Une sélection ne prouve ni l’accès du compte, ni le financement, ni le bon fonctionnement d’une génération. Pour toute inférence externe, il faut **à la fois** l’accord budgétaire et l’activation de `HWS_STAGING_ENABLE_AI=1`, ainsi qu’une autorisation par identifiant exact dans la variable de build du Moteur `HWS_EXTERNAL_MODELS` (tableau JSON, vide par défaut). Les identifiants `mistral/<modèle>` et `openrouter/<fournisseur>/<modèle>` de cette liste correspondent aux connecteurs directs, à configurer uniquement après vérification des clés BYOK par défaut dans la passerelle HWS. Ne jamais mettre de clé dans cette variable. L’autorisation par modèle n’est pas un plafond en dollars. Le transport REST des essais locaux reste distinct.

Après accord budgétaire seulement, `HWS_STAGING_ENABLE_AI=1` configure le moteur en `workers-ai`. Chaque étape vérifie le modèle puis appelle `AI.run()` avec la passerelle dédiée, sans cache, collecte de contenu ou relance automatique. Une limite de requêtes ne garantit pas un plafond de dépenses. Pour suspendre les inférences, remettre le paramètre à `0` et redéployer le moteur.

### GLM-5.3 Free temporaire (préproduction)

Dans AI Gateway `hws-site-builder-staging`, configurer une clé OpenRouter dédiée comme clé fournisseur par défaut et autoriser uniquement la variante `z-ai/glm-5.3:free` pour cette intégration. Ajouter `openrouter/z-ai/glm-5.3:free` à `HWS_EXTERNAL_MODELS` du Moteur, conserver les autres entrées et redéployer. Tester sur un projet fictif via Options avancées → Modèle IA → GLM-5.3 Free. Le choix explicite envoie les échanges du projet et les résultats textuels des outils à OpenRouter. Build et Plan uniquement, sans guides privés Architecte ni captures. La requête exige un tarif nul et refuse les routes de secours et la collecte des données. Si aucune route ne satisfait ces contraintes, l’appel peut échouer. Un HTTP 429 suspend la demande. Les coûts d’infrastructure restent distincts.

Pour retirer le modèle, supprimer cette entrée de la liste, redéployer le Moteur, puis retirer sa règle et la clé dédiée. Une demande enregistrée sous GLM ne bascule pas sur GPT.

### Premier démarrage depuis le navigateur

Le [déploiement des conteneurs par Workers Builds](https://developers.cloudflare.com/containers/guides/deploy/#deploy-with-workers-builds) prend en charge le Dockerfile. Les commandes du tableau sont des **réglages du tableau de bord**, exécutés par Cloudflare, sans connexion Wrangler sur le poste. Utiliser la racine du dépôt privé `CentraGlobal/Hws-WebsiteBuilder`, Node 24, le même commit vérifié sur `main` et des projets de build distincts. Désactiver les builds des autres branches : même sans déploiement complet, ils peuvent publier des images. Ne pas accepter la configuration locale `wrangler.jsonc` détectée par défaut.

Une [liaison de service](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#deployment) exige que la cible existe. Le Studio et l’agent s’appellent mutuellement. Initialiser le Studio **une seule fois, sur un nom neuf**, avec `bootstrap.mjs` qui refuse les requêtes, les droits et les écritures. Ne jamais appliquer cette configuration à un Studio déjà actif. Après ce premier build, désactiver le déclencheur provisoire jusqu’à son remplacement par les réglages définitifs du Studio.

Pour chaque build verrouillé, préfixer la commande de compilation par `test "$WORKERS_CI_BRANCH" = main && test "$(git rev-parse HEAD)" = <SHA_COMPLET_VALIDÉ> &&` en remplaçant le marqueur par les 40 caractères du commit autorisé. Un lancement manuel peut avoir un champ `commit_hash` vide. Actualiser le verrou à chaque changement de version, y compris sur le moteur avant un nouveau push sur `main`.

| Ordre et projet | Build command | Deploy command |
|---|---|---|
| 1. `hws-site-builder-staging` (initialisation, aucune route) | `node scripts/temporary-studio.mjs --bootstrap` | `npx wrangler deploy --config .cloudflare/temporary-bootstrap.json` |
| 2. `hws-site-builder-agent-staging` | `npm run build:temporary` | `npx wrangler deploy --config .cloudflare/temporary-agent.json` |
| 2 bis. `hws-site-builder-auth-staging` | `npm run build:temporary` | `npx wrangler deploy --config .cloudflare/temporary-auth.json` |
| 3. `hws-site-builder-staging` (remplacer les réglages de l’étape 1, après validation du service d’identité) | `npm run build:temporary` | `npx wrangler deploy --config .cloudflare/temporary-studio.json` |
| 4. `hws-site-builder-preview` | `npm run build:temporary` | `npx wrangler deploy --config .cloudflare/temporary-preview.json` |

Les étapes 2 à 4 exigent la variable de build `HWS_CONVERSATIONS_DB_ID` de préproduction. Par défaut toutes les routes restent fermées et l’IA désactivée. `HWS_STAGING_ACCESS_READY=1` autorise `workers.dev` sur les builds Studio et aperçu uniquement ; cette déclaration ne configure pas Access. Ne la définir qu’après mise en place et vérification des protections sur les deux origines. `HWS_STAGING_ENABLE_AI=1` est une autorisation technique séparée sur le build du moteur, uniquement après accord budgétaire. L’agent n’expose jamais de route. Après chaque étape, contrôler l’état du Worker et, pour l’agent, celui de l’image et de l’application Containers : ces déploiements ne sont pas atomiques.

### Vérifications de sortie

Après déploiement, exécuter `node scripts/check-staging-access.mjs` pour vérifier, sans session, que le Studio, ses API et l’aperçu redirigent vers la connexion Access du compte attendu. Le script ne suit pas les redirections. Vérifier séparément dans le tableau de bord que chaque application couvre son hôte exact et utilise exclusivement la politique des testeurs HWS. Tester ensuite la connexion avec chacune des identités autorisées.

`npm run build`, `npm run check:remote` (tests de configuration et simulations Wrangler de l’initialisation puis des quatre Workers), `npm run test:remote` (émulation et Docker). Ne jamais déployer les configurations de test sous `.wrangler`. En préproduction, vérifier les SHA, les refus hors session et hors périmètre, la réplication D1, le contrôle des coûts, les deux tailles Chromium et la restauration sans nouvel appel au modèle. Confirmer le fonctionnement depuis un autre appareil, navigateur initial fermé et Mac éteint. Aucune simulation locale ne valide cette dernière étape.

## Phase 2 — comptes et permissions

Le Studio historique sur le port 8790 conserve sa session locale et ses projets. Aucun compte de démonstration n’est créé ou rattaché à un brouillon existant. Pour la recette sans envoi de courriels, exécuter `npm run build` puis `npm run test:accounts` : navigateur, service d’identité Better Auth et Worker locaux, base temporaire et boîte de réception en mémoire. Les tests utilisent des identités fictives et un fournisseur IA simulé.

Pour un essai interactif **séparé**, préparer un collecteur SMTP de test privé sur `127.0.0.1:1025` sans relais externe, puis `npm run dev:accounts`. Accès sur `http://127.0.0.1:8822/`, aperçu sur 8823. Utiliser uniquement des adresses fictives terminant par `.test` et un profil navigateur de recette. Les comptes locaux persistent dans `.wrangler/accounts-trial/identity.sqlite`, les projets dans le même dossier séparé. Le secret de signature éphémère invalide les sessions à chaque redémarrage. Les courriels de test ne doivent pas être accessibles à des tiers. Ne pas exposer cette instance ni le collecteur sur Internet. Un modèle distant sélectionné en dehors des tests automatisés peut entraîner des frais.

### Liaison privée de production à valider avec l’opérateur

Ne pas déployer le fournisseur de développement `runner/accounts.mjs`. En production, garder le binding `HWS_AUTH` privé et son contrat `GET /session`. Le mode étendu est désactivé par défaut. Passer `HWS_ACCOUNTS=1` à la génération de la configuration hébergée **uniquement** lorsque HWS Auth prend en charge les opérations et contrôles ci-dessous. Ne pas activer de démo, variables locales, serveur SMTP de test ou base d’identité de développement sur le Worker hébergé.

- Le service doit valider la session, l’adresse vérifiée, la révocation, le rôle et l’appartenance à l’espace à chaque appel. Réponse attendue : `workspaceId`, `role`, `contextId` (obligatoire en mode étendu), `projectId` uniquement si l’accès est limité. `contextId` est une version non secrète de la sélection ; invalider cette valeur au changement de session, d’espace ou de droits. Une mutation d’un ancien onglet est rejetée. Les en-têtes d’autorisation internes sont reconstruits par le Worker et non fournis par le navigateur.
- `GET /account/profile-info` renvoie `profile` ou `null`. Les POST privés sur `/account/<commande>` suivent `src/site/accounts.ts` : inscription, vérification, récupération, connexion, deuxième étape, profil, sessions, suppression, invitations et gestion des rôles. Retourner uniquement `step`, sans jeton dans le corps. Cookies sans Domain, avec Secure, HttpOnly et SameSite Strict ou Lax. Contrôler l’origine, appliquer une limitation de débit, ne pas journaliser les codes, identifiants de session ni mots de passe.
- La recette locale utilise les tables de Better Auth, `grants` pour les invitations et rôles, `selections` pour l’espace actif par session et `access_events` pour les mutations de compte. Une invitation par propriétaire et adresse vérifiée, valable sept jours avant acceptation, porte sur un site ou l’ensemble des sites actuels et futurs. Un lecteur peut consulter le contenu privé du périmètre accordé, y compris les fichiers et conversations. Un éditeur peut le modifier. Un accès limité à un site ne permet pas d’en créer un autre. Gestion des partages, archivage, abonnement et publication réservés au propriétaire.
- La révocation s’applique aux prochaines requêtes, sans annuler une tâche déjà acceptée ni retirer un fichier déjà téléchargé. L’effacement de l’identité de test ne purge pas les contenus dans le moteur ni les abonnements. Avant toute activation commerciale, valider le service d’identité réel, les courriels transactionnels, la révocation des aperçus, la conservation et l’effacement des contenus, le traitement des abonnements et l’audit des accès. La double vérification par courriel n’est pas une clé de sécurité indépendante de la messagerie.

## Déployer mon site

Le déploiement du site client utilise le dernier export statique sélectionné, après contrôle des droits, du dépôt synchronisé en environnement authentifié, de la révision et des preuves Chromium. L’interface suit la demande de publication, puis relit la version active. Le serveur vérifie la page `/` après bascule : statut 200, en-tête `X-HWS-Release`, SHA-256 du HTML. Sur échec, il tente de rétablir l’état antérieur par ETag conditionnel ; une version concurrente prime. La page peut être brièvement exposée avant le retour arrière. La recette locale passe par `deliverSite` avec R2 émulé. En production, valider le routage HTTPS du domaine de diffusion depuis le Worker (y compris les restrictions d’appel entre Workers) et la conservation des octets HTML. L’application GitHub des sites est distincte du raccordement du dépôt du SaaS à Workers Builds.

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

### Conversations et répartition du trafic

- Le lanceur local utilise uniquement l’émulation D1 de Wrangler. Pour la cible hébergée, provisionner une base **dédiée à HWS** et indiquer son UUID dans `HWS_CONVERSATIONS_DB_ID`. Le service d’agents devra appeler `AgentAccess.appendMessages` par liaison de service privée ; la route loopback de développement est fermée en mode authentifié. Vérifier les sauvegardes, la suppression des données par client, la rétention et le retard de réplication avant ouverture. La copie D1 de l’historique n’est pas une sauvegarde des fichiers ou des tâches en cours.
- `HWS_AGENT_POOL_SERVICES` accepte en option des noms distincts de services d’agents privés, séparés par des virgules. Le répertoire attribue chaque nouveau site selon son UUID serveur et mémorise la liaison. Les anciens sites et le catalogue restent sur `HWS_AGENT_SERVICE`. Conserver les liaisons déjà attribuées : une suppression rendrait leurs sites indisponibles. La répartition est statique par site, pas une mesure de la charge instantanée. Une panne ne redirige jamais une écriture vers une copie divergente. Les services doivent proposer le même catalogue et le même contrat de sessions.
- Pour une disponibilité multi-région, prévoir un propriétaire unique par site, stockage durable des sources et artefacts, verrou distribué avec exclusion d’un ancien propriétaire lors de la reprise, tests de restauration et de bascule. Ne pas lancer plusieurs processus concurrents sur la même base locale. Tester les délais p95/p99, saturation, files d’attente et quotas sur une infrastructure de recette représentative avant de dimensionner la production.

Vérifier le SHA déployé par Workers Builds, HTTPS, accès refusé hors session et isolation de deux espaces. Tester un projet non sensible, l’autorisation de compilation, la lecture de l’aperçu dans Chromium et WebKit et les limites de l’offre. Valider sur une zone de recette la confirmation, le retour arrière, le retrait et l’expiration d’un abonnement. Une CI GitHub verte seule ne prouve pas une mise en ligne Cloudflare. La diffusion publique du module `src/edge/hosting.ts` accepte les exports statiques ; les serveurs Next.js dynamiques sont actuellement des aperçus privés temporaires.
