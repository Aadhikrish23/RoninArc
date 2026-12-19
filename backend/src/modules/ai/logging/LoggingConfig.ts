import path from "path";
import { get } from "../../../shared/config";
import { logDir } from "../../../shared/logging/logger";
import { overridable } from "../../../shared/overridable";

export const LoggingConfig = overridable({
  // Next to the app's own logs (LOG_DIR): in the packaged app that's the user's app-data folder,
  // which survives reinstalling and is what a problem report collects. Before 1.0.2 these lived
  // in the install folder, so an update wiped them.
  get LOGS_BASE_DIR() {
    return path.join(logDir(), "ai");
  },

  // Older day folders are deleted, and the oldest go first once the folder passes the size cap.
  get RETENTION_DAYS() {
    return Number(get("AI_LOG_RETENTION_DAYS")) || Number(get("LOG_RETENTION_DAYS")) || 14;
  },
  get MAX_TOTAL_BYTES() {
    return (Number(get("AI_LOG_MAX_MB")) || 150) * 1024 * 1024;
  },

  // Maximum length of the request text snippet allowed in the log filename
  MAX_FILENAME_REQUEST_LENGTH: 30,

  // Keep console tracing concise
  CONSOLE_CONCISE: true,
});
