/** Hard-wraps prose at a width, for the plain-text part. Words longer than the width are left whole. */
export function wrap(text: string, width = 72): string {
  return text
    .split("\n")
    .map((line) => {
      if (line.length <= width) return line;
      const words = line.split(" ");
      const lines: string[] = [];
      let current = "";
      for (const word of words) {
        if (current !== "" && current.length + 1 + word.length > width) {
          lines.push(current);
          current = word;
        } else {
          current = current === "" ? word : `${current} ${word}`;
        }
      }
      if (current !== "") lines.push(current);
      return lines.join("\n");
    })
    .join("\n");
}
