# Zapstick

Un atelier personnel pour collectionner des médias et créer des stickers WhatsApp. Interface mobile disponible en français, anglais, portugais brésilien, espagnol, allemand, chinois simplifié, japonais et russe.

## Démarrer

Node.js 22.13+ est requis.

```sh
npm ci
npm run dev
```

La version de production se construit avec `npm run build`. `npm start` lance le serveur Node.js standalone complet sur le port 3000. Le `Dockerfile` est prêt pour Coolify : voir [le guide de déploiement](docs/DEPLOYMENT.md).

## Fonctionnalités

- Éditeur mobile à hauteur d’écran : aperçu permanent et agrandissable, réglages seuls défilants, rail d’outils compact sous les réglages et action de création toujours accessible. Navigation au clavier et adaptation au clavier logiciel.
- Interface conçue pour le mobile : atelier interactif sur un seul écran, outils intégrés, identité vert pâle, logo sticker et interactions tactiles.
- Thèmes clair, sombre et système ; huit langues avec URL propre, sélecteur de langue avec drapeaux dans le header, choix mémorisés et document traduit.
- Accessibilité : navigation au clavier, commandes alternatives aux gestes, focus visible, contraste et mode de réduction des animations.
- Confidentialité et mentions légales de Clairdev, export et effacement local de la collection et des préférences.
- Métadonnées de partage Open Graph/Twitter, image de partage, URL canoniques, hreflang, sitemap et indexation activée explicitement pour un domaine public HTTPS.
- Collection persistante dans IndexedDB, favoris, recherche et filtres. Collections de rangement personnalisées, sélection et déplacement groupés, renommage et suppression annulable sans perte de médias.
- Glisser-déposer des stickers entre collections, ordre manuel des stickers et des collections, poignées tactiles et navigation au clavier. Le rangement et l’ordre sont inclus dans les sauvegardes ; les anciennes sauvegardes restent compatibles. Import multiple de fichiers depuis la collection ou par dépôt de fichiers.
- Icône de partage dans le header, à gauche de la langue : partage natif, copie du lien ou lien sélectionnable. Carte d’import animée brièvement, avec respect de la réduction des animations.
- Cadrage direct sur l’aperçu : un doigt déplace, deux doigts zooment et inclinent autour du point pincé, la molette zoome sur le curseur et un double appui alterne entre entier et rempli. Zoom de 20 à 2 000 %, inclinaison libre au degré près, repères magnétiques (centre, bords, angles droits). Chaque geste a son équivalent en bouton, curseur et clavier.
- Suppressions annulables pendant 12 secondes.
- Packs fixes ou animés : création, renommage, couleur, ajout/retrait et suppression sans perte des médias.
- Import local PNG/JPEG/WebP/GIF/MP4/WebM, jusqu’à 20 Mo.
- Accueil décoré de six mèmes animés, dont deux avec du son au toucher : chat au clavier et chien suspicieux. Animations muettes par défaut, une seule lecture sonore à la fois, pause et crédits accessibles. Les six GIF rejoignent une collection Mèmes une seule fois ; suppressions, sauvegardes restaurées et effacement sont respectés.
- Présentation de 30 secondes dans les huit langues du site : 23 plans rapides, typographie originale adaptée aux écritures, import X, stickers animés et démonstration des deux sons à la suite. Musique originale à 150 BPM abaissée pendant les exemples sonores, sous-titres optionnels désactivés par défaut. Lecture au clic sans chargement MP4 préalable ; pause hors vue ou à la navigation. La vidéo suit exactement la langue du site.
- Import des publications X publiques par FxTwitter API v2 ; liens directs de médias X, Giphy et Tenor.
- Bouton « Coller et importer » : lecture du presse-papiers au clic et import immédiat du lien. Nécessite HTTPS ou localhost et l’autorisation du navigateur ; le collage manuel reste disponible.
- Atelier avec aperçu animé, cadrage (déplacement, zoom jusqu’à 2 000 %, inclinaison libre) et choix du fond. Texte déplaçable avec trois polices, couleurs et fond ; jusqu’à huit émojis déplaçables et redimensionnables, depuis la grille ou le clavier du téléphone. Placement direct au doigt dans la vignette, sans devoir agrandir l’aperçu ni arrêter l’animation.
- Fond personnalisable avec présélections, roue teinte/saturation, luminosité et code hexadécimal. Bouton Recommencer contrasté pour vider le brouillon sans toucher à la collection.
- Outil Son pour les animations : deux blocs déplaçables, sélection de l’extrait sur sa forme d’onde avec deux poignées, écoute séparée de l’extrait. Le deuxième son se place automatiquement après le premier et suit ses ajustements. Sources vidéo, fichier audio, microphone (prise de 6 s, ou 8 ou 10 s avec un format plus long) ou lien HTTPS. Une corbeille visible retire chaque piste séparément. Le son original des vidéos est sélectionné automatiquement quand il est décodable ; un passage choisi explicitement reste indépendant de la découpe vidéo. Audio traité localement, conservé avec le sticker dans IndexedDB et les sauvegardes JSON.
- Export vidéo avec son en MP4 H.264/AAC, ou WebM VP8/Opus si ces encodeurs MP4 sont indisponibles. Aperçu du fichier produit ; les exports GIF/WebP restent silencieux. Une passerelle facultative permet de préparer une réception native sur WhatsApp, après association privée et validation sur téléphone ; elle reste désactivée par défaut.
- Barre de montage avec vignettes et poignées pour choisir l’extrait d’un GIF ou d’une vidéo ; sélection et aperçu au clavier également disponibles. Le mode fixe capture l’image choisie.
- Détourage des images fixes avec U²-Net-P, calculé sur l’appareil : chargement au clic, progression, annulation et rétablissement du fond original. Premier usage : environ 19 Mo de moteur et modèle ; qualité variable selon l’image. Voir [les détails et licences](docs/BACKGROUND_REMOVAL.md).
- WebP fixe en 512 × 512, 100 Ko maximum ; GIF/vidéo vers WebP animé, 500 Ko maximum, extrait de 6 secondes par défaut ; l’outil Animation propose 8 ou 10 secondes pour les sources qui le permettent (10 secondes est le maximum accepté par WhatsApp). Compression adaptée au poids, dans le navigateur : seule la zone qui change d’une image à l’autre est réencodée, les images identiques sont fusionnées, puis la cadence (12 à 5 images/s) et la qualité sont ajustées pour approcher la limite sans la dépasser. Un extrait de 8 ou 10 secondes est donc un peu moins fluide ou moins net qu’un extrait de 6. Sans marge transparente ajoutée par défaut.
- Sur Safari, donc sur tout navigateur d’iPhone ou d’iPad, le canevas ne sait pas produire de WebP : les images passent alors par libwebp en WebAssembly, dans un worker chargé à la demande depuis `/vendor/webp/1.5.0/`. `npm run prepare:webp-runtime`, exécuté avant `npm run dev` et le build, copie ces fichiers verrouillés et leurs licences vers `public`. Chrome, Edge et Firefox gardent leur encodeur et ne téléchargent rien.
- Export dédié Slack : bouton Optimiser pour Slack, aperçu en 128 × 128, recadrage des marges transparentes, choix Remplir le carré ou Tout conserver. PNG fixe ou GIF animé de moins de 128 Ko et 50 images maximum. Voir [le fonctionnement](docs/SLACK_EXPORT.md).
- Téléchargement galerie : WebP fixe ou vrai GIF animé ; WebP animé disponible en option. Export de sélection/pack en ZIP et sauvegarde/restauration de la collection en JSON.
- Encodage GIF local dans un worker, avec progression et annulation ; compatible avec les WebP animés déjà présents dans la collection.
- Galerie et packs vides au départ. Les exemples de la première version sont retirés automatiquement au chargement et à la restauration d’une sauvegarde, sans supprimer les médias importés.

