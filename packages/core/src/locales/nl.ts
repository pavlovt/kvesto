import type { LocalePack } from "../i18n.js";

const nl: LocalePack = {
  labels: {
    loadFailed: "De enquête kon niet worden geladen.", retry: "Opnieuw proberen",
    unsubscribe: "Stop uitnodigingen en herinneringen voor deze enquête", unsubscribed: "U ontvangt deze berichten niet meer.", unsubscribeInvalid: "Deze link werkt niet meer.", unsubscribeFailed: "Er ging iets mis. Probeer het opnieuw.",
    next: "Volgende", prev: "Terug", complete: "Versturen", completed: "Bedankt! Je antwoord is opgeslagen.", yes: "Ja", no: "Nee",
    moveUp: "Omhoog", moveDown: "Omlaag", keepOrder: "Deze volgorde houden", rankingHint: "Sleep de items, of gebruik de pijlen, om ze te ordenen.",
    removeFile: "Verwijderen", addItem: "Toevoegen", removeItem: "Verwijderen", itemTitle: "Item {n}", uploading: "Bezig met uploaden…", notSet: "Niet ingesteld",
    selected: "Gekozen", clearSignature: "Wissen", signed: "Ondertekend.", progress: "{n} van {total}", progressLabel: "Voortgang",
    score: "Je score: {score} van {max}.", passed: "Geslaagd.", failed: "Deze keer niet geslaagd.", correctAnswer: "Juiste antwoord: {answer}", yourAnswer: "Jouw antwoord: {answer}", timeLeft: "Resterende tijd: {time}", scoreLater: "Je score wordt later met je gedeeld.",
    errorSummary: "Controleer deze antwoorden:", typeToSign: "Typ je volledige naam om te ondertekenen",
    rankPosition: "{item}: positie {n} van {total}",
    recordAudio: "Opnemen", recordVideo: "Video opnemen", recordAgain: "Opnieuw opnemen", stopRecording: "Stop", deleteRecording: "Opname verwijderen", recordingNow: "Opnemen… {time} van {max}", recorded: "Opgenomen.", recordingFailed: "Opnemen is niet mogelijk: {error}", recordingUnsupported: "Deze browser kan hier niet opnemen. Kies een bestand.", chooseRecording: "Of kies een bestand",
  },
  messages: {
    required: "Deze vraag is verplicht.", chooseOne: "Kies een van de opties.", chooseMany: "Kies uit de opties.",
    rating: "Kies een score van {min} tot {max}.", yesNo: "Kies ja of nee.", matrixOne: "Kies in elke rij één kolom.",
    matrixMany: "Kies in elke rij uit de kolommen.", matrixMissing: "Beantwoord elke rij (ontbreekt: {rows}).", rank: "Rangschik elk item precies één keer.",
    pictureOne: "Kies een van de afbeeldingen.", pictureMany: "Kies uit de afbeeldingen.", fileOne: "Voeg maar één bestand toe.", fileMax: "Voeg hoogstens {max} bestanden toe.",
    fileType: "‘{name}’ is geen toegestaan bestandstype.", fileSize: "‘{name}’ is groter dan {size}.", uploadFailed: "Uploaden mislukt: {error}",
    readOnly: "Dit antwoord kan niet worden gewijzigd.", invalid: "Dit antwoord is niet geldig.", format: "Vul een waarde in de verwachte vorm in.",
    email: "Vul een geldig e-mailadres in.", url: "Vul een geldig webadres in (http of https).", number: "Vul een getal in.", date: "Vul een datum in.",
    numberRange: "Vul een getal {bounds} in.", dateBetween: "Vul een datum tussen {min} en {max} in.", dateMin: "Vul een datum op of na {min} in.",
    dateMax: "Vul een datum op of voor {max} in.", length: "Vul {bounds} tekens in.", verbChoose: "Kies", verbAttach: "Voeg", verbAnswer: "Beantwoord",
    unitOption: "optie", unitOptions: "opties", unitFile: "bestand toe", unitFiles: "bestanden toe", unitRow: "rij", unitRows: "rijen",
    boundsBetween: "tussen {min} en {max}", boundsExactly: "precies {min}", boundsMin: "minstens {min}", boundsMax: "hoogstens {max}",
    slider: "Kies een waarde van {min} tot {max}.", sliderStep: "Kies een waarde van {min} tot {max} in stappen van {step}.", tagsList: "Kies uit de lijst.",
    tagsOnce: "Elk item kan maar één keer worden toegevoegd.", tagsMax: "Voeg hoogstens {max} items toe.", fieldRequired: "{label} is verplicht.",
    fieldNumber: "{label}: vul een getal in.", fieldEmail: "{label}: vul een geldig e-mailadres in.", repeatMin: "Voeg minstens {n} {unit} toe.",
    repeatMax: "Voeg hoogstens {n} {unit} toe.", unitItem: "item", unitItems: "items", cellText: "{row}, {column}: tekst verwacht.",
    cellNumber: "{row}, {column}: vul een getal in.", cellDropdown: "{row}, {column}: kies een van de opties.", cellBoolean: "{row}, {column}: kies ja of nee.",
    cellRequired: "{row}: {column} is verplicht.",
  },
};

export default nl;
