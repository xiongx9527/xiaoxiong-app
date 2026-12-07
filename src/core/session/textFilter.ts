/** 识别文本是否含有效内容；纯标点/空白/单个字不算，不送 LLM。
 * 单字（如「我。」去标点后只剩一个字）多是静音/尾音被 ASR 误识别的碎片，不是有效指令。
 * 用结构规则判断（字符数），不硬编码具体词表。 */
export function hasMeaningfulText(text: string): boolean {
  const clean = text.trim().replace(/[\s，,。！？!?、；;：:.,~～…\-—]/g, '');
  // 中文单字 / 英文单字母都不算有效内容
  if (/^[\u4e00-\u9fa5]$/.test(clean) || /^[a-zA-Z0-9]$/.test(clean)) return false;
  return !!clean && /[\u4e00-\u9fa5a-zA-Z0-9]/.test(clean);
}
