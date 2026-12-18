// Labels and model suggestions are plain text even in a downloaded Markdown file.
export function inlineText(value: string) {
  return value.replace(/[\r\n\t]+/gu, " ").replace(/[\\`*_{}[\]<>|~&]/gu, "\\$&")
}
