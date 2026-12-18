import type { LocalePack } from "../i18n.js";

const ru: LocalePack = {
  labels: {
    loadFailed: "Не удалось загрузить опрос.", retry: "Повторить",
    unsubscribe: "Прекратить приглашения и напоминания по этому опросу", unsubscribed: "Вы больше не будете получать эти сообщения.", unsubscribeInvalid: "Эта ссылка больше не действует.", unsubscribeFailed: "Что-то пошло не так. Попробуйте ещё раз.",
    next: "Далее", prev: "Назад", complete: "Отправить", completed: "Спасибо! Ваш ответ сохранён.", yes: "Да", no: "Нет",
    moveUp: "Вверх", moveDown: "Вниз", keepOrder: "Оставить этот порядок", rankingHint: "Перетащите элементы или используйте стрелки, чтобы упорядочить их.",
    removeFile: "Удалить", addItem: "Добавить", removeItem: "Удалить", itemTitle: "Элемент {n}", uploading: "Загрузка…", notSet: "Не выбрано",
    selected: "Выбрано", clearSignature: "Очистить", signed: "Подписано.", progress: "{n} из {total}", progressLabel: "Прогресс",
    score: "Ваш результат: {score} из {max}.", passed: "Вы сдали.", failed: "В этот раз не сдано.", correctAnswer: "Правильный ответ: {answer}", yourAnswer: "Ваш ответ: {answer}", timeLeft: "Осталось времени: {time}", scoreLater: "Результат сообщим позже.",
    errorSummary: "Проверьте эти ответы:", typeToSign: "Введите полное имя, чтобы подписать",
    rankPosition: "{item}: позиция {n} из {total}",
    recordAudio: "Записать", recordVideo: "Записать видео", recordAgain: "Записать заново", stopRecording: "Стоп", deleteRecording: "Удалить запись", recordingNow: "Запись… {time} из {max}", recorded: "Записано.", recordingFailed: "Запись невозможна: {error}", recordingUnsupported: "Этот браузер не может записывать здесь. Выберите файл.", chooseRecording: "Или выберите файл",
  },
  messages: {
    required: "Это обязательный вопрос.", chooseOne: "Выберите один из вариантов.", chooseMany: "Выберите из вариантов.",
    rating: "Выберите оценку от {min} до {max}.", yesNo: "Выберите да или нет.", matrixOne: "Выберите один столбец в каждой строке.",
    matrixMany: "Выберите из столбцов в каждой строке.", matrixMissing: "Ответьте в каждой строке (не хватает: {rows}).", rank: "Расставьте каждый элемент ровно один раз.",
    pictureOne: "Выберите одно из изображений.", pictureMany: "Выберите из изображений.", fileOne: "Прикрепите только один файл.", fileMax: "Прикрепите не более {max} файлов.",
    fileType: "«{name}» — недопустимый тип файла.", fileSize: "«{name}» больше {size}.", uploadFailed: "Не удалось загрузить: {error}",
    readOnly: "Этот ответ нельзя изменить.", invalid: "Этот ответ недопустим.", format: "Введите значение в нужном формате.",
    email: "Введите правильный адрес электронной почты.", url: "Введите правильный веб-адрес (http или https).", number: "Введите число.", date: "Введите дату.",
    numberRange: "Введите число {bounds}.", dateBetween: "Введите дату от {min} до {max}.", dateMin: "Введите дату не раньше {min}.",
    dateMax: "Введите дату не позже {max}.", length: "Введите {bounds} символов.", verbChoose: "Выберите", verbAttach: "Прикрепите", verbAnswer: "Ответьте в",
    unitOption: "вариант", unitOptions: "вариантов", unitFile: "файл", unitFiles: "файлов", unitRow: "строке", unitRows: "строках",
    boundsBetween: "от {min} до {max}", boundsExactly: "ровно {min}", boundsMin: "не менее {min}", boundsMax: "не более {max}",
    slider: "Выберите значение от {min} до {max}.", sliderStep: "Выберите значение от {min} до {max} с шагом {step}.", tagsList: "Выберите из списка.",
    tagsOnce: "Каждую запись можно добавить только один раз.", tagsMax: "Добавьте не более {max} записей.", fieldRequired: "Поле «{label}» обязательно.",
    fieldNumber: "{label}: введите число.", fieldEmail: "{label}: введите правильный адрес электронной почты.", repeatMin: "Добавьте не менее {n} {unit}.",
    repeatMax: "Добавьте не более {n} {unit}.", unitItem: "элемент", unitItems: "элементов", cellText: "{row}, {column}: нужен текст.",
    cellNumber: "{row}, {column}: введите число.", cellDropdown: "{row}, {column}: выберите один из вариантов.", cellBoolean: "{row}, {column}: выберите да или нет.",
    cellRequired: "{row}: поле «{column}» обязательно.",
  },
};

export default ru;
