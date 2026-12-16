// desktop/services/startupFailure.js
//
// What happens with a start that failed for a reason other than the library move (that one has its own report and words,
// see mongoImport.js): the report main.js sends, and the text of the dialog.

/** 0xC0000135: Windows could not load a DLL the program needs. It prints nothing. */
const DLL_NOT_FOUND = 0xc0000135;
const OUTPUT_TAIL = 1800; // crashReporter cuts every string at 2000, from the start: keep the END, where the error is

/** The last whole lines of a long output: a line cut in the middle could keep half a user name past the scrubber. */
function outputTail(output) {
  if (output.length <= OUTPUT_TAIL) return output;
  const cut = output.slice(-OUTPUT_TAIL);
  const newline = cut.indexOf("\n");
  return newline < 0 ? "" : cut.slice(newline + 1);
}

/** What goes to crashReporter.capture(), which scrubs every string. initdb's exit code and output travel with it. */
function startupFailureReport({ error, version }) {
  const report = {
    error: error instanceof Error ? error : undefined,
    message: String(error?.message ?? error),
    where: "startup.failed",
    level: "fatal",
    tags: { app_version: version },
  };
  if (typeof error?.exitCode === "number") {
    report.tags.initdb_exit = String(error.exitCode);
    report.extra = { initdbExitCode: error.exitCode, initdbOutput: outputTail(String(error.output ?? "")) };
  }
  return report;
}

/** The dialog's text: one plain line of what to do, that nothing was lost, then the first line of the reason. */
function startupFailureText(error, logPath) {
  const hint = error?.exitCode === DLL_NOT_FOUND ? "A file RoninArc needs is missing. Install the latest RoninArc again." : "Restart your PC and try again. If it happens again, install the latest RoninArc.";
  const reason = String(error?.message ?? error ?? "").split(/\r?\n/)[0].replace(/:\s*$/, "").trim();
  return [`RoninArc's database or background service could not be started. ${hint}`, "Your library was not changed.", reason, `Details are in ${logPath}`].filter(Boolean).join("\n\n");
}

module.exports = { startupFailureReport, startupFailureText, DLL_NOT_FOUND };
