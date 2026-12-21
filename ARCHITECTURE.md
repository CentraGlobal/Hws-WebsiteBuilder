# Architecture du SaaS HWS

**Règle métier actuelle : [espace d’agents](AUTOMATION.md).** Un nouveau projet relève du runtime isolé ; il ne reçoit pas un document ou un site produit par HWS. Les sections qui suivent « Décision principale » concernent le parcours historique.

## Phase 3 — cible native de préproduction

Studio authentifié → `StudioAgent` privé → `CloudProject` par espace et site. SQLite de Durable Object conserve le travail hors des conteneurs ; D1 reçoit les conversations, R2 les médias et versions. `BuildContainer` lance le kit hors ligne. Le Worker d’aperçu séparé n’a accès qu’au rendu. Aucun serveur permanent sur le poste ou un VPS. [Configuration et validations encore requises](CLOUDFLARE.md).

## AI Builder — périmètre validé en phase 1

| Responsabilité | Composant | Limite |
|---|---|---|
| Interface et requêtes privées | `src/app` → `src/site` | Ni import du moteur, ni accès direct à SQLite. Le navigateur n’est pas la référence des droits. |
| Contrats communs | `src/site` | Ne dépendent ni de l’interface, ni des services du Worker ou du moteur. |
| Contrôle et routage | `src/edge/index.ts` → `ProjectDirectory` → `AgentRuntime` | L’espace et le site sont résolus côté serveur. Les conditions d’accès en mode hébergé restent à valider avec de vraies sessions. |
| Exécution et persistance locales | `runner/local-agent.mjs` → `runner/runtime-store.mjs` | Un propriétaire local par fichier SQLite. Les actions concurrentes restent contrôlées par projet. Aucun rejeu implicite après interruption. |
| Construction isolée | `runner/isolated.mjs` → `runner/sandbox` | Seul le contrôleur appelle Docker. Les modules internes du conteneur ne doivent pas importer le reste du dépôt. |
| Versions | `runner/artifacts.mjs` → `src/edge/hosting.ts` | Version privée enregistrée avant publication explicite. Le nouveau parcours ne passe pas par la file de publication historique. |

`npm run check` exécute TypeScript puis `scripts/check-boundaries.mjs`. Ce contrôle inspecte les imports directs déclarés dans les couches listées ; il ne certifie ni les dépendances transitives ni l’isolation réelle d’un environnement hébergé. Les tests d’intégration contrôlent les chemins exécutés. Les indispensables de production figurent dans [CLOUDFLARE.md](CLOUDFLARE.md).

## Parcours historique

## Décision principale

Séparer le **plan d’édition** (identité, accès, brouillons et chat) du **plan de lecture public** (versions publiées immuables). Publier un site client revient à compiler et activer un nouvel instantané sur le Cloudflare HWS, pas à reconstruire le SaaS ni à créer un projet Pages par client. Le HTML est produit une fois à la publication, non à chaque visite. Une panne d’un fournisseur IA ne doit ni couper l’éditeur manuel ni affecter les sites déjà publiés.

## Où sont stockés les sites et les conversations ?

| Contenu | Stockage de l’application |
|---|---|
| Conversation envoyée et réponse, métadonnées des pièces jointes, propositions Build | SQLite dans le Durable Object `Workspace` du projet. L’index `ProjectDirectory` isole les projets par espace. 16 conversations maximum par projet, 40 tours par conversation ; les propositions sont bornées séparément. |
| Site en cours, pages, fichiers texte et arborescence, historique | Même `Workspace`, en révisions transactionnelles. Le document `site.json` pilote le rendu, les pages sont exposées sous `pages/`; les sources auxiliaires peuvent former des dossiers sans être exécutées dans le Studio. |
| Photos importées et variantes WebP | Bucket R2 privé `DRAFT_FILES`, avec des clés séparées par projet. |
| Site mis en ligne | Bucket R2 `PUBLIC_FILES` : instantanés HTML/ressources par version et pointeur d’activation. Le Worker public sert l’instantané, jamais le brouillon. |
| Texte non envoyé, préférences par conversation et pièces jointes en cours | Texte et réglages dans le navigateur (`localStorage`). Les octets des captures/pièces jointes sont retenus en mémoire dans l’onglet, pas enregistrés automatiquement dans l’historique. S’ils sont envoyés, le fournisseur les reçoit avec la demande ; une réponse peut les citer. |

