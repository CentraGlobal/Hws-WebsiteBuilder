# Activation Cloudflare HWS

## MVP commercial — ordre de configuration après validation locale

Ce chapitre prévaut sur les anciens exemples de génération sans portefeuille. Travailler uniquement dans le compte Cloudflare Centra Global prévu pour HWS. Ne pas déployer `wrangler.jsonc`, les fixtures, ni une configuration `.wrangler` de test. Les commandes de vérification ne provisionnent aucune ressource.

### 1. Contrôles avant raccordement

Node 24, Chromium et WebKit Playwright, Docker opérationnel, dépendances installées par `npm ci`. `npm run check:production` compile sept configurations factices sans route, via `--dry-run`. `npm run test:commercial` traverse les Workers locaux avec des réponses externes simulées. `npm run test:mvp` exerce l’interface avec une IA déterministe. Le scénario indépendant `npm run check:mvp-live` reste réservé au contrôle ultérieur d’un projet pilote réel (voir `QA.md`).

### 2. Paramètres de construction (non secrets)

Renseigner les valeurs suivantes dans les projets Workers Builds du SaaS. `npm run build:cloudflare` génère les configurations dans `.cloudflare/` à partir de `scripts/hosted-config.mjs`. Ne pas versionner les fichiers générés. Une valeur manquante ou incohérente doit interrompre le build.

| Paramètre | Rôle |
| --- | --- |
| `HWS_CF_ACCOUNT` | Compte HWS autorisé par le générateur |
| `HWS_ACCOUNTS`, `HWS_REPO_SYNC` | Tous deux à `1` pour le MVP |
| `HWS_AUTH_SERVICE`, `HWS_AGENT_SERVICE` | `hws-site-builder-auth`, `hws-site-builder-agent` |
| `HWS_ACCOUNT_DB_ID`, `HWS_CONVERSATIONS_DB_ID` | Deux UUID D1 de production distincts. Créer `hws-site-builder-accounts` et `hws-site-builder-conversations`. Appliquer `runner/cloudflare/accounts.sql` à la base comptes uniquement. |
| `HWS_STUDIO_HOST`, `HWS_PUBLIC_HOST`, `HWS_PREVIEW_HOST`, `HWS_OPS_HOST` | Quatre hôtes HTTPS distincts, sans schéma. Isoler le contenu non fiable des cookies du Studio. |
| `HWS_AGENT_DELIVERY_ZONE` | Zone dédiée aux sites clients, DNS et certificat générique pour les sous-domaines UUID. Ne pas réutiliser une zone partagée avec d’autres applications. |
| `HWS_DRAFT_BUCKET`, `HWS_RELEASE_BUCKET` | Deux buckets R2 privés distincts préfixés `hws-site-builder-`. Créer séparément `hws-site-builder-private` et `hws-site-builder-archives`. |
| `HWS_QUEUE`, `HWS_DLQ` | Files de publication historique distinctes, préfixées `hws-site-builder-`. La file du moteur est un Durable Object. |
| `HWS_OPS_AUD`, `HWS_OPERATORS` | Audience Access dédiée à l’administration et liste de courriels autorisés séparés par des virgules. Imposer MFA chez le fournisseur d’identité. |
| `HWS_MAIL_FROM`, `HWS_ALERT_EMAIL`, `HWS_SUPPORT_EMAIL` | Adresse d’envoi autorisée, destinataire des alertes internes, adresse publique de support. Valider le droit d’envoyer des messages transactionnels aux destinataires clients. |
| `HWS_TERMS_VERSION`, `HWS_TERMS_URL`, `HWS_PRIVACY_URL` | Identifiant de version et deux adresses HTTPS de documents publiés et validés par HWS. L'inscription enregistre la version acceptée. |
| `STRIPE_PRICES` | JSON de quatre identifiants de prix distincts : `essential`, `studio`, `agency`, `credits`. |
| `HWS_METER_POLICY` | JSON décrit ci-dessous. Vérifier la grille et l’accord commercial avant toute utilisation facturée. |
| `HWS_PROFILE_VERSION` | Facultatif : identifiant du profil privé déposé séparément sur le bucket moteur de production. |
| `HWS_CUSTOM_ZONE` | Facultatif : ID de la zone dédiée Cloudflare for SaaS. Active la route `*/*` sur cette seule zone et le raccordement d’un sous-domaine par site. Ne l’activer qu’après vérification du périmètre de la zone, de l’offre et de l’origine de secours. |

