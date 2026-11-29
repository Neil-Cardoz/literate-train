const $ = (selector) => document.querySelector(selector);
const planner = $("#planner");
const result = $("#result");

function showError(selector, message) {
  const element = $(selector);
  element.textContent = message;
  element.hidden = !message;
}

planner.addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("#error", "");
  result.hidden = true;
  $("#status").textContent = "";
  if (!planner.reportValidity()) return;
  const button = planner.querySelector("button");
  button.disabled = true;
  $("#status").textContent = "Creating a practical plan…";
  try {
    const response = await fetch("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(planner))),
      signal: AbortSignal.timeout(30000),
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "The plan could not be created.");
    $("#plan-text").textContent = data.plan;
    $("#source").textContent =
      `Guidance source: ${data.source}${data.notice ? `. ${data.notice}` : ""}`;
    result.hidden = false;
    result.scrollIntoView({ block: "nearest" });
    $("#status").textContent = "Your plan is ready.";
  } catch (error) {
    showError(
      "#error",
      `${error.message || "Unable to create a plan."} Your typed details are still here; please try again.`,
    );
    $("#status").textContent = "";
  } finally {
    button.disabled = false;
  }
});

function renderPledges(pledges) {
  $("#pledge-status").textContent = pledges.length
    ? `${pledges.length} shared community pledge${pledges.length === 1 ? "" : "s"}`
    : "Be the first to share a pledge";
  $("#pledge-list").replaceChildren(
    ...pledges.map((pledge) => {
      const item = document.createElement("li");
      item.textContent = pledge.text;
      return item;
    }),
  );
}

async function loadPledges() {
  try {
    const response = await fetch("/api/items", {
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Unable to load pledges.");
    renderPledges(await response.json());
    $("#retry-pledges").hidden = true;
  } catch {
    $("#pledge-status").textContent = "Pledges are temporarily unavailable.";
    $("#retry-pledges").hidden = false;
  }
}

$("#retry-pledges").addEventListener("click", loadPledges);
$("#pledge-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("#pledge-error", "");
  const input = $("#pledge");
  const text = input.value.trim();
  if (!text)
    return showError("#pledge-error", "Write a pledge before sharing.");
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    const response = await fetch("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to share pledge.");
    if (input.value.trim() === text) input.value = "";
    renderPledges(data);
  } catch (error) {
    showError(
      "#pledge-error",
      error.message || "Unable to share pledge. Please try again.",
    );
  } finally {
    button.disabled = false;
  }
});

// HTTP remains usable if the live connection is interrupted.
let reconnectDelay = 1000;
let refreshTimer;
function connectLive() {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${location.host}/api/live`);
  socket.addEventListener("open", () => {
    reconnectDelay = 1000;
    $("#live-status").textContent = "Live updates connected.";
    socket.send(
      JSON.stringify({
        type: "core.subscribe",
        payload: {
          subscriptionId: "items",
          query: {
            collection: "items",
            limit: 100,
            orderBy: "createdAt",
            orderDir: "desc",
          },
        },
      }),
    );
  });
  socket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(event.data);
      if (
        message.type === "core.query_result" ||
        message.type === "core.record_change"
      ) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(loadPledges, 150);
      }
    } catch {
      /* Ignore unrelated frames. */
    }
  });
  socket.addEventListener("close", () => {
    $("#live-status").textContent =
      "Live updates reconnecting; sharing remains available.";
    setTimeout(connectLive, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 30000);
  });
  socket.addEventListener("error", () => socket.close());
}

loadPledges();
connectLive();