Sur l’instance locale `npm run dev:trial` (port 8790), les Durable Objects et les buckets sont **émulés sur la machine** dans `hws-site-builder/.wrangler/trial/` ; un redémarrage avec ce même dossier conserve les données. Les buckets et objets Cloudflare de production ne sont pas provisionnés par ce mode. Le dépôt Git futur versionnera l’application, pas les projets clients ni les conversations.

**Terminal projet.** Plan et Build utilisent le document et l’inventaire de toutes les pages et de l’arborescence, indépendamment de la page à l’écran. Le contenu brut des fichiers est borné ; un fichier connu mais non transmis en entier ne peut pas être réécrit sans ciblage explicite. La capture limite l’intervention aux régions désignées et à la révision enregistrée. Les changements restent des propositions jusqu’à validation ; publier est une action séparée.

| Flux | Présent dans la tranche locale | Cible de production |
|---|---|---|
| Édition | React/Vite, schéma TS/Zod versionné, sélection par identifiant, mise à jour à la révision attendue. Un Durable Object SQLite d’index par espace et un objet distinct par projet. Index des sites/archives local et initialisation idempotente des projets. | Worker Studio + Workers Static Assets ; catalogue paginé, organisations/rôles et recherche indexée dans D1 ou projection équivalente ; Durable Objects **par projet**. En évolution : patches fins, autosave, historique et collaboration par projet ; pas de verrou global. |
| Modèles IA | Chat par projet ; jusqu’à 16 conversations et 40 tours conservés par conversation. Cible de texte exacte, aperçu avant/après et application manuelle. Adaptateur AI Gateway, **inactif par défaut** et sans substitut hors des tests automatisés. Les brouillons non envoyés sont stockés localement par projet/conversation. | Modèles activés par HWS et capacités validées fournisseur par fournisseur ; budget tokens/temps et débit par organisation, utilisateur et modèle ; plafonds globaux en amont. Délai/429 et nouvelle tentative explicite, pas de bascule silencieuse. Rétention/effacement à fixer avec HWS. |
| Médias | Deux buckets R2 émulés, médiathèque privée par projet, encodage WebP navigateur sans métadonnées source, variantes 480/960/≤1600 selon la taille, signatures/dimensions/limites contrôlées côté Worker et fichiers servis par version avec `srcset`. Les imports hérités restent lisibles. | Quarantaine, upload signé et court, validation par décodage côté serveur pour les clients API, quotas physiques et TTL des orphelins, domaine média/public séparé. Aucun SVG utilisateur ni JavaScript client arbitraire dans la version standard. |
| Publication | POST `202`, état durable et file **Cloudflare Queues émulée**. Attente avec reprise après reload. Génération FR/EN, validation des médias et activation R2 conditionnelle par ETag. La version visible reste intacte pendant un échec. La mise hors ligne écrit un marqueur dans l’objet actif ; la republication garde l’adresse. | Tester Queues et DLQ sur le compte HWS ; séparer le worker de compilation si la charge l’impose, ajouter rétention et réconciliation des échecs, historique et rollback. Introduire une séquence d’activations indépendante de la révision du document pour le rollback. |
| Diffusion | Le même Worker sert les instantanés R2 sous `/s/<id>/`, sans appeler le Durable Object de l’éditeur. Démo non indexable, aucun cache HTML partagé. | Un second Worker public distinct et CDN ; route wildcard sur une **zone dédiée** si possible, certifiée pour la profondeur des sous-domaines. D1 tient la correspondance unique hôte/site ; cache de résolution borné, et Worker sert les artefacts versionnés R2. Domaines clients via Cloudflare for SaaS (validation DNS + TLS avant activation), pas un Custom Domain Workers par slug. |
| Observabilité | Journal structuré échantillonné `hws_builder_request` (classe de route, statut, durée) ; pas de contenu, clé, cookie ou identité dans cet événement. | Métriques non échantillonnées pour SLIs via Analytics Engine ou export OpenTelemetry, logs et traces échantillonnés, dashboards et alertes. Vérifier politiques de journaux à tous les étages, y compris Gateway et fournisseurs. |

