// Red-flag symptoms: whatever the model answers, the chat also shows "call 103 now".
// Deliberately simple and broad — a false alarm costs a card; a miss could cost much more.
const RED_FLAGS: RegExp[] = [
  // Uzbek (Latin)
  /ko'?krag\w*\s+(\w+\s+)?(og'ri|sanch|siqil|achish)/, /yurag\w*\s+(\w+\s+)?(og'ri|sanch|siqil|to'xta)/,
  /nafas\s+(ololma|ola\s+olma|yetishma|qisil|bo'g'il)/, /bo'g'ilyap/, /hush\w*\s+(\w+\s+)?(ket|yo'qot)/,
  /behush/, /tutqanoq/, /qon\s+(qus|ket)/, /yuz\w*\s+(\w+\s+)?shish/, /tomog'\w*\s+(\w+\s+)?shish/, /falaj/,
  /o'zimni\s+o'ldir/,
  // Uzbek (Cyrillic)
  /кўкраг\w*\s+(\w+\s+)?(оғри|санч|сиқил)/, /нафас\s+(ололма|етишма)/, /ҳуш\w*\s+(\w+\s+)?кет/,
  // Russian
  /бол\w*\s+(\w+\s+)?(в\s+)?груд/, /груд\w*\s+(\w+\s+)?(бол|давит|жжёт|жжет)/, /не\s+могу\s+дыш/, /задыха/, /теря\w*\s+сознан/, /обморок/, /судорог/,
  // English
  /chest\s+pain/, /can'?t\s+breathe/, /short(ness)?\s+of\s+breath/, /faint/, /passing\s+out/, /seizure/,
];

export function isEmergency(text: string): boolean {
  const s = String(text || '').toLowerCase().replace(/[‘’ʻʼ`]/g, "'");
  return RED_FLAGS.some(r => r.test(s));
}
