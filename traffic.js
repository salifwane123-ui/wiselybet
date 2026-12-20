(() => {
  if (window.top !== window) return;
  const key = "wiselybet.traffic.v1";
  const lifetime = 30 * 24 * 60 * 60_000;
  const preferencesOnly = document.body.hasAttribute("data-traffic-preferences-only");
  let state, counted = false;
  try { state = JSON.parse(localStorage.getItem(key) || "null"); }
  catch (error) { console.warn("Traffic preferences could not be read:", error); }

  const style = document.createElement("style");
  style.textContent = `
    .traffic-preferences { background:none; border:0; color:inherit; font:inherit; text-decoration:underline; cursor:pointer; padding:0; }
    .traffic-overlay { position:fixed; inset:0; z-index:2147483647; display:grid; place-items:center; padding:20px; background:rgba(0,0,0,.68); }
    .traffic-dialog { box-sizing:border-box; width:min(100%, 430px); max-height:calc(100vh - 40px); max-height:calc(100dvh - 40px); overflow-y:auto; overscroll-behavior:contain; padding:24px; border:1px solid #536348; border-radius:18px; background:#151d17; color:#f4f7ed; box-shadow:0 20px 70px #000a; font:15px/1.5 system-ui,sans-serif; }
    .traffic-dialog h2 { margin:0 0 8px; font-size:1.25rem; color:#f4f7ed; }
    .traffic-dialog p { margin:0 0 14px; }
    .traffic-dialog a { color:#c7ec78; }
    .traffic-actions { display:flex; flex-wrap:wrap; gap:10px; }
    .traffic-actions button { padding:10px 15px; border-radius:9px; border:1px solid #a8c86d; background:#c7ec78; color:#111b0e; font:inherit; font-weight:700; cursor:pointer; }
    .traffic-actions button:hover { background:#daf4a2; }
    .traffic-actions button:focus-visible, .traffic-dialog a:focus-visible { outline:2px solid #fff; outline-offset:3px; }
    .traffic-error { color:#ffb5a7; }
    @media (max-width:560px) {
      .traffic-overlay { padding:12px; }
      .traffic-dialog { width:100%; max-height:calc(100dvh - 24px); padding:18px 16px; border-radius:14px; }
      .traffic-actions { display:grid; grid-template-columns:1fr; }
      .traffic-actions button { width:100%; min-height:44px; }
    }
  `;
  document.head.append(style);

  function identifier() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  function save(value) {
    localStorage.setItem(key, JSON.stringify(value));
    state = value;
  }
  async function count() {
    if (preferencesOnly || counted || state?.choice !== "allow") return;
    try {
      if (!/^[a-f0-9]{32}$/.test(state.id || "") || !Number.isFinite(state.created) || Date.now() - state.created >= lifetime || state.created > Date.now()) {
        save({ choice: "allow", id: identifier(), created: Date.now() });
      }
      counted = true;
      const response = await fetch("/api/traffic", {
        method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consent: true, id: state.id })
      });
      if (!response.ok) throw new Error(`Traffic request failed (${response.status}).`);
    } catch (error) { console.warn("Traffic measurement failed:", error); }
  }
  function showPreferences() {
    if (document.querySelector(".traffic-overlay")) return;
    const overlay = document.createElement("div");
    overlay.className = "traffic-overlay";
    overlay.innerHTML = `<section class="traffic-dialog" role="dialog" aria-modal="true" aria-labelledby="traffic-title">
      <h2 id="traffic-title">Cookie and privacy preferences</h2>
      <p>Necessary storage keeps you signed in and saves app settings and picks. It is always active.</p>
      <p>Optional analytics uses browser storage and a random identifier to count page opens and approximate visitors, including country when available. It is not linked to your account. Analytics stays off unless you allow it.</p>
      <p>You can change your choice anytime under Cookie and privacy preferences.</p>
      <p><a href="/privacy">Privacy policy</a></p>
      <div class="traffic-actions"><button type="button" data-choice="deny">Necessary only</button><button type="button" data-choice="allow">Allow analytics</button></div>
      <p class="traffic-error" role="alert" hidden></p>
    </section>`;
    document.body.append(overlay);
    const previous = document.activeElement;
    overlay.querySelector("button").focus({ preventScroll: true });
    overlay.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      const controls = [...overlay.querySelectorAll("a, button")];
      if (event.shiftKey && document.activeElement === controls[0]) {
        event.preventDefault();
        controls[controls.length - 1].focus();
      } else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) {
        event.preventDefault();
        controls[0].focus();
      }
    });
    overlay.addEventListener("click", event => {
      const choice = event.target.closest("button[data-choice]")?.dataset.choice;
      if (!choice) return;
      try {
        const keepId = state?.choice === "allow" && /^[a-f0-9]{32}$/.test(state.id || "") &&
          Number.isFinite(state.created) && Date.now() >= state.created && Date.now() - state.created < lifetime;
        save(choice === "allow" ? (keepId ? state : { choice, id: identifier(), created: Date.now() }) : { choice });
        overlay.remove();
        previous?.focus();
        if (choice === "allow") void count();
      } catch (error) {
        console.warn("Traffic preferences could not be saved:", error);
        if (choice === "deny") {
          state = { choice: "deny" };
          try { localStorage.removeItem(key); }
          catch (removeError) { console.warn("Traffic identifier could not be removed:", removeError); }
          overlay.remove();
          previous?.focus();
          const notice = document.createElement("p");
          notice.setAttribute("role", "status");
          notice.textContent = "Analytics are off for this visit, but your choice could not be saved. Clear this site's browser data to prevent tracking on future visits.";
          document.body.append(notice);
          return;
        }
        const message = overlay.querySelector(".traffic-error");
        message.textContent = "Your choice could not be saved. Check your browser's storage settings.";
        message.hidden = false;
      }
    });
  }
  document.querySelectorAll(".traffic-preferences").forEach(button => button.addEventListener("click", showPreferences));
  function start() {
    if (state?.choice === "allow") void count();
    else if (state?.choice !== "deny") showPreferences();
  }
  if (!preferencesOnly) {
    const ageGate = document.querySelector("#age-gate");
    if (ageGate && !ageGate.hidden) document.querySelector("#age-yes").addEventListener("click", start, { once: true });
    else start();
  }
})();
