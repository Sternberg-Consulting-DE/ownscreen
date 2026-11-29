// "Feedback" links open a prefilled GitHub issue form for bugs and ideas;
// data-feedback="bug" preselects the bug option of the form's "kind" dropdown.
export const PROJECT_URL = "https://github.com/Sternberg-Consulting-DE/ownscreen";

const KINDS = { bug: "Something doesn't work (bug)" };

export function feedbackUrl({ version = "", browser = "", kind = "" } = {}) {
  const url = new URL(`${PROJECT_URL}/issues/new`);
  url.searchParams.set("template", "feedback.yml");
  if (KINDS[kind]) url.searchParams.set("kind", KINDS[kind]);
  if (version) url.searchParams.set("version", version);
  if (browser) url.searchParams.set("browser", browser);
  return url.href;
}

function browserName(agent = "") {
  const chrome = agent.match(/Chrome\/(\d+)/);
  return chrome ? `Chrome ${chrome[1]}` : "";
}

export function wireFeedbackLinks(root = document) {
  const details = { version: globalThis.chrome?.runtime?.getManifest?.().version, browser: browserName(navigator.userAgent) };
  for (const link of root.querySelectorAll("a[data-feedback]")) {
    link.href = feedbackUrl({ ...details, kind: link.dataset.feedback });
    link.target = "_blank";
    link.rel = "noopener";
  }
}
