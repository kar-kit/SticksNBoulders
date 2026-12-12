/** "27 Nov", from an instant or a YYYY-MM-DD day key (read as a local day, as the Bodyweight screen does). */
export function shortDate(when: number | string): string {
  let date: Date;
  if (typeof when === "string") {
    const [year, month, day] = when.split("-").map(Number);
    date = new Date(year, (month ?? 1) - 1, day ?? 1);
  } else {
    date = new Date(when);
  }
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
