# Synchroniser une collection personnelle

Sur le PC : **Réglages → Afficher mon QR**. Sur le téléphone qui contient la collection : **Réglages → Scanner un QR code**, puis confirmer **Relier cet appareil**. La première confirmation active la synchronisation sur le téléphone. Les collections sont fusionnées, sans remplacer la collection du PC. Les prochains changements circulent automatiquement quand Zapstick est ouvert, visible et connecté à Internet. Les deux appareils peuvent être utilisés à des moments différents.

Le scan intégré utilise la caméra arrière et le lecteur QR natif du navigateur, uniquement après appui sur le bouton et autorisation. Il nécessite HTTPS et un navigateur prenant en charge `BarcodeDetector` avec le format QR. Aucun flux caméra n’est transmis au serveur. Fermer le scan, masquer la page ou détecter un code valide arrête la caméra ; une autorisation accordée après fermeture est également libérée. Sur les navigateurs sans lecteur QR, utiliser l’appareil photo du téléphone ou **Coller un lien d’association**. Seuls les liens du même site sont acceptés, sans navigation ni association automatique.

Le code est un QR standard avec correction d’erreurs Q, modules arrondis et cadre coloré. Il reste lisible par les appareils photo ordinaires ; aucun service externe ne génère le code. L’encodeur MIT de Kazuhiko Arase est conservé dans `vendor/qrcode`.

## Coolify

La synchronisation reste désactivée sans configuration explicite. Pour une application au build pack Dockerfile :

1. Ajouter un volume persistant au point de montage `/app/data/sync`. Le dossier doit être accessible à UID/GID **1001:1001**. Le Dockerfile crée ce dossier avec les bons droits pour les nouveaux volumes Docker.
2. Ajouter les variables d’exécution `ZAPSTICK_SYNC_ENABLED=true` et `ZAPSTICK_SYNC_DIR=/app/data/sync`.
3. Vérifier `SITE_URL=https://ton-domaine` et utiliser HTTPS.
4. Redéployer avec **une seule réplique**. La sérialisation des modifications est locale au processus ; plusieurs instances exigeraient un verrou distribué ou une base transactionnelle.
5. `/api/sync/status` doit retourner `enabled: true`. Tester une association réelle téléphone/PC.

Le `docker-compose.yml` fourni configure déjà les deux variables et le volume nommé `zapstick-sync`. La racine de l’image reste en lecture seule ; seul ce volume privé est modifiable. Ne pas exposer le dossier dans `public` et sauvegarder le volume avec les autres sauvegardes serveur. Ne pas supprimer ce volume lors d’un redéploiement.

Pour le développement : `ZAPSTICK_SYNC_ENABLED=true ZAPSTICK_SYNC_DIR=/chemin/absolu/prive SITE_URL=http://localhost:3000 npm run dev`. Pour scanner sur un téléphone, employer un domaine HTTPS accessible aux deux appareils. Un QR contenant `localhost` désigne le téléphone lui-même.

## Si la connexion échoue

« Hors connexion » indique que le navigateur se déclare hors ligne. Une requête échouée alors que le navigateur est en ligne affiche plutôt « Impossible de joindre le serveur de synchronisation » ; un délai dépassé, une réponse HTML du proxy ou l’absence de chiffrement HTTPS ont leurs propres messages. **Réessayer** vérifie de nouveau le service et reprend la synchronisation sans effacer la collection. Le retour du réseau déclenche aussi une tentative immédiate. Les navigateurs mobiles sans `AbortSignal.any` utilisent la composition de signaux locale.

Vérifier `/api/sync/status` : la réponse doit être un objet JSON avec `enabled: true`. `enabled: false` indique que les variables ci-dessus manquent ; une réponse HTML indique un problème de routage ou de proxy. Vérifier également l’accès en écriture au volume pour UID/GID 1001 et la correspondance de `SITE_URL` avec l’origine HTTPS utilisée sur les deux appareils.

## Données et fonctionnement

- Collection locale et travail hors connexion conservés dans IndexedDB. Aucune activation automatique à la simple ouverture des réglages.
- Chiffrement AES-256-GCM dans le navigateur, IV aléatoire par écriture, contexte authentifié distinct par collection et association. La clé de collection n’est transmise que dans une enveloppe chiffrée au nouvel appareil.
- QR : identifiant aléatoire et clé d’enveloppe dans le fragment d’URL, retiré dès l’ouverture. Le secret de consultation du PC ne figure pas dans le QR. Expiration de cinq minutes, une seule approbation possible, annulation et renouvellement disponibles.
- Accès serveur par jeton distinct pour chaque appareil. Seules ses empreintes SHA-256 sont conservées sur disque. Le serveur connaît aussi les noms et dates d’association. Aucun journal de média, de QR, de jeton ou de clé dans l’application.
- La récupération `ZS1…` contient l’identifiant de collection, sa clé et un secret de récupération. Elle est affichée uniquement sur l’appareil d’origine ou un appareil restauré avec ce code. **Le secret de récupération n’est pas transmis aux appareils simplement associés** : un appareil révoqué ne peut pas s’en servir pour revenir. Si les dix places sont occupées, la récupération remplace le plus ancien accès pour rester possible même après la perte de tous les anciens appareils.
- Registres par propriété : deux modifications de propriétés différentes sont conservées. Pour une même propriété, le compteur logique puis l’identifiant d’appareil départagent les changements concurrents. Une suppression empêche un ancien appareil hors connexion de ressusciter l’élément ; une restauration explicite peut le recréer.
- Écritures conditionnelles par révision et fichiers remplacés atomiquement. Une collision recharge la version distante avant de fusionner de nouveau. La collection reçue, les sons et leur état de fusion sont enregistrés ensemble dans IndexedDB.
- Vérification après une modification locale (délai de 1,2 s), au retour du réseau et à l’ouverture visible ; interrogation périodique toutes les 20 s. Une révision inchangée répond sans retransférer la collection. Les envois modifiés contiennent actuellement la copie chiffrée complète, pas seulement les nouveaux médias.
- Limites : sauvegarde de 100 Mio, dix appareils par collection, cinquante collections par instance et cent QR actifs. Les mêmes limites de médias et de sons que les sauvegardes s’appliquent après fusion. Une fusion trop grande affiche une erreur et conserve les données locales. Les marqueurs des anciennes suppressions restent dans le document de fusion, sans conserver les médias supprimés.
- Le garde HTTP accepte uniquement les chemins de synchronisation exacts, borne les corps (4 Kio pour les commandes, 110 Mio pour le document chiffré), les admissions de nouvelles collections, les transferts simultanés et les délais. Les mutations exigent la même origine. Aucun proxy générique n’est ajouté.

**Déconnecter** bloque les prochains accès ; les copies déjà téléchargées ne peuvent pas être effacées à distance. **Effacer les données de cet appareil** le déconnecte et efface ses clés et sa collection locale. **Supprimer la copie synchronisée** supprime le document serveur et ses accès ; les collections locales sont conservées. Une perte de tous les appareils et du code de récupération rend la copie chiffrée irrécupérable.

## Validation

Exécuter `node --test tests/qr-scanner.mjs tests/collection-sync.mjs tests/collection-sync-client.mjs tests/collection-sync-guard.mjs tests/runtime-guard.mjs tests/privacy.mjs tests/audio-storage.mjs tests/i18n.mjs`, puis les types et le build Coolify. Vérifier aussi le scan physique sur téléphone, les collections des deux côtés avant association, les ajouts hors connexion, la suppression d’un élément, la récupération et la révocation d’un appareil.
