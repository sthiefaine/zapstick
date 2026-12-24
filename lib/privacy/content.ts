/** Public publisher details, supplied by the site owner. No legal status is inferred. */
export const privacyConfig = {
  operatorName: process.env.NEXT_PUBLIC_SITE_OPERATOR_NAME?.trim() || 'Clairdev',
  operatorCountry: process.env.NEXT_PUBLIC_SITE_OPERATOR_COUNTRY?.trim() || 'France',
  privacyEmail: process.env.NEXT_PUBLIC_PRIVACY_EMAIL?.trim() || 'simonnou.thiefaine@gmail.com',
  hosting: process.env.NEXT_PUBLIC_SITE_HOSTING?.trim() || '',
  operatorAddress: process.env.NEXT_PUBLIC_SITE_OPERATOR_ADDRESS?.trim() || '',
  operatorLegalStatus: process.env.NEXT_PUBLIC_SITE_OPERATOR_LEGAL_STATUS?.trim() || '',
  operatorRegistration: process.env.NEXT_PUBLIC_SITE_OPERATOR_REGISTRATION?.trim() || '',
  publicationDirector: process.env.NEXT_PUBLIC_SITE_PUBLICATION_DIRECTOR?.trim() || '',
};

export const privacySections = [
  {
    title: 'Quand tu ajoutes un son',
    body: 'Le montage du son d’origine d’une vidéo, des fichiers audio importés et des enregistrements se fait dans ton navigateur. L’accès au microphone est demandé uniquement quand tu appuies sur un bouton d’enregistrement. Le son ajouté à un sticker est conservé sur cet appareil et inclus dans les sauvegardes. L’effacement local arrête le microphone et les lectures audio ; les sauvegardes et fichiers déjà téléchargés restent sur ton appareil jusqu’à leur suppression. Pour un lien audio direct, ton navigateur télécharge le son auprès de son hébergeur, qui reçoit ton adresse IP. Pour MyInstants, le serveur Zapstick récupère la page publique et le fichier audio, puis te le transmet sans l’enregistrer durablement ; MyInstants reçoit alors l’adresse IP du serveur.',
  },
  {
    title: 'Tes fichiers restent sur ton appareil',
    body: "Par défaut, tes fichiers, stickers, sons, noms, favoris et packs restent dans IndexedDB, dans ton navigateur. La synchronisation est facultative : après activation ou confirmation d’une association, une copie chiffrée est envoyée au serveur Zapstick. Le montage reste local. La réception sur WhatsApp transfère uniquement le sticker choisi et son mix sonore éventuel.",
  },
  {
    title: 'Pourquoi ces données sont utilisées',
    body: 'Les fonctions demandées — import, création, organisation et sauvegarde locale — servent à fournir le service (article 6.1.b du RGPD, lorsqu’il s’applique). Les informations de connexion nécessaires à sa sécurité relèvent de l’intérêt légitime à le protéger (article 6.1.f). Les préférences techniques appliquent tes choix, sans suivi publicitaire.',
  },
  {
    title: 'Préférences et traceurs',
    body: 'Zapstick mémorise la langue et le thème pour respecter tes choix. Le bot WhatsApp conserve ton choix de langue pendant trente jours après sa définition, avec une empreinte de ton identifiant WhatsApp ; aucun numéro n’est enregistré en clair dans cette préférence. Tu peux la modifier avec /lang. Les menus par sondage restent actifs dix minutes ; leur contexte chiffré est supprimé après le choix ou l’expiration. L’app n’intègre ni publicité ni traceurs publicitaires. Pour compter les visites, elle utilise Umami, un outil de mesure d’audience sans cookie hébergé par l’éditeur, au titre de son intérêt légitime à améliorer le service (article 6.1.f). Il enregistre la page vue, le site de provenance, le type d’appareil, le navigateur, la langue et une localisation approximative. L’adresse IP sert à estimer cette localisation et n’est pas conservée dans les statistiques. Il relève aussi où l’on clique et jusqu’où l’on fait défiler la page, pour améliorer sa présentation, sans enregistrer l’écran ni le texte saisi. Tes médias, tes stickers, les codes de synchronisation et les liens privés ne sont pas transmis à cet outil. Pour ne pas être compté, active « Ne pas me suivre » (Do Not Track) dans ton navigateur.',
  },
  {
    title: 'Quand tu importes un lien',
    body: 'Pour un lien X, ton navigateur contacte FxTwitter pour trouver le média, puis son hébergeur pour le télécharger. Les aperçus de médias et les liens externes contactent aussi leurs sites respectifs. Ces services reçoivent notamment ton adresse IP et le lien demandé ; leurs règles de confidentialité et leurs éventuels transferts internationaux s’appliquent. Pour une publication publique Instagram ou TikTok, le serveur Zapstick récupère le média, puis le transmet à ton navigateur, sans enregistrement durable. La plateforme et son hébergeur reçoivent alors l’adresse IP du serveur et le lien demandé. Les tickets d’accès au média expirent après 90 secondes ; aucun compte ni cookie personnel n’est transmis.',
  },
  {
    title: 'Hébergement et journaux techniques',
    body: 'L’hébergeur peut traiter des informations de connexion, comme l’adresse IP et des journaux techniques, pour fournir et sécuriser le site. Ils sont distincts de la collection locale. Les conditions et durées de conservation dépendent de l’hébergeur de cette instance.',
  },
  {
    title: 'Durée de conservation',
    body: "Les données locales restent dans le navigateur jusqu’à leur effacement. Les fichiers téléchargés restent sur ton appareil jusqu’à leur suppression. Si tu actives la synchronisation, la copie chiffrée et les noms des appareils restent sur le serveur jusqu’à la suppression de la copie synchronisée depuis les réglages. Effacer un appareil ne supprime pas cette copie.",
  },
  {
    title: 'Tes droits et tes choix',
    body: 'Tu peux exporter ta collection, corriger ses éléments et effacer les données locales depuis les réglages. Pour toute question ou demande concernant des données traitées par l’éditeur, contacte l’adresse ci-dessous. Selon la situation, les droits d’accès, de rectification, d’effacement, de limitation, d’opposition et de portabilité prévus par le RGPD peuvent s’appliquer. Tu peux aussi adresser une réclamation à la CNIL.',
  },
  {
    title: 'Quand tu reçois un sticker sur WhatsApp',
    body: 'Quand cette fonction est activée et que tu appuies sur « Recevoir sur WhatsApp », seul le WebP final et son mix sonore éventuel sont transférés temporairement au serveur Zapstick. Le bot utilise ton message et ton identifiant WhatsApp pour répondre dans cette conversation. Le code expire après dix minutes ; les copies temporaires sont supprimées après traitement ou expiration. Des états techniques et empreintes de déduplication, sans média ni numéro en clair, peuvent rester jusqu’à vingt-quatre heures après la fin du transfert. L’effacement local tente d’annuler les transferts connus ; hors connexion, leur expiration reste applicable. Les copies déjà remises à WhatsApp ne sont pas supprimées par cet effacement et suivent le fonctionnement de WhatsApp.',
  },
  {title:"Quand tu envoies un sticker au bot",body:"Quand tu envoies un sticker au bot pour le modifier, Zapstick récupère ce sticker et son son éventuel auprès de WhatsApp. Une copie temporaire est conservée sur le serveur pendant dix minutes au maximum, puis effacée automatiquement. Cinq liens actifs sont autorisés par compte ; une empreinte de l’identifiant WhatsApp permet de faire respecter cette limite. Le lien reste privé : toute personne qui le possède peut ouvrir le média avant son expiration. Une fois le sticker ouvert, les modifications se font dans ton navigateur. Effacer les données du navigateur ne révoque pas ce lien temporaire ; son expiration reste applicable."},
  {title:"Synchronisation facultative",body:"Après ton accord, la collection et la bibliothèque de sons sont chiffrées dans le navigateur avant leur envoi. Le serveur conserve la copie chiffrée, les noms et dates d’association des appareils et des empreintes de leurs accès ; il ne reçoit pas la clé de déchiffrement. Le QR expire après cinq minutes et ne peut être approuvé qu’une fois. Le code de récupération permet de retrouver la collection : garde-le privé. Déconnecter un appareil bloque ses prochains accès mais ne retire pas les copies déjà reçues. Tu peux supprimer la copie synchronisée depuis les réglages."},
] as const;