`HWS_METER_POLICY` utilise des entiers : `daily` et `mission` en crédits, `microUSDPerCredit` en millionièmes de dollar, `rates` indexé par identifiant de modèle. Chaque entrée fournit `input` et `output` en millionièmes de dollar par 1 000 jetons, `maxInput` au moins égal à la fenêtre déclarée du modèle, `maxOutput` de 1 à 8 192. Les tarifs doivent couvrir les modalités activées. L’estimation ne remplace pas la facture du fournisseur (cache, images, paliers, infrastructure). Configurer aussi le plafond financier côté fournisseur, vérifier les compteurs réels, l’arrondi par appel et le coût d’un prompt complet. Les modèles non tarifés ou sans fenêtre connue restent indisponibles. Le moteur utilise la passerelle `hws-site-builder-production`, sans cache ni collecte des requêtes.

### 3. Ordre des Workers et secrets d’exécution

Configurer chaque déploiement Git sur le dépôt du SaaS avec `npx wrangler deploy --config .cloudflare/<fichier>.json` et une révision approuvée. Conserver les configurations réelles et d’essai séparées. Aucune clé privée dans les variables de construction.

1. `auth` : base D1 initialisée, service d’envoi `MAIL`, secret `HWS_AUTH_SECRET` aléatoire d’au moins 40 caractères. `vault` : bucket privé verrouillé et secret indépendant `HWS_VAULT_KEY` selon la procédure ci-dessous.
2. Première installation uniquement : `initial` sur `hws-site-builder` avant la création du moteur. Cette configuration sans route installe les points d’entrée privés. Ne jamais la réappliquer sur une installation ouverte.
3. `agent` : conteneurs et Browser Run, R2, IA, liaisons au Studio et au coffre. Déposer `HWS_GITHUB_APP_KEY` sur ce seul service. Confirmer l’accès de l’application à un nouveau dépôt privé avant d’autoriser le pilote.
4. `preview` : rendu privé par URL temporaire, isolé du Studio. `operations` : hôte HWS déjà protégé par Access et audience distincte. Les actions de supervision passent par le service privé `Operations` ; aucun accès administratif par le compte d’un client.
5. `worker` remplace `initial`. Configurer `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` sur le Studio et le portail Stripe. Abonner `/api/commerce/webhook` aux événements d’abonnements, factures, Checkout, remboursements et litiges gérés par `stripeAction`. Vérifier en mode test dans un environnement séparé avant toute vente. En option, déposer `HWS_CUSTOM_TOKEN` limité aux noms d’hôte personnalisés de la zone HWS. Préparer `connect.<zone>` et la configuration Cloudflare for SaaS. La vérification exige un TXT `_hws.<nom>`, un CNAME direct et un certificat actif. En cas de réponse de création perdue, contrôler l’objet chez Cloudflare avant toute intervention ; aucun rattachement arbitraire par nom.
6. Tester le pilote réel, les refus d’accès, les emails, la restauration et l’impayé. Le site `site1` existant est en préproduction : ce processus n’importe pas ses données. L’activation du MVP ne valide pas à elle seule les contenus, les tarifs, les documents légaux ou le plan de reprise après perte du compte.

**Dépôt du logiciel SaaS : `CentraGlobal/Hws-WebsiteBuilder`, branche `main`.** Les mentions d’absence de dépôt plus bas sont historiques. Le guide actuel de préparation Workers Builds est [CLOUDFLARE.md](CLOUDFLARE.md).

