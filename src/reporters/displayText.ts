// External names and JSON pointers must stay on a single line in terminal and CI output.
export function displayText(value: string): string {
  return value.replace(
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
  );
}
