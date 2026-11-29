const shareError = document.getElementById("shareError");
async function post(action, body) {
  const r = await fetch(location.pathname + "/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}
async function run(button, handler) {
  button.disabled = true;
  shareError.textContent = "";
  try {
    await handler();
  } catch (error) {
    shareError.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
function form(id, handler) {
  document.getElementById(id)?.addEventListener("submit", (e) => {
    e.preventDefault();
    run(e.target.querySelector("button"), handler);
  });
}
const byId = (id) => document.getElementById(id);
async function requestCode() {
  const email = byId("codeEmail").value.trim();
  const data = await post("code", { email });
  byId("codeRequestForm").hidden = true;
  byId("codeVerifyForm").hidden = false;
  byId("codeSent").textContent = `${data.message} It works for 10 minutes.`;
  byId("accessCode").value = "";
  byId("accessCode").focus();
}
form("unlockForm", async () => {
  await post("unlock", { password: byId("sharePassword").value });
  location.reload();
});
form("codeRequestForm", requestCode);
form("codeVerifyForm", async () => {
  await post("verify", { email: byId("codeEmail").value.trim(), code: byId("accessCode").value.trim() });
  location.reload();
});
byId("codeResend")?.addEventListener("click", (e) => run(e.currentTarget, requestCode));
byId("codeRestart")?.addEventListener("click", () => {
  shareError.textContent = "";
  byId("codeVerifyForm").hidden = true;
  byId("codeRequestForm").hidden = false;
  byId("codeEmail").focus();
});