**Nouveaux sites clients : `HWS-Development` (ID GitHub `225894232`).** Utiliser l’installation de l’application GitHub dédiée dans cette organisation. Le connecteur vérifie le propriétaire de l’installation et du dépôt privé. Une ancienne association n’est jamais transférée automatiquement.

## Sauvegardes des projets du moteur Cloudflare

Activation facultative de préproduction, inactive par défaut. Le coffre et le compartiment R2 sont **à provisionner** après vérification des droits, du coût et de la conservation. Un second compartiment du même compte ne protège pas contre la perte du compte entier.

1. Créer `hws-site-builder-archives-staging` privé, sans URL publique. Appliquer une règle de verrouillage adaptée et vérifier l’impossibilité de supprimer un objet verrouillé. Réserver l’administration du coffre aux opérateurs de sauvegarde. Ne jamais lier ce compartiment à l’agent, au Studio ou à l’aperçu.
2. Déployer `hws-site-builder-vault-staging` via Workers Builds, configuration `wrangler.vault.jsonc`. Seule l’entrée privée `BackupWriter.append` est nécessaire. Déposer `HWS_VAULT_KEY` comme secret d’exécution de ce seul Worker : 32 octets aléatoires encodés en 64 chiffres hexadécimaux minuscules, générés et conservés dans un gestionnaire de secrets avec une copie de récupération séparée. Jamais dans le dépôt, un argument de commande, le chat ou le build. Une clé distincte par environnement. Conserver les anciennes clés et leurs périodes ; suspendre et terminer les copies avant rotation pour éviter de mélanger des clés dans un même point.
3. Activer `HWS_STAGING_BACKUPS=1` dans la configuration de construction du moteur, puis redéployer celui-ci. Vérifier la liaison `BACKUP_WRITER` et tester un projet fictif. L’ouverture d’un projet existant sans point programme une première copie. Organiser le passage sur les projets existants autorisés ; un projet dormant et jamais rouvert n’est pas automatiquement découvert. Vérifier le statut dans Versions, puis la restauration effective hors ligne.
4. Avec une identité de lecture séparée, exporter les objets chiffrés sous une racine privée en préservant `v1/<scope>/<id>/<snapshot>/`. Les identifiants techniques et tailles restent visibles dans le stockage. Préparer un volume indépendant chiffré, avec accès et politique de suppression distincts. Planifier le transfert et surveiller l’ancienneté des copies vérifiées hors compte. Le script de copie travaille sur des volumes déjà montés : il ne provisionne ni stockage ni identifiants et ne peut pas vérifier leur indépendance administrative.

### Procédure hors ligne (Node 24, poste de récupération isolé)

Utiliser un disque chiffré, des dossiers privés de confiance et un répertoire de destination neuf hors Git. Transmettre la clé sur l’entrée standard par un gestionnaire de secrets (descripteur 3 fourni au processus appelant dans les exemples), jamais en argument. Vérifier l’association espace/projet via un inventaire indépendant. Les commandes ne contactent pas Cloudflare.

```sh
npm run --silent backup:inventory -- "$ROOT" "$SCOPE" "$PROJECT" <&3
npm run --silent backup:mirror -- "$ROOT" "$SCOPE" "$PROJECT" "$SNAPSHOT" "$VOLUME" <&3
npm run --silent backup:restore -- "$VOLUME/hws-$SNAPSHOT/archive" "$SCOPE" "$PROJECT" "$SNAPSHOT" "$DEST/projet.sqlite" <&3
```

Réouvrir le descripteur avant chaque commande. L’inventaire vérifie tous les blocs et reconstruit chaque projet en mémoire ; retour non nul si un point est illisible ou si aucun n’est valide. `keep` conserve au moins les deux derniers points vérifiés, tous ceux des dernières 48 h, puis un par jour jusqu’à 30 jours, un par semaine jusqu’à 92 jours et un par mois jusqu’à 366 jours. `review` est une proposition de tri, jamais une suppression. Examiner les archives incomplètes, erreurs de clé et obligations de conservation séparément. N’effacer aucune copie sur le seul résultat de cet inventaire.

