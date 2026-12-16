# Création par IA — mode d’emploi et limites

**Parcours actuel : [Studio d’agents](AUTOMATION.md).** Les mécanismes ci-dessous (`site.json`, sections, moteur, lecture web HWS) décrivent l’ancien moteur et sa recette. Ils ne sont plus des actions IA utilisables sur les nouveaux **ni** sur les anciens projets en fonctionnement normal. Un ancien brouillon demeure lisible et distinct des fichiers de l’agent ; la consigne complète, URL comprise, est envoyée uniquement au runtime connecté, qui décide de l’emploi des outils.

Le projet ne commence plus par un gabarit ni par un site vierge public. **Créer un site** demande un nom, un modèle IA actif et le prompt complet (30 à 10 000 caractères). L’opération est dédupliquée par espace et identifiant de création. Les anciens projets restent éditables. Les anciennes bases sont uniquement utilisées comme données de recette via un drapeau local réservé aux tests ; l’API normale refuse ce format de création.

## Suivre le build

Le Studio s’ouvre sur **Aperçu** et **Code**, avec l’arborescence accessible dans Code. Il montre l’état réel : attente, génération, validation, résultat ou échec. L’alarme du Durable Object continue en arrière-plan indépendamment de l’onglet. Une sortie invalide ne laisse pas de demi-site ; on conserve le projet pour une relance explicite. Pas de fausse publication, de fichiers ou d’aperçu substitués pendant l’attente.

La première révision est un document produit par le modèle et validé par le moteur HWS : thème, typographie, pages, routes, textes FR/EN, sections, cartes/FAQ et liens internes. Les identifiants sont attribués par le système. Le rendu SSR existant génère les pages et Code montre les fichiers issus du résultat (`site.json`, `pages/*.json`, HTML consultable). Pas d’exécution de JS/React arbitraire ni de génération d’images dans ce build actuellement.

## Modifier depuis l’aperçu

1. **Sélectionner et modifier** sélectionne un bloc réel et ouvre son inspecteur. Les changements restent dans le brouillon jusqu’à l’enregistrement.
2. **Capturer l’aperçu pour l’agent** (caméra) ou **Capturer une zone pour l’IA** active le tracé sur l’en-tête, les sections et le pied de page. Cliquez ou touchez un élément pour le cadrer, tracez une zone, ou utilisez le sélecteur **Élément à capturer** (y compris **Page entière**). Au toucher, le défilement reste possible avant d’activer le tracé précis. Le JPEG rejoint le composeur sans envoi et peut être vérifié dans l’aperçu joint. La capture est liée à la révision, la page, la langue et les régions touchées ; après sauvegarde, refaites-la.
3. Choisissez un modèle compatible avec les images. En **Plan**, la capture sert d’analyse ; en **Build**, seules les zones capturées peuvent changer. Les styles de l’en-tête et du pied de page sont partagés par le site ; leurs textes sont localisés. Navigation, attribution HWS et lien de préférences sont conservés. **Examiner les changements**, **Appliquer au brouillon** et **Publier** sont des actions séparées.

### Composeur de l’agent

**Action du Studio** et **Variante du modèle** sont distinctes : HWS exécute les workflows ci-dessous. Le Gateway ne fournit pas les modes d’un agent OpenCode. Si le modèle choisi ne peut pas préparer de lot, Build n’est pas proposé et l’interface sélectionne Plan sans changer de modèle. Les variantes n’apparaissent que si elles sont déclarées pour ce modèle ; **Par défaut** n’envoie aucun effort de raisonnement explicite.

| Action HWS | Résultat et limites |
| --- | --- |
| **Texte** | Réécriture d’un champ explicitement choisi dans l’inspecteur (via **Assistant IA** ou **Réécrire le passage sélectionné**), sans application automatique. **Revenir au champ entier** conserve le champ et retire le surlignage. |
| **Plan** | Analyse du projet entier, ou des fichiers/régions explicitement ciblés. Ne modifie rien. Un plan de projet récent peut servir de contexte au Build dans le même fil. |
| **Build** | Lot de projet à examiner par défaut : pages FR/EN, document du site et arborescence. **Périmètre**, **Code → Mentionner dans le chat**, ou une capture permettent de restreindre le lot. Les sources auxiliaires ne sont pas exécutées. Pour une création seule, indiquez de nouveaux chemins. |

L’agent voit l’inventaire complet, mais ne peut réécrire un fichier existant que si sa source entière est incluse. Le contexte de sources est borné à 40 ko ; sur un gros site, ciblez explicitement les fichiers nécessaires. Le brief privé n’est pas transmis automatiquement.

