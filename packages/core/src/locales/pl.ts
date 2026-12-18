import type { LocalePack } from "../i18n.js";

const pl: LocalePack = {
  labels: {
    loadFailed: "Nie udało się wczytać ankiety.", retry: "Spróbuj ponownie",
    unsubscribe: "Zatrzymaj zaproszenia i przypomnienia dla tej ankiety", unsubscribed: "Nie będziesz już otrzymywać tych wiadomości.", unsubscribeInvalid: "Ten link już nie działa.", unsubscribeFailed: "Coś poszło nie tak. Spróbuj ponownie.",
    next: "Dalej", prev: "Wstecz", complete: "Wyślij", completed: "Dziękujemy! Twoja odpowiedź została zapisana.", yes: "Tak", no: "Nie",
    moveUp: "W górę", moveDown: "W dół", keepOrder: "Zachowaj tę kolejność", rankingHint: "Przeciągnij elementy lub użyj strzałek, aby je uporządkować.",
    removeFile: "Usuń", addItem: "Dodaj", removeItem: "Usuń", itemTitle: "Element {n}", uploading: "Wysyłanie…", notSet: "Nie ustawiono",
    selected: "Wybrane", clearSignature: "Wyczyść", signed: "Podpisano.", progress: "{n} z {total}", progressLabel: "Postęp",
    score: "Twój wynik: {score} z {max}.", passed: "Zaliczono.", failed: "Tym razem bez zaliczenia.", correctAnswer: "Poprawna odpowiedź: {answer}", yourAnswer: "Twoja odpowiedź: {answer}", timeLeft: "Pozostały czas: {time}", scoreLater: "Wynik zostanie przekazany później.",
    errorSummary: "Sprawdź te odpowiedzi:", typeToSign: "Wpisz imię i nazwisko, aby podpisać",
    rankPosition: "{item}: pozycja {n} z {total}",
    recordAudio: "Nagraj", recordVideo: "Nagraj wideo", recordAgain: "Nagraj ponownie", stopRecording: "Zatrzymaj", deleteRecording: "Usuń nagranie", recordingNow: "Nagrywanie… {time} z {max}", recorded: "Nagrano.", recordingFailed: "Nagrywanie jest niemożliwe: {error}", recordingUnsupported: "Ta przeglądarka nie może tu nagrywać. Wybierz plik.", chooseRecording: "Lub wybierz plik",
  },
  messages: {
    required: "To pytanie jest wymagane.", chooseOne: "Wybierz jedną z opcji.", chooseMany: "Wybierz spośród opcji.",
    rating: "Wybierz ocenę od {min} do {max}.", yesNo: "Wybierz tak lub nie.", matrixOne: "Wybierz jedną kolumnę w każdym wierszu.",
    matrixMany: "Wybierz spośród kolumn w każdym wierszu.", matrixMissing: "Odpowiedz w każdym wierszu (brakuje: {rows}).", rank: "Uszereguj każdy element dokładnie raz.",
    pictureOne: "Wybierz jeden z obrazów.", pictureMany: "Wybierz spośród obrazów.", fileOne: "Dołącz tylko jeden plik.", fileMax: "Dołącz najwyżej {max} plików.",
    fileType: "„{name}” to niedozwolony typ pliku.", fileSize: "„{name}” jest większy niż {size}.", uploadFailed: "Wysyłanie nie powiodło się: {error}",
    readOnly: "Tej odpowiedzi nie można zmienić.", invalid: "Ta odpowiedź jest nieprawidłowa.", format: "Wpisz wartość w oczekiwanym formacie.",
    email: "Wpisz prawidłowy adres e-mail.", url: "Wpisz prawidłowy adres strony (http lub https).", number: "Wpisz liczbę.", date: "Wpisz datę.",
    numberRange: "Wpisz liczbę {bounds}.", dateBetween: "Wpisz datę od {min} do {max}.", dateMin: "Wpisz datę {min} lub późniejszą.",
    dateMax: "Wpisz datę {max} lub wcześniejszą.", length: "Wpisz {bounds} znaków.", verbChoose: "Wybierz", verbAttach: "Dołącz", verbAnswer: "Odpowiedz w",
    unitOption: "opcję", unitOptions: "opcji", unitFile: "plik", unitFiles: "plików", unitRow: "wierszu", unitRows: "wierszach",
    boundsBetween: "od {min} do {max}", boundsExactly: "dokładnie {min}", boundsMin: "co najmniej {min}", boundsMax: "najwyżej {max}",
    slider: "Wybierz wartość od {min} do {max}.", sliderStep: "Wybierz wartość od {min} do {max} co {step}.", tagsList: "Wybierz z listy.",
    tagsOnce: "Każdy wpis można dodać tylko raz.", tagsMax: "Dodaj najwyżej {max} wpisów.", fieldRequired: "Pole {label} jest wymagane.",
    fieldNumber: "{label}: wpisz liczbę.", fieldEmail: "{label}: wpisz prawidłowy adres e-mail.", repeatMin: "Dodaj co najmniej {n} {unit}.",
    repeatMax: "Dodaj najwyżej {n} {unit}.", unitItem: "element", unitItems: "elementów", cellText: "{row}, {column}: wymagany tekst.",
    cellNumber: "{row}, {column}: wpisz liczbę.", cellDropdown: "{row}, {column}: wybierz jedną z opcji.", cellBoolean: "{row}, {column}: wybierz tak lub nie.",
    cellRequired: "{row}: pole {column} jest wymagane.",
  },
};

export default pl;