## Données et limites

La collection reste disponible hors ligne dans chaque navigateur. La synchronisation facultative, sans compte, associe les appareils depuis les réglages : QR privé à usage unique, confirmation sur le téléphone, puis fusion et mises à jour bidirectionnelles des médias, sons, dossiers, packs, favoris et ordre. Les copies serveur sont chiffrées de bout en bout ; les clés restent sur les appareils. Le code de récupération est disponible sur l’appareil d’origine. Exporter aussi une sauvegarde avant de supprimer les données du navigateur. Voir [la configuration de synchronisation](docs/COLLECTION_SYNC.md). Les imports et les montages sont traités dans le navigateur ; la récupération des sons MyInstants utilise le relais temporaire décrit ci-dessous. Si la passerelle WhatsApp est activée, un appui volontaire transfère uniquement le sticker final et son mix sonore éventuel pendant dix minutes maximum ; la session du bot dispose d’un stockage privé distinct. Les liens X sont résolus directement auprès de FxTwitter, puis le média est téléchargé directement depuis son hébergeur, sans relais par Zapstick. Les téléchargements sont limités à des hôtes explicitement autorisés et à 20 Mo. Les restrictions CORS des hébergeurs peuvent empêcher un import ; utiliser alors un fichier local.

L’import X dépend d’un service tiers et du caractère public du post. Les pages Giphy/Tenor ne sont pas résolues : utiliser un lien direct vers leur média ou importer le fichier localement. Les médias animés X peuvent être servis en MP4.

