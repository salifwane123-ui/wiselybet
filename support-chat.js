window.initSupportChat = function ({ signedIn, openDialog }) {
  const dialog = document.querySelector("#chat-dialog");
  const messages = document.querySelector("#chat-messages");
  const message = document.querySelector("#chat-message");
  const status = document.querySelector("#chat-status");
  const warning = document.querySelector("#chat-warning");
  const send = document.querySelector("#chat-send");
  let loading = false, sending = false, renderedMessages = "";
  async function load() {
    if (!signedIn || !dialog.open || loading) return;
    loading = true;
    try {
      const response = await fetch("/api/chat", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load conversation.");
      if (!dialog.open) return;
      const rendered = JSON.stringify(result.messages);
      if (rendered !== renderedMessages) {
        const atBottom = !renderedMessages || messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
        const rows = result.messages.map(item => {
          const row = document.createElement("p");
          row.textContent = `${item.sender === "admin" ? "Support" : "You"} · ${new Date(item.createdAt).toLocaleString()}\n${item.message}`;
          return row;
        });
        messages.replaceChildren(...rows);
        if (atBottom) messages.scrollTop = messages.scrollHeight;
        renderedMessages = rendered;
      }
      status.textContent = result.messages.length ? "Conversation updated." : "No messages yet.";
    } catch (error) {
      status.textContent = `Conversation could not be updated: ${error.message}`;
    } finally { loading = false; }
  }
  document.querySelector("#chat-open").addEventListener("click", () => {
    document.querySelector("#chat-guest").hidden = signedIn;
    document.querySelector("#chat-fields").hidden = !signedIn;
    send.hidden = !signedIn;
    openDialog(dialog, signedIn ? message : dialog.querySelector("[data-close]"));
    void load();
  });
  document.querySelector("#chat-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!signedIn || sending || !message.value.trim()) return;
    sending = true; send.disabled = true; warning.hidden = true;
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: message.value }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Message could not be sent.");
      message.value = "";
      await load();
      if (result.emailWarning) { warning.textContent = result.emailWarning; warning.hidden = false; }
    } catch (error) {
      warning.textContent = `Message may not have been sent: ${error.message}. Check the conversation before retrying.`;
      warning.hidden = false;
    } finally { sending = false; send.disabled = false; }
  });
  window.setInterval(() => { if (!document.hidden) void load(); }, 10_000);
};
