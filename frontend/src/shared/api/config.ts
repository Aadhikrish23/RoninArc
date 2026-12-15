// The desktop app's preload names the backend only when it is not on the default port (see desktop/preload.js).
export const API_BASE_URL = (typeof window !== "undefined" ? window.electronAPI?.backendUrl : undefined) || import.meta.env.VITE_API_BASE_URL || "http://localhost:5000";