Le miroir vérifie la source et relit la destination. La restauration produit un fichier **déchiffré** SQLite en quarantaine (0600) avec `documents`, `messages`, `receipts`, `project_briefs`, `memory_passages`, `recovered_objects`. Ne pas exécuter les sources sur le poste ; vérifier les versions, les messages et les médias, renouveler les droits et refaire la revue dans un environnement isolé avant toute remise en service. Nettoyer les répertoires temporaires privés après interruption brutale. La réinjection dans un tenant actif, le répertoire de comptes, les domaines, la facturation et la bascule publique restent des procédures distinctes.

## Canal AI Builder : prérequis avant ouverture publique

### Sous-domaine de démonstration HWS

La cible `hws-site-builder-demo-site1.imad-0cc.workers.dev` utilise `wrangler.demo-site.jsonc` avec un seul binding en lecture vers `hws-site-builder#DemoDelivery`. Déployer d’abord le Studio de diffusion authentifié, puis ce Worker via Workers Builds. Ne pas le lier au moteur privé ou à l’aperçu. En production uniquement, définir `HWS_DEMO_PROJECT` sur l’UUID du projet autorisé avant l’attribution de son premier canal. Le réglage ne déplace pas un canal existant et ne migre pas un projet de staging. La requête publique est limitée à l’origine exacte, aux méthodes GET et HEAD, et à la version activée du site désigné. `noindex` ne constitue pas un accès privé. Le contrôle de l’offre et la publication explicite restent requis. Vérifier le fonctionnement du consentement et les droits sur les contenus avant activation publique.

### Publication des nouveaux sites : GitHub privé puis Cloudflare

Une confirmation du propriétaire fige l’identifiant de la version sélectionnée et la génération publique attendue. Le Studio de production enregistre l’opération dans `ProjectDirectory`. Son alarme contrôle le paquet, demande au moteur privé de synchroniser les sources, puis transfère l’export déjà compilé vers R2. Le Worker de diffusion sert la version activée. Le déclencheur est la confirmation HWS ; une écriture Git externe ne déclenche pas une publication. Aucun workflow dans un dépôt client ni GitHub Pages. Le déploiement du SaaS via Workers Builds reste indépendant.

Prérequis opérateur pour la production uniquement :

- L’application privée **HWS Studio Site Publisher** (`6432351`) et son installation (`198521769`) sont identifiées dans le connecteur. Si `HWS_GITHUB_APP_ID` ou `HWS_GITHUB_INSTALLATION_ID` sont fournis, ils doivent correspondre. Fournir `HWS_GITHUB_APP_KEY` (PEM) comme secret d’exécution sur le seul Worker moteur privé de production. Ne pas l’ajouter au dépôt, aux variables de build ou à la discussion. Vérifier que l’installation reste sur « Only select repositories ». Le dépôt technique de démarrage est exclu des jetons d’écriture du connecteur. Vérifier sur un nouveau site que GitHub permet à l’installation de gérer le dépôt qu’elle vient de créer. La permission de base attendue de `HWS-Development` est `write`. Les membres de cette organisation héritent de l’écriture sur les dépôts privés. Les clients utilisent leur compte HWS uniquement.
- Configurer `HWS_REPO_SYNC=1` sur le moteur privé de production et dans la configuration de build du Studio de production. L’éligibilité est enregistrée à la création des nouveaux sites. Pour le seul projet de démonstration HWS créé avant cette activation, déclarer explicitement le même `HWS_DEMO_PROJECT` sur le moteur et le Studio. Cette désignation ne transfère pas les données entre environnements, ne rattache aucun dépôt existant et ne valide pas une version. Contrôler l’identité, les liaisons `StudioAgent` et `AgentAccess`, l’offre active, le bucket de diffusion privé et la zone HTTPS séparée. Le mode Studio seul de préproduction refuse la publication.
- Après un échec réseau ambigu lors de la création d’un dépôt, vérifier l’association côté opérateur avant toute reprise : pas d’adoption par nom. Après une perte de réponse à l’écriture d’une branche, relire sa tête et comparer au commit attendu. Un changement externe bloque l’écriture. Les reprises automatiques sont bornées. La vérification HTTP teste l’identifiant de version et les octets de l’accueil. En cas d’échec, le retour à l’état précédent utilise une écriture conditionnelle. Une restauration publique ne réécrit pas l’historique Git.

