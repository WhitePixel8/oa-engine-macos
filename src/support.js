// Support: a window where a person reports a bug (the program's log goes with it) or asks a question, and reads the owner's answers.
// The tickets live on the account server; the owner answers them in the server's panel (tab "Поддержка").
import { accountState, api, el, refreshAccount } from "./account.js";
import { translate } from "./i18n.js";  // a textarea is left alone by the page translator (it holds what people type), so its hint is translated here

const KINDS = { bug: "Ошибка", question: "Вопрос" };
const STATUS = { open: "ждёт ответа", answered: "есть ответ", closed: "закрыт" };
const pageLog = [];   // script errors the page caught: they go with a bug report
let dialog = null;
let view = { name: "list", tickets: [], open: null };

function remember(text) {
  pageLog.push(new Date().toISOString().slice(11, 19) + " " + text);
  if (pageLog.length > 80) pageLog.shift();
}
window.addEventListener("error", (event) => remember("error: " + event.message + " @ " + (event.filename || "").split("/").pop() + ":" + event.lineno));
window.addEventListener("unhandledrejection", (event) => remember("promise: " + (event.reason?.stack || event.reason)));

const when = (seconds) => new Date(seconds * 1000).toLocaleString(document.documentElement.lang || undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const kindTag = (kind) => el("span", { class: "support-kind", "data-kind": kind }, KINDS[kind] || kind);

function ensureDialog() {
  if (dialog) return dialog;
  dialog = el("dialog", { class: "playlist-dialog support-dialog", id: "support-dialog", "aria-labelledby": "support-title" });
  document.body.append(dialog);
  return dialog;
}

async function busy(button, task) {
  const line = dialog.querySelector(".account-error");
  button.disabled = true;
  if (line) line.textContent = "";
  try { await task(); } catch (error) { if (line) line.textContent = error.message; } finally { button.disabled = false; }
}

// ---- what the person has already read: the time of the last owner answer they saw, per ticket (kept on this computer) ----
const SEEN_KEY = "oa-support-seen";
function readSeen() {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || "{}") || {}; } catch { return {}; }
}
function markSeen(ticket) {
  const seen = readSeen();
  seen[ticket.id] = ownerAnswerAt(ticket);
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* private window: the notice just shows again */ }
}
const ownerAnswerAt = (ticket) => Math.max(0, ...ticket.messages.filter((message) => message.author === "owner").map((message) => message.at));
// an answer from support the person has not opened yet
const unread = (tickets) => {
  const seen = readSeen();
  return tickets.filter((ticket) => ticket.status === "answered" && ownerAnswerAt(ticket) > (seen[ticket.id] || 0));
};

// Delete asks twice on the same button (no second window over this one): the first press turns it red, the second removes.
function deleteButton(ticket, after) {
  const button = el("button", { class: "support-delete", type: "button", title: translate("Удалить обращение из списка"), "aria-label": translate("Удалить обращение из списка") },
    el("span", { class: "support-delete-icon", "aria-hidden": "true" }, "🗑"), el("span", { class: "support-delete-text" }, "Удалить?"));
  let armed = null;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!button.classList.contains("is-armed")) {
      button.classList.add("is-armed");
      armed = setTimeout(() => button.classList.remove("is-armed"), 4000);
      return;
    }
    clearTimeout(armed);
    void busy(button, async () => {
      await api("POST", "tickets/delete", { id: ticket.id });
      view.tickets = view.tickets.filter((item) => item.id !== ticket.id);
      after();
      updateNotice();
    });
  });
  return button;
}

