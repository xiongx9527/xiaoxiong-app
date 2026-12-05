/** 识别文本是否含有效内容（中日韩文字/字母/数字）；纯标点/空白不算，不送 LLM */
export function hasMeaningfulText(text: string): boolean {
  return !!text.trim() && /[\u4e00-\u9fa5a-zA-Z0-9]/.test(text);
}