### Isolation et sécurité

- Pour le pilote authentifié, séparer projets, rôles et accès aux bucket/DO par type de Worker. Les Workers publics n’ont ni droit sur les brouillons ni jeton IA. L’identifiant public n’est jamais un secret d’édition. Les autorisations se vérifient sur toute opération qui reçoit un identifiant ; `tenantId` dérive du principal authentifié, jamais d’un champ client seul.
- Le navigateur ne reçoit que l’alias, le libellé et la description du modèle. Le jeton est un secret Worker et les identifiants amont sont résolus côté serveur. Pas de clé à demander à l’utilisateur. Entrées et sorties IA sont du texte, rendues comme texte, avec zone, longueur et version bornées ; la suggestion n’exécute pas d’action ni d’appel d’outil. Les données envoyées et leur rétention devront être approuvées avant activation cliente.
- Dès qu’un tour a été enregistré, la relance du même identifiant et de la même demande retourne le tour conservé au lieu de renvoyer au fournisseur. Un arrêt après réponse fournisseur mais avant enregistrement n’est pas « exactement une fois » ; la déduplication et les budgets fournisseur doivent tenir compte de cette fenêtre. Aucun retry automatique d’une consigne.
- Le runtime est fermé par défaut : mode local loopback ou mode HWS explicite avec vérification du binding d’identité, des deux origines HTTPS et du rôle. Le contrat du service existant reste à confirmer et à brancher ; ne pas ouvrir le Studio sur Internet avant les tests réels d’accès, de révocation et de séparation inter-comptes.
- Les révisions sont bornées et transactionnelles dans l’objet du projet : conserver jusqu’à 12 révisions, et restaurer un instantané comme **nouvelle** révision sous contrôle optimiste. Une restauration ne change ni l’URL ni le pointeur du site publié.
- Pour la diffusion, normaliser SNI/host côté plateforme, refuser les hôtes inconnus et ne pas utiliser un `Host` non validé pour les liens canoniques. Clé de cache `(host, chemin, release, variante)` ; pas de cache partagé pour API/drafts et pas de mélange d’hôtes. La tête R2 est cohérente par objet ; TTL et purge des alias mutables définissent le délai de visibilité, à mesurer. Les sites publiés doivent continuer à servir sous charge IA, DB ou upload dégradée.
- Le tableau de bord local synthétise jusqu’à 24 projets en lots de quatre, avec dégradation par carte ; ne pas garder ce fan-out pour un espace agence à fort volume. Une projection indexée paginée et l’autorisation par organisation précèdent l’élargissement des limites.
- Code client arbitraire : à évaluer ultérieurement avec une frontière distincte, éventuellement Workers for Platforms ; hors de ce produit local. Galerie de modèles complets, reprise multi-appareil, domaines et monétisation doivent avoir leurs propres jalons.

### Fiabilité de la publication