export const backgroundPrivacySection = {
    title: 'Quand tu retires un fond',
    body: 'Quand tu demandes un détourage, ton navigateur télécharge le modèle U²-Net-P depuis Hugging Face et son CDN. Ces services reçoivent l’adresse IP et la demande de téléchargement ; l’image ne leur est pas envoyée. Le modèle peut rester en cache sur cet appareil pour accélérer les prochains usages. L’effacement local supprime ce cache. Les règles de confidentialité et les éventuels transferts internationaux de ces hébergeurs s’appliquent.',
  } as const;

export const legalSections = [
  {
    title: 'Objet du service',
    body: 'Zapstick permet de créer et d’organiser des stickers à partir de tes médias. Le montage et la collection sont locaux au navigateur. La réception facultative sur WhatsApp utilise le transfert temporaire décrit dans la confidentialité. Le service n’est ni affilié à WhatsApp ni approuvé par WhatsApp ou Meta.',
  },
  {
    title: 'Tes contenus',
    body: "Importe uniquement des contenus que tu es autorisé à utiliser. Tu restes responsable des médias importés et de leur partage. Zapstick ne publie pas ta collection. La synchronisation facultative conserve une copie chiffrée sur le serveur, accessible à tes appareils associés.",
  },
  {
    title: 'Conservation et disponibilité',
    body: 'Garde une sauvegarde des éléments que tu souhaites conserver. Le navigateur peut effacer son stockage et les services externes peuvent devenir indisponibles. Les fonctions d’import et de partage dépendent aussi de ton appareil et de la version de WhatsApp.',
  },
  {
    title: 'Hébergement',
    body: 'Cette instance est déployée chez l’hébergeur choisi par son administrateur. Les coordonnées de cet hébergeur doivent être renseignées par l’éditeur dans la configuration du déploiement.',
  },
] as const;

export const privacySources = {
  cookies: 'https://www.cnil.fr/fr/cookies-et-autres-traceurs/que-dit-la-loi',
  rights: 'https://www.cnil.fr/fr/les-droits-pour-maitriser-vos-donnees-personnelles',
  complaint: 'https://www.cnil.fr/fr/adresser-une-plainte',
};
