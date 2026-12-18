import type { LocalePack } from "../i18n.js";

const de: LocalePack = {
  labels: {
    loadFailed: "Die Umfrage konnte nicht geladen werden.", retry: "Erneut versuchen",
    unsubscribe: "Einladungen und Erinnerungen für diese Umfrage beenden", unsubscribed: "Sie erhalten diese Nachrichten nicht mehr.", unsubscribeInvalid: "Dieser Link funktioniert nicht mehr.", unsubscribeFailed: "Etwas ist schiefgegangen. Bitte versuchen Sie es erneut.",
    next: "Weiter", prev: "Zurück", complete: "Absenden", completed: "Vielen Dank! Ihre Antwort wurde gespeichert.", yes: "Ja", no: "Nein",
    moveUp: "Nach oben", moveDown: "Nach unten", keepOrder: "Diese Reihenfolge behalten", rankingHint: "Ziehen Sie die Einträge oder nutzen Sie die Pfeile, um sie zu ordnen.",
    removeFile: "Entfernen", addItem: "Hinzufügen", removeItem: "Entfernen", itemTitle: "Eintrag {n}", uploading: "Wird hochgeladen…", notSet: "Nicht gesetzt",
    selected: "Ausgewählt", clearSignature: "Löschen", signed: "Unterschrieben.", progress: "{n} von {total}", progressLabel: "Fortschritt",
    score: "Ihre Punktzahl: {score} von {max}.", passed: "Bestanden.", failed: "Diesmal leider nicht bestanden.", correctAnswer: "Richtige Antwort: {answer}", yourAnswer: "Ihre Antwort: {answer}", timeLeft: "Verbleibende Zeit: {time}", scoreLater: "Ihr Ergebnis wird Ihnen später mitgeteilt.",
    errorSummary: "Bitte prüfen Sie diese Antworten:", typeToSign: "Geben Sie zum Unterschreiben Ihren vollen Namen ein",
    rankPosition: "{item}: Platz {n} von {total}",
    closedNotOpen: "Diese Umfrage ist noch nicht geöffnet.", closedClosed: "Diese Umfrage ist geschlossen.", closedFull: "Diese Umfrage hat alle nötigen Antworten. Danke!",
    closedAnswered: "Sie haben diese Umfrage bereits beantwortet. Danke!", closedSignIn: "Bitte melden Sie sich an, um die Umfrage zu beantworten.",
    kioskWarning: "Das Formular beginnt gleich von vorn, weil es nicht benutzt wird.", kioskContinue: "Weitermachen",
    locateMe: "Meinen Standort verwenden", locating: "Position wird ermittelt …", locationDenied: "Der Zugriff auf den Standort wurde verweigert.",
    locationInaccurate: "Die Position ist nicht genau genug. Gehen Sie ins Freie und versuchen Sie es erneut.", locationUnavailable: "Ihre Position ist nicht verfügbar.",
    locationNeedsMap: "Diese Frage braucht eine Karte, und es ist keine eingerichtet.", scanCode: "Code scannen", codeNotFound: "Kein Code gefunden. Geben Sie ihn von Hand ein.", typeCode: "Oder den Code eintippen",
    recordAudio: "Aufnehmen", recordVideo: "Video aufnehmen", recordAgain: "Neu aufnehmen", stopRecording: "Stopp", deleteRecording: "Aufnahme löschen", recordingNow: "Aufnahme… {time} von {max}", recorded: "Aufgenommen.", recordingFailed: "Aufnahme nicht möglich: {error}", recordingUnsupported: "Dieser Browser kann hier nicht aufnehmen. Wählen Sie stattdessen eine Datei.", chooseRecording: "Oder eine Datei wählen",
  },
  messages: {
    required: "Diese Frage ist erforderlich.", chooseOne: "Wählen Sie eine der Optionen.", chooseMany: "Wählen Sie aus den Optionen.",
    rating: "Wählen Sie eine Bewertung von {min} bis {max}.", yesNo: "Wählen Sie Ja oder Nein.", consent: "Bitte stimmen Sie zu, um fortzufahren.", matrixOne: "Wählen Sie in jeder Zeile eine Spalte.",
    matrixMany: "Wählen Sie in jeder Zeile aus den Spalten.", matrixMissing: "Beantworten Sie jede Zeile (fehlt: {rows}).", rank: "Ordnen Sie jeden Eintrag genau einmal ein.",
    pictureOne: "Wählen Sie eines der Bilder.", pictureMany: "Wählen Sie aus den Bildern.", fileOne: "Hängen Sie nur eine Datei an.", fileMax: "Hängen Sie höchstens {max} Dateien an.",
    fileType: "„{name}“ ist kein erlaubter Dateityp.", fileSize: "„{name}“ ist größer als {size}.", uploadFailed: "Hochladen fehlgeschlagen: {error}",
    readOnly: "Diese Antwort kann nicht geändert werden.", invalid: "Diese Antwort ist ungültig.", format: "Geben Sie einen Wert im erwarteten Format ein.",
    email: "Geben Sie eine gültige E-Mail-Adresse ein.", url: "Geben Sie eine gültige Webadresse ein (http oder https).", number: "Geben Sie eine Zahl ein.", date: "Geben Sie ein Datum ein.",
    numberRange: "Geben Sie eine Zahl {bounds} ein.", dateBetween: "Geben Sie ein Datum zwischen {min} und {max} ein.", dateMin: "Geben Sie ein Datum am oder nach dem {min} ein.",
    dateMax: "Geben Sie ein Datum am oder vor dem {max} ein.", length: "Geben Sie {bounds} Zeichen ein.", verbChoose: "Wählen Sie", verbAttach: "Hängen Sie", verbAnswer: "Beantworten Sie",
    count: "{verb} {bounds} {unit}.", unitOption: "Option", unitOptions: "Optionen", unitFile: "Datei an", unitFiles: "Dateien an", unitRow: "Zeile", unitRows: "Zeilen",
    boundsBetween: "zwischen {min} und {max}", boundsExactly: "genau {min}", boundsMin: "mindestens {min}", boundsMax: "höchstens {max}",
    slider: "Wählen Sie einen Wert von {min} bis {max}.", sliderStep: "Wählen Sie einen Wert von {min} bis {max} in Schritten von {step}.", tagsList: "Wählen Sie aus der Liste.",
    tagsOnce: "Jeder Eintrag kann nur einmal hinzugefügt werden.", tagsMax: "Fügen Sie höchstens {max} Einträge hinzu.", fieldRequired: "{label} ist erforderlich.",
    fieldNumber: "{label}: Geben Sie eine Zahl ein.", fieldEmail: "{label}: Geben Sie eine gültige E-Mail-Adresse ein.", repeatMin: "Fügen Sie mindestens {n} {unit} hinzu.",
    repeatMax: "Fügen Sie höchstens {n} {unit} hinzu.", unitItem: "Eintrag", unitItems: "Einträge", cellText: "{row}, {column}: Text erwartet.",
    cellNumber: "{row}, {column}: Geben Sie eine Zahl ein.", cellDropdown: "{row}, {column}: Wählen Sie eine der Optionen.", cellBoolean: "{row}, {column}: Wählen Sie Ja oder Nein.",
    cellRequired: "{row}: {column} ist erforderlich.",
  },
};

export default de;