Le détourage télécharge ses poids depuis Hugging Face et son CDN uniquement lorsque demandé ; aucune photo ne leur est envoyée. Le moteur est servi par Zapstick. Les poids sont mis en cache localement et ce cache est vidé avec les données de l’app. Un fond transparent seul conserve la transparence de la source sans lancer de détourage.

Pour la galerie Android, les animations sont téléchargées en GIF. Le WebP animé reste le format conservé dans la collection et peut être téléchargé séparément. Un fichier GIF garde plusieurs images dans le téléchargement ; WhatsApp peut l’envoyer comme GIF. La création d’un **sticker animé** depuis la galerie dépend de la version de WhatsApp et n’est pas garantie par Zapstick. Les images fixes peuvent être choisies via WhatsApp → Stickers → Créer. Les ZIP doivent être décompressés. Le parcours n’a pas été vérifié sur un téléphone réel ; les packs Zapstick contiennent jusqu’à 30 éléments du même type.

GIF, vidéo et WebP animé sont éditables avec aperçu, découpe, textes et émojis. Le détourage local traite aussi l’extrait animé choisi et permet de rétablir son fond avant de créer le sticker. Le navigateur doit prendre en charge l’encodage Canvas WebP et le décodage du format source.

Le son importé est limité à 5 Mio et 30 s ; la piste originale des vidéos est limitée à 30 s. Jusqu’à deux sources sont mixées localement, avec volume, extrait et décalage indépendants, sans allonger la sélection animée (6 s par défaut, 8 ou 10 s sur demande). Le microphone demande HTTPS ou localhost et une autorisation explicite au clic ; il est arrêté à la fin de la prise, à l’annulation, en quittant l’atelier ou en masquant la page. Aucun accès au microphone n’est déclenché à l’ouverture. Les navigateurs sans encodeurs compatibles conservent l’édition locale et les exports silencieux.

Un MP4 sonore est une vidéo ordinaire, avec un fond blanc pour les zones transparentes. Ce téléchargement ne garantit pas sa conversion en sticker sonore dans WhatsApp : aucun parcours natif n’a été validé sur Android. Les fichiers WebP et GIF ne contiennent pas de piste audio.

La [passerelle privée WhatsApp](docs/WHATSAPP_SETUP.md) utilise le WebP terminé et son WAV déjà mixé pour répondre au message contenant un code à usage unique. Elle possède ses propres commutateurs de réception et de son, désactivés par défaut. Le format sonore natif expérimental doit être vérifié physiquement sur Android, y compris après ajout aux favoris et réenvoi, avant activation publique. Le service et sa configuration optionnelle ne sont pas intégrés au déploiement web ordinaire.

## Architecture

React 19 / TypeScript / Next.js 16, serveur Node.js standalone conteneurisé pour Coolify. L’ancien hébergement Sites a été désactivé ; les scripts historiques Sites sont séparés du parcours principal. FxTwitter et les médias sont appelés directement par le navigateur avec des requêtes CORS sans identifiants. Pour les sons MyInstants uniquement, `/api/audio` récupère la page publique et relaie le fichier audio sans stockage durable (hôtes HTTPS exacts, redirections validées, deux requêtes simultanées, 5 Mio maximum, délai total de 15 s). Les autres liens audio directs sont téléchargés dans le navigateur si leur hébergeur autorise CORS. IndexedDB conserve les objets Blob ; aucun fichier utilisateur n’est stocké dans le dépôt.

## Déploiement et vérification

```sh
npm run typecheck
node --test tests/*.mjs
docker build -t zapstick .
docker run --rm -p 3000:3000 zapstick
```

Pour vérifier aussi le service privé sans connexion WhatsApp : installer ses dépendances avec `npm --prefix services/whatsapp-bridge ci --ignore-scripts`, puis lancer `node --test services/whatsapp-bridge/test/*.test.mjs`. Les tests de transport simulent les sockets ; les conversions audio utilisent FFmpeg lorsqu’il est disponible.

Renseigner le domaine public et les coordonnées réelles de l’hébergeur dans les variables de build décrites dans [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Par défaut, l’indexation est désactivée ; la basculer explicitement après configuration du domaine HTTPS. Aucun volume serveur n’est nécessaire pour les collections.

Une collection est liée à son origine (domaine et port) : restaurer sa sauvegarde JSON pour migrer vers une nouvelle adresse. L’effacement local ne supprime pas les copies déjà téléchargées.

Références : [création depuis la galerie dans WhatsApp](https://faq.whatsapp.com/1056840314992666), [spécifications WhatsApp](https://github.com/WhatsApp/stickers/tree/main/Android), [API FxTwitter](https://docs.fxembed.com/api/introduction/).