`runner/deployment.test.mjs` utilise des doublures de GitHub, du stockage et de la réponse publique ; `runner/delivery.test.mjs` emploie une diffusion locale. Pour valider à distance, contrôler un nouveau site fictif autorisé, le dépôt privé et son commit, l’adresse publique et la reprise du suivi après réouverture. Aucune donnée d’authentification dans les rapports.

Le code du canal statique est testé avec Workers et R2 **en émulation locale**. Aucun domaine, dépôt, binding distant, compte payant ou déploiement n’est activé par ces tests. L’offre d’essai ne permet toujours pas la diffusion. Le bouton de publication de recette ne doit pas servir à contourner les droits de l’offre.

- Production : fournir le dépôt Git et la branche, relier Workers Builds, les identités `HWS_AUTH`, le service privé `HWS_AGENT` compatible avec le transfert de versions et le stockage R2 dédié. Utiliser une zone `HWS_AGENT_DELIVERY_ZONE` séparée du Studio et de l’origine de livraison historique, DNS et TLS wildcard, routage `*.<zone>/*` vers le service de diffusion. En local, les sites jetables utilisent `<uuid>.localhost` et restent non indexables. Un identifiant public n’autorise aucune opération d’édition.
- Lecture privée des versions via `/api/projects/{id}/automation/hosting`, confirmation versionnée `publish`, `rollback` ou `offline`. En mode authentifié, la mutation demande le rôle propriétaire ainsi qu’une offre active. L’API de publication n’est pas un outil du modèle. La version en cours doit être vérifiée, non modifiée depuis, avec langue, titre et H1 unique aux deux largeurs. Le transfert interne est un manifeste JSON précédé de sa longueur big-endian 32 bits, puis les octets concaténés. Le Worker vérifie les chemins, la taille et l’empreinte SHA-256 de chaque entrée. R2 reçoit les octets et l’index avant la bascule conditionnelle du pointeur. Les fichiers de l’agent et ses captures ne sont pas servis par le canal de diffusion. Les six dernières versions activées sont proposées pour restauration. Les objets sortis de l’historique et transferts orphelins ne sont pas encore purgés automatiquement : mettre en place une réconciliation avant production.
- Les vérifications automatiques ne couvrent pas les obligations métier propres à un client (contenu, droits, parcours FR/EN, accessibilité, consentement, SEO complet, liens et réservation). Le propriétaire doit les valider avant diffusion. Les versions dynamiques Next.js restent des aperçus privés. Il faut une cible d’exécution persistante pour héberger du SSR en production ; les fonctions serveur ne peuvent pas être servies par un bucket statique.
- À valider en préproduction avant ouverture : service privé par tenant, restrictions d’accès et quotas de consommation, contrôle des paquets et images, reprise et révocation, nettoyage des ressources, tests de charge et sécurité indépendants, supervision des erreurs, chiffrement/rétention, sauvegardes et DNS/HTTPS. Ne jamais exposer le lanceur local, le daemon Docker ni les ports d’essai.

