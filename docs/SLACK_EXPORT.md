# Exporter un émoji pour Slack

Dans la fiche d’un média ou après création d’un sticker, cliquer sur **Optimiser pour Slack**. Un aperçu montre le fichier préparé et sa taille avant téléchargement.

- **Remplir le carré** : retire les marges transparentes et recadre le centre pour remplir 128 × 128 pixels, sans étirer l’image. Les bords peuvent être coupés.
- **Tout conserver** : retire les marges transparentes puis conserve le visuel entier et ses proportions. Un sujet allongé peut garder de la transparence sur deux côtés.
- **Télécharger pour Slack** produit un PNG fixe ou un vrai GIF animé, de moins de **128 000 octets**, avec au maximum **50 images**. Le fichier porte le suffixe `-slack`.

Slack recommande des images carrées de moins de 128 Ko, en JPG, PNG ou GIF ; les GIF sont limités à 50 images. Référence : https://slack.com/intl/fr-fr/help/articles/206870177-Ajouter-un-%C3%A9moji-personnalis%C3%A9-et-des-alias-dans-votre-espace-de-travail

Le traitement reste local. La collection et son fichier original ne sont pas modifiés. Les GIF sont recompressés, y compris si l’original est déjà un GIF : palette commune sur l’animation, réduction progressive des couleurs et des images si nécessaire, conservation de la durée totale et de la boucle. Le cadrage utilise les mêmes limites sur toutes les images pour éviter un zoom différent à chaque instant. Les GIF sources sont bornés à 30 secondes et 80 millions de pixels cumulés ; les vidéos utilisent l’extrait de six secondes du convertisseur existant. Les sons ne sont pas inclus dans les émojis Slack.

La lecture et l’encodage des images sont réalisés dans un worker chargé au clic. Annuler ou quitter le composant termine ce worker ; les bitmaps et les surfaces de décodage sont libérés. Le téléchargement est refusé si le résultat ne respecte pas le type, les dimensions, le nombre d’images ou le budget. Les aperçus utilisent le réglage de réduction des animations de Zapstick.

Validation : `node --test tests/slack-export.mjs tests/gif-export.mjs tests/i18n.mjs`, contrôle des types et build Coolify. Les tests relisent les PNG avec libpng et les GIF avec gifuct pour vérifier dimensions, transparence, durée, boucle et taille, y compris sur une animation bruitée.
