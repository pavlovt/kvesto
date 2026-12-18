import type { LocalePack } from "../i18n.js";

const pt: LocalePack = {
  labels: {
    loadFailed: "Não foi possível carregar a pesquisa.", retry: "Tentar novamente",
    unsubscribe: "Parar os convites e lembretes desta pesquisa", unsubscribed: "Você não receberá mais estas mensagens.", unsubscribeInvalid: "Este link não funciona mais.", unsubscribeFailed: "Algo deu errado. Tente novamente.",
    next: "Seguinte", prev: "Voltar", complete: "Enviar", completed: "Obrigado! A sua resposta foi registada.", yes: "Sim", no: "Não",
    moveUp: "Mover para cima", moveDown: "Mover para baixo", keepOrder: "Manter esta ordem", rankingHint: "Arraste os itens, ou use as setas, para os ordenar.",
    removeFile: "Remover", addItem: "Adicionar", removeItem: "Remover", itemTitle: "Item {n}", uploading: "A enviar…", notSet: "Não definido",
    selected: "Selecionados", clearSignature: "Limpar", signed: "Assinado.", progress: "{n} de {total}", progressLabel: "Progresso",
    score: "A sua pontuação: {score} de {max}.", passed: "Passou.", failed: "Desta vez não passou.", correctAnswer: "Resposta correta: {answer}", yourAnswer: "A sua resposta: {answer}", timeLeft: "Tempo restante: {time}", scoreLater: "A sua pontuação será partilhada mais tarde.",
    errorSummary: "Verifique estas respostas:", typeToSign: "Escreva o seu nome completo para assinar",
    rankPosition: "{item}: posição {n} de {total}",
    recordAudio: "Gravar", recordVideo: "Gravar vídeo", recordAgain: "Gravar de novo", stopRecording: "Parar", deleteRecording: "Apagar gravação", recordingNow: "A gravar… {time} de {max}", recorded: "Gravado.", recordingFailed: "Não é possível gravar: {error}", recordingUnsupported: "Este navegador não consegue gravar aqui. Escolha um ficheiro.", chooseRecording: "Ou escolha um ficheiro",
  },
  messages: {
    required: "Esta pergunta é obrigatória.", chooseOne: "Escolha uma das opções.", chooseMany: "Escolha entre as opções.",
    rating: "Escolha uma classificação de {min} a {max}.", yesNo: "Escolha sim ou não.", matrixOne: "Escolha uma coluna em cada linha.",
    matrixMany: "Escolha entre as colunas de cada linha.", matrixMissing: "Responda a todas as linhas (em falta: {rows}).", rank: "Ordene cada item exatamente uma vez.",
    pictureOne: "Escolha uma das imagens.", pictureMany: "Escolha entre as imagens.", fileOne: "Anexe apenas um ficheiro.", fileMax: "Anexe no máximo {max} ficheiros.",
    fileType: "“{name}” não é um tipo de ficheiro aceite.", fileSize: "“{name}” é maior do que {size}.", uploadFailed: "O envio falhou: {error}",
    readOnly: "Esta resposta não pode ser alterada.", invalid: "Esta resposta não é válida.", format: "Introduza um valor no formato esperado.",
    email: "Introduza um endereço de email válido.", url: "Introduza um endereço web válido (http ou https).", number: "Introduza um número.", date: "Introduza uma data.",
    numberRange: "Introduza um número {bounds}.", dateBetween: "Introduza uma data entre {min} e {max}.", dateMin: "Introduza uma data a partir de {min}.",
    dateMax: "Introduza uma data até {max}.", length: "Introduza {bounds} caracteres.", verbChoose: "Escolha", verbAttach: "Anexe", verbAnswer: "Responda a",
    unitOption: "opção", unitOptions: "opções", unitFile: "ficheiro", unitFiles: "ficheiros", unitRow: "linha", unitRows: "linhas",
    boundsBetween: "entre {min} e {max}", boundsExactly: "exatamente {min}", boundsMin: "pelo menos {min}", boundsMax: "no máximo {max}",
    slider: "Escolha um valor de {min} a {max}.", sliderStep: "Escolha um valor de {min} a {max} em passos de {step}.", tagsList: "Escolha da lista.",
    tagsOnce: "Cada entrada só pode ser adicionada uma vez.", tagsMax: "Adicione no máximo {max} entradas.", fieldRequired: "{label} é obrigatório.",
    fieldNumber: "{label}: introduza um número.", fieldEmail: "{label}: introduza um endereço de email válido.", repeatMin: "Adicione pelo menos {n} {unit}.",
    repeatMax: "Adicione no máximo {n} {unit}.", unitItem: "item", unitItems: "itens", cellText: "{row}, {column}: é esperado texto.",
    cellNumber: "{row}, {column}: introduza um número.", cellDropdown: "{row}, {column}: escolha uma das opções.", cellBoolean: "{row}, {column}: escolha sim ou não.",
    cellRequired: "{row}: {column} é obrigatório.",
  },
};

export default pt;
