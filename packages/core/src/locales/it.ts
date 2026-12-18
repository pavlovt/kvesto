import type { LocalePack } from "../i18n.js";

const it: LocalePack = {
  labels: {
    loadFailed: "Impossibile caricare il sondaggio.", retry: "Riprova",
    unsubscribe: "Interrompi inviti e promemoria per questo sondaggio", unsubscribed: "Non riceverai più questi messaggi.", unsubscribeInvalid: "Questo link non funziona più.", unsubscribeFailed: "Qualcosa è andato storto. Riprova.",
    next: "Avanti", prev: "Indietro", complete: "Invia", completed: "Grazie! La tua risposta è stata registrata.", yes: "Sì", no: "No",
    moveUp: "Sposta su", moveDown: "Sposta giù", keepOrder: "Mantieni questo ordine", rankingHint: "Trascina gli elementi, o usa le frecce, per ordinarli.",
    removeFile: "Rimuovi", addItem: "Aggiungi", removeItem: "Rimuovi", itemTitle: "Elemento {n}", uploading: "Caricamento…", notSet: "Non impostato",
    selected: "Selezionati", clearSignature: "Cancella", signed: "Firmato.", progress: "{n} di {total}", progressLabel: "Avanzamento",
    score: "Il tuo punteggio: {score} su {max}.", passed: "Superato.", failed: "Questa volta non hai superato il test.", correctAnswer: "Risposta corretta: {answer}", yourAnswer: "La tua risposta: {answer}", timeLeft: "Tempo rimasto: {time}", scoreLater: "Il punteggio ti sarà comunicato più tardi.",
    errorSummary: "Controlla queste risposte:", typeToSign: "Scrivi il tuo nome completo per firmare",
    rankPosition: "{item}: posizione {n} di {total}",
    recordAudio: "Registra", recordVideo: "Registra video", recordAgain: "Registra di nuovo", stopRecording: "Ferma", deleteRecording: "Elimina registrazione", recordingNow: "Registrazione… {time} di {max}", recorded: "Registrato.", recordingFailed: "Impossibile registrare: {error}", recordingUnsupported: "Questo browser non può registrare qui. Scegli un file.", chooseRecording: "Oppure scegli un file",
  },
  messages: {
    required: "Questa domanda è obbligatoria.", chooseOne: "Scegli una delle opzioni.", chooseMany: "Scegli tra le opzioni.",
    rating: "Scegli un voto da {min} a {max}.", yesNo: "Scegli sì o no.", matrixOne: "Scegli una colonna per ogni riga.",
    matrixMany: "Scegli tra le colonne di ogni riga.", matrixMissing: "Rispondi a ogni riga (mancano: {rows}).", rank: "Ordina ogni elemento una sola volta.",
    pictureOne: "Scegli una delle immagini.", pictureMany: "Scegli tra le immagini.", fileOne: "Allega un solo file.", fileMax: "Allega al massimo {max} file.",
    fileType: "«{name}» non è un tipo di file accettato.", fileSize: "«{name}» supera {size}.", uploadFailed: "Caricamento non riuscito: {error}",
    readOnly: "Questa risposta non può essere modificata.", invalid: "Questa risposta non è valida.", format: "Inserisci un valore nel formato previsto.",
    email: "Inserisci un indirizzo email valido.", url: "Inserisci un indirizzo web valido (http o https).", number: "Inserisci un numero.", date: "Inserisci una data.",
    numberRange: "Inserisci un numero {bounds}.", dateBetween: "Inserisci una data tra il {min} e il {max}.", dateMin: "Inserisci una data dal {min} in poi.",
    dateMax: "Inserisci una data fino al {max}.", length: "Inserisci {bounds} caratteri.", verbChoose: "Scegli", verbAttach: "Allega", verbAnswer: "Rispondi a",
    unitOption: "opzione", unitOptions: "opzioni", unitFile: "file", unitFiles: "file", unitRow: "riga", unitRows: "righe",
    boundsBetween: "tra {min} e {max}", boundsExactly: "esattamente {min}", boundsMin: "almeno {min}", boundsMax: "al massimo {max}",
    slider: "Scegli un valore da {min} a {max}.", sliderStep: "Scegli un valore da {min} a {max} a passi di {step}.", tagsList: "Scegli dall’elenco.",
    tagsOnce: "Ogni voce può essere aggiunta una sola volta.", tagsMax: "Aggiungi al massimo {max} voci.", fieldRequired: "{label} è obbligatorio.",
    fieldNumber: "{label}: inserisci un numero.", fieldEmail: "{label}: inserisci un indirizzo email valido.", repeatMin: "Aggiungi almeno {n} {unit}.",
    repeatMax: "Aggiungi al massimo {n} {unit}.", unitItem: "elemento", unitItems: "elementi", cellText: "{row}, {column}: serve del testo.",
    cellNumber: "{row}, {column}: inserisci un numero.", cellDropdown: "{row}, {column}: scegli una delle opzioni.", cellBoolean: "{row}, {column}: scegli sì o no.",
    cellRequired: "{row}: {column} è obbligatorio.",
  },
};

export default it;