function listView() {
  const create = el("button", { class: "button button-tape", type: "button", onclick: () => { view.name = "new"; render(); } }, "Новое обращение");
  const fresh = new Set(unread(view.tickets).map((ticket) => ticket.id));
  const items = view.tickets.map((ticket) => {
    const last = ticket.messages[ticket.messages.length - 1];
    return el("div", { class: "support-row" + (fresh.has(ticket.id) ? " is-unread" : "") },
      el("button", { class: "support-item", type: "button", "data-status": ticket.status, onclick: () => { view = { ...view, name: "ticket", open: ticket.id }; render(); } },
        el("span", { class: "support-item-head" }, kindTag(ticket.kind), el("strong", {}, ticket.subject), fresh.has(ticket.id) ? el("span", { class: "support-new" }, "новый ответ") : null),
        el("small", {}, STATUS[ticket.status] || ticket.status, " · ", when(ticket.updated), last?.author === "owner" ? el("span", {}, " · ", "ответ поддержки") : null)),
      deleteButton(ticket, render));
  });
  return [el("p", { class: "source-note" }, "Сообщите об ошибке или задайте вопрос. Ответ появится здесь."),
    items.length ? el("div", { class: "support-list" }, ...items) : el("p", { class: "source-note" }, "Обращений пока нет."), create];
}

function newView() {
  let kind = "bug";
  const kinds = el("div", { class: "support-kinds", role: "radiogroup", "aria-label": "Тип обращения" });
  const subject = el("input", { id: "support-subject", maxlength: "120", autocomplete: "off" });
  const body = el("textarea", { id: "support-body", rows: "6", maxlength: "4000" });
  const attach = el("input", { type: "checkbox", id: "support-log", checked: "" });
  const logRow = el("label", { class: "support-check" }, attach, " Приложить журнал работы программы (поможет найти причину)");
  const draw = () => {
    kinds.replaceChildren(...Object.entries(KINDS).map(([name, title]) => el("button", { type: "button", class: "support-kind-choice", "data-kind": name, role: "radio",
      "aria-checked": String(kind === name), onclick: () => { kind = name; draw(); } }, title)));
    logRow.hidden = kind !== "bug";
    body.placeholder = translate(kind === "bug" ? "Что вы делали, что ожидали и что произошло" : "Ваш вопрос");
  };
  draw();
  const send = el("button", { class: "button button-tape", type: "button" }, "Отправить");
  send.addEventListener("click", () => void busy(send, async () => {
    await api("POST", "tickets", { kind, subject: subject.value, body: body.value, attachLog: attach.checked, clientLog: pageLog.join("\n") });
    await load();
    view.name = "list";
    render();
  }));
  return [kinds, el("label", { class: "dialog-field" }, el("span", {}, "Тема"), subject), el("label", { class: "dialog-field" }, el("span", {}, "Сообщение"), body), logRow,
    el("div", { class: "settings-actions" }, send, el("button", { class: "button button-quiet", type: "button", onclick: () => { view.name = "list"; render(); } }, "Назад"))];
}

function ticketView() {
  const ticket = view.tickets.find((item) => item.id === view.open);
  if (!ticket) { view.name = "list"; return listView(); }
  markSeen(ticket);
  updateNotice();
  const thread = el("div", { class: "support-thread" }, ...ticket.messages.map((message) => el("div", { class: "support-message", "data-author": message.author },
    el("small", {}, message.author === "owner" ? "Поддержка" : "Вы", " · ", when(message.at)), el("p", {}, message.body))));
  const reply = el("textarea", { id: "support-reply", rows: "3", maxlength: "4000", placeholder: translate(ticket.status === "closed" ? "Написать снова откроет обращение" : "Ответить") });
  const send = el("button", { class: "button button-tape", type: "button" }, "Отправить");
  send.addEventListener("click", () => void busy(send, async () => {
    await api("POST", "tickets/reply", { id: ticket.id, body: reply.value });
    await load();
    render();
  }));
  const toList = () => { view.name = "list"; render(); };
  return [el("div", { class: "support-item-head" }, kindTag(ticket.kind), el("strong", {}, ticket.subject), el("small", {}, STATUS[ticket.status] || ""),
    deleteButton(ticket, toList)), thread, reply,
    el("div", { class: "settings-actions" }, send, el("button", { class: "button button-quiet", type: "button", onclick: toList }, "Все обращения"))];
}

