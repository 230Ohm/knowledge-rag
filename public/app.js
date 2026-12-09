const key = document.querySelector("#key");
const area = document.querySelector("#text");
const form = document.querySelector("#query");
const message = document.querySelector("#message");
const results = document.querySelector("#results");
const controls = document.querySelector("#controls");
const status = document.querySelector("#admin-message");
const importer = document.querySelector("#local-import");
const hosted = document.querySelector("#hosted-controls");
const files = document.querySelector("#notes");
const importStatus = document.querySelector("#import-message");
const importButton = document.querySelector("#import-button");

fetch("/runtime", { cache: "no-store" }).then(response => response.json()).then(runtime => {
  importer.hidden = !runtime.local;
  hosted.hidden = runtime.local;
  if (runtime.local) {
    form.querySelector('button[value="ask"]').textContent = "Find evidence for a question";
    form.querySelector('button[value="verify_claims"]').textContent = "Find evidence for claims";
  }
}).catch(() => {});

importButton.addEventListener("click", async () => {
  if (!files.files.length) {
    importStatus.textContent = "Choose a Markdown or text file first.";
    return;
  }
  importButton.disabled = true;
  const outcomes = [];
  for (const file of files.files) {
    try {
      if (file.size > 48_000) throw new Error("File exceeds the 48 KB limit.");
      const result = await api("/api/import", { name: file.name, text: await file.text() });
      outcomes.push(result.title + ": " + result.excerpts + " excerpts");
    } catch (error) {
      outcomes.push(file.name + ": " + error.message);
    }
  }
  importStatus.textContent = outcomes.join(" · ");
  importButton.disabled = false;
});
const adminResult = document.querySelector("#admin-result");

const reasons = {
  authorization_required: "Enter your access key.",
  access_denied: "This key cannot access the requested operation.",
  source_out_of_scope: "That source is unavailable for this deployment.",
  local_evidence_only: "Here are the matching excerpts. For generated answers, use this server from Codex.",
  invalid_note: "Choose a .md or .txt file smaller than 48 KB.",
  local_note_limit: "The local session already contains 50 notes.",
  ask_disabled: "Checked answers are disabled. These are verified excerpts.",
  no_verified_evidence: "No currently verified evidence matched the question.",
  inference_or_validation_unavailable: "The answer could not be checked. These are verified excerpts.",
  verification_unavailable: "Claims could not be checked. These are verified excerpts.",
};

async function api(path, payload) {
  const response = await fetch(path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + key.value.trim(), "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    cache: "no-store",
  });
  const value = await response.json();
  if (!response.ok) throw new Error(reasons[value.error] ?? "The service could not complete the request.");
  return value;
}

function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function sourceLink(evidence) {
  const link = new URL(evidence.url, location.origin);
  if (link.origin === location.origin && (link.pathname.startsWith("/fixtures/") || link.pathname.startsWith("/local-sources/"))) {
    const button = node("button", "View excerpt from " + evidence.title);
    button.type = "button";
    button.addEventListener("click", async () => {
      try {
        const source = await api(link.pathname);
        message.textContent = "Showing " + source.title;
        results.prepend(node("blockquote", source.excerpt));
      } catch (error) { message.textContent = error.message; }
    });
    return button;
  }
  const anchor = node("a", evidence.title);
  if (link.protocol === "https:" && ["notion.so", "www.notion.so", "app.notion.com"].includes(link.hostname)) {
    anchor.href = link.href;
    anchor.rel = "noopener noreferrer";
  }
  return anchor;
}

function render(value) {
  results.replaceChildren();
  const entries = new Map((value.evidence ?? []).map(entry => [entry.id, entry]));
  if (value.mode === "checked") {
    results.append(node("h2", "Claim checks"));
    if (!value.judgments.length) results.append(node("p", "The available evidence does not support an answer."));
    for (const judgment of value.judgments) {
      const labels = { supported: "Supported", contradicted: "Contradicted or conflicting", insufficient: "Insufficient evidence" };
      const item = node("article", "");
      item.append(node("strong", labels[judgment.status] ?? "Unchecked"), node("p", judgment.claim));
      for (const citation of judgment.evidence) {
        item.append(node("blockquote", citation.quote));
        const entry = entries.get(citation.id);
        if (entry) item.append(sourceLink(entry));
      }
      results.append(item);
    }
  }
  if (entries.size) results.append(node("h2", "Evidence"));
  for (const entry of entries.values()) {
    const item = node("article", "");
    item.append(sourceLink(entry));
    if (entry.section) item.append(node("p", entry.section));
    item.append(node("blockquote", entry.excerpt));
    results.append(item);
  }
  const fallback = reasons[value.reason] ?? (value.reason ? "The request returned evidence without a checked answer." : "");
  message.textContent = [
    fallback || (!entries.size && value.mode !== "checked" ? "No verified evidence matched." : ""),
    value.withheld ? value.withheld + " candidate excerpts were withheld. Sync or check source access." : "",
  ].filter(Boolean).join(" ");
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.submitter;
  const operation = button?.value || "search";
  const question = area.value.trim();
  const payload = operation === "verify_claims" ? { claims: question.split("\n").map(line => line.trim()).filter(Boolean) } : { query: question };
  results.replaceChildren();
  message.textContent = operation === "search" ? "Searching sources…" : "Checking evidence…";
  for (const control of form.querySelectorAll("button")) control.disabled = true;
  try { render(await api("/api/" + operation, payload)); }
  catch (error) { message.textContent = error.message; }
  finally { for (const control of form.querySelectorAll("button")) control.disabled = false; }
});

controls.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  status.textContent = "Loading…";
  button.disabled = true;
  try {
    const payload = action === "status" ? undefined : action === "sync" ? { source: button.dataset.source } : {};
    adminResult.textContent = JSON.stringify(await api("/api/" + action, payload), null, 2);
    status.textContent = ["sync", "evaluate"].includes(action) ? "Request accepted. Refresh status for progress." : "";
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