La file transporte uniquement les identifiants internes de l’objet et de la tâche, pas le contenu. Le brouillon immuable pris à la révision demandée et l’alarme d’envoi sont enregistrés ensemble. L’alarme relance un envoi sans retour terminal avec un plafond ; le consommateur valide l’enveloppe, limite la concurrence et tolère la livraison répétée. Le pointeur R2 n’est activé qu’après écriture des artefacts. Pour un arrêt entre activation et statut, la tête R2 permet au traitement de reconnaître la réussite. Ces mécanismes n’ont pas encore été éprouvés par des pannes injectées sur l’edge ni par une saturation de plus de 90 secondes. Configurer alerte sur l’âge, rétention de la DLQ et purge des artefacts inactifs avant le pilote. Le navigateur vérifie l’état sans bloquer les autres actions ; un poll en erreur ne vaut pas échec de publication.

Archiver verrouille l’accès à l’éditeur d’un projet et ne change pas son adresse publiée. Hors ligne, les requêtes adressées au Worker retournent 404 ; cela ne peut pas effacer des fichiers déjà enregistrés ou conservés par le navigateur d’un visiteur. Les changements d’adresses des pages s’appliquent à la prochaine version : la mise en place de redirections permanentes automatiques est un besoin de production restant.

## Charge et critères avant ouverture

**Hypothèse de dimensionnement à confirmer avec HWS**, pas une mesure : 5 000 comptes actifs, 1 000 sessions d’édition actives au pic, une sauvegarde toutes les 20 s (~50 écritures/s réparties), 0,5 requête IA par minute et par session (~8,3/s, soit ~125 requêtes en vol à 15 s), 1000 lectures publiques/s et un seul tenant « chaud » testé séparément. Mesurer le trafic et les limites/coûts exacts du plan HWS avant d’accepter ces cibles.

| SLI de staging | Cible proposée / décision |
|---|---|
| Lecture publique, cache chaud | p95 TTFB ≤ 250 ms depuis les régions représentatives ; succès ≥ 99,9 % sur fenêtre convenable ; suivre aussi le p95 cache froid et le taux de hit. |
| Enregistrement API | p95 ≤ 350 ms par région, erreurs techniques < 0,5 % ; conflits métier `409` comptés séparément. |
| Publication | p95 mise en file ≤ 500 ms, p95 visibilité ≤ 60 s pour la taille de pilote ; zéro activation partielle ; suivre âge de file, retries et DLQ. |
| IA | Suivre disponibilité et p50/p95 par modèle, TTFB, temps total, saturation et coût/tenant ; limiter la concurrence pour préserver le reste du produit. Les SLO par modèle sont à définir avec les fournisseurs réels. |
| Navigateur | LCP ≤ 2,5 s, CLS ≤ 0,10 ; INP terrain p75 ≤ 200 ms si volume suffisant. Les chiffres locaux ne valident pas ces cibles. |

Ramp-up par paliers (100 → 500 → 1 000 sessions actives), charge mixte édition/publication/visites, pic public indépendant, tenant concentré, soak 60 min, quotas dépassés, panne Gateway, interruption de file, purge et restauration. Prévoir garde-fous coût/quotas et données synthétiques ; snapshot des résultats p50/p95/p99, taux d’erreur et coût/1 000 tâches. Ne diriger ces essais que vers le staging autorisé. Faire échouer la mise en prod si un seuil important échoue, au lieu de présumer un « équilibrage parfait ».

## Documentation de référence

- [Workers : routes](https://developers.cloudflare.com/workers/configuration/routing/routes/) et [limites](https://developers.cloudflare.com/workers/platform/limits/), [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) (pas de wildcard), [Cloudflare for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/) et [limites Pages](https://developers.cloudflare.com/pages/platform/limits/) (ne pas partir sur un projet Pages par site).
- [Limites Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/), [cohérence R2](https://developers.cloudflare.com/r2/reference/consistency/), [configuration Queues](https://developers.cloudflare.com/queues/configuration/configure-queues/), [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/).
- [AI Gateway Unified API](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/) et [en-têtes](https://developers.cloudflare.com/ai-gateway/glossary/).
