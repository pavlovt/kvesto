import type { LocalePack } from "../i18n.js";

const bg: LocalePack = {
  labels: {
    loadFailed: "Проучването не можа да се зареди.", retry: "Опитайте отново",
    unsubscribe: "Спиране на поканите и напомнянията за това проучване", unsubscribed: "Повече няма да получавате тези съобщения.", unsubscribeInvalid: "Тази връзка вече не работи.", unsubscribeFailed: "Нещо се обърка. Опитайте отново.",
    next: "Напред", prev: "Назад", complete: "Изпрати", completed: "Благодарим ви! Отговорът ви е записан.", yes: "Да", no: "Не",
    moveUp: "Нагоре", moveDown: "Надолу", keepOrder: "Запази този ред", rankingHint: "Подредете елементите с плъзгане или със стрелките.",
    removeFile: "Премахни", addItem: "Добави", removeItem: "Премахни", itemTitle: "Елемент {n}", uploading: "Качване…", notSet: "Не е избрано",
    selected: "Избрани", clearSignature: "Изчисти", signed: "Подписано.", progress: "{n} от {total}", progressLabel: "Напредък",
    score: "Вашият резултат: {score} от {max}.", passed: "Издържахте.", failed: "Този път не издържахте.", correctAnswer: "Верен отговор: {answer}", yourAnswer: "Вашият отговор: {answer}", timeLeft: "Оставащо време: {time}", scoreLater: "Резултатът ще ви бъде съобщен по-късно.",
    errorSummary: "Моля, проверете тези отговори:", typeToSign: "Напишете пълното си име, за да подпишете",
    rankPosition: "{item}: позиция {n} от {total}",
    closedNotOpen: "Анкетата още не е отворена.", closedClosed: "Анкетата е затворена.", closedFull: "Анкетата събра нужните отговори. Благодарим!",
    closedAnswered: "Вече сте отговорили на тази анкета. Благодарим!", closedSignIn: "Влезте в профила си, за да отговорите.",
    kioskWarning: "Формулярът скоро ще започне отначало, защото не се използва.", kioskContinue: "Продължавам",
    locateMe: "Използвай местоположението ми", locating: "Определяне на позицията…", locationDenied: "Достъпът до местоположението е отказан.",
    locationInaccurate: "Позицията не е достатъчно точна. Преместете се на открито и опитайте пак.", locationUnavailable: "Позицията не е налична.",
    locationNeedsMap: "Този въпрос изисква карта, а такава не е настроена.", scanCode: "Сканирай код", codeNotFound: "Не е намерен код. Въведете го ръчно.", typeCode: "Или въведете кода",
    recordAudio: "Запиши", recordVideo: "Запиши видео", recordAgain: "Запиши отново", stopRecording: "Спри", deleteRecording: "Изтрий записа", recordingNow: "Записване… {time} от {max}", recorded: "Записано.", recordingFailed: "Записът не е възможен: {error}", recordingUnsupported: "Този браузър не може да записва тук. Изберете файл.", chooseRecording: "Или изберете файл",
  },
  messages: {
    required: "Този въпрос е задължителен.", chooseOne: "Изберете една от възможностите.", chooseMany: "Изберете от възможностите.",
    rating: "Изберете оценка от {min} до {max}.", yesNo: "Изберете да или не.", consent: "Моля, съгласете се, за да продължите.", matrixOne: "Изберете по една колона на всеки ред.",
    matrixMany: "Изберете от колоните на всеки ред.", matrixMissing: "Отговорете на всеки ред (липсват: {rows}).", rank: "Подредете всеки елемент точно веднъж.",
    pictureOne: "Изберете една от снимките.", pictureMany: "Изберете от снимките.", fileOne: "Прикачете само един файл.", fileMax: "Прикачете най-много {max} файла.",
    fileType: "„{name}“ не е разрешен тип файл.", fileSize: "„{name}“ е по-голям от {size}.", uploadFailed: "Качването не успя: {error}",
    readOnly: "Този отговор не може да се променя.", invalid: "Този отговор не е валиден.", format: "Въведете стойност в очаквания формат.",
    email: "Въведете валиден имейл адрес.", url: "Въведете валиден уеб адрес (http или https).", number: "Въведете число.", date: "Въведете дата.",
    numberRange: "Въведете число {bounds}.", dateBetween: "Въведете дата между {min} и {max}.", dateMin: "Въведете дата на или след {min}.",
    dateMax: "Въведете дата на или преди {max}.", length: "Въведете {bounds} знака.", verbChoose: "Изберете", verbAttach: "Прикачете", verbAnswer: "Отговорете на",
    unitOption: "възможност", unitOptions: "възможности", unitFile: "файл", unitFiles: "файла", unitRow: "ред", unitRows: "реда",
    boundsBetween: "между {min} и {max}", boundsExactly: "точно {min}", boundsMin: "поне {min}", boundsMax: "най-много {max}",
    slider: "Изберете стойност от {min} до {max}.", sliderStep: "Изберете стойност от {min} до {max} през {step}.", tagsList: "Изберете от списъка.",
    tagsOnce: "Всеки запис може да се добави веднъж.", tagsMax: "Добавете най-много {max} записа.", fieldRequired: "{label} е задължително.",
    fieldNumber: "{label}: въведете число.", fieldEmail: "{label}: въведете валиден имейл адрес.", repeatMin: "Добавете поне {n} {unit}.",
    repeatMax: "Добавете най-много {n} {unit}.", unitItem: "елемент", unitItems: "елемента", cellText: "{row}, {column}: очаква се текст.",
    cellNumber: "{row}, {column}: въведете число.", cellDropdown: "{row}, {column}: изберете една от възможностите.", cellBoolean: "{row}, {column}: изберете да или не.",
    cellRequired: "{row}: {column} е задължително.",
  },
};

export default bg;
