import type { LocalePack } from "../i18n.js";

const es: LocalePack = {
  labels: {
    loadFailed: "No se pudo cargar la encuesta.", retry: "Reintentar",
    unsubscribe: "Dejar de recibir invitaciones y recordatorios de esta encuesta", unsubscribed: "Ya no recibirá estos mensajes.", unsubscribeInvalid: "Este enlace ya no funciona.", unsubscribeFailed: "Algo salió mal. Inténtelo de nuevo.",
    next: "Siguiente", prev: "Atrás", complete: "Enviar", completed: "¡Gracias! Hemos registrado tu respuesta.", yes: "Sí", no: "No",
    moveUp: "Subir", moveDown: "Bajar", keepOrder: "Mantener este orden", rankingHint: "Arrastra los elementos, o usa las flechas, para ordenarlos.",
    removeFile: "Quitar", addItem: "Añadir", removeItem: "Quitar", itemTitle: "Elemento {n}", uploading: "Subiendo…", notSet: "Sin elegir",
    selected: "Seleccionados", clearSignature: "Borrar", signed: "Firmado.", progress: "{n} de {total}", progressLabel: "Progreso",
    score: "Tu puntuación: {score} de {max}.", passed: "Has aprobado.", failed: "Esta vez no has aprobado.", correctAnswer: "Respuesta correcta: {answer}", yourAnswer: "Tu respuesta: {answer}", timeLeft: "Tiempo restante: {time}", scoreLater: "Te comunicaremos tu puntuación más adelante.",
    errorSummary: "Revisa estas respuestas:", typeToSign: "Escribe tu nombre completo para firmar",
    rankPosition: "{item}: posición {n} de {total}",
    recordAudio: "Grabar", recordVideo: "Grabar vídeo", recordAgain: "Volver a grabar", stopRecording: "Detener", deleteRecording: "Borrar grabación", recordingNow: "Grabando… {time} de {max}", recorded: "Grabado.", recordingFailed: "No se puede grabar: {error}", recordingUnsupported: "Este navegador no puede grabar aquí. Elige un archivo.", chooseRecording: "O elige un archivo",
  },
  messages: {
    required: "Esta pregunta es obligatoria.", chooseOne: "Elige una de las opciones.", chooseMany: "Elige entre las opciones.",
    rating: "Elige una puntuación de {min} a {max}.", yesNo: "Elige sí o no.", matrixOne: "Elige una columna en cada fila.",
    matrixMany: "Elige entre las columnas de cada fila.", matrixMissing: "Responde cada fila (faltan: {rows}).", rank: "Ordena cada elemento exactamente una vez.",
    pictureOne: "Elige una de las imágenes.", pictureMany: "Elige entre las imágenes.", fileOne: "Adjunta solo un archivo.", fileMax: "Adjunta como máximo {max} archivos.",
    fileType: "«{name}» no es un tipo de archivo aceptado.", fileSize: "«{name}» supera {size}.", uploadFailed: "No se pudo subir: {error}",
    readOnly: "Esta respuesta no se puede cambiar.", invalid: "Esta respuesta no es válida.", format: "Introduce un valor con el formato esperado.",
    email: "Introduce un correo electrónico válido.", url: "Introduce una dirección web válida (http o https).", number: "Introduce un número.", date: "Introduce una fecha.",
    numberRange: "Introduce un número {bounds}.", dateBetween: "Introduce una fecha entre {min} y {max}.", dateMin: "Introduce una fecha a partir del {min}.",
    dateMax: "Introduce una fecha hasta el {max}.", length: "Introduce {bounds} caracteres.", verbChoose: "Elige", verbAttach: "Adjunta", verbAnswer: "Responde",
    unitOption: "opción", unitOptions: "opciones", unitFile: "archivo", unitFiles: "archivos", unitRow: "fila", unitRows: "filas",
    boundsBetween: "entre {min} y {max}", boundsExactly: "exactamente {min}", boundsMin: "al menos {min}", boundsMax: "como máximo {max}",
    slider: "Elige un valor de {min} a {max}.", sliderStep: "Elige un valor de {min} a {max} en pasos de {step}.", tagsList: "Elige de la lista.",
    tagsOnce: "Cada entrada se puede añadir una sola vez.", tagsMax: "Añade como máximo {max} entradas.", fieldRequired: "{label} es obligatorio.",
    fieldNumber: "{label}: introduce un número.", fieldEmail: "{label}: introduce un correo electrónico válido.", repeatMin: "Añade al menos {n} {unit}.",
    repeatMax: "Añade como máximo {n} {unit}.", unitItem: "elemento", unitItems: "elementos", cellText: "{row}, {column}: se espera texto.",
    cellNumber: "{row}, {column}: introduce un número.", cellDropdown: "{row}, {column}: elige una de las opciones.", cellBoolean: "{row}, {column}: elige sí o no.",
    cellRequired: "{row}: {column} es obligatorio.",
  },
};

export default es;
