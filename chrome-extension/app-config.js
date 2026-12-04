// The public extension records and exports independently of a web service.
// Private deployments may supply a companion origin when building a package.
export const APP_ORIGIN = "";
// Public OAuth client IDs for OneDrive and legacy Google web clients.
// The Google Chrome Extension client is set in the manifest's oauth2 entry.
// Client IDs stored by older versions still take precedence over these.
export const CLOUD_CLIENT_IDS = { onedrive: "cfd91c66-382e-4364-a326-011f79056b96", gdrive: "" };
// Hosted page with Google's folder picker. Empty disables it; Google Drive
// then offers only the suggested OwnScreen folder.
export const GOOGLE_FOLDER_PICKER_URL = "https://ownscreen.sternberg-consulting.com/drive-folder.html";
// Feedback service (feedback-worker/) and the hosted page that runs its bot
// check. Empty disables sending from the form; it then opens the mail app.
export const FEEDBACK_ENDPOINT = "https://ownscreen-feedback.sternberg-consulting.com/";
export const FEEDBACK_CHECK_URL = "https://ownscreen.sternberg-consulting.com/feedback-check.html";