Le type de section est défini par le moteur de rendu, pas par le modèle : `hero`, `story`, `image`, `cards`, `faq` ou `callout`. Le contrat Build explique ces types au modèle pour les fichiers du site. Si le résultat reste invalide, le diagnostic identifie la page et la section ; aucun lot n’est créé et la consigne reste dans le terminal. Aucune relance fournisseur n’est automatique.

Choisissez le modèle puis, s’il en offre, une variante. **Par défaut** n’ajoute aucun paramètre : le fournisseur choisit sa valeur. Les modèles inactifs ou incompatibles avec Build ne sont pas utilisables dans ce mode. L’envoi est explicite (bouton ou `Ctrl/⌘ + Entrée`) et la reprise d’une même demande n’ajoute ni seconde proposition ni second débit si son résultat a déjà été enregistré.

Le trombone, le glisser-déposer et le collage acceptent jusqu’à **4 pièces jointes** : texte UTF‑8 (24 ko par fichier, 48 ko au total), PNG/JPEG/WebP (5 Mo avant optimisation locale), et PDF (1,08 Mo) sur un modèle qui l’annonce. Le corps d’une demande est borné à 2,65 Mo. Les pièces jointes servent de références : elles ne publient pas d’image et ne deviennent pas automatiquement des fichiers du projet. Le contenu brut est préparé en mémoire dans l’onglet et transmis seulement à l’envoi ; le rechargement retire les pièces non envoyées. L’historique enregistre les noms des pièces, le message et la réponse, pas les octets des pièces. Le fournisseur peut citer leur contenu dans sa réponse ; n’y placez pas de secrets.

Dans le tableau de bord, **Aperçu** montre le brouillon enregistré, même si une révision différente est déjà en ligne. La carte n’affiche pas d’aperçu substitué tant que le build n’est pas prêt ; **Modifier le site** ouvre l’éditeur et permet de suivre ou de relancer le build.

## Références web explicites

Dans **Créer un site** ou **Plan/Build**, une URL présente dans la consigne doit être qualifiée : **Consulter les pages** ou **Simple lien**. Le second choix ne déclenche aucune lecture. Le premier permet de confirmer jusqu’à trois pages HTTPS exactes, une par ligne ; on peut aussi les ajouter sans mettre l’URL dans la consigne. Coller une URL ou ouvrir le menu ne déclenche aucun appel. Le périmètre du projet, des fichiers ou de la capture ne change pas pour autant.

Après l’envoi, le lecteur prépare des extraits de contenu (4 200 caractères par page) et des indices de polices et de couleurs lorsqu’ils sont fournis. Les données distantes sont distinguées des instructions ; aucun HTML, média, CSS/JS distant ni page supplémentaire n’est importé ou exécuté par le Studio. Les titres et URL des pages lues restent visibles dans la conversation ou la première génération. Le résultat n’est pas une validation visuelle, une preuve que tout le site a été lu, ni une vérification de droits. Pour comparer la composition, joindre une capture autorisée à un modèle compatible.

Une page illisible, non autorisée ou un lecteur non configuré bloque l’appel au modèle : pas de proposition générique ni de débit HWS consommé. Le terminal conserve la consigne et le choix dans l’onglet après erreur, sans persister les extraits bruts. Le mode Texte ne consulte pas le web. Le prestataire et les domaines exacts sont configurés côté Worker, voir [DEPLOYMENT.md](DEPLOYMENT.md#lecteur-de-références-web-optionnel).

Un site monopage utilise une page par langue, avec jusqu’à seize sections validées. `anchor` crée un fragment stable ; `menu` ajoute ses libellés FR/EN au menu, et une cible `section` doit pointer vers un volet de la page courante. Le profil `magazine` charge Montserrat et Cormorant Garamond, sans importer de police depuis le site de référence. Les couvertures éditoriales, logos et cartes illustrées passent par le rendu partagé ; aucun fichier CSS/JS auxiliaire n’est exécuté par le site.

## Activer un fournisseur réel

Configurer le chemin Gateway existant dans [DEPLOYMENT.md](DEPLOYMENT.md). Pour chaque entrée `AI_GATEWAY_MODELS`, `enabled: true` ouvre l’alias, `build: false` l’exclut de la création ; pour la capture, `vision: true` n’est à mettre que si le modèle reçoit effectivement des images au format compatible. `buildTokenCap` (8 192 par défaut) règle la génération et la retouche. Tester le premier site du modèle réel en recette avant le lancement, en particulier les capacités de sortie, le multilingue, la durée, le coût et le multimodal.

Sans modèle actif, on peut saisir un prompt dans le formulaire, mais le serveur refuse de créer un site de substitution. Les tests utilisent une recette locale clairement identifiée ; aucun fournisseur réel ni Cloudflare HWS n’a été appelé pour ces tests.
