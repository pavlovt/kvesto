import type { LocalePack } from "../i18n.js";

const ja: LocalePack = {
  labels: {
    loadFailed: "アンケートを読み込めませんでした。", retry: "再試行",
    unsubscribe: "このアンケートの招待とリマインダーを停止する", unsubscribed: "今後これらのメッセージは届きません。", unsubscribeInvalid: "このリンクは無効になりました。", unsubscribeFailed: "問題が発生しました。もう一度お試しください。",
    next: "次へ", prev: "戻る", complete: "送信", completed: "ありがとうございました。回答を記録しました。", yes: "はい", no: "いいえ",
    moveUp: "上へ", moveDown: "下へ", keepOrder: "この順番のままにする", rankingHint: "項目をドラッグするか、矢印ボタンで並べ替えてください。",
    removeFile: "削除", addItem: "追加", removeItem: "削除", itemTitle: "項目 {n}", uploading: "アップロード中…", notSet: "未設定",
    selected: "選択済み", clearSignature: "消去", signed: "署名しました。", progress: "{n} / {total}", progressLabel: "進捗",
    score: "あなたのスコア：{score} / {max}", passed: "合格です。", failed: "今回は不合格です。", correctAnswer: "正解：{answer}", yourAnswer: "あなたの回答：{answer}", timeLeft: "残り時間：{time}", scoreLater: "スコアは後でお知らせします。",
    errorSummary: "次の回答を確認してください：", typeToSign: "署名するには氏名を入力してください",
    rankPosition: "{item}：{total} 件中 {n} 位",
    recordAudio: "録音", recordVideo: "録画", recordAgain: "撮り直す", stopRecording: "停止", deleteRecording: "録音を削除", recordingNow: "録音中… {time} / {max}", recorded: "録音しました。", recordingFailed: "録音できません: {error}", recordingUnsupported: "このブラウザーではここで録音できません。ファイルを選んでください。", chooseRecording: "またはファイルを選ぶ",
  },
  messages: {
    required: "この質問は必須です。", chooseOne: "選択肢から 1 つ選んでください。", chooseMany: "選択肢から選んでください。",
    rating: "{min} から {max} の評価を選んでください。", yesNo: "はいかいいえを選んでください。", matrixOne: "各行で 1 つの列を選んでください。",
    matrixMany: "各行で列から選んでください。", matrixMissing: "すべての行に回答してください（未回答：{rows}）。", rank: "各項目を 1 回ずつ順位付けしてください。",
    pictureOne: "画像を 1 つ選んでください。", pictureMany: "画像から選んでください。", fileOne: "添付できるファイルは 1 つだけです。", fileMax: "添付できるファイルは最大 {max} 個です。",
    fileType: "「{name}」は使用できないファイル形式です。", fileSize: "「{name}」は {size} を超えています。", uploadFailed: "アップロードに失敗しました：{error}",
    readOnly: "この回答は変更できません。", invalid: "この回答は無効です。", format: "正しい形式で入力してください。",
    email: "有効なメールアドレスを入力してください。", url: "有効なウェブアドレス（http または https）を入力してください。", number: "数値を入力してください。", date: "日付を入力してください。",
    numberRange: "{bounds}の数値を入力してください。", dateBetween: "{min} から {max} までの日付を入力してください。", dateMin: "{min} 以降の日付を入力してください。",
    dateMax: "{max} 以前の日付を入力してください。", length: "{bounds}文字で入力してください。", count: "{bounds}{unit}{verb}ください。",
    verbChoose: "選んで", verbAttach: "添付して", verbAnswer: "回答して", unitOption: "つ", unitOptions: "つ", unitFile: "個のファイルを", unitFiles: "個のファイルを", unitRow: "行に", unitRows: "行に",
    boundsBetween: "{min}〜{max} ", boundsExactly: "ちょうど {min} ", boundsMin: "{min} 以上", boundsMax: "{max} 以下",
    slider: "{min} から {max} の値を選んでください。", sliderStep: "{min} から {max} の値を {step} 刻みで選んでください。", tagsList: "リストから選んでください。",
    tagsOnce: "同じ項目は 1 回しか追加できません。", tagsMax: "追加できるのは最大 {max} 個です。", fieldRequired: "{label}は必須です。",
    fieldNumber: "{label}：数値を入力してください。", fieldEmail: "{label}：有効なメールアドレスを入力してください。", repeatMin: "{n} {unit}以上追加してください。",
    repeatMax: "追加できるのは最大 {n} {unit}です。", unitItem: "件", unitItems: "件", cellText: "{row}、{column}：テキストを入力してください。",
    cellNumber: "{row}、{column}：数値を入力してください。", cellDropdown: "{row}、{column}：選択肢から 1 つ選んでください。", cellBoolean: "{row}、{column}：はいかいいえを選んでください。",
    cellRequired: "{row}：{column}は必須です。",
  },
};

export default ja;