**Pour les nouveaux projets d’agents**, suivre [AUTOMATION.md](AUTOMATION.md#frontière-dexécution) : binding de service vers un runtime isolé, approbation des outils et origine d’aperçu privée. Les réglages Gateway/Firecrawl et la publication R2 documentés ici sont ceux de la compatibilité historique ; ils ne branchent pas le nouveau runtime.

## État

**Pas de déploiement, de repo distant, de création d’infrastructure payante ni de modification des réglages du compte Cloudflare.** Les buckets et files de `wrangler.jsonc` tournent en émulation ; les URL `workers.dev` et preview sont explicitement désactivées dans cette configuration. Auth HWS conservée intacte. L’ancien site de démonstration n’apparaît pas dans le nouvel index de projets ; ses données n’ont pas été supprimées ni migrées. Un vrai dépôt GitHub est requis pour la connexion Workers Builds : ce dossier de travail n’est pas initialisé en tant que dépôt.

## Configuration de l’IA (test texte local validé)

`npm run dev` démarre avec un chat utilisable et les **modèles inactifs** si aucun raccordement explicite n’est configuré. Le Worker bloque l’envoi, aucun modèle de démonstration ne remplace une API manquante. Les fixtures sont accessibles uniquement avec les deux drapeaux d’instance des tests Playwright et dans une base séparée sur le port 8789 ; ne jamais les activer en staging ou en production. Pour un essai **strictement local**, autorisé et potentiellement facturé par HWS, configurer côté Worker :

- `AI_MODE=gateway-local`, `AI_GATEWAY_ACCOUNT` (ID du compte), `AI_GATEWAY_ID` (ID du Gateway authentifié) ; pas d’URL fournisseur dynamique.
- `AI_GATEWAY_TOKEN` uniquement dans un secret Cloudflare / `.dev.vars` local ignoré par Git. Ne jamais stocker la valeur dans un `VITE_*`, un log, ni la partager dans le chat. Le Gateway doit gérer l’auth fournisseur via la configuration HWS (p. ex. BYOK configuré ou Unified Billing, selon le modèle).
- Garder `fetch_redirect_error` dans `compatibility_flags` tant que la date de compatibilité du Worker précède le 22 décembre 2026. Sans ce drapeau, Workerd rejette `redirect: "error"` avant l’envoi ; ne pas remplacer ce réglage par des redirections suivies sur un appel authentifié. Voir la [documentation Fetch de Cloudflare](https://developers.cloudflare.com/workers/runtime-apis/fetch/).
- `AI_GATEWAY_DISCOVERY=cloudflare` charge toutes les pages du catalogue unifié du compte et de l’inventaire Workers AI. La lecture nécessite le droit **Workers AI Read** sur le compte. Le Worker met la liste en mémoire 15 min et indique un cache ancien ou une découverte indisponible ; une liste partielle due à un échec de pagination n’est pas présentée comme complète.
- `AI_GATEWAY_MODELS` : éventuelles entrées manuelles avec `id`, `label`, `description`, `upstream`, `tokenParameter` (`max_tokens` ou `max_completion_tokens`), `tokenCap` et `enabled` (faux par défaut). Elles restent prioritaires sur le même identifiant fournisseur. On peut y ajouter un alias privé ou désactiver un modèle précis. Si Gateway, jeton ou mode explicite manquent, tous les modèles restent bloqués. Exemple de forme uniquement, pas de modèle HWS présumé :

```json
[{"id":"edition-rapide","label":"Édition rapide","description":"Réécriture de textes","upstream":"provider/model-id","tokenParameter":"max_tokens","tokenCap":512,"enabled":false}]
```

Le catalogue montre aussi les modèles spécialisés (image, audio, vidéo, embeddings, etc.), mais n’essaie pas de les appeler depuis le chat. Les modèles texte découverts sont routés via [l’API Cloudflare](https://developers.cloudflare.com/ai-gateway/usage/rest-api/) dans le format déclaré : Chat Completions, Responses, Anthropic Messages ou le schéma Workers AI si celui-ci accepte les messages. Les alias manuels conservent le transport Gateway unifié déjà configuré. Une ligne compatible ne garantit pas un crédit ou une autorisation d’inférence ; aucune génération n’est lancée par la découverte ou la sélection. Les alias et routes privés qui ne sont pas exposés par les deux inventaires doivent être configurés manuellement.

Le mode `gateway-local` ne peut pas ouvrir l’application sur Internet. Vérifier erreurs fournisseur, timeout, plafonds, cache/log, rétention, bascule dans un chat et compatibilité du format de sortie sur le vrai compte.

### Capacités du composeur, par modèle exact

- `reasoningEfforts` (facultatif) : renseigner **uniquement les valeurs de `reasoning_effort` attestées pour l’ID exact** et compatibles avec le chemin [Chat Completions du Gateway](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/). Ce ne sont pas les valeurs globales du SDK, ni celles d’un modèle au nom voisin. Le registre serveur reconnaît l’ensemble documenté pour `openai/gpt-6.3-astra` et le filtre si l’entrée le restreint ; `none` est refusé pour `openai/gpt-6.2-sol` et `openai/gpt-6.2-astra`. Voir la [documentation de raisonnement OpenAI](https://developers.openai.com/api/docs/guides/reasoning). Pour tout autre modèle sans métadonnées explicites, le sélecteur est absent ; la valeur fournisseur reste intacte. Une sélection est revérifiée côté serveur puis transmise sans traduction sous `reasoning_effort`. Les profils de vitesse (Fast, Ultrafast) ne sont pas déduits du nom.
- `vision: true` autorise les images et captures (`image_url`) seulement si l’alias les accepte. `pdf: true` autorise le [PDF natif Chat Completions](https://developers.openai.com/api/docs/guides/file-inputs) (`file.file_data`) : valider cette forme sur **le fournisseur et le Gateway HWS**, sans l’activer par défaut. Le texte UTF‑8 est envoyé comme contexte texte. `build: false` exclut Build et la création de sites, mais peut laisser Plan et Texte disponibles. `buildTokenCap` peut relever le plafond pour Build, Plan et les réécritures avec effort explicite à condition de respecter le plafond du fournisseur.
- Recette avant ouverture : tester un texte non sensible, une image et un PDF de test sur chaque profil concerné ; vérifier le retour du modèle, l’effort effectivement accepté, la limite de sortie et la politique de rétention. Le Worker demande au Gateway de désactiver collecte et cache pour les requêtes de l’agent ; cela ne constitue pas une garantie sur la rétention du fournisseur. Ne pas envoyer de contenu réel tant que ce contrôle n’est pas fait.
- Le 15 décembre 2026, le modèle [`openai/gpt-6-luna`](https://developers.cloudflare.com/ai/models/openai/gpt-6-luna/) a répondu à un seul Plan réel, effort `low`, sur une instance locale et un brouillon fictif isolés. Les images sont documentées par le modèle mais non testées sur ce Gateway ; aucun PDF, Build réel ou déploiement n’a été lancé. Voir [QA.md](QA.md#connexion-ia-locale--15-décembre-2026).

### Lecteur de références web optionnel

- Inactif tant que le Worker n’a pas un secret `FIRECRAWL_API_KEY` **et** une liste `HWS_WEB_REFERENCE_HOSTS` d’hôtes publics exacts séparés par des virgules. Aucun besoin de communiquer la valeur dans un chat ni de la placer dans un `VITE_*`. N’autoriser que les domaines approuvés par l’opérateur ; une autre forme d’hôte (`www`, par exemple) s’autorise séparément si nécessaire. Pas de joker, IP, port, identifiant, fragment ou query string.
- Seules les adresses sélectionnées explicitement partent vers l’endpoint fixe `https://api.firecrawl.dev/v2/scrape`. Le Worker ne récupère pas directement une URL utilisateur, ne transmet pas le brouillon ni les identifiants du Gateway au lecteur, ne suit pas les redirections de l’API et rejette toute URL finale rapportée hors liste. La navigation publique et ses protections réseau restent celles du fournisseur. Demande de contenu principal + branding, sans cache enregistré par cette requête, trois pages maximum et 18 s par appel. Cela ne promet ni rétention nulle chez le fournisseur ni gratuité : une lecture externe peut être facturée même si aucun crédit HWS n’est finalement consommé.
- Recette avec fixtures et réponse du lecteur simulée validée ; pas d’activation ni de smoke test avec un secret réel pendant cette intervention. Avant ouverture, vérifier le retour `metadata.url` / `statusCode`, les formats autorisés du compte, les quotas et le coût, et le traitement des pages qui refusent la lecture. Tester un Plan fictif sans donnée client avant tout usage réel.

## Checklist pilote

L’adaptateur de préproduction (`src/edge/runtime.ts`) est **désactivé par défaut**. Avant l’activation, faire correspondre le contrat au service existant : binding Cloudflare `HWS_AUTH`, `GET https://hws-auth.internal/session` reçoit le cookie de session et renvoie une identité opaque `{ "workspaceId": "…", "role": "owner" | "editor" | "viewer" }`, ou `401/403`. Le service doit valider l’expiration, la révocation et l’appartenance à l’espace ; le logiciel ne considère jamais un identifiant envoyé par le navigateur comme une preuve de droits.

Configurer `HWS_RUNTIME=authenticated`, `HWS_STUDIO_ORIGIN` et `HWS_PUBLIC_ORIGIN` en HTTPS sur deux hôtes distincts, sans `DEMO_MODE`. Les mutations API exigent l’origine exacte du Studio. Le mode de diffusion ne sert pas les routes de l’éditeur ni ses API ; les sites y sont servis sous `/s/<id>/`, en `noindex` pour le pilote. Cette séparation logique tourne encore dans un seul Worker ; prévoyez un déploiement Worker de diffusion dédié et le registre des hôtes avant un lancement multi-domaines.

1. Obtenir l’URL du dépôt HWS et la branche voulue ; domaines séparés pour le Studio et les sites, et noms/alias des premiers modèles. Confirmer ensuite les bindings accessibles et les budgets/quota HWS en staging.
2. Ajouter registre des sites/hosts, Worker public distinct, politique de rétention des médias et alertes. Raccorder les deux buckets, la file de publication et la DLQ à des ressources **staging dédiées**, et vérifier purification serveur des médias, échecs, reprise, limites et droits. En staging, garder le noindex et protéger les accès.
3. Brancher le **service d’authentification existant**, sans le réimplémenter. Vérifier session, rôles, révocation, isolations des médias/brouillons/sites, secrets et fournisseurs avant l’ouverture Internet.
4. Connecter le dépôt à **Workers Builds**, une cible et des bindings séparés par environnement, `npm ci`, `npm run check`, tests browser dans la CI, `npm run build` produisant `dist` pour les assets. Valider build depuis commit, configuration de la branche et déploiement automatique à partir d’un changement autorisé. Pas de déploiement manuel présenté comme Git connecté.
5. Valider HTTPS/DNS et certificat wildcard ou hostname client ; tests navigateur en staging et charge ; définir les SLO et le runbook de rollback, puis vérifier les sites live, `sitemap.xml`, `robots.txt`, et canoniques sur leur domaine final.

URL publique, commit, branch, configuration Cloudflare, preuves Git, métriques terrain : **non disponibles à ce stade**.

## Raccordement de la facturation HWS

À configurer par l’opérateur. Ajouter dans le Worker de test puis de production `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET` comme secrets. `STRIPE_PRICES` associe `essential`, `studio`, `agency` à trois tarifs récurrents distincts et `credits` à un tarif ponctuel. Valider périodes, devises, TVA et comptes avant ouverture. Ne jamais ouvrir un accès live depuis Stripe test. Le coût en crédits d’une demande est indépendant et défini dans le catalogue IA.

- Créer la destination Stripe `/api/commerce/webhook` sur le domaine du **Studio**, version `2025-09-30.clover`. Événements : `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`, `invoice.paid`, `invoice.payment_failed`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`. Configurer aussi le portail client, les moyens de paiement et les règles de changement d’offre.
- Tester les vrais IDs et la facture dans le compte de test : retour avant webhook, répétition ou retard, expiration, reprise, achat/recharge et remboursement. Aucun de ces appels réels n’a été exécuté ici.
- Mesurer le débit du contrôle de diffusion par espace (pas de cache de droits par défaut), surveiller les erreurs de rapprochement et la rétention. Les tests locaux ne caractérisent pas la charge Cloudflare du flux commercial. Voir [BUSINESS](BUSINESS.md).
