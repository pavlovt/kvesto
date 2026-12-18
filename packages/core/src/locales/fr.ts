import type { LocalePack } from "../i18n.js";

const fr: LocalePack = {
  labels: {
    loadFailed: "Le sondage n'a pas pu être chargé.", retry: "Réessayer",
    unsubscribe: "Arrêter les invitations et les rappels pour ce sondage", unsubscribed: "Vous ne recevrez plus ces messages.", unsubscribeInvalid: "Ce lien ne fonctionne plus.", unsubscribeFailed: "Une erreur s'est produite. Veuillez réessayer.",
    next: "Suivant", prev: "Retour", complete: "Envoyer", completed: "Merci ! Votre réponse a été enregistrée.", yes: "Oui", no: "Non",
    moveUp: "Monter", moveDown: "Descendre", keepOrder: "Garder cet ordre", rankingHint: "Faites glisser les éléments, ou utilisez les flèches, pour les classer.",
    removeFile: "Retirer", addItem: "Ajouter", removeItem: "Retirer", itemTitle: "Élément {n}", uploading: "Envoi en cours…", notSet: "Non défini",
    selected: "Sélection", clearSignature: "Effacer", signed: "Signé.", progress: "{n} sur {total}", progressLabel: "Progression",
    score: "Votre score : {score} sur {max}.", passed: "Réussi.", failed: "Pas réussi cette fois-ci.", correctAnswer: "Bonne réponse : {answer}", yourAnswer: "Votre réponse : {answer}", timeLeft: "Temps restant : {time}", scoreLater: "Votre score vous sera communiqué plus tard.",
    errorSummary: "Veuillez vérifier ces réponses :", typeToSign: "Saisissez votre nom complet pour signer",
    rankPosition: "{item} : position {n} sur {total}",
    recordAudio: "Enregistrer", recordVideo: "Enregistrer une vidéo", recordAgain: "Enregistrer à nouveau", stopRecording: "Arrêter", deleteRecording: "Supprimer l'enregistrement", recordingNow: "Enregistrement… {time} sur {max}", recorded: "Enregistré.", recordingFailed: "L'enregistrement est impossible : {error}", recordingUnsupported: "Ce navigateur ne peut pas enregistrer ici. Choisissez plutôt un fichier.", chooseRecording: "Ou choisissez un fichier",
  },
  messages: {
    required: "Cette question est obligatoire.", chooseOne: "Choisissez l’une des options.", chooseMany: "Choisissez parmi les options.",
    rating: "Choisissez une note de {min} à {max}.", yesNo: "Choisissez oui ou non.", matrixOne: "Choisissez une colonne par ligne.",
    matrixMany: "Choisissez parmi les colonnes de chaque ligne.", matrixMissing: "Répondez à chaque ligne (manquant : {rows}).", rank: "Classez chaque élément une seule fois.",
    pictureOne: "Choisissez l’une des images.", pictureMany: "Choisissez parmi les images.", fileOne: "Joignez un seul fichier.", fileMax: "Joignez au plus {max} fichiers.",
    fileType: "« {name} » n’est pas un type de fichier accepté.", fileSize: "« {name} » dépasse {size}.", uploadFailed: "Échec de l’envoi : {error}",
    readOnly: "Cette réponse ne peut pas être modifiée.", invalid: "Cette réponse n’est pas valide.", format: "Saisissez une valeur au format attendu.",
    email: "Saisissez une adresse e-mail valide.", url: "Saisissez une adresse web valide (http ou https).", number: "Saisissez un nombre.", date: "Saisissez une date.",
    numberRange: "Saisissez un nombre {bounds}.", dateBetween: "Saisissez une date entre le {min} et le {max}.", dateMin: "Saisissez une date à partir du {min}.",
    dateMax: "Saisissez une date jusqu’au {max}.", length: "Saisissez {bounds} caractères.", verbChoose: "Choisissez", verbAttach: "Joignez", verbAnswer: "Répondez à",
    unitOption: "option", unitOptions: "options", unitFile: "fichier", unitFiles: "fichiers", unitRow: "ligne", unitRows: "lignes",
    boundsBetween: "entre {min} et {max}", boundsExactly: "exactement {min}", boundsMin: "au moins {min}", boundsMax: "au plus {max}",
    slider: "Choisissez une valeur de {min} à {max}.", sliderStep: "Choisissez une valeur de {min} à {max} par pas de {step}.", tagsList: "Choisissez dans la liste.",
    tagsOnce: "Chaque entrée ne peut être ajoutée qu’une fois.", tagsMax: "Ajoutez au plus {max} entrées.", fieldRequired: "{label} est obligatoire.",
    fieldNumber: "{label} : saisissez un nombre.", fieldEmail: "{label} : saisissez une adresse e-mail valide.", repeatMin: "Ajoutez au moins {n} {unit}.",
    repeatMax: "Ajoutez au plus {n} {unit}.", unitItem: "élément", unitItems: "éléments", cellText: "{row}, {column} : texte attendu.",
    cellNumber: "{row}, {column} : saisissez un nombre.", cellDropdown: "{row}, {column} : choisissez l’une des options.", cellBoolean: "{row}, {column} : choisissez oui ou non.",
    cellRequired: "{row} : {column} est obligatoire.",
  },
};

export default fr;
