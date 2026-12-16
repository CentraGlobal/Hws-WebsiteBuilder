# HWS Studio — règles commerciales et parité de lancement

## Référence publique

- [Hostinger : essai gratuit](https://www.hostinger.com/support/11131062-hostinger-ai-builder-how-to-try-it-for-free/) : 7 jours, un seul projet d’essai, aperçu privé, 250 crédits en mode agentique. Pas de publication à l’essai.
- [Hostinger : hébergement requis](https://www.hostinger.com/support/hostinger-ai-builder-hosting-requirements/) : hébergement éligible actif pour le projet publié ; il devient indisponible à expiration.
- [Hostinger : crédits et recharges](https://www.hostinger.com/support/11136677-hostinger-ai-builder-agentic-mode-ai-credits/) : portefeuille partagé, crédits selon l’usage, dotation de bienvenue plutôt que renouvellement automatique pour les nouveaux abonnements documentés, recharges à durée limitée. Hostinger documente aussi des corrections gratuites liées à son agent de diagnostic.

Ces sources documentent des parcours, pas la tarification interne, l’algorithme de consommation, les réglages de facturation ou la topologie de Hostinger. HWS Studio n’est pas une copie de tout son catalogue. Les montants publics de Hostinger ne sont pas repris.

| Parcours | Règle HWS implémentée |
|---|---|
| Essai | À la première ouverture de l’espace : 7 jours, un projet (archives comprises), contenu et aperçu privés, 250 crédits. Aucun second projet ni publication à l’essai côté API. Les brouillons restent consultables après expiration. |
| Abonnement | Essentiel 3 projets, Studio 12, Agence 24. Crédits de bienvenue 250/500/1 000, une fois par espace. Ces limites sont des règles HWS, pas des limites Hostinger. Stripe présente le montant, la devise et les taxes avant confirmation. |
| Activation | Checkout hébergé et portail réservé au propriétaire ; webhook signé, séparation test/live et relecture de l’abonnement auprès de Stripe. La page de retour n’accorde aucun droit. |
| Crédit IA | Solde partagé par espace, coût entier configurable par modèle (`credits`, 1 si omis). Réservation avant l’appel modèle, confirmation après stockage de la réponse ou restitution en cas d’échec connu. Même réponse rejouée sans second débit. Aucun appel ni débit si l’IA est désactivée. HWS n’utilise pas le calcul au token ou les corrections gratuites de Hostinger. |
| Recharge | HWS : 500 crédits, 90 jours. Validation du paiement, du client et du tarif, déduplication par PaymentIntent, consommation du lot qui expire d’abord. Remboursement/contestation : retrait du solde restant du lot ; dette éventuelle et réconciliation comptable à définir. |
| Diffusion | Rattachement interne de la version au compte et interdiction de diffusion si son hébergement n’est plus actif ou que le droit n’est pas vérifiable. Artefacts conservés pour la reprise. |

Sur mobile, **Offre et crédits** commence par l’état de l’accès et le solde, puis présente les plans et la consommation. Les offres s’empilent en une colonne. **Publier** explique le verrou à l’essai et renvoie vers l’offre, sans adresse publique trompeuse. Sans Stripe, aucun bouton d’achat ni succès fictif.

**Reste à livrer avant l’ouverture** : recette sur le compte Stripe HWS, auth existante et Cloudflare avec le dépôt et les domaines cibles, grille tarifaire et politique de rétention validées. Les tests actuels n’ont fait aucun paiement réel. L’opérateur HWS configure ces services, pas le client du Studio. Les modèles peuvent rester désactivés pendant cette recette. La parité intégrale n’est pas atteinte : génération d’applications à partir d’un brief, diagnostics automatiques de construction, domaines personnalisés en libre-service et autres produits Hostinger ne sont pas livrés ici. Voir [QA](QA.md) et [raccordement](DEPLOYMENT.md).