function render() {
  const node = ensureDialog();
  const signedIn = accountState().signedIn;
  const body = !signedIn ? [el("p", { class: "source-note" }, "Чтобы написать в поддержку, войдите в аккаунт.")]
    : view.name === "new" ? newView() : view.name === "ticket" ? ticketView() : listView();
  node.replaceChildren(el("div", { class: "dialog-shell account-form" },
    el("div", { class: "dialog-head" }, el("h2", { id: "support-title" }, "Поддержка"),
      el("button", { class: "button button-quiet", type: "button", "aria-label": "Закрыть", onclick: () => node.close() }, "✕")),
    ...body, el("p", { class: "account-error", role: "alert" })));
}

async function load() {
  view.tickets = (await api("GET", "tickets")).tickets || [];
}

// ticketId: open straight on that ticket (from the notice of a new answer)
export async function openSupport(ticketId = null) {
  await refreshAccount();
  view = { name: "list", tickets: view.tickets, open: null };
  if (ticketId && view.tickets.some((ticket) => ticket.id === ticketId)) view = { ...view, name: "ticket", open: ticketId };
  render();
  if (!ensureDialog().open) ensureDialog().showModal();
  if (!accountState().signedIn) return;
  try { await load(); } catch (error) { remember("support: " + error.message); }
  if (ticketId && view.name === "list" && view.tickets.some((ticket) => ticket.id === ticketId)) view = { ...view, name: "ticket", open: ticketId };
  render();
}

// ---- the notice of a new answer: bottom left, small, blinks when it appears; a click opens that ticket ----
let notice = null;
let noticeShownFor = "";
function ensureNotice() {
  if (notice) return notice;
  const open = el("button", { class: "support-notice-open", type: "button" },
    el("span", { class: "support-notice-icon", "aria-hidden": "true" }, "💬"),
    el("span", { class: "support-notice-text" }, el("strong", {}, "Ответ поддержки"), el("small", { class: "support-notice-subject" })),
    el("span", { class: "support-notice-count" }));
  const close = el("button", { class: "support-notice-close", type: "button", "aria-label": translate("Скрыть уведомление"), title: translate("Скрыть уведомление") }, "✕");
  notice = el("div", { class: "support-notice", role: "status", "aria-live": "polite", hidden: "" }, open, close);
  open.addEventListener("click", () => {
    const [first] = unread(view.tickets);
    notice.hidden = true;
    void openSupport(first?.id ?? null);
  });
  // hiding counts as "seen": the dot on the support button still shows that an answer waits
  close.addEventListener("click", () => {
    unread(view.tickets).forEach(markSeen);
    updateNotice();
  });
  document.body.append(notice);
  return notice;
}

function updateNotice() {
  const node = ensureNotice();
  const waiting = accountState().signedIn && !dialog?.open ? unread(view.tickets) : [];
  node.hidden = waiting.length === 0;
  if (!waiting.length) return;
  node.querySelector(".support-notice-subject").textContent = waiting[0].subject;
  node.querySelector(".support-notice-count").textContent = waiting.length > 1 ? String(waiting.length) : "";
  // blink only when something new arrived, not on every poll
  const key = waiting.map((ticket) => ticket.id + ":" + ownerAnswerAt(ticket)).join(",");
  if (key !== noticeShownFor) {
    noticeShownFor = key;
    node.classList.remove("is-blinking");
    void node.offsetWidth;  // restart the animation
    node.classList.add("is-blinking");
  }
}

export function initSupport() {
  document.getElementById("open-support")?.addEventListener("click", () => void openSupport());
  // the answers reach the person without opening the window: a dot on the button while a reply waits, and the notice bottom left
  const mark = async () => {
    if (!accountState().signedIn) {
      if (notice) notice.hidden = true;
      return;
    }
    try {
      await load();
      document.getElementById("open-support")?.toggleAttribute("data-reply", view.tickets.some((ticket) => ticket.status === "answered"));
      if (dialog?.open && view.name !== "new") render();
      updateNotice();
    } catch { /* offline: try again later */ }
  };
  void mark();
  setInterval(() => void mark(), 60 * 1000);
  // closing the window can leave an unread answer behind (the person looked at the list only)
  ensureDialog().addEventListener("close", updateNotice);
}
