/**
 * Output routing for `--json`.
 *
 * A machine-readable mode is only useful if stdout carries the payload and
 * nothing else, so in JSON mode the human progress narration moves to stderr
 * rather than being dropped — a scripted `pull` stays observable in a terminal
 * while `$(payload-content pull --json)` still parses.
 *
 * Warnings and errors already go to stderr via console.warn/console.error and
 * need no routing; this module only concerns the progress chatter that would
 * otherwise land in the middle of a JSON document.
 */

let jsonMode = false;

export function setJsonOutput(enabled: boolean): void {
  jsonMode = enabled;
}

export function isJsonOutput(): boolean {
  return jsonMode;
}

/** Human-facing progress: stdout normally, stderr when stdout is reserved for JSON. */
export function progress(message: string): void {
  if (jsonMode) console.error(message);
  else console.log(message);
}

/** Write the machine-readable result. Always stdout, always the only thing there. */
export function emitJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

// C0 controls except tab and newline, DEL, and C1 controls (0x9b is a one-byte CSI).
// oxlint-disable-next-line no-control-regex -- matching them is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

function escapeControlChars(text: string): string {
  return text.replace(
    CONTROL_CHARS,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * Make what the CLI prints through `console` show control characters as
 * `\u001b`-style escapes. Content comes from the CMS (titles, rich text, error
 * messages), and an escape sequence in it would otherwise be run by the
 * terminal: clearing the screen, retitling the window or writing the clipboard.
 * The streams themselves stay raw, so readline's cursor codes for a prompt
 * still work. JSON output is unchanged, since JSON.stringify already escapes these.
 */
export function guardTerminalOutput(): void {
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    const print = console[method].bind(console);
    console[method] = (...args: unknown[]) =>
      print(...args.map((arg) => (typeof arg === "string" ? escapeControlChars(arg) : arg)));
  }
}
