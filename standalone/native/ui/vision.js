const get = id => document.getElementById(id);
const dialog = get("vision"),
  provider = get("visionProvider"),
  preview = get("visionPreview"),
  model = get("visionModel"),
  installed = get("visionLocal"),
  question = get("visionQuestion"),
  answer = get("visionAnswer"),
  send = get("visionSend"),
  close = get("visionClose"),
  notice = get("visionNotice"),
  result = get("visionResult");
const { invoke } = window.__TAURI__.core;
const status = text => {
  get("visionStatus").textContent = text;
};
let busy = false,
  account = "";
const local = () => provider.value === "ollama";
function controls() {
  close.disabled =
    provider.disabled =
    installed.disabled =
    model.disabled =
    question.disabled =
      busy;
  send.disabled = busy || !question.value.trim() || !(local() ? installed.value : account);
}
async function task(label, action) {
  if (busy) return;
  busy = true;
  controls();
  status(label);
  try {
    await action();
  } catch (error) {
    status(String(error));
  } finally {
    busy = false;
    controls();
  }
}
function reset() {
  account = model.value = answer.value = notice.textContent = "";
  installed.replaceChildren();
  result.hidden = installed.parentElement.hidden = model.parentElement.hidden = true;
  send.textContent = "Analyze image";
  status("");
  controls();
}
provider.onchange = () => {
  reset();
  if (!provider.value) return;
  task("Checking connection…", async () => {
    if (local()) {
      const names = await invoke("local_models");
      installed.replaceChildren(
        new Option("Choose a model", ""),
        ...names.map(n => new Option(n, n)),
      );
      installed.parentElement.hidden = false;
      notice.textContent = "Runs on this computer. Choose a model that supports images.";
      send.textContent = "Analyze locally";
    } else {
      account = await invoke("assistant_status", { provider: provider.value });
      model.parentElement.hidden = false;
      model.value = localStorage.getItem("ownscreen.model." + provider.value) || "";
      notice.textContent = "Online analysis via " + account + ". This uses your plan allowance.";
      send.textContent = "Send image to " + account;
    }
    status("");
  });
};
question.oninput = installed.onchange = controls;
send.onclick = () =>
  task("Analyzing…", async () => {
    result.hidden = true;
    answer.value = "";
    const analysis = {
      provider: provider.value,
      account,
      model: local() ? installed.value : model.value.trim(),
      question: question.value.trim(),
      image: preview.src.split(",")[1],
      consent: true,
    };
    answer.value = await invoke("analyze_image", { analysis });
    result.hidden = false;
    status("Review the answer before using it.");
    answer.scrollIntoView({ block: "nearest" });
  });
get("visionCopy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(answer.value);
    status("Copied.");
  } catch {
    answer.select();
    status("Copy the selected answer manually.");
  }
};
close.onclick = () => dialog.close();
dialog.oncancel = event => {
  if (busy) event.preventDefault();
};
dialog.onclose = () => {
  preview.removeAttribute("src");
  question.value = "";
  provider.replaceChildren();
  reset();
};

async function snapshot(canvas) {
  const scale = Math.min(1, 1568 / Math.max(canvas.width, canvas.height));
  const copy = document.createElement("canvas");
  copy.width = Math.max(1, Math.round(canvas.width * scale));
  copy.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = copy.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, copy.width, copy.height);
  ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
  const blob = await new Promise(resolve => copy.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob || blob.type !== "image/jpeg" || blob.size > 3750000)
    throw Error("Resize this image before analyzing it.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
export async function inspect(canvas) {
  reset();
  const only = await invoke("local_only").catch(() => true);
  provider.replaceChildren(
    new Option("Choose a provider", ""),
    new Option("Ollama · local", "ollama"),
  );
  if (only === false)
    provider.append(new Option("ChatGPT plan", "codex"), new Option("Claude plan", "claude"));
  else notice.textContent = "Local-only mode is active. Online providers are disabled.";
  question.value = "Describe this image and summarize its visible text.";
  preview.src = await snapshot(canvas);
  await preview.decode();
  dialog.showModal();
  const plan = window.connections.plan();
  if (only !== false || !plan) return;
  provider.value = plan;
  provider.onchange();
}
