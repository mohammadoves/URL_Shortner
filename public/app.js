const authView = document.querySelector("#authView");
const dashboard = document.querySelector("#dashboard");
const authForm = document.querySelector("#authForm");
const authMessage = document.querySelector("#authMessage");
const createForm = document.querySelector("#createForm");
const createMessage = document.querySelector("#createMessage");
const linksList = document.querySelector("#linksList");
const authModes = document.querySelectorAll(".switch");
const analyticsDialog = document.querySelector("#analyticsDialog");
let token = localStorage.getItem("linkwell-token");
let authMode = "login";

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body) headers["Content-Type"] = "application/json";
  const response = await fetch(path, { ...options, headers });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Something went wrong. Please try again.");
  return body;
}

function setAuthenticated(email) {
  authView.classList.add("hidden");
  dashboard.classList.remove("hidden");
  const accountArea = document.querySelector("#accountArea");
  accountArea.replaceChildren();
  const label = document.createElement("span");
  label.textContent = email;
  label.style.marginRight = "14px";
  const logout = document.createElement("button");
  logout.className = "button quiet";
  logout.textContent = "Sign out";
  logout.addEventListener("click", () => {
    localStorage.removeItem("linkwell-token");
    token = null;
    location.reload();
  });
  accountArea.append(label, logout);
  loadLinks();
}

authModes.forEach((button) => button.addEventListener("click", () => {
  authMode = button.dataset.mode;
  authModes.forEach((item) => item.classList.toggle("active", item === button));
  document.querySelector("#authTitle").textContent = authMode === "login" ? "Welcome back" : "Create your account";
  document.querySelector("#authSubmit").textContent = authMode === "login" ? "Sign in" : "Create account";
  authMessage.textContent = "";
}));

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authMessage.textContent = "";
  const form = Object.fromEntries(new FormData(authForm));
  try {
    const result = await api(`/api/auth/${authMode === "login" ? "login" : "register"}`, {
      method: "POST",
      body: JSON.stringify(form)
    });
    token = result.token;
    localStorage.setItem("linkwell-token", token);
    setAuthenticated(result.user.email);
  } catch (error) {
    authMessage.textContent = error.message;
  }
});

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  createMessage.textContent = "";
  const values = Object.fromEntries(new FormData(createForm));
  if (!values.customCode) delete values.customCode;
  try {
    const result = await api("/api/urls", { method: "POST", body: JSON.stringify(values) });
    createForm.reset();
    createMessage.style.color = "#2d9974";
    createMessage.textContent = `Created ${result.url.shortUrl}`;
    await loadLinks();
  } catch (error) {
    createMessage.style.color = "#c04c4c";
    createMessage.textContent = error.message;
  }
});

document.querySelector("#refreshButton").addEventListener("click", loadLinks);
document.querySelector("#closeDialog").addEventListener("click", () => analyticsDialog.close());

async function loadLinks() {
  try {
    const { urls } = await api("/api/urls");
    document.querySelector("#linkCount").textContent = urls.length;
    document.querySelector("#totalClicks").textContent = urls.reduce((sum, item) => sum + item.clicks, 0).toLocaleString();
    linksList.replaceChildren(...urls.map(renderLink));
    document.querySelector("#emptyState").classList.toggle("hidden", urls.length !== 0);
  } catch (error) {
    if (error.message.includes("token")) {
      localStorage.removeItem("linkwell-token");
      token = null;
      location.reload();
    } else {
      createMessage.textContent = error.message;
    }
  }
}

function renderLink(url) {
  const card = document.createElement("article");
  card.className = "card link-card";
  const details = document.createElement("div");
  const top = document.createElement("div");
  top.className = "link-top";
  const shortLink = document.createElement("a");
  shortLink.className = "short-link";
  shortLink.href = url.shortUrl;
  shortLink.target = "_blank";
  shortLink.rel = "noopener noreferrer";
  shortLink.textContent = url.shortUrl;
  const status = document.createElement("span");
  status.className = `status${url.active ? "" : " disabled"}`;
  status.textContent = url.active ? "Active" : "Disabled";
  top.append(shortLink, status);
  const destination = document.createElement("p");
  destination.className = "destination";
  destination.textContent = url.destinationUrl;
  details.append(top, destination);

  const controls = document.createElement("div");
  controls.className = "link-meta";
  const clicks = document.createElement("span");
  clicks.className = "click-count";
  clicks.innerHTML = `<strong>${Number(url.clicks).toLocaleString()}</strong> clicks`;
  const analytics = makeButton("↗", "View analytics", () => showAnalytics(url));
  const edit = makeButton("✎", "Edit destination", () => editLink(url));
  const toggle = makeButton(url.active ? "Ⅱ" : "▶", url.active ? "Disable link" : "Enable link", () => toggleLink(url));
  const remove = makeButton("×", "Delete link", () => deleteLink(url));
  controls.append(clicks, analytics, edit, toggle, remove);
  card.append(details, controls);
  return card;
}

function makeButton(text, label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.addEventListener("click", action);
  return button;
}

async function editLink(url) {
  const destinationUrl = window.prompt("Update the destination URL:", url.destinationUrl);
  if (destinationUrl === null) return;
  try {
    await api(`/api/urls/${url.id}`, { method: "PATCH", body: JSON.stringify({ destinationUrl }) });
    await loadLinks();
  } catch (error) {
    window.alert(error.message);
  }
}

async function toggleLink(url) {
  try {
    await api(`/api/urls/${url.id}`, { method: "PATCH", body: JSON.stringify({ active: !url.active }) });
    await loadLinks();
  } catch (error) {
    window.alert(error.message);
  }
}

async function deleteLink(url) {
  if (!window.confirm(`Delete ${url.shortUrl}? Its analytics will also be removed.`)) return;
  try {
    await api(`/api/urls/${url.id}`, { method: "DELETE" });
    await loadLinks();
  } catch (error) {
    window.alert(error.message);
  }
}

async function showAnalytics(url) {
  const content = document.querySelector("#analyticsContent");
  content.textContent = "Loading analytics…";
  analyticsDialog.showModal();
  try {
    const { analytics } = await api(`/api/urls/${url.id}/analytics`);
    content.replaceChildren();
    const total = document.createElement("div");
    total.className = "analytics-total";
    const count = document.createElement("strong");
    count.textContent = analytics.total.toLocaleString();
    const caption = document.createElement("span");
    caption.textContent = `total clicks for ${url.code}`;
    total.append(count, caption);
    content.append(total);
    addAnalyticsSection(content, "Recent activity", analytics.byDay.map((item) => [item.date, `${item.clicks} clicks`]));
    addAnalyticsSection(content, "Top referrers", analytics.topReferrers.map((item) => [item.referrer, `${item.clicks} clicks`]));
  } catch (error) {
    content.textContent = error.message;
  }
}

function addAnalyticsSection(container, title, rows) {
  const heading = document.createElement("h3");
  heading.className = "analytics-subtitle";
  heading.textContent = title;
  container.append(heading);
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "empty-analytics";
    empty.textContent = "No activity yet.";
    container.append(empty);
    return;
  }
  rows.forEach(([label, value]) => {
    const row = document.createElement("div");
    row.className = "analytics-row";
    const name = document.createElement("span");
    name.textContent = label;
    const count = document.createElement("strong");
    count.textContent = value;
    row.append(name, count);
    container.append(row);
  });
}

if (token) {
  api("/api/auth/me")
    .then(({ user }) => setAuthenticated(user.email))
    .catch(() => {
      localStorage.removeItem("linkwell-token");
      token = null;
    });
}
