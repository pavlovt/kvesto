import type { LocalePack } from "../i18n.js";

const zh: LocalePack = {
  labels: {
    loadFailed: "无法加载问卷。", retry: "重试",
    unsubscribe: "停止接收此问卷的邀请和提醒", unsubscribed: "您将不再收到这些消息。", unsubscribeInvalid: "此链接已失效。", unsubscribeFailed: "出了点问题，请重试。",
    next: "下一步", prev: "上一步", complete: "提交", completed: "谢谢！您的回答已记录。", yes: "是", no: "否",
    moveUp: "上移", moveDown: "下移", keepOrder: "保持此顺序", rankingHint: "拖动项目或使用箭头按钮进行排序。",
    removeFile: "删除", addItem: "添加", removeItem: "删除", itemTitle: "第 {n} 项", uploading: "正在上传…", notSet: "未设置",
    selected: "已选", clearSignature: "清除", signed: "已签名。", progress: "{n} / {total}", progressLabel: "进度",
    score: "您的得分：{score} / {max}。", passed: "您已通过。", failed: "这次未通过。", correctAnswer: "正确答案：{answer}", yourAnswer: "您的答案：{answer}", timeLeft: "剩余时间：{time}", scoreLater: "您的成绩稍后公布。",
    errorSummary: "请检查以下回答：", typeToSign: "输入您的全名以签名",
    rankPosition: "{item}：第 {n} 位，共 {total} 位",
    recordAudio: "录制", recordVideo: "录制视频", recordAgain: "重新录制", stopRecording: "停止", deleteRecording: "删除录音", recordingNow: "正在录制… {time} / {max}", recorded: "已录制。", recordingFailed: "无法录制：{error}", recordingUnsupported: "此浏览器无法在这里录制。请改为选择文件。", chooseRecording: "或选择文件",
  },
  messages: {
    required: "此题为必答题。", chooseOne: "请选择一个选项。", chooseMany: "请从选项中选择。",
    rating: "请选择 {min} 到 {max} 的评分。", yesNo: "请选择是或否。", matrixOne: "请在每一行选择一列。",
    matrixMany: "请在每一行从各列中选择。", matrixMissing: "请回答每一行（缺少：{rows}）。", rank: "每个项目必须且只能排序一次。",
    pictureOne: "请选择一张图片。", pictureMany: "请从图片中选择。", fileOne: "只能附加一个文件。", fileMax: "最多附加 {max} 个文件。",
    fileType: "“{name}”不是允许的文件类型。", fileSize: "“{name}”超过 {size}。", uploadFailed: "上传失败：{error}",
    readOnly: "此答案不能更改。", invalid: "此答案无效。", format: "请按要求的格式输入。",
    email: "请输入有效的电子邮件地址。", url: "请输入有效的网址（http 或 https）。", number: "请输入数字。", date: "请输入日期。",
    numberRange: "请输入{bounds}的数字。", dateBetween: "请输入 {min} 到 {max} 之间的日期。", dateMin: "请输入 {min} 或之后的日期。",
    dateMax: "请输入 {max} 或之前的日期。", length: "请输入{bounds}个字符。", count: "请{verb}{bounds}{unit}。",
    verbChoose: "选择", verbAttach: "附加", verbAnswer: "回答", unitOption: "个选项", unitOptions: "个选项", unitFile: "个文件", unitFiles: "个文件", unitRow: "行", unitRows: "行",
    boundsBetween: " {min} 到 {max} ", boundsExactly: "正好 {min} ", boundsMin: "至少 {min} ", boundsMax: "最多 {max} ",
    slider: "请选择 {min} 到 {max} 之间的值。", sliderStep: "请选择 {min} 到 {max} 之间、步长为 {step} 的值。", tagsList: "请从列表中选择。",
    tagsOnce: "每个条目只能添加一次。", tagsMax: "最多添加 {max} 个条目。", fieldRequired: "{label}为必填项。",
    fieldNumber: "{label}：请输入数字。", fieldEmail: "{label}：请输入有效的电子邮件地址。", repeatMin: "请至少添加 {n} {unit}。",
    repeatMax: "最多添加 {n} {unit}。", unitItem: "项", unitItems: "项", cellText: "{row}，{column}：需要文本。",
    cellNumber: "{row}，{column}：请输入数字。", cellDropdown: "{row}，{column}：请选择一个选项。", cellBoolean: "{row}，{column}：请选择是或否。",
    cellRequired: "{row}：{column}为必填项。",
  },
};

export default zh;
